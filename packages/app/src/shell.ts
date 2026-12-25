/**
 * THE shell's contract (R1; D-1004, D-1018): what shows the pages and does what only the system can. A driver of it is
 * thin: it decides nothing, and any driver that passes `shellConformance` may take another's place.
 */
export const SHELL_CONTRACT_VERSION = "2.0.0";

/** A page, and who hears it. */
export type ShellPage = {
  readonly start: string;
  readonly file: (address: string) => { readonly body: string | Uint8Array; readonly headers: Readonly<Record<string, string>> } | null;
  readonly heard: (text: string) => void;
};

/** One kind of file to pick: its name, as he reads it, and its endings without the dot. */
export type FileKind = { readonly name: string; readonly endings: readonly string[] };

export type Shell = {
  readonly version: string;
  readonly name: string;
  /**
   * Opens the window on `page.start`. Every address the page names is answered by `page.file` alone, with its headers.
   * The page has `window.juno` (a `BridgePort`) before its first script runs. The window goes nowhere else, opens no
   * other window, and grants the page nothing (no camera, no files, no notifications). `RTCPeerConnection` is in no frame
   * of it: the content policy does not reach that one way to the network.
   */
  readonly open: (page: ShellPage) => Promise<ShellWindow>;
  /**
   * Opens a second window over the first, on a page of its own and under the same rules; one at a time. The two pages
   * share nothing: neither hears the other, finds the other, or can speak as the other.
   */
  readonly over: (page: ShellPage & { readonly title: string; readonly size: { readonly width: number; readonly height: number } }) => Promise<ShellWindow>;
  /** Opens an address in the system's browser. The bridge has already refused what is not a web address. */
  readonly openLink: (address: string) => Promise<void>;
  /** The system's own folder window: the folder he picked, or null when he closed it. */
  readonly pickFolder: () => Promise<string | null>;
  /** The system's own window for one file of a kind: the file he picked, or null when he closed it. */
  readonly pickFile: (kind: FileKind) => Promise<string | null>;
};

export type ShellWindow = {
  readonly send: (text: string) => void;
  /** Settles once the window is closed. */
  readonly closed: Promise<void>;
  readonly close: () => Promise<void>;
};
