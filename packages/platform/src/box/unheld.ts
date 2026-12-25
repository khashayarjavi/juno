import { randomBytes } from "node:crypto";
import process from "node:process";
import { LAUNCH_MARK } from "../linux/agent-launcher.mjs";
import type { BoxKeeper, Boxer } from "./boxed.js";

/**
 * Level Basic (spec/architecture.md §5.6; Phase 3A Increment 3A.12; D-760): nothing of the system holds the program. It is
 * started the same way as in a box, with a home of its own and JUNO's one address over its input and output, so that an
 * engine works alike at every level; what it may do is JUNO's judgement of every call alone.
 */
export const UNHELD = "only JUNO's own judgement of every call holds an AI's program";

/** A start marks its programs, for each hands its environment on to what it starts. Ends what a start left alive, as far as the system tells it: a program that hides its environment goes on, for nothing holds it. */
function sweeper(mark: string, marked: (mark: string) => Promise<readonly number[]>): BoxKeeper {
  return {
    opened: () => undefined,
    // The first program is ended as any other; what it leaves is ended once it is over.
    end: () => false,
    ended: async () => {
      for (;;) {
        const left = await marked(mark);
        if (left.length === 0) return;
        for (const pid of left) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // It ended in this moment.
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    },
  };
}

/** `plain`: what every program of this system is told, and its home; `marked`: the programs alive that carry a mark. */
export function unheldBoxer(plain: (home: string) => Readonly<Record<string, string>>, marked: (mark: string) => Promise<readonly number[]>): Boxer {
  return {
    how: UNHELD,
    endsWhole: true,
    sharesLoopback: true,
    box: ([program = "", ...args], _port, cwd, given, { home }) => {
      const mark = randomBytes(12).toString("hex");
      return { program, args, cwd, env: { ...plain(home), ...given, [LAUNCH_MARK]: mark }, release: () => undefined, keeper: sweeper(mark, marked) };
    },
  };
}
