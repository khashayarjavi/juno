import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CapabilityId, CapabilitySelector, JOURNAL_READ_INTERFACE, ResourceSelector, Surface, afterRead, initialFloor } from "../src/index.js";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : name.endsWith(".ts") ? [path] : [];
  });
}

describe("§3.4.1, D-299: the read interface is not a Capability and cannot appear in any Grant", () => {
  // proves §3.4.1: no capability id can name the read interface or any of JUNO's own names
  it("refuses a capability id beginning with juno.", () => {
    expect(CapabilityId.safeParse(JOURNAL_READ_INTERFACE).success).toBe(false);
    expect(CapabilityId.safeParse("juno.surface.read").success).toBe(false);
    expect(CapabilitySelector.safeParse({ capabilities: [JOURNAL_READ_INTERFACE] }).success).toBe(false);
    expect(CapabilityId.safeParse("fs.file.read").success).toBe(true);
    expect(CapabilityId.safeParse("junoish.read").success).toBe(true);
  });

  // proves §3.4.1: no grant's record selector can name the interface, a surface's record or the journal's own record
  it("refuses a grant record selector naming JUNO's own records", () => {
    for (const id of ["juno", JOURNAL_READ_INTERFACE, "juno.surface.0123", "juno.journal.abc"]) expect(ResourceSelector.safeParse({ kind: "record", id }).success, id).toBe(false);
    expect(ResourceSelector.safeParse({ kind: "record", id: "ticket-1" }).success).toBe(true);
  });

  // proves §3.4.1: there is no path from a capability to the read interface: only the console's service, reached over
  // its runner-only socket, ever makes one (no registry, adapter, boundary or runner code does)
  it("is constructed only by the console's service", () => {
    const makers: string[] = [];
    const rawReaders: string[] = [];
    for (const pkg of readdirSync(join(ROOT, "packages"))) {
      let files: string[];
      try {
        files = sources(join(ROOT, "packages", pkg, "src"));
      } catch {
        continue;
      }
      for (const file of files) {
        const text = readFileSync(file, "utf8");
        if (/new (JournalRead|Surfaces)\(/.test(text)) makers.push(relative(ROOT, file));
        if (/\.(journalRecords|verifiedRecord)\(/.test(text)) rawReaders.push(relative(ROOT, file));
      }
    }
    expect(makers.sort()).toEqual(["packages/mediated/src/console-service.ts"]);
    // The layer's two raw reads exist for the read interface alone: nothing else calls them.
    expect(rawReaders.sort()).toEqual(["packages/enforcement/src/journal-read.ts"]);
  });
});

describe("§3.6, §7.5, D-296: a surface's levels", () => {
  // proves §7.5: a composing surface starts at operator; the phone, which composes nothing, at untrusted
  it("starts a composing surface at operator and the phone at untrusted", () => {
    expect(initialFloor("console")).toBe("operator");
    expect(initialFloor("terminal")).toBe("operator");
    expect(initialFloor("phone")).toBe("untrusted");
  });

  // proves §7.5: a read only lowers the floor and only raises sensitivity_max
  it("only lowers the floor and only raises sensitivity_max", () => {
    const surface = Surface.parse({ id: `surface-${"0".repeat(32)}`, principal: "operator", kind: "console", integrity_floor: "derived", sensitivity_max: "confidential", journal_read: true, opened_at: "2026-11-30T00:00:00.000Z", expires_at: "2026-12-01T00:00:00.000Z" });
    expect(afterRead(surface, { sensitivity: "public", integrity: "operator" })).toMatchObject({ integrity_floor: "derived", sensitivity_max: "confidential" });
    expect(afterRead(surface, { sensitivity: "secret", integrity: "untrusted" })).toMatchObject({ integrity_floor: "untrusted", sensitivity_max: "secret" });
  });
});
