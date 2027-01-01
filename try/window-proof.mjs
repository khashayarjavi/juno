// Points 4 to 7 (and the start that says why, D-797) in the real window of the published JUNO. Scratch: never into a pull request.
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

export async function windowProof({ talking, open, claude, at, juno, well, desk, layout }) {
  const program = at("app", "dist", "app", "window", "juno-window.exe");
  const log = at("start.log");
  const click = () => spawn(program, [], { detached: true, stdio: "ignore", env: process.env }).unref();
  const read = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  const closeWindows = async () => {
    await run(join(process.env["SystemRoot"], "System32", "taskkill.exe"), ["/f", "/im", "juno-window.exe"]).catch(() => undefined);
    await until("no window", async () => (await ps("windows")).trim() === "");
    await wait(3000);
  };
  const point = async (name, work) => {
    try {
      await work();
    } catch (error) {
      note(name, false, String(error.message).replace(/\r?\n/g, " ").slice(0, 900));
      await ps("screen", out, `failed-${name.slice(0, 7).replace(/\W/g, "-")}`).catch(() => undefined);
    }
  };
  await closeWindows();
  rmSync(log, { force: true });
  click();
  await until("the window is up", async () => /JUNO's window is up/.test(read()));

  // A provider of his own with a key, which keeps the key each question came with.
  const asks = [];
  const fake = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      if (request.url.endsWith("/models")) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "small-one", object: "model" }] }));
      if (request.method !== "POST" || !request.url.endsWith("/chat/completions")) return void response.writeHead(404).end();
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const words = JSON.stringify(body.messages);
      asks.push({ key: request.headers["authorization"] ?? "", words });
      const tool = body.tools?.[0]?.function?.name;
      const trial = !words.includes("say the word") && tool !== undefined;
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (choice) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [choice] })}\n\n`);
      send({ index: 0, delta: trial ? { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: tool, arguments: "{}" } }] } : { role: "assistant", content: "Kiwi." }, finish_reason: null });
      send({ index: 0, delta: {}, finish_reason: trial ? "tool_calls" : "stop" });
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise((done) => fake.listen(0, "127.0.0.1", done));
  const sessions = async () => talking(async (ok) => ok("sessions.list", { project: "my-shop" }));
  const openConversation = async (words) => {
    await ps("click", `*${words}*`);
    await wait(1500);
  };

  // Point 7: a long answer in both languages, its copy button, and a window that fits this 1024 by 768 screen.
  const LONG = ["## Setting up the shop", "", "1. Install the packages:", "", "   ```", "   npm install", "   ```", "", "2. Start the server.", "", "| File | What it holds |", "|---|---|", "| `.env` | keys |", "| `server.js` | the server |", "", "- [x] done", "- [ ] still to do", "", "برای نصب، اول `npm install` را اجرا کنید و بعد سرور را روشن کنید.", "", "Read [the guide](https://example.com/guide)."].join("\n");
  await point("point 7: long answers", async () => {
    open.play({ text: LONG });
    await talking(async (ok) => {
      const { id: session } = await ok("sessions.create", { project: "my-shop", engine: "open", model: "scripted/model" });
      await ok("sessions.send", { session, text: "Tell me the long steps" });
    });
    await openConversation("long steps");
    await ps("see", "*Setting up the shop*");
    await ps("screen", out, "p7-long-answer");
    await ps("clear-clipboard");
    await ps("click", "Copy code");
    await wait(1000);
    const code = (await ps("clipboard")).trim();
    note("point 7: Copy code in the real window puts the code on the clipboard", code === "npm install", JSON.stringify(code));
    await ps("click", "Copy answer");
    await wait(1000);
    const answer = (await ps("clipboard")).replace(/\r/g, "").trim();
    note("point 7: Copy answer gives the Markdown as written", answer === LONG.trim(), `${answer.length} characters`);
    const page = await ps("page");
    note("point 7: the answer is laid out, not shown as Markdown", !page.includes("|---|") && !page.includes("## Setting"), "");
    const rect = (await ps("rect")).trim();
    note("point 7: the whole window rectangle is on the screen", /inside True/.test(rect), rect);
    const feet = (await ps("feet")).trim();
    note("point 7: the attach and send buttons are above the taskbar", /^Attach files .*on True\r?\nSend .*on True$/.test(feet), feet.replace(/\r?\n/g, "; "));
  });

  // Point 4: rename and delete, by the buttons of the window.
  await point("point 4: rename and delete", async () => {
    await ps("click", "Rename this conversation");
    await ps("fill", "Name|Renamed by hand");
    await ps("click", "Save");
    await until("the new name", async () => (await sessions()).some(({ title }) => title === "Renamed by hand"), 60);
    await ps("screen", out, "p4-renamed");
    note("point 4: a conversation is renamed in the real window", true);
    const before = (await sessions()).find(({ title }) => title === "Renamed by hand").id;
    await ps("click", "Delete this conversation");
    await ps("screen", out, "p4-ask");
    await ps("click", "Delete");
    await until("gone", async () => !(await sessions()).some(({ id }) => id === before), 60);
    await ps("screen", out, "p4-deleted");
    note("point 4: a conversation is deleted in the real window after its one question", true);
  });

  // Point 5: Blood Browser, on both engines, with the address allowed once by him.
  for (const [engine, model, scripted, tool] of [["open", "scripted/model", open, "ReadPage"], ...(claude === null ? [] : [["claude-sdk", "claude", claude, "mcp__juno_reader__ReadPage"]])]) {
    await point(`point 5: ${engine}`, async () => {
      const call = { call: { name: tool, input: { urls: ["https://example.com/"] } } };
      scripted.play(call);
      await talking(async (ok) => {
        const { id: session } = await ok("sessions.create", { project: "my-shop", engine, model });
        let done = await ok("sessions.send", { session, text: `What does example.com say, ${engine}?` });
        if (done.state === "parked") {
          const { draft, grant } = await ok("tools.draft_call", { session });
          await desk({ action: "approve", draft }, "yes");
          scripted.play(call, { text: "It is a page for examples." });
          done = await ok("queue.decide", { session, decision: "resume", grants: [grant.id] });
        }
        note(`point 5: ${engine} reads a page with Blood Browser`, done.state === "ended" && scripted.last().includes("iana.org/help/example-domains"), `${done.state}; ${scripted.last().slice(-300)}`);
      });
    });
  }

  // Point 6: a second key, changed from the open conversation.
  await point("point 6: several keys", async () => {
    await ps("click", "Settings");
    await ps("click", "*key*");
    await ps("click", "Another provider");
    await ps("fill", "A name for it|Proof maker");
    await ps("fill", `Its address|http://127.0.0.1:${fake.address().port}/v1`);
    await ps("fill", "Paste the key here|proof-key-one");
    await ps("click", "Check it");
    await ps("see", "*small-one*");
    await ps("tick", "small-one");
    await ps("click", "Use 1*");
    await ps("see", "*is ready*");
    await ps("click", "Change Proof maker");
    await ps("click", "Add another key");
    await ps("fill", "A name for it|Second");
    await ps("fill", "Paste the key here|proof-key-two");
    await ps("click", "Check it");
    await ps("see", "*works and is kept*");
    await ps("screen", out, "p6-two-keys");
    await closeWindows();
    click();
    await wait(8000);
    let id = "";
    await talking(async (ok) => {
      ({ id } = await ok("sessions.create", { project: "my-shop", engine: "open", model: "proof-maker/small-one" }));
      await ok("sessions.send", { session: id, text: "say the word first" });
    });
    await openConversation("word first");
    await ps("screen", out, "p6-before");
    await ps("click", "Key: *");
    await ps("click", "*Second*");
    await wait(2000);
    await ps("screen", out, "p6-after");
    await talking(async (ok) => ok("sessions.send", { session: id, text: "say the word again" }));
    // The second question carries the first one's words too, as the conversation so far.
    const first = asks.find((each) => each.words.includes("say the word first"))?.key ?? "";
    const second = asks.findLast((each) => each.words.includes("say the word again"))?.key ?? "";
    note("point 6: the key in use is changed by two clicks from the conversation, and the next question uses it", first === "Bearer proof-key-one" && second === "Bearer proof-key-two", `first ${first.slice(-3)}, then ${second.slice(-3)}`);
  });
  fake.close();

  // D-797: a start that fails says why in plain sight.
  await point("point 3: a failed start says why", async () => {
    await closeWindows();
    await juno(["service", "stop"]);
    const was = existsSync(layout.operatorConfig) ? readFileSync(layout.operatorConfig, "utf8") : null;
    writeFileSync(layout.operatorConfig, "{ broken");
    rmSync(log, { force: true });
    click();
    await wait(45_000);
    await ps("screen", out, "p3-broken");
    const words = (await ps("page").catch(() => "")) + (await ps("words").catch(() => ""));
    note("point 3: with a broken settings file the window says why", /settings|operator\.jsonc/i.test(words), words.slice(0, 600));
    if (was === null) rmSync(layout.operatorConfig);
    else writeFileSync(layout.operatorConfig, was);
  });
  await closeWindows();
  await juno(["service", "stop"]);
}
