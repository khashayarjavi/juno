/** The time as engine `open` reads it: the machine's own, or a test's, so nothing it proves waits for a real clock (D-465). */
export type Clock = { readonly now: () => number; /** Runs `work` in `ms`; answers how it is called off. */ readonly after: (ms: number, work: () => void) => () => void };

export const machineClock: Clock = {
  now: () => Date.now(),
  after: (ms, work) => {
    const timer = setTimeout(work, ms);
    return () => clearTimeout(timer);
  },
};
