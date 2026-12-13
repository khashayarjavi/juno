# Phase 0, Spike A: engine `claude-sdk` (evidence)

**Increment:** Phase 0, 0.4 (layer L2, L3). **Written:** 2026-12-13. **Decisions:** D-494 to D-497.

## What it is

Engine `claude-sdk` runs Claude through the Claude Agent SDK, signed in with the operator's own Claude plan. The SDK runs
the agent loop and Claude Code's own tools. JUNO's kernel judges every tool call before it runs, through the SDK's own
`PreToolUse` hook, using the same judgement that already governs Claude Code in guest mode (mode C). A denied call never
runs. A parked call never runs, and the session waits until the operator brings a grant and resumes it.

Only six tools are switched on: Read, Glob, Write, Edit, WebFetch and Bash, the ones the kernel knows how to judge. All
other built-in tools are off (the list is in D-495). No settings, hooks, MCP servers, plugins or skills from the
operator's own Claude Code configuration are loaded.

## How signing in with the operator's plan works

Checked on 2026-12-13 against Anthropic's support article 15036540 (the page is dated 2026-10-30). It says: "when you're
signed in with your Claude plan, the Claude Agent SDK and `claude -p` still draw from your subscription limits." It also
records, on 2026-06-15: "We've paused the previously-announced changes to Claude Agent SDK usage." The article does not
describe the sign-in steps. What follows from it:

- The SDK starts Claude Code underneath and uses Claude Code's own sign-in on that machine. Once the operator is signed in
  to Claude Code with his Claude account, JUNO's Claude sessions draw on his plan's limits, shared with his own Claude
  Code and claude.ai use (North Star NS-3).
- JUNO never stores, reads or passes on a login or a token. It also removes `ANTHROPIC_API_KEY` and
  `ANTHROPIC_AUTH_TOKEN` from Claude Code's environment, so a paid API key in the environment is never used without his
  say. The parameter `engine.claude_sdk.api_key_allowed` (operator only, off by default) is the only way to allow it
  (North Star P6).

## What it cannot do (today)

- **Measure or cap tokens on the kernel's side.** The engine reports tokens and cost from what the SDK says. The plan's
  limits are Anthropic's, and JUNO cannot read them (B-44).
- **Use the tools that are off.** That includes sub-agents (Agent/Task), web search, notebooks, to-do lists and skills.
  Each comes back only when the kernel can judge it.
- **Run without Claude Code's binary.** The SDK brings Claude Code with it. If Anthropic changes the SDK or the plan
  rules, only this engine is affected; JUNO keeps running on its other engines (architecture §4.2).
- **Ship inside JUNO.** The SDK's licence is Anthropic's own terms, not one of the licences JUNO may depend on without
  the director's ruling (CLAUDE.md rule 13). So the operator installs it himself, and JUNO loads it from where he put it
  (D-495). This is put to the director.
- **Prove its behaviour in CI.** CI uses a scripted stand-in for the SDK (no key, no login). Two points are only settled
  on a real machine: that Claude Code calls the hook for every tool use, and what it does with a tool outside the six
  (B-42). The proof below checks them.

## The proof on the operator's machine (later, when the director says so)

**Since Phase 1 Increment 1.1 (D-511)** the engines run as the agent account, `juno-agent`: these commands also need that
account and its launcher, as `docs/evidence/phase-1-isolation.md` shows. Increment 1.8 writes the operator's install.

No step of this increment needs the operator's PC. When the director asks for the proof, these are the exact commands,
run in WSL2 (Ubuntu) from the JUNO checkout, with Node 22:

```bash
# 1. Sign in once to Claude Code with the Claude account that has the plan (skip if already signed in).
claude          # then type /login, choose the Claude account, then /exit

# 2. Install the Claude Agent SDK outside the JUNO repository (its licence is Anthropic's).
mkdir -p ~/juno-vendor/claude-agent-sdk && cd ~/juno-vendor/claude-agent-sdk
npm init -y && npm install @anthropic-ai/claude-agent-sdk@0.3.346

# 3. Run the proof from the JUNO checkout.
cd ~/juno && npm ci
JUNO_CLAUDE_SDK_MODULE="$HOME/juno-vendor/claude-agent-sdk/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs" \
  npx vitest run --config vitest.proof.config.ts packages/claude-sdk/test/proof/claude-sdk.proof.ts
```

**What passing looks like:** two green tests. The first: Claude asks to run `cat notes.txt`, the kernel allows it, it
runs, and Claude reports the file's words. The second: the same call is parked because the session holds no grant for
it; after the operator's grant and resume, it runs and the session ends. Each prints the kernel's decisions and the
tokens used. It costs two or three short Claude conversations from the plan's limits.
