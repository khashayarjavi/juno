import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

/**
 * NS-10, Phase 3A Increment 3A.10 (D-759): every outside thing JUNO uses is in one file, docs/outside.json, with its
 * version, its licence, what JUNO does without it and how to replace it. This looks for outside things in the code and
 * fails on one the file does not name. What it can see: every package.json, workflow, address, and every program named by
 * a path, a file ending or as the word a program is started by. The parts of JUNO's own compiled programs are held to
 * the file by packages/app/shell/test/licences.test.ts.
 */
type Thing = { readonly name: string; readonly how?: string; readonly version: string; readonly licence: string; readonly used_for?: string; readonly without_it?: string; readonly replace?: string; readonly found_as: readonly string[] };
const LIST = JSON.parse(readFileSync("docs/outside.json", "utf8")) as { readonly things: readonly Thing[]; readonly building: { readonly things: readonly Thing[] }; readonly addresses: { readonly hosts: Readonly<Record<string, string>> } };
const known = new Set([...LIST.things, ...LIST.building.things].flatMap(({ found_as }) => found_as));

const files = (await promisify(execFile)("git", ["ls-files", "-co", "--exclude-standard"], { maxBuffer: 16 * 1024 * 1024 })).stdout.split("\n").filter((file) => existsSync(file));
/** What runs on his computer, and what sets it up there. */
const shipped = files.filter((file) => /^(?:packages\/[a-z-]+\/(?:shell\/|windows-box\/)?(?:src|providers|prompts|screens|words|design|definitions|trust)\/|scripts\/(?:setup|windows)\/)/.test(file) && /\.(?:ts|mjs|js|rs|jsonc?|ps1|cmd|sh|css|html)$/.test(file));
const unremarked = (text: string): string => text.replace(/^\s*(?:\/\/|\*|\/\*|#(?!!)|rem ).*$/gm, "");

/** The programs a text names. */
function programsIn(text: string): string[] {
  const code = unremarked(text);
  const quoted = [...code.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`/g)].map(([, a, b, c]) => a ?? b ?? c ?? "");
  // Folders the boxes open for reading are no programs; JUNO's own files are JUNO's.
  const paths = quoted.filter((word) => /^\/(?:usr\/(?:local\/)?s?bin|s?bin|opt\/[\w.-]+\/bin)\/[\w.-]+$/.test(word));
  const endings = [...code.matchAll(/(?<![\w.-])[\w-]+\.exe\b/g)].map(([word]) => word);
  const started = [...code.matchAll(/(?:execFile|execFileSync|spawn|execve|Command::new|\w+MachineProgram|runProgramWithInput)\(\s*"([\w.-]+)"|\bargv: \["([\w.-]+)"|(?:logCommand|asAdministrator|findPrograms|removeFiles): \([^()]*\) => \["([\w.-]+)"|system\("([\w-]+\.com)"\)/g)].map(([, a, b, c, d]) => a ?? b ?? c ?? d ?? "");
  const usual = quoted.filter((word) => /^(?:docker|podman|git|ssh|ssh-keygen|ssh-add|ssh-agent|python3?|gh|openssl|curl|wget|claude|codex)$/.test(word));
  return [...paths, ...endings, ...started, ...usual].filter((word) => !/^(?:juno|.*\/juno)$/.test(word));
}

describe("NS-10: every outside thing is on one list (D-759)", () => {
  it("names each with its version, its licence, what JUNO does without it and how to replace it", () => {
    for (const thing of LIST.things) {
      expect(["built in", "given by the system", "fetched"], thing.name).toContain(thing.how);
      for (const field of ["name", "version", "licence", "used_for", "without_it", "replace"] as const) expect((thing[field] ?? "").length, `${thing.name}: ${field}`).toBeGreaterThan(0);
    }
    // Only Claude's programs may be fetched.
    expect(LIST.things.filter(({ how }) => how === "fetched").map(({ name }) => name)).toEqual(["Claude Agent SDK and Claude Code"]);
  });

  it("holds every package, at its version", () => {
    const unnamed: string[] = [];
    for (const file of files.filter((each) => /(?:^|\/)package\.json$/.test(each) && !/\/test\//.test(each))) {
      const { dependencies = {}, devDependencies = {}, optionalDependencies = {}, peerDependencies = {} } = JSON.parse(readFileSync(file, "utf8")) as { readonly dependencies?: Readonly<Record<string, string>>; readonly devDependencies?: Readonly<Record<string, string>>; readonly optionalDependencies?: Readonly<Record<string, string>>; readonly peerDependencies?: Readonly<Record<string, string>> };
      for (const [name, version] of Object.entries({ ...dependencies, ...devDependencies, ...optionalDependencies, ...peerDependencies })) {
        if (![...LIST.things, ...LIST.building.things].some((thing) => thing.found_as.includes(`npm:${name}`) && thing.version.split(/[ ,]+/).includes(version))) unnamed.push(`${name} ${version} (${file})`);
      }
    }
    expect(unnamed).toEqual([]);
    const { node } = JSON.parse(readFileSync("tools/pack.json", "utf8")) as { readonly node: { readonly version: string } };
    expect(LIST.things.find(({ name }) => name === "Node.js")?.version).toBe(node.version);
  });

  it("holds every program JUNO's code names", () => {
    expect(programsIn('execFile("newtool", []); runMachineProgram("another", [])\nconst x = "/usr/bin/other"; system("more.com");\n  // "/usr/bin/remark"')).toEqual(["/usr/bin/other", "newtool", "another", "more.com"]);
    const unnamed = new Map<string, string>();
    for (const file of shipped) for (const program of programsIn(readFileSync(file, "utf8"))) if (!known.has(program)) unnamed.set(program, file);
    expect(Object.fromEntries(unnamed)).toEqual({});
  });

  it("holds every address JUNO's code names", () => {
    const unnamed = new Map<string, string>();
    for (const file of shipped) for (const [, host = ""] of readFileSync(file, "utf8").matchAll(/https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g)) if (!/^\d+(?:\.\d+){3}$/.test(host) && !(host in LIST.addresses.hosts)) unnamed.set(host, file);
    expect(Object.fromEntries(unnamed)).toEqual({});
  });

  it("holds every action the workflows use", () => {
    for (const file of files.filter((each) => each.startsWith(".github/workflows/"))) for (const [, action = ""] of readFileSync(file, "utf8").matchAll(/uses: ([^@\s]+)@/g)) expect(known, `${action} (${file})`).toContain(action);
  });
});
