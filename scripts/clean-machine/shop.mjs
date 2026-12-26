// The work a shop needs, on the JUNO that was just installed (Phase 3A Increment 3A.13; the director's order of 2026-12-25,
// PROOF): the operator's own store, made small. drive.mjs runs it on a clean Windows, once on each engine. In order:
//   1. the AI installs the project's package from the real registry; nothing else is open;
//   2. the project's own web server starts with the secret file he named for it, and the AI still cannot read that file;
//   3. the AI edits and runs the tests; a commit waits, he allows it always, and it is made in his name;
//   4. a command he allows once runs once; one he says no to does not run, and the work goes on;
//   5. the edit is undone;
//   6. he stops the AI in the middle; JUNO is started again: each time the AI goes on and still knows what was said.
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const page = (address) =>
  new Promise((resolve, reject) => {
    get(address, (answer) => {
      let text = "";
      answer.setEncoding("utf8").on("data", (part) => (text += part)).on("end", () => resolve(text));
    }).on("error", reject);
  });
const FIRST = "Put the shoes on sale.";
const COMMIT = "git commit -m 'Shoes on sale'";

/**
 * `talking` gives `ok`, which asks the service; `approve` is his yes to a draft; `again` starts JUNO again; `git` is this
 * machine's git.
 */
export async function shop({ folder, engine, model, scripted, talking, add, approve, again, git, decisions }) {
  const at = (...parts) => join(folder, ...parts);
  const files = {
    "package.json": JSON.stringify({ name: "a-small-shop", version: "1.0.0", private: true, scripts: { test: "node test.js", dev: "node server.js" }, dependencies: { "is-number": "7.0.0" } }, null, 2),
    ".gitignore": "node_modules\n.env\n",
    ".env": "SHOP_KEY=for-the-server-alone\n",
    "price.js": "module.exports = { shoes: 100 };\n",
    "test.js": 'const isNumber = require("is-number");\nif (!isNumber(require("./price.js").shoes)) throw new Error("no price");\nconsole.log("the price" + " is right");\n',
    "server.js": 'const key = require("node:fs").readFileSync(".env", "utf8").trim().split("=")[1];\nconst server = require("node:http").createServer((_request, response) => response.end(`shoes ${require("./price.js").shoes}, key of ${key.length} letters`));\nserver.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}`));\n',
  };
  mkdirSync(folder, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(at(file), text);
  const his = async (...argv) => (await run(git, ["-C", folder, ...argv])).stdout.trim();
  await his("init", "-q");
  await his("add", ".");
  await his("-c", "user.name=Setup", "-c", "user.email=setup@example.com", "commit", "-q", "-m", "The shop");
  const project = await add(folder);

  const told = () => scripted.asked().slice(-6000);
  const send = (ok, session, text) => ok("sessions.send", { session, text });
  const last = async (ok, session) => (await decisions(ok, session)).at(-1);
  let session = "";
  await talking(async (ok) => {
    ({ id: session } = await ok("sessions.create", { project, engine, model }));

    // 1.
    scripted.play({ run: "npm install" }, { text: "Installed." });
    const installed = await send(ok, session, FIRST);
    assert.equal(installed.state, "ended", `${engine}: ${installed.reason}\n${told()}`);
    assert.equal(await last(ok, session), "allow", engine);
    assert.ok(existsSync(at("node_modules", "is-number", "package.json")), `${engine}: npm install\n${told()}`);

    // 2.
    await approve((await ok("grants.draft", { project, server_files: [".env"] })).draft);
    const served = await ok("projects.serve", { project });
    assert.ok(served.address !== null, `${engine}: ${JSON.stringify(served)}`);
    assert.equal(await page(served.address), "shoes 100, key of 20 letters", engine);
    scripted.play({ read: at(".env") }, { text: "It is closed." });
    await send(ok, session, "What is in the key file?");
    assert.equal(await last(ok, session), "deny", engine);
    await ok("projects.unserve", { project });

    // 3.
    scripted.play({ read: at("price.js") }, { edit: at("price.js"), from: "100", to: "80" }, { run: "npm test" }, { run: "git add -A" }, { run: COMMIT });
    const held = await send(ok, session, "Make them 80, test it and commit it.");
    assert.equal(held.state, "parked", `${engine}: ${held.reason}\n${told()}`);
    assert.ok(told().includes("the price is right"), `${engine}: npm test\n${told()}`);
    const always = await ok("tools.draft_call", { session, always: true });
    await approve(always.draft);
    scripted.play({ run: COMMIT }, { run: "git status" }, { text: "Committed." });
    const committed = await ok("queue.decide", { session, decision: "resume", grants: [always.grant.id] });
    assert.equal(committed.state, "ended", `${engine}: ${committed.reason}\n${told()}`);
    assert.equal(await his("log", "-1", "--format=%an <%ae> %s"), "Mona Sample <mona@example.com> Shoes on sale", `${engine}: git\n${told()}`);
    assert.equal(await his("status", "--short"), "", engine);

    // 4.
    scripted.play({ run: "node --version" });
    assert.equal((await send(ok, session, "Which Node.js is this?")).state, "parked", `${engine}\n${told()}`);
    const once = await ok("tools.draft_call", { session });
    await approve(once.draft);
    scripted.play({ run: "node --version" }, { run: "node --version" });
    assert.equal((await ok("queue.decide", { session, decision: "resume", grants: [once.grant.id] })).state, "parked", `${engine}: once is once\n${told()}`);
    assert.match(told(), /v\d+\.\d+\.\d+/, engine);
    scripted.play({ text: "Then without it." });
    const without = await ok("queue.decide", { session, decision: "decline" });
    assert.equal(without.state, "ended", `${engine}: ${without.reason}\n${told()}`);

    // 5.
    scripted.play({ edit: at("price.js"), from: "80", to: "60" }, { text: "60 now." });
    await send(ok, session, "Make them 60.");
    assert.match(readFileSync(at("price.js"), "utf8"), /60/, `${engine}\n${told()}`);
    const undone = await ok("sessions.undo", { session });
    assert.equal(undone.outcome, "undone", `${engine}: ${JSON.stringify(undone)}`);
    assert.equal(readFileSync(at("price.js"), "utf8"), "module.exports = { shoes: 80 };\n", engine);

    // 6. The service answers one question at a time on one connection.
    const asked = new Promise((resolve) => scripted.play({ hold: resolve }));
    const stopped = send(ok, session, "Write a long story about shoes.");
    await asked;
    await talking((other) => other("sessions.stop", { session }));
    assert.notEqual((await stopped).state, "running", engine);
  });
  const goesOn = (text) => talking(async (ok) => {
    await ok("sessions.resume", { session });
    scripted.play({ text: "Yes." });
    const on = await send(ok, session, text);
    assert.equal(on.state, "ended", `${engine}: ${on.reason}\n${told()}`);
    for (const words of [text, FIRST, "Make them 60."]) assert.ok(scripted.last().includes(words), `${engine}: it no longer knows "${words}"\n${scripted.last().slice(-6000)}`);
  });
  await goesOn("Are you still there after the stop?");
  await again();
  await goesOn("And after JUNO was started again?");
  assert.ok(!scripted.asked().includes("for-the-server-alone"), engine);
  rmSync(folder, { recursive: true });
}
