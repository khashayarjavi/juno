import type { DraftAnswer } from "../../service/src/index.js";

/**
 * THE shell's contract (R1; D-1004): what shows the page and does what only the system can. A driver of it is thin: it
 * decides nothing, and any driver that passes `shellConformance` may take another's place.
 */
export const SHELL_CONTRACT_VERSION = "1.0.0";

export type Shell = {
  readonly version: string;
  readonly name: string;
  /**
   * Opens the window on `page.start`. Every address the page names is answered by `page.file` alone, with its headers.
   * The page has `window.juno` (a `BridgePort`) before its first script runs. The window goes nowhere else, opens no
   * other window, and grants the page nothing (no camera, no files, no notifications). `RTCPeerConnection` is in no frame
   * of it: the content policy does not reach that one way to the network.
   */
  readonly open: (page: { readonly start: string; readonly file: (address: string) => { readonly body: string; readonly headers: Readonly<Record<string, string>> } | null; readonly heard: (text: string) => void }) => Promise<ShellWindow>;
  /** Opens an address in the system's browser. The bridge has already refused what is not a web address. */
  readonly openLink: (address: string) => Promise<void>;
  /** The system's own folder window: the folder he picked, or null when he closed it. */
  readonly pickFolder: () => Promise<string | null>;
  /** The platform's own approval (R4): shows him the draft's words and answers his signature, or null when he did not approve. */
  readonly approve: (draft: DraftAnswer) => Promise<string | null>;
};

export type ShellWindow = {
  readonly send: (text: string) => void;
  /** Settles once the window is closed. */
  readonly closed: Promise<void>;
  readonly close: () => Promise<void>;
};
