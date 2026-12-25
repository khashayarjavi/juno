/**
 * What a Node.js program in JUNO's own Windows box hears before it starts (D-760): container.ts reads this file and hands it on
 * as text, since a program there could not load it.
 *
 * Node.js looks at each folder above a file to know the file's real name, from the drive on. Windows lets a container look
 * at none of them, and Node.js then loads no file at all. So for exactly those folders it is told what it would find
 * there: a folder, no link. It reads nothing of them, and learns nothing of what is in them.
 */
import fs from "node:fs";
import { registerHooks } from "node:module";
import { dirname } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const binding = process.binding("fs");
const plain = (path) => String(path).replace(/^\\\\\?\\/, "").replace(/\\+$/, "").toLowerCase();
/** The folders the box may use: container.ts writes them here. */
const roots = [];
const above = new Set();
for (const root of roots) for (let at = dirname(root); ; at = dirname(at)) {
  above.add(plain(at));
  if (at === dirname(at)) break;
}
for (const name of ["lstat", "stat"]) {
  const real = binding[name];
  binding[name] = function (path, ...rest) {
    return real.call(this, typeof path === "string" && above.has(plain(path)) ? roots[0] : path, ...rest);
  };
}

// The system's own word for a real name is refused too, before Windows 11: then Node.js finds it by itself.
const { realpathSync } = fs;
const { realpath } = binding;
const refused = (error) => ["EPERM", "EACCES"].includes(error?.code);
binding.realpath = function (path, encoding, request) {
  if (request === undefined) {
    try {
      return realpath.call(this, path, encoding);
    } catch (error) {
      if (!refused(error)) throw error;
      return realpathSync(path);
    }
  }
  if (typeof request.oncomplete === "function") {
    const { oncomplete } = request;
    request.oncomplete = function (error, found) {
      if (!refused(error)) return oncomplete.call(this, error, found);
      let real;
      try {
        real = realpathSync(path);
      } catch (other) {
        return oncomplete.call(this, other);
      }
      return oncomplete.call(this, null, real);
    };
    return realpath.call(this, path, encoding, request);
  }
  return realpath.call(this, path, encoding, request).catch((error) => {
    if (!refused(error)) throw error;
    return realpathSync(path);
  });
};

// A program's own first file was taken by its name (--preserve-symlinks-main), before any of this was here.
registerHooks({
  resolve: (named, context, next) => {
    const found = next(named, context);
    return context.parentURL === undefined && found.url.startsWith("file:") ? { ...found, url: pathToFileURL(realpathSync(fileURLToPath(found.url))).href } : found;
  },
});
