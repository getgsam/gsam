// Setting up a new game server in an empty folder.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Context } from "../context.ts";
import { STATE_FOLDER } from "../data/project.ts";
import type { Game, Os } from "../data/recipe.ts";
import { downloadAll, fetchText } from "../download/download.ts";
import { games } from "../games/index.ts";
import { askToContinue, FIND_ADDONS } from "../terminal/messages.ts";
import { makeFolder } from "../transaction/disk.ts";
import { GsamError } from "../utils/errors.ts";
import { readIfFile } from "../utils/files.ts";
import { parseJson } from "../utils/text.ts";

/**
 * Has the game's ID until the server is installed, so that the next `gsam init`
 * can go on with a setup that was cut off.
 */
const UNFINISHED = `${STATE_FOLDER}/setup`;
const GO_ON = "Try again with: gsam init";
/**
 * SteamCMD refuses to install a game into the folder right above its own, and
 * then downloads all of it into its own folder. So it's one level deeper.
 */
const STEAMCMD = "tools/steamcmd";

type Setup = {
  /** What the admin has to know before saying yes. */
  plan: string[];
  /** Free space it needs, in GB. */
  size: number;
  /** Why the setup can't work here. */
  findProblem: (context: Context) => string | undefined;
  install: (context: Context) => Promise<void>;
  /** Starts the server from its main folder: the program and its arguments. */
  start: Record<Os, [string, ...string[]]>;
  starting: string;
  /** What to do when the server runs. */
  next: string;
};

const CS2_ARGUMENTS = ["-dedicated", "+sv_lan", "1", "+map", "de_dust2"];

const setups: Record<Game, Setup> = {
  cs2: {
    plan: [
      "Will download the CS2 server from Valve: about 61 GB, 72 GB on disk.",
      "Valve's terms apply: https://store.steampowered.com/subscriber_agreement/",
      "GSAM will be set up automatically. Then the server starts on your own network, without addons.",
    ],
    size: 75,
    findProblem({ root, os, runs32Bit }) {
      if (os === "windows" && /[^ -~]/.test(root))
        return "Valve's download tool only works in a folder with English letters in its path. Use another folder.";
      if (os === "linux" && !runs32Bit)
        return "Valve's download tool needs 32-bit libraries. Install them, and run gsam init again:\n  Debian and Ubuntu: sudo apt install lib32gcc-s1\n  Fedora and similar: sudo dnf install glibc.i686 libstdc++.i686";
      return undefined;
    },
    install: installCs2,
    start: {
      windows: [".\\game\\bin\\win64\\cs2.exe", ...CS2_ARGUMENTS],
      linux: ["./game/cs2.sh", ...CS2_ARGUMENTS],
    },
    starting: "Starting it on your own network, without addons.",
    next: FIND_ADDONS,
  },
  fivem: {
    plan: [
      "Will download the FiveM server from Cfx.re: about 70 MB, 300 MB on disk.",
      "The terms of Cfx.re apply: https://fivem.net/terms",
      "Then the server starts, and you finish the setup in txAdmin, in your browser.",
    ],
    size: 1,
    findProblem: ({ root, os }) =>
      os === "linux" && /\s/.test(root)
        ? "On Linux, a FiveM server doesn't start in a folder with a space in its path. Use another folder."
        : undefined,
    install: installFivem,
    start: {
      windows: [".\\artifacts\\FXServer.exe"],
      linux: ["./artifacts/run.sh"],
    },
    starting: "Starting it. Finish the setup in txAdmin, in your browser.",
    next: "To use GSAM on it, wait until the setup is done. Then run gsam init in the new server's folder, the one with server.cfg.",
  },
};

/** The folder is empty, or a setup was cut off here. */
export const canSetUp = (root: string): boolean =>
  readdirSync(root).length === 0 || existsSync(join(root, UNFINISHED));

/** Undefined if the admin doesn't want a new server. */
export async function chooseGame(context: Context): Promise<Game | undefined> {
  const unfinished = readIfFile(join(context.root, UNFINISHED))?.toString();
  for (const { id, name } of Object.values(games)) {
    if (unfinished === id) {
      context.log(`The setup of a ${name} server was cut off here.`);
      return id;
    }
  }
  context.log("There is no server here, but GSAM can set up a new one.");
  for (const { id, name } of Object.values(games))
    if (await context.confirm(`Set up a ${name} server?`, false)) return id;
  return undefined;
}

export async function installServer(
  context: Context,
  game: Game,
): Promise<void> {
  const { root, os } = context;
  const { plan, size, findProblem, install, start } = setups[game];
  const marker = join(root, UNFINISHED);
  const free = Math.floor(context.freeSpace() / 1e9);
  // A setup that was cut off already used a part of the space.
  if (free < size && !existsSync(marker))
    throw new GsamError(
      `A ${games[game].name} server needs ${size} GB, but this disk has only ${free} GB left.`,
      "Nothing was changed.",
    );
  const problem = findProblem(context);
  if (problem) throw new GsamError(problem, "Nothing was changed.");
  for (const line of plan) context.log(line);
  await askToContinue(context);

  makeFolder(join(root, STATE_FOLDER));
  writeFileSync(marker, game);
  await install(context);
  if (!existsSync(join(root, start[os][0])))
    throw new GsamError(`The download is missing ${start[os][0]}.`, GO_ON);
  rmSync(marker);
  rmdirSync(join(root, STATE_FOLDER));
}

/**
 * On Windows, the server gets its own window. On Linux it stays in this
 * terminal, and this waits until it stops.
 */
export async function startServer(context: Context, game: Game): Promise<void> {
  const { start, starting, next } = setups[game];
  const command = start[context.os];
  const [program, ...args] = command;
  context.log(starting);
  if (context.os === "windows") {
    // FXServer crashes in a window without a title. The space makes Node quote
    // it, and `start` only takes a quoted title.
    const title = `${games[game].name} server`;
    await context.run("cmd.exe", ["/d", "/c", "start", title, ...command]);
  } else await context.run(program, args);
  context.log(`\nStart it again with:\n  ${command.join(" ")}\n\n${next}`);
}

async function installCs2(context: Context): Promise<void> {
  const { root, os, run } = context;
  const [tool, file] =
    os === "windows"
      ? ["steamcmd.exe", "steamcmd.zip"]
      : ["steamcmd.sh", "steamcmd_linux.tar.gz"];
  const steamcmd = join(root, STEAMCMD, tool);
  if (!existsSync(steamcmd))
    await downloadInto(
      context,
      STEAMCMD,
      "SteamCMD",
      `https://steamcdn-a.akamaihd.net/client/installer/${file}`,
    );
  // The first time it only updates itself, and ends with an error on Windows.
  const steps = [
    ["+quit"],
    [
      ...["+force_install_dir", root, "+login", "anonymous"],
      ...["+app_update", "730", "+quit"],
    ],
  ];
  let code: number | null = 0;
  for (const step of steps) if (code !== null) code = await run(steamcmd, step);
  if (code !== 0)
    throw new GsamError(
      "Steam didn't finish the download. The next try goes on where it stopped.",
      GO_ON,
    );
  if (os === "linux") {
    // The server can't start without this file, which only comes with SteamCMD.
    const library = "game/bin/linuxsteamrt64/steamclient.so";
    rmSync(join(root, library), { force: true });
    symlinkSync(
      `../../../${STEAMCMD}/linux64/steamclient.so`,
      join(root, library),
    );
  }
}

const FivemVersions = z.object({
  recommended_download: z.url({ protocol: /^https$/ }),
});

async function installFivem(context: Context): Promise<void> {
  const system = context.os === "windows" ? "win32" : "linux";
  const url = `https://changelogs-live.fivem.net/api/changelog/versions/${system}/server`;
  const versions = FivemVersions.safeParse(
    parseJson(await fetchText(context, url)),
  );
  if (!versions.success)
    throw new GsamError(
      `Cfx.re didn't say which FiveM server is the recommended one: ${url}`,
      GO_ON,
    );
  await downloadInto(
    context,
    "artifacts",
    "the FiveM server",
    versions.data.recommended_download,
  );
}

/** Downloads an archive and unpacks it into a folder of the server. */
async function downloadInto(
  context: Context,
  folder: string,
  name: string,
  url: string,
): Promise<void> {
  const { root, os, run } = context;
  const [download] = await downloadAll(
    context,
    [{ id: name, url, sha256: undefined }],
    new Map(),
  );
  const archive = `${folder}/download`;
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, archive), download!.data);
  // Windows has a tar that also opens zip files. Git Bash has another one,
  // which doesn't.
  const tar =
    os === "windows" ? `${process.env.SystemRoot}\\System32\\tar.exe` : "tar";
  const code = await run(tar, ["-xf", archive, "-C", folder]);
  rmSync(join(root, archive));
  if (code !== 0)
    throw new GsamError(
      `Couldn't unpack ${name}.${os === "linux" ? " Check that tar and xz are installed." : ""}`,
      GO_ON,
    );
}
