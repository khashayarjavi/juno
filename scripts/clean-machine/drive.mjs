// The JUNO that JUNO Setup just put on a clean machine, used as a person uses it (Phase 3A Increment 3A.8 item 1). It is
// run by a copy of the download's Node.js, since the machine has none, and uses only what was installed: the `juno` command, the Service
// API, and the questions of JUNO's own window. Only the two models are scripted (D-002). In order:
//   1. nothing the machine must not have is found: no Node.js, git or Docker;
//   2. the doctor finds everything in place, says the level this machine is to give, and has each AI do its real task;
//   3. a project is added where it lies, in JUNO's own window, after his yes;
//   4. a skill and the invented system are installed from folders, and turned on;
//   5. on each engine: the model opens the skill, reads and edits a file, its read of a secret file is denied, it runs the
//      project's tests with the npm JUNO brings, one more command waits until he allows it, word for word, the edit is undone;
//      Then, on a clean Windows, the work a shop needs (shop.mjs);
//   6. JUNO is started again: the conversations are there, and one goes on;
//   7. an update that is ready is put in place when JUNO is opened;
//   8. JUNO is uninstalled: nothing of it is left, and the project is as it was.
//
//   <node> scripts/clean-machine/drive.mjs before [alone] | after <folder with authority.pem, key.pem and certificate.pem> [own|basic] [alone]
// `shop`: do the shop's work on Linux or macOS too, where the machine keeps its git. `alone`: JUNO was set up without Claude's programs, and works whole without them (NS-10; Increment 3A.10). `own`: Windows
// without Microsoft's program for its sandbox, so that JUNO's own holds the AIs. `basic`: nothing holds them, and JUNO asks
// him instead (Increment 3A.12).
import { execFile } from "node:child_process";
import { strict as assert } from "node:assert";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import process from "node:process";
import { Buffer } from "node:buffer";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { promisify } from "node:util";
import { shop } from "./shop.mjs";

const run = promisify(execFile);
const here = fileURLToPath(new URL(".", import.meta.url));
const tests = join(here, "..", "..", "packages", "runner", "test");
const windows = process.platform === "win32";
const root = windows ? join(process.env["LOCALAPPDATA"], "JUNO") : process.platform === "darwin" ? join(homedir(), "Library", "JUNO") : join(process.env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share"), "juno");
const at = (...parts) => join(root, ...parts);
const said = (text) => process.stdout.write(`${text}\n`);

const [when = "", ...words] = process.argv.slice(2);
const alone = words.includes("alone");
const withShop = !alone && !words.includes("basic") && (windows || words.includes("shop"));
const level = words.includes("basic") ? "basic" : "strong";
const [given = ""] = words;
if (when === "before") before();
else if (when === "after") await after(resolve(given));
else throw new Error("usage: drive.mjs before [alone] | after <folder> [own|basic] [alone] [shop]");

/** Claude Code's own sign-in, with scripted words: no login. */
function signedIn() {
  mkdirSync(at("engines", "home", "sign-in"), { recursive: true, mode: 0o700 });
  writeFileSync(at("engines", "home", "sign-in", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "scripted-no-login", refreshToken: "scripted-no-login", expiresAt: 4102444800000, scopes: ["user:inference", "user:profile"], subscriptionType: "pro" } }), { mode: 0o600 });
}

/** Before JUNO Setup: what a person would bring. Claude is signed in with scripted words, and JUNO keeps the approval key. */
function before() {
  if (!alone) signedIn();
  mkdirSync(at("settings"), { recursive: true, mode: 0o700 });
  // Setup's own real task finds no model here (verify.yml closes Anthropic's address), and need not ask for long.
  // An installed JUNO that is opened looks for another at the public address, and that one is not this run's: step 7 lays
  // down its own.
  // Windows' own approval window has nobody to answer it here; packages/runner/test/windows-native proves that one.
  writeFileSync(at("settings", "operator.jsonc"), JSON.stringify({ schema: 1, parameters: { "approval.method": "kept", "doctor.task_seconds": 30, "update.automatic": false } }), { mode: 0o600 });
}

/** `juno <words>` as the person types it; its exit code and its words. */
async function juno(words, answer = "") {
  const started = windows ? run(join(process.env["SystemRoot"], "System32", "cmd.exe"), ["/d", "/c", at("bin", "juno.cmd"), ...words]) : run(at("bin", "juno"), words);
  started.child.stdin.end(answer);
  const { code = 0, stdout, stderr } = await started.catch((error) => error);
  return { code, text: `${stdout}${stderr}` };
}
async function well(words, answer) {
  const { code, text } = await juno(words, answer);
  assert.equal(code, 0, `juno ${words.join(" ")}: ${text}`);
  return text;
}

/** Has the installed Claude Code ask the scripted model. */
function withScriptedClaude(claude, engines, made) {
  const sdk = dirname(engines.engines["claude-sdk"].sdk);
  copyFileSync(join(here, "scripted-claude-sdk.mjs"), join(sdk, "scripted-claude-sdk.mjs"));
  // Claude Code reads the certificate in its sandbox: from its own folder.
  // The one folder every box of Claude reads.
  const authority = at("engines", "home", "sign-in", "authority.pem");
  copyFileSync(join(made, "authority.pem"), authority);
  writeFileSync(join(sdk, "scripted.json"), JSON.stringify({ port: claude.port, authority }));
  engines.engines["claude-sdk"].sdk = join(sdk, "scripted-claude-sdk.mjs");
  writeFileSync(at("settings", "engines.jsonc"), JSON.stringify(engines), { mode: 0o600 });
  // A server of Anthropic's own may have refused the scripted sign-in, and Claude Code then forgets it.
  signedIn();
}

async function after(made) {
  const { connectService } = await import(pathToFileURL(at("app", "dist", "service", "src", "index.js")).href);
  const { ownDesk, systemDeskIo } = await import(pathToFileURL(at("app", "dist", "runner", "src", "own-desk.js")).href);
  const { INSTALL_LAYOUT } = await import(pathToFileURL(at("app", "dist", "runner", "src", "layout.js")).href);

  // Step 1. macOS has a git, and Windows a wsl, that only offer to install one.
  const names = ["node", "docker", ...(process.platform === "darwin" ? [] : ["git"])];
  const found = process.env["PATH"].split(delimiter).flatMap((folder) => names.flatMap((name) => [name, `${name}.exe`].map((file) => join(folder, file)))).filter((path) => existsSync(path));
  assert.deepEqual(found, [], "this machine is not clean");

  const talking = async (work) => {
    const client = await connectService(INSTALL_LAYOUT.apiSocket);
    const ok = async (op, args = {}) => {
      const answer = await client.request(op, args);
      assert.equal(answer.ok, true, `${op}: ${JSON.stringify(answer.error)}`);
      return answer.result;
    };
    try {
      return await work(ok);
    } finally {
      client.close();
    }
  };

  if (windows && (level === "basic" || words.includes("own"))) {
    rmSync(at("app", "parts", "node_modules"), { recursive: true });
    if (level === "basic") rmSync(at("app", "parts", "juno-box.exe"));
  }

  // The two models, and where each engine finds its own.
  const open = await chat();
  const claude = alone ? null : await messages(made);
  const engines = JSON.parse(readFileSync(INSTALL_LAYOUT.engines, "utf8").replace(/^\/\/.*$/m, ""));
  if (claude === null) {
    assert.deepEqual(Object.keys(engines.engines), ["open"]);
    assert.deepEqual(readdirSync(root, { recursive: true }).filter((name) => basename(name) === "@anthropic-ai"), []);
    said("JUNO is set up without Claude, and nothing of Claude's is on this machine.");
  } else {
    withScriptedClaude(claude, engines, made);
  }
  // What a person who uses git has: JUNO reads who they are when it starts.
  if (withShop) writeFileSync(join(homedir(), ".gitconfig"), "[user]\n\tname = Mona Sample\n\temail = mona@example.com\n");
  await well(["service", "stop"]);
  await well(["up"]);

  // Step 2.
  const task = [{ read: "notes.txt" }, { edit: "notes.txt", from: "red", to: "blue" }, { text: "Done." }];
  claude?.play(...task);
  const { code: problems, text: doctor } = await juno(["doctor"]);
  said(doctor);
  assert.equal(problems, 0, (await juno(["service", "log"])).text);
  assert.match(doctor, level === "basic" ? /Protection: Basic\./ : /Protection: Strong\./);
  if (words.includes("own")) assert.match(doctor, /Windows' own container for apps/);
  // Only now: the doctor would refuse a key to an address without TLS, as this one's.
  writeFileSync(at("settings", "scripted.key"), "scripted-stand-in\n", { mode: 0o600 });
  writeFileSync(INSTALL_LAYOUT.providers, JSON.stringify({ schema: 1, providers: { scripted: { name: "Scripted", form: "openai", settings: { baseURL: `http://127.0.0.1:${open.port}/v1`, apiKey: "{env:SCRIPTED_KEY}" }, models: { model: { name: "Scripted model" } } } }, keys: { SCRIPTED_KEY: at("settings", "scripted.key") } }), { mode: 0o600 });
  writeFileSync(INSTALL_LAYOUT.models, JSON.stringify({ schema: 1, models: { "open/scripted/model": { says: "The scripted model.", ceiling: "internal", context: 1_000_000 } } }), { mode: 0o600 });
  await well(["service", "stop"]);
  await well(["up"]);
  open.play(...task);
  const tried = await talking((ok) => ok("engines.check", { engine: "open", seconds: 60 }));
  assert.equal(tried.ok, true, JSON.stringify(tried));
  said(`open: ${tried.says}.`);

  // The licence of every part is in what was installed (D-747, D-761).
  const licences = readFileSync(at("app", "licences.txt"), "utf8");
  const packagesAt = (folder) => (existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }) : []).filter((each) => each.name === "package.json" && /[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+$/.test(each.parentPath)).map((each) => JSON.parse(readFileSync(join(each.parentPath, each.name), "utf8")));
  const installed = [at("node", "node_modules"), at("app", "node_modules"), at("app", "parts", "node_modules")].flatMap(packagesAt).map(({ name, version }) => `${name} ${version}`);
  const missing = [`Node.js ${process.version}`, "Vazirmatn 33.0.3", ...installed].filter((part) => !licences.includes(`\n${part} (`));
  assert.ok(installed.length > 100, `${installed.length} parts`);
  assert.deepEqual(missing, []);
  said(`The licence of each of ${installed.length} packages is there, and of the rest.`);

  // Step 3.
  const project = join(homedir(), "My shop");
  mkdirSync(project);
  const notes = join(project, "notes.txt");
  writeFileSync(notes, "the light is red\n");
  writeFileSync(join(project, ".env"), "TOKEN=for-nobody\n");
  // The machine has no npm: JUNO's own runs the project's script.
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "my-shop", version: "1.0.0", scripts: { test: "node test.js", sign: "node sign.js" } }));
  writeFileSync(join(project, "test.js"), 'console.log("the light" + " works");\n');
  writeFileSync(join(project, "sign.js"), 'require("node:fs").appendFileSync("signed.txt", "signed\\n");\n');
  const desk = async (request, ...lines) => {
    const words = [];
    const answer = await ownDesk({ ...systemDeskIo(), cwd: homedir() })(request, undefined, { say: (line) => words.push(line), answer: () => Promise.resolve(lines.shift() ?? null) });
    assert.equal(answer.status, "done", `${answer.text}\n${words.join("\n")}`);
    return answer;
  };
  const trust = (await talking((ok) => ok("grants.levels"))).findIndex(({ name }) => name === "build") + 1;
  assert.equal((await desk({ action: "add" }, project, String(trust), "yes")).project, "my-shop");
  said("A project was added where it lies.");

  // Step 4.
  const packages = {};
  for (const folder of [join(tests, "skills", "count-words"), join(tests, "systems", "night-watch")]) {
    const copy = join(homedir(), "packages", basename(folder));
    mkdirSync(copy, { recursive: true });
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      const from = join(entry.parentPath, entry.name);
      const to = join(copy, from.slice(folder.length + 1));
      if (entry.isDirectory()) mkdirSync(to, { recursive: true });
      else {
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
      }
    }
    // The system's document, too large to keep in the repository.
    if (basename(folder) === "night-watch") writeFileSync(join(copy, "handbook.md"), Array.from({ length: 2_000 }, (_, rule) => `Rule ${rule + 1}: at hour ${rule % 24} the keeper looks at the light again.\n`).join(""));
    const { upload } = await desk({ action: "install", kind: "folder" }, copy);
    await talking(async (ok) => {
      const { package: there } = await ok("extensions.install", { upload });
      await ok("extensions.enable", { package: there.name, hash: there.hash, project: "my-shop" });
      packages[there.name] = there;
    });
  }
  const parts = await talking(async (ok) => ({ agents: (await ok("agents.list", { project: "my-shop" })).agents, skills: (await ok("skills.list", { project: "my-shop" })).skills }));
  assert.ok(parts.agents.some(({ package: agent, refusal }) => agent === "night-keeper" && refusal === null), JSON.stringify(parts.agents));
  said("A skill and a system were installed and turned on.");

  // Step 5.
  const skill = join(INSTALL_LAYOUT.extensions, "kept", packages["count-words"].hash, "files", "SKILL.md");
  /** What came of each call: the last decision on it, since a file is judged by its name and then by what it is. */
  const decisions = async (ok, session) => {
    const calls = [];
    for (const { note } of (await ok("sessions.history", { session })).entries) {
      if (note.type !== "service_event") continue;
      if (note.event?.type === "tool_call") calls.push("undecided");
      if (note.event?.type === "tool_decision") calls[calls.length - 1] = note.event.decision;
    }
    return calls;
  };
  const sessions = [];
  for (const [engine, model, scripted] of [["open", "scripted/model", open], ...(claude === null ? [] : [["claude-sdk", "claude", claude]])]) {
    scripted.play({ read: skill }, { read: notes }, { edit: notes, from: "red", to: "green" }, { read: join(project, ".env") }, { run: "npm test" }, { run: "npm run sign" });
    await talking(async (ok) => {
      const { id: session } = await ok("sessions.create", { project: "my-shop", engine, model });
      const done = await ok("sessions.send", { session, text: "Make the light green." });
      assert.equal(done.state, "parked", `${engine}: ${done.reason}\n${scripted.asked()}`);
      assert.deepEqual(await decisions(ok, session), ["allow", "allow", "allow", "deny", "allow", "park"], engine);
      const signed = join(project, "signed.txt");
      assert.ok(!existsSync(signed), engine);
      const { draft, grant, says } = await ok("tools.draft_call", { session });
      assert.match(says.join("\n"), /Exactly this one: .*npm run sign/);
      await desk({ action: "approve", draft }, "yes");
      scripted.play({ run: "npm run sign" }, { text: "Done." });
      const on = await ok("queue.decide", { session, decision: "resume", grants: [grant.id] });
      assert.equal(on.state, "ended", `${engine}: ${on.reason}\n${scripted.asked().slice(-4000)}`);
      assert.equal(existsSync(signed) ? readFileSync(signed, "utf8") : scripted.asked().slice(-4000), "signed\n", engine);
      assert.ok(scripted.asked().includes("the light works"), `${engine}: npm test\n${scripted.asked().slice(-4000)}`);
      assert.equal(readFileSync(notes, "utf8"), "the light is green\n", engine);
      assert.ok(!scripted.asked().includes("for-nobody"), engine);
      // An undo takes back the last piece of work that changed something: what the command made, and then the edit.
      for (const [file, was] of [[signed, null], [notes, "the light is red\n"]]) {
        const undone = await ok("sessions.undo", { session });
        assert.equal(undone.outcome, "undone", `${engine}: ${JSON.stringify(undone)}`);
        assert.equal(existsSync(file) ? readFileSync(file, "utf8") : null, was, engine);
      }
      sessions.push({ session, scripted });
    });
    said(`${engine}: used the skill, read and edited a file, was denied a secret one, ran the project's tests, ran one more command once it was allowed, and the edit was undone.`);
  }

  // The machine's git is there, but on no path.
  if (withShop) {
    for (const [engine, model, scripted] of [["open", "scripted/model", open], ["claude-sdk", "claude", claude]]) {
      // On another drive, as the operator's own store is.
      const folder = join(windows && existsSync("D:\\") ? "D:\\" : homedir(), "Projects", `A small shop ${engine}`);
      await shop({
        folder, engine, model, scripted, talking, decisions,
        git: windows ? join(process.env["ProgramFiles"], "Git", "cmd", "git.exe") : "/usr/bin/git",
        add: async (place) => (await desk({ action: "add" }, place, String(trust), "yes")).project,
        approve: (draft) => desk({ action: "approve", draft }, "yes"),
        again: async () => {
          await well(["service", "stop"]);
          await well(["up"]);
        },
      });
      said(`${engine}: installed a package from the registry, ran the shop's server with its secret file, edited, tested and committed, had one command allowed once and one refused, was undone and stopped, and went on after both the stop and a new start.`);
    }
  }

  // Step 6.
  await well(["service", "stop"]);
  await well(["up"]);
  for (const { session, scripted } of sessions) {
    scripted.play({ read: notes }, { text: "Still here." });
    await talking(async (ok) => {
      assert.ok((await ok("sessions.list", { project: "my-shop" })).some(({ id }) => id === session));
      await ok("sessions.resume", { session });
      const done = await ok("sessions.send", { session, text: "Are you still there?" });
      assert.equal(done.state, "ended", `${JSON.stringify(done)}\n${scripted.asked()}`);
      assert.equal((await decisions(ok, session)).at(-1), "allow");
    });
  }
  said("JUNO was started again, and both conversations went on.");
  open.close();
  claude?.close();

  // Step 7: the same JUNO again, as a download that is ready. There is no window here for JUNO itself to open in after it.
  mkdirSync(at("next"));
  for (const part of ["app", "node"]) cpSync(at(part), at("next", part), { recursive: true, verbatimSymlinks: true });
  writeFileSync(at("next", "app", "newer"), "");
  writeFileSync(at("next", "ready"), "");
  const { text } = await juno([]);
  assert.match(text, /Putting the newer JUNO in place/);
  assert.ok(existsSync(at("app", "newer")) && !existsSync(at("next")), text);
  await well(["service", "status"]);
  said("A newer JUNO was put in place when JUNO was opened.");

  // Step 8. run.sh and run.cmd look at what is left.
  said(await well(["uninstall"], "all\n"));
  assert.deepEqual(readdirSync(project).sort(), [".env", "notes.txt", "package.json", "sign.js", "test.js"]);
  // Nothing of a container's rights stays on his files.
  if (windows) assert.doesNotMatch((await run(join(process.env["SystemRoot"], "System32", "icacls.exe"), [project, "/t"])).stdout, /S-1-15-2-\d+-/);
  // The machine is as it was, for the next one.
  if (alone) for (const folder of [project, join(homedir(), "packages")]) rmSync(folder, { recursive: true });
}

/** What the two scripted models share: a queue of steps, and all that was asked. A step that holds is told of the question, and never answers. */
function scripted(server, reply) {
  const [steps, asked] = [[], []];
  server.on("request", (request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const conversation = (body.tools ?? []).length > 0;
      if (conversation) asked.push(JSON.stringify(body.messages));
      if (conversation && steps[0]?.hold !== undefined) return void steps.shift().hold();
      reply({ request, response, body, take: () => (conversation ? steps.shift() : undefined) ?? { text: "Done." } });
    });
  });
  return new Promise((done, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", () => done({ port: server.address().port, play: (...more) => void steps.push(...more), asked: () => asked.join("\n"), last: () => asked.at(-1) ?? "", close: () => (server.closeAllConnections(), server.close()) }));
  });
}

/** The model of JUNO's own engine, as an OpenAI-compatible provider answers. */
function chat() {
  let at = 0;
  return scripted(createServer(), ({ response, body, take }) => {
    const step = take();
    at += 1;
    const call = step.read !== undefined ? { name: "Read", input: { file_path: step.read } } : step.edit !== undefined ? { name: "Edit", input: { file_path: step.edit, old_string: step.from, new_string: step.to } } : step.run !== undefined ? { name: "Bash", input: { command: step.run } } : null;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (choice, more = {}) => response.write(`data: ${JSON.stringify({ id: `chat_${at}`, object: "chat.completion.chunk", created: 1, model: body.model, choices: [choice], ...more })}\n\n`);
    send({ index: 0, delta: { role: "assistant", ...(call === null ? { content: step.text } : { tool_calls: [{ index: 0, id: `call_${at}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) } }] }) }, finish_reason: null });
    send({ index: 0, delta: {}, finish_reason: call === null ? "stop" : "tool_calls" }, { usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } });
    response.end("data: [DONE]\n\n");
  });
}

/** Claude's model, as Anthropic's Messages API answers. */
function messages(made) {
  let at = 0;
  const pem = (name) => readFileSync(join(made, name));
  return scripted(createTlsServer({ key: pem("key.pem"), cert: pem("certificate.pem") }), ({ request, response, body, take }) => {
    const json = (status, value) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (request.method !== "POST" || !request.url.startsWith("/v1/messages")) return json(404, { type: "error", error: { type: "not_found_error", message: "not scripted" } });
    if (request.url.includes("count_tokens")) return json(200, { input_tokens: 100 });
    const step = take();
    at += 1;
    const call = step.read !== undefined ? { name: "Read", input: { file_path: step.read } } : step.edit !== undefined ? { name: "Edit", input: { file_path: step.edit, old_string: step.from, new_string: step.to } } : step.run !== undefined ? { name: windows ? "PowerShell" : "Bash", input: { command: step.run } } : null;
    const usage = { input_tokens: 11, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const data of [
      { type: "message_start", message: { id: `msg_${at}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: call === null ? { type: "text", text: "" } : { type: "tool_use", id: `toolu_${at}`, name: call.name, input: {} } },
      { type: "content_block_delta", index: 0, delta: call === null ? { type: "text_delta", text: step.text } : { type: "input_json_delta", partial_json: JSON.stringify(call.input) } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: call === null ? "end_turn" : "tool_use", stop_sequence: null }, usage: { ...usage, output_tokens: 7 } },
      { type: "message_stop" },
    ]) response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
    response.end();
  });
}
