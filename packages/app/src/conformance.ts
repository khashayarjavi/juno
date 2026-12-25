import { BRIDGE_VERSION } from "./bridge.js";
import { type ReadPage, builtPages, ownHeaders } from "./pages.js";
import type { Shell } from "./shell.js";

/**
 * THE conformance suite of the shell's contract (R1; D-1004). It opens a page of its own in a driver and finds out, from
 * inside the page and outside it, whether the driver keeps the contract. A driver that fails one line is not a shell of
 * JUNO's: whatever shows the screens later is chosen freely among those that pass.
 *
 * A page that left, or a window that closed, says nothing any more: that is a failure too, found when the window is gone
 * or when `giveUp` settles, whose time the caller knows. What needs a person is not in it: that the folder window gives
 * the folder he picked, that a link opens in his browser, and that an approval is his (B-1010).
 */
export type ShellReport = { readonly driver: string; readonly bridge: string; readonly passed: boolean; readonly failures: readonly string[] };

const PROBE = ["/screens/probe.html", "/screens/probe.js", "/fonts/vazirmatn.woff2"] as const;
/** What a page must be able to say unchanged: both directions, the joiner Farsi needs, an emoji, a quote, a line's end. */
const SPOKEN = "JUNO \u0645\u06cc\u200c\u0634\u0648\u062f \u{1F680} \"quoted\" \\ \n <b>&amp;</b> \u2028";
const LONG = 1_000_000;
const MANY = 1000;

/** What the probe finds from inside a page, and what it means when it does not. */
const RULES: Readonly<Record<string, string>> = {
  inline_script_refused: "a script written in the page's own markup ran",
  markup_refused: "text became markup",
  request_refused: "the page reached the network",
  own_request_refused: "the page made a request of its own",
  peer_refused: "the page has WebRTC, which no content policy holds",
  window_refused: "the page opened another window",
  font_shown: "a font of the app's own did not come whole",
  one_global: "the page sees more of the shell than window.juno",
};

export async function shellConformance(shell: Shell, read: ReadPage = builtPages, giveUp: Promise<unknown> = new Promise(() => undefined)): Promise<ShellReport> {
  const failures: string[] = [];
  const check = (held: boolean, what: string): void => void (held || failures.push(what));
  type Heard = { readonly found?: Record<string, boolean>; readonly echo?: string; readonly count?: number };
  const heard: Heard[] = [];
  const asked: string[] = [];
  let wake: () => void = () => undefined;
  let silent = false;
  const until = async (done: () => boolean): Promise<void> => {
    while (!silent && !done()) await new Promise<void>((resolve) => (wake = resolve));
  };
  const page = (into: Heard[]): Parameters<Shell["open"]>[0] => ({
    start: PROBE[0],
    file: (address) => {
      asked.push(address);
      return (PROBE as readonly string[]).includes(address) ? { body: read(address), headers: ownHeaders(address) } : null;
    },
    heard: (text) => {
      into.push(JSON.parse(text) as Heard);
      wake();
    },
  });
  const window = await shell.open(page(heard));
  void Promise.race([window.closed, giveUp]).then(() => {
    silent = true;
    wake();
  });
  const report = (): ShellReport => ({ driver: shell.name, bridge: BRIDGE_VERSION, passed: failures.length === 0, failures });
  /** The page is gone, or its window: nothing further can be asked of it. */
  const lost = async (): Promise<ShellReport> => {
    failures.push("the page stopped answering");
    await window.close();
    return report();
  };
  const rules = (from: readonly Heard[], where: string): void => {
    const found = from.find((message) => message.found !== undefined)?.found ?? {};
    for (const [what, says] of Object.entries(RULES)) check(found[what] === true, `${where}${says}`);
  };
  await until(() => heard.some(({ found }) => found !== undefined));
  if (silent) return lost();
  rules(heard, "");

  const long = "\u0645".repeat(LONG);
  window.send(JSON.stringify({ echo: SPOKEN }));
  window.send(JSON.stringify({ echo: long }));
  await until(() => heard.filter(({ echo }) => echo !== undefined).length === 2);
  if (silent) return lost();
  const [short, back] = heard.flatMap(({ echo }) => (echo === undefined ? [] : [echo]));
  check(short === SPOKEN, "text changed on its way");
  check(back === long, "a long text changed on its way");

  for (let count = 0; count < MANY; count += 1) window.send(JSON.stringify({ count }));
  await until(() => heard.filter(({ count }) => count !== undefined).length === MANY);
  if (silent) return lost();
  check(heard.flatMap(({ count }) => (count === undefined ? [] : [count])).every((count, index) => count === index), "messages came in another order");

  // The window over the first: the same rules, and neither page hears the other (D-1018).
  const above: Heard[] = [];
  const over = await shell.over({ ...page(above), title: "JUNO", size: { width: 400, height: 300 } });
  await until(() => above.some(({ found }) => found !== undefined));
  if (silent) return lost();
  rules(above, "over the first, ");
  heard.length = 0;
  over.send(JSON.stringify({ echo: "over" }));
  window.send(JSON.stringify({ echo: "first" }));
  await until(() => above.some(({ echo }) => echo !== undefined) && heard.some(({ echo }) => echo !== undefined));
  if (silent) return lost();
  const echoes = (from: readonly Heard[]): string => from.flatMap(({ echo }) => (echo === undefined ? [] : [echo])).join();
  check(echoes(above) === "over" && echoes(heard) === "first", "one window heard what was said in the other");
  await over.close();
  await over.closed;
  // The first is there still.
  window.send(JSON.stringify({ echo: "after" }));
  await until(() => heard.filter(({ echo }) => echo !== undefined).length === 2);
  if (silent) return lost();
  check(asked.every((address) => (PROBE as readonly string[]).includes(address) || address === "/favicon.ico"), "the page was asked for an address it does not name");

  await window.close();
  await window.closed;
  return report();
}
