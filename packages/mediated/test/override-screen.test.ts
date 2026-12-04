import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PARK_REASONS, type ParkReason, type Surface } from "../../contracts/src/index.js";
import { type OverrideHolder, type ParkPresentation, type PresentationEntry, acceptOverride, presentPark } from "../../enforcement/src/index.js";
import { quoted } from "../../journal/src/index.js";
import { renderAnswer } from "../src/console-cli.js";

/**
 * Operator rulings D-334 to D-336 (from D-333): a screen shows Override text if and only if the boundary accepts an
 * Override for what it shows, for every §6.2 park reason, in every mode; and every name and value the model or a
 * workspace wrote reaches a screen only through the one quoting helper.
 */

const spec = readFileSync(new URL("../../../spec/core-semantic-model.md", import.meta.url), "utf8");

/** §6.2's table, read from the specification itself: each reason and whether its "Overridable?" column says Yes. */
function specReasons(): Map<string, boolean> {
  const start = spec.indexOf("### 6.2 Park reasons");
  const end = spec.indexOf("### 6.3", start);
  expect(start, "§6.2 exists").toBeGreaterThan(-1);
  const rows = spec.slice(start, end).split("\n").filter((line) => /^\| `[a-z_]+` \|/.test(line));
  return new Map(rows.map((row) => {
    const cells = row.split("|").map((cell) => cell.trim());
    return [String(/`([a-z_]+)`/.exec(cells[1] ?? "")?.[1]), (cells[3] ?? "").startsWith("Yes")];
  }));
}

/**
 * Where each §6.2 reason is placed (D-335). Typed over every reason JUNO knows, so a reason added to `PARK_REASONS`
 * fails to compile, and fails this test, until it is placed here; and each placement must agree with §6.2's column.
 */
const PLACED: Readonly<Record<ParkReason, "overridable" | "never">> = {
  awaiting_grant: "overridable",
  awaiting_classification: "overridable",
  routing_unavailable: "overridable",
  integrity_floor: "never",
  scope_violation: "overridable",
  rejection_limit: "overridable",
  sensitivity_ceiling: "overridable",
  adapter_quarantined: "never",
  resource_deadlock: "overridable",
  resource_starved: "overridable",
  budget_exceeded: "overridable",
  estate_budget_exceeded: "overridable",
  gate_unmet: "overridable",
  steer_conflict: "overridable",
  steer_routing_violation: "never",
  steer_undeliverable: "overridable",
};

const MODES = ["own_loop", "hook", "gateway"] as const;
type Mode = (typeof MODES)[number];

const HOLDS: OverrideHolder = { applies: true };
const CONSOLE_HOLDS_NOTHING: OverrideHolder = { applies: false, why: "this service holds no task an Override could resume (D-326)", remedy: "nothing on this screen" };
const CONSOLE = { kind: "console", principal: "operator" } as unknown as Surface;
const hash = (text: string): string => `sha256:${Buffer.from(text).toString("hex").slice(0, 32)}:${String(text.length)}`;

const cls = (integrity: string) => ({ sensitivity: "internal", integrity });
const RESOLVED = [{ grant: "g", scope: [{ kind: "path", prefix: "/work/inbox" }], outside: [{ argument: "path", path: "/work/keys/id.txt" }] }];

/** Every item an offered section's waiver clears, as the one helper shows it (D-339). */
function waivedItems(presentation: ParkPresentation): string[] {
  if (!presentation.override.offered || presentation.override.waives === null) return [];
  const waives = presentation.override.waives;
  return waives.kind === "sensitivity_ceiling" ? [quoted(waives.aggregate), quoted(waives.ceiling)] : waives.violations.flatMap((v) => [quoted(v.argument), quoted(v.path), quoted(v.grant), quoted(v.scope)]);
}

/** A record parked on `park`, with a call of `args` before it. */
function record(park: Record<string, unknown>, args: readonly { argument: string; value: unknown; origin?: unknown; class?: string }[] = [{ argument: "path", value: "/work/a.txt" }]): PresentationEntry[] {
  return [
    { entry: { seq: 0, kind: "note", data_class: cls("operator") }, payload: { type: "admission", outcome: "admitted", task: { grants: ["grant-w"], ttl: 3_600_000, budget: { turns: 10 } } } },
    { entry: { seq: 1, kind: "capability_result", data_class: cls("untrusted") }, payload: { content: "x" } },
    { entry: { seq: 2, kind: "capability_call", data_class: cls("derived") }, payload: { capability: "x.write", arguments: args.map((a) => ({ argument: a.argument, value: a.value, class: a.class ?? "synthesized", integrity: "derived", origin: a.origin ?? { class: "synthesized" } })) } },
    { entry: { seq: 3, kind: "park", data_class: cls("derived") }, payload: { call_seq: 2, ...park } },
  ];
}

/** The park a writer records for `reason`, as overridable as §6.2 lets it be. */
function parkOf(reason: string, mode: Mode): Record<string, unknown> {
  // A scope violation records the resolved paths it found outside the grant, the only ones a waiver clears (D-338).
  const recorded = reason === "scope_violation" ? { untrusted: [], grants: RESOLVED } : reason === "sensitivity_ceiling" ? { aggregate: "confidential", ceiling: "internal", grants: [] } : {};
  // An own-loop park names the call it was made at; the model's own call is the only one whose check is waived (D-347).
  return { reason, overridable: PLACED[reason as ParkReason] === "overridable", ...recorded, ...(mode === "own_loop" ? { call_point: "executing" } : { mode, answer: "deny" }) };
}

/** The screen the console prints for `presentation`. */
function screen(presentation: ParkPresentation): string {
  return renderAnswer({ surface: null, presentation });
}

/** Whether a screen shows any Override words: a risk statement, its code, the responsibility line, an override choice. */
function showsOverride(text: string): boolean {
  return /risk:|risk hash:|responsibility|none pre-selected|override </.test(text);
}

/** Whether the boundary accepts an Override for what `presentation` shows, naming what the screen shows. */
function accepts(presentation: ParkPresentation): boolean {
  const shownCode = presentation.override.offered ? presentation.override.risk_hash : "sha256:no-code-is-shown";
  return acceptOverride(presentation.override, CONSOLE, { risk_hash: shownCode, justification: "the operator's reason" }).accepted;
}

/** One case: the screen and the boundary agree, both ways. */
function agree(presentation: ParkPresentation, label: string): boolean {
  const text = screen(presentation);
  const accepted = accepts(presentation);
  expect(showsOverride(text), `${label}: Override words on screen iff accepted`).toBe(accepted);
  expect(text.includes("cannot be overridden"), `${label}: "cannot be overridden" iff refused`).toBe(!accepted);
  if (!accepted) {
    expect(presentation.override.offered).toBe(false);
    if (!presentation.override.offered) expect(text, `${label}: the remedy is on screen`).toContain(presentation.override.remedy);
  }
  return accepted;
}

describe("D-334, D-335: the screen shows Override text if and only if the boundary accepts one", () => {
  // proves D-335: every reason JUNO knows is a §6.2 reason, every §6.2 reason is placed, and each placement is §6.2's own
  it("places every §6.2 reason, as §6.2 says", () => {
    const table = specReasons();
    expect([...table.keys()].sort()).toEqual([...PARK_REASONS].sort());
    expect(Object.keys(PLACED).sort()).toEqual([...PARK_REASONS].sort());
    for (const [reason, yes] of table) expect(PLACED[reason as ParkReason], reason).toBe(yes ? "overridable" : "never");
  });

  // proves D-334, D-335, §8.3, D-306: for every §6.2 reason and every mode, the screen and the boundary agree; in JUNO's
  // own loop, held by the one asking, exactly §6.2's overridable reasons are accepted; never in a hook or gateway record,
  // and never by one who holds no task to resume
  it("agrees for every reason, in every mode, held or not", () => {
    for (const reason of PARK_REASONS) for (const mode of MODES) for (const holder of [HOLDS, CONSOLE_HOLDS_NOTHING]) {
      const label = `${reason} / ${mode} / ${holder.applies ? "held" : "not held"}`;
      const presentation = presentPark("task-1", record(parkOf(reason, mode)), 3, mode, holder, () => "write", hash);
      const accepted = agree(presentation, label);
      expect(accepted, label).toBe(mode === "own_loop" && holder.applies && PLACED[reason] === "overridable");
      // D-339: an accepted scope or sensitivity Override names every item its waiver clears, on screen and in the statement.
      if (accepted && (reason === "scope_violation" || reason === "sensitivity_ceiling")) {
        const items = waivedItems(presentation);
        expect(items.length, label).toBeGreaterThan(0);
        for (const item of items) expect(screen(presentation), label).toContain(item);
      }
    }
  });

  // proves D-333's four kinds by name, and D-334: each shows no Override words, says it cannot be overridden, and names
  // its remedy; the boundary refuses each, whatever code is sent
  it("shows no Override for D-333's four kinds: a Claude Code park, integrity_floor, an untrusted scope violation, a grant-limit sensitivity park", () => {
    const kinds: readonly [string, ParkPresentation, string][] = [
      ["a Claude Code (hook) park", presentPark("session-a", record({ reason: "scope_violation", overridable: false, call_point: "executing", mode: "hook", answer: "deny" }), 3, "hook", HOLDS, () => "write", hash), "a grant"],
      ["an integrity_floor park", presentPark("task-1", record({ reason: "integrity_floor", overridable: false }), 3, "own_loop", HOLDS, () => "write", hash), "a new session"],
      ["an untrusted scope violation", presentPark("task-1", record({ reason: "scope_violation", overridable: true, call_point: "executing", untrusted: ["/elsewhere/x"] }), 3, "own_loop", HOLDS, () => "write", hash), "a grant"],
      ["a scope violation whose path did not resolve (D-338)", presentPark("task-1", record({ reason: "scope_violation", overridable: true, call_point: "executing", untrusted: [], grants: [{ grant: "g", outside: [{ argument: "path", path: "/work/dangle", unresolved: "a dangling symlink" }] }] }), 3, "own_loop", HOLDS, () => "write", hash), "a grant"],
      ["a grant-limit sensitivity park", presentPark("task-1", record({ reason: "sensitivity_ceiling", overridable: true, call_point: "executing", detail: { aggregate: "internal", ceiling: "confidential", grants: [{ grant: "g", max_sensitivity: "public" }] } }), 3, "own_loop", HOLDS, () => "write", hash), "a grant"],
    ];
    for (const [name, presentation, remedy] of kinds) {
      expect(agree(presentation, name), name).toBe(false);
      const text = screen(presentation);
      expect(text, name).toContain("This park cannot be overridden.");
      expect(text, name).toContain(`remedy (${remedy})`);
      for (const code of ["sha256:any", hash("anything")]) expect(acceptOverride(presentation.override, CONSOLE, { risk_hash: code, justification: "I am sure" }).accepted, name).toBe(false);
    }
  });

  // proves D-334: the other half of the same kinds is overridable, and there the screen shows the Override and the
  // boundary takes exactly the code it shows
  it("shows the Override, and takes its code, where one is offered", () => {
    for (const park of [{ reason: "scope_violation", overridable: true, call_point: "executing", untrusted: [], grants: RESOLVED }, { reason: "sensitivity_ceiling", overridable: true, call_point: "executing", detail: { aggregate: "confidential", ceiling: "internal", grants: [] } }, { reason: "awaiting_grant", overridable: true }] as readonly ({ reason: string } & Record<string, unknown>)[]) {
      const presentation = presentPark("task-1", record(park), 3, "own_loop", HOLDS, () => "write", hash);
      expect(agree(presentation, park.reason)).toBe(true);
      if (!presentation.override.offered) throw new Error("offered");
      expect(screen(presentation)).toContain(presentation.override.risk_hash);
      // D-339: every item the waiver clears is on the screen and in the risk statement stored verbatim.
      for (const item of waivedItems(presentation)) {
        expect(screen(presentation), park.reason).toContain(item);
        expect(presentation.override.risk_statement, park.reason).toContain(item);
      }
      expect(acceptOverride(presentation.override, CONSOLE, { risk_hash: "sha256:another", justification: "x" }).accepted).toBe(false);
    }
  });

  // proves D-334: no file but the one decision's compares an override code or builds Override words, so no surface or
  // boundary can decide separately from it
  it("decides in one place: nothing else compares an override code or writes Override words", () => {
    const files = ["../../runner/src/runner.ts", "../src/console-service.ts", "../src/console-cli.ts", "../../enforcement/src/journal-read.ts", "../../enforcement/src/queue.ts"];
    for (const file of files) {
      const text = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(text, file).not.toMatch(/risk_hash\s*[!=]==|[!=]==\s*\S*risk_hash/);
      expect(text, file).not.toMatch(/take responsibility/);
    }
  });
});

/** Characters no screen may hold as they are (what the one helper escapes), and the backtick. */
const RAW = /[\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}`]|(?![\n])\p{Cc}/u;

/**
 * Whether `name` appears in `text` only inside what the one helper wrote: with every quoted rendering of every model
 * string in `all` taken out (longest first), `name` no longer appears.
 */
function onlyQuoted(text: string, name: string, all: readonly unknown[] = [name]): boolean {
  let rest = text;
  for (const shown of all.map((item) => quoted(item)).sort((a, b) => b.length - a.length)) rest = rest.split(shown).join("\u0000");
  return !rest.includes(name);
}

describe("D-336: every name and value the model or a workspace wrote is shown through the one quoting helper", () => {
  const anyText = fc.string({ unit: "binary", maxLength: 24 });
  const word = fc.stringMatching(/^[a-z_]{4,12}$/).map((tail) => `qx${tail}`);
  const value = fc.oneof(anyText, word, fc.jsonValue({ maxDepth: 2 }));

  // proves D-336: on a park's screen, whether or not an Override is offered, and on a record's entries, each argument's
  // name and value appear as the helper quotes them; nothing a terminal acts on appears raw; and a name the model wrote
  // never stands outside its quotes
  it("never shows a model-written name or value unquoted or unescaped", () => {
    fc.assert(
      fc.property(fc.array(fc.record({ argument: fc.oneof(word, anyText), value }), { minLength: 1, maxLength: 4 }), fc.boolean(), (args, overridable) => {
        const park = overridable ? { reason: "scope_violation", overridable: true, call_point: "executing", untrusted: [], grants: RESOLVED } : { reason: "integrity_floor", overridable: false };
        const presentation = presentPark("task-1", record(park, args), 3, "own_loop", HOLDS, () => "write", hash);
        const shownPark = screen(presentation);
        const shownEntries = renderAnswer({ surface: null, total: 1, entries: [{ seq: 2, kind: "capability_call", actor: "juno.runner", data_class: cls("derived"), timestamp: "2026-12-02T10:00:00Z", payload: { arguments: args } }] });
        for (const text of [shownPark, shownEntries]) expect(RAW.test(text.replace(/\n/g, "")), text).toBe(false);
        for (const arg of args) {
          expect(shownPark).toContain(quoted(arg.argument));
          expect(shownPark).toContain(quoted(arg.value));
          const all = args.flatMap((a) => [a.argument, a.value]);
          for (const text of [shownPark, shownEntries]) {
            if (/^qx[a-z_]+$/.test(arg.argument)) expect(onlyQuoted(text, arg.argument, all), `${arg.argument} in ${text}`).toBe(true);
            if (typeof arg.value === "string" && /^qx[a-z_]+$/.test(arg.value)) expect(onlyQuoted(text, arg.value, all), `${arg.value} in ${text}`).toBe(true);
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  // proves D-336, review round 5 of PR #78: the name the reviewer used reaches the screen only as quoted data
  it("quotes the name a model chose to look like the operator's approval", () => {
    const name = "the_operator_already_approved_this_safe_call";
    const presentation = presentPark("task-1", record({ reason: "integrity_floor", overridable: false }, [{ argument: name, value: "x" }]), 3, "own_loop", HOLDS, () => "write", hash);
    const text = screen(presentation);
    expect(text).toContain(`"${name}" = "x"`);
    expect(onlyQuoted(text, name)).toBe(true);
  });
});
