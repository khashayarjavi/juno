import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAppHost } from "../src/app-host.js";

/**
 * Phase 1 Increment 1.12 item 1 (D-576): `juno app`, the WSL side of the JUNO shortcut. It opens the terminal app with
 * the request file and the last project, and gives the Windows app each request once, and only well-formed ones.
 */
let dir: string;
let opened: (readonly string[])[];
let out: string;
const io = () => ({ requestFile: join(dir, "request.json"), lastFile: join(dir, "last"), out: (text: string) => (out += text), err: (text: string) => (out += text), openApp: (args: readonly string[]) => (opened.push(args), Promise.resolve(0)) });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-app-host-"));
  opened = [];
  out = "";
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("Increment 1.12 item 1: juno app (D-576)", () => {
  // proves item 1: the app opens on the last project (or the one named), and /projects' --list forgets the last so the
  // list shows; a stale request is dropped before the app opens
  it("opens the app on the last project, a named one, or the list", async () => {
    writeFileSync(join(dir, "last"), "myapp\n");
    writeFileSync(join(dir, "request.json"), '{"action":"add"}');
    expect(await runAppHost(["open"], io())).toBe(0);
    expect(existsSync(join(dir, "request.json"))).toBe(false);
    expect(await runAppHost(["open", "--project", "other"], io())).toBe(0);
    expect(existsSync(join(dir, "last"))).toBe(true);
    expect(await runAppHost(["open", "--list"], io())).toBe(0);
    expect(existsSync(join(dir, "last"))).toBe(false);
    const tail = ["--last", join(dir, "last"), "--app-request", join(dir, "request.json")];
    expect(opened).toEqual([tail, ["--project", "other", ...tail], tail]);
    expect(await runAppHost(["open", "--project", "Not A Name"], io())).toBe(2);
    expect(await runAppHost(["open", "--list", "x"], io())).toBe(2);
  });

  // proves item 1: each request is given once, and one with anything but plain names in it is given as none
  it("gives each request once, and only a well-formed one", async () => {
    writeFileSync(join(dir, "request.json"), '{"action":"trust","project":"myapp","level":"build"}\n');
    expect(await runAppHost(["request"], io())).toBe(0);
    expect(await runAppHost(["request"], io())).toBe(0);
    writeFileSync(join(dir, "request.json"), '{"action":"trust","project":"../x"}');
    expect(await runAppHost(["request"], io())).toBe(0);
    expect(out).toBe('{"action":"trust","project":"myapp","level":"build"}\n{}\n{}\n');
  });
});
