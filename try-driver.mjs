// Runs inside the box: starts OpenCode as told, asks it for its plugins, and prints what it and its log say.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const [, , program, name, folder, single] = process.argv;
const home = process.env.USERPROFILE ?? process.env.HOME;
const own = path.join(home, name); fs.mkdirSync(own, { recursive: true });
const config = path.join(own, ".config", "opencode");
const env = { ...process.env, HOME: own, USERPROFILE: own, XDG_CONFIG_HOME: path.join(own, ".config"), XDG_DATA_HOME: path.join(own, "data"), XDG_STATE_HOME: path.join(own, "state"), XDG_CACHE_HOME: path.join(own, "cache"), OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_SERVER_PASSWORD: "x", OPENCODE_CONFIG_CONTENT: "{}", MARK: path.join(own, "loaded") };
if (name === "folder") env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ plugins: [{ package: folder, options: {} }] });
if (name === "file") { fs.mkdirSync(path.join(config, "plugins"), { recursive: true }); fs.copyFileSync(single, path.join(config, "plugins", "juno.js")); }
if (name === "readonly") env.XDG_CONFIG_HOME = process.argv[6];
if (name === "kept") env.XDG_CONFIG_HOME = path.join(home, "kept");
if (name === "preload") env.BUN_OPTIONS = `--preload=${single}`;
env.HELD = path.join(own, "held", "real.js");
const child = execFile(program, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { env, maxBuffer: 1e8 }, (error) => error && console.log("ended", error.code, error.message.slice(0, 300)));
let said = "";
const at = await Promise.race([new Promise((resolve) => { const take = (c) => { said += c; const m = /listening on (http:\S+)/.exec(said); if (m) resolve(m[1]); }; child.stdout.on("data", take); child.stderr.on("data", take); }), new Promise((r) => setTimeout(() => r(null), 60000))]);
if (["plainout", "onefile", "twofolders"].includes(name) && process.env.LATE) {
  const t = (n, f) => { try { f(); console.log(name, n, "DONE"); } catch (e) { console.log(name, n, e.code); } };
  t("write plugin", () => fs.appendFileSync(path.join(config, "plugins", "juno.js"), "//"));
  t("new plugin", () => fs.writeFileSync(path.join(config, "plugins", "new.js"), "//"));
  t("remove plugin", () => fs.rmSync(path.join(config, "plugins", "juno.js")));
  t("other config", () => fs.writeFileSync(path.join(config, "opencode.jsonc"), "{}"));
}
if (at !== null) {
  const response = await fetch(`${at}/api/plugin`, { headers: { authorization: `Basic ${Buffer.from("opencode:x").toString("base64")}` } });
  console.log(name, "answer", response.status, (await response.text()).slice(0, 1500));
  await new Promise((r) => setTimeout(r, 3000));
}
console.log(name, "listening", at, "LOADED", fs.existsSync(env.MARK), said.slice(0, 500));
const log = path.join(own, "data", "opencode", "log");
if (fs.existsSync(log)) for (const f of fs.readdirSync(log)) for (const line of fs.readFileSync(path.join(log, f), "utf8").split("\n")) if (/plugin|WARN|ERROR/i.test(line)) console.log(name, "log", line.slice(0, 1500));
if (["plainout", "onefile", "twofolders"].includes(name)) { const t = (n, f) => { try { f(); console.log(name, n, "DONE"); } catch (e) { console.log(name, n, e.code); } }; t("write plugin", () => fs.appendFileSync(path.join(config, "plugins", "juno.js"), "//")); t("replace plugin", () => { fs.writeFileSync(path.join(config, "plugins", "x.tmp"), "//"); fs.renameSync(path.join(config, "plugins", "x.tmp"), path.join(config, "plugins", "juno.js")); }); t("remove plugin", () => fs.rmSync(path.join(config, "plugins", "juno.js"))); console.log(name, "tree", JSON.stringify(fs.readdirSync(path.dirname(config), { recursive: true }))); child.kill(); await new Promise((r) => setTimeout(r, 1500)); t("move config", () => { fs.renameSync(config, config + "-was"); fs.renameSync(config + "-was", config); }); t("move above", () => { const a = path.dirname(config); fs.renameSync(a, a + "-was"); fs.renameSync(a + "-was", a); }); }
process.exit(0);
