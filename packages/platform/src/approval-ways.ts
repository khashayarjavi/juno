/** The ways the operator approves, the same on every system (layer L0; D-584, D-585): what each key's name means. */

import type { ApprovalWay } from "./contract.js";

/** The names are the ones JUNO Setup writes after each key it makes (scripts/windows/juno-lib.ps1 writes the same words). */
export const APPROVAL_WAYS: readonly ApprovalWay[] = Object.freeze([
  { id: "hello", key: "JUNO Windows Hello", words: "Windows Hello (your PIN, fingerprint or face)" },
  { id: "device", key: "JUNO device key", words: "JUNO's approval window and Windows' own confirmation (a key Windows keeps for you)" },
  { id: "kept", key: "JUNO kept key", words: "your yes in JUNO's own window (a key JUNO keeps in your own account)" },
  { id: "other", key: null, words: "a signing key set up by hand, not by JUNO Setup" },
]);
