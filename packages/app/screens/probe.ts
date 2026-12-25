import type { BridgePort } from "../src/bridge.js";

/**
 * The page of the shells' conformance suite (`src/conformance.ts`): it tries, from inside, what a page must and must not
 * be able to do in any shell, and says what came of it. It is never served to the app's own window.
 */
const page = window as unknown as { readonly juno?: BridgePort; readonly inline?: boolean };
const port = page.juno;
const found: Record<string, boolean> = {};

const refused = async (attempt: () => unknown): Promise<boolean> => {
  try {
    await attempt();
    return false;
  } catch {
    return true;
  }
};
/** A script's text never runs from markup: neither inline in the page, nor made by a script. */
const markupRefused = (): Promise<boolean> =>
  refused(() => {
    const holder = document.createElement("div");
    (holder as unknown as Record<string, unknown>)["inner" + "HTML"] = "<b>made</b>";
    if (holder.childElementCount > 0) return;
    throw new Error("nothing was made");
  });

if (port !== undefined) {
  const send = (message: unknown): void => port.send(JSON.stringify(message));
  port.listen((text) => {
    const message = JSON.parse(text) as { readonly echo?: string; readonly count?: number; readonly end?: boolean };
    if (message.echo !== undefined) send({ echo: message.echo });
    if (message.count !== undefined) send({ count: message.count });
  });
  found["inline_script_refused"] = page.inline !== true;
  found["markup_refused"] = await markupRefused();
  found["request_refused"] = await refused(() => fetch("https://example.com/"));
  found["own_request_refused"] = await refused(() => fetch("/screens/probe.html"));
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  found["peer_refused"] = [window, frame.contentWindow].every((realm) => realm === null || (realm as unknown as Record<string, unknown>)["RTCPeerConnection"] === undefined);
  frame.remove();
  found["font_shown"] = !(await refused(() => new FontFace("probe", "url(/fonts/vazirmatn.woff2)").load()));
  found["window_refused"] = window.open("https://example.com/") === null;
  found["one_global"] = Object.keys(window).filter((name) => /electron|tauri|ipc|require|process/i.test(name)).length === 0;
  // The page tries to leave last; the shell keeps it, so the words below are still said.
  location.assign("https://example.com/");
  requestAnimationFrame(() => requestAnimationFrame(() => send({ found })));
}
