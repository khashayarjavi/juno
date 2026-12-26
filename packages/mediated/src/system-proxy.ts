import process from "node:process";
import { platform } from "../../platform/src/index.js";
import type { ProgramResult } from "./machine-programs.js";

type Run = (program: string, argv: readonly string[]) => Promise<ProgramResult>;

/** THE reading of the proxy for `url`, as Node's own agents take it: the environment's word first, then what this system is set to; null: none. */
export async function systemProxy(url: string, run: Run, env: Readonly<Record<string, string | undefined>> = process.env): Promise<Record<string, string> | null> {
  const given = env["HTTPS_PROXY"] ?? env["https_proxy"] ?? env["ALL_PROXY"] ?? env["all_proxy"];
  const not = env["NO_PROXY"] ?? env["no_proxy"];
  const both = (proxy: string): Record<string, string> => ({ HTTPS_PROXY: proxy, HTTP_PROXY: proxy, ...(not === undefined ? {} : { NO_PROXY: not }) });
  if (given !== undefined && given !== "") return both(given);
  const asked = platform().setup.proxy(url);
  const [program = "", ...argv] = asked.argv;
  const ran = await run(program, argv).catch(() => null);
  const proxy = ran?.code === 0 ? asked.read(ran.stdout) : null;
  return proxy === null ? null : both(proxy);
}
