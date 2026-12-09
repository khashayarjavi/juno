import fc from "fast-check";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INTEGRITY_LEVELS, SENSITIVITY_LEVELS, compareSensitivity } from "../../contracts/src/index.js";
import { SECRET_PATTERNS_FILE, SecretPatternError, classifyContent, detectSecrets, inspectForSecrets, loadSecretPatterns } from "../src/secrets.js";

/**
 * C2 (spec §1.4, Slice 2 Increment 8; D-291, D-450): the operator's secret patterns, kept as data, each with its own
 * test; the detector only ever raises a sensitivity. Every planted value is built here at run time from pieces, so no
 * key-shaped text is ever stored whole in the repository.
 */

const PATTERNS = loadSecretPatterns();
const repeat = (text: string, times: number): string => text.repeat(times);

/** One planted value per pattern id, built at run time. A pattern added to the list without one here fails below. */
const PLANTED: Readonly<Record<string, string>> = {
  private_key_block: ["-----BEGIN ", "RSA PRIVATE", " KEY-----"].join(""),
  aws_access_key_id: ["AK", "IA", repeat("Q", 16)].join(""),
  github_token: ["gh", "p_", repeat("a1", 18)].join(""),
  github_fine_grained_token: ["github", "_pat_", repeat("b2_", 22)].join(""),
  anthropic_api_key: ["sk-", "ant-", repeat("c3", 12)].join(""),
  openai_style_api_key: ["sk-", repeat("d4", 17)].join(""),
  google_api_key: ["AI", "za", repeat("e", 35)].join(""),
  slack_token: ["xo", "xb-", repeat("f5", 6)].join(""),
  telegram_bot_token: ["123456789", ":", repeat("g", 35)].join(""),
  jwt: ["ey", "J", repeat("h", 10), ".ey", "J", repeat("i", 10), ".", repeat("j", 10)].join(""),
  bearer_header: ["Authorization", ": Bearer ", repeat("k", 20)].join(""),
  url_password: ["https", "://user:", "hunt", "er22", "@example.org/x"].join(""),
};

describe("D-291: the operator's pattern list, each pattern with its own test", () => {
  // proves D-291 ("each pattern with a test"): every pattern in the data file has a planted value here; a pattern added
  // without one fails this test, so none is ever untested
  it("has a planted value for every pattern, and none for a pattern it does not list", () => {
    expect(PATTERNS.map((pattern) => pattern.id).toSorted()).toEqual(Object.keys(PLANTED).toSorted());
  });

  // proves D-291 and §1.4: each pattern matches its planted value, alone and inside surrounding text
  for (const [id, planted] of Object.entries(PLANTED)) {
    it(`matches its planted value: ${id}`, () => {
      expect(detectSecrets(planted, PATTERNS)).toContain(id);
      expect(detectSecrets(`config: ${planted} # end`, PATTERNS)).toContain(id);
    });
  }

  // proves D-291 (fail-closed): a list that repeats an id, holds a pattern that does not compile, or one that matches
  // empty text (which would match everything) is refused whole
  it("refuses a list with a repeated id, a broken pattern, or one matching empty text", () => {
    const dir = mkdtempSync(join(tmpdir(), "juno-secrets-"));
    try {
      const write = (patterns: unknown): string => {
        const file = join(dir, `${String(Math.random()).slice(2)}.json`);
        writeFileSync(file, JSON.stringify({ patterns }));
        return file;
      };
      expect(() => loadSecretPatterns(write([{ id: "a_b", description: "x", pattern: "ab" }, { id: "a_b", description: "y", pattern: "cd" }]))).toThrow(SecretPatternError);
      expect(() => loadSecretPatterns(write([{ id: "a_b", description: "x", pattern: "(" }]))).toThrow(/does not compile/);
      expect(() => loadSecretPatterns(write([{ id: "a_b", description: "x", pattern: "x*" }]))).toThrow(/matches empty text/);
      expect(() => loadSecretPatterns(join(dir, "absent.json"))).toThrow(/cannot be read/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // proves D-291 ("kept as data"): the list is the operator's data file, read as it stands
  it("is read from the operator's data file", () => {
    const listed = (JSON.parse(readFileSync(SECRET_PATTERNS_FILE, "utf8")) as { patterns: { id: string }[] }).patterns.map((pattern) => pattern.id);
    expect(PATTERNS.map((pattern) => pattern.id)).toEqual(listed);
  });
});

describe("§1.4: inspection may only raise sensitivity; it never lowers one and never confers integrity", () => {
  // proves §1.4 ("Inspection may only raise sensitivity. It never lowers sensitivity and never confers integrity"):
  // over random content (planted values mixed in) and every class, the inspected class is never less sensitive, its
  // integrity is never changed, and a hit always ends at secret
  it("never lowers a sensitivity or changes an integrity, over random contents", () => {
    const content = fc.oneof(fc.string({ maxLength: 300 }), fc.tuple(fc.string({ maxLength: 50 }), fc.constantFrom(...Object.values(PLANTED)), fc.string({ maxLength: 50 })).map(([a, b, c]) => a + b + c));
    fc.assert(
      fc.property(content, fc.constantFrom(...SENSITIVITY_LEVELS), fc.constantFrom(...INTEGRITY_LEVELS), (text, sensitivity, integrity) => {
        const { dataClass, hits } = inspectForSecrets({ sensitivity, integrity }, text, PATTERNS);
        expect(compareSensitivity(dataClass.sensitivity, sensitivity)).toBeGreaterThanOrEqual(0);
        expect(dataClass.integrity).toBe(integrity);
        if (hits.length > 0) expect(dataClass.sensitivity).toBe("secret");
        else expect(dataClass).toEqual({ sensitivity, integrity });
      }),
      { numRuns: 500 },
    );
  });

  // proves §1.4 and §16 item 5 ("A detector miss is an accepted residual"): a secret no pattern describes is missed, and
  // its content keeps the class its source gave it. Recorded deliberately: the detector is best-effort, never a guarantee
  it("misses a secret no pattern describes, which keeps its source's class (the accepted residual)", () => {
    const missed = ["the vault password is ", "correct-horse", "-battery-staple"].join("");
    expect(detectSecrets(missed, PATTERNS)).toEqual([]);
    expect(inspectForSecrets({ sensitivity: "internal", integrity: "untrusted" }, missed, PATTERNS)).toEqual({ dataClass: { sensitivity: "internal", integrity: "untrusted" }, hits: [] });
  });
});

describe("D-450 (review round 1 F2): the detector reads each text as it is", () => {
  // proves §1.4 through the runner's input shape: a planted value anywhere in a content value (any string leaf, at any
  // depth, after a newline or a tab, or inside a base64 field) is found, and the class only ever rises
  it("finds a planted value in any string leaf, after control characters, or in base64", () => {
    const shape = fc.tuple(fc.constantFrom(...Object.values(PLANTED)), fc.constantFrom("\n", "\t", "\r\n", " "), fc.string({ maxLength: 20 }), fc.constantFrom("stdout", "stderr", "text", "detail"), fc.boolean());
    fc.assert(
      fc.property(shape, fc.constantFrom(...SENSITIVITY_LEVELS), fc.constantFrom(...INTEGRITY_LEVELS), ([planted, before, prefix, field, nested], sensitivity, integrity) => {
        const leaf = `${prefix}${before}${planted}`;
        const value = nested ? { result: [{ [field]: leaf }] } : { [field]: leaf };
        const { dataClass, hits } = classifyContent({ sensitivity, integrity }, value, PATTERNS);
        expect(hits.length).toBeGreaterThan(0);
        expect(dataClass).toEqual({ sensitivity: "secret", integrity });
      }),
      { numRuns: 300 },
    );
    expect(classifyContent({ sensitivity: "internal", integrity: "untrusted" }, { stderr: ["boom", "\n", PLANTED["aws_access_key_id"] ?? ""].join("") }, PATTERNS).hits).toContain("aws_access_key_id");
    expect(classifyContent({ sensitivity: "internal", integrity: "untrusted" }, { stdout_base64: Buffer.from(`bin\u0000${PLANTED["github_token"] ?? ""}`, "latin1").toString("base64") }, PATTERNS).hits).toContain("github_token");
  });

  // proves D-450 (review round 1 N2): the build ships the pattern list where a built module looks for it
  it("is copied by the build to where a built module resolves it", () => {
    const makefile = readFileSync(new URL("../../../Makefile", import.meta.url), "utf8");
    expect(makefile).toContain("cp -R packages/registry/secrets dist/registry/secrets");
    expect(SECRET_PATTERNS_FILE.endsWith(join("registry", "secrets", "patterns.json"))).toBe(true);
  });
});

