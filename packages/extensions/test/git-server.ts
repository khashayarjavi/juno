import { execFile } from "node:child_process";
import process from "node:process";
import { URL } from "node:url";
import { GIT } from "../../../test/support/programs.js";
import type { GitCall } from "../src/index.js";

/** The address the tests' project has; it lies in a folder of this machine, and the machine's real git answers for it. */
export const ADDRESS = "https://git.example/me/skills";

/** The one stand-in: what a git server on the internet does with a request, done here (no test reaches the network). */
export const servedFrom = (folder: string): GitCall => async (url, init) => {
  const { pathname } = new URL(url);
  const greeting = pathname === "/me/skills/info/refs";
  if (!url.startsWith(`${ADDRESS}/`) || !(greeting || pathname === "/me/skills/git-upload-pack")) return new Response("no", { status: 404 });
  const env = { PATH: process.env["PATH"] ?? "", SystemRoot: process.env["SystemRoot"] ?? "", GIT_CONFIG_NOSYSTEM: "1", GIT_PROTOCOL: init.headers["git-protocol"] ?? "" };
  const answer = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(GIT, ["upload-pack", "--stateless-rpc", ...(greeting ? ["--advertise-refs"] : []), folder], { env, encoding: "buffer", maxBuffer: 1e9, shell: false }, (_error, stdout, stderr) => (stdout.length === 0 ? reject(new Error(stderr.toString("utf8"))) : resolve(stdout)));
    // A greeting ends without reading.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(init.body ?? "");
  });
  return new Response(new Uint8Array(answer));
};
