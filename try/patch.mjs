import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
const folder = join(process.argv[2], "scripts", "clean-machine");
const text = readFileSync(join(folder, "drive.mjs"), "utf8");
const [from, to] = [text.indexOf("  // Step 4."), text.indexOf("  // Step 8.")];
if (from < 0 || to < from) throw new Error("nothing to patch");
const call = `  const { windowProof } = await import(pathToFileURL(join(process.env["PROOF_TRY"], "window-proof.mjs")).href);\n  await windowProof({ talking, open, claude, at, juno, well });\n  open.close();\n  claude?.close();\n\n`;
writeFileSync(join(folder, "drive-proof.mjs"), text.slice(0, from) + call + text.slice(to));
