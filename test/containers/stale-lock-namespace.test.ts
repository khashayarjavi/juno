import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// D-270 (finding 19 of the field report): WSL can start the service again in a new PID namespace on the same boot. A
// PID and a start time name a process only in its own namespace, so from the new one they prove nothing about the old
// owner. Every lock holder keeps the journal's liveness pipe open for reading; the kernel counts its readers in every
// namespace. Against the real hook service in sealed containers from the runner image (no network), on one state
// volume with one machine id and host name: one container's service serves and holds the journal; a second container
// (another PID namespace: the first is alive, so its number cannot be given again) must refuse to start while it does;
// then the first container is killed whole, and a third must take the lock over. No shell.

const run = promisify(execFile);
const fixtures = fileURLToPath(new URL("./stale-lock", import.meta.url));
const helpers = fileURLToPath(new URL("./hook-separation", import.meta.url));

type Hold = { phase: "hold"; namespace: string; started: boolean; text: string; pid: number; lockHeld: string | null; pipe: boolean | null };
type Beside = { phase: "beside"; namespace: string; lockBefore: string | null; started: boolean; text: string; lockAfter: string | null };
type After = {
  phase: "after"; namespace: string; lockBefore: string | null; started: boolean; text: string; lockAfterFirst: string | null;
  plantedPipe: string; pipedStarted: boolean; pipedText: string; lockAfterPiped: string | null;
  plantedOld: string; oldStarted: boolean; oldText: string; lockAfterOld: string | null;
  reclaims: { actor: string; type: string; reason: string; holder: { pid: number; pid_ns: string } }[];
};

const id = randomBytes(6).toString("hex");
const volume = `juno-lock-ns-${id}`;
const name = `juno-lock-ns-hold-${id}`;
const identity = mkdtempSync(join(tmpdir(), "juno-lock-ns-"));
writeFileSync(join(identity, "machine-id"), `${randomBytes(16).toString("hex")}\n`, { mode: 0o644 });

const dockerArgs = (phase: string, extra: string[]): string[] => [
  "run", ...extra, "--user", "0", "--network", "none", "--hostname", "juno-host",
  "--cap-drop", "ALL", "--cap-add", "CHOWN", "--cap-add", "SETUID", "--cap-add", "SETGID", "--cap-add", "FSETID", "--cap-add", "DAC_READ_SEARCH",
  "--security-opt", "no-new-privileges:true",
  "--mount", ["type=bind", ["source", fixtures].join("="), "target=/r", "readonly"].join(","),
  "--mount", ["type=bind", ["source", helpers].join("="), "target=/h", "readonly"].join(","),
  "--mount", ["type=bind", ["source", join(identity, "machine-id")].join("="), "target=/etc/machine-id", "readonly"].join(","),
  "--mount", ["type=volume", ["source", volume].join("="), "target=/var/lib/juno-runner"].join(","),
  "--tmpfs", "/srv/work:mode=0755",
  "--entrypoint", "/usr/local/bin/node", "juno-runner:local", "/r/driver.mjs", phase,
];

let hold: Hold;
let beside: Beside;
let after: After;

beforeAll(async () => {
  await run("docker", ["volume", "create", volume]);
  hold = await new Promise<Hold>((resolve, reject) => {
    let out = "";
    let err = "";
    const child = execFile("docker", dockerArgs("hold", ["--name", name]), { maxBuffer: 16 * 1024 * 1024, timeout: 400_000 }, (error) => {
      if (!out.includes("\n")) reject(new Error(`the holding container ended before it reported: ${String(error)}\n${out}\n${err}`));
    });
    child.stderr?.on("data", (chunk) => { err += String(chunk); });
    child.stdout?.on("data", (chunk) => {
      out += String(chunk);
      const line = out.split("\n").find((text) => text.startsWith("{"));
      if (line !== undefined && out.includes("\n")) resolve(JSON.parse(line) as Hold);
    });
  });
  // While the first container's service serves: a second container on the same journal.
  const besideRun = await run("docker", dockerArgs("beside", ["--rm"]), { maxBuffer: 16 * 1024 * 1024, timeout: 240_000 });
  beside = JSON.parse(besideRun.stdout.trim().split("\n").at(-1) ?? "") as Beside;
  // SIGKILL to the first container's first process: the kernel kills its service and tears its namespace down.
  await run("docker", ["kill", "--signal", "KILL", name]);
  await run("docker", ["wait", name]);
  await run("docker", ["rm", name]);
  const afterRun = await run("docker", dockerArgs("after", ["--rm"]), { maxBuffer: 16 * 1024 * 1024, timeout: 240_000 });
  after = JSON.parse(afterRun.stdout.trim().split("\n").at(-1) ?? "") as After;
}, 900_000);

afterAll(async () => {
  await run("docker", ["rm", "-f", name]).catch(() => undefined);
  await run("docker", ["volume", "rm", volume]).catch(() => undefined);
  rmSync(identity, { recursive: true, force: true });
});

const parse = (text: string | null): Record<string, unknown> => JSON.parse(text ?? "null") as Record<string, unknown>;

describe("D-270: a lock from another PID namespace is judged by the journal's liveness pipe, against the real kernel", () => {
  // proves D-270: the real service makes the liveness pipe and records the pipe it holds in its lock
  it("holds the journal's liveness pipe and records it in its lock", () => {
    expect(hold.started, hold.text).toBe(true);
    expect(hold.pipe).toBe(true);
    expect(parse(hold.lockHeld)).toMatchObject({ pid: hold.pid, pid_ns: hold.namespace, pipe: { dev: expect.any(Number), ino: expect.any(Number) } });
  });

  // proves D-270 (the case finding 19's proposed rule by PID and start time would get wrong): from another PID namespace,
  // while the owner lives, the start refuses, the lock unchanged, and the refusal gives no command that removes it
  it("refuses to start from another namespace while the owner serves", () => {
    expect(beside.namespace).not.toBe(hold.namespace);
    expect(beside.lockBefore).toBe(hold.lockHeld);
    expect(beside.started).toBe(false);
    expect(beside.text).toContain("(owner_holds_pipe)");
    expect(beside.text).toContain("a JUNO process still holds the journal's liveness pipe /var/lib/juno-runner/journal/runner.lock.pipe open");
    expect(beside.text).not.toContain("`rm ");
    expect(beside.text).not.toContain("/proc/self/fd");
    expect(beside.lockAfter).toBe(hold.lockHeld);
  });

  // proves D-270 for finding 19: once the owner's whole namespace is gone, the next start takes the lock over and
  // records it, under whichever number the kernel gives the new namespace
  it("takes the lock over after the owner's namespace was torn down", () => {
    expect(after.lockBefore).toBe(hold.lockHeld);
    expect(after.started, after.text).toBe(true);
    const reason = after.namespace === hold.namespace ? "(owner_not_running|owner_pid_reused)" : "owner_pipe_closed";
    expect(after.text).toMatch(new RegExp(`the journal's lock was left by a JUNO process that is no longer running \\(${reason}, process ${String(hold.pid)}\\)`));
    expect(after.lockAfterFirst).toBeNull();
  });

  // proves D-270 deterministically against the real kernel: a dead holder's lock under a namespace name that is not this
  // one's is taken over by its pipe and recorded; the same lock with no pipe recorded refuses as before (D-243)
  it("takes over by the pipe under another namespace's name, and refuses a lock that records no pipe", () => {
    expect(parse(after.plantedPipe)).toMatchObject({ pid_ns: "pid:[1]", pipe: parse(hold.lockHeld)["pipe"] });
    expect(after.pipedStarted, after.pipedText).toBe(true);
    expect(after.pipedText).toContain(`the journal's lock was left by a JUNO process that is no longer running (owner_pipe_closed, process ${String(hold.pid)})`);
    expect(after.lockAfterPiped).toBeNull();
    expect(parse(after.plantedOld)).not.toHaveProperty("pipe");
    expect(after.oldStarted).toBe(false);
    expect(after.oldText).toContain("(pid_namespace_differs)");
    expect(after.lockAfterOld).toBe(after.plantedOld);
    expect(after.reclaims).toEqual([
      expect.objectContaining({ actor: "juno.session-layer", type: "stale_lock_reclaimed", reason: expect.stringMatching(/^(owner_not_running|owner_pid_reused|owner_pipe_closed)$/), holder: expect.objectContaining({ pid: hold.pid }) }),
      expect.objectContaining({ actor: "juno.session-layer", type: "stale_lock_reclaimed", reason: "owner_pipe_closed", holder: expect.objectContaining({ pid_ns: "pid:[1]" }) }),
    ]);
  });
});
