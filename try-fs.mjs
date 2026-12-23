import fs from "node:fs";
import path from "node:path";
const t = async (n, f) => { try { console.log(process.versions.bun ? "bun " : "node", n, JSON.stringify(await f())); } catch (e) { console.log(process.versions.bun ? "bun " : "node", n, "ERR", e.code, String(e.message).slice(0, 160)); } };
for (const dir of process.argv.slice(2)) {
  console.log("==", dir);
  await t("readdir", () => fs.readdirSync(dir));
  await t("readdir types", () => fs.readdirSync(dir, { withFileTypes: true }).map((e) => [e.name, e.isFile(), e.isDirectory()]));
  await t("readdir promise", async () => (await fs.promises.readdir(dir, { withFileTypes: true })).map((e) => [e.name, e.isFile(), e.isDirectory()]));
  await t("stat", () => fs.statSync(dir).isDirectory());
  await t("realpath", () => fs.realpathSync(dir));
  await t("realpath native", () => fs.realpathSync.native(dir));
  await t("access r", () => fs.accessSync(dir));
  await t("glob", async () => process.versions.bun ? [...new Bun.Glob("**/*").scanSync({ cwd: dir, dot: true })] : 0);
  const file = path.join(dir, "opencode", "plugins", "juno.js");
  await t("file read", () => fs.readFileSync(file, "utf8").length);
  await t("file stat", () => fs.statSync(file).isFile());
  await t("import", async () => Object.keys(await import("file:///" + file.replaceAll("\\", "/"))));
  await t("write file", () => fs.appendFileSync(file, "//x"));
  await t("new file", () => fs.writeFileSync(path.join(dir, "opencode", "plugins", "new.js"), "x"));
  await t("rename dir", () => { fs.renameSync(path.join(dir, "opencode"), path.join(dir, "was")); fs.renameSync(path.join(dir, "was"), path.join(dir, "opencode")); });
  await t("rename whole", () => { fs.renameSync(dir, dir + "-was"); fs.renameSync(dir + "-was", dir); });
}
