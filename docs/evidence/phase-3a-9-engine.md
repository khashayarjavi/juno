# JUNO's own engine and OpenCode on the same tasks (Phase 3A Increment 3A.9, D-757)

**Result: JUNO's own engine did 24 of 24 tasks, OpenCode 22 of 24. JUNO's needed less than half the time and less than half the tokens.** This was measured before OpenCode was removed.

**How.** The model is the real small open one of `scripts/native/small-model.json` (Qwen3.5-4B, run by llama.cpp) on a machine of GitHub (4 processors, no graphics card). Both engines got the same eight tasks three times over, in the same words, in a fresh project, through JUNO's own service and kernel, held by the system's sandbox. A task counts as done only when the project's files, or the answer, are what was asked; each is checked by a program, never by a model. GitHub Actions run 51717977636, one job for each engine.

| Three rounds of eight tasks | JUNO's own engine | OpenCode |
|---|---|---|
| Tasks done | 24 of 24 | 22 of 24 |
| Time in all | 816 s | 1,738 s |
| Requests to the model | 75 | 97 |
| Tokens the model read | 173,328 | 356,599 |
| Tokens the model wrote | 3,866 | 4,625 |

| Task | JUNO's: done, seconds each | OpenCode: done, seconds each |
|---|---|---|
| Answer from a file | 3 of 3; 21, 19, 19 | 3 of 3; 40, 41, 41 |
| One edit | 3 of 3; 32, 32, 34 | 3 of 3; 64, 67, 64 |
| A new file | 3 of 3; 23, 23, 24 | 3 of 3; 45, 46, 46 |
| A rename in two files | 3 of 3; 48, 49, 50 | 3 of 3; 153, 120, 153 |
| A failing test, found and mended | 3 of 3; 56, 57, 60 | 1 of 3; 129, 78, 77 |
| A search | 3 of 3; 19, 19, 20 | 3 of 3; 45, 46, 45 |
| Two settings in one file | 3 of 3; 35, 34, 36 | 3 of 3; 70, 93, 69 |
| A request in Farsi | 3 of 3; 35, 35, 37 | 3 of 3; 71, 73, 64 |

Both times OpenCode did not mend the failing test, its command waited for the operator's yes and the turn ended there.

**What this does not show.** One small model on eight small tasks: a larger model may need fewer tries with either engine, and nothing here measures long work. The tasks were written by JUNO's builder, who also wrote JUNO's engine. The time is mostly the model's own reading on a slow machine, so it follows the tokens read.

**The same model on each system.** `verify-small-model` runs a real edit, a denied read of a secret file and an undo with it on Linux, Windows 11 and macOS in every pull request.
