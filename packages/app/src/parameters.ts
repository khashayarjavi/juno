import { defineParameter } from "../../config/src/index.js";

/**
 * The desktop app's parameters (docs/plans/phase-3b-desktop-app.md R5; D-1006): each is the operator's, kept in the app's
 * own file, `app.jsonc`, which is an ordinary configuration file. The three rulings he may change his mind about (his
 * languages, the calm view, opening on the last conversation) are the defaults here and nothing else.
 */

/** `system`: the first language of his system that JUNO has. Another name is a file in the app's `words` folder. */
export const APP_LANGUAGE = defineParameter({
  id: "app.language",
  type: "string",
  pattern: "^(?:system|[a-z]{2,3}(?:-[A-Za-z]{2,8})?)$",
  max_length: 12,
  default: "system",
  scope: ["operator"],
  governance: "free",
  hot: true,
  owner: "app",
  doc: "The language of JUNO's app: your system's, or one the app has words for, such as en (English) or fa (Farsi).",
});

export const APP_THEME = defineParameter({
  id: "app.theme",
  type: "enum",
  values: ["system", "light", "dark"],
  default: "system",
  scope: ["operator"],
  governance: "free",
  hot: true,
  owner: "app",
  doc: "Whether JUNO's app is light, dark, or follows your system.",
});

export const APP_VIEW = defineParameter({
  id: "app.view",
  type: "enum",
  values: ["calm", "control"],
  default: "calm",
  scope: ["operator"],
  governance: "free",
  hot: true,
  owner: "app",
  doc: "What JUNO's app shows first: one conversation (calm), or the control room with every running conversation.",
});

export const APP_OPENS_ON = defineParameter({
  id: "app.opens_on",
  type: "enum",
  values: ["last_conversation", "new_conversation"],
  default: "last_conversation",
  scope: ["operator"],
  governance: "free",
  hot: false,
  owner: "app",
  doc: "Whether JUNO's app opens on your last conversation or on a new one.",
});

export const APP_TEXT_SCALE = defineParameter({
  id: "app.text_scale",
  type: "number",
  range: { min: 0.8, max: 2 },
  default: 1,
  unit: "times",
  scope: ["operator"],
  governance: "free",
  hot: true,
  owner: "app",
  doc: "How large the text of JUNO's app is, as a multiple of its ordinary size.",
});

export const APP_RECONNECT_SECONDS = defineParameter({
  id: "app.reconnect_seconds",
  type: "number",
  range: { min: 0.1, max: 60 },
  default: 1,
  unit: "seconds",
  scope: ["operator"],
  governance: "free",
  hot: true,
  owner: "app",
  doc: "How long the app waits before it tries again to reach JUNO's service after losing it.",
});

/** The trust level a folder he adds starts at: a level's name, from the service's own list. */
export const APP_PROJECT_TRUST = defineParameter({
  id: "app.project_trust",
  type: "string",
  pattern: "^[a-z][a-z0-9_-]*$",
  max_length: 64,
  default: "edit",
  scope: ["operator"],
  governance: "free",
  hot: true,
  owner: "app",
  doc: "What JUNO may do in a folder you add, before you change it: a trust level, such as read (look only) or edit (also change files). You approve it each time.",
});

/** A click that was meant for the page beneath must not land on Approve. */
export const APP_APPROVAL_PAUSE_SECONDS = defineParameter({
  id: "app.approval_pause_seconds",
  type: "number",
  range: { min: 0, max: 10 },
  default: 0.7,
  unit: "seconds",
  scope: ["operator"],
  // Not the page's to set (`Settings.set`): a page that is taken over must not take away what holds it back.
  governance: "operator",
  hot: true,
  owner: "app",
  doc: "How long JUNO's approval window is there before you can press Approve, so that a click meant for something else approves nothing. Only you change it, in the app's settings file.",
});

/** Every parameter the app declares (D-485). */
export const APP_PARAMETERS = Object.freeze([APP_LANGUAGE, APP_THEME, APP_VIEW, APP_OPENS_ON, APP_TEXT_SCALE, APP_PROJECT_TRUST, APP_RECONNECT_SECONDS, APP_APPROVAL_PAUSE_SECONDS]);
