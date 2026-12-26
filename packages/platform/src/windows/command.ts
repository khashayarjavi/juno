/**
 * A judged command, written for Windows' own shell (Phase 3A Increment 3A.5; D-706). An AI's program has PowerShell there
 * for its commands, never the shell the strict reader's words are named after: so what was judged, a program and its
 * words, is written as PowerShell's call of that program, each word between single quotes, where PowerShell reads
 * nothing. JUNO never runs the text (CLAUDE.md rule 8).
 *
 * What PowerShell 5.1 or `cmd` would hand on as other words than were judged is refused: a double quote, an empty word, a
 * `\` before the quote PowerShell adds itself, PowerShell's own `--%`, and, for a program that is a batch file, every
 * character `cmd` reads.
 */
const PROGRAM = /^[A-Za-z]:\\(?:[^\\/:*?"<>|]+\\)*[^\\/:*?"<>|]+\.(exe|com|cmd|bat)$/i;
/** PowerShell takes each of these for the end of a single-quoted word; written twice, it is the sign itself. */
const SINGLE_QUOTES = /['\u2018\u2019\u201a\u201b]/g;
const PLAIN_FOR_CMD = /^[A-Za-z0-9_@.:=+/\\-]+$/;

const quoted = (word: string): string => `'${word.replace(SINGLE_QUOTES, (sign) => sign + sign)}'`;

/**
 * In JUNO's own container (D-760) PowerShell may look at no folder above the project, so it stands nowhere, starts no
 * program, and looks for its own commands for 20 s without finding them. A drive of its own, which begins at the folder it
 * was started in, puts it there, and it is told the one folder its commands are in. Elsewhere it stands where it was
 * started, and this does nothing. The text never varies.
 */
const stand = (folder: string, when = "-not $PWD.Path"): string =>
  `if (${when}) { $env:PSModulePath = $PSHOME + '\\Modules'; $at = ${folder}; $s = $ExecutionContext.SessionState; ` +
  "[void]$s.Drive.New([Management.Automation.PSDriveInfo]::new('juno', $s.Provider.GetOne('FileSystem'), $at, '', $null), 'global'); [void]$s.Path.SetLocation('juno:\\') }; ";
const HERE = "[IO.Directory]::GetCurrentDirectory()";
export const STANDS = stand(HERE);

/** The variables that name the container's drive for git, as `J:`, and the folder it begins at (D-773). */
export const GIT_DRIVE = "JUNO_GIT_DRIVE";
export const GIT_FOLDER = "JUNO_GIT_FOLDER";
/** The same for git, which in the container works on that drive: it looks at every folder above its own, and on the drive there is none. */
export const GIT_STANDS = stand(`$(if ($env:${GIT_DRIVE}) { (${HERE} -replace ('^' + [regex]::Escape($env:${GIT_FOLDER})), ($env:${GIT_DRIVE} + '\\')).Replace(':\\\\', ':\\') } else { ${HERE} })`, `$env:${GIT_DRIVE} -or -not $PWD.Path`);
const stands = (git: boolean): string => (git ? GIT_STANDS : STANDS);

/** The text for PowerShell that runs `program` with exactly `argv`, or null when none is sure to. */
export function powershellCommand(program: string, argv: readonly string[]): string | null {
  const [, kind] = PROGRAM.exec(program) ?? [];
  if (kind === undefined || [...program].some((sign) => sign < " ") || program.split("\\").includes("..")) return null;
  const batch = /^(?:cmd|bat)$/i.test(kind);
  if (batch && !/^[A-Za-z0-9 _.()~\\:-]+$/.test(program)) return null;
  for (const word of argv) {
    if (word === "" || word === "--%" || word.includes('"') || word.includes("\0") || (/\s/.test(word) && word.endsWith("\\"))) return null;
    if (batch && !PLAIN_FOR_CMD.test(word)) return null;
  }
  return `${stands(/\\git\.exe$/i.test(program))}${["&", quoted(program), ...argv.map(quoted)].join(" ")}`;
}

/** A text he approved word for word (D-764), for PowerShell to read as it is, standing where every other command does. */
export function powershellAsWritten(text: string): string {
  return `${stands(/^\s*(?:&\s*)?git(?:\.exe)?\s/i.test(text))}${text}`;
}

/**
 * How PowerShell is started on a text `powershellCommand` or `powershellAsWritten` made (D-757): the text travels encoded, so no program on the way
 * reads its quotes, and PowerShell ends with the program's own exit code. Without a word of its own progress, which it
 * writes as XML where nobody watches it.
 */
export function powershellRun(text: string): readonly string[] {
  const script = `$ProgressPreference='SilentlyContinue'; ${text}\nexit $LASTEXITCODE`;
  return ["-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}
