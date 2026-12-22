import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ID, type ServerDefinition } from "../../../service/src/index.js";
import { PackageRefusal } from "../refusal.js";

const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * THE keeping of the tool servers' keys (Phase 2 Increment 2.4 item 6; D-413): each in a file of its own that the
 * service's account alone reads, in a folder apart from the packages' store, which other accounts read. A key is read
 * only to give it to its own server; no list, note or error holds one.
 */
export class ServerKeys {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  has(server: string, key: string, address: string): boolean {
    return this.read(server, key, address) !== null;
  }

  /** A server's key, given for this very `address` (empty for a program on this PC); null when he gave none for it. */
  read(server: string, key: string, address: string): string | null {
    const file = this.#file(server, key);
    if (!existsSync(file)) return null;
    const [given, value = ""] = readFileSync(file, "utf8").split("\n");
    return given === address && value !== "" ? value : null;
  }

  /** Keeps a key, whole or not at all. The refusal never repeats what was given. */
  keep(server: string, key: string, address: string, value: string): void {
    if (!/^[\x21-\x7e]{1,4096}$/.test(value)) throw new PackageRefusal("that does not look like a key: it is empty, has spaces or other characters in it, or is too long");
    const file = this.#file(server, key);
    for (const folder of [this.#root, join(this.#root, server)]) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      chmodSync(folder, 0o700);
    }
    const next = `${file}.new`;
    rmSync(next, { force: true });
    writeFileSync(next, `${address}\n${value}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(next, 0o600);
    renameSync(next, file);
  }

  drop(server: string, key: string): void {
    rmSync(this.#file(server, key), { force: true });
  }

  /** Deletes every key of a server: its package was removed. */
  forget(server: string): void {
    if (ID.test(server)) rmSync(join(this.#root, server), { recursive: true, force: true });
  }

  /** Deletes the keys of every server that is not installed. */
  sweep(installed: ReadonlySet<string>): void {
    if (existsSync(this.#root)) for (const server of readdirSync(this.#root)) if (!installed.has(server)) this.forget(server);
  }

  #file(server: string, key: string): string {
    if (!ID.test(server) || !NAME.test(key)) throw new PackageRefusal("that is no key of a tool server");
    return join(this.#root, server, `${key}.key`);
  }
}

/** The address a server's keys are for: a package that moves to another one needs them given again. */
export function keyAddress(server: ServerDefinition): string {
  return "url" in server ? server.url : "";
}
