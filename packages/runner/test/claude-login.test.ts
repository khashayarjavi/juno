import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import type { EngineHostModule, SignInContext } from "../../mediated/src/index.js";
import { type HeldLoginIo, runClaudeLoginCli } from "../src/claude-login.js";

const CLAUDE = "/opt/claude/cli.js";
const SDK = "/opt/claude/sdk.mjs";
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** An engines file in a scratch folder, naming this Claude Code, or none. */
function engines(claude: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "juno-claude-login-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "engines.jsonc");
  writeFileSync(file, JSON.stringify({ schema: 1, exchange: dir, engines: claude === null ? {} : { "claude-sdk": { sdk: SDK, program: claude } } }));
  return file;
}

describe("Phase 3A Increment 3A.5: the sign-in where the system's sandbox holds Claude Code (D-712)", () => {
  const run = async (file: string, over: Partial<HeldLoginIo>, args: readonly string[] = []): Promise<{ readonly code: number; readonly said: string }> => {
    const output = new PassThrough();
    const said: string[] = [];
    output.on("data", (chunk: Buffer) => said.push(chunk.toString("utf8")));
    const io: HeldLoginIo = { input: new PassThrough(), output, err: (text) => said.push(text), module: () => Promise.resolve(null), confinement: () => Promise.resolve({ level: "basic", how: "JUNO alone", why: "no box here", start: null }), ...over };
    return { code: await runClaudeLoginCli(args, io, file), said: said.join("") };
  };

  // proves D-712: Claude's own sign-in gets the operator's settings, a launcher that starts nothing unheld, and his
  // terminal's two ends as they are; its exit code is the command's
  it("hands the sign-in the sandbox and the terminal", async () => {
    const file = engines(CLAUDE);
    const input = new PassThrough();
    const given: SignInContext[] = [];
    const signIn = (context: SignInContext): Promise<number> => {
      given.push(context);
      context.output.write("the address\n");
      return Promise.resolve(3);
    };
    const start = (): never => {
      throw new Error("nothing is started here");
    };
    const { code, said } = await run(file, { input, module: () => Promise.resolve({ ENGINE_PARAMETERS: [], hostEngine: () => Promise.reject(new Error("no engine is hosted")), signIn }), confinement: () => Promise.resolve({ level: "strong", how: "a box", why: null, start }) });
    expect([code, said.split("\n").at(-2)]).toEqual([3, "the address"]);
    expect(given).toEqual([expect.objectContaining({ settings: { sdk: SDK, program: CLAUDE }, input })]);
    expect(given[0]?.launcher.boxed).toBe(true);
  });

  // proves the director's ruling 4 (never run it unheld) for the sign-in, and that each refusal says why
  it("starts nothing where nothing holds it, and says why", async () => {
    const file = engines(CLAUDE);
    const module = (): Promise<EngineHostModule> => Promise.resolve({ ENGINE_PARAMETERS: [], hostEngine: () => Promise.reject(new Error("no engine is hosted")), signIn: () => Promise.reject(new Error("started unheld")) });
    expect(await run(file, { module })).toEqual({ code: 1, said: expect.stringMatching(/nothing holds Claude Code on this computer.*no box here/) as unknown });
    expect(await run(file, {})).toEqual({ code: 1, said: expect.stringContaining("no Claude part") as unknown });
    expect(await run(engines(null), { module })).toEqual({ code: 1, said: expect.stringContaining("not set up") as unknown });
    expect((await run(file, { module }, ["--now"])).code).toBe(2);
  });
});
