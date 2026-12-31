/**
 * Whether a site's robots rules (RFC 9309) allow `path` to a program called `agent`: the group that names it, else the
 * group for every program; the longest rule that fits decides, and allow wins a tie.
 */
export function robotsAllow(robots: string, agent: string, path: string): boolean {
  const groups = new Map<string, { allow: boolean; pattern: string }[]>();
  let names: string[] = [];
  let ruled = true;
  for (const line of robots.split(/\r\n?|\n/)) {
    const said = line.replace(/#.*$/, "");
    const at = said.indexOf(":");
    if (at < 0) continue;
    const key = said.slice(0, at).trim().toLowerCase();
    const value = said.slice(at + 1).trim();
    if (key === "user-agent") {
      if (ruled) names = [];
      ruled = false;
      const name = value.toLowerCase();
      names.push(name);
      if (!groups.has(name)) groups.set(name, []);
    } else if (key === "allow" || key === "disallow") {
      ruled = true;
      if (value !== "") for (const name of names) groups.get(name)?.push({ allow: key === "allow", pattern: value });
    }
  }
  const rules = groups.get(agent.toLowerCase()) ?? groups.get("*") ?? [];
  let best: { allow: boolean; length: number } = { allow: true, length: -1 };
  for (const { allow, pattern } of rules) {
    if (!fits(pattern, path)) continue;
    if (pattern.length > best.length || (pattern.length === best.length && allow)) best = { allow, length: pattern.length };
  }
  return best.allow;
}

/** `*` stands for any run of characters, `$` at the end for the end. In one pass, whatever the site wrote. */
function fits(pattern: string, path: string): boolean {
  const ends = pattern.endsWith("$");
  const pieces = (ends ? pattern.slice(0, -1) : pattern).split("*");
  let at = 0;
  for (const [index, piece] of pieces.entries()) {
    if (index === 0) {
      if (!path.startsWith(piece)) return false;
      at = piece.length;
    } else if (index === pieces.length - 1 && ends) return path.length - piece.length >= at && path.endsWith(piece);
    else {
      const found = path.indexOf(piece, at);
      if (found < 0) return false;
      at = found + piece.length;
    }
  }
  return !ends || at === path.length;
}
