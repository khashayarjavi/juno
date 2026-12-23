import ts from "typescript";
import { describe, expect, it } from "vitest";
import { inFolder, sourcesWhere } from "../support/shared-sources.js";

/**
 * spec/architecture.md §5.6 (P9; Phase 3A Increment 3A.1; D-673): everything that differs between operating systems is
 * behind the platform contract, and no other package names an operating system, a system path, a service manager, an
 * account or a container program, or asks Node which system it runs on. This test reads every string, template and
 * pattern in every package's sources but `platform`'s (comments may say what they like).
 *
 * What still names one stands in REMAINING with why, and with the increment that takes it away. The list can only
 * shrink: a new name fails the test, and so does a line that names more than is left.
 */

const NAMES: readonly { readonly kind: string; readonly pattern: RegExp }[] = [
  { kind: "a system path", pattern: /(?:^|[^\w.}])\/(?:etc|usr|var|run|proc|sys|dev|opt|home|srv|bin|sbin|root|tmp|Library|System)(?:\/|\b)|[A-Z]:\\|HKEY_|HKCU|HKLM/ },
  { kind: "an operating system", pattern: /\b(?:linux|windows|macos|darwin|wsl2?|win32|ubuntu|debian)\b/i },
  { kind: "a system's program", pattern: /\b(?:systemd|systemctl|loginctl|journalctl|launchd|launchctl|docker|podman|sudo|runuser|setfacl|useradd|usermod|chattr|lsattr|powershell|icacls|schtasks|bwrap|bubblewrap)\b/i },
  { kind: "an account", pattern: /\bjuno-(?:runner|agent|extension)\b/ },
];
/** Node's own answers that differ between systems. */
const ASKS = /^(?:platform|getuid|geteuid|getgid|getegid|O_NOFOLLOW|O_DIRECTORY|O_NONBLOCK)$/;

type Found = { readonly line: number; readonly kind: string; readonly text: string };

function named(path: string, source: string): Found[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const found: Found[] = [];
  const add = (node: ts.Node, kind: string, text: string): void => {
    found.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, kind, text: text.slice(0, 120) });
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isRegularExpressionLiteral(node)) {
      const text = node.text;
      const name = NAMES.find(({ pattern }) => pattern.test(text));
      if (name !== undefined) add(node, name.kind, text);
    }
    if (ts.isPropertyAccessExpression(node) && ASKS.test(node.name.text) && /^(?:process|os|constants|fs\.constants|C)$/.test(node.expression.getText(file))) add(node, "Node's answer for one system", node.getText(file));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** `left`: how many names stand in the file today. `goes`: the increment that takes them away, or why they stay. */
const REMAINING: readonly { readonly file: string; readonly left: number; readonly why: string; readonly goes: string }[] = [
  { file: "packages/contracts/src/interpreter.ts", left: 2, why: "the kernel's own list of programs that run other programs (§2.3.1): what a command names, not what JUNO uses", goes: "stays: a rule of the kernel" },
  { file: "packages/mediated/src/session.ts", left: 7, why: "the kernel's list of programs no grant may name (wsl, powershell and such), and the refusal of a path that is not this system's", goes: "the list stays, a rule of the kernel; the refusal goes in 3A.2" },
  { file: "packages/mediated/src/paths.ts", left: 1, why: "the refusal of a path of another system's form", goes: "3A.2" },
  { file: "packages/journal/src/lock.ts", left: 1, why: "the remedy for a lock whose holder ran in another WSL instance", goes: "3A.2" },
  { file: "packages/mediated/src/hook-serve.ts", left: 1, why: "the note after a lock was taken over, whose example is WSL shutting down", goes: "3A.2" },
  { file: "packages/enforcement/src/runtime.ts", left: 3, why: "what the container program must be able to do (D-131)", goes: "3A.3" },
  { file: "packages/enforcement/src/workspace-copy.mjs", left: 14, why: "the undo's program, run alone inside the sealed container, where it may import nothing", goes: "3A.3" },
  { file: "packages/registry/src/fs-write.ts", left: 1, why: "the writer's program, run alone inside the workload container, where it may import nothing", goes: "3A.3" },
  { file: "packages/runner/src/restore.ts", left: 2, why: "the undo's usage and remedy, which name the container setup", goes: "3A.3" },
  { file: "packages/mediated/src/install.ts", left: 4, why: "what JUNO says it does not control, about Claude Code under WSL", goes: "3A.5" },
  { file: "packages/mediated/src/preflight.ts", left: 1, why: "what `juno hook check` proved of the Linux accounts and file system", goes: "3A.5" },
  { file: "packages/runner/src/claude-login.ts", left: 7, why: "signs Claude Code in as the separate account", goes: "3A.5" },
  { file: "packages/extensions/src/conformance.ts", left: 1, why: "a tool server's description, checked as it stands", goes: "3A.6" },
  { file: "packages/extensions/src/host.ts", left: 1, why: "usage: where the operator picked a package on Windows", goes: "3A.6" },
  { file: "packages/service/src/tools.ts", left: 1, why: "what a tool server can reach, in the words the operator accepts", goes: "3A.6" },
  { file: "packages/runner/src/runner-main.ts", left: 4, why: "the name the Slice 1 runner gives itself in its messages", goes: "3A.7" },
  { file: "packages/runner/src/doctor.ts", left: 21, why: "the checks and remedies of the Linux installation", goes: "3A.7" },
  { file: "packages/runner/src/entry-points.ts", left: 6, why: "the commands of the Linux and WSL installation, described", goes: "3A.7" },
  { file: "packages/runner/src/install.ts", left: 69, why: "the installer of the Linux installation: 3A.7 replaces it whole, so 3A.1 does not move it", goes: "3A.7" },
  { file: "packages/runner/src/optional-commands.ts", left: 6, why: "keeps the Linux installation running and asks its state", goes: "3A.7" },
  { file: "packages/runner/src/project-cli.ts", left: 1, why: "says where the operator approves", goes: "3A.7" },
  { file: "packages/runner/src/project-import.ts", left: 4, why: "brings a Windows folder into WSL, which 3A.7 ends (P3A-R3, P3A-R8)", goes: "3A.7" },
  { file: "packages/runner/src/windows-link.ts", left: 4, why: "the link between the terminal app in WSL and the Windows app", goes: "3A.7" },
  { file: "packages/service/src/parameters.ts", left: 1, why: "the description of approval.method, which is part of the published schema", goes: "3A.7" },
];

const found = new Map(
  sourcesWhere((path) => path.startsWith("packages/") && !path.startsWith("packages/platform/") && /\.(?:ts|mjs|js)$/.test(path) && !path.endsWith(".d.ts") && path.includes("/src/") && !inFolder(path, ["node_modules", "dist", "test"]))
    .map(([path, text]) => [path, named(path, text)] as const)
    .filter(([, names]) => names.length > 0),
);

describe("only the platform package names an operating system (spec/architecture.md §5.6, P9; D-673)", () => {
  // proves §5.6: no name of a system, its paths, its service manager, its accounts or its container program elsewhere
  it("finds no such name outside the platform package but what is listed, with the increment that ends it", () => {
    const listed = new Map(REMAINING.map((entry) => [entry.file, entry.left]));
    const more = [...found].filter(([file, names]) => names.length > (listed.get(file) ?? 0));
    expect(more.map(([file, names]) => `${file}: ${String(names.length)} (listed: ${String(listed.get(file) ?? 0)})\n${names.map(({ line, kind, text }) => `  ${String(line)}: ${kind}: ${text}`).join("\n")}`)).toEqual([]);
  });

  // proves the list can only shrink: what has gone is taken off it (an optional package that was removed may stay, R1)
  it("keeps no name on the list that is gone", () => {
    const fewer = REMAINING.filter(({ file, left }) => (found.get(file)?.length ?? 0) < left && sourcesWhere((path) => path === file).length > 0);
    expect(fewer.map(({ file, left }) => `${file}: ${String(left)} listed, ${String(found.get(file)?.length ?? 0)} there`)).toEqual([]);
    for (const { why, goes } of REMAINING) expect(why !== "" && goes !== "").toBe(true);
  });

  // proves the test sees what it must, in each of the ways a source can say it
  it("sees each kind of name", () => {
    for (const source of ['const a = "/usr/bin/git";', "const a = `${b} in /etc/juno`;", 'const a = "run it on Windows";', 'const a = "docker";', "const a = `u:juno-agent:rwx`;", "const a = /^\\/proc\\/(\\d+)/;", 'const a = "C:\\\\Windows";', "const a = process.platform;", "const a = process.getuid?.();", "const a = constants.O_NOFOLLOW;"]) expect(named("probe.ts", source).length, source).toBe(1);
    for (const source of ["// on Linux, /usr/bin/git\nconst a = 1;", 'import { a } from "./windows-link.js";', 'const a = "packages/open";', "const a = platform().programs.git;", 'const a = "run/a/thing";']) expect(named("probe.ts", source), source).toEqual([]);
  });
});
