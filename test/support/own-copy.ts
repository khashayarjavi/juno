import { programSealedLauncher } from "../../packages/enforcement/src/index.js";

/** Lets Node run a program of this repository as it is written: each `./x.js` it imports is the `./x.ts` beside it. */
export const OWN_SOURCES = `data:text/javascript,${encodeURIComponent(
  'import { registerHooks } from "node:module"; registerHooks({ resolve(name, context, next) { try { return next(name, context); } catch (error) { if (!name.startsWith(".") || !name.endsWith(".js")) throw error; return next(name.slice(0, -3) + ".ts", context); } } });',
)}`;

/** JUNO's own workspace copy (D-684), its real process, on this repository's sources. */
export const ownCopy = (timeoutMs?: number): ReturnType<typeof programSealedLauncher> => programSealedLauncher({ node: ["--import", OWN_SOURCES], ...(timeoutMs === undefined ? {} : { timeoutMs }) });
