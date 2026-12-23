/**
 * The real task of an engine (Phase 2 Increment 2.9 item 3; D-667): what the service answers when it is asked to prove
 * that an engine the operator has set up does real work, with a tool call that ran, and not only that it is signed in.
 */
export type TaskReport = {
  readonly ok: boolean;
  /** The model that was asked. */
  readonly model: string;
  readonly steps: { readonly read: boolean; readonly edit: boolean; readonly undo: boolean };
  /** What happened, in plain words: what it did, or what failed. */
  readonly says: string;
};

/** Runs the real task on `engine` with `model`, for at most `seconds`; the host of the engines gives it. */
export type EngineTasks = (engine: string, model: string, seconds: number) => Promise<TaskReport>;
