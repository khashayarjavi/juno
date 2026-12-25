/**
 * THE words a person or a terminal is given (operator rulings D-247, D-249, D-251, D-336): the one place that decides how
 * a value or a name from outside is shown, and how a command is written for the operator to type. The journal's
 * `operator-names.ts` builds every name and remedy from these; the platform drivers need them for their own refusals.
 */

/**
 * Characters a terminal may act on or that can make one text look like another, never printed as they are (review
 * round 4 of PR #66, D-249): every control character (C0 with tab and line breaks, DEL, C1), Unicode's format characters
 * (direction overrides and isolates, zero-width marks), line and paragraph separators, private-use and unassigned ones.
 */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]/gu;
const escaped = (char: string): string => [...char].map((unit) => `\\u{${(unit.codePointAt(0) ?? 0).toString(16)}}`).join("");

/**
 * One line of a refusal or remedy as it is printed (D-249): every character a terminal may act on, escaped as `\u{…}`,
 * so no value in it can start a line, move the cursor or reorder what is shown. Applied by every printer, to each line.
 */
export function displayLine(text: string): string {
  return text.replace(UNPRINTABLE, escaped);
}

/**
 * The one way a value or a name that came from the model or a workspace is put on any screen (operator ruling D-336):
 * as quoted JSON, so it reads as data and never as JUNO's own words, with every character a terminal may act on
 * escaped (what `displayLine` escapes) and a backtick escaped too, so it cannot look like a command JUNO gives. A
 * string is always shown between double quotes; any other value as its JSON. What cannot be written as JSON is shown
 * as JUNO's own words saying so.
 */
export function quoted(value: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    json = undefined;
  }
  return json === undefined ? "(a value that cannot be shown)" : displayLine(json).replace(/`/g, escaped);
}

/**
 * A name that is not JUNO's to choose (a file or folder in a workspace, what a program printed about one) as a refusal
 * shows it (D-249): what `displayLine` escapes, and a backtick too, so no such name can look like a command JUNO gives.
 */
export function shownName(text: string): string {
  return displayLine(text).replace(/`/g, escaped);
}

/** What a command may hold, every word: printable ASCII, no backtick (D-249). Anything else gets no command. */
const COMMAND_WORD = /^[\x20-\x5f\x61-\x7e]+$/;

const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/;
/** One argument as a POSIX shell reads it back unchanged. */
export function quoteArgument(argument: string): string {
  return PLAIN.test(argument) ? argument : `'${argument.replaceAll("'", "'\\''")}'`;
}

/**
 * A command for the operator, between backticks (D-247). A command any of whose words holds a character outside
 * printable ASCII, or a backtick, is not given at all (D-249): it is said in words instead, so a name no one chose for
 * the operator never appears inside, or as, a command.
 */
export function commandText(argv: readonly string[], placeholder?: string): string {
  const words = [...argv.map(quoteArgument), ...(placeholder === undefined ? [] : [placeholder])];
  if (words.length === 0 || !words.every((word) => COMMAND_WORD.test(word))) return "(no command is given here: a name in it holds characters JUNO does not print in a command)";
  return `\`${words.join(" ")}\``;
}
