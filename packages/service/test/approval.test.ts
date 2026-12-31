import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry } from "../../config/src/index.js";
import { EngineRegistry } from "../../engine/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshPublicKeyBlob, sshsigSign, trustAnchorFromPem } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { fixedCommandRefusal } from "../../mediated/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { INDEX_RECORD, SERVICE_PARAMETERS, type ConversationJournal, SessionManager, approvedWith, currentApproval, layerJournal, loadTrustLevels, projectsOf } from "../src/index.js";

/**
 * The director's ruling of 2026-12-22, item 3 (D-586): the method that signed is recorded with each grant and in the
 * journal, read from the key that signed; the anchor's last key is the current method; a switch leaves old grants valid.
 */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
const keyNamed = (name: string): { readonly key: ReturnType<typeof generateKeyPairSync>["privateKey"]; readonly line: string } => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { key: privateKey, line: `ssh-ed25519 ${sshPublicKeyBlob(publicKey).toString("base64")}${name === "" ? "" : ` ${name}`}` };
};
const HAND = keyNamed("operator@pc");
const DEVICE = keyNamed("JUNO device key");
const HELLO = keyNamed("JUNO Windows Hello");

let dir: string;
let work: string;
let layer: SessionLayer;
let journal: ConversationJournal;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-approval-"));
  work = join(dir, "work");
  mkdirSync(join(work, "app"), { recursive: true });
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work] });
  journal = layerJournal(layer);
});
afterEach(async () => {
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The service started with a trust anchor of these key lines, as a run of JUNO Setup leaves it. */
function service(lines: readonly string[]): { readonly manager: SessionManager; readonly grants: GrantStore } {
  const anchorText = `${lines.join("\n")}\n`;
  const grants = new GrantStore(trustAnchorFromPem(anchorText));
  return { grants, manager: SessionManager.open({ journal, engines: new EngineRegistry(), settings: () => ({}), registry: REGISTRY, base: () => [], trust: { levels: () => loadTrustLevels(), grants, workspace: work, checkCommand: fixedCommandRefusal, anchorText } }) };
}

describe("How the operator approves (the ruling of 2026-12-22, item 3; D-586)", () => {
  it("reads the current method from the anchor's last key, and a signature's from the key that signed", () => {
    expect(currentApproval(`${HAND.line}\n${HELLO.line}\n${DEVICE.line}\n\n`)).toBe("device");
    expect(currentApproval(`${DEVICE.line}\n${HELLO.line}`)).toBe("hello");
    expect(currentApproval(HAND.line)).toBe("other");
    expect(currentApproval(String(generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" })))).toBeNull();
    const anchor = [HAND.line, DEVICE.line, HELLO.line].join("\n");
    const message = new Uint8Array([1, 2, 3]);
    expect([HAND, DEVICE, HELLO].map(({ key }) => approvedWith(sshsigSign(message, key), anchor))).toEqual(["other", "device", "hello"]);
    expect(approvedWith("", anchor)).toBe("other");
    expect(approvedWith("AAAA", anchor)).toBe("other");
  });

  it("records the method in the journal with each grant, and keeps the old grant valid after a switch", () => {
    const first = service([DEVICE.line]);
    const draft = first.manager.draftGrant({ name: "app", path: join(work, "app"), trust: "read" });
    expect(draft.approval).toBe("device");
    const signed = first.manager.signGrant(draft.draft, sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), DEVICE.key));
    expect(signed.project.grant?.method).toBe("device");
    const notes = journal.read(INDEX_RECORD).flatMap(({ note }) => (note.type === "service_grant" ? [note] : []));
    expect(notes.map((note) => note.method)).toEqual(["device"]);

    // The operator set up a PIN and ran Setup again: a new anchor, and the service started again from its journal.
    const next = service([DEVICE.line, HELLO.line]);
    expect(next.grants.get(draft.grant.id)?.revoked_at).toBeNull();
    expect(next.manager.grantStatus("app").state).toBe("valid");
    expect(next.manager.approval("app")).toEqual({ now: expect.stringContaining("Windows Hello") as string, grant: expect.stringContaining("JUNO's approval window") as string });
    expect(next.manager.draftGrant({ project: "app" }).approval).toBe("hello");
  });

  it("still replays a grant recorded before the method was", () => {
    const { manager } = service([HAND.line]);
    const draft = manager.draftGrant({ name: "app", path: join(work, "app"), trust: "read" });
    manager.signGrant(draft.draft, sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), HAND.key));
    const old = journal.read(INDEX_RECORD).map((entry) => {
      if (entry.note.type !== "service_grant") return entry;
      const { method, ...note } = entry.note;
      expect(method).toBe("other");
      return { ...entry, note };
    });
    expect(projectsOf(old)[0]?.grant).toMatchObject({ method: null, access: { level: "read" } });
  });
});
