import { once } from "node:events";
import { PassThrough, type Duplex } from "node:stream";
import { describe, expect, it } from "vitest";
import { Door } from "../src/index.js";

/** What the box hears until its connection ends. */
async function heard(box: Duplex): Promise<string> {
  let said = "";
  box.on("data", (chunk: Buffer) => (said += chunk.toString("latin1")));
  box.on("error", () => undefined);
  box.on("end", () => box.destroy());
  await once(box, "close");
  return said;
}
const ask = (door: Door, text: string): Promise<string> => {
  const box = door.open();
  box.write(text);
  return heard(box);
};
const connectTo = (target: string): string => `CONNECT ${target} HTTP/1.1\r\nhost: ${target}\r\n\r\n`;

describe("JUNO's one address, as a program in a box reaches it (spec/architecture.md §5.6; 3A.5)", () => {
  // proves 3A.5 ("each engine's program reaches its provider only"): a host nobody opened, a look-alike of an open one,
  // another port, an address with a login in it, and a plain web request are all refused
  it("refuses every host but those the engine opens, and every port but TLS", async () => {
    const door = new Door({ hosts: ["api.example.com", "*.pages.example.com"] });
    for (const target of ["evil.example.com:443", "api.example.com.evil.com:443", "pages.example.com:443", "evilpages.example.com:443", "api.example.com:80", "api.example.com:22", "me@api.example.com:443", "127.0.0.1:443", "[::1]:443", "api.example.com"]) {
      expect(await ask(door, connectTo(target)), target).toMatch(/^HTTP\/1\.1 403 /);
    }
    expect(await ask(door, "GET http://api.example.com/ HTTP/1.1\r\nhost: api.example.com\r\nconnection: close\r\n\r\n")).toMatch(/^HTTP\/1\.1 403 /);
    expect(await ask(door, "GET / HTTP/1.1\r\nhost: juno\r\nconnection: close\r\n\r\n")).toMatch(/^HTTP\/1\.1 403 /);
  });

  // proves 3A.5: a host opened for one call is open while any call that asked for it runs, and shut after the last
  it("opens a host for as long as the calls that asked for it run", async () => {
    const door = new Door({});
    const refused = async (): Promise<boolean> => (await ask(door, connectTo("localhost:443"))).startsWith("HTTP/1.1 403 ");
    expect(await refused()).toBe(true);
    const [first, second] = [door.allow("LOCALHOST"), door.allow("localhost")];
    first();
    first();
    expect(await refused()).toBe(false);
    second();
    expect(await refused()).toBe(true);
  });

  // proves P3A-R5: a host a package names is one of the internet; a name of its own that stands for this machine or its
  // network leads nowhere, where a host the engine opens may
  it("reaches no address of this machine by a name a package gave", async () => {
    expect(await ask(new Door({ hosts: ["localhost"], publicOnly: true }), connectTo("localhost:443"))).toMatch(/^HTTP\/1\.1 502 [^]*\(ERR_IP_BLOCKED\)/);
    expect(await ask(new Door({ hosts: ["localhost"] }), connectTo("localhost:443"))).not.toContain("ERR_IP_BLOCKED");
  });

  // proves 3A.5: JUNO's own services are reached by name at any port and by no name that is not one; what an object
  // answers to by itself is no service
  it("carries a service JUNO names, both ways, and no other", async () => {
    const echo = (): Duplex => new PassThrough();
    const door = new Door({ services: { tools: echo } });
    const box = door.open();
    box.write(connectTo("tools:1"));
    const [first] = (await once(box, "data")) as [Buffer];
    expect(first.toString("latin1")).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
    box.write("a word");
    expect(String((await once(box, "data"))[0])).toBe("a word");
    door.close();
    expect(await ask(new Door({ services: { tools: echo } }), connectTo("constructor:1"))).toMatch(/^HTTP\/1\.1 403 /);
  });

  // proves 3A.5: once the engine closed it, nothing of the box reaches anything, a connection that was open included
  it("is shut for good once it is closed", async () => {
    const door = new Door({ answer: (_request, response) => void response.end("juno") });
    expect(await ask(door, "GET / HTTP/1.1\r\nhost: juno\r\nconnection: close\r\n\r\n")).toContain("juno");
    const open = heard(door.open());
    door.close();
    expect(await open).toBe("");
    expect(await ask(door, "GET / HTTP/1.1\r\nhost: juno\r\n\r\n")).toBe("");
  });
});
