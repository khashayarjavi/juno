import { anthropicForm } from "./anthropic.js";
import type { Form } from "./form.js";
import { geminiForm } from "./gemini.js";
import { openAiForm } from "./openai.js";

/** THE forms engine `open` speaks (D-413; D-757), by the name a provider's entry gives. One without a name speaks the form most do. */
const FORMS: Readonly<Record<string, Form>> = Object.freeze({ openai: openAiForm, anthropic: anthropicForm, gemini: geminiForm });
export const FORM_NAMES: readonly string[] = Object.freeze(Object.keys(FORMS));
export const formNamed = (name = "openai"): Form | null => (Object.hasOwn(FORMS, name) ? (FORMS[name] ?? null) : null);
