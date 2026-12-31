# Using JUNO

JUNO is your AI mothership: it runs AIs on your projects, and nothing they do goes beyond what you approved. It is the same JUNO on Windows, macOS and Linux, and needs nothing installed first.

## Once: set JUNO up

Open the window your computer has for typed lines (Windows: **Command Prompt** or **Terminal** from the Start menu; macOS and Linux: **Terminal**), paste the one line for your computer, and press Enter:

- **Windows 11:** `cmd /c "curl -fsSLo %TEMP%\juno.cmd https://github.com/khashayarjavi/juno/releases/download/next/juno-setup.cmd && %TEMP%\juno.cmd"`
- **macOS and Linux:** `curl -fsSL https://github.com/khashayarjavi/juno/releases/download/next/juno-setup.sh | sh`

Setup says what it will put where, and asks one question: **yes** for JUNO with Claude on your own Claude plan (your browser opens, and you sign in to Claude there), **no** for JUNO without it. If your computer then shows a window about a key, allow it, and leave "Require a password with this key" empty: that key is how you approve. If this computer needs one thing more to hold your AIs in, Setup says so and asks an administrator once.

If the connection breaks, Setup goes on by itself, and says how far it is. If it ends all the same, paste the line again: it goes on from what has come. JUNO is set up without waiting for Claude's programs, and fetches them while you work.

If this computer cannot fetch JUNO that way, fetch it whole with a browser, here or on another computer: for [Windows](https://github.com/khashayarjavi/juno/releases/download/next/juno-whole-windows-x64.zip) (with an ARM processor [this one](https://github.com/khashayarjavi/juno/releases/download/next/juno-whole-windows-arm64.zip)), a [Mac](https://github.com/khashayarjavi/juno/releases/download/next/juno-whole-macos-arm64.sh) (with an Intel processor [this one](https://github.com/khashayarjavi/juno/releases/download/next/juno-whole-macos-x64.sh)) or [Linux](https://github.com/khashayarjavi/juno/releases/download/next/juno-whole-linux-x64.sh) ([ARM](https://github.com/khashayarjavi/juno/releases/download/next/juno-whole-linux-arm64.sh)). Put it in your Downloads folder, paste the line for your computer, and Setup asks no network but for Claude's programs:

- **Windows 11:** `cmd /c "tar -xf %USERPROFILE%\Downloads\juno-whole-windows-x64.zip -C %TEMP% && %TEMP%\juno-setup.cmd"`
- **Mac:** `sh ~/Downloads/juno-whole-macos-arm64.sh`, and **Linux:** `sh ~/Downloads/juno-whole-linux-x64.sh`

At the end it says how strongly this computer holds your AIs. At level **Basic** nothing holds them: an AI still reads and edits your project, but every command waits for your yes, a command you allow can reach whatever you can (on Linux and macOS JUNO's approval key too), no tool server or plugin of others runs, and nothing runs while you are away.

If there is a JUNO inside WSL on this PC, Setup offers to bring its projects, settings, keys and packages over. You approve each project once more. The old JUNO stays as it is until the new one works; then you may have it taken away.

What others made that JUNO brings along, and the licence of each, is in the file licences.txt, in the app folder of JUNO's own folder.

## Every day: open JUNO

Click **JUNO** (Windows: Start menu or desktop; macOS: Applications in your home folder; Linux: your applications). It opens in its own window, on your last conversation. The first time it leads you: an AI to work with, then a folder. A newer JUNO is fetched by itself and put in place when you open JUNO, which then takes some seconds.

JUNO also works in a terminal: type `juno` there (on Linux and macOS in full, as at the end of this page, if it is not found). Where this page names something with a **/**, that is what you type in the terminal. In the window the same is a button: **New project**, **Library**, and **Models and keys** in the settings.

Type what you want done, in plain words, and press Enter. JUNO's AIs work in the project's own folder. When an AI wants to do more than its trust level allows, JUNO pauses and asks you.

In the window you can add files to what you say: the paperclip, or drop or paste them. Pictures, PDFs, text, code, Word and Excel. JUNO keeps its own copy, and the AI gets nothing else from where they were. The pencil names a conversation. The bin deletes one, or several of a project, for good, after one question; its changes can then no longer be undone.

## Add a project

In the window press **New project** and choose the folder. In a terminal type **/add**, then the folder: type it, paste it, or drag it in. Choose how much JUNO may do there, read what you are approving, and approve it.

Files that hold secrets (such as `.env`) stay closed to every AI, and JUNO tells you which. To see a web project in your browser, type **/server**: JUNO runs the project's own start script closed in and shows the address; **/server stop** ends it. If the server itself needs such a file, let it read that one with **/server file add .env** or with the settings button beside the project's name; no AI may read it even then. The app starts the server there too.

At level build, a command that installs a project's packages opens the package registry and nothing else on the internet. If a package needs another address, add it with the settings button beside the project's name, or type **/address** in a terminal.

## Approving

JUNO shows the project, the action and what it may do, and you press **Approve**, or type **yes** in a terminal. Your computer may then ask you itself: with Windows Hello (PIN, fingerprint or face), or with a window where you choose **Allow**. Say yes only right after you asked JUNO for something. **/grant** shows how you approve now.

## AI models and keys

**/keys** adds, replaces, tests or removes an API key: pick the provider by its number and paste the key (it is not shown). Groq, OpenRouter, Google Gemini, NVIDIA, Cohere and Cloudflare give free keys; Ollama and LM Studio on your computer need none. In the window, **Another provider** adds any other one by its name, address and key. **/model** chooses which model works in a project. JUNO never shows a key again, and no AI ever sees it.

## Skills, tools and other packages

- **/install** takes a folder, **/install zip** a zip file, **/install** and an https address a git project. JUNO shows what it asks for; nothing in it runs until you turn it on.
- **/extensions** turns a package on or off, goes back a version, or removes it. Tools that change something wait for your approval there.
- **/skill** picks a skill, **/agent** a role to start a session as. Neither gives permission.
- Each package's own program runs in a sandbox: it reads none of your files, and reaches only the internet addresses its package names.

## The other commands

- **/undo** takes back the last change (**/changes** lists them). If you changed the file since, JUNO shows what differs and asks first.
- **/trust** and a level: change how much JUNO may do in this project. **/renew** extends a project's approval, which lasts 30 days as JUNO comes.
- When a session waits on a command or a web address, type **once** to allow exactly that once, **always** to allow exactly that in this project from now on, or **no** to go on without it. **/approve** and **/approve always** do the same. **/projects**: your projects. **/help**, **/quit**.

## If something is wrong

Paste the setup line again: it repairs JUNO and loses nothing. To take JUNO away: on Windows, in Settings, Apps, choose JUNO and Uninstall. Elsewhere type this where you pasted the line: on macOS `~/Library/JUNO/bin/juno uninstall`, on Linux `~/.local/share/juno/bin/juno uninstall`. Your projects stay, and JUNO says what it keeps.
