import { describe, expect, it } from "vitest";
import { filesRoot, ignoredReason, shellChange } from "../src/captures.js";

// Phase 1 Increment 1.10 (D-558): a shell command's change, and a path's ignored judgement, as pure functions.

describe("Increment 1.10: a shell command's change, file by file (D-558)", () => {
  // proves review round 1 of PR #118 (note 2): a file under a folder JUNO could not walk before the command is never
  // counted as made by it, so an undo never removes a file that was there before the session
  it("never counts a file under a folder it could not walk as created by the command", () => {
    const before = { files: new Map([["src/a.ts", { fp: "1", sha256: "h-a" }]]), uncaptured: new Set(["locked", "link.md"]) };
    const after = [
      { path: "src/a.ts", fp: "2" },
      { path: "locked/inside/old.txt", fp: "9" },
      { path: "link.md", fp: "9" },
      { path: "lockedness.txt", fp: "9" },
    ];
    expect(shellChange("/work/p", before, after)).toEqual([
      { root: "/work/p", path: "/work/p/lockedness.txt", before: null },
      { root: "/work/p", path: "/work/p/src/a.ts", before: "h-a" },
    ]);
  });

  // proves review round 1 of PR #118 (note 5, D-413): a write is judged ignored exactly as the sealed walk judges it, a
  // folder-only pattern matching folders on the way and never the file itself
  it("judges a path ignored as the capture's walk does", () => {
    const root = filesRoot(["build/", "*.log"]);
    expect(ignoredReason("/work/p", root, "/work/p/build/out.js")).toContain("the folder build/ is ignored");
    expect(ignoredReason("/work/p", root, "/work/p/build")).toBeNull();
    expect(ignoredReason("/work/p", root, "/work/p/src/x.log")).toContain("it is ignored");
    expect(ignoredReason("/work/p", root, "/work/other/x.log")).toBeNull();
  });
});

describe("Increment 1.10: the engine event for what a command cannot undo (D-558, D-249)", () => {
  // proves review round 1 of PR #118 (note 4): a path the agent named reaches the operator escaped as a name (D-249),
  // never with a character a terminal acts on
  it("escapes each path it names", async () => {
    const { hookEngineEvents } = await import("../src/engine-events.js");
    const body = { type: "shell_uncaptured", call_seq: 3, tool_use_id: "t", files: [{ path: "/work/p/evil\u001b]0;x\u0007`rm`", why: "a symbolic link" }] };
    const entry = { kind: "note" } as never;
    const { events } = hookEngineEvents(entry, new TextEncoder().encode(JSON.stringify(body)));
    const reason = (events[0] as { reason: string }).reason;
    expect(reason).toContain("JUNO cannot undo this command's changes to: /work/p/evil");
    expect([...reason].filter((char) => (char.codePointAt(0) ?? 0) < 0x20 || char === "\u007f" || char === "`")).toEqual([]);
  });
});
