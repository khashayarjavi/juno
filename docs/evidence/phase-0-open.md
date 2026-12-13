# Phase 0, Spike B: engine `open` (evidence)

**Increment:** Phase 0, 0.5 (layers L2, L3). **Written:** 2026-12-13. **Decisions:** D-498 to D-505.

## The result in one paragraph

Candidate A works. Engine `open` runs any model through **OpenCode 2's server** (`opencode serve`, version 2.5.1, MIT).
OpenCode runs the agent loop, the model providers and the tools. JUNO's kernel judges every tool call before it runs,
through a small JUNO plugin that OpenCode loads. The engine passes all nine properties of the Engine conformance suite,
both in CI (with a scripted stand-in for OpenCode) and **against the real OpenCode program** in the build's own container
(with a scripted model on the same machine: no provider, no key, no paid service). Candidate B (a JUNO loop on the
Vercel AI SDK) was not needed, so it was not built (D-501).

## How it is governed

1. For each session, JUNO starts its own `opencode serve` on the loopback address, with a fresh password, its own private
   home folder, and a configuration that JUNO writes in full. OpenCode reads no configuration of the user's or the
   project's (`OPENCODE_DISABLE_PROJECT_CONFIG`), so no other plugin, MCP server or permission rule is loaded.
2. That configuration loads exactly one plugin: JUNO's governor (`packages/open/plugin/index.js`). Its `execute.before`
   hook runs before every tool call and asks JUNO over a private Unix socket (a folder only JUNO's user can enter, and a
   token made fresh for each server). The call is blocked unless JUNO answers "allow". If JUNO cannot be reached, or
   answers anything else, the call is blocked (fail closed).
3. JUNO does not use the server until the plugin reports that its hooks are in place.
4. JUNO translates the call into the kernel's tool table (Read, Glob, Write, Edit, WebFetch, Bash) and asks the same
   judgement that already governs Claude Code (mode C). A deny blocks the call. A park blocks it and pauses the session
   until the operator brings a grant and resumes. An allow runs the call **as the kernel judged it**: the plugin replaces
   OpenCode's input with the judged one (an absolute path; the kernel's rebuilt shell command).
5. Any OpenCode tool the table does not have (sub-agents, Code Mode, grep, web search, skills, questions, automations,
   and every MCP tool) reaches the kernel as an unknown tool and is denied. Any field the table does not know (for
   example the shell tool's `workdir`) is refused.
6. OpenCode features that would act without a judged tool call are switched off in that configuration: formatters and
   language servers (they run programs after an edit), automations (work on a timer), sharing (uploads a session), and
   update checks.

## What was observed on the real OpenCode 2.5.1 program (2026-12-13)

Run in the build container with `@opencode/cli@2.5.1` and a scripted model on `127.0.0.1`:

| Question | Observed |
|---|---|
| Does `execute.before` run for every call of the main agent? | Yes, for each call, including several in one turn. |
| Does throwing in it block the call? | Yes. The call does not run, its result is the error, and the session goes on. |
| Can it replace the input? | Yes. The tool ran with the replaced input (an absolute path). |
| Does it run for a sub-agent's calls? | Yes, with the child session's id and the agent's name. (An old report, issue #5894 of December 2025, said it did not; OpenCode's maintainer could not reproduce it, and on 2.5.1 it does.) |
| Does it run for calls made inside Code Mode (`execute`)? | Yes, each inner call, marked `codemode: true`. |
| Parallel calls? | OpenCode runs them side by side. JUNO judges them one at a time, in order, and holds the next judgement until the previous allowed call's result is back, so the kernel sees one call at a time (D-499). |
| Does OpenCode load the plugin from JUNO's configuration only? | Yes. With project configuration off, a plugin planted in the project's `.opencode/plugins/` was not loaded. |
| A field outside OpenCode's own schema? | OpenCode drops it before the hook, so what the hook sees is what runs. |

**The conformance suite against the real program:** `packages/open/test/proof/open.proof.ts`, run four times (three with the
platform binary, one through the global install path), passed 9 of 9 every time, in about 18 seconds:
`describes_itself`, `routes_every_call`, `obeys_deny`, `obeys_park_and_resume`, `reports_usage`, `applies_parameters`,
`denies_absent_tool`, `parallel_calls`, `no_call_after_stop`.

## Two guards added after review round 1 (D-504, D-505)

The first review found two ways around the kernel on the real program, and both were reproduced here before fixing.

- **A command could run on past its result (D-504).** OpenCode does not stop a shell command at its timeout: it moves
  it to the background and answers at once. JUNO now stops such a command the moment its result says so, before the
  kernel records the result, and stops any command still running when the agent stops. If it cannot, it stops OpenCode
  itself and the session fails.
- **Commands could see the secrets (D-505).** A shell command inherited OpenCode's server password, the configuration
  holding JUNO's channel token, and the provider key. JUNO's plugin now removes all of them from every command's
  environment before it starts; an OpenCode that cannot do this is never used.

**Proof on the real program:** `packages/open/test/proof/open-safety.proof.ts` (no key). The kernel there allows everything, so only
the engine's own guards are tested: a command with a 200 ms timeout, waiting on a named pipe before it writes a file,
no longer runs once the input has ended (nothing reads the pipe), so it can never write,
and the `env` output shown to the model holds no secret. With the first guard removed, the same proof fails (the file
appears). The conformance suite was run again on the real program after the change: nine of nine.

## Licences

- OpenCode (`@opencode/cli` and its platform packages): MIT.
- The Vercel AI SDK inside it (`ai`): Apache-2.0.
- JUNO does not add either as a dependency: the operator installs OpenCode as a program, and JUNO starts it. The lockfile
  is unchanged.

## What it cannot do (today)

- **Use the tools the kernel has no entry for** (sub-agents, Code Mode, grep, web search, skills, MCP tools). They are
  denied; the model still sees them in its list (B-55).
- **Use some fields of the six tools** (glob's `hidden` and `limit`, webfetch's `format` and `timeout`, shell's
  `workdir`): the kernel's table refuses them (B-56).
- **Report text and token use live.** Kernel decisions are reported as they happen; the text and the tokens of an input
  are read when it finishes (B-58).
- **Override OpenCode's system-wide managed configuration** (`/etc/opencode` on Linux), which OpenCode puts above every
  other. On the operator's machine there is none unless he makes one (B-61).
- **Prove the free providers in CI.** CI uses scripted models only. The commands below prove a real free model on the
  operator's machine.

## The operator's proof on his own machine, with a free model (later, when the director says so)

**Since Phase 1 Increment 1.1 (D-511)** the engines run as the agent account, `juno-agent`: these commands also need that
account and its launcher, as `docs/evidence/phase-1-isolation.md` shows. Increment 1.8 writes the operator's install.

No step of this increment needs the operator's PC. When the director asks, these are the exact commands, run in WSL2
(Ubuntu) from the JUNO checkout, with Node 22. Pick one provider. Each has a free tier (the three addresses were
checked against each provider's own documentation on 2026-12-13). The key is the operator's own, kept in his shell
only, never in a file of JUNO's.

```bash
# 1. Install OpenCode 2.5.1 as a program (outside the JUNO repository).
npm install -g @opencode/cli@2.5.1
export JUNO_OPENCODE_PROGRAM="$(npm prefix -g)/bin/opencode"
"$JUNO_OPENCODE_PROGRAM" --version        # prints: opencode v2.5.1

# 2. Choose ONE free provider. Get its key from its website, then:

#    OpenRouter (free models end in ":free"; key from https://openrouter.ai/keys)
export OPENROUTER_API_KEY="<paste the key here>"
export JUNO_OPEN_BASE_URL="https://openrouter.ai/api/v1" JUNO_OPEN_KEY_VARIABLE="OPENROUTER_API_KEY"
export JUNO_OPEN_MODEL="<a model id from https://openrouter.ai/models?max_price=0, ending in :free>"

#    or Groq (key from https://console.groq.com/keys)
export GROQ_API_KEY="<paste the key here>"
export JUNO_OPEN_BASE_URL="https://api.groq.com/openai/v1" JUNO_OPEN_KEY_VARIABLE="GROQ_API_KEY"
export JUNO_OPEN_MODEL="<a model id from https://console.groq.com/docs/models>"

#    or Google Gemini (key from https://aistudio.google.com/apikey)
export GEMINI_API_KEY="<paste the key here>"
export JUNO_OPEN_BASE_URL="https://generativelanguage.googleapis.com/v1beta/openai/" JUNO_OPEN_KEY_VARIABLE="GEMINI_API_KEY"
export JUNO_OPEN_MODEL="<a Gemini model id from https://ai.google.dev/gemini-api/docs/models>"

# 3. Run the proofs from the JUNO checkout.
cd ~/juno && npm ci
npx vitest run --config vitest.proof.config.ts packages/open/test/proof/open.proof.ts            # no key used: the scripted model
npx vitest run --config vitest.proof.config.ts packages/open/test/proof/open-safety.proof.ts     # no key used: the two guards
npx vitest run --config vitest.proof.config.ts packages/open/test/proof/open-provider.proof.ts   # the free model, with the key
```

`JUNO_OPEN_KEY_VARIABLE` is the **name** of the variable that holds the key, never the key. JUNO passes OpenCode only
`PATH` and the variables its provider configuration names (`{env:NAME}`), so no other secret of the shell reaches it.
The model ids change often, so this document names none; pick one the provider lists as free at the time.

**What passing looks like:** `open.proof.ts` prints nine `PASS` lines; `open-safety.proof.ts` prints one. `open-provider.proof.ts` shows two green tests.
The first: the model asks to run `cat notes.txt`, the kernel allows it, it runs, and the model reports the file's words.
The second: the same call is parked because the session holds no grant for it; after the operator's grant and resume, it
runs and the session ends. Each prints the kernel's decisions and the tokens used. A small free model may not follow the
instruction to call the tool; if the first test fails that way, try a larger free model from the same provider.
