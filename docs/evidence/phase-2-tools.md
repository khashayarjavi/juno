# Phase 2, Increment 2.4: tool servers on the real OpenCode (2026-12-22)

CI plays both engines with scripted programs (D-002). This run shows that a real program takes JUNO's door as its MCP server.

- Program: OpenCode 2.5.1, installed by npm in a cloud container. Its model: a scripted provider on 127.0.0.1. No account, no key.
- Run: `JUNO_OPENCODE_PROGRAM=<its program> npx vitest run --config vitest.proof.config.ts packages/open/test/proof/open-tools.proof.ts`.
- Seen: OpenCode starts the door's program as configured and offers the model `juno_<package>__<tool>` for each approved tool and no other tool of a server. A call the kernel allows reaches the server and its answer reaches the model. A call the kernel denies does not reach the server, and the turn is interrupted.

NOT PROVEN: Claude Code itself with JUNO's door, because it needs a sign-in; a published tool server.
