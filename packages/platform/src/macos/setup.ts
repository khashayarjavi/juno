import { homedir, release } from "node:os";
import { dirname, join } from "node:path";
import type { PlatformSetup } from "../contract.js";
import { junoCommand, targetOf, unpack } from "../posix-setup.js";
import { quoteArgument } from "../text.js";

/** macOS's own parts of JUNO's setup (Phase 3A Increment 3A.7; D-733). */

/** macOS 13's own count of its versions. */
const OLDEST = 22;

export const macosSetup: PlatformSetup = {
  target: targetOf("macos"),
  refusal: () => (Number(release().split(".")[0]) >= OLDEST ? null : "JUNO needs macOS 13 or later"),
  before: [],
  // macOS has its sandbox: nothing an administrator could add.
  administrator: () => null,
  files: (at) => [
    junoCommand(at, dirname(at.code)),
    // The Terminal opens a file with this ending when it is opened.
    { path: join(homedir(), "Applications", "JUNO.command"), mode: 0o755, text: `#!/bin/sh\n# JUNO. JUNO Setup writes this file.\ncd "$HOME" && exec ${quoteArgument(at.command)} "$@"\n` },
  ],
  menu: () => null,
  approver: () => null,
  proxy: () => ({
    argv: ["/usr/sbin/scutil", "--proxy"],
    read: (stdout) => {
      const said = new Map([...stdout.matchAll(/^\s*(\w+) : (\S+)\s*$/gm)].map(([, name = "", value = ""]) => [name, value]));
      const host = said.get("HTTPSProxy");
      return said.get("HTTPSEnable") === "1" && host !== undefined ? `http://${host}:${said.get("HTTPSPort") ?? "443"}` : null;
    },
  }),
  earlier: () => null,
  unpack,
  opens: "open JUNO from the Applications folder in your home folder (Finder: Go, Home, Applications)",
};
