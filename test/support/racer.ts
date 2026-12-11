import { execFile } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * D-227's trap, raced on any machine (D-465): a program of the Claude Code user's swaps the name `x` in a folder between
 * the user's own file and a link to a file of the runner's, while JUNO lists or copies the folder.
 *
 * The race is paced by the test's own events, never by a clock: each time the test says it finished a listing
 * (`listed()`), the racer swaps `x` once, at once, so the swap races the start of the next listing, and `x` holds each
 * state for about one listing. A free-running racer on one CPU swaps many times inside every listing, so a listing there
 * never finds `x` settled as the user's file and the check of the leak would hold vacuously; paced, each way is found on
 * any machine. After `free()`, the racer swaps without pause until it is stopped, as D-227's racer did.
 *
 * The racer swaps until `stop()`, which the test calls in a `finally`; it writes an exit file however it ends, so a test
 * looping on its outcomes reads `exited()` and never waits on a racer that is gone (D-465 item 3).
 */
export function startRacer(dir: string, folder: string, secret: string): { readonly listed: () => void; readonly free: () => void; readonly exited: () => boolean; readonly stop: () => Promise<void> } {
  const program = join(dir, "racer.mjs");
  const stopFile = join(dir, "racer.stop");
  const exitedFile = join(dir, "racer.exited");
  const turnFile = join(dir, "racer.turn");
  writeFileSync(program, [
    'import { existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";',
    "const [folder, secret, stop, exited, turn] = process.argv.slice(2);",
    'process.on("exit", () => writeFileSync(exited, ""));',
    'writeFileSync(folder + "/.f", "agent");',
    "let file = true;",
    "const swap = () => {",
    '  if (file) { renameSync(folder + "/.f", folder + "/x"); writeFileSync(folder + "/.f", "agent"); }',
    '  else { symlinkSync(secret, folder + "/.l"); renameSync(folder + "/.l", folder + "/x"); }',
    "  file = !file;",
    "};",
    "swap();",
    'let last = "";',
    "while (!existsSync(stop)) {",
    '  let now = "";',
    "  try { now = readFileSync(turn, \"utf8\"); } catch {}",
    '  if (now === "free") { swap(); swap(); continue; }',
    '  if (now === "" || now === last) continue;',
    "  last = now;",
    "  swap();",
    "}",
  ].join("\n"));
  let listings = 0;
  const done = new Promise<void>((resolve) => {
    execFile(process.execPath, [program, folder, secret, stopFile, exitedFile, turnFile], () => resolve());
  });
  return {
    // Each turn is written whole and then renamed into place, so the racer never reads a turn half written (an empty read
    // would count as a turn of its own and swap twice).
    listed: () => {
      listings += 1;
      writeFileSync(`${turnFile}.next`, String(listings));
      renameSync(`${turnFile}.next`, turnFile);
    },
    free: () => {
      writeFileSync(`${turnFile}.next`, "free");
      renameSync(`${turnFile}.next`, turnFile);
    },
    exited: () => existsSync(exitedFile),
    stop: async () => {
      writeFileSync(stopFile, "");
      await done;
    },
  };
}
