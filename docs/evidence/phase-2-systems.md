# Phase 2, Increment 2.6: systems (2026-12-22)

## In CI, on both engines

The invented system is `packages/runner/test/systems/night-watch`: one agent, two skills, a declared version range, a part that needs memory, and a reference document of over 24,000 words that the test writes. `packages/runner/test/system-acceptance.ts` runs it through the real `juno hook serve` on `claude-sdk` and on `open`:

| Plan item | What is shown |
|---|---|
| 1 | one install, one `enable`, one `disable`, one removal; nothing is left in the store |
| 2 | no word of the document at the start; whole, to the byte, in the instructions once it is used; on a model with too little room nothing of it is read, and JUNO names the models it fits |
| 3 | the same system with the document at 3.0.0 is refused: "Night keeper 1.0.0 works with The keeper's handbook >=2.0.0 <3.0.0, and the one here is 3.0.0" |
| 4 | an upgrade stays on where it was on, and names the document that changed and the files |
| 5 | "The keeper's memory" is not active yet: "it needs a memory of its own, which JUNO gets in Phase 4" |

The rules one by one: `packages/extensions/test/systems.test.ts` and `packages/service/test/documents.test.ts`. The terminal's words: `packages/tui/test`. On Windows: `verify-windows-app`.

## On the real OpenCode 2.5.1, outside CI

`packages/open/test/proof/open-documents.proof.ts`: **PASS.** A document of 116,174 characters that JUNO puts in the instructions in the middle of a session reached the model whole, on that turn and on the next. OpenCode writes `&`, `<` and `>` in it as `&amp;`, `&lt;` and `&gt;` (B-417).

To run it, as `docs/evidence/phase-2-skills.md` says for the others:

```
JUNO_OPENCODE_PROGRAM=/opt/opencode/bin/opencode npx vitest run --config vitest.proof.config.ts packages/open/test/proof/open-documents.proof.ts
```

NOT PROVEN: DPBDS itself (P2-R6); a real AI model with a large document; Claude Code with one, which needs a sign-in.
