# Installing and upgrading JUNO (one command)

This guide is for you, the operator. It replaces the long by-hand setup and upgrade in `docs/operator-setup.md` with one
command, `juno install`. It runs on your PC, inside WSL (Ubuntu 24.04), and needs no code reading. Each step says where
to type it:

- **PowerShell**: a normal Windows PowerShell window.
- **Admin terminal**: Ubuntu, signed in as your own admin user (the one with `sudo`).
- **JUNO terminal**: the window `juno.cmd` opens (step 5), signed in as `juno-runner`, JUNO's own account.
- **Governed terminal**: Ubuntu as `juno-agent` (Start menu, **Ubuntu 24.04**), where AI programs sign in.

`juno install` **never deletes your journal, your journal key, your grants, your checkpoints or your anchors.** It keeps
them where they are (`/var/lib/juno-runner`, `/etc/juno`) and keeps the JUNO it replaces in `/opt/juno.previous`.

## What it does

In one run, as root, it:

1. checks what it cannot do for you is there (below), and says which part of `docs/operator-setup.md` does it if not;
2. makes JUNO's two accounts when they are missing: `juno-runner` (JUNO's service) and `juno-agent` (where every AI
   program runs, and nothing else);
3. stops JUNO's service, puts the new JUNO in `/opt/juno`, and keeps the old one in `/opt/juno.previous`;
4. makes JUNO's folders when they are missing, and nothing in them is removed;
5. installs OpenCode at the version JUNO is tested with (2.5.1) in `/opt/opencode`;
6. sets up the launcher that starts every AI program as `juno-agent`, as a system service;
7. writes which AI engines JUNO runs (`/etc/juno/engines.jsonc`): OpenCode, and Claude through the Claude Agent SDK if you
   installed it (step 3);
8. sets up rootless Docker for JUNO and the sealed container your undo runs in;
9. starts JUNO's service with its terminal app's connection, its engines and your model list;
10. runs the **smoke check**: one AI session on a scripted model (no key, no internet) reads a file, edits it, is denied
    one command and paused on another, and the edit is undone. It takes under 2 minutes.

## Before you start

**Upgrading the JUNO already on your PC (commit 68c7fa8):** everything is already there. Go to step 1.

**A new PC:** do these parts of `docs/operator-setup.md` first, in its order: Part A, Part B, Part E steps 1 to 5 and 7,
Part E step 13, and Part D. `juno install` does the rest of Parts E and G for you.

## 1. Bring the new JUNO into WSL

The agent gives you the new **commit hash**. **PowerShell**, with `<commit>` the hash:

```
cd $env:USERPROFILE\juno
git fetch
git checkout --detach <commit>
git rev-parse HEAD
Remove-Item $env:USERPROFILE\juno.bundle -ErrorAction SilentlyContinue
git bundle create $env:USERPROFILE\juno.bundle HEAD
wsl -d Ubuntu-24.04 -u root --exec /usr/bin/install -d -m 0755 /opt/juno-setup
cmd /c "wsl -d Ubuntu-24.04 -u root --exec /usr/bin/dd of=/opt/juno-setup/juno.bundle status=none < %USERPROFILE%\juno.bundle"
wsl -d Ubuntu-24.04 -u root --exec /usr/bin/chmod 0444 /opt/juno-setup/juno.bundle
```

**Check:** `git rev-parse HEAD` printed exactly the new hash.

## 2. Run the install

**Admin terminal:**

```
sudo rm -rf /opt/juno.next
sudo git clone --quiet /opt/juno-setup/juno.bundle /opt/juno.next
sudo git -C /opt/juno.next rev-parse HEAD
sudo bash /opt/juno.next/scripts/install/juno-install.sh
```

The clone prints a note about a "detached HEAD": that is expected. **Check:** the third line is the new hash. The
install first builds JUNO (a few minutes on your hard disk), then prints its steps, numbered. It ends with the smoke
check's lines, each starting `ok`, then `juno smoke: PASSED` and `juno install: done`.

If it says `stopped:`, the line says why and what to do. Nothing of yours was deleted. Fix what it names and run the
four lines again. If it says `the smoke check failed`, JUNO is installed, but send the agent the lines before you use
it.

## 3. Optional: Claude through the Claude Agent SDK

JUNO can run Claude through the Claude Agent SDK on your Pro plan. The SDK is Anthropic's, under Anthropic's own terms,
so JUNO does not ship it: you install it yourself, and you accept those terms by installing it. **Admin terminal:**

```
sudo env PATH=/opt/node22/bin:$PATH npm install --global --prefix /opt/claude-agent-sdk @anthropic-ai/claude-agent-sdk@0.3.346
sudo env PATH=/opt/node22/bin:$PATH npm install --global --prefix /opt/claude-code @anthropic-ai/claude-code
sudo chmod -R go-w /opt/claude-agent-sdk /opt/claude-code
sudo bash /opt/juno/scripts/install/juno-install.sh --claude-sdk /opt/claude-agent-sdk/lib/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs --claude /opt/claude-code/bin/claude
```

Then sign Claude Code in **as `juno-agent`**, the account every AI program runs as. **Governed terminal:**
`claude auth login`. It prints a web address: open it in your Windows browser, sign in to your Claude account, and
paste the code it shows back into the governed terminal. Never copy a sign-in file from Windows (see Part E step 14).
**Check:** `claude auth status` says you are logged in.

The SDK version (0.3.346) is the one JUNO was tested with. If npm says it is not found, stop and tell the agent.

## 4. A free AI provider key (for OpenCode)

OpenCode needs a model to talk to. A free key from one of these providers is enough to start. Get one (each site asks
you to sign in; the key is shown once, so copy it):

- **Groq:** https://console.groq.com/keys
- **OpenRouter:** https://openrouter.ai/settings/keys
- **Google Gemini:** https://aistudio.google.com/apikey

Then pick the model. Each provider lists its models, and which are free, on its own page: Groq
(https://console.groq.com/docs/models), OpenRouter (https://openrouter.ai/models?max_price=0; `openrouter/free` lets
OpenRouter pick a free one for you), Gemini (https://ai.google.dev/gemini-api/docs/models). Copy the model's name exactly
as the page writes it.

**JUNO terminal** (step 5 opens it), with your provider and model:

```
juno provider add groq --model <model name> --ceiling internal
```

It asks for the key. Paste it and press Enter: it is not shown. Then restart JUNO so it reads the new provider:

```
systemctl --user restart juno-hook.service
```

**Where the key goes:** into its own file, `/var/lib/juno-runner/providers/keys/groq.key`, which only `juno-runner`
can read. The AI programs run as `juno-agent` and cannot read it; JUNO hands the key to the provider itself. It is never
in JUNO's repository, its logs or a message.

**What `--ceiling` means:** the most sensitive data JUNO lets reach this model. `internal` lets it see your projects'
files (every project's trust level reads at that level), so pick `internal` to use it on your projects. Free tiers may
keep what they are sent, so JUNO never lets a free provider go above `internal`. `public` keeps your project files away
from it altogether.

`juno provider list` shows your providers (never a key); `juno provider remove groq` removes one and deletes its key.

## 5. Open JUNO from Windows

Copy `scripts\windows\juno.cmd` from your Windows JUNO folder (`%USERPROFILE%\juno\scripts\windows\juno.cmd`) to your
desktop and double-click it. It opens Windows Terminal into WSL, as `juno-runner`, in your projects folder
(`/srv/juno-work`), running `juno`. This is the **JUNO terminal**.

## 6. Your first project

Put the project's folder under `/srv/juno-work` (in the governed terminal, for example
`git clone <your repository> /srv/juno-work/myapp`). Then in JUNO (step 5) add it with a trust level, and sign its grant
with your key when JUNO asks (`docs/terminal-app.md`). Your key's agent must be running on Windows, as for every grant.

## Going back to the JUNO before

If the new JUNO does not work for you, the one before it is in `/opt/juno.previous`. **Admin terminal:**

```
sudo bash /opt/juno.previous/scripts/install/juno-install.sh
```

works only if that JUNO had the installer. For 68c7fa8, which did not, send the agent the problem instead: your
journal, keys and grants are untouched either way.
