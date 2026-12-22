# Phase 2, Increment 2.5: the monotonic rule, by attack (2026-12-22)

Each line removes one rule from the code (one line changed, in a copy) and names the tests that then fail. With the line back, all pass.

| The attack (item 3) | The line removed | What fails |
|---|---|---|
| Turn a deny or a park into an allow | `restriction.ts` `stricter`: the laxer answer instead | 6 tests of `packages/enforcement/test/restriction.test.ts`, 5 of `packages/mediated/test/plugins.test.ts` |
| The same, by answering "allow" | `service/src/plugins.ts`: `allow` accepted as a decision | `extensions/test/plugins.test.ts`, "turn a deny or a park into an allow" |
| Change a call's arguments, raise a budget, drop a provenance label | `service/src/plugins.ts`: `tool.call.before` may answer other fields | `extensions/test/plugins.test.ts`, one test for each |
| Change a call's arguments, in the copy it was sent | `mediated/src/session.ts` `#pluginCall`: the call itself instead of a copy | `mediated/test/plugins.test.ts`, "judges the model's own arguments" |
| Set a `kernel` parameter, reach the journal, reach a key (over the contract) | `extensions/src/plugin.ts`: a message nobody asked for is ignored | `extensions/test/plugins.test.ts`, one test for each |
| Reach the journal or a key (on the disk) | `extensions/src/plugin.ts`: started as the service's account, not by the launcher | `extensions/test/tool-servers.rootless.ts` |
| Any of them, unseen | `service/src/plugin-runs.ts`: the failure is not journalled | every attack in `extensions/test/plugins.test.ts` |
| Fail, so that the call passes | `service/src/plugin-runs.ts`: a failed check lets the call pass | every attack, and every failure of item 4 |
| Be slow, while the session ends or a file changes | `mediated/src/session.ts`: the session is not looked at again | `mediated/test/plugins.test.ts`, "once the plugins have answered" |

Whole sessions, a guarding and a hostile plugin as real processes, on `claude-sdk` and on `open`: `packages/runner/test/plugin-acceptance.ts`.

NOT PROVEN: a published plugin; a real AI model; an attempt on a file or a socket is refused by Linux and leaves no entry in JUNO's journal.
