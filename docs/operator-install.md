# Installing and upgrading JUNO (one command): the technical guide, for support

**For daily use, read `docs/using-juno.md` instead** (one page, no commands). Since Increment 1.12, **JUNO Setup** (one
double-click on `JUNO Setup.cmd` in your Windows JUNO folder) does steps 1 to 5 below, and the **JUNO** shortcut and its
**/add** replace step 6, with Windows Hello, or a key Windows keeps for you, instead of the USB key (D-573 to D-579,
D-584 to D-587; "How you approve" below). The steps below stay for support:
they are what JUNO Setup does, by hand. Since the field fix of 2026-12-21 (D-583), JUNO Setup first moves the Windows
JUNO folder to the latest merged `main` on GitHub (detached, only if the download is the commit GitHub names) and runs
that newer Setup; step 1's `git fetch` and `git checkout --detach` below are what it does, kept for support.

This guide was written for you, the operator. It replaces the long by-hand setup and upgrade in `docs/operator-setup.md` with one
command, `juno install`. It runs on your PC, inside WSL (Ubuntu 24.04), and needs no code reading. Each step says where
to type it:

- **PowerShell**: a normal Windows PowerShell window (Windows key, type `PowerShell`, Enter).
- **Admin terminal**: Ubuntu, signed in as your own admin user (the one with `sudo`). In PowerShell, type
  `wsl -d Ubuntu-24.04 -u <your admin name>` and press Enter.
- **JUNO command prompt**: double-click `juno-prompt.cmd` (step 5 puts it on your desktop). It opens Windows Terminal
  into Ubuntu as `juno-runner`, JUNO's own account, in your projects folder (`/srv/juno-work`), at a prompt where you
  type `juno` commands. The prompt starts with `juno-runner@`.
- **Governed terminal**: Ubuntu as `juno-agent` (Start menu, **Ubuntu 24.04**), for putting your projects' folders in
  place.

`juno.cmd` (step 5) is different: it opens JUNO's own app, where you work with the AIs, not a prompt for commands.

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

It also installs two commands you use below: `sudo juno claude-login` (step 3), which signs Claude Code in where JUNO
looks for it, and `juno doctor` (step 7), which checks every piece JUNO runs on and tells you how to fix anything that
is not right. The Windows side is in your Windows JUNO folder, `%USERPROFILE%\juno\scripts\windows`, which step 1
brings up to date: `juno.cmd`, `juno-prompt.cmd`, `juno-keepup.cmd` (step 5) and `juno-project.cmd` (step 6).

## Before you start

**Upgrading the JUNO already on your PC (commit 0ff5955, or 68c7fa8 before it):** everything is already there. Go to
step 1, and after step 2 do step 5's keep-up once and use step 6's Windows command for projects.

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

Then sign Claude Code in **as `juno-agent`**, the account every AI program runs as. **Admin terminal:**

```
sudo juno claude-login
```

It runs Claude Code's own sign-in as `juno-agent`, in exactly the home JUNO starts Claude Code with
(`/home/juno-agent`), so JUNO finds the sign-in without anything else to set. It prints a web address: open it in your
Windows browser, sign in to your Claude account, and paste the code it shows back into the admin terminal. JUNO never
sees, keeps or prints your sign-in: Claude Code writes it into that home itself. Never copy a sign-in file from Windows
(see Part E step 14). **Check:** step 7's `juno doctor` says `Claude Code's sign-in as the agent account: OK`.

If it says `run it with sudo`, you typed it without `sudo`. If it says Claude is `not set up`, run the four lines above
first.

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

**JUNO command prompt** (double-click `juno-prompt.cmd` in `%USERPROFILE%\juno\scripts\windows`; step 5 also puts
it on your desktop), with your provider and model:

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

## 5. Open JUNO from Windows, and keep it up

**Shortcuts.** Copy `juno.cmd` and `juno-prompt.cmd` from `%USERPROFILE%\juno\scripts\windows` to your desktop.
`juno.cmd` opens JUNO's app: it first starts JUNO if it is not running, showing `starting JUNO… (N s)` while it waits,
then opens Windows Terminal into Ubuntu as `juno-runner`, in `/srv/juno-work`, running `juno`. `juno-prompt.cmd` opens
the **JUNO command prompt** (above).

**Keep JUNO up while you are logged in (once).** Without this, Windows stops Ubuntu, and JUNO with it, a few seconds
after its last window closes, and the next start takes about a minute. **PowerShell:**

```
cd $env:USERPROFILE\juno\scripts\windows
.\juno-keepup.cmd
```

It does three things and says each: it sets `instanceIdleTimeout=-1` in the `[general]` part of your
`%USERPROFILE%\.wslconfig` (Microsoft's setting that stops WSL shutting Ubuntu down when idle; anything else in that
file is kept); it adds a task to Windows' Task Scheduler, **JUNO keep up**, that starts JUNO each time you log on to
Windows; and it asks `Restart WSL now so this applies at once?`. Type `y` (any open JUNO window closes) or press Enter
to have it apply at your next logon. It changes no network setting and nothing about JUNO's accounts. If it says
Windows did not register the task, run the same two lines in a PowerShell window opened with **Run as administrator**.

**Check:** step 7's `juno doctor` says `JUNO stays up while you are logged in to Windows: OK` (after the restart, or
after you next log on).

## 6. Your first project

Put the project's folder under `/srv/juno-work` (in the governed terminal, for example
`git clone <your repository> /srv/juno-work/myapp`). Then add it **from Windows**, where your key is. JUNO never signs
in Ubuntu: your key only ever goes into Windows' key agent, from its USB stick.

1. Plug in the USB stick and load the key (docs/operator-setup.md, Part B step 6.1). **PowerShell:**
   `ssh-add <backup path>` (for example `ssh-add E:\juno_grant`), and type the passphrase there.
2. **PowerShell**, with your folder's name and a trust level (`read`, `edit` or `build`; `juno project levels` in the
   JUNO command prompt describes each):
   ```
   cd $env:USERPROFILE\juno\scripts\windows
   .\juno-project.cmd add myapp --trust build
   ```
   It asks JUNO for the project's grant, shows you in plain words what it allows, and asks `Sign this grant with your
   key? [y/N]`. Type `y`. It checks that Windows' agent holds your key (if not, it refuses at once and signs nothing),
   signs, and hands only the signature to JUNO, which checks it. It ends with
   `Signed. Project myapp is at trust level "build" until <date>.` The draft waits 10 minutes for your answer (the
   parameter `project.draft.minutes`); after that, run the command again.
3. Straight after: `ssh-add -D`, then `ssh-add -l` must print `The agent has no identities.` Unplug the USB stick.

Later, `.\juno-project.cmd trust myapp <level>` changes a project's trust level and `.\juno-project.cmd renew myapp`
renews its grant before it expires, the same way (load the key first, remove it after). JUNO's app names these
commands when a project needs one.

A real project of any size works, `node_modules` and all. Before you sign, JUNO's plain words list the folders it leaves
out of its checkpoints: `.git` internals, `node_modules`, and the usual build and cache folders (`.next`, `dist`,
`build`, `coverage` and others), plus whatever your project's `.gitignore` lists. Everything else is kept file by file
just before it is first changed, whether by an edit, a write or a command such as `npm run build`, so each change can be
undone file by file. What JUNO leaves out is never kept and never undone: a change there is one JUNO cannot undo, and
JUNO treats it that way (it asks you, or refuses, as the trust level says). If a command could change a file JUNO cannot
keep (a link to somewhere else, for example), JUNO says so before the command runs, never after.

## 7. Check everything: `juno doctor`

**JUNO command prompt:**

```
juno doctor
```

It checks, in order: JUNO's accounts and the separation between them; JUNO's service; OpenCode's version, started as
`juno-agent`; the sealed container your undo runs in; the Claude Agent SDK (step 3); Claude Code's sign-in as
`juno-agent`; each provider key you added (step 4), by asking the provider's own address whether it accepts the key (this
uses no tokens); your journal against its anchors (entries waiting a little for their anchor are normal and say so);
that JUNO stays up while you are logged in to Windows (step 5); and how you approve JUNO's work ("How you approve" below). Each line says `OK`, or `PROBLEM`, what is wrong, and on the next
line the one command that fixes it. Fix problems in order, from the first, and run `juno doctor` again. It ends with
`juno doctor: everything JUNO runs on is in place.` when all is well. It changes nothing on your PC.

If you did not set up Claude (step 3), checks 5 and 6 say so; that is fine if you only use OpenCode.

## How you approve

JUNO Setup sets up one of two ways, and the setting `approval.method` chooses:

- `auto` (the default): Windows Hello when this PC has it set up, else the device method.
- `hello`: Windows Hello; the device method only while this PC has no Windows Hello.
- `device`: always the device method.

**The device method** is an RSA key that Windows keeps for your Windows account (its own key store), that Windows refuses
to export, and that Windows asks you about each time JUNO uses it. JUNO shows its own window first, with the project, the
action and what the grant allows. Only the key's public half and your signatures go into WSL.

Windows' window for making the key has a box, "Require a password with this key", that is ticked. Clear it to approve with
one click on **Allow**; keep it, and choose a password, to type that password at every approval instead (stronger: a
program running as you cannot click it away). JUNO never sees that password and cannot recover it.

**What it does and does not protect against.** Nothing inside WSL, no AI among them, can approve anything: the key is on
Windows, and WSL cannot start Windows programs (`docs/operator-setup.md`, Part E, turns that off: `[interop]`
`enabled=false`; keep it off). The key is protected by Windows' software, not by a security chip, so a harmful program already running in your
own Windows account is the limit of what it can stop. Windows Hello is stronger there; set up a PIN when you can.

**To choose the method yourself,** edit JUNO's settings. **Admin terminal:**

```
sudo nano /etc/juno/operator.jsonc
```

Make the `parameters` line read `"parameters": { "approval.method": "device" }` (or `"hello"`, or `"auto"`), keeping any
other setting beside it. Save, then double-click **JUNO Setup**.

**To switch to Windows Hello:** set up a PIN (Windows Settings, Accounts, Sign-in options), then double-click **JUNO
Setup**. The new key is added to JUNO's trust anchor beside the old one, so the grants you approved before stay valid until
they expire. The older key also stays usable for new approvals; JUNO has no command yet to retire one. `juno approval` says the setting and the current method; `/grant` in the app and the journal say which method approved
each grant.

## Going back to the JUNO before

If the new JUNO does not work for you, the one before it is in `/opt/juno.previous`. **Admin terminal:**

```
sudo bash /opt/juno.previous/scripts/install/juno-install.sh
```

works only if that JUNO had the installer: 0ff5955 has it. For 68c7fa8, which did not, send the agent the problem
instead: your journal, keys and grants are untouched either way.

Once you have approved anything with this JUNO, a JUNO from before 2026-12-22 will not start on your journal (it does not
know the approval method recorded there). Nothing is lost: double-click **JUNO Setup** to go forward again.
