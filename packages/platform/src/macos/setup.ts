import { homedir, release } from "node:os";
import { dirname, join } from "node:path";
import type { PlatformSetup } from "../contract.js";
import { junoCommand, targetOf, unpack, windowIn } from "../posix-setup.js";
import { quoteArgument } from "../text.js";

/** macOS's own parts of JUNO's setup (Phase 3A Increment 3A.7; D-733). */

/** macOS 13's own count of its versions. */
const OLDEST = 22;

/** The app as macOS knows it, and where it lies in JUNO's code: `make pack` puts it there. */
const APP = "JUNO.app";
const program = (app: string): string => join(app, "Contents", "MacOS", "juno-window");
const applications = (name: string): string => join(homedir(), "Applications", name);

export const macosSetup: PlatformSetup = {
  target: targetOf("macos"),
  refusal: () => (Number(release().split(".")[0]) >= OLDEST ? null : "JUNO needs macOS 13 or later"),
  before: [],
  // macOS has its sandbox: nothing an administrator could add.
  administrator: () => null,
  window: (code) => program(windowIn(code, APP)),
  files: (at, opens) => [
    junoCommand(at, dirname(at.code)),
    ...(opens === "window"
      ? [
          // A copy that opens JUNO where it is installed: `command` says where. JUNO's own files stay in JUNO's folder.
          { path: program(applications(APP)), mode: 0o755, from: macosSetup.window(at.code) },
          ...["Info.plist", join("Resources", "juno.icns")].map((file) => ({ path: join(applications(APP), "Contents", file), mode: 0o644, from: windowIn(at.code, APP, "Contents", file) })),
          { path: join(applications(APP), "Contents", "Resources", "command"), mode: 0o644, text: `${at.command}\n` },
        ]
      : // The Terminal opens a file with this ending when it is opened.
        [{ path: applications("JUNO.command"), mode: 0o755, text: `#!/bin/sh\n# JUNO. JUNO Setup writes this file.\ncd "$HOME" && exec ${quoteArgument(at.command)} "$@"\n` }]),
  ],
  outside: () => [applications(APP), applications("JUNO.command")],
  menu: () => null,
  approver: () => null,
  earlier: () => null,
  unpack,
  opens: { window: "open JUNO from the Applications folder in your home folder (Finder: Go, Home, Applications), or with Spotlight", terminal: "open JUNO from the Applications folder in your home folder (Finder: Go, Home, Applications)" },
};
