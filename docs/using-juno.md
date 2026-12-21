# Using JUNO

JUNO is your AI mothership: it runs AIs on your projects, and nothing they do goes beyond what you approved. This page
is all you need day to day. (For support, the technical guide is `docs/operator-install.md`.)

## Once: JUNO Setup

In your JUNO folder on Windows, double-click **JUNO Setup**. It installs JUNO, or upgrades it and keeps everything you
have. It first downloads the latest JUNO from GitHub into that folder by itself, so you never need git; without the
internet it says so and installs the JUNO already there. It asks you a few things, in windows:

- **Windows Hello** (your Windows PIN, fingerprint or face), once, to make the key you approve JUNO's work with. Windows
  keeps that key and never lets it out; nothing can use it without you.
- **Use Claude?** Say yes to use Claude on your own Claude plan. Your browser opens: sign in to Claude there.
- **A free AI model key?** Optional. Paste it into the box. Get one from Groq, OpenRouter or Google Gemini (Setup shows
  where).

It ends by opening JUNO, and puts **JUNO** in your Start menu and on your desktop.

## Every day: click JUNO

Click **JUNO**. It starts JUNO if needed (a small window counts the seconds), checks that all is well, and opens on your
last project, or on your list of projects. If something needs your attention, a window says what, and what to do; JUNO
opens anyway.

Type what you want done, in plain words, and press Enter. JUNO's AIs work inside the project's copy in JUNO, never on
your Windows files. When an AI wants to do something its trust level does not allow, JUNO pauses and asks you.

## Add a project

In the project list, type **/add** (or, inside a project, **/projects**, then **/add**):

1. Windows asks which folder. Pick your project's folder.
2. Choose how much JUNO may do there. Each trust level is described in plain words; you can change it later.
3. Read what you are approving, and confirm with Windows Hello.

JUNO copies the project into its own workspace. Your folder stays exactly as it was. A git project comes in whole (all
branches and history), but never your logins; files named like a secret (such as `.env`) stay on Windows, and JUNO
tells you which it left out. If such a file is in the project's git history, JUNO does not bring the project in, and
says why.

## The commands inside JUNO

- **/send-back**: puts JUNO's commits into your Windows copy of the project, on a new branch named
  `juno/<project>-<date>`. Your own branch and your unsaved work are not touched. JUNO tells you where they went.
- **/trust** followed by a level: change how much JUNO may do in this project (Windows Hello again).
- **/renew**: a project's approval lasts a set time (30 days as JUNO comes); JUNO warns you before it ends. /renew
  extends it, with Windows Hello.
- **/undo**: takes back the last change (**/changes** lists them).
- **/projects**: back to your list of projects. **/help**: every command. **/quit**: leave.

## Good to know

- Approving is always your Windows Hello gesture. You never type a password or plug anything in.
- JUNO stays up while you are logged in to Windows, so it opens at once.
- If JUNO says something is wrong and its advice does not fix it, double-click JUNO Setup again: it repairs without
  losing anything.
