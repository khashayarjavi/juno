// Points 2 and 3 in the real window of the published JUNO. Scratch: never into a pull request.
import { execFile, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import process from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const out = process.env["PROOF_OUT"];
const result = [];
const note = (what, ok, detail = "") => {
  const line = `${ok ? "PROVEN" : "NOT PROVEN"} | ${what} | ${detail}`;
  result.push(line);
  process.stdout.write(`${line}\n`);
  writeFileSync(join(out, "result.txt"), `${result.join("\n")}\n`);
};
const ps = async (what, value = "", shot = "screen") => (await run(join(process.env["SystemRoot"], "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(process.env["PROOF_TRY"], "hand-proof.ps1"), "-Do", what, "-What", value], { env: { ...process.env, PROOF_SHOT: shot } })).stdout;
const until = async (what, look, seconds = 120) => {
  for (let at = 0; at < seconds * 4; at += 1) {
    const seen = await look().catch(() => false);
    if (seen) return seen;
    await wait(250);
  }
  throw new Error(`not seen in ${seconds} s: ${what}`);
};

export async function windowProof({ talking, open, claude, at, juno, well }) {
  const program = at("app", "dist", "app", "window", "juno-window.exe");
  const log = at("start.log");
  const click = () => spawn(program, [], { detached: true, stdio: "ignore", env: process.env }).unref();
  const read = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  const closeWindows = async () => {
    await run(join(process.env["SystemRoot"], "System32", "taskkill.exe"), ["/f", "/im", "juno-window.exe"]).catch(() => undefined);
    await until("no window", async () => (await ps("windows")).trim() === "");
    await wait(3000);
  };
  /** One click, and what start.log says from it until the window is up or the start failed. */
  const started = async (name, clicks = 1) => {
    // Each start writes its log anew.
    rmSync(log, { force: true });
    const from = Date.now();
    click();
    for (let more = 1; more < clicks; more += 1) {
      await wait(150);
      click();
    }
    let said = "";
    try {
      said = await until(name, async () => {
        const now = read();
        return /JUNO's window is up|JUNO was open already|failed:|holds JUNO's window/.test(now) && now;
      }, 90);
    } catch (error) {
      said = `${read()}\n${error.message}`;
    }
    const seconds = ((Date.now() - from) / 1000).toFixed(1);
    writeFileSync(join(out, `${name}.log`), said);
    await ps("screen", out, name);
    return { said, seconds };
  };

  // Attachments.
  const files = join(out, "files");
  mkdirSync(files, { recursive: true });
  const engines = [["open", "scripted/model", open], ["claude-sdk", "claude", claude]];
  await closeWindows();
  rmSync(log, { force: true });
  click();
  await until("the window is up", async () => /JUNO's window is up/.test(read()));

  // Point 1: a provider he describes, through the key screen, and a message to it.
  let asked = "";
  const fake = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      if (request.url.endsWith("/models")) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "small-one", object: "model" }] }));
      if (request.method !== "POST" || !request.url.endsWith("/chat/completions")) return void response.writeHead(404).end();
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      asked += JSON.stringify(body.messages);
      const tool = body.tools?.[0]?.function?.name;
      const trial = !JSON.stringify(body.messages).includes("say the word") && tool !== undefined;
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (choice) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [choice] })}\n\n`);
      send({ index: 0, delta: trial ? { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: tool, arguments: "{}" } }] } : { role: "assistant", content: "Kiwi." }, finish_reason: null });
      send({ index: 0, delta: {}, finish_reason: trial ? "tool_calls" : "stop" });
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise((done) => fake.listen(0, "127.0.0.1", done));
  try {
    await ps("click", "Settings");
    await ps("click", "*key*");
    await ps("click", "Another provider");
    await ps("fill", "A name for it|Proof maker");
    await ps("fill", `Its address|http://127.0.0.1:${fake.address().port}/v1`);
    await ps("screen", out, "keys-form");
    await ps("click", "Check it");
    await ps("see", "*Which models of Proof maker*");
    await ps("click", "Use 1 model").catch(async () => {
      await ps("screen", out, "keys-choose");
      throw new Error(`no "Use 1 model": ${await ps("page")}`);
    });
    await ps("see", "*Proof maker is ready*");
    await ps("screen", out, "keys-ready");
    note("point 1: a provider he describes is added in the real window and passes its trial question", true);
    await talking(async (ok) => {
      const { id: session } = await ok("sessions.create", { project: "my-shop", engine: "open", model: "proof-maker/small-one" });
      const done = await ok("sessions.send", { session, text: "say the word" });
      note("point 1: the open engine talks with that provider", done.state === "ended" && asked.includes("say the word"), done.state);
    });
  } catch (error) {
    note("point 1: the key screen", false, error.message.replace(/\r?\n/g, " ").slice(0, 900));
    await ps("screen", out, "keys-failed");
  }
  fake.close();

  // Point 2: the drag on engine open again, twice.
  for (const turn of [1, 2]) {
    const name = `drag-open-${turn}.txt`;
    const marker = `marker-drag-open-${turn}-7319`;
    const path = join(files, name);
    writeFileSync(path, `${marker}\n`);
    try {
      await closeWindows();
      rmSync(log, { force: true });
      click();
      await until("the window is up", async () => /JUNO's window is up/.test(read()));
      open.play({ text: "Noted." });
      await talking(async (ok) => {
        const { id: session } = await ok("sessions.create", { project: "my-shop", engine: "open", model: "scripted/model" });
        await ok("sessions.send", { session, text: `drag turn ${turn}` });
      });
      await ps("click", `*drag turn ${turn}*`);
      await ps("see", "Attach files");
      await ps("drag", path);
      await ps("see", `*${name}*`);
      await wait(2000);
      open.play({ text: `Got drag ${turn}.` });
      await ps("type", "take drag");
      await ps("click", "Send");
      await until("the model got the words", async () => open.asked().includes(marker), 60);
      note(`open: attach by drag, try ${turn}, and the model got the file's words`, true);
    } catch (error) {
      note(`open: attach by drag, try ${turn}`, false, error.message.replace(/\r?\n/g, " ").slice(0, 600));
      await ps("screen", out, `drag-${turn}`);
    }
  }

  // Point 3: a click while the window is open brings it forward.
  await ps("other");
  const before = (await ps("front")).trim();
  click();
  const after = await until("JUNO in front", async () => (await ps("front")).trim() === "True", 30).catch(() => false);
  const count = (await ps("windows")).trim().split("\n").filter(Boolean).length;
  note("start: a click while open brings that window forward, and no second one", before === "False" && after === true && count === 1, `in front before: ${before}, after: ${after}; windows: ${count}`);
  await closeWindows();
  rmSync(files, { recursive: true, force: true });
  await juno(["service", "stop"]);
}
