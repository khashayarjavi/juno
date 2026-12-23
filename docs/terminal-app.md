# The terminal app, `juno` (Phase 1, Increment 1.5)

This page is for the operator. It says what `juno` does today and how to start it.

## Starting it

1. The JUNO service must be running with its Service API: `juno hook serve ... --api <socket>`.
2. Go to a folder inside one of your projects and type `juno --api <socket>`. To skip `--api` every time, put the socket's path in your own settings file, `~/.config/juno/tui.jsonc`:

   ```jsonc
   { "schema": 1, "socket": "/path/to/api.sock" }
   ```

3. If the folder is not in a project yet, `juno` lists the trust levels (`read`, `edit`, `build`) in plain words and prints the one command that adds the folder: `.\juno-project.cmd add <folder> --trust <level>`, in PowerShell on Windows, where your key is (docs/operator-install.md, step 6). You sign the project's grant once, with your own SSH key.

## Working in it

- Type a message and press Enter. The answer appears as the model writes it, block by block.
- Every tool call is shown as it happens, with JUNO's decision on it: allowed, denied (with the reason) or parked.
- A file change shows its diff: removed lines with `-`, added lines with `+`.
- When a call is parked, `juno` says why and what would allow it. Type `r` to resume or `s` to stop.
- Ctrl+C while the model is working stops the session at its next safe point. Ctrl+C or `/quit` at the prompt leaves `juno`; the session stays in the service, and `/resume` comes back to it.

## Commands

| Command | What it does |
|---|---|
| `/model` | Lists the engines and models. Type a number to use one, or Enter for none; `/model <engine> <model>` names it at once. |
| `/profile` | Lists your profiles. Type a number to use one, or `/profile <name>`. |
| `/params` | Shows the settings in force. `/params set <id> <value>` changes one for this session, if it may be changed there. |
| `/sessions` | Lists this project's sessions. |
| `/resume <session>` | Goes back to a session. A stopped one starts again. |
| `/undo` | Arrives with checkpoints in Increment 1.7. Until then `juno` says it is not offered yet. |
| `/grant` | Shows what this project's grant allows, in the words you signed, and when it expires. |
| `/new` | Starts a new session. |
| `/help` | Lists the commands. |
| `/quit` | Leaves `juno`. |

## Changing how it looks

Everything `juno` prints, its colours, its keys and its command names live in one settings file. The shipped one is `packages/tui/prompts/tui.jsonc`; copy only the parts you want to change into `~/.config/juno/tui.jsonc`. For example, to answer parks with `y` and `n` and turn colours off:

```jsonc
{ "schema": 1, "color": "never", "keys": { "resume": "y", "stop": "n" } }
```

If your file has a mistake, `juno` says which line of it is wrong and does not start.

## What is not there yet

- On your PC, `juno` has engines to offer once Increment 1.8 installs them (Claude through your plan, and OpenCode for free models).
- Switching model inside a session, per-project defaults and routing arrive in Increment 1.6; undo in Increment 1.7.
