import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { SHELL_WORDS, readCommandString } from "../../enforcement/src/index.js";
import { commandStarts, quoteArgument, readRebuiltCommand, rebuildBashCommand as rebuild, writeSignedCommand } from "../src/rebuild.js";

// Operator ruling 2 of 2026-11-07 (DECISIONS.md D-152, D-153): what runs is what was judged. The command JUNO hands to
// Claude Code is rebuilt from the judged program and argv, and JUNO's own strict reader (§2.3.2) must parse it back to
// exactly that program and argv, for arbitrary arguments: quotes, spaces, newlines, leading dashes and the rest.

/** As it is written where the system's shell is the one the reader's words are named after (the other form: packages/platform/test/windows-command.test.ts). */
const rebuildBashCommand = (program: string, argv: readonly string[]): string | null => rebuild(program, argv, null);

const PROGRAMS = ["/usr/bin/cat", "/usr/bin/rm", "/bin/ls", "/usr/local/bin/my-tool_2.1"];

/** Characters that matter to a shell or to the reader, mixed with ordinary ones. */
const tricky = fc.constantFrom("'", '"', " ", "\t", "\n", "\r", "-", "--", "\\", "$", "`", "!", "*", "?", "[", "]", "#", ";", "|", "&", "~", "=", "(", ")", "{", "}", "<", ">", "a", "Z", "0", "/", ".", "é", "✓", "'\\''");
const argument = fc.oneof(
  fc.string({ unit: tricky, maxLength: 12 }),
  fc.string({ unit: "binary", maxLength: 12 }),
  fc.string({ unit: "grapheme", maxLength: 12 }),
  fc.string({ maxLength: 12 }).map((text) => `-${text}`),
  fc.string({ maxLength: 12 }).map((text) => `--${text}`),
);
/** What the reader can hand to the rebuild: never a NUL (execve cannot carry one) and never a shell word (it parks those). */
const judgedArgument = argument.filter((text) => !text.includes("\0") && !SHELL_WORDS.has(text));

describe("operator ruling 2 (D-152): the rebuilt command reads back to exactly what was judged", () => {
  // proves D-152 with §2.3.2: for arbitrary judged arguments, the strict reader gives back exactly the program and argv
  it("round-trips every judged program and argv through the strict reader", () => {
    fc.assert(
      fc.property(fc.constantFrom(...PROGRAMS), fc.array(judgedArgument, { maxLength: 6 }), (program, argv) => {
        const command = rebuildBashCommand(program, argv);
        expect(command).not.toBeNull();
        expect(command?.startsWith(`${program} `) || command === program).toBe(true);
        expect(readRebuiltCommand(command ?? "", program)).toEqual({ ok: true, program, name: program, argv });
      }),
      { numRuns: 2_000, seed: 20261107 },
    );
  });

  // proves D-152: for ANY argv, the rebuild either refuses (null, so the call is denied) or gives a command that reads back
  // exactly; it never hands out a command that means something else
  it("never hands out a command that reads back differently", () => {
    fc.assert(
      fc.property(fc.constantFrom(...PROGRAMS), fc.array(argument, { maxLength: 6 }), (program, argv) => {
        const command = rebuildBashCommand(program, argv);
        if (command === null) {
          expect(argv.some((text) => text.includes("\0") || SHELL_WORDS.has(text))).toBe(true);
          return;
        }
        expect(readRebuiltCommand(command, program)).toEqual({ ok: true, program, name: program, argv });
      }),
      { numRuns: 2_000, seed: 20261107 },
    );
  });

  // proves D-152 end to end at the reader: whatever command the strict reader accepts from the model, the rebuilt command
  // reads back to the same program and argv the reader judged
  it("rebuilds every command the strict reader accepts to one that reads back the same", () => {
    const map = new Map([["cat", "/usr/bin/cat"], ["rm", "/usr/bin/rm"]]);
    const modelWord = fc.oneof(
      fc.string({ unit: tricky, maxLength: 8 }).filter((text) => !text.includes("'")).map((text) => `'${text}'`),
      fc.string({ unit: tricky, maxLength: 8 }).map((text) => `"${text}"`),
      fc.string({ unit: tricky, maxLength: 8 }),
    );
    fc.assert(
      fc.property(fc.constantFrom("cat", "rm"), fc.array(modelWord, { maxLength: 5 }), fc.constantFrom(" ", "\t", "  "), (name, words, separator) => {
        const reading = readCommandString([name, ...words].join(separator), map);
        fc.pre(reading.ok);
        if (!reading.ok) return;
        const command = rebuildBashCommand(reading.program, reading.argv);
        expect(readRebuiltCommand(command ?? "", reading.program)).toEqual({ ok: true, program: reading.program, name: reading.program, argv: reading.argv });
      }),
      { numRuns: 2_000, seed: 20261107 },
    );
  });

  // proves D-152 and D-153 on the cases the ruling names: quotes, spaces, newlines, leading dashes
  it.each([
    [["it's"], "/usr/bin/cat 'it'\"'\"'s'"],
    [["a b"], "/usr/bin/cat 'a b'"],
    [["line1\nline2"], "/usr/bin/cat 'line1\nline2'"],
    [["-n", "--", "-rf"], "/usr/bin/cat '-n' '--' '-rf'"],
    [[""], "/usr/bin/cat ''"],
    [["$(id)", "`id`", "\\", "!x"], "/usr/bin/cat '$(id)' '`id`' '\\' '!x'"],
    [[], "/usr/bin/cat"],
  ])("rebuilds %j as %j", (argv, expected) => {
    expect(rebuildBashCommand("/usr/bin/cat", argv)).toBe(expected);
    expect(readRebuiltCommand(expected, "/usr/bin/cat")).toEqual({ ok: true, program: "/usr/bin/cat", name: "/usr/bin/cat", argv });
  });

  // proves D-153: the operator's '\'' form contains a \ outside single quotes, which the strict reader parks (§2.3.2)
  it("uses '\"'\"' for a quote because the strict reader refuses '\\''", () => {
    expect(quoteArgument("it's")).toBe("'it'\"'\"'s'");
    expect(readCommandString("/usr/bin/cat 'it'\\''s'", new Map([["/usr/bin/cat", "/usr/bin/cat"]]))).toMatchObject({ ok: false });
  });

  // proves D-152: a program path that would need quoting, is relative, or climbs, and an argument holding NUL, are refused
  it.each([
    ["cat", []],
    ["/usr/bin/c t", []],
    ["/usr/bin/../../bin/sh", []],
    ["/usr/bin/cat;", []],
    ["/usr/bin/cat", ["a\0b"]],
    ["/usr/bin/cat", ["eval"]],
  ])("refuses to rebuild %j %j", (program, argv) => {
    expect(rebuildBashCommand(program, argv)).toBeNull();
  });
});

describe("D-764: what runs for a command his signature names exactly", () => {
  // A system whose shell is not POSIX's; how Windows itself writes a text is in platform/test/windows-command.test.ts.
  const windows = { write: (program: string, argv: readonly string[]) => `call ${[program, ...argv].join("|")}`, run: () => [], asWritten: (text: string) => `text ${text}` } as unknown as Parameters<typeof writeSignedCommand>[2];

  // proves D-764: one program with its words is rebuilt, by the operator's own path for it where there is one; any other
  // text is exactly the one he read
  it.each([
    ["node --version", null, "/usr/bin/env 'node' '--version'"],
    ["node --version", "/opt/node/bin/node", "/opt/node/bin/node '--version'"],
    ["a && b > c", null, "a && b > c"],
    ["echo \"$HOME\"", null, "echo \"$HOME\""],
  ])("POSIX: %j with %j runs %j", (text, program, runs) => {
    expect(writeSignedCommand(text, program, null)).toBe(runs);
  });

  // proves D-764 with D-706: on Windows the same, in its own shell's words
  it("Windows: a program by its place, and any other text as he read it", () => {
    const node = "C:\\Program Files\\nodejs\\node.exe";
    expect(writeSignedCommand("node --version", node, windows)).toBe(`call ${node}|--version`);
    expect(writeSignedCommand("Get-ChildItem | Select-Object -First 3", null, windows)).toBe(`text Get-ChildItem | Select-Object -First 3`);
    // Words that shell cannot be sure to hand on unchanged: again the text he read.
    expect(writeSignedCommand("node 'a\"b'", node, { ...windows, write: () => null } as typeof windows)).toBe("text node 'a\"b'");
  });

  // proves D-764 with D-131: every program a text starts by name is seen, however it is reached
  it.each([
    ["ssh host", ["ssh"]],
    ["cd a && FOO=1 /usr/bin/ssh host | tee x", ["cd", "ssh", "tee"]],
    ["env -i 'ssh' host", ["env", "ssh"]],
    ["C:\\Windows\\System32\\OpenSSH\\SSH.EXE host", ["ssh"]],
    ["timeout 5 ssh host", ["ssh"]],
    ["env -u X ssh host", ["ssh"]],
    ["find . -exec ssh {} +", ["ssh"]],
    ["bash -c 'cd a; ssh host'", ["ssh"]],
    ["ss\\h host", ["ssh"]],
    ["s`sh host", ["ssh"]],
    ["echo $(ssh host) `scp a b`", ["echo", "ssh", "scp"]],
  ])("reads the programs %j starts", (text, names) => {
    expect(commandStarts(text)).toEqual(expect.arrayContaining(names));
  });
});
