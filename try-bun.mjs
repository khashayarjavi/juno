import { execFileSync } from "node:child_process";
const [, , program, script, ...dirs] = process.argv;
try { console.log(execFileSync(program, [script, ...dirs], { env: { ...process.env, BUN_BE_BUN: "1" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000 })); } catch (e) { console.log("bun failed", String(e.stdout), String(e.stderr).slice(0, 800), e.message.slice(0, 300)); }
