import { STARTS_SCRIPTS } from "../../../test/support/programs.js";
import { type ChildProcess, execFile } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeOutbound } from "../../registry/src/index.js";
import { GRANT_NAMESPACE, SshAgentRefusal, grantSignatureValid, grantSigningBytes, publicKeyFromOpenSsh, sshAgentHolds, sshAgentSign, sshKeygenSign, sshPublicKeyBlob, sshsigSign, sameAnchor, sshsigVerify, trustAnchorFromPem } from "../src/index.js";
import { runGrantCli } from "../../runner/src/index.js";

/**
 * §3.2 (v0.6 C1), D-093, D-124: grant signatures in OpenSSH's SSHSIG format, so the operator signs with `ssh-keygen
 * -Y sign` and a key that only the OpenSSH agent holds. Proved against the real programs, both directions, and
 * through a real agent with the private key file deleted (the operator's set-up on Windows).
 */

let dir: string;
let pubLine: string;
const message = new TextEncoder().encode('{"id":"grant-1","principal":"alireza"}');
const GRANT = { id: "grant-ssh", principal: "alireza", expires_at: "2026-11-05T00:00:00.000Z" };

async function run(file: string, args: readonly string[]): Promise<{ code: number | null; stderr: string }> {
  const result = await executeOutbound({ file, args });
  return { code: result.exitCode, stderr: result.stderr.toString("utf8") };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-sshsig-"));
  expect((await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "juno-grant-test", "-f", join(dir, "juno_grant")])).code).toBe(0);
  pubLine = readFileSync(join(dir, "juno_grant.pub"), "utf8");
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("SSHSIG grant signatures (§3.2 C1, D-124)", () => {
  // proves D-124: what ssh-keygen -Y sign produces verifies in JUNO against the operator's .pub
  it("verifies a signature made by ssh-keygen", async () => {
    const blob = await sshKeygenSign(message, join(dir, "juno_grant"));
    const anchor = publicKeyFromOpenSsh(pubLine);
    expect(sshsigVerify(message, blob, anchor)).toBe(true);
    expect(sshsigVerify(new TextEncoder().encode("changed"), blob, anchor)).toBe(false);
    expect(sshsigVerify(message, blob, generateKeyPairSync("ed25519").publicKey)).toBe(false);
    expect(sameAnchor(trustAnchorFromPem(pubLine), anchor)).toBe(true);
  });

  // proves D-124: a signature under another namespace or hash is refused, even by the right key
  it("refuses any other namespace or hash algorithm", async () => {
    const file = join(dir, "message");
    writeFileSync(file, message);
    for (const [namespace, hash] of [["file", "sha512"], [GRANT_NAMESPACE, "sha256"]] as const) {
      rmSync(`${file}.sig`, { force: true });
      expect((await run("ssh-keygen", ["-Y", "sign", "-n", namespace, "-O", `hashalg=${hash}`, "-f", join(dir, "juno_grant"), file])).code).toBe(0);
      const armored = readFileSync(`${file}.sig`, "utf8");
      const blob = armored.split("\n").filter((line) => !line.startsWith("-----")).join("");
      expect(sshsigVerify(message, blob, publicKeyFromOpenSsh(pubLine))).toBe(false);
    }
  });

  // proves D-124: what JUNO signs in memory (the tests' grants) verifies with ssh-keygen -Y verify
  it("is verified by ssh-keygen when JUNO signs", async () => {
    const pair = generateKeyPairSync("ed25519");
    const blob = sshsigSign(message, pair.privateKey);
    const lines = blob.match(/.{1,76}/g) ?? [];
    writeFileSync(join(dir, "node.sig"), `-----BEGIN SSH SIGNATURE-----\n${lines.join("\n")}\n-----END SSH SIGNATURE-----\n`);
    writeFileSync(join(dir, "allowed_signers"), `juno ssh-ed25519 ${sshPublicKeyBlob(pair.publicKey).toString("base64")}\n`);
    const code = await new Promise<number | null>((resolve) => {
      const child = execFile("ssh-keygen", ["-Y", "verify", "-f", join(dir, "allowed_signers"), "-I", "juno", "-n", GRANT_NAMESPACE, "-s", join(dir, "node.sig")], (error) => {
        resolve(error === null ? 0 : typeof error.code === "number" ? error.code : -1);
      });
      child.stdin?.end(Buffer.from(message));
    });
    expect(code).toBe(0);
  });

  // proves D-093 / D-124: with the private key only in the OpenSSH agent (its file deleted), a grant signed through
  // ssh-keygen and the agent is valid against the operator's .pub, the trust anchor
  it("signs through the agent with no private key file", async () => {
    const socket = join(dir, "agent.sock");
    const agent: ChildProcess = execFile("ssh-agent", ["-D", "-a", socket], () => undefined);
    const previous = process.env["SSH_AUTH_SOCK"];
    try {
      // D-465: the agent saying it listens is the event, never a span of time nor its socket's file appearing.
      await agentAnswering(agent);
      process.env["SSH_AUTH_SOCK"] = socket;
      const agentKey = join(dir, "agent_key");
      expect((await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", agentKey])).code).toBe(0);
      expect((await run("ssh-add", ["-q", agentKey])).code).toBe(0);
      unlinkSync(agentKey);
      const fields = { ...GRANT };
      const signature = await sshKeygenSign(grantSigningBytes(fields), `${agentKey}.pub`);
      const anchor = trustAnchorFromPem(readFileSync(`${agentKey}.pub`, "utf8"));
      expect(grantSignatureValid({ ...fields, signature }, anchor)).toBe(true);
      expect(grantSignatureValid({ ...fields, principal: "someone-else", signature }, anchor)).toBe(false);
    } finally {
      if (previous === undefined) delete process.env["SSH_AUTH_SOCK"];
      else process.env["SSH_AUTH_SOCK"] = previous;
      agent.kill();
    }
  });
});

/**
 * The agent is answering: ssh-agent prints its `SSH_AUTH_SOCK=` line only once its socket is listening (it binds and
 * listens, then prints and flushes). D-465: that line is the event. The socket's file appearing is not: it exists from
 * the bind, a moment before the listen, and a slow machine connects in that moment and is refused (main 8e53cce's
 * verify-slow, job 150420201088). An agent that ends first is reported here, not waited on.
 */
function agentAnswering(agent: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    let out = "";
    agent.stdout?.on("data", (chunk: Buffer | string) => {
      out += String(chunk);
      if (out.includes("SSH_AUTH_SOCK=")) resolve();
    });
    agent.on("exit", (code) => reject(new Error(`ssh-agent ended before it answered (exit ${String(code)}): ${out}`)));
  });
}

/** A real ssh-agent on its own socket for `body`, with SSH_AUTH_SOCK pointing at it; `socket` overrides where it points. */
async function withAgent(body: (socket: string) => Promise<void>, point?: string): Promise<void> {
  const socket = join(dir, `agent-${String(Math.random()).slice(2)}.sock`);
  const agent: ChildProcess = execFile("ssh-agent", ["-D", "-a", socket], () => undefined);
  const previous = process.env["SSH_AUTH_SOCK"];
  try {
    // D-465: the agent saying it listens is the event, never a span of time nor its socket's file appearing.
    await agentAnswering(agent);
    process.env["SSH_AUTH_SOCK"] = point ?? socket;
    await body(socket);
  } finally {
    if (previous === undefined) delete process.env["SSH_AUTH_SOCK"];
    else process.env["SSH_AUTH_SOCK"] = previous;
    agent.kill();
  }
}

/** A whole grant, as the Grant contract parses it before signing. */
const FULL_GRANT = { id: "grant-1", principal: "alireza", capability_selector: { capabilities: ["shell.run"] }, resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "internal", min_integrity: "untrusted" }, issuance: "preissued", issued_by: "alireza", issued_at: "2026-11-03T09:00:00.000Z", expires_at: "2026-11-04T09:00:00.000Z", max_invocations: 10, attenuation_parent: null, revoked_at: null };

describe("D-271 (finding 21 of the field report): juno grant sign never waits on a passphrase", () => {
  // proves D-271: with the key not in the agent and a passphrase-protected private key file beside the .pub (what made
  // ssh-keygen ask for the passphrase and wait), signing refuses at once, in plain words, and ssh-keygen is never started
  // (the stand-in keygen named here marks that it started and then waits for ever, as a passphrase prompt does; D-465:
  // "at once" is proven by the stand-in never having started and nothing having waited on it, never by a time)
  it("refuses at once when the agent does not hold the key, without starting ssh-keygen", async () => {
    const key = join(dir, "locked_key");
    expect((await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "a passphrase nobody types", "-f", key])).code).toBe(0);
    const prompting = join(dir, "prompting-ssh-keygen");
    const startedMark = join(dir, "prompting-ssh-keygen.started");
    writeFileSync(prompting, `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(startedMark)}, "");\nprocess.stdin.resume();\n`);
    chmodSync(prompting, 0o755);
    await withAgent(async () => {
      const refusal = await sshAgentSign(message, `${key}.pub`, { keygen: prompting }).then(() => null, (error: unknown) => error);
      expect(refusal).toBeInstanceOf(SshAgentRefusal);
      expect((refusal as Error).message).toContain(`your signing key (the private half of ${key}.pub) is not loaded in the OpenSSH agent, so nothing was signed and ssh-keygen was not started`);
      expect((refusal as Error).message).toContain("Part B step 6");
      expect(existsSync(startedMark)).toBe(false);
      // Another key in the agent is not this key.
      const other = join(dir, "other_key");
      expect((await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", other])).code).toBe(0);
      expect((await run("ssh-add", ["-q", other])).code).toBe(0);
      expect(await sshAgentHolds(`${key}.pub`)).toBe(false);
      expect(await sshAgentHolds(`${other}.pub`)).toBe(true);
      await expect(sshAgentSign(message, `${key}.pub`, { keygen: join(dir, "no-such-ssh-keygen") })).rejects.toThrow(/is not loaded in the OpenSSH agent/);
    });
  });

  // proves D-271: an agent JUNO cannot ask refuses at once, never a passphrase prompt
  it("refuses at once when the agent cannot be reached", async () => {
    await withAgent(async () => {
      await expect(sshAgentSign(message, join(dir, "juno_grant.pub"), { keygen: join(dir, "no-such-ssh-keygen") })).rejects.toThrow(/JUNO could not ask the OpenSSH agent which keys it holds \(ssh-add -L: .+\), so nothing was signed and ssh-keygen was not started/);
    }, join(dir, "no-agent-here.sock"));
  });

  // proves D-271: with the key in the agent, juno grant sign (its real default signer) signs a grant valid against the .pub
  it("signs through juno grant sign when the agent holds the key", async () => {
    await withAgent(async () => {
      const key = join(dir, "held_key");
      expect((await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key])).code).toBe(0);
      expect((await run("ssh-add", ["-q", key])).code).toBe(0);
      unlinkSync(key);
      const files = new Map<string, string>([["grant.json", JSON.stringify(FULL_GRANT)]]);
      const out: string[] = [];
      const err: string[] = [];
      // The CLI's signer reads the .pub by its path; give it the real one.
      const code = await runGrantCli(["sign", "--ssh-key", `${key}.pub`, "grant.json"], { readFile: (path) => files.get(path) ?? readFileSync(path, "utf8"), out: (text) => out.push(text), err: (text) => err.push(text) });
      expect(code, err.join("")).toBe(0);
      const grant = JSON.parse(out.join("")) as Parameters<typeof grantSignatureValid>[0];
      expect(grantSignatureValid(grant, trustAnchorFromPem(readFileSync(`${key}.pub`, "utf8")))).toBe(true);
    });
  });

  // proves D-271: juno grant sign's refusal is the plain one alone, with no advice about OpenSSH versions
  it("prints the plain refusal alone from juno grant sign", async () => {
    await withAgent(async () => {
      const err: string[] = [];
      const code = await runGrantCli(["sign", "--ssh-key", join(dir, "juno_grant.pub"), "grant.json"], { readFile: (path) => (path === "grant.json" ? JSON.stringify(FULL_GRANT) : readFileSync(path, "utf8")), out: () => undefined, err: (text) => err.push(text) });
      expect(code).toBe(1);
      expect(err.join("")).toMatch(/^juno grant: your signing key \(the private half of .+juno_grant\.pub\) is not loaded in the OpenSSH agent/);
      expect(err.join("")).not.toContain("OpenSSH 8.2");
    });
  });

  // proves D-271's backstop: once the agent holds the key, a signing run that does not finish is stopped at the bound
  // and nothing is signed (a stand-in ssh-keygen that never ends by itself, run by execFile, no shell: so an answer at all
  // is the bound firing, on any machine; D-465)
  it.runIf(STARTS_SCRIPTS)("stops a signing run that does not finish within its bound", async () => {
    const hanging = join(dir, "hanging-ssh-keygen");
    writeFileSync(hanging, `#!${process.execPath}\nsetInterval(() => undefined, 1000);\n`);
    chmodSync(hanging, 0o755);
    await withAgent(async () => {
      const key = join(dir, "bounded_key");
      expect((await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key])).code).toBe(0);
      expect((await run("ssh-add", ["-q", key])).code).toBe(0);
      await expect(sshAgentSign(message, `${key}.pub`, { keygen: hanging, timeoutMs: 500 })).rejects.toThrow(/ssh-keygen did not finish signing within 0.5 s, so JUNO stopped it and nothing was signed/);
    });
  });
});

/** A Windows Hello signature's shape (D-573): KeyCredential.RequestSignAsync signs with RSASSA-PKCS1-v1_5 over SHA-256. */
function helloSigned(data: Uint8Array, privateKey: import("node:crypto").KeyObject, algorithm = "rsa-sha2-256", hash = "sha256"): string {
  const str = (bytes: Uint8Array | string): Buffer => {
    const buf = typeof bytes === "string" ? Buffer.from(bytes) : Buffer.from(bytes);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(buf.length);
    return Buffer.concat([length, buf]);
  };
  const signedData = Buffer.concat([Buffer.from("SSHSIG"), str(GRANT_NAMESPACE), str(""), str("sha512"), str(createHash("sha512").update(data).digest())]);
  const version = Buffer.alloc(4);
  version.writeUInt32BE(1);
  const signature = cryptoSign(hash, signedData, privateKey);
  return Buffer.concat([Buffer.from("SSHSIG"), version, str(sshPublicKeyBlob(privateKey)), str(GRANT_NAMESPACE), str(""), str("sha512"), str(Buffer.concat([str(algorithm), str(signature)]))]).toString("base64");
}

describe("the Windows Hello key beside the first key (Increment 1.12 item 2, D-573)", () => {
  const hello = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const first = generateKeyPairSync("ed25519");
  const helloLine = `ssh-rsa ${sshPublicKeyBlob(hello.publicKey).toString("base64")} JUNO Windows Hello`;
  const firstLine = `ssh-ed25519 ${sshPublicKeyBlob(first.publicKey).toString("base64")} juno_grant`;

  // proves D-573: an anchor file with both keys trusts a grant signed by either; the first key stays valid
  it("trusts grants signed by the Hello key and by the first key, from one anchor file", () => {
    const anchor = trustAnchorFromPem(`# the operator's keys\n${firstLine}\n\n${helloLine}\n`);
    expect(sshsigVerify(message, helloSigned(message, hello.privateKey), anchor)).toBe(true);
    expect(sshsigVerify(message, sshsigSign(message, first.privateKey), anchor)).toBe(true);
    expect(sshsigVerify(new TextEncoder().encode("changed"), helloSigned(message, hello.privateKey), anchor)).toBe(false);
    // Without the Hello line, the Hello signature is not trusted (the anchor decides, not the signature).
    expect(sshsigVerify(message, helloSigned(message, hello.privateKey), trustAnchorFromPem(firstLine))).toBe(false);
  });

  // proves D-573: SHA-1 RSA signatures and RSA keys under 2,048 bits are refused, and a 1,024-bit key is no anchor
  it("refuses ssh-rsa (SHA-1) signatures and small RSA keys", () => {
    const anchor = trustAnchorFromPem(helloLine);
    expect(sshsigVerify(message, helloSigned(message, hello.privateKey, "ssh-rsa", "sha1"), anchor)).toBe(false);
    expect(sshsigVerify(message, helloSigned(message, hello.privateKey, "rsa-sha2-512", "sha512"), anchor)).toBe(true);
    // Only its size counts: it is refused before any signature, so it needs no private half.
    const small = createPublicKey({ key: { kty: "RSA", n: Buffer.alloc(128, 0xa5).toString("base64url"), e: "AQAB" }, format: "jwk" });
    expect(() => trustAnchorFromPem(`ssh-rsa ${sshPublicKeyBlob(small).toString("base64")}`)).toThrow(/2,048|2048/);
    expect(() => trustAnchorFromPem("# nothing but a comment\n")).toThrow(/no public key/);
  });

  // proves D-573: the Hello-shaped signature is a standard SSHSIG that OpenSSH's own ssh-keygen -Y verify accepts
  it("is verified by ssh-keygen", async () => {
    const blob = helloSigned(message, hello.privateKey);
    writeFileSync(join(dir, "hello.sig"), `-----BEGIN SSH SIGNATURE-----\n${(blob.match(/.{1,76}/g) ?? []).join("\n")}\n-----END SSH SIGNATURE-----\n`);
    writeFileSync(join(dir, "hello_signers"), `operator ${helloLine}\n`);
    const code = await new Promise<number | null>((resolve) => {
      const child = execFile("ssh-keygen", ["-Y", "verify", "-f", join(dir, "hello_signers"), "-I", "operator", "-n", GRANT_NAMESPACE, "-s", join(dir, "hello.sig")], (error) => {
        resolve(error === null ? 0 : typeof error.code === "number" ? error.code : -1);
      });
      child.stdin?.end(Buffer.from(message));
    });
    expect(code).toBe(0);
  });
});
