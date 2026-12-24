# Phase 3B, Increment 3B.0: which shell opens the app

Date: 2026-12-24. Throwaway programs, one page and one runner, removed after the proof. They are at commit `8292814`, in `docs/evidence/phase-3b-0/`, with the workflow that ran them, `.github/workflows/shell-proof.yml`. Runs: [51488846020](https://github.com/khashayarjavi/juno/actions/runs/51488846020), and [51487372305](https://github.com/khashayarjavi/juno/actions/runs/51487372305) before three of the proof's own faults were corrected: the page asked for its layout after each word, other programs were counted on Windows, and Linux had no session bus.

## Recommendation: Tauri (D-1002)

It did what was asked of a shell on every system, except that smooth streaming on macOS is not shown and Linux needs a package first. It is a sixtieth of Electron's size on disk. Its page is drawn by the web view the system already has and keeps up to date, so JUNO does not have to ship a browser, and a security release of one, every few weeks. The bridge and the screens do not change with the shell (R1), so a wrong choice here costs one thin driver, not the app.

What it costs, plainly:

- **It opens more slowly than Electron.** On Windows in 0.44 s against 0.27 s once it has run, and up to 4.4 s the very first time; on macOS and Linux in 1.8 s and 0.8 s against 0.7 s and 0.24 s.
- **Two page engines, not one.** Windows draws with Chromium; macOS and Linux with WebKit. A page can behave differently there: in the first run WebKit fell 10 to 15 s behind because the page asked for its layout after each word. The app's screens are tested with Chrome only, until 3B.6 tests them inside the shell.
- **Linux is its weak side.** The web view must be installed there (NS-9), or shipped inside an AppImage of 70 MB and more. On a machine with no session bus (every ordinary desktop has one) its window took 30 s to come in the first run; 3B.6 must see to that.
- **Rust** joins the build, for one small program.

## NOT PROVEN

- **Smooth streaming on macOS.** Only the uncorrected page ran there (below). Linux has the same engine and is smooth since the correction.
- **A person's own Windows 11 on x64.** The free x64 machine is Windows Server; the free Windows 11 is ARM64. Both are measured.
- **What a person sees on opening an unsigned download.** The programs were unsigned, and the systems' tools said so. The warnings below are from Microsoft's and Apple's pages, not from a download opened by hand.
- **Setup.** No installer was built. The first time on a machine without the web view was not tried: every Windows machine had it.
- **JUNO's real service behind the shell.** The runner played the service, on a local socket or named pipe.
- **Memory between the systems.** It is the sum of each program's memory, and memory that programs share is counted once for each. Compare inside one column only.
- **Size with JUNO in it.** The sizes are the shell's alone. JUNO brings its own Node 22 with any shell; Electron's is Node 24, which JUNO does not run on, so Electron would not save it.

## What was measured

Five conversations of 600 pieces each streamed at once, Farsi mixed with code. "First" is the first start, "then" the middle of five more, from the start of the program to the first drawn page.

| | Windows 11, ARM64 | Windows Server, x64 | macOS 15, ARM64 | Ubuntu 24.04, x64 |
|---|---|---|---|---|
| **Size on disk** (packed) | | | | |
| Electron 45.8.2 | 374 MB (156) | 375 MB (159) | 271 MB (121) | 288 MB (124) |
| The system's web view, by hand | 1.4 MB (0.5) | 1.4 MB (0.5) | 0.1 MB | under 0.1 MB |
| Tauri 2 | 5.6 MB (1.8) | 6.4 MB (2.0) | 4.4 MB (1.7) | 4.6 MB (1.8) |
| **Start to window**: first, then | | | | |
| Electron | 1.0 s, 0.27 s | 0.6 s, 0.23 s | 3.5 s, 0.7 s | 0.4 s, 0.24 s |
| By hand | 8.4 s, 0.83 s | 6.4 s, 0.45 s | 1.6 s, 1.8 s | 1.5 s, 0.83 s |
| Tauri | 1.6 s, 0.44 s | 4.4 s, 0.43 s | 2.8 s, 1.8 s | 1.0 s, 0.82 s |
| **Memory while streaming** | | | | |
| Electron | 355 MB | 383 MB | 443 MB | 765 MB |
| By hand | 451 MB | 430 MB | 160 MB | 540 MB |
| Tauri | 401 MB | 380 MB | 158 MB | 546 MB |
| **Longest time without a new picture** | | | | |
| Electron | 16 ms | 16 ms | 119 ms (first run) | 17 ms |
| By hand | 16 ms | 16 ms | 14.6 s (first run) | 37 ms |
| Tauri | 16 ms | 16 ms | 10.0 s (first run) | 41 ms |

**The same everywhere, for all three:** every piece arrived, in order; Farsi letters join; code inside a Farsi sentence reads left to right and stays whole; the sentence reads right to left; no listening TCP port was seen (looked for once, at the end of each start; 3B.6 proves it by attack). The service is reached over a named pipe on Windows and a socket file elsewhere, from the shell's own process, never from the page.

**macOS is from the first run**, before the page was corrected to draw once a frame and not after each word. Its long pauses are WebKit doing what the page asked of it: on Linux the same fault made WebKit pause for 1.6 to 1.8 s, and the correction brought that to about 40 ms. That it does the same on macOS is expected, not shown. Its other numbers do not depend on that fault. No Mac was free for the corrected run.

Electron's size on macOS is the official download's (`electron-v45.8.2-darwin-arm64.zip`), measured after the runs: the proof's own count followed links and counted files three times (798 MB).

## What the user must have first (NS-9)

| | Windows 11 | macOS | Linux |
|---|---|---|---|
| Electron | nothing | nothing | nothing on an ordinary desktop |
| The web view, by hand or Tauri | nothing: WebView2 is part of Windows 11 and updates itself [1, 2] | nothing: WebKit is part of macOS | `webkit2gtk-4.1` with its parts, 125 MB installed on Ubuntu 24.04; or an AppImage that carries it, 70 MB and more [3] |

## What an unsigned app meets

The same for all three, so it does not decide between them.

- **Windows:** "Windows protected your PC", with "Run anyway" behind "More info". A file earns trust by being used, and each new version starts again [4]. Where Smart App Control is on, an unsigned app without reputation is blocked, with no way past it. Signing with Microsoft's own service starts at $9.99 a month [4].
- **macOS:** it is blocked; the user must allow it in System Settings, Privacy & Security [5]. The system's check answered "rejected" for the two small programs built here, whose signature was a temporary one. Electron's answer says nothing: the proof had changed its files.
- **Linux:** nothing.

Money is the operator's to decide. Nothing here spends any.

## Keeping it safe

Electron supports its latest three major versions, and a new one comes every eight weeks [6]: an app that is not rebuilt for half a year draws hostile text with an unsupported browser. The systems' own web views are updated by the systems [2].

## Sources, read 2026-12-24

1. Microsoft, WebView2 distribution: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution
2. Tauri, web view versions: https://v2.tauri.app/reference/webview-versions/
3. Tauri, prerequisites and AppImage: https://v2.tauri.app/start/prerequisites/ and https://v2.tauri.app/distribute/appimage/. The installed size was read from Ubuntu's package list in the run.
4. Microsoft, SmartScreen reputation: https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation
5. Apple, opening apps safely: https://support.apple.com/en-us/102445
6. Electron, release timelines: https://www.electronjs.org/docs/latest/tutorial/electron-timelines

Licences: Electron MIT; Tauri MIT or Apache-2.0.
