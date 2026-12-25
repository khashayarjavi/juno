import { type DraftAnswer, SCREENS } from "../../service/src/index.js";
import type { ApprovalAnswer, AskedApproval, Language, ShownDraft } from "./bridge.js";
import { readTokens } from "./design.js";
import { APPROVAL_PAGE, type ReadPage, pageFile } from "./pages.js";
import type { Settings } from "./settings.js";
import type { Shell } from "./shell.js";

/**
 * THE app's side of the platform's own approval (R4; D-1018). What he approves is shown in a window of its own, over the
 * app's, on a page that the app's page cannot reach; his yes there, and nothing the app's page says, lets the platform
 * sign. A window that is closed, or says anything but yes, is a no.
 */
export type Approver = {
  /** Throws, in words he can act on, when this JUNO holds no key he can approve this with. */
  ready: (draft: DraftAnswer) => void;
  /** Signs with his key, as the platform lets him; null when he did not allow it. */
  sign: (draft: DraftAnswer) => Promise<string | null>;
};

/**
 * What a page is shown of a draft: its words, never the bytes that are signed. Each is written for a page (D-249, D-1003):
 * a folder's name can hold a line break or turn the text around, and must not write a sentence of its own into what he approves.
 */
export function shownDraft({ draft, project, trust, says, expires_at, approval }: DraftAnswer): ShownDraft {
  const { one } = SCREENS.page;
  return { draft, project: { ...project, name: one(project.name), path: one(project.path) }, trust, says: says.map(one), expires_at, approval };
}

export function approvalIn(shell: Shell, { approver, settings, languages, read }: { readonly approver: Approver; readonly settings: Settings; readonly languages: readonly Language[]; readonly read?: ReadPage | undefined }): (draft: DraftAnswer) => Promise<string | null> {
  return async (draft) => {
    approver.ready(draft);
    let answer: (approved: boolean) => void = () => undefined;
    const answered = new Promise<boolean>((settle) => (answer = settle));
    const window = await shell.over({ start: APPROVAL_PAGE, file: (address) => pageFile(address, read), heard: (text) => answer(isYes(text)), title: "JUNO", size: readTokens().windows.approval });
    void window.closed.then(() => answer(false));
    try {
      window.send(JSON.stringify({ draft: shownDraft(draft), settings: settings.shown, languages, pause: settings.approvalPauseSeconds } satisfies AskedApproval));
      // The window stands until the platform is done: it says that the system asks him now.
      return (await answered) ? await approver.sign(draft) : null;
    } finally {
      await window.close();
    }
  };
}

function isYes(text: string): boolean {
  try {
    return (JSON.parse(text) as ApprovalAnswer | null)?.approved === true;
  } catch {
    return false;
  }
}
