# Phase 1, Increment 1.1: the engines run as their own account (director ruling R2)

## In plain words

Before this increment, Claude Code and OpenCode ran as JUNO's own user. Any command an AI ran could then read what
JUNO guards: the journal, the key that seals it, the operator's grants and the configuration's secrets.

Now every AI program, and every command it runs, runs as a second account, `juno-agent`, that can read none of these.
JUNO (account `juno-runner`) never becomes that account itself. A small program, the agent launcher, runs as
`juno-agent`, starts only the programs a root-owned file lists, and is reachable only by JUNO. JUNO checks every
process the launcher starts: if it is not `juno-agent`'s, JUNO kills it before it receives anything and the session
fails at start. JUNO passes the AI no secret of its own. Provider keys stay with JUNO: OpenCode is given a one-time
stand-in token, and a small relay of JUNO's puts the real key on each request to the provider.

The rules and their reasons are in `DECISIONS.md` D-511.

## What proves it (every CI run, in the rootless jobs)

The rootless jobs create the `juno-agent` account and start its real launcher, then run the tests as JUNO's account.

| Proof | File | What it shows |
|---|---|---|
| Nothing of JUNO's is readable | `test/rootless/engine-isolation.test.ts` | A command run as the agent account cannot read the journal, its key, a grant, the console's challenge file or JUNO's own environment, and cannot write into JUNO's folders. The same command as JUNO's account can (so the proof fails if the isolation is removed). |
| The wrong account is refused | same file | A process the launcher starts as JUNO's own account is killed and refused. |
| Each engine refuses the wrong account | `packages/claude-sdk/test/isolation.rootless.ts`, `packages/open/test/isolation.rootless.ts` | A session whose Claude Code or OpenCode would run as JUNO's account fails at start; no command runs. |
| The governance still works | same files | The engine conformance suite, unchanged, passes with every engine process started as the agent account. |
| OpenCode reaches only its own channel | `packages/open/test/isolation.rootless.ts` | The agent account reaches the governor channel, and it answers only with that channel's one-time token. |

## On the real OpenCode (run in the build's cloud session, 2026-12-13; not part of CI)

OpenCode 2.5.1 installed root-owned under `/opt/opencode`, the agent launcher listing it, the proofs run as
`juno-runner`:

- `packages/open/test/proof/open.proof.ts`: nine `PASS` lines, the whole conformance suite, with OpenCode running as
  `juno-agent`.
- `packages/open/test/proof/open-safety.proof.ts`: one `PASS` line: a command moved to the background is stopped, and the
  environment shown to the model holds no secret (the provider's key never reached OpenCode).

JUNO's code must be readable by the agent account, because OpenCode loads JUNO's governor plugin from it (on the
operator's machine JUNO is installed under `/opt/juno`). If it is not, the plugin never loads and the engine refuses to
use OpenCode.

## On the operator's machine (later, when the director says so)

No step of this increment needs the operator's PC. Increment 1.8 writes the install that creates the agent account and
runs the launcher as a system service; Claude Code's own proof under isolation runs there. Claude Code then runs in
the agent account's own home, so its sign-in is the agent account's (1.8 writes that step). Until then, these commands, from a JUNO checkout readable by the agent account, are the same as CI's, with the
real programs added:

```bash
# As root: the agent account, its launcher, and the programs it may start (each must be root's).
sudo bash scripts/rootless/agent-launcher.sh "$(dirname "$(command -v node)")" /opt/opencode/bin/opencode /opt/claude-code/bin/claude

# As JUNO's account: the launcher's address and the agent account, then the proofs.
export JUNO_AGENT_LAUNCHER_SOCKET=/run/juno-agent-launcher/launcher.sock JUNO_AGENT_UID="$(id -u juno-agent)"
export JUNO_ENGINE_EXCHANGE=/var/lib/juno-engines JUNO_AGENT_STAND_IN=/opt/juno-agent/stand-in.mjs
JUNO_OPENCODE_PROGRAM=/opt/opencode/bin/opencode npx vitest run --config vitest.proof.config.ts packages/open/test/proof/open.proof.ts packages/open/test/proof/open-safety.proof.ts
JUNO_CLAUDE_PROGRAM=/opt/claude-code/bin/claude JUNO_CLAUDE_SDK_MODULE="<the SDK's sdk.mjs, docs/evidence/phase-0-claude-sdk.md>" \
  npx vitest run --config vitest.proof.config.ts packages/claude-sdk/test/proof/claude-sdk.proof.ts
```

**What passing looks like:** `open.proof.ts` prints nine `PASS` lines and `open-safety.proof.ts` one; the Claude Code
proof shows its tests green. No key is typed into any of these commands.
