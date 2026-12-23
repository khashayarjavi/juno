import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import type { InstallResult, NoteEntry, ServiceJournal } from "../../service/src/index.js";
import { Extensions, type ExtensionsOptions } from "./control.js";
import { ServerKeys } from "./mcp/keys.js";
import type { ServerHost } from "./mcp/servers.js";
import { SYSTEM_GIT } from "./git.js";
import type { SecretCheck } from "./package.js";
import type { PluginHost } from "./plugin.js";
import type { PackageLimits } from "./parameters.js";
import { receiveUpload } from "./upload.js";

/**
 * The conformance suite for packages (plan item 8), as engines have theirs: a package is taken through its whole life
 * on a scratch store with a scratch journal, and every step is judged from outside: from the store's files and the
 * journal, not from what the code under test says of itself.
 */

/** One file of a package under test; `mode` is its Unix mode (a link is 0o120777, its content the target). */
export type FixtureFile = { readonly path: string; readonly content: string | Buffer; readonly mode?: number };
/** A package at one version, and the version after it. */
export type PackageFixture = { readonly files: readonly FixtureFile[]; readonly next: readonly FixtureFile[] };
export type PackageConformance = { readonly ok: boolean; readonly checks: readonly { readonly name: string; readonly ok: boolean; readonly detail: string }[] };

/** A zip file of these files, stored as they are. */
export function packZip(files: readonly FixtureFile[]): Buffer {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const { path, content, mode = 0o100644 } of files) {
    const name = Buffer.from(path, "utf8");
    const bytes = Buffer.from(content);
    const facts = Buffer.alloc(26);
    facts.writeUInt16LE(20, 0);
    facts.writeUInt16LE(0x0800, 2);
    facts.writeUInt32LE(crc32(bytes), 10);
    facts.writeUInt32LE(bytes.length, 14);
    facts.writeUInt32LE(bytes.length, 18);
    facts.writeUInt16LE(name.length, 22);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE((mode << 16) >>> 0, 6);
    rest.writeUInt32LE(at, 10);
    list.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 3]), facts, rest, name);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), facts, name, bytes]);
    parts.push(local);
    at += local.length;
  }
  const listed = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, listed, end]);
}

/** Everything in a folder, by path, with its content. */
function contents(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .map((entry): [string, string] => [relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"), entry.isFile() ? readFileSync(join(entry.parentPath, entry.name)).toString("base64") : "folder"])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/** A store's tool servers when none may start or be reached: what installs, turns on and removes packages needs none. */
export function noServers(root: string): ServerHost {
  return { local: null, remote: () => Promise.reject(new Error("no server is reached here")), keys: new ServerKeys(`${root}-keys`), limits: () => ({ startMs: 0, callMs: 0, bytes: 0, tools: 0 }) };
}

/** The same for a store's plugins. */
export function noPlugins(): PluginHost {
  return { local: null, limits: () => ({ startMs: 0, answerMs: 0, bytes: 0 }), order: () => [] };
}

export async function runPackageConformance(fixture: PackageFixture, options: { readonly limits: PackageLimits; readonly secret: SecretCheck; readonly values?: ExtensionsOptions["values"] }): Promise<PackageConformance> {
  const root = mkdtempSync(join(tmpdir(), "juno-package-conformance-"));
  const entries: NoteEntry[] = [];
  const journal: ServiceJournal = { record: (_record, note) => entries.push({ seq: entries.length, note }), read: () => entries };
  const open = (): Extensions => new Extensions({ root, journal, limits: () => options.limits, values: options.values ?? (() => []), secret: options.secret, git: SYSTEM_GIT, servers: noServers(root), plugins: noPlugins() });
  const checks: { name: string; ok: boolean; detail: string }[] = [];
  const check = (name: string, ok: boolean, detail = ""): void => void checks.push({ name, ok, detail: ok ? "" : detail });
  try {
    let extensions = open();
    const install = async (files: readonly FixtureFile[]): Promise<InstallResult> => extensions.install({ upload: await receiveUpload(Readable.from([packZip(files)]), join(root, "inbox"), { kind: "folder", place: "C:\\packages\\fixture" }, options.limits.sourceBytes) });
    const clean = contents(root);
    const first = await install(fixture.files);
    if (first.outcome !== "installed") throw new Error(`the first install answered ${first.outcome}`);
    const { name, hash, version } = first.package;
    check("it installs, off everywhere", !first.package.on.everywhere && first.package.on.projects.length === 0 && extensions.loaded("a-project").length === 0, "it was on without the operator");
    const kept = contents(join(root, "kept", hash, "files"));
    check("its files are kept as they came", fixture.files.every((file) => kept[file.path] === Buffer.from(file.content).toString("base64")), "a file differs from what was sent");
    check("it is listed", extensions.list().some((view) => view.name === name && view.version === version), "the list does not name it");
    await extensions.enable(name, hash, "a-project");
    check("it is on where it was turned on, and nowhere else", extensions.loaded("a-project")[0]?.name === name && extensions.loaded("a-project").every((loaded) => loaded.hash === hash) && extensions.loaded("another").length === 0, "it is on in the wrong place");
    const second = await install(fixture.next);
    if (second.outcome === "waiting") {
      check("the old version works on while an upgrade that asks for more waits", extensions.loaded("a-project")[0]?.hash === hash, "the old version stopped");
      await extensions.decide(name, second.package.waiting?.hash ?? "", true);
    }
    const upgraded = extensions.show(name);
    check("it upgrades", upgraded.hash !== hash && upgraded.before === version && extensions.loaded("a-project")[0]?.hash === upgraded.hash && extensions.loaded("a-project").every((loaded) => loaded.hash === upgraded.hash), "the new version is not in use");
    const before = extensions.show(name);
    extensions = open();
    check("a restart changes nothing", isDeepStrictEqual(extensions.show(name), before), "the package reads differently after a restart");
    await extensions.back(name);
    check("it goes back to the version before", extensions.loaded("a-project")[0]?.hash === hash, "the version before is not in use");
    await extensions.remove(name);
    check("it is removed whole", extensions.list().length === 0 && isDeepStrictEqual(contents(root), clean), "something of it stayed in the store");
  } catch (error: unknown) {
    check("its life runs to the end", false, error instanceof Error ? error.message : String(error));
  } finally {
    // The store seals its folders; opening them again is the owner's to do.
    new Extensions({ root, journal: { record: () => 0, read: () => [] }, limits: () => options.limits, values: options.values ?? (() => []), secret: options.secret, git: SYSTEM_GIT, servers: noServers(root), plugins: noPlugins() }).list();
    rmSync(root, { recursive: true, force: true });
  }
  return { ok: checks.every(({ ok }) => ok), checks };
}
