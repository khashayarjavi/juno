import { createHash } from "node:crypto";
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CheckpointStore, GrantStore, HostPathResolver, HostReadView, SealedWorkspace, checkpointIgnore, enforcementDefaults, ignoreRules, isIgnored } from "../../enforcement/src/index.js";
import type { SessionLayer } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, openTestLayer, signed, unsealedLauncher } from "../../enforcement/test/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { type HookDecision, MediatedSessions, PathMap, type SessionRequest } from "../src/session.js";

// Phase 1 Increment 1.10 item 1 (layer L1; D-558, D-559, D-560): a project the size of a real Next.js repository with
// node_modules is admitted in an edit or build session, and its sessions work. The fixture is generated here, never
// committed: at least 50,000 files and 500 MiB. Its installed packages hold four native binaries of 128 MiB each, made
// as sparse files (their size is real; their blocks are not written), as a package manager's native packages are the
// bulk of a real node_modules' bytes: no byte of them may be read, so their content does not matter, and a checkpoint
// that read them would pass the byte bound and fail. Each test fails when its fix is removed: the folder checkpoint
// (D-136, 2,000 entries and 8 MiB) refuses this project at admission.

const PRINCIPAL = "alireza";
const T0 = new Date("2026-12-18T09:00:00.000Z");
const RUN = "real-repo";
const MIB = 1024 * 1024;

/** The fixture's shape (D-560): a Next.js app's source, its public files, git's internals, a build cache and node_modules. */
const SHAPE = { sourceFolders: 40, sourcePerFolder: 25, publicFiles: 20, gitObjects: 1000, cacheFiles: 500, packages: 1000, perPackage: 48, binaries: 4, binaryBytes: 128 * MIB };

let dir: string;
let work: string;
let project: string;
let layer: SessionLayer;
let sessions: MediatedSessions;
let store: CheckpointStore;
let uses = 0;
let admittedIn = 0;
const fixture = { files: 0, bytes: 0, kept: 0, keptFiles: 0 };

const sha = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");
const at = (...parts: string[]): string => join(project, ...parts);
const text = (...parts: string[]): string => readFileSync(at(...parts), "utf8");

/** Writes the fixture, and counts its files and bytes, and the files and folders the default ignore list keeps. */
function generate(): void {
  const put = (path: string, content: string | Buffer): void => {
    writeFileSync(path, content);
    fixture.files += 1;
    fixture.bytes += typeof content === "string" ? Buffer.byteLength(content) : content.length;
  };
  mkdirSync(project, { recursive: true });
  put(at("package.json"), JSON.stringify({ name: "shop", private: true, scripts: { build: "next build", test: "vitest" } }, null, 2));
  put(at("next.config.js"), "module.exports = { reactStrictMode: true };\n");
  put(at("tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }));
  put(at("README.md"), "# shop\n");
  put(at(".gitignore"), "# Next.js\n/.next/\n/node_modules\n*.log\n.env*.local\n");
  for (let folder = 0; folder < SHAPE.sourceFolders; folder += 1) {
    mkdirSync(at("src", "components", `c${String(folder)}`), { recursive: true });
    for (let file = 0; file < SHAPE.sourcePerFolder; file += 1) put(at("src", "components", `c${String(folder)}`, `f${String(file)}.tsx`), `export function C${String(folder)}x${String(file)}() {\n${"  return null; // body\n".repeat(60)}}\n`);
  }
  mkdirSync(at("public"));
  for (let file = 0; file < SHAPE.publicFiles; file += 1) put(at("public", `image${String(file)}.png`), Buffer.alloc(48 * 1024, file));
  for (let file = 0; file < SHAPE.gitObjects; file += 1) {
    const folder = at(".git", "objects", (file % 256).toString(16).padStart(2, "0"));
    mkdirSync(folder, { recursive: true });
    put(join(folder, sha(String(file)).slice(2)), `blob ${String(file)}\n`);
  }
  mkdirSync(at(".next", "cache", "webpack"), { recursive: true });
  for (let file = 0; file < SHAPE.cacheFiles; file += 1) put(at(".next", "cache", "webpack", `chunk${String(file)}.pack`), `cache ${String(file)}\n`);
  for (let pkg = 0; pkg < SHAPE.packages; pkg += 1) {
    const folder = at("node_modules", `pkg-${String(pkg)}`, "lib");
    mkdirSync(folder, { recursive: true });
    for (let file = 0; file < SHAPE.perPackage; file += 1) put(join(folder, `m${String(file)}.js`), `module.exports = ${String(pkg * 100 + file)};\n`);
  }
  mkdirSync(at("node_modules", "@next", "swc-linux-x64-gnu"), { recursive: true });
  for (let binary = 0; binary < SHAPE.binaries; binary += 1) {
    const path = at("node_modules", "@next", "swc-linux-x64-gnu", `next-swc.${String(binary)}.node`);
    const fd = openSync(path, "w");
    ftruncateSync(fd, SHAPE.binaryBytes);
    closeSync(fd);
    fixture.files += 1;
    fixture.bytes += statSync(path).size;
  }
  // The files and folders a checkpoint keeps under the default ignore list and this .gitignore (D-558), counted here.
  const rules = ignoreRules([...checkpointIgnore(enforcementDefaults()).patterns, "/.next/", "/node_modules", "*.log", ".env*.local"]);
  const count = (rel: string): void => {
    for (const entry of readdirSync(rel === "" ? project : at(rel), { withFileTypes: true })) {
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (isIgnored(rules, path, entry.isDirectory())) continue;
      fixture.kept += 1;
      if (entry.isDirectory()) count(path);
      else fixture.keptFiles += 1;
    }
  };
  count("");
}

function grant(id: string, capabilities: readonly string[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return signed({
    id,
    principal: PRINCIPAL,
    capability_selector: { capabilities: [...capabilities] },
    resource_scope: [{ kind: "path", prefix: "/work/project" }],
    data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" },
    issuance: "preissued",
    issued_by: PRINCIPAL,
    issued_at: new Date(T0.getTime() - 60_000).toISOString(),
    expires_at: new Date(T0.getTime() + 86_400_000).toISOString(),
    max_invocations: 1000,
    attenuation_parent: null,
    revoked_at: null,
    ...extra,
  });
}

/** A `build` project's session as the service asks for it (D-550): the project reversible, kept file by file (D-558). */
function request(session: string, checkpoint: "files" | "folder"): SessionRequest {
  return {
    session_id: session,
    principal: PRINCIPAL,
    attendance: "gated",
    ttl: 3_600_000,
    grants: ["grant-build", "grant-npm"],
    budget: { tool_calls: 500, wall_clock_ms: 3_600_000 },
    unmetered_accepted: true,
    provider_clearance: "internal",
    sources: [{ id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }],
    name_map: [],
    fixed_programs: [{ name: "npm", program: "/usr/bin/npm" }],
    reversible_workspaces: ["/work/project"],
    checkpoint,
  };
}

function open(): MediatedSessions {
  const grants = new GrantStore(TEST_ANCHOR);
  grants.add(grant("grant-build", ["cc.read", "cc.write", "cc.edit", "cc.patch"]));
  grants.add(grant("grant-npm", ["cc.bash.fixed"], { enumerated_targets: [{ field: "command", value: "npm run build" }, { field: "cwd", value: "/work/project" }] }));
  return new MediatedSessions({ commandShell: null, layer, grants, paths: new PathMap(work), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => T0, checkpoints: { workspace: new SealedWorkspace(work, unsealedLauncher), store } });
}

/** Asks; when JUNO did not deny, does what the harness would (`effect`), then reports the result. */
async function call(tool: string, input: Record<string, unknown>, effect: () => void, session = RUN): Promise<HookDecision> {
  uses += 1;
  const asked = { session_id: session, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: `toolu_${String(uses)}`, cwd: project };
  const decision = await sessions.preToolUse(asked);
  if (decision.decision === "deny") return decision;
  effect();
  expect(await sessions.postToolUse({ ...asked, hook_event_name: "PostToolUse", tool_response: { ok: true } })).toEqual({ recorded: true });
  return decision;
}

const notes = (session = RUN): Record<string, unknown>[] =>
  readTrajectory(layer.root, `session-${session}`)
    .filter((entry) => entry.kind === "note")
    .map((entry) => {
      const blob = readPayload(layer.root, entry.payload_ref);
      return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
    });
const ofType = (type: string, session = RUN): Record<string, unknown>[] => notes(session).filter((note) => note["type"] === type);

// The hang guards (D-471, D-560), sized from counted work on the slowest supported shape, the operator's disk (D-469:
// 300 operations a second, 150 MB/s), each about 3 times that work. The sealed program runs here as a plain process
// (no container start), and the checkpoint store does not flush, so the work is the disk operations below.
// - Writing the fixture: 50,529 files and about 1,300 folders, at most one write each when written back: 51,800 / 300
//   = 173 s, × about 3 = 518 s, rounded to 600 s. (The sparse binaries write no data; the rest is about 3 MiB.)
// - Removing it: the same 51,800 names, one write each at most: 173 s, × about 3, rounded to 600 s.
// - Admission: the folder checkpoint's refusal reads at most checkpoint.max_entries (20,000) names before it stops,
//   and the files checkpoint about 1,100 (1,068 kept and the ignored folders' own names): 21,100 reads / 300 = 70 s
//   cold, plus about 30 journal flushes; 71 s × about 3 = 213 s, rounded to 240 s.
// - A session test: the first shell capture reads 1,025 kept files and their 1,068 names and writes 1,026 contents
//   (2,093 reads and 1,026 writes), and the test journals about 60 flushes: 3,179 / 300 = 10.6 s, × about 3 = 32 s,
//   rounded to 40 s. Measured locally at half a CPU (the verify-slow shape): 1,120 ms (admission test), 1,072 ms.
const GENERATE_GUARD_MS = 600_000;
const ADMIT_GUARD_MS = 240_000;
const SESSION_GUARD_MS = 40_000;
const REMOVE_GUARD_MS = 600_000;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-real-repo-"));
  work = join(dir, "work");
  project = join(work, "project");
  const started = process.hrtime.bigint();
  generate();
  process.stdout.write(`D-560 measurement: the fixture (${String(fixture.files)} files, ${String(Math.round(fixture.bytes / MIB))} MiB; ${String(fixture.kept)} files and folders kept) written in ${(Number(process.hrtime.bigint() - started) / 1e6).toFixed(0)} ms\n`);
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the checkpoint store", path: join(dir, "checkpoints"), kind: "dir" }], clock: () => T0 });
  store = new CheckpointStore(join(dir, "checkpoints"));
  sessions = open();
}, GENERATE_GUARD_MS);

afterAll(() => {
  sessions.close();
  const started = process.hrtime.bigint();
  rmSync(dir, { recursive: true, force: true });
  process.stdout.write(`D-560 measurement: the fixture removed in ${(Number(process.hrtime.bigint() - started) / 1e6).toFixed(0)} ms\n`);
}, REMOVE_GUARD_MS);

describe("Increment 1.10 item 1: a real repository in a build project (D-558, D-559, D-560)", () => {
  // proves item 1 (the fixture's size): at least 50,000 files and 500 MiB, generated here
  it("is a fixture the size of a real Next.js repository with node_modules", () => {
    expect(fixture.files).toBeGreaterThanOrEqual(50_000);
    expect(fixture.bytes).toBeGreaterThanOrEqual(500 * MIB);
  });

  // proves item 1 (admission, D-558): the project is admitted, listed outside its ignored paths, keeping no byte; its
  // admission time is recorded and guarded (D-471, D-560). Fails with the fix removed: the folder checkpoint refuses it
  it("admits the project, listing only what is not ignored and keeping no byte", async () => {
    expect(await sessions.admit(request("folder-mode", "folder"))).toMatchObject({ admitted: false, failures: [expect.stringContaining("more than")] });
    const started = process.hrtime.bigint();
    const admitted = await sessions.admit(request(RUN, "files"));
    admittedIn = Number(process.hrtime.bigint() - started) / 1e6;
    process.stdout.write(`D-560 measurement: admission of the fixture in files mode took ${admittedIn.toFixed(0)} ms\n`);
    expect(admitted, JSON.stringify(admitted)).toMatchObject({ admitted: true });
    const [listing] = ofType("files_checkpoint");
    expect(listing).toMatchObject({ root: "/work/project", entries: fixture.keptFiles, uncaptured: [] });
    expect((listing?.["rules"] as string[]).slice(-4)).toEqual(["/.next/", "/node_modules", "*.log", ".env*.local"]);
    expect(readdirSync(join(dir, "checkpoints"))).toEqual([]);
  }, ADMIT_GUARD_MS);

  // proves item 1 (undo of an edit, of a write, and of a shell command's change; an ignored path left alone): each file
  // is kept before it is first changed, at a cost of what the change touches; the shell command's change is listed file
  // by file and undone like an edit's; what it did in node_modules and .next is never kept and never undone
  it("undoes a shell command's change, a write and an edit, file by file, and leaves ignored paths alone", async () => {
    const edited = at("src", "components", "c0", "f0.tsx");
    const before = text("src", "components", "c0", "f0.tsx");
    expect((await call("Edit", { file_path: edited, old_string: "return null; // body", new_string: "return <b/>;" }, () => writeFileSync(edited, "edited\n"))).decision).not.toBe("deny");
    expect((await call("Write", { file_path: at("src", "new.ts"), content: "export {};\n" }, () => writeFileSync(at("src", "new.ts"), "export {};\n"))).decision).not.toBe("deny");
    const changedByBuild = text("src", "components", "c1", "f1.tsx");
    const deletedByBuild = text("src", "components", "c2", "f2.tsx");
    const keptBefore = readdirSync(join(dir, "checkpoints")).length;
    const build = await call("Bash", { command: "npm run build" }, () => {
      writeFileSync(at("src", "components", "c1", "f1.tsx"), "rewritten by the build\n");
      writeFileSync(at("src", "generated.ts"), "export const built = true;\n");
      unlinkSync(at("src", "components", "c2", "f2.tsx"));
      writeFileSync(at("node_modules", "pkg-3", "lib", "m0.js"), "patched by a postinstall\n");
      mkdirSync(at(".next", "server"), { recursive: true });
      writeFileSync(at(".next", "server", "page.js"), "built\n");
    });
    expect(build).toEqual({ decision: "allow", updatedInput: { command: "/usr/bin/npm 'run' 'build'" } });
    // The first capture kept every file the checkpoint covers (the source and public files, and the one the write made),
    // each content once; no byte of node_modules, .git or .next.
    expect(readdirSync(join(dir, "checkpoints")).length - keptBefore).toBeLessThanOrEqual(fixture.keptFiles + 1);
    for (const ignored of ["module.exports = 300;\n", "blob 7\n", "cache 7\n"]) expect(existsSync(join(dir, "checkpoints", sha(ignored))), ignored).toBe(false);
    expect(ofType("shell_uncaptured")).toEqual([]);
    const changes = ofType("change");
    expect(changes.map((change) => change["tool"])).toEqual(["Edit", "Write", "Bash"]);
    expect(changes[2]?.["files"]).toEqual([
      { root: "/work/project", path: "/work/project/src/components/c1/f1.tsx", before: sha(changedByBuild) },
      { root: "/work/project", path: "/work/project/src/components/c2/f2.tsx", before: sha(deletedByBuild) },
      { root: "/work/project", path: "/work/project/src/generated.ts", before: null },
    ]);
    // The shell command's change is undone first, file by file; ignored paths are left as the command left them.
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone" });
    expect(text("src", "components", "c1", "f1.tsx")).toBe(changedByBuild);
    expect(text("src", "components", "c2", "f2.tsx")).toBe(deletedByBuild);
    expect(existsSync(at("src", "generated.ts"))).toBe(false);
    expect(text("node_modules", "pkg-3", "lib", "m0.js")).toBe("patched by a postinstall\n");
    expect(text(".next", "server", "page.js")).toBe("built\n");
    // Then the write, then the edit.
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone" });
    expect(existsSync(at("src", "new.ts"))).toBe(false);
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone" });
    expect(text("src", "components", "c0", "f0.tsx")).toBe(before);
  }, SESSION_GUARD_MS);

  // proves item 1 (an ignored path left alone, D-558): a write to an ignored path is never kept, so it is judged not
  // reversible, and the kernel decides it as any irreversible write; no undo ever touches it
  it("never keeps a write to an ignored path, and judges it irreversible", async () => {
    const target = at("node_modules", "pkg-7", "lib", "m1.js");
    const decision = await call("Write", { file_path: target, content: "x" }, () => writeFileSync(target, "x"));
    const judged = readTrajectory(layer.root, `session-${RUN}`).filter((entry) => entry.kind === "capability_call" || entry.kind === "park").map((entry) => {
      const blob = readPayload(layer.root, entry.payload_ref);
      return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
    }).at(-1);
    expect(JSON.stringify(judged)).toContain("is left out of its project's checkpoint");
    expect(decision.decision).toBe("deny");
    expect(ofType("change").at(-1)?.["tool"]).toBe("Bash");
  }, SESSION_GUARD_MS);

  // proves item 1 (said before, never after): a file a shell command's change could not be captured for is named in the
  // session's journal before the command is handed out, with why
  it("says, before a shell command runs, which files' changes it could not undo", async () => {
    symlinkSync(at("README.md"), at("src", "readme-link.md"));
    uses += 1;
    const asked = { session_id: RUN, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm run build" }, tool_use_id: `toolu_${String(uses)}`, cwd: project };
    expect((await sessions.preToolUse(asked)).decision).toBe("allow");
    const told = ofType("shell_uncaptured");
    expect(told).toEqual([expect.objectContaining({ tool_use_id: asked.tool_use_id, files: [{ path: "/work/project/src/readme-link.md", why: expect.stringContaining("symbolic link") }] })]);
    const order = notes().map((note) => note["type"]);
    expect(order.lastIndexOf("shell_uncaptured")).toBeLessThan(order.lastIndexOf("updated_input"));
    expect(await sessions.postToolUse({ ...asked, hook_event_name: "PostToolUse", tool_response: { ok: true } })).toEqual({ recorded: true });
  }, SESSION_GUARD_MS);

  // proves D-743: a command that moves a file's times and leaves what it holds has changed nothing, so the next undo takes
  // back the edit before it, as he sees it
  it("counts no change where a command left what a file holds", async () => {
    const edited = at("src", "components", "c3", "f3.tsx");
    const before = text("src", "components", "c3", "f3.tsx");
    await call("Edit", { file_path: edited, old_string: "return null; // body", new_string: "return <b/>;" }, () => writeFileSync(edited, "edited\n"));
    await call("Bash", { command: "npm run build" }, () => utimesSync(edited, 1, 1));
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone" });
    expect(text("src", "components", "c3", "f3.tsx")).toBe(before);
  }, SESSION_GUARD_MS);
});
