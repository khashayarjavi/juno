# Phase 2 evidence: engines load no extension of their own (P2-R1)

Increment 2.2, run on 2026-12-22 in a cloud session (Ubuntu, two accounts: `juno-runner` for JUNO, `juno-agent` for the
engine) with the real OpenCode 2.5.1, started by the real agent launcher. No provider, no key: the model is scripted on
the loopback address. CI does not install OpenCode, so CI does not run this.

## What was planted

In the project's folder, and, by a command of the agent itself, in its account's home and in its session's home:

- skills in `.claude/skills`, `.agents/skills`, and OpenCode's own `skills` and `skill` folders;
- plugins that would write a file, in `plugins` and `plugin`;
- an agent replacing OpenCode's `build` agent, one more agent, and a command;
- `opencode.json` with an MCP server that would write a file.

## What happened

`packages/open/test/proof/open-discovery.proof.ts`: **PASS.** No planted word reached the model, no planted program ran,
and OpenCode's `skill` tool was not offered. JUNO's own list of skills did reach the model, which opened a skill's file
outside the project with OpenCode's ordinary read tool.

The proof can fail: with the private home taken away, and with project configuration allowed, each alone, it failed with
the planted agent's words in the model's instructions.

`open.proof.ts` (nine `PASS` lines) and `open-safety.proof.ts` (one) passed again on the same code, with contract 1.3.0.

## Not proven

Claude Code was not run: it needs a sign-in. That it loads nothing by itself rests on the options JUNO gives the Claude
Agent SDK (`settingSources` empty, `strictMcpConfig` on), which `packages/claude-sdk/test/claude-sdk-engine.test.ts` checks.

## To run it again

Set up the agent account and OpenCode as in `phase-1-isolation.md`, then, with the variables it lists:

```bash
JUNO_OPENCODE_PROGRAM=/opt/opencode/bin/opencode npx vitest run --config vitest.proof.config.ts packages/open/test/proof/open-discovery.proof.ts
```
