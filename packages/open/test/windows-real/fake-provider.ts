/**
 * The scripted provider of the Windows end-to-end check (D-598): Groq's address, one key that is no real key's form, and
 * the models it lists. run.ps1 pastes the same key; it reads it from this file, so the two cannot disagree.
 */
export const FAKE_PROVIDER = "https://api.groq.com/";
export const FAKE_KEY = "stand-in-key-WINDOWS-3f9c21d7";
export const FAKE_MODELS: readonly string[] = ["model-a", "model-b", "whisper-large"];
