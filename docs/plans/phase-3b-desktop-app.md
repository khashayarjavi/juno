# Phase 3B: the desktop app — plan

The director's message of 2026-12-24, word for word.

---

Director: you are the second line of work on JUNO: Phase 3B, the desktop app. Another thread builds Phase 3A on phase-3a. The operator, 2026-12-24: "instruct it to start another part too". So 3B starts beside 3A, this once. Read CLAUDE.md and what it names first. This message is the plan; put it word for word in docs/plans/phase-3b-desktop-app.md.

GOAL: JUNO is an app like any other. One click opens it; at most 3 clicks from a new project to its first message (NS-8). Time box: 6 weeks. Layers: L8, L0.

STAY OUT OF THE OTHER THREAD'S WAY
- Branch phase-3b, made from phase-3a. One PR per increment into phase-3b, through the merge gate. Take phase-3a in once a day. Nothing goes into phase-3a or main without the director.
- Your own files: docs/state-3b.md, docs/decisions-3b.md (from D-1000), docs/backlog-3b.md (from B-1000). Do not edit STATE.md, DECISIONS.md or BACKLOG.md.
- Work in packages/app. A missing Service API operation is added in a small PR of its own, only adding. Do not touch the platform, kernel, engine, setup or script code.
- PRs into phase-3b run the Linux jobs and the app's own; every job runs before phase-3b goes into phase-3a. Make CI do that.

RULINGS
R1. Screens first, shell second. The screens are web pages that know nothing of the shell. One small versioned contract, the bridge, carries the Service API to them; the shell is a thin, replaceable driver of it.
R2. No logic in the app. A fact it needs comes from the Service API.
R3. What a model, file or package says is hostile text: shown, never run. Strict content policy, no remote content, no HTML from outside; a link opens in the system's browser only after a click. The app opens no port. Prove each by attack.
R4. The app never approves by itself: a click opens the platform's own approval.
R5. Provisional until the operator says otherwise, each a parameter: English and Farsi from the first day; calm and minimal, with a control-room view one click away; it opens on the last conversation.

INCREMENTS
3B.0 The shell, a throwaway proof, at most 2 build days: Electron, Tauri and the system's own web view on Windows 11, macOS and Linux. Nothing the user must install first (NS-9), size, time from click to window, memory, Farsi mixed with code, five conversations streaming at once, what an unsigned app meets, reaching the service with no port. Facts from their source. A table and one recommendation. Go on with 3B.1 meanwhile.
3B.1 Foundation: the bridge and its conformance suite; colours, type and spacing as data; every word in language files; right-to-left from the start; full keyboard use; light and dark; tests against the real service with scripted models.
3B.2 Work: add and open projects; several conversations at once; streaming; a tool call as one line that opens to its diff; undo, which shows what he changed since; parked and denied calls in plain words, with what to do. Count the clicks to the first message.
3B.3 Models, keys and approvals: pick any model, with a choice of Claude models as the engine truly offers them; which are free; a key is never shown again.
3B.4 The library: install, turn on, go back and remove, with a package's page short and the rest on request.
3B.5 The control room: every running conversation, what needs him first, what each uses.
3B.6 The app itself: shell, setup, first start. Waits for 3A.7; prepare what does not depend on it.
Take B-572, B-573 and B-574 in where they belong.

DESIGN. He judges by looking. It must feel like a finished product, not a template or a developer's console: one clear thing to do on each screen, no jargon, honest empty, loading and error states. After 3B.1, and after each increment, post pictures of every new screen in this thread: English and Farsi, light and dark, with invented content.

NEVER IDLE: ask nothing, park what blocks, go on. Never merge past the gate. Commit and push after each step; continue from docs/state-3b.md when a usage limit lifts. The other thread has priority on the plan's limit.

STOP only when 3B.5 is merged into phase-3b and 3B.6 waits for 3A.7. Then "Report for the director", NOT PROVEN first.
