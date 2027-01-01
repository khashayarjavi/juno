import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
const folder = join(process.argv[2], "scripts", "clean-machine");
let text = readFileSync(join(folder, "drive.mjs"), "utf8");
// Both scripted models may also call any tool a step names.
const before = "const call = step.read !== undefined ?";
if (text.split(before).length !== 3) throw new Error("the scripted models changed");
text = text.replaceAll(before, "const call = step.call !== undefined ? step.call : step.read !== undefined ?");
const [from, to] = [text.indexOf("  // Step 4."), text.indexOf("  // Step 8.")];
if (from < 0 || to < from) throw new Error("nothing to patch");
const call = `  const { windowProof } = await import(pathToFileURL(join(process.env["PROOF_TRY"], "window-proof.mjs")).href);\n  await windowProof({ talking, open, claude, at, juno, well, desk, layout: INSTALL_LAYOUT });\n  open.close();\n  claude?.close();\n\n`;
writeFileSync(join(folder, "drive-proof.mjs"), text.slice(0, from) + call + text.slice(to));
