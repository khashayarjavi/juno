import type { ShownDraft } from "../src/bridge.js";
import { Refused } from "./link.js";
import type { State } from "./state.js";

/** The name he sees for a folder: its own. */
export const folderName = (path: string): string => path.split(/[\\/]/).filter((part) => part !== "").at(-1) ?? path;

/** What came of an approval he was asked for: the project's id and the new grant's, or null when he did not give it. */
export type Approved = { readonly project: string; readonly grant: string } | null;

/** THE way to a new approval (R4): the service drafts it, and the platform asks him. */
export async function approve(state: State, draft: ShownDraft): Promise<Approved> {
  const answer = await state.link.ask<{ approved: boolean; project: string; grant: string }>("app.approve", { draft: draft.draft });
  return answer.approved ? { project: answer.project, grant: answer.grant } : null;
}

/** What to say on the start screen after an attempt that added nothing. */
export type Said = { readonly key: "project.not_approved" } | { readonly error: Refused } | null;

/** Adds a project: the system's folder window, the platform's approval, and he is in it. A folder that is a project already is opened. */
export async function addProject(state: State): Promise<Said> {
  try {
    const { folder } = await state.link.ask<{ folder: string | null }>("app.pick_folder");
    if (folder === null) return null;
    // This folder itself, and not one that holds it: a project within a project is one of its own (B-1016).
    const known = state.projects.is === "here" ? state.projects.value.find(({ path }) => path === folder) : undefined;
    if (known !== undefined) {
      await state.go({ project: known.id, session: null });
      return null;
    }
    const approved = await approve(state, await state.link.ask<ShownDraft>("grants.draft", { name: folderName(folder), path: folder, trust: state.settings.project_trust }));
    if (approved === null) return { key: "project.not_approved" };
    await state.refresh();
    await state.go({ project: approved.project, session: null });
    return null;
  } catch (error) {
    if (error instanceof Refused) return { error };
    throw error;
  }
}
