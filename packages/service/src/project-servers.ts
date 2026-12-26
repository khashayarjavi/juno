/**
 * A project's own web server, as the Service API offers it (Phase 3A Increment 3A.5; the director's ruling 8 of
 * 2026-12-23): the operator builds web shops with AI, and looks at them in his browser while he does. The program it runs
 * is the project's own, which an AI may have written, so it runs in the system's sandbox like an AI's; what hosts the
 * service brings the way (`ProjectServers`), and the service passes each request to it.
 */

/** A project's server: what it runs, where the browser finds it, and what it said last. */
export type ProjectServerView = {
  readonly project: string;
  /** The script of the project's package.json it runs. */
  readonly script: string;
  readonly alive: boolean;
  /** The address to open in the browser, once the server said where it listens. */
  readonly address: string | null;
  /** The last lines it printed, made safe for a screen. */
  readonly says: readonly string[];
  /** The secret files it may read (D-770). */
  readonly files: readonly string[];
};

/** A project whose server starts, and the secret files of it he lets that server read (D-770), by their paths in it. */
export type ServedProject = { readonly id: string; readonly path: string; readonly files: readonly string[] };

export interface ProjectServers {
  /** Starts the project's server, and answers once it listens, has ended, or takes too long to say. One that runs stays. Throws, in plain words, when it cannot. */
  start(project: ServedProject, script: string): Promise<ProjectServerView>;
  /** Ends the project's server where it may read a file that is not among these any more. */
  only(project: string, files: readonly string[]): Promise<void>;
  /** The project's server as it is now; null when none was started. */
  show(project: string): ProjectServerView | null;
  /** Ends the project's server, and resolves once nothing of it is alive. */
  stop(project: string): Promise<void>;
  /** Ends every one: the service stops. */
  close(): void;
}
