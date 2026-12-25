import fs from "node:fs";
import { dirname } from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const binding = process.binding("fs");
const plain = (path) => String(path).replace(/^\\\\\?\\/, "").replace(/\\+$/, "").toLowerCase();
const above = new Set();
const roots = (process.env.JUNO_BOX_ROOTS ?? "").split(";").filter((each) => each !== "");
for (const root of roots) for (let at = dirname(root); ; at = dirname(at)) { above.add(plain(at)); if (at === dirname(at)) break; }
const stand = roots[0];
for (const name of ["lstat", "stat"]) {
  const real = binding[name];
  binding[name] = function (path, ...rest) { return real.call(this, typeof path === "string" && above.has(plain(path)) ? stand : path, ...rest); };
}
const { realpath } = binding;
const { realpathSync } = fs;
binding.realpath = function (path, encoding, req) {
  if (req === undefined) { try { return realpath.call(this, path, encoding); } catch (error) { if (error.code !== "EPERM") throw error; return realpathSync(path); } }
  if (typeof req === "object" || req.oncomplete !== undefined) {
    const { oncomplete } = req;
    if (oncomplete) req.oncomplete = function (error, found) { if (error?.code === "EPERM") { try { return oncomplete.call(this, null, realpathSync(path)); } catch (other) { return oncomplete.call(this, other); } } return oncomplete.call(this, error, found); };
    return realpath.call(this, path, encoding, req);
  }
  return realpath.call(this, path, encoding, req).catch((error) => { if (error.code !== "EPERM") throw error; return realpathSync(path); });
};

// The program's own first file was taken by its name (--preserve-symlinks-main), before this was here: it is what the name leads to.
registerHooks({ resolve: (named, context, next) => { const found = next(named, context); return context.parentURL === undefined && found.url.startsWith("file:") ? { ...found, url: pathToFileURL(fs.realpathSync(fileURLToPath(found.url))).href } : found; } });
