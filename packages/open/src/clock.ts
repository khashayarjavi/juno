/** The time as engine `open` reads it: the machine's own, or a test's, so nothing it proves waits for a real clock (D-465). */
export type Clock = { readonly now: () => number; /** Runs `work` in `ms`; answers how it is called off. */ readonly after: (ms: number, work: () => void) => () => void };

export const machineClock: Clock = {
  now: () => Date.now(),
  after: (ms, work) => {
    const timer = setTimeout(work, ms);
    return () => clearTimeout(timer);
  },
};

/** What `work` comes to, or null as soon as `signal` is aborted; `work` itself goes on. */
export async function unlessAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T | null> {
  if (signal.aborted) return null;
  let off = (): void => undefined;
  const aborted = new Promise<null>((resolve) => {
    const over = (): void => resolve(null);
    signal.addEventListener("abort", over, { once: true });
    off = (): void => signal.removeEventListener("abort", over);
  });
  return Promise.race([work, aborted]).finally(off);
}
