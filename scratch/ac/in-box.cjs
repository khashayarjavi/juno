"use strict";
const fs = require("node:fs");
const binding = process.binding("fs");
const plain = (path) => String(path).replace(/^\\\\\?\\/, "").replace(/\\+$/, "").toLowerCase();
const above = new Set();
const { dirname } = require("node:path");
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
