import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DraftAnswer, ServiceClient } from "../../service/src/index.js";
import { appApprover, serviceOnce, startMarks } from "../src/desktop-app.js";
import type { UpIo } from "../src/up.js";

/** Phase 3B Increment 3B.6 (D-1019): what the runner gives the desktop app. The app itself: packages/app. */

const draft = (approval: DraftAnswer["approval"]): DraftAnswer => ({ approval, signing_bytes: Buffer.from("the grant").toString("base64") }) as unknown as DraftAnswer;

describe("the desktop app's approval (R4)", () => {
  // proves R4: the platform signs the service's own bytes with his method; what he does not allow there is no signature
  it("is the platform's", async () => {
    const asked: string[] = [];
    let allows = true;
    const approver = appApprover({ sign: (method, bytes) => Promise.resolve(void asked.push(`${method}: ${bytes.toString()}`)).then(() => (allows ? { signature: "s" } : { declined: true })) });
    expect(await approver.sign(draft("hello"))).toBe("s");
    allows = false;
    expect(await approver.sign(draft("kept"))).toBeNull();
    expect(asked).toEqual(["hello: the grant", "kept: the grant"]);
  });

  // proves R4: without a key of his nothing is asked, and he hears what to do
  it("needs a key JUNO Setup made", () => {
    const approver = appApprover({ sign: () => Promise.reject(new Error("asked to sign")) });
    for (const none of [null, "other"] as const) expect(() => approver.ready(draft(none))).toThrow(/Run JUNO Setup again/);
    expect(() => approver.ready(draft("device"))).not.toThrow();
  });
});

describe("the desktop app's way to the service", () => {
  const client = {} as ServiceClient;
  const up = (more: Partial<UpIo>, starts: string[]): UpIo => ({ answers: () => Promise.resolve(false), start: () => Promise.resolve(starts.push("start")).then(() => 0), tick: () => Promise.resolve(), seconds: 2, out: () => undefined, err: () => undefined, ...more });

  // proves NS-9: one click is enough: the service is started with the app; one that is ended later on purpose stays ended
  it("starts it once, as the app opens", async () => {
    const starts: string[] = [];
    let runs = false;
    const connect = serviceOnce(up({ answers: () => Promise.resolve(runs), tick: () => Promise.resolve(void (runs = true)) }, starts), () => (runs ? Promise.resolve(client) : Promise.reject(new Error("no answer"))), () => Promise.resolve(void starts.push("look for a newer JUNO")));
    expect(await connect()).toBe(client);
    runs = false;
    await expect(connect()).rejects.toThrow("no answer");
    expect(starts).toEqual(["start", "look for a newer JUNO"]);
  });

  // proves D-569 in the app: a service that does not come says why, and the app can ask again
  it("says why it did not come", async () => {
    const connect = serviceOnce(up({ gaveUp: () => "the journal is damaged" }, []), () => Promise.reject(new Error("no answer")), () => Promise.reject(new Error("looked too early")));
    await expect(connect()).rejects.toThrow(/did not start. It said:\nthe journal is damaged/);
    await expect(connect()).rejects.toThrow("no answer");
  });
});

describe("point 3: the service starts beside the window (D-789)", () => {
  const client = {} as ServiceClient;
  // proves it: `begin` starts it before the page asks, once, and a start that failed is still said to the one who asks
  it("starts at once, and keeps why it failed for the page", async () => {
    let starts = 0;
    const connect = serviceOnce(
      { answers: () => Promise.resolve(false), start: () => Promise.resolve((starts += 1)).then(() => 0), tick: () => Promise.resolve(), seconds: 1, out: () => undefined, err: () => undefined, gaveUp: () => "the journal is damaged" },
      () => Promise.resolve(client),
      () => Promise.resolve(),
    );
    connect.begin();
    await expect(connect()).rejects.toThrow(/the journal is damaged/);
    expect(await connect()).toBe(client);
    expect(starts).toBe(1);
  });

  // proves D-788: the steps of a start are noted only where a window of a start waits for them
  it("notes the steps for the window of a start", () => {
    expect(startMarks({})).toBeNull();
    const log = join(mkdtempSync(join(tmpdir(), "juno-marks-")), "start.log");
    startMarks({ JUNO_START_LOG: log, JUNO_START_AT: "1000" }, () => 1250)?.mark("app window opened");
    expect(readFileSync(log, "utf8")).toBe("250 app window opened\n");
  });
});
