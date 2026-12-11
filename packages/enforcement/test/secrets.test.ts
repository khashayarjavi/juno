import fc from "fast-check";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type DataClass, INTEGRITY_LEVELS, SENSITIVITY_LEVELS, compareSensitivity } from "../../contracts/src/index.js";
import { classifyContent, detectSecrets } from "../src/classify-content.js";
import { ContentScanner, SCAN_WORKERS } from "../src/content-scan.js";
import { manualTimer } from "./scan-helpers.js";
import { SECRET_PATTERNS_FILE, SecretPatternError, loadSecretPatterns } from "../src/secrets.js";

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
  // proves §1.4 ("Inspection may only raise sensitivity. It never lowers sensitivity and never confers integrity") on
  // the one function the system runs (D-413, D-450 review round 2): over random content values (strings, arrays and
  // objects at any depth, with and without a planted value somewhere in them) and every class, the class is never less
  // sensitive, its integrity is never changed, a hit always ends at secret, and no hit leaves the class exactly as declared
  it("never lowers a sensitivity or changes an integrity, over random contents", () => {
    const planted = fc.tuple(fc.string({ maxLength: 50 }), fc.constantFrom(...Object.values(PLANTED)), fc.string({ maxLength: 50 })).map(([a, b, c]) => a + b + c);
    const leaf = fc.oneof(fc.string({ maxLength: 300 }), planted, fc.integer(), fc.boolean(), fc.constant(null));
    const { value: content } = fc.letrec((tie) => ({
      value: fc.oneof({ depthSize: "small", withCrossShrink: true }, leaf, fc.array(tie("value"), { maxLength: 4 }), fc.dictionary(fc.oneof(fc.string({ maxLength: 20 }), planted), tie("value"), { maxKeys: 4 })),
    }));
    fc.assert(
      fc.property(content, fc.constantFrom(...SENSITIVITY_LEVELS), fc.constantFrom(...INTEGRITY_LEVELS), (value, sensitivity, integrity) => {
        const { dataClass, hits, raised } = classifyContent({ sensitivity, integrity }, value, PATTERNS);
        expect(compareSensitivity(dataClass.sensitivity, sensitivity)).toBeGreaterThanOrEqual(0);
        // N4 (D-413): `raised` is exactly "the class changed"
        expect(raised).toBe(dataClass.sensitivity !== sensitivity);
        expect(dataClass.integrity).toBe(integrity);
        if (hits.length > 0) expect(dataClass.sensitivity).toBe("secret");
        else expect(dataClass).toEqual({ sensitivity, integrity });
      }),
      { numRuns: 500 },
    );
    // no hit at every class: the class comes back exactly as declared, whatever the content's shape
    for (const sensitivity of SENSITIVITY_LEVELS)
      for (const integrity of INTEGRITY_LEVELS)
        expect(classifyContent({ sensitivity, integrity }, { stdout: "ok", items: [1, "two", { three: null }] }, PATTERNS)).toEqual({ dataClass: { sensitivity, integrity }, hits: [], raised: false });
  });

  // proves §1.4 and §16 item 5 ("A detector miss is an accepted residual"): a secret no pattern describes is missed, and
  // its content keeps the class its source gave it. Recorded deliberately: the detector is best-effort, never a guarantee
  it("misses a secret no pattern describes, which keeps its source's class (the accepted residual)", () => {
    const missed = ["the vault password is ", "correct-horse", "-battery-staple"].join("");
    expect(detectSecrets(missed, PATTERNS)).toEqual([]);
    expect(classifyContent({ sensitivity: "internal", integrity: "untrusted" }, { stdout: missed }, PATTERNS)).toEqual({ dataClass: { sensitivity: "internal", integrity: "untrusted" }, hits: [], raised: false });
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


describe("D-456 item 5: the worker classes ordinary content exactly as the classifier did before", () => {
  // proves D-456 item 5 (the differential): over the existing corpus (every planted value, alone and inside text, in
  // every output field, in base64, the accepted miss, ordinary outputs) and over random contents, at every class, the
  // worker's answer is exactly the classifier's own answer, reached by a finished scan
  it("answers what classifyContent answers, over the corpus and random contents", async () => {
    const scanner = new ContentScanner(PATTERNS);
    const corpus: unknown[] = [
      ...Object.values(PLANTED),
      ...Object.values(PLANTED).map((planted) => `config: ${planted} # end`),
      ...Object.values(PLANTED).map((planted) => ({ stdout: "ok", stderr: `boom\n${planted}` })),
      ...Object.values(PLANTED).map((planted) => ({ result: [{ detail: `\t${planted}` }] })),
      ...Object.values(PLANTED).map((planted) => ({ stdout_base64: Buffer.from(`bin\u0000${planted}`, "latin1").toString("base64") })),
      { stdout: ["the vault password is ", "correct-horse", "-battery-staple"].join("") },
      { stdout: "ok", items: [1, "two", { three: null }] },
      { stdout: "read:notes.txt\n", stderr: "cwd=/work/project", exit_code: 0 },
      "",
      null,
    ];
    for (const value of corpus)
      for (const sensitivity of SENSITIVITY_LEVELS)
        for (const integrity of INTEGRITY_LEVELS) expect(await scanner.scan({ sensitivity, integrity }, value)).toEqual({ ...classifyContent({ sensitivity, integrity }, value, PATTERNS), scan: "scanned" });
    const planted = fc.tuple(fc.string({ maxLength: 50 }), fc.constantFrom(...Object.values(PLANTED)), fc.string({ maxLength: 50 })).map(([a, b, c]) => a + b + c);
    const leaf = fc.oneof(fc.string({ maxLength: 300 }), planted, fc.integer(), fc.boolean(), fc.constant(null));
    const { value: content } = fc.letrec((tie) => ({
      value: fc.oneof({ depthSize: "small", withCrossShrink: true }, leaf, fc.array(tie("value"), { maxLength: 4 }), fc.dictionary(fc.oneof(fc.string({ maxLength: 20 }), planted), tie("value"), { maxKeys: 4 })),
    }));
    await fc.assert(
      fc.asyncProperty(content, fc.constantFrom(...SENSITIVITY_LEVELS), fc.constantFrom(...INTEGRITY_LEVELS), async (value, sensitivity, integrity) => {
        expect(await scanner.scan({ sensitivity, integrity }, value)).toEqual({ ...classifyContent({ sensitivity, integrity }, value, PATTERNS), scan: "scanned" });
      }),
      { numRuns: 200 },
    );
  });
});

describe("D-413 (review round 2): one function decides the class of content after inspection", () => {
  // proves D-413 ("one fact, one function") for §1.4's class, and D-456 item 1 ("one copy"): in every package's source,
  // the pattern matcher and the text walk are used only inside classify-content.ts, where classifyContent is the one
  // function that turns a hit into a class; that module is loaded only by the content scanner's worker (by URL, never
  // imported for a value), and no main-thread module calls classifyContent, not even as a fast path: every caller asks
  // the worker through ContentScanner.scan
  it("leaves classifyContent the only place a hit becomes a class, run only in the scanner's worker", () => {
    const packages = new URL("../../", import.meta.url);
    const sources = readdirSync(packages, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((pkg) => {
        const src = new URL(`${pkg.name}/src/`, packages);
        try {
          return readdirSync(src, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts")).map((name) => ({ file: `${pkg.name}/src/${name}`, text: readFileSync(new URL(name, src), "utf8") }));
        } catch {
          return [];
        }
      });
    const CLASSIFIER = "enforcement/src/classify-content.ts";
    const SCANNER = "enforcement/src/content-scan.ts";
    expect(sources.some((source) => source.file === CLASSIFIER)).toBe(true);
    const outside = sources.filter((source) => source.file !== CLASSIFIER);
    expect(outside.filter((source) => /\b(?:detectSecrets|textsOf)\b/.test(source.text)).map((source) => source.file)).toEqual([]);
    expect(sources.filter((source) => /\binspectForSecrets\b/.test(source.text)).map((source) => source.file)).toEqual([]);
    // The one call of the classifier outside its module is the worker's, in the scanner's worker source.
    expect(outside.filter((source) => /\bclassifyContent\(/.test(source.text)).map((source) => source.file)).toEqual([SCANNER]);
    const scanner = sources.find((source) => source.file === SCANNER)?.text ?? "";
    expect(scanner.match(/\bclassifyContent\(/g)).toHaveLength(1);
    expect(scanner).toMatch(/classifier\.classifyContent\(/);
    // No module imports a value from the classifier's module: only types, and the scanner's URL of it for the worker.
    for (const source of outside) {
      for (const line of source.text.split("\n").filter((each) => /["'][./]*\/?(?:[\w-]+\/)*classify-content\.(?:js|ts)["']/.test(each))) {
        expect(line, source.file).toMatch(/^(?:import|export) type \{|"\.\/classify-content\.ts" : "\.\/classify-content\.js"/);
      }
    }
    expect(outside.filter((source) => source.text.includes("classify-content.ts\"")).map((source) => source.file)).toEqual([SCANNER]);
    const classifier = sources.find((source) => source.file === CLASSIFIER)?.text ?? "";
    expect(classifier.match(/sensitivity: "secret"/g)?.length).toBe(1);
    // Increment 9 (Increment 8 review round 3, N4): whether the detector raised a class is read from the scan's `raised`,
    // never recomputed by comparing classes beside a scan
    const callers = outside.filter((each) => /\.scan\(\{|scanner\.scan\(|#scanner\.scan\(|env\.scan\(/.test(each.text));
    expect(callers.map((source) => source.file).toSorted()).toEqual(["runner/src/admission.ts", "runner/src/runner.ts"]);
    for (const source of callers) {
      expect(source.text, source.file).not.toMatch(/classified\.dataClass\.sensitivity !==|steer\.sensitivity !== declared|found\.dataClass\.sensitivity !==/);
      expect(source.text, source.file).toMatch(/\.raised\b/);
    }
  });
});

describe("D-460 item 3: ordinary outputs class exactly as before, through the first-in, first-out queue", () => {
  // proves D-460 item 3 (ordinary outputs class exactly as before): many ordinary scans asked at once, more than there
  // are workers, so most wait in the queue, each answer exactly what classifyContent answers, by a finished scan
  it("classes ordinary outputs exactly as before when they wait in the queue", async () => {
    const clock = manualTimer();
    const scanner = new ContentScanner(PATTERNS, { timer: clock.timer });
    const values: unknown[] = Array.from({ length: 6 * SCAN_WORKERS }, (_, index) =>
      index % 3 === 0 ? { stdout: `ok ${index}` } : index % 3 === 1 ? { stdout: "ok", stderr: `boom\n${Object.values(PLANTED)[index % Object.values(PLANTED).length]}` } : `line ${index}`,
    );
    const classes: DataClass[] = [{ sensitivity: "internal", integrity: "untrusted" }, { sensitivity: "public", integrity: "operator" }, { sensitivity: "secret", integrity: "derived" }];
    const asked = values.map((value, index) => ({ value, declared: classes[index % classes.length] ?? classes[0] }) as { readonly value: unknown; readonly declared: DataClass });
    const answers = await Promise.all(asked.map(async ({ value, declared }) => ({ value, declared, answer: await scanner.scan(declared, value) })));
    for (const { value, declared, answer } of answers) expect(answer).toEqual({ ...classifyContent(declared, value, PATTERNS), scan: "scanned" });
    expect(clock.pending()).toBe(0);
  });
});
