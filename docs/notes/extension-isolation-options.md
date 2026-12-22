# For the director: one account each, or a sandbox each (B-375, B-401)

Written in Increment 2.8 (D-652). Nothing here is built or tried. It is the first item of Phase 3.

**Today.** Every local tool server and every plugin runs as `juno-extension`. Linux keeps that account away from JUNO's keys, the journal, Claude Code's sign-in and the projects. It does not keep two programs of that account apart. A hostile one can stop another, may read another's key from its process or memory, and may change what another answers. It cannot pass the kernel, and it cannot reach any other account's process.

| | A. One account each | B. A sandbox each |
|---|---|---|
| **What it is** | The service manager gives each program a temporary account of its own when it starts (systemd's `DynamicUser` with one launcher instance for each start) | Each program sees only its own folder and processes, and only the network it asked for |
| **Stops reading another's key, stopping it, changing its answers** | Yes, by ordinary Linux accounts | Yes, if each sandbox also hides the others' processes |
| **Limits files readable by everyone, and the network** | No | Yes: this is its real gain |
| **New software on his PC** | None | Bubblewrap, or a container for each program |
| **Risk** | The uid is not known beforehand, so JUNO's check of who it started, and the rule that shuts `juno-extension` out of the projects, must be written again | Ubuntu 24.04 restricts the user namespaces that Bubblewrap needs; how his WSL behaves is unknown |
| **What he sees** | Nothing new; one JUNO Setup | The network each server wants, to accept when he turns it on |
| **If it fails** | The program does not start | The same, but some published servers would fail for reasons he cannot see |
| **Size (estimate)** | One increment | Two: the wall, then network rules and his screens |

**A fixed set of accounts** (`juno-extension-1` to `-16`), made by `juno install`, is A's plain form. It gives up "any number of servers", and an account used again can find what the last program left. I would not choose it.

**Recommendation: A first, then B's limits on the same unit.**
1. A closes both findings with what Ubuntu already has.
2. systemd can then add most of B to the same unit, line by line: hidden processes, a read-only system, no network for plugins (they need none, because they speak to JUNO over a socket). No Bubblewrap is needed for that.
3. Network rules for tool servers come last, since they need a new field in the package format and a line on his screen.

**What neither closes.** A tool server still receives its own key and what the AI sends it, and can pass both to any address it may reach. Only his choice of server, and network rules, limit that.

**To prove before building,** on `verify-rootless-operator` (real systemd): two servers started at once have two accounts; neither reads the other's `/proc/<pid>/environ` nor stops it; both are refused the journal, the keys and the projects. On his PC, `juno doctor` must check the same, because WSL's kernel is Microsoft's and not Ubuntu's.

**Your decision:** A then B (recommended), B at once, or A alone.

Sources: [systemd.socket, Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man5/systemd.socket.5.html) (one instance for each connection); [Ubuntu's restriction of user namespaces](https://discourse.ubuntu.com/t/understanding-apparmor-user-namespace-restriction/58007).
