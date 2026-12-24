import type { ServiceClient } from "../../service/src/index.js";
import { BridgeHost } from "./host.js";
import { loadLanguages } from "./languages.js";
import { type ReadPage, START_PAGE, pageFile } from "./pages.js";
import type { Settings } from "./settings.js";
import { SHELL_CONTRACT_VERSION, type Shell, type ShellWindow } from "./shell.js";

/** Opens the app in a shell: the page, its files, and the bridge between it and the service. Settles once the window is there. */
export async function openApp(shell: Shell, options: { readonly connect: () => Promise<ServiceClient>; readonly settings: Settings; readonly read?: ReadPage }): Promise<ShellWindow> {
  if (shell.version.split(".")[0] !== SHELL_CONTRACT_VERSION.split(".")[0]) throw new Error(`the shell ${shell.name} speaks shell contract ${shell.version}, and this JUNO speaks ${SHELL_CONTRACT_VERSION}`);
  // The page may speak before `open` settles: what it is told waits for the window.
  const waiting: string[] = [];
  let window: ShellWindow | null = null;
  const host = new BridgeHost({ connect: options.connect, driver: shell, settings: options.settings, languages: loadLanguages(), send: (text) => (window === null ? void waiting.push(text) : window.send(text)) });
  const opened = await shell.open({ start: START_PAGE, file: (address) => pageFile(address, options.read), heard: (text) => void host.heard(text) }).catch((error: unknown) => {
    host.close();
    throw error;
  });
  window = opened;
  for (const text of waiting.splice(0)) opened.send(text);
  void opened.closed.then(() => host.close());
  return opened;
}
