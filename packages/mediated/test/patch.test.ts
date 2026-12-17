import { describe, expect, it } from "vitest";
import { patchPaths, readPatch, writePatch } from "../src/patch.js";

// D-527: THE reading of a patch is strict, so OpenCode can never find a file operation JUNO did not see, and the patch
// written again reads back to the same operations on the renamed paths.

const FULL = ["*** Begin Patch", "*** Add File: hello.txt", "+Hello world", "*** Update File: src/app.py", "*** Move to: src/main.py", "@@ def greet():", '-print("Hi")', '+print("Hello, world!")', "*** End of File", "*** Delete File: obsolete.txt", "*** End Patch"].join("\n");

describe("D-527: reading a patch", () => {
  // proves D-527: OpenCode's own example reads as its three operations, and every path it names is listed, moves included
  it("reads OpenCode's example, every path in order", () => {
    const reading = readPatch(FULL);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.operations.map((operation) => operation.op)).toEqual(["add", "update", "delete"]);
    expect(patchPaths(reading.operations)).toEqual(["hello.txt", "src/app.py", "src/main.py", "obsolete.txt"]);
    expect(readPatch(`${FULL}\n`).ok).toBe(true);
  });

  // proves D-527 (fail closed): every form OpenCode might read differently from JUNO is refused
  it("refuses what it cannot read exactly as written", () => {
    const refused = [
      FULL.replace("*** Add File: hello.txt", "  *** Add File: hello.txt"),
      FULL.replace("+Hello world", "+Hello world\n *** Delete File: /etc/passwd"),
      FULL.replace("+Hello world", "+Hello world\n\t*** Delete File: /etc/passwd"),
      FULL.replace("*** Add File: hello.txt", "*** Add File:hello.txt"),
      FULL.replace("*** Add File: hello.txt", "*** Add File: hello.txt "),
      FULL.replace("*** Add File: hello.txt", "*** Add File: hel\u0007lo.txt"),
      FULL.replace("+Hello world", "Hello world"),
      FULL.replace("*** Begin Patch", "*** Begin Patch\r"),
      `junk\n${FULL}`,
      `${FULL}\njunk`,
      FULL.replace("*** End Patch", "*** End patch"),
      "*** Begin Patch\n*** Update File: a.txt\n*** End Patch",
      "*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n*** Move to: c.txt\n@@\n-a\n+b\n*** End Patch",
      "*** Begin Patch\n*** Rename File: a.txt\n*** End Patch",
      "*** Begin Patch\n*** End Patch",
      "",
    ];
    for (const text of refused) expect(readPatch(text).ok, JSON.stringify(text)).toBe(false);
  });

  // proves D-527: the patch written again names exactly the renamed paths and reads back to the same operations
  it("writes the patch again with the judged paths", () => {
    const reading = readPatch(FULL);
    if (!reading.ok) throw new Error(reading.reason);
    const written = writePatch(reading.operations, (path) => `/host/project/${path}`);
    expect(written).not.toBeNull();
    const back = readPatch(written ?? "");
    expect(back.ok && patchPaths(back.operations)).toEqual(["/host/project/hello.txt", "/host/project/src/app.py", "/host/project/src/main.py", "/host/project/obsolete.txt"]);
    expect(written?.split("\n").filter((line) => !line.startsWith("*** "))).toEqual(FULL.split("\n").filter((line) => !line.startsWith("*** ")));
    // A rename that does not read back as a path is never handed out.
    expect(writePatch(reading.operations, (path) => ` ${path}`)).toBeNull();
  });
});
