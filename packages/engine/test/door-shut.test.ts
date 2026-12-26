import { once } from "node:events";
import { PassThrough, type Duplex } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { Door } from "../src/index.js";

/** Every connection the door makes, in the place of a real one: port 443 of this machine is nobody's to take in a test. */
const far = vi.hoisted(() => ({ made: [] as { readonly host: string; readonly line: Duplex }[], answers: true, asked: (): void => undefined }));
vi.mock("node:net", async (original) => ({
  ...(await original<typeof import("node:net")>()),
  connect: ({ host }: { readonly host: string }) => {
    const line = new PassThrough();
    far.made.push({ host, line });
    far.asked();
    if (far.answers) setImmediate(() => line.emit("connect"));
    return line;
  },
}));

const through = async (door: Door, host: string): Promise<{ readonly box: Duplex; readonly line: Duplex }> => {
  const asked = new Promise<void>((resolve) => (far.asked = resolve));
  const box = door.open();
  box.on("error", () => undefined);
  box.write(`CONNECT ${host}:443 HTTP/1.1\r\nhost: ${host}:443\r\n\r\n`);
  if (far.answers) expect(String((await once(box, "data"))[0])).toContain("200");
  await asked;
  expect(far.made.at(-1)?.host).toBe(host);
  const line = far.made.at(-1)?.line;
  if (line === undefined) throw new Error("no line was made");
  return { box, line };
};

// proves D-769 items 2 and 5: an address is open only while the command runs that may reach it. On Claude all commands
// share one box, and a program the command left running would keep its line, and send on it for another command.
describe("an address opened for one call (D-769)", () => {
  it("is cut off when the last call that asked for it is over, also in the middle of connecting", async () => {
    const door = new Door({ hosts: ["api.example.com"] });
    const [first, second] = [door.allow("Registry.example.com"), door.allow("registry.example.com")];
    const held = await through(door, "registry.example.com");
    const engine = await through(door, "api.example.com");
    const more = door.allow("api.example.com");
    first();
    expect(held.line.destroyed).toBe(false);
    far.answers = false;
    const late = await through(door, "REGISTRY.example.com");
    second();
    await Promise.all([held, late].map(({ line }) => line.destroyed || once(line, "close")));
    expect(held.box.destroyed || (await once(held.box, "close"))).toBeTruthy();
    // What the box may always reach stays.
    more();
    expect(engine.line.destroyed).toBe(false);
    door.close();
  });
});
