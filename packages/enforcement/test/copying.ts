import type { Anchoring } from "../src/index.js";

/**
 * The copies to the public repository, made when the test says so and never by a clock (D-465): `next()` runs the copy
 * that is due, whatever its delay, and answers that delay once it has ended; null when none is due.
 */
export class CopiesByHand {
  #due: { readonly ms: number; readonly work: () => Promise<void> } | null = null;

  #planned: (() => void)[] = [];

  of(anchoring: Anchoring): Anchoring {
    if (anchoring.copies === undefined) return anchoring;
    return {
      ...anchoring,
      copies: {
        ...anchoring.copies,
        after: (ms, work) => {
          const due = { ms, work };
          this.#due = due;
          for (const told of this.#planned.splice(0)) told();
          return () => {
            if (this.#due === due) this.#due = null;
          };
        },
      },
    };
  }

  /** Settles once one is due. */
  async due(): Promise<void> {
    if (this.#due === null) await new Promise<void>((resolve) => this.#planned.push(resolve));
  }

  async next(): Promise<number | null> {
    const due = this.#due;
    this.#due = null;
    if (due === null) return null;
    await due.work();
    return due.ms;
  }
}
