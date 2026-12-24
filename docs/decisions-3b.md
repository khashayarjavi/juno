# Decisions of Phase 3B

From D-1000, so that they never meet Phase 3A's numbers in `DECISIONS.md`. "Autopilot ruling": chosen by the build where the documents are silent (CLAUDE.md §2 rule 1).

## D-1000: Phase 3B starts beside Phase 3A, this once (2026-12-24)

The director's plan, quoting the operator: "instruct it to start another part too". The roadmap's rule 1 (only the current phase is worked on) and the coordinator's rule (one thread at a time) stand aside for this phase only. Its rulings R1 to R5 are in `docs/plans/phase-3b-desktop-app.md` and bind as written.

## D-1001: which jobs run for phase-3b (2026-12-24)

After the plan: a pull request into `phase-3b`, and each push to it, run the seven Linux jobs and the app's own (`verify-app`, from 3B.1). `verify-windows`, `verify-windows-app`, `verify-confinement` and `verify-native` stand aside there with an `if:` each. The pull request that takes `phase-3b` into `phase-3a` has `phase-3a` as its base, so every job runs on it. `test/lint/workflows.test.ts` holds the four conditions to exactly these words, and holds that no other job has one.

## D-1002: the app's shell is Tauri (2026-12-24, autopilot ruling)

After the proof of 3B.0 (`docs/evidence/phase-3b-0-shell.md`). It did what was asked on every system measured, except that smooth streaming on macOS is not shown; it ships no browser and needs nothing installed on Windows or macOS. JUNO's own Node runs the bridge's host beside it; the shell only opens the window and passes lines (R1). Electron is the way back if a system's web view fails the conformance suite in 3B.6: only the thin driver would change. On Linux it needs the system's web view, or an AppImage that carries it: 3B.6 settles which.

## D-1003: Service API 1.16, what the app needs of the service (2026-12-24, autopilot ruling)

R2 says a fact the app needs comes from the Service API. Four were missing, and each is only added:

1. **Text for a page.** The service escapes every character a terminal may act on (D-249), and Farsi's zero-width non-joiner is one, so a Farsi answer read as `\u{200c}` in the middle of words. `sessions.watch` and `sessions.history` take `screen: "page"`: a tab, a non-joiner between two Arabic letters and the joiner inside one emoji stay; everywhere else, and every direction override, stays escaped. Without `screen` the answer is a terminal's, as before.
2. **A session's title and use** in `sessions.list` and `sessions.show`: the start of his first words, its place in the order he started them, and the sum of the tokens its runs reported. New parameter: `service.view.title_characters`.
3. **A park's fix as facts** (`fix` in `sessions.show`): what stopped the call, and the way out. The remedy's English words are now made from it, so one function decides (D-413).
4. **`ServiceClient.onClose`**: a surface is told when the service goes away, and a request on an ended connection is answered `closed` at once; until now it was never answered.

## D-1004: the bridge and the shell's contract (2026-12-24, autopilot ruling)

After R1. **The bridge** (`packages/app/src/bridge.ts`, version 1.0.0) is one line of JSON each way over `window.juno`, which has `send` and `listen` and nothing else. The page may ask for 46 of the Service API's operations, passed on as they are, and six of the app's own (`app.*`). `grants.sign`, `grants.held` and `projects.add` are not on the list: a page is shown a draft's words, never the bytes that are signed, and it can only ask the platform for its approval (`app.approve`, R4). **The shell's contract** (`shell.ts`, version 1.0.0) is four things only the system can do: open the window, open a link, show the folder window, ask for the approval. `shellConformance` holds every driver to it from inside a page of its own: text unchanged and in order, no script from markup, no request, no other window, no other global, and a page that cannot leave. The page's files and their headers come from one function, `pageFile`; a shell serves nothing else.

## D-1005: words, colours and sizes are data; no font is shipped (2026-12-24, autopilot ruling)

`words/<language>.jsonc` holds every word, `design/tokens.jsonc` every colour, size, space and duration; tests refuse a colour anywhere else, a missing word, a word nothing uses, and `left` or `right` in the style sheet. Another language is another file. The fonts are the ones the system has (Segoe UI on Windows, San Francisco on macOS, both with Persian letters): the best free Persian font, Vazirmatn, is under the Open Font License, and CLAUDE.md allows MIT, Apache-2.0, BSD and ISC only. It is used where he installed it. B-1001 asks the director.

## D-1006: the app keeps its own settings (2026-12-24, autopilot ruling)

R5's rulings are parameters (`app.language`, `app.theme`, `app.view`, `app.opens_on`, `app.text_scale`) in a configuration file of the app's own, `app.jsonc`, read by THE configuration reader. They are the window's, not the service's: the app must know its language before the service answers, and when it does not. A file that does not read is left as it is, the app opens on the defaults and says so. Where he was is kept beside it.

## D-1007: hostile text (2026-12-24, autopilot ruling)

After R3. Every element is made by one function, `h()`, which takes text as text and has no attribute that loads, navigates or runs. What a model writes is laid out by a small reader of Markdown that makes elements, never markup; no image; a link is a button that shows the site's name when its words are not its address, and the bridge opens only `http` and `https` with no name or password in them. The content policy allows the app's own scripts and styles and no request at all.

## D-1008: the job verify-app, and what its tests drive (2026-12-24, autopilot ruling)

The app's browser tests run on Linux, Windows and macOS with the Chrome each machine has, driven by `playwright-core` (Apache-2.0), locked in `packages/app/browser` and never part of JUNO or its lockfile. The test's shell answers the page's requests itself, so no port is opened. Every screen is stood up in English and Farsi, light and dark, and checked for errors, stray requests, missing words and sideways cut-off; its pictures are kept with the run. The tests wait for events, never for a time; the 60 s guard is for a hang. Since 3B.6 what a page comes to show is asked for until it is there (`expect.poll`, 30 s like Playwright's own waits): read once and at once it failed on a slow Mac.

## D-1009: Service API 1.17, the Claude he picks and a title that stays (2026-12-24, autopilot ruling)

The engine `claude-sdk` offers one model, `claude`, and which Claude it asks for is its own parameter (D-543). The plan wants that choice in the app, "as the engine truly offers them", and the app may not know an optional package's parameter. So `models.list` says it: `picks` is the engine's own declared parameter, its values and the one in force. `sessions.create` takes `values`, which the first run already has; `sessions.switch` takes them too, and goes on in a new session, as a switch to another engine does (D-544), because such a parameter is read when a run starts. The values have the session's authority and no more: the same rule judges them as in `parameters.set`. A session that continues another has its title, so a conversation keeps its name.

Also from #151's review (B-1005): a title is cut so that it never ends in a joiner and never passes its limit; the joiner is spelling after a vowel mark, and is not between digits or beside a sign; a list works the order out once.

From #153's own review: a text is read once whatever it holds (a run of vowel marks a model writes, or of blanks he pastes, would have held the service for minutes), and a pick he names is kept in the session that goes on, also when it equals the one the earlier run had and the project's has changed since.
## D-1010: work, as the app shows it (2026-12-24, autopilot ruling)

A folder he adds starts at the trust level `edit` (`app.project_trust`, a parameter): with less, the first thing he asks for would stop. He still approves it each time, in the platform's own window (R4). From a new project to its first message is 3 clicks: choose the folder, approve, send. A call is one line, which opens to its change. A held call is a card in place of the box he writes in, with what stopped it and the ways out the service names. Undo shows what he changed since, and asks once more only then.

From #152's review: nothing a model writes is laid out by work that grows with its square, and none of its words is left out without a sign; a link shows the site it truly leads to whenever its words do not begin with it; the shell's contract also takes WebRTC from every frame, for no content policy holds it; a page is given a conversation's views and never the raw notes; a settings file that cannot be read is said and never replaced, and one that is refused is kept beside the new one as `.before`.
## D-1011: models and keys, as the app shows them (2026-12-24, autopilot ruling)

He chooses among models, never engines: each pick an engine offers behind one name (Claude Sonnet, Opus, Haiku) is a choice of its own, with its name in the language files. The one in use is marked, and choosing it only closes the window (B-574). A choice on the start screen is for that project until the window is closed; the project's lasting default stays the service's (B-1012).

A switch that the service carries on in a new session is the same conversation to him: the list shows the last one only, the screen shows all that was said, and undo reaches back through all of them. Nothing of this is kept by the app; it reads `handoff`.

"Free" is said only of a model that a provider with his key serves and that the service does not know to need payment, with a line on what that means; of Claude's models the app says that they use his plan. Of anything else it says nothing.

A key goes one way: from a hidden field, emptied as it is sent, to the service. No answer of the service holds a key, and a test holds the page, what it is told and the app's files to that.

From #153's own review: a text is read once whatever it holds (a run of vowel marks a model writes, or of blanks he pastes, would have held the service for minutes), and a pick he names is kept in the session that goes on, also when it equals the one the earlier run had and the project's has changed since.

From #154's review: an answer about a call is put on a call only when it can be that call's, a refused call never looks done, and an answer that fits none is said on its own (B-1013); what JUNO could not keep of a command's changes stands under the command; a message that was not taken comes back to where he writes, with why, unless it already stands in the conversation; what he began to write belongs to its project; and "since" says that a file changed, never that he changed it.
## D-1012: the library, as the app shows it (2026-12-24, autopilot ruling)

The library is a screen of its own beside his conversations, not a setting: first what needs a look (a version that asks for more, a damaged package), then what he added, then the skills his projects' folders hold. An empty one offers one thing to do.

A package's page is short (B-572): what it is, what it asks for (its furthest-reaching asks first, as the service orders them), and where it is on. The rest, with going back and removing, comes on request. Adding runs nothing and turns nothing on, and the page says so. That asking gives a package nothing stands beside its asks (P2-R2).

A server's tools are chosen for one project at a time: what the server is and the keys it wants are shown before anything of it starts, then each tool with what he lets it do in the app's own words, then the platform's approval (R4).

From #156's review: what he set for a tool stands when the approval is declined; the app approves nothing of a server with a tool named `__proto__`, whose class a request would lose; closing the tools window stops an approval on its way; an answer that comes after he went elsewhere changes nothing on the page; a version that only differs inside is not said to ask for more.

From #155's review: a first message goes once, however long the engine takes to start, and what he writes meanwhile stays; a change of model never says that he stopped something, and names the model as the picker does; the picker warns when a held call would be dropped.

**Since D-1013** the service refuses a tool named `__proto__` itself, and the app's own rule for it is gone.

## D-1013: Service API 1.18, for the control room and the conversation's lines (2026-12-24, autopilot ruling)

All of it is added; a client that asks for none of it is answered as before.

What a session wants of him is a fact of the service (`wants`, in `records.ts`): his answer, a look, or nothing. So are whether it is at work and the last thing it set out to do. A list of sessions carries all three, so the control room asks once.

A decision and a result carry the tool as the model called it (`called`), where the kernel names only the ability. The table is the kernel's; the service keeps the names and a test holds the two together, because the service does not import the kernel's engine side.

An undo may name what he was shown (`seen`). Without "anyway" it is refused when JUNO's changes are others by then. With "anyway" the question is asked again first, and only the same answer to the same question is acted on; a change JUNO made after it stops both (B-1014). What is changed between that second look and the undo itself, a moment later, is still not covered.

A path has its words for a page beside it (`shown`), and never in place of it: he acts on the path and reads the words (B-1008, B-1015). A draft's words are left to the platform's approval (3B.6).

A tool named `__proto__` is refused when a server lists it: it is shown as refused, never approved, and never run, so the app no longer has a rule of its own for it (B-1021, whose second half, a draft with a tool left without a class, stays open).

## D-1014: the control room (2026-12-24, autopilot ruling)

Three groups, in the order he should look: what needs his answer, what is at work, what stopped by itself and is worth a look. All others are folded away beneath. Which conversation is in which group is the service's fact (`wants`, `at_work`; D-1013), and the app only sets them out.

Among those that wait for his answer the one he began first comes first, since it has most likely waited longest; the service does not give the time a wait began. In the other groups the newest comes first.

He answers there. The card is the conversation's own card for a held call, with the conversation's name above it, so there is one way to say yes and it opens the platform's approval as everywhere else (R4).

What a conversation uses is given in tokens, as the service counts them. No price is shown: JUNO does not know what he pays, and budgets are Phase 4's.

The control room is a button in the side bar, one click from every screen, with the number of those that wait for him. R5's parameter `app.view` decides if the app opens there or on the last conversation.

The room and the side list are changed in place: what did not change is not taken out and put back, so a click under way, the keyboard's place, what he marked and how far he scrolled all stand while others work (`Kept`, `dom.ts`). A card whose approval is open stands until he has answered.

## D-1015: the app's own window (2026-12-24, autopilot ruling)

What of 3B.6 does not wait for 3A.7, built now: the window itself, `packages/app/shell`, a program of some 200 lines of Rust and under 1 MB, and its driver on JUNO's side, `src/window.ts`. The rest of 3B.6 (setup, first start, the platform's approval in the app) waits.

1. **It stands on the window library that Tauri is made of (`wry` and `tao`), not on Tauri's whole framework.** D-1002's reasons hold, since the web view, the size and the makers are the same. The framework would add a second way for a page to give commands, which R1 and R3 would then have to hold shut; here a page can say one text and nothing else. Tauri's tools for making installers can still be used on it in 3B.6.
2. **It speaks over its standard input and output**, a line of JSON each way. There is no port and no file between JUNO and the window, and each ends when the other is gone.
3. **It asks JUNO's side for every file** the page names, so which files a page may have stays decided in `pages.ts` alone.
4. **Nothing of a page is kept**: no history, no cache, no offer to keep what he types, no download, no developer's tools, no other window and no permission.
5. **Licences.** Every part on every system has a licence JUNO takes, and a test reads them. Two were not so: the tables for foreign alphabets in web addresses (Unicode licence) are left out, for the window opens no web address itself; `option-ext` (MPL-2.0) is a stand-in of JUNO's own, three lines. One is left, `unicode-ident`: MIT or Apache-2.0 with a Unicode table, used by the compiler and in nothing that is shipped (B-1026).
6. A driver whose page left or whose window closed now fails the conformance suite, where it hung before (B-1010).
7. **The window ends from the thread that hears its starter**, not from its own loop: on Windows on ARM that loop was held up at closing, and the window stayed. A dialog that is open can hold it too.
8. **macOS 15 kept two lines of the contract less than the others** (run 51589532889), and the suite found both. Its WebKit knows no Trusted Types, which came with Safari 26, so `port.js` shuts the ways from text to markup that Trusted Types would, and the attributes of a frame with them, where they are missing; `port.test.ts` lists them. The content policy stands behind it: a script in such markup would not run. And a frame that a script makes and reads at once still had WebRTC: WebKit's own setting takes it from every frame. That setting has no public name; a macOS that drops it makes the window say so and the suite fail. Both held on macOS 15 and 26 before the attributes were added (run 51607431707); CI runs macOS 15.
9. **Tried on** Linux, Windows 11 and Windows on ARM, where the suite passed (run 51578298755 and 51585143197). CI runs it on Linux, Windows and macOS; the runs on ARM were done by hand, since GitHub's ARM machine shows Windows' first-start page over every window.

## D-1016: phase-3a taken in with 3A.5 and 3A.6 (2026-12-24, autopilot ruling)

1. **The Service API's numbers.** Both lines of work had added a 1.16 and a 1.17. Phase 3A's stand, for it goes to main first. What 3B added as 1.16, 1.17 and 1.18 is 1.18, 1.19 and 1.20 from here on; nothing of it changed, and no client outside this repository knows the old numbers. At each later take-in 3B's three move up again if 3A added one. So only `server.ts` names them; comments and tests elsewhere name the decision (D-1003, D-1009, D-1013).
2. **Going back** (3A's D-719: a version is on only where he turned it on). A package's page says before the click if the earlier version stays on, stays on in some projects, or will be off. Above the switches it says what holds the package's programs on this machine, or that JUNO does not control them (3A's D-718): he reads it before he turns it on. A version that waits says it for itself (`waiting.holds`, new and only added): its page showed nothing when a new version of a system brought the first program, because `holds` is of the version in use. This stands here and not in a pull request of its own, since the take-in would lose a warning without it.
3. **CI.** `verify-engines-native`, 3A's new job on Windows and macOS, stands aside for phase-3b as the other four do (D-1001). `verify-app` leaves macOS out on a draft (3A's D-726); marking a pull request ready runs it, so the gate now reads the checks after that.

## D-1017: phase-3a taken in a second time, with 3A.7 and 3A.8 (2026-12-24, autopilot ruling)

1. **The Service API's numbers**, as in D-1016 item 1: Phase 3A's 1.18 (`service.stop`) stands, and what 3B added is 1.19, 1.20 and 1.21 from here on. Nothing of it changed, and no client outside this repository speaks it.
2. **Six jobs stand aside** for pull requests into `phase-3b` (D-1001): `verify-clean-machine`, five machines on Windows, macOS and Linux, is the sixth. `pack`, one Linux job, runs here, since it packs the app too once setup brings it. All run before `phase-3b` goes into `phase-3a`.
3. **A parked call's remedy** has Phase 3A's words (`grantCommand`), and stays derived from the one fix (`parkFix`, D-1003).
4. **The STOP of the plan has ended.** It stood while 3B.6 waited for 3A.7. That was merged into `phase-3a` at 18:54 UTC, after the report for the director, so the work goes on with 3B.6.

## D-1018: the platform's own approval, in a window of its own (2026-12-24, autopilot ruling)

R4 says that the app never approves by itself: a click opens the platform's own approval. On a JUNO for one person (3A's D-732, D-733) that approval has two parts, the words with his yes in JUNO's own window, and then the signature, for which Windows asks him itself or which JUNO makes with the key it keeps. The terminal app shows the words in its window. In the desktop app the window that shows the conversation also shows what models and packages say, so his yes may not be given there.

1. **A second window over the app's, on a page of its own.** The two pages share nothing: another address, another web view with its own folder, another port, and each text names the window it came from by what the window's program knows, never by what the page says. The app's page can ask for an approval, as before, and hears only what came of it.
2. **It shows the whole of what he approves**, in the service's words, above them the project, its folder, and the level in his language. His yes there lets `systemDeskIo().sign` run, the same function the terminal app uses. "Don't approve", Escape, a closed window and a text that does not read are a no.
3. **"Don't approve" has the keyboard, and Approve cannot be pressed at first** (`app.approval_pause_seconds`, 0.7 s): a page could ask for an approval just as he clicks somewhere, and that click must not land on Approve.
4. **The shell's contract is 2.0.0**: `over` opens the second window, `pickFile` the system's window for a file, and `approve` is gone, for no driver has a part in an approval but to show it. The conformance suite holds the second window to the same rules as the first, and checks that neither hears the other. Windows and Linux hold the first window still meanwhile; a Mac has no such state, and there the second only stays above.
5. **A package from a folder or a zip file** (B-1018): the page asks for the system's window and never names a place (`app.pick_package`). JUNO's own side takes what he picked into the packages' inbox, and the page hears its id, which `extensions.install` adds as anything else: checked, and off until he turns it on. The bridge is 1.1.0.
6. **The sizes of the two windows are data** (`windows` in `design/tokens.jsonc`).

7. **After #168's first review:** the words of a draft, the folder's path and the project's name are written for a page before any page is told them (`SCREENS.page`, D-249, D-1003), because a folder's name can hold a line break or U+202E and so write a sentence of its own into what he approves. `app.approval_pause_seconds` is governed as the operator's, and `Settings.set`, which is the page's way, takes only free parameters: a page that is taken over cannot take the pause away. A project's name comes from its folder by the one rule the terminal has (`projectNameOf` and `freeProjectName`, now in `packages/service`), so a folder called "My Shop" can be added.

## D-1019: `juno app` (2026-12-24, autopilot ruling)

1. **A command of its own**, in the registry of entry points, that loads `packages/app` by name as `juno` loads the terminal app. Without the package or the window's program it says so and names the terminal app.
2. **It lies in `packages/runner`**, though the plan keeps 3B to `packages/app`: only the runner knows where JUNO is installed, how its service starts and how the platform signs, and the plan's own 3B.6 is "shell, setup, first start". It is a new file and a line in the registry; of 3A's code one check is taken out into a function (`methodOf`), so that both apps ask it (D-413).
3. **It starts the service once, as it opens.** A service that ends later is not started again from the app: an update and `juno service stop` end it on purpose.
4. The app keeps its settings, where he was and the web view's folder beside the terminal app's settings.

## D-1020: the first start (2026-12-24, autopilot ruling)

1. **The window is there at once.** `app.open` no longer waits for the service, which may have to be started first: the page says "Starting JUNO", and goes on by itself when the service answers. Only a start that lasts is seen: the words come after 0.6 s (`late` in `design/tokens.jsonc`). A service that does not come says why, as before.
2. **An AI comes before a folder.** Where he has no project, is not signed in to Claude and has given no other company's key, the first screen offers both, and "Later". Whether he is signed in is Claude Code's own word, whether a model can be used is the service's (`providers.list`).
3. **He signs in to Claude inside the app.** `juno claude-login` runs Claude Code's own sign-in in its box and passes texts through; the app gives that the two texts it needs. The page is told the web address alone and hands in the code; of what Claude Code says otherwise it sees only the last line when the sign-in failed. JUNO keeps neither the code nor the sign-in: Claude Code does (D-712). It is offered in "Models and keys" too, for a sign-in that ran out. The bridge is 1.2.0.
4. **What stays as it is**: at protection level Basic a new conversation says why no AI starts, in the service's words (`sessions.next`). A newer JUNO comes with the setup's part of 3B.6.
5. **Not proven**: the sign-in with a real account, for no test may hold one. The real Claude Code's own sign-in is 3A's to run (D-712); a scripted one stands in here.

## D-1021: the app in JUNO's setup, opened by one click (2026-12-24, autopilot ruling)

1. **The window's program, started alone, opens JUNO.** It finds the `juno` command of the JUNO it lies in, starts `juno app --opened` without a console and leaves; that starts the program again with `--page`, which is the window. So the Start menu, the desktop, the taskbar, a Mac's Dock and a Linux menu all start one program, no terminal is seen, and `juno app` stays THE way the app opens. The launcher has ended before a newer JUNO takes the place of its file, which Windows would not let go of otherwise.
2. **A newer JUNO that is ready is put in place first**, as when the terminal app is opened: the `juno` command does it for both.
3. **Setup asks the program whether this system can show the window** (`--check`), once, after the new JUNO is in place (`opensIn`), and then writes what opens it: the window, or the terminal app where there is no web view or the download brought no window. What opened JUNO the other way is removed. `PlatformSetup` names where the program lies (`window`), the files for each way (`files`), and all that may lie outside JUNO's folder (`outside`), which the uninstall takes away.
4. **On a Mac the window lies in an application folder of its own** (`JUNO.app`), because the Dock takes the name and the icon from it. Setup puts a small copy of it in the person's Applications, which holds the program, the icon, and the place of the `juno` command; it is made on his computer, so macOS does not hold it back as a download.
5. **JUNO is open once** (B-1033). The window holds a file while it is open; a second start finds it held, asks the first by a file's coming to come to the front, and ends. No port and no channel is opened for it, and the system lets go of the file however the window ends.
6. **The window opens where it stood** (B-1027): its place and size are kept beside the app's settings as it closes, never where no screen is. The first size and the smallest are in `design/tokens.jsonc`.
7. **The mark** is the app's own planet, orbit and moon (`shell/icon/juno.svg`), and the other forms are made from it. A Mac's menu is data in `src/menu.ts`, in his language; without one, copy and paste by the keyboard do nothing there.
8. **What goes wrong when no terminal is there** is said in the system's own message window (`--say`), with the way that still works.
9. **Compiled on each system:** `verify-app` compiles the window for both kinds of Windows and of Mac, a new job `window-linux` for both kinds of Linux, on the oldest Ubuntu GitHub has a machine of, and `pack` waits for them. A draft has no Mac, so its downloads for one open in a terminal.
10. **It lies in the platform's, the setup's and the scripts' code**, which the plan of 3B keeps to 3A, because the plan's own 3B.6 is "shell, setup, first start" and waited for 3A.7 for this. The changes only add the second way.
11. **Where the window cannot be there, the terminal app opens** (review round 1): setup run over SSH goes on in the terminal, and the program says so and ends where a Linux has no screen. The menu still gets the window, for when he sits at the computer. The Windows program carries its own Visual C++ runtime, which Windows does not bring (NS-9).
12. **A program of someone else's named JUNO in a Mac's Applications** is neither written into nor removed; JUNO's copy then takes the name "JUNO Mothership".
13. **Lines of an approval's text** cannot be faked by a line break within one (`app.css`, no `pre-wrap`; #168's second review).

Measured on Linux with a real installation, the service running: the window is there 0.4 to 0.5 s after the click; with a newer JUNO to put in place first, 6.6 s.
