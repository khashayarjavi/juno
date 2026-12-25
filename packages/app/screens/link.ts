import { BRIDGE_MAJOR, type BridgeError, type BridgeEvent, type BridgeOperation, type BridgePort } from "../src/bridge.js";

/** What the bridge or the service refused, with its own words. */
export class Refused extends Error {
  readonly code: string;
  constructor(error: BridgeError) {
    super(error.message);
    this.code = error.code;
  }
}

/** The page's end of the bridge. */
export class Link {
  readonly #port: BridgePort;
  readonly #waiting = new Map<number, { readonly done: (result: unknown) => void; readonly failed: (error: Error) => void }>();
  readonly #listeners = new Set<(event: BridgeEvent) => void>();
  /** What happened before anything on the page listened: the service may be there as soon as the page is. */
  readonly #early: BridgeEvent[] = [];
  #next = 1;

  constructor(port: BridgePort) {
    this.#port = port;
    port.listen((text) => {
      const message = JSON.parse(text) as { readonly event?: BridgeEvent; readonly id?: number; readonly ok?: boolean; readonly result?: unknown; readonly error?: BridgeError };
      if (message.event !== undefined) {
        if (this.#listeners.size === 0) this.#early.push(message.event);
        for (const listener of this.#listeners) listener(message.event);
        return;
      }
      const waiting = this.#waiting.get(message.id ?? 0);
      if (waiting === undefined) return;
      this.#waiting.delete(message.id ?? 0);
      if (message.ok === true) waiting.done(message.result);
      else waiting.failed(new Refused(message.error ?? { code: "internal", message: "" }));
    });
  }

  ask<T>(op: BridgeOperation, args: Readonly<Record<string, unknown>> = {}): Promise<T> {
    const id = this.#next++;
    return new Promise<T>((done, failed) => {
      this.#waiting.set(id, { done: (result) => done(result as T), failed });
      this.#port.send(JSON.stringify({ bridge: BRIDGE_MAJOR, id, op, args }));
    });
  }

  /** Hears every event, until the answer is called. */
  onEvent(listener: (event: BridgeEvent) => void): () => void {
    this.#listeners.add(listener);
    for (const event of this.#early.splice(0)) listener(event);
    return () => this.#listeners.delete(listener);
  }
}
