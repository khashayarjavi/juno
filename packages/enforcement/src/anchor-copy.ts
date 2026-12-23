import { type Anchor, AnchorDisagreesError, type AnchorPublisher, anchorPath } from "../../journal/src/index.js";

/**
 * The copies of the anchors in the operator's public repository (P3A-R7; D-699): an option, made in the background. No
 * call, no session and no start ever waits for one. When the repository cannot be reached, JUNO says so once, works on,
 * and tries again later and later. What it holds is compared with the journal the first time it answers in a run, and
 * after every failure; at every copy it must still hold every anchor it ever held, unchanged. A repository that contradicts the journal, or that no longer holds what it was given, stops every
 * session, as a contradiction found at a start does.
 */
export type AnchorCopies = {
  readonly to: AnchorPublisher;
  /** The least time between two copies, and the longest between two tries while the repository does not answer. */
  readonly everyMs: () => number;
  readonly mostMs: () => number;
  /** How long a service's stop may take for the last copy. */
  readonly atStopMs: () => number;
  /** Calls `work` once, `ms` from now, unless cancelled. The system's own timer, never keeping the process alive, when absent. */
  readonly after?: (ms: number, work: () => Promise<void>) => () => void;
};

/** What the copier asks of the session layer that anchors. */
export type CopiedJournal = {
  /** The records to read from the repository, by their digests. */
  readonly tasks: () => readonly string[];
  /** Why what the repository holds contradicts this journal, or null. */
  readonly contradiction: (held: ReadonlyMap<string, readonly unknown[]>) => string | null;
  /** The anchors kept on this machine that are not at one of the paths `held`. */
  readonly missingFrom: (held: ReadonlySet<string>) => Anchor[];
  readonly contradicted: (why: string) => void;
  readonly say: (line: string) => void;
};

const timer = (ms: number, work: () => Promise<void>): (() => void) => {
  const handle = setTimeout(() => void work(), ms);
  handle.unref();
  return () => clearTimeout(handle);
};

export class AnchorCopier {
  readonly #copies: AnchorCopies;
  readonly #journal: CopiedJournal;
  /** What the repository still lacks; null while that is not known (no answer yet, or a copy that failed). */
  #lacking: Anchor[] | null = null;
  #cancel: (() => void) | null = null;
  #running: Promise<void> | null = null;
  #ended = false;
  /** How long the last failure had this wait, or null while the repository answers. */
  #waited: number | null = null;

  constructor(copies: AnchorCopies, journal: CopiedJournal) {
    this.#copies = copies;
    this.#journal = journal;
  }

  /** The first copy, now, also when an anchor made while the journal was opened had one planned for later. */
  start(): void {
    this.#unplan();
    this.#next(0);
  }

  /** One more anchor is kept on this machine: it goes with the next copy. */
  kept(anchor: Anchor): void {
    this.#lacking?.push(anchor);
    if (this.#running === null) this.#next(this.#copies.everyMs());
  }

  /**
   * A service's stop: one last copy, so that the operator's check against the public repository finds everything, for at
   * most `atStopMs`, and none at all while the repository does not answer. What is still running then is ended.
   */
  async finish(): Promise<void> {
    this.#unplan();
    const cancel = (this.#copies.after ?? timer)(this.#copies.atStopMs(), () => {
      this.end();
      return Promise.resolve();
    });
    if (this.#running !== null) await this.#running;
    this.#unplan();
    if (!this.#ended && this.#waited === null && (this.#lacking === null || this.#lacking.length > 0)) await this.#copy();
    cancel();
    this.end();
  }

  /** No copy starts from now on, and one in hand is ended. */
  end(): void {
    this.#ended = true;
    this.#unplan();
    this.#copies.to.end();
  }

  #unplan(): void {
    this.#cancel?.();
    this.#cancel = null;
  }

  #next(ms: number): void {
    if (this.#ended || this.#cancel !== null) return;
    this.#cancel = (this.#copies.after ?? timer)(ms, () => {
      this.#cancel = null;
      this.#running = this.#copy().finally(() => {
        this.#running = null;
        if (this.#waited !== null) this.#next(this.#waited);
        else if (this.#lacking !== null && this.#lacking.length > 0) this.#next(this.#copies.everyMs());
      });
      return this.#running;
    });
  }

  async #copy(): Promise<void> {
    try {
      if (this.#lacking === null) {
        const held = await this.#copies.to.held(this.#journal.tasks());
        if (this.#ended) return;
        const contradiction = this.#journal.contradiction(held);
        if (contradiction !== null) throw new AnchorDisagreesError(contradiction);
        const paths = new Set([...held].flatMap(([task, anchors]) => anchors.map((anchor) => anchorPath(task, (anchor as Anchor).seq))));
        this.#lacking = this.#journal.missingFrom(paths);
      }
      const batch = this.#lacking;
      this.#lacking = [];
      await this.#copies.to.publish(batch);
      if (this.#waited !== null) this.#journal.say("your public anchor repository answers again, and has every anchor it lacked");
      this.#waited = null;
    } catch (error: unknown) {
      this.#lacking = null;
      if (this.#ended) return;
      const why = error instanceof Error ? error.message : String(error);
      if (error instanceof AnchorDisagreesError) {
        this.#waited = null;
        this.#journal.say(`every session is stopped: your public anchor repository and this journal do not agree: ${why}`);
        this.#journal.contradicted(why);
        // The clone on this machine then shows what the repository holds, for the operator's own check; nothing is copied.
        await this.#copies.to.publish([]).catch(() => undefined);
        this.end();
        return;
      }
      if (this.#waited === null) this.#journal.say(`the anchors could not be copied to your public repository: ${why}. JUNO works on: every anchor is kept on this machine, and is copied once the repository answers`);
      this.#waited = Math.min(Math.max(this.#waited === null ? 0 : this.#waited * 2, this.#copies.everyMs()), this.#copies.mostMs());
    }
  }
}
