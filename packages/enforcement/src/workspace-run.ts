import process from "node:process";
import { runWorkspaceCopy } from "./workspace-own.js";

/** The program of `programSealedLauncher` (D-684). */
await runWorkspaceCopy(process.argv.slice(2));
