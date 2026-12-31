import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { type AddressInfo, BlockList, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultsOf } from "../../config/test/index.js";
import { ownCertificate } from "../../engine/test/index.js";
import { EffectiveParameters } from "../../config/src/index.js";
import { boxLauncher, platform } from "../../platform/src/index.js";
import { serviceRegistry } from "../../mediated/src/index.js";
import { engineBoxes } from "../../runner/src/index.js";
import { bloodDriver, bloodMissing, bloodProgram } from "../src/blood.js";
import { type Asked, READER_PARAMETERS } from "../src/index.js";

/**
 * The director's order of 2026-12-26, point 5 (D-798): the real Blood Browser, in this computer's real box, reads a page
 * that runs its own script, from a server on this machine that the test's way out alone leads to.
 */
const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? join(tmpdir(), "juno-no-parts"), realpathSync.native(tmpdir()));
const program = bloodProgram();
const real = found.level === "strong" && program !== null;
if (!real) process.stderr.write(`no real box or browser here: ${found.level}, ${found.why ?? ""}, ${program?.path ?? "no program"}\n`);

const { key, cert } = ownCertificate(["page.test"]);
const agents: string[] = [];
const server = createServer({ key, cert }, (request, response) => {
  agents.push(request.headers["user-agent"] ?? "");
  response.writeHead(200, { "content-type": "text/html" }).end("<title>T</title><h1>before</h1><a href='/next'>next</a><script>document.querySelector('h1').textContent='the script ran'</script>");
});
let port = 0;
let folder = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  ({ port } = server.address() as AddressInfo);
  folder = mkdtempSync(join(realpathSync.native(tmpdir()), "juno-reader-test-"));
  mkdirSync(join(folder, "exchange"));
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(folder, { recursive: true, force: true });
});

const parameters = defaultsOf(READER_PARAMETERS);
const asked = (format: Asked["format"], url = "https://page.test/", spec?: string): Asked => ({ url, format, ...(spec === undefined ? {} : { spec }), seconds: 60, bytes: 16_000_000, signal: new AbortController().signal });
const driver = (spec: Asked, own: BlockList = new BlockList()) =>
  bloodDriver(
    {
      launcher: boxLauncher(found, platform().accounts.self.acting),
      boxes: engineBoxes(join(folder, "exchange"), EffectiveParameters.defaults(serviceRegistry([])), { level: "strong" }),
      parameters,
      // The test's own name leads to this machine's server; every other name goes JUNO's ordinary way.
      door: { own, services: { "page.test": () => connect(port, "127.0.0.1") } },
      more: ["--insecure"],
    },
    null,
    (name, values) => `${name} ${JSON.stringify(values ?? {})}`,
  ).read(spec);

describe.skipIf(!real)("point 5: the real Blood Browser reads a page in a box of its own (D-798)", () => {
  it("runs the page's script, says who it is, and gives markdown, links, chosen data, a screenshot and a PDF", async () => {
    expect((await driver(asked("markdown"))).text).toContain("the script ran");
    expect(agents.at(-1)).toMatch(/^JUNO-reader \(blood-browser\//);
    expect((await driver(asked("html"))).text).toContain("<h1>the script ran</h1>");
    expect((await driver(asked("text"))).text).toContain("the script ran");
    expect((await driver(asked("links"))).text).toBe("- [next](https://page.test/next)");
    expect((await driver(asked("data", "https://page.test/", "{\"t\":\"h1\"}"))).text).toContain("the script ran");
    expect((await driver(asked("screenshot"))).file?.subarray(1, 4).toString()).toBe("PNG");
    expect((await driver(asked("pdf"))).file?.subarray(0, 4).toString()).toBe("%PDF");
  });

  it("reaches no address of this machine or its own network", async () => {
    agents.length = 0;
    const own = new BlockList();
    own.addSubnet("127.0.0.0", 8, "ipv4");
    own.addSubnet("::1", 128, "ipv6");
    await expect(driver(asked("markdown", `https://localhost:${String(port)}/`), own)).rejects.toThrow();
    await expect(driver(asked("markdown", "https://127.0.0.1/"), own)).rejects.toThrow();
    expect(agents).toEqual([]);
  });
});

describe("point 5: where it does not run, it is known before anything starts (D-798)", () => {
  const launcher = { account: 0, boxed: true, holds: true, launch: () => { throw new Error("nothing is started"); } };
  const boxes = () => Promise.reject(new Error("no box is made"));
  it("says there is no program for this kind of computer, or no box to hold it", () => {
    expect(bloodProgram("win32-arm64")).toBeNull();
    expect(bloodProgram("darwin-x64")).toBeNull();
    expect(bloodMissing({ launcher, boxes, program: null })).toBe("no_part");
    expect(bloodMissing({ launcher: { ...launcher, holds: false }, boxes, program: { path: "/x", sha256: "" } })).toBe("no_box");
    expect(bloodMissing({ launcher, boxes: undefined, program: { path: "/x", sha256: "" } })).toBe("no_box");
  });
});
