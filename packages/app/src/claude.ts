import { PassThrough, type Readable, type Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";

/** Claude Code's own sign-in, as the installed JUNO runs it (3A's D-712): what it says goes out, and what he answers goes in. */
export type ClaudeAccount = {
  /** Null where this JUNO has no Claude, or cannot start it to ask. */
  readonly signedIn: () => Promise<boolean | null>;
  /** Its exit code: 0 once he is signed in. */
  readonly signIn: (input: Readable, output: Writable) => Promise<number>;
};

/** A sign-in under way. */
type Under = { readonly input: PassThrough; readonly ended: Promise<number>; address: string | null; text: string };

/**
 * One sign-in at a time, for a page (D-1020). It shows an address and waits for the code the address's page gives. The
 * page is given that address alone and hands in the code; the sign-in itself stays with Claude Code. A page that asks
 * again while one is under way joins it.
 */
export class ClaudeSignIn {
  readonly #account: ClaudeAccount;
  readonly #shows: (address: string) => void;
  #under: Under | null = null;

  constructor(account: ClaudeAccount, shows: (address: string) => void) {
    this.#account = account;
    this.#shows = shows;
  }

  signedIn(): Promise<boolean | null> {
    return this.#account.signedIn();
  }

  /** Settles once he is signed in; throws what Claude Code said last when it did not work. */
  async signIn(): Promise<void> {
    const under = (this.#under ??= this.#begin());
    if (under.address !== null) this.#shows(under.address);
    const code = await under.ended;
    if (code !== 0) throw new Error(under.text.trim().split("\n").at(-1) ?? "");
  }

  /** The code he pasted; false when no sign-in waits for one. */
  give(code: string): boolean {
    if (this.#under === null || this.#under.address === null) return false;
    // What it says from here on is its answer to this code.
    this.#under.text = "";
    this.#under.input.write(`${code}\n`);
    return true;
  }

  /** Ends a sign-in that is under way, as the app closes: Claude Code hears that nobody answers any more. */
  end(): void {
    this.#under?.input.end();
  }

  #begin(): Under {
    const [input, output] = [new PassThrough(), new PassThrough({ encoding: "utf8" })];
    const under: Under = { input, address: null, text: "", ended: this.#account.signIn(input, output).finally(() => void (this.#under = null)) };
    output.on("data", (said: string) => {
      under.text += stripVTControlCharacters(said);
      // An address is whole once something stands after it.
      const address = /https:\/\/\S+(?=\s)/.exec(under.text)?.[0];
      if (address === undefined || under.address !== null) return;
      under.address = address;
      this.#shows(address);
    });
    return under;
  }
}
