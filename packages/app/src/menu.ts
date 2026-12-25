import type { Language } from "./bridge.js";
import type { WindowMenu } from "./window.js";

/**
 * The menu a Mac shows on top of its screen (D-1021). It is JUNO's name, what every program has there, and the keys for
 * copy and paste, which do nothing in a Mac's window without it. Each line names the system's own action, so JUNO does
 * nothing of its own here.
 */
const MENUS = [
  ["menu.juno", [["menu.hide", "hide:", "h"], ["menu.others", "hideOtherApplications:", "H"], null, ["menu.quit", "terminate:", "q"]]],
  ["menu.edit", [["menu.undo", "undo:", "z"], ["menu.redo", "redo:", "Z"], null, ["menu.cut", "cut:", "x"], ["menu.copy", "copy:", "c"], ["menu.paste", "paste:", "v"], ["menu.all", "selectAll:", "a"]]],
  ["menu.window", [["menu.minimize", "performMiniaturize:", "m"], ["menu.close", "performClose:", "w"]]],
] as const satisfies readonly (readonly [string, readonly (readonly [string, string, string] | null)[]])[];

export const menusIn = ({ words }: Language): WindowMenu[] => MENUS.map(([title, items]) => ({ title: words[title] ?? title, items: items.map((item) => (item === null ? null : { title: words[item[0]] ?? item[0], does: item[1], key: item[2] })) }));
