// Points 2 and 3 in the real window of the published JUNO. Scratch: never into a pull request.
import { execFile, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
  for (const [engine, model, scripted] of engines) {
    try {
      scripted.play({ text: "Noted." });
      await talking(async (ok) => {
        const { id: session } = await ok("sessions.create", { project: "my-shop", engine, model });
        await ok("sessions.send", { session, text: `hello ${engine}` });
      });
      // The window reads its lists again when he looks at it.
      await ps("click", `*hello ${engine}*`);
      await ps("see", "Attach files");
    } catch (error) {
      note(`${engine}: a conversation in the real window`, false, `${error.message.split("\n")[0]} ${await ps("page").catch(() => "")}`);
      await ps("screen", out, `${engine}-open`);
      continue;
    }
    const ways = {
      button: async (path) => {
        await ps("click", "Attach files");
        await ps("choose", path);
      },
      drag: async (path) => void (await ps("drag", path)),
      paste: async (path) => void (await ps("paste-file", path)),
    };
    for (const [way, hand] of Object.entries(ways)) {
      const name = `${way}-${engine}.txt`;
      const marker = `marker-${way}-${engine}-7319`;
      const path = join(files, name);
      writeFileSync(path, `${marker}\n`);
      try {
        await hand(path);
        await ps("see", `*${name}*`);
        await wait(2000);
        scripted.play({ text: `Got ${way}.` });
        await ps("type", `take ${way}`);
        await ps("click", "Send");
        await until("the model got the words", async () => scripted.asked().includes(marker), 60);
        await ps("see", `*Got ${way}.*`);
        note(`${engine}: attach by ${way}, and the model got the file's words`, true);
      } catch (error) {
        note(`${engine}: attach by ${way}`, false, `${error.message.replace(/\r?\n/g, " ").slice(0, 600)}`);
      }
      await ps("screen", out, `${engine}-${way}`);
    }
    try {
      await ps("paste-picture");
      await ps("see", "Remove *");
      await wait(2000);
      scripted.play({ text: "Got the picture." });
      await ps("type", "take picture");
      await ps("click", "Send");
      await ps("see", "*Got the picture.*");
      note(`${engine}: paste a picture and send it`, true, /"(image|image_url)"/.test(scripted.asked()) ? "the model got a picture" : "no picture in what the model got");
    } catch (error) {
      note(`${engine}: paste a picture`, false, `${error.message.replace(/\r?\n/g, " ").slice(0, 600)}`);
    }
    await ps("screen", out, `${engine}-picture`);
  }

  // The start.
  const up = async (name, clicks) => {
    const { said, seconds } = await started(name, clicks);
    const windows = (await ps("windows")).trim().split("\n").filter(Boolean);
    const ok = /JUNO's window is up|JUNO was open already/.test(said) && windows.filter((line) => line.includes("--page")).length === 1;
    note(`start: ${name}`, ok, `${seconds} s by the clock; ${windows.length} juno-window process(es); ${said.trim().replace(/\r?\n/g, " / ")}`);
  };
  for (const turn of [1, 2, 3]) {
    await closeWindows();
    await well(["service", "stop"]);
    await up(`cold-${turn}`);
    await closeWindows();
    await up(`warm-${turn}`);
  }
  await closeWindows();
  await well(["service", "stop"]);
  await up("two-quick-clicks", 2);
  await up("a-click-while-open");
  await closeWindows();
  await well(["service", "stop"]);
  mkdirSync(at("next"));
  for (const part of ["app", "node"]) cpSync(at(part), at("next", part), { recursive: true, verbatimSymlinks: true });
  writeFileSync(at("next", "app", "newer"), "");
  writeFileSync(at("next", "ready"), "");
  await up("with-an-update-waiting");
  note("start: the waiting update was put in place", existsSync(at("app", "newer")) && !existsSync(at("next")));

  // A failure is said in the window, with a way on.
  await closeWindows();
  await well(["service", "stop"]);
  const settings = at("settings", "operator.jsonc");
  const kept = readFileSync(settings, "utf8");
  writeFileSync(settings, "{ broken");
  const { said } = await started("broken-settings");
  await wait(2000);
  const words = (await ps("words")).trim();
  await ps("screen", out, "broken-settings");
  note("start: a failure is said in a window with a way on", /failed:/.test(said) && words.length > 0, `window says: ${words}; log: ${said.trim().replace(/\r?\n/g, " / ")}`);
  writeFileSync(settings, kept);
  await closeWindows();
  rmSync(files, { recursive: true, force: true });
  await juno(["service", "stop"]);
}
