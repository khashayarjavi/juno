# Phase 1, Increment 1.4: the tools a coding agent needs (evidence)

**Increment:** Phase 1, 1.4 (layers L4, L1). **Written:** 2026-12-17. **Decisions:** D-525 to D-531.

## The result in plain words

An agent in JUNO can now search inside files, patch files, keep a to-do list and search the web, on Claude and on other
models, and every one of those calls is judged by JUNO's kernel before it runs, like reading, writing and running a
command already were. Listing a folder already worked through the tools each engine has; it is now proven.

## What each engine offers (read 2026-12-17)

**OpenCode 2.5.1** (`@opencode/cli@2.5.1`, run in the build container with a scripted model on `127.0.0.1`, no key): the
tool definitions its server sends the model.

| Model id | Tools offered |
|---|---|
| any other (e.g. `claude-sonnet-4-5`, `model`) | edit, glob, grep, question, read, shell, skill, subagent, webfetch, websearch, write, execute |
| GPT family (e.g. `gpt-5`) | glob, grep, **patch**, question, read, shell, skill, subagent, webfetch, websearch, execute (no edit, no write) |

- `read` reads "a file or directory": OpenCode lists a folder with it. `grep`: `pattern`, `path`, `include`, `literal`,
  `caseSensitive`, `limit`. `patch`: `patchText`. `websearch`: `query`.
- `todowrite` (`todos`: items of `content` and `status`) is in the program but was not offered to the default agent.
- Switching tools off in OpenCode's configuration (`tools: { subagent: false, execute: false, ... }`) hides them, but
  with `execute` off OpenCode offers some fifteen tools directly that Code Mode held before (`generate_image`,
  `opencode_worktree_create`, ...). So the configuration is unchanged; the tools the table lacks stay denied (B-133).

**Claude Code** (Claude Agent SDK 0.3.346, `sdk-tools.d.ts`, read only, never a dependency): `Grep` (ripgrep's flags),
`TodoWrite` (`todos`: `content`, `status`, `activeForm`), `WebSearch` (`query`, `allowed_domains`, `blocked_domains`).
No `LS`, no `MultiEdit`, no patch tool.

## OpenCode's patch, on the real program

Each case ran the real `opencode run --standalone --auto` with a scripted model sending one `patch` call (outside JUNO,
to learn what the program does; JUNO's own judgement is proven in CI).

| Patch | What OpenCode did |
|---|---|
| Update and Add with **absolute** paths | applied both (`M a.txt`, `A sub/new.txt`) |
| Update with `*** Move to:` an absolute path | moved and changed the file |
| Delete with an absolute path | deleted the file |
| `*** End of File` in a hunk | applied |
| an indented `  *** Add File:` header | **read it as a header** (it trims header lines), then failed on the next line |
| ` *** Add File:` inside an update's hunk | read it as a context line |
| `*** Add File:x` (no space) | refused |

So JUNO's reading is stricter than OpenCode's: any line whose trimmed text starts with `***` must be one of the exact
markers at the start of its line, or the patch is refused; and on an allow OpenCode is handed the patch written again
with the absolute paths JUNO judged (D-527).

## Proven in CI

- `packages/mediated/test/coding-tools.test.ts`: each new tool's conformance cases (proceeds in scope; parks above the
  clearance, outside the scope, or without the grant; refuses malformed input; patch written again with absolute paths;
  a to-do list's result at the session's floor; a web search's pages at the internet source's class, or the highest).
- `packages/mediated/test/patch.test.ts`: the strict reading and the writing again.
- The D-162 (`reads.property.test.ts`) and D-167 (`kernel-oracle.property.test.ts`) properties, which fail if a table
  entry has no case, now run Grep, Patch and WebSearch on their generated paths.
- `packages/open/test/open-engine.test.ts` and `packages/claude-sdk/test/claude-sdk-engine.test.ts`: the engines' tool
  lists and translations.
