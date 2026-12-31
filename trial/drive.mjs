// Trial (point 5): drive the Edge already on Windows through a pipe, with a profile of JUNO's own. Run inside JUNO's box.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const [edge, proxy, url, folder, ...flags] = process.argv.slice(2);
const say = (key, value) => process.stdout.write(`${JSON.stringify({ [key]: value })}\n`);
const profile = join(folder, "juno-edge-profile");
mkdirSync(profile, { recursive: true });
writeFileSync(join(folder, "script-ran"), "yes");
say("started", { cwd: process.cwd(), profile });

const began = Date.now();
let child;
try {
  child = spawn(edge, ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-background-networking", "--ignore-certificate-errors", ...(proxy === "none" ? [] : [`--proxy-server=${proxy}`]), ...flags, "about:blank"], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], windowsHide: true });
} catch (error) {
  say("spawn_failed", String(error));
  process.exit(1);
}
let complained = "";
child.stderr.on("data", (piece) => (complained = `${complained}${piece}`.slice(-60000)));
child.on("error", (error) => say("child_error", String(error)));
child.on("exit", (code, signal) => say("edge_exit", { code, signal }));

const waiting = new Map();
const events = [];
let rest = "";
let next = 0;
child.stdio[4].on("data", (piece) => {
  const parts = `${rest}${piece}`.split("\0");
  rest = parts.pop();
  for (const each of parts) {
    const message = JSON.parse(each);
    if (message.id === undefined) events.push(message);
    else waiting.get(message.id)?.(message);
  }
});
child.stdio[3].on("error", (error) => say("pipe_error", String(error)));
const call = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = (next += 1);
    const timer = setTimeout(() => reject(new Error(`${method}: no answer in 45 s`)), 45_000);
    waiting.set(id, (message) => {
      clearTimeout(timer);
      if (message.error === undefined) resolve(message.result);
      else reject(new Error(`${method}: ${message.error.message}`));
    });
    child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
  });

try {
  say("version", (await call("Browser.getVersion")).product);
  say("first_answer_ms", Date.now() - began);
  const { targetId } = await call("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  const evaluate = async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result.value;
  await call("Page.enable", {}, sessionId);
  const gone = await call("Page.navigate", { url }, sessionId);
  say("navigate", gone.errorText ?? "ok");
  for (let turn = 0; turn < 100 && (await evaluate("document.readyState + (document.querySelector('#name') ? '' : ' none')")) !== "complete"; turn += 1) await new Promise((resolve) => setTimeout(resolve, 200));
  const centre = async (selector) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  const click = async (selector) => {
    const [x, y] = await centre(selector);
    for (const type of ["mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, sessionId);
  };
  await click("#name");
  await call("Input.insertText", { text: "typed by JUNO" }, sessionId);
  await click("#go");
  say("after_click_and_typing", await evaluate("document.querySelector('#out').textContent"));
  say("screenshot_bytes", (await call("Page.captureScreenshot", {}, sessionId)).data.length);
  say("cookie_kept", await evaluate("document.cookie"));
  await call("Browser.close").catch(() => undefined);
} catch (error) {
  say("failed", String(error.message ?? error).slice(0, 500));
  // What Edge itself says went wrong, without its many lines about its own updates.
  const lines = complained.split(/\r?\n/).filter((line) => /ERROR|FATAL|denied/i.test(line) && !/component_updater|optimization_guide|fallback_task/.test(line));
  say("errors", [...new Set(lines.map((line) => line.replace(/^\[[^\]]*\]/, "").replace(/[A-Z]:\\[^ :]*/g, "PATH").slice(0, 220)))].slice(0, 25));
}
setTimeout(() => process.exit(0), 3000);
