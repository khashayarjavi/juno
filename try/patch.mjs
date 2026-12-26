// Makes of the drive of the JUNO before (d469d02a) the proof of an update from the public address: all of a person's use up
// to step 6, then the update JUNO finds by itself in place of step 7, and everything looked at again.
//   node patch.mjs <old drive.mjs> <commit that is published now> > <the same folder>/update-drive.mjs
import { readFileSync } from "node:fs";
import process from "node:process";
const [file, commit] = process.argv.slice(2);
const text = readFileSync(file, "utf8");
const [from, to] = [text.indexOf("  open.close();\n  claude?.close();"), text.indexOf("  // Step 8.")];
if (from < 0 || to < from || !/^[0-9a-f]{40}$/.test(commit ?? "")) throw new Error("nothing to patch, or no commit");
const step = `
  // One more edit on each engine, which nobody undoes yet.
  for (const { session, scripted } of sessions) {
    scripted.play({ read: notes }, { edit: notes, from: "red", to: "gold" }, { text: "Done." });
    await talking(async (ok) => assert.equal((await ok("sessions.send", { session, text: "Make it gold." })).state, "ended"));
    assert.equal(readFileSync(notes, "utf8"), "the light is gold\\n");
    if (session !== sessions.at(-1).session) await talking(async (ok) => assert.equal((await ok("sessions.undo", { session })).outcome, "undone"));
  }
  const files = ["operator.jsonc", "scripted.key"].map((name) => at("settings", name)).concat(INSTALL_LAYOUT.providers, INSTALL_LAYOUT.models);
  const everything = () => talking(async (ok) => ({
    projects: (await ok("projects.list")), extensions: await ok("extensions.list", { project: "my-shop" }), conversations: (await ok("sessions.list", { project: "my-shop" })).map(({ id }) => id).sort(),
    said: await Promise.all(sessions.map(async ({ session }) => (await ok("sessions.history", { session })).entries)),
    settings: files.map((name) => readFileSync(name, "utf8")),
  }));
  const before = await everything();
  const was = JSON.parse(readFileSync(at("app", "release.json"), "utf8"));
  said(\`Installed: JUNO of \${was.version}, which asks \${was.from}.\`);
  assert.notEqual(was.version, "${commit}");

  // JUNO is opened: it looks for a newer one by itself. Before the publishing (JUNO_TRY_NEXT): the archive to come is laid down as if it were fetched.
  if (process.env["JUNO_TRY_NEXT"] !== undefined) {
    mkdirSync(at("next"));
    await run(windows ? join(process.env["SystemRoot"], "System32", "tar.exe") : "/usr/bin/tar", ["-xzf", process.env["JUNO_TRY_NEXT"], "-C", at("next")]);
    writeFileSync(at("next", "ready"), "");
  } else await juno([]);
  for (let second = 0; !existsSync(at("next", "ready")); second += 1) {
    assert.ok(second < 600, "no newer JUNO came: " + (await juno(["update"])).text);
    await new Promise((done) => setTimeout(done, 1000));
  }
  said(process.env["JUNO_TRY_NEXT"] === undefined ? "It found a newer JUNO by itself and fetched it. JUNO is opened again." : "The JUNO to come was laid down.");
  const { text } = await juno([]);
  said(text);
  assert.match(text, /Putting the newer JUNO in place/);
  assert.equal(JSON.parse(readFileSync(at("app", "release.json"), "utf8")).version, "${commit}");
  assert.ok(!existsSync(at("next")));
  await well(["service", "status"]);
  const now = await everything();
  for (const part of ["conversations", "settings"]) assert.deepEqual(now[part], before[part], part);
  const named = (all) => JSON.stringify(all.projects).match(/"(?:project|id|name)":"my-shop"/) !== null;
  assert.ok(named(before) && named(now), JSON.stringify(now.projects));
  const on = (all) => JSON.stringify(all.extensions).match(/[0-9a-f]{64}/g)?.sort();
  assert.ok((on(before)?.length ?? 0) > 1);
  assert.deepEqual(on(now), on(before));
  for (const [index, lines] of before.said.entries()) assert.deepEqual(now.said[index].slice(0, lines.length), lines, "a conversation");
  said("After the update: the project, its packages, the settings, the key and every line of both conversations are as they were.");
  // The newer JUNO names Claude's own programs again, as it must: the scripted model takes their place once more.
  withScriptedClaude(claude, JSON.parse(readFileSync(INSTALL_LAYOUT.engines, "utf8").replace(/^\\/\\/.*$/m, "")), made);
  await well(["service", "stop"]);
  await well(["up"]);
  claude.play({ read: "notes.txt" }, { edit: "notes.txt", from: "red", to: "blue" }, { text: "Done." });
  const { text: health } = await juno(["doctor"]);
  said(health);
  // The scripted provider's address has no TLS, and JUNO rightly says so (5); nothing else is wrong.
  assert.deepEqual([...health.matchAll(/^([0-9])\\. .*?: (OK|PROBLEM)\\./gm)].map(([, line, how]) => line + how), ["1OK", "2OK", "3OK", "4OK", "5PROBLEM", "6OK", "7OK"]);
  assert.match(health, /every record verifies and agrees with its anchors/);
  // An edit made before the update is undone after it, and both conversations go on.
  await talking(async (ok) => {
    assert.equal((await ok("sessions.undo", { session: sessions.at(-1).session })).outcome, "undone");
    assert.equal(readFileSync(notes, "utf8"), "the light is red\\n");
    for (const { session, scripted } of sessions) {
      scripted.play({ read: notes }, { text: "Still here." });
      await ok("sessions.resume", { session });
      const done = await ok("sessions.send", { session, text: "And after the update?" });
      assert.equal(done.state, "ended", JSON.stringify(done) + scripted.asked().slice(-2000));
      assert.equal((await decisions(ok, session)).at(-1), "allow");
      assert.ok(scripted.last?.().includes("Are you still there?") ?? scripted.asked().includes("Are you still there?"), "the model was given the conversation");
    }
  });
  said("An edit from before the update was undone after it, and both conversations went on.");
  open.close();
  claude?.close();

`;
process.stdout.write(text.slice(0, from) + step + text.slice(to));
