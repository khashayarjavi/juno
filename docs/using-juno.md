# Using JUNO

JUNO is your AI mothership: it runs AIs on your projects, and nothing they do goes beyond what you approved. This page
is all you need day to day (for support: `docs/operator-install.md`).

## Once: JUNO Setup

In your JUNO folder on Windows, double-click **JUNO Setup**. It downloads the latest JUNO, then installs it, or upgrades
yours and keeps everything you have. It asks you a few things, in windows:

- **How you approve JUNO's work.** Setup makes a key that Windows keeps and never lets out. If this PC has Windows Hello
  (your PIN, fingerprint or face), Setup uses it. If not, Windows shows a window, "This app needs to create a
  cryptographic key": clear the box "Require a password with this key", then choose **OK**. If you set up a Windows PIN
  later, run JUNO Setup again and it switches; what you approved before stays valid.
- **Use Claude?** Say yes to use Claude on your own Claude plan. Your browser opens: sign in to Claude there.

Setup never asks for an API key; you add those inside JUNO (see "AI models and keys"). It ends by opening JUNO, and puts
**JUNO** in your Start menu and on your desktop.

## Every day: click JUNO

Click **JUNO**. It starts JUNO if needed, checks that all is well, and opens on your last project, or on your list of
projects. If something needs your attention, a window says what, and what to do; JUNO opens anyway.

Type what you want done, in plain words, and press Enter. JUNO's AIs work on the project's copy in JUNO, never on
your Windows files. When an AI wants to do more than its trust level allows, JUNO pauses and asks you.

## Add a project

Type **/add**. JUNO's window stays open and says what it is waiting for, while Windows' own windows open in front of it:

1. Pick your project's folder.
2. Choose how much JUNO may do there. Each trust level is described in plain words; you can change it later.
3. Read what you are approving, and approve it (see "Approving" below). JUNO then opens the project.

JUNO copies the project; your folder stays exactly as it was. A git project comes in with all its branches and history,
but never your logins. Secrets (such as `.env`) stay on Windows, and JUNO tells you which files it left out. If the
history holds one, JUNO offers to bring in the current files without the history and without the secrets.

## AI models and keys

Type **/keys** to add, replace, test or remove an API key. Pick the provider by its number, paste the key (it is not
shown), and JUNO checks it with the provider; then pick models from the provider's own list. It works at once:
**/model** in a project chooses which one works there. JUNO never shows a key again, and no AI ever sees it. Free
keys come from Groq, OpenRouter or Google Gemini.

## Approving

- **With Windows Hello:** your PIN, fingerprint or face.
- **Without it:** JUNO's own window shows the project, the action and what JUNO may do. Choose **Approve**, then **Allow**
  in the window Windows shows next. **Cancel**, or the Enter key, approves nothing.

Only say yes to these windows right after you asked JUNO for something. **/grant** shows how you approve now.

## The commands inside JUNO

- **/send-back**: puts JUNO's commits into your Windows folder, on a new branch `juno/<project>-<date>`. Your own
  branch and your unsaved work are not touched.
- **/trust** followed by a level: change how much JUNO may do in this project (you approve again).
- **/renew**: a project's approval lasts a set time (30 days as JUNO comes); JUNO warns you before it ends. /renew
  extends it, once you approve.
- **/undo**: takes back the last change (**/changes** lists them). **/projects**: your list of projects. **/help**:
  every command. **/quit**: leave.

## Good to know

- JUNO never asks you for a password. (If you kept the password box when the key was made, Windows asks for it each time.)
- If something is wrong and JUNO's advice does not fix it, run JUNO Setup again: it loses nothing. The message names
  the file that says what went wrong.
