import { existsSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Context } from "../context.ts";
import { MANIFEST, type Manifest, toJson } from "../data/project.ts";
import type { Game } from "../data/recipe.ts";
import { detectGame, type GameModule, games } from "../games/index.ts";
import {
  canSetUp,
  chooseGame,
  installServer,
  startServer,
} from "../server/setup.ts";
import { FIND_ADDONS, logSuccess, logWarning } from "../terminal/messages.ts";
import { GsamError } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";

const SHOWN = 10;

/**
 * `gsam init`: finds out which game this is, and creates gsam.json. Changes no
 * server files. In an empty folder, it can set up a new server first.
 */
export async function init(context: Context): Promise<void> {
  const { root } = context;
  if (existsSync(join(root, MANIFEST)))
    throw new GsamError("GSAM is already set up here.");
  const newGame = canSetUp(root) ? await chooseGame(context) : undefined;
  if (newGame) return setUp(context, newGame);

  const game = findGame(root);
  logSuccess(context, `Found a ${game.name} server`);
  showAddons(
    context,
    game.findAddons(root).map((folder) => basename(folder)),
  );
  createManifest(context, game.id);
  context.log(`\n${FIND_ADDONS}`);
}

/** Downloads and starts a new server. */
async function setUp(context: Context, id: Game): Promise<void> {
  await installServer(context, id);
  logSuccess(context, `Installed the ${games[id].name} server`);
  // A FiveM server only gets its files when the admin finishes txAdmin's setup.
  if (detectGame(context.root)) createManifest(context, id);
  await startServer(context, id);
}

function createManifest(context: Context, game: Game): void {
  const { root, os } = context;
  const manifest: Manifest = { game, os, addons: {} };
  writeFileSync(join(root, MANIFEST), toJson(manifest), { flag: "wx" });
  logSuccess(context, `Created ${MANIFEST}`);
}

function findGame(root: string): GameModule {
  const game = detectGame(root);
  if (game) return game;
  const all = Object.values(games);
  const names = all.map(({ name }) => name).join(" or ");
  const folders = all.map(
    ({ name, markers }) =>
      `  ${name}: the folder that contains ${markers.join(" and ")}`,
  );
  throw new GsamError(
    `There is no ${names} server here. Run this in your server's main folder:\n${folders.join("\n")}`,
  );
}

function showAddons(context: Context, found: string[]): void {
  if (found.length === 0) return;
  const more = found.length > SHOWN ? ` and ${found.length - SHOWN} more` : "";
  logWarning(
    context,
    `Found ${plural(found.length, "addon")} GSAM didn't install: ${found.slice(0, SHOWN).join(", ")}${more}`,
  );
  context.log("  They won't be changed.");
}
