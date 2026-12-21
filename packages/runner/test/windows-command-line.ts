/**
 * How a Windows program splits the command line it is given into arguments (D-580): the documented rules of
 * CommandLineToArgvW and the Microsoft C runtime (https://learn.microsoft.com/en-us/cpp/c-language/parsing-c-command-line-arguments),
 * for every argument after the program's name. Spaces and tabs separate arguments outside quotes; a double quote starts
 * or ends a quoted part; 2n backslashes before a quote give n backslashes and the quote counts, 2n+1 give n and a
 * literal quote; other backslashes are literal. (`""` inside a quoted part is read as a literal quote by the modern C
 * runtime and as an end of quoting by some older ones; JUNO never writes it, and `bare` says when a line holds it.)
 *
 * Each argument comes with its raw text as written in the line, which is what wsl.exe matches its own options against.
 */
export function windowsArguments(line: string): { readonly value: string; readonly raw: string }[] {
  const out: { value: string; raw: string }[] = [];
  let i = 0;
  const n = line.length;
  for (;;) {
    while (i < n && (line[i] === " " || line[i] === "\t")) i++;
    if (i >= n) return out;
    const start = i;
    let value = "";
    let quoted = false;
    while (i < n && (quoted || (line[i] !== " " && line[i] !== "\t"))) {
      if (line[i] === "\\") {
        let slashes = 0;
        while (i < n && line[i] === "\\") {
          slashes++;
          i++;
        }
        if (i < n && line[i] === '"') {
          value += "\\".repeat(Math.floor(slashes / 2));
          if (slashes % 2 === 1) {
            value += '"';
            i++;
          }
        } else value += "\\".repeat(slashes);
        continue;
      }
      if (line[i] === '"') {
        if (quoted && line[i + 1] === '"') {
          value += '"';
          i += 2;
          continue;
        }
        quoted = !quoted;
        i++;
        continue;
      }
      value += line[i];
      i++;
    }
    out.push({ value, raw: line.slice(start, i) });
  }
}

/** The arguments' values only. */
export function windowsArgv(line: string): string[] {
  return windowsArguments(line).map(({ value }) => value);
}
