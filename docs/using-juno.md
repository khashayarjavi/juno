# Using JUNO

JUNO is your AI mothership: it runs AIs on your projects, and nothing they do goes beyond what you approved.

## Once: JUNO Setup

In your JUNO folder on Windows, double-click **JUNO Setup**. It downloads the latest JUNO, then installs it, or upgrades yours and keeps everything you have. It asks you a few things, in windows:

- **How you approve JUNO's work.** Setup makes a key that Windows keeps and never lets out. If this PC has Windows Hello (your PIN, fingerprint or face), Setup uses it. If not, Windows shows a window, "This app needs to create a cryptographic key": clear the box "Require a password with this key", then choose **OK**. If you set up a Windows PIN later, run JUNO Setup again and it switches; what you approved before stays valid.
- **Use Claude?** Say yes to use Claude on your own Claude plan. Your browser opens: sign in to Claude there.

Setup never asks for an API key; you add those inside JUNO (see "AI models and keys"). It ends with one small real task on each AI you have set up (it reads a file, edits it, and JUNO undoes it), and says which work and which do not, and why. Then it opens JUNO, and puts **JUNO** in your Start menu and on your desktop.

## Every day: click JUNO

Click **JUNO**. It starts JUNO if needed, checks that all is well, and opens on your last project, or on your list of projects. If something needs your attention, a window says what, and what to do; JUNO opens anyway.

Type what you want done, in plain words, and press Enter. JUNO's AIs work on the project's copy in JUNO, never on your Windows files. When an AI wants to do more than its trust level allows, JUNO pauses and asks you.

## Add a project

Type **/add**. JUNO's window stays open and says what it is waiting for, while Windows' own windows open in front of it:

1. Pick your project's folder.
2. Choose how much JUNO may do there. Each trust level is described in plain words; you can change it later.
3. Read what you are approving, and approve it (see "Approving" below). JUNO then opens the project.

JUNO copies the project; your folder stays exactly as it was. A git project comes in with all its branches and history, but never your logins. Secrets (such as `.env`) stay on Windows, and JUNO tells you which files it left out. If the history holds one, JUNO offers to bring in the current files without the history and without the secrets.

To see a web project in your browser, type **/server**: JUNO runs the project's own start script closed in and shows the address. **/server stop** ends it. It cannot read secret files such as `.env`. On a computer without that protection JUNO says to start it yourself.

## AI models and keys

Type **/keys** to add, replace, test or remove an API key. Pick the provider by its number, paste the key (it is not shown), and JUNO checks it with the provider; then pick models from the provider's own list. It works at once: **/model** in a project chooses which one works there. JUNO never shows a key again, and no AI ever sees it. Groq, OpenRouter and Google Gemini give free keys.

## Installing and removing

- **Install:** type **/install** and pick a folder (or **/install zip** for a zip file, or **/install** and an https address for a git project). JUNO shows what it asks for. Nothing in it runs, and it stays off until you type **1**: in this project, or in every project if you are in the project list. Installing a newer version keeps where it is on and shows what changed; one that asks for more waits for your yes.
- **Turn off, go back a version, remove:** type **/extensions**, the package's number, then the number of what you want. Going back leaves the package off in every project where you never turned that version on, and JUNO shows what it is and asks you to turn it on. After "remove it", only JUNO's record that it was there stays.

What a package can be:

- A **skill** is instructions for the AI. **/skill** lets you pick one, and lists the skills in the project's own folder; the AI also opens a fitting one itself. An **agent** is a role to start a session as (**/agent**). Neither gives permission.
- A **tool server** gives the AI new tools. JUNO lists each: only reads, changes something, or cannot be undone. Correct one by its number, then approve them on Windows. A tool that changes later is off until you look again; a call that cannot be undone waits for **/approve**.
- A **plugin** can watch a session, add to the AI's instructions, and stop or hold a call; it can never allow one. If one that checks calls fails, those calls are denied until you turn it off.
- A **system** brings several of these at once, and perhaps a long document. The AI gets all of it or none: if it does not fit the model, JUNO names one it fits (**/model** changes it). What JUNO cannot use yet is listed as "not active yet".

On Windows and macOS each server's and plugin's own program runs in a sandbox of its own: it reads none of your files and reaches only the internet addresses its package names, which you see before you turn it on. JUNO as it runs inside Linux today does not control what it does: install only ones you trust. The package's page says which of the two it is on your PC.

## Approving

- **With Windows Hello:** your PIN, fingerprint or face.
- **Without it:** JUNO's own window shows the project, the action and what JUNO may do. Choose **Approve**, then **Allow** in the window Windows shows next. **Cancel**, or the Enter key, approves nothing.
- Only say yes to these windows right after you asked JUNO for something. **/grant** shows how you approve now.

## The commands inside JUNO

- **/send-back**: puts JUNO's commits into your Windows folder, on a new branch; your own work there is not touched.
- **/trust** followed by a level: change how much JUNO may do in this project (you approve again).
- **/renew**: extends a project's approval, which lasts 30 days as JUNO comes (JUNO warns you before it ends).
- **/undo**: takes back the last change (**/changes** lists them). If you changed a file after JUNO did, it shows you what differs and asks first. **/projects**: your projects. **/help**, **/quit**.

## Good to know

- JUNO never asks you for a password. (If you kept the password box when the key was made, Windows asks for it each time.)
- If something is wrong and JUNO's advice does not fix it, run JUNO Setup again (it loses nothing).
