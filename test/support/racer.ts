import { execFile } from "node:child_process";
import { existsSync, renameSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * D-227's trap, raced on any machine (D-465): a program of the Claude Code user's swaps the name `x` in a folder between
 * the user's own file and a link to a file of the runner's, while JUNO lists or copies the folder.
 *
 * The race has two phases, each bounded by the test's own events, never by a clock:
 *
 * 1. Paced: each time the test says it finished a listing (`await listed()`), the racer swaps `x` once and says so; the
 *    test awaits that before it lists again, so `x` holds each state for one listing and each outcome is found on any
 *    machine. A free-running racer on one CPU swaps many times inside every listing, so no listing there finds `x`
 *    settled as the user's file and the check of the leak would hold vacuously.
 * 2. Free: after `free()`, the racer swaps without pause until it is stopped, as D-227's racer did, racing the listings.
 *
 * The racer swaps until `stop()`, which the test calls in a `finally`; it writes an exit file however it ends, so a test
 * looping on its outcomes reads `exited()` and never waits on a racer that is gone (D-465 item 3).
 */
export function startRacer(dir: string, folder: string, secret: string): { readonly listed: () => Promise<void>; readonly free: () => void; readonly exited: () => boolean; readonly stop: () => Promise<void> } {
  const program = join(dir, "racer.mjs");
  const stopFile = join(dir, "racer.stop");
  const exitedFile = join(dir, "racer.exited");
  const turnFile = join(dir, "racer.turn");
  writeFileSync(program, [
    'import { existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";',
    "const [folder, secret, stop, exited, turn] = process.argv.slice(2);",
    'process.on("exit", () => writeFileSync(exited, ""));',
    `const body = ${JSON.stringify(process.env["JUNO_RACER_EMPTY"] === "1" ? "" : "agent")};`,
    'writeFileSync(folder + "/.f", body);',
    "let file = true;",
    "const swap = () => {",
    '  if (file) { renameSync(folder + "/.f", folder + "/x"); writeFileSync(folder + "/.f", body); }',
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
    '  writeFileSync(turn + ".ack-" + now, "");',
    "}",
  ].join("\n"));
  let listings = 0;
  const done = new Promise<void>((resolve) => {
    execFile(process.execPath, [program, folder, secret, stopFile, exitedFile, turnFile], () => resolve());
  });
  return {
    // Each turn is written whole and then renamed into place, so the racer never reads a turn half written (an empty read
    // would count as a turn of its own and swap twice).
    // The swap's acknowledgement (or the racer's end) is the event the test awaits: a watch on the folder, never a poll.
    listed: () => {
      listings += 1;
      const ack = `${turnFile}.ack-${String(listings)}`;
      return new Promise<void>((resolve, reject) => {
        const settled = (): boolean => existsSync(ack) || existsSync(exitedFile);
        const watcher = watch(dir, () => {
          if (!settled()) return;
          watcher.close();
          resolve();
        });
        watcher.on("error", (error) => {
          watcher.close();
          reject(error);
        });
        writeFileSync(`${turnFile}.next`, String(listings));
        renameSync(`${turnFile}.next`, turnFile);
        // Watching first, then looking, so an acknowledgement made between the two is never missed.
        if (settled()) {
          watcher.close();
          resolve();
        }
      });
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
