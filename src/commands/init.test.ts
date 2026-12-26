import assert from "node:assert/strict";
import { readlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { GAMEINFO, World } from "../testing/world.ts";
import { init } from "./init.ts";

test("init creates only gsam.json, and only once", async (t) => {
  const world = new World(t);
  world.write("server.cfg", ""); // FiveM also has a resources folder.
  await world.fails(init, "", /no CS2 or FiveM server here/);
  world.write("game/csgo/gameinfo.gi", GAMEINFO);
  assert.match(await world.run(init), /Found a CS2 server/);
  assert.deepEqual(world.manifest(), { game: "cs2", os: "linux", addons: {} });
  const { "gsam.json": _, ...others } = world.snapshot();
  assert.deepEqual(others, {
    "game/csgo/gameinfo.gi": GAMEINFO,
    "server.cfg": "",
  });
  await world.fails(init, "", /already set up/);
});

test("init lists addons that are already there", async (t) => {
  const fivem = new World(t);
  fivem.write("server.cfg", "");
  fivem.write("resources/[system]/chat/fxmanifest.lua", "");
  assert.match(
    await fivem.run(init),
    /Found a FiveM server[\s\S]*Found 1 addon GSAM didn't install: chat\n/,
  );
  assert.equal(fivem.manifest().game, "fivem");

  const cs2 = new World(t);
  cs2.write("game/csgo/gameinfo.gi", GAMEINFO);
  const addons = "game/csgo/addons";
  cs2.write(`${addons}/metamod/bin/server.so`, "");
  cs2.write(`${addons}/counterstrikesharp/bin/api.so`, "");
  cs2.write(`${addons}/counterstrikesharp/plugins/MyPlugin/MyPlugin.dll`, "");
  cs2.write(`${addons}/counterstrikesharp/plugins/Removed/data.db`, "");
  assert.match(
    await cs2.run(init),
    /Found 3 addons .*: counterstrikesharp, metamod, MyPlugin\n/,
  );
});

// Links and programs differ, so each system tests its own way.
const os = process.platform === "win32" ? "windows" : "linux";
const [CS2, FXSERVER, STEAMCMD] =
  os === "windows"
    ? ["game/bin/win64/cs2.exe", "artifacts/FXServer.exe", "steamcmd.exe"]
    : ["game/cs2.sh", "artifacts/run.sh", "steamcmd.sh"];

/** An empty folder, and the downloads that a new server needs. */
function emptyWorld(t: TestContext): World {
  const world = new World(t);
  world.os = os;
  const steam = "https://steamcdn-a.akamaihd.net/client/installer";
  world.publish(`${steam}/steamcmd.zip`, "archive");
  world.publish(`${steam}/steamcmd_linux.tar.gz`, "archive");
  const versions =
    "https://changelogs-live.fivem.net/api/changelog/versions/VERSION/server";
  const answer = { recommended_download: "https://example.com/server.zip" };
  for (const system of ["win32", "linux"])
    world.publish(versions.replace("VERSION", system), JSON.stringify(answer));
  world.publish("https://example.com/server.zip", "archive");
  world.program = (program, args) => {
    if (/tar(\.exe)?$/.test(program)) {
      assert.equal(world.read(args[1]!), "archive");
      if (args[3] === "artifacts") world.write(FXSERVER, "");
      else world.write(`${args[3]}/${STEAMCMD}`, "");
    }
    if (args.includes("+app_update")) {
      // SteamCMD doesn't install into the folder it's in. Then it uses its own.
      const refused = dirname(dirname(program)) === args[1];
      const folder = refused ? "steamcmd/steamapps/common/cs2/" : "";
      world.write(`${folder}game/csgo/gameinfo.gi`, GAMEINFO);
      world.write(`${folder}game/bin/linuxsteamrt64/cs2`, "");
      world.write(folder + CS2, "");
    }
    return 0;
  };
  return world;
}

test("init sets up a new CS2 server, and GSAM with it", async (t) => {
  const world = emptyWorld(t);
  const output = await world.run(init, "", "yes", "enter");
  assert.deepEqual(world.questions, ["Set up a CS2 server?", "Continue?"]);
  assert.match(
    output,
    /Valve: about 61 GB[\s\S]*GSAM will be set up automatically[\s\S]*✔ Installed the CS2 server\n✔ Created gsam\.json\nStarting it on your own network[\s\S]*Start it again with:\n {2}\S*cs2\S* -dedicated \+sv_lan 1[\s\S]*gsam add <name>/,
  );
  assert.deepEqual(world.manifest(), { game: "cs2", os, addons: {} });
  assert.match(world.ran.at(-1)!, /cs2\S* -dedicated \+sv_lan 1/);
  assert.ok(!world.has(".gsam"));
  assert.ok(!world.has("tools/steamcmd/download"));
  if (os === "linux")
    assert.equal(
      readlinkSync(join(world.root, "game/bin/linuxsteamrt64/steamclient.so")),
      "../../../tools/steamcmd/linux64/steamclient.so",
    );
});

test("init starts txAdmin's setup for a new FiveM server, and stops there", async (t) => {
  const world = emptyWorld(t);
  const output = await world.run(init, "", "enter", "yes", "enter");
  assert.match(
    output,
    /✔ Installed the FiveM server\nStarting it\. Finish the setup in txAdmin[\s\S]*run gsam init in the new server's folder/,
  );
  assert.match(
    world.ran.at(-1)!,
    /start FiveM server \S*FXServer\.exe$|run\.sh$/,
  );
  assert.deepEqual(Object.keys(world.snapshot()), [FXSERVER]);
});

test("init goes on with a setup that was cut off", async (t) => {
  const world = emptyWorld(t);
  const { program } = world;
  for (const code of [8, null]) {
    world.program = (name, args) =>
      args.includes("+app_update") ? code : program(name, args);
    const answers = code === 8 ? (["yes", "yes"] as const) : (["yes"] as const);
    await assert.rejects(
      world.run(init, "", ...answers),
      /goes on where it stopped\.\nTry again with: gsam init/,
    );
    assert.ok(!world.has("gsam.json"));
  }
  // Steam may have finished a part of the game already.
  world.write("game/csgo/gameinfo.gi", GAMEINFO);
  world.free = 5;
  world.program = program;
  assert.match(
    await world.run(init, "", "enter"),
    /setup of a CS2 server was cut off here[\s\S]*Installed the CS2 server/,
  );
  assert.deepEqual(world.requests, []); // It has SteamCMD already.
});

test("init explains why it can't set up a server", async (t) => {
  const world = emptyWorld(t);
  await world.fails(init, "", /no CS2 or FiveM server here/, "no", "no");
  await world.fails(init, "", /Cancelled/, "yes", "no");
  world.free = 60;
  await world.fails(init, "", /needs 75 GB, .* only 60 GB left/, "yes");
  world.free = 1000;
  world.os = "linux";
  world.runs32Bit = false;
  await world.fails(init, "", /apt install lib32gcc-s1/, "yes");
  const spaced = new World(t, undefined, "my server");
  await spaced.fails(init, "", /folder with a space/, "no", "yes");
  const hebrew = new World(t, undefined, "שרת");
  hebrew.os = "windows";
  await hebrew.fails(init, "", /folder with English letters/, "yes");

  world.os = os;
  world.program = () => 1;
  const unpacking = /Couldn't unpack the FiveM server/;
  await assert.rejects(world.run(init, "", "no", "yes", "yes"), unpacking);
  world.program = () => 0;
  const missing = /download is missing \S*artifacts/;
  await assert.rejects(world.run(init, "", "yes"), missing);
  world.publish(
    `https://changelogs-live.fivem.net/api/changelog/versions/${os === "windows" ? "win32" : "linux"}/server`,
    "<html>",
  );
  await assert.rejects(world.run(init, "", "yes"), /Cfx\.re didn't say which/);
});
