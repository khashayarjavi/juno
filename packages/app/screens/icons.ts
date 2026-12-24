import { type Shape, drawing } from "./dom.js";

/** The app's icons, drawn on a 20 by 20 grid with one line width. Those that point along the text turn with its direction. */
const ICONS = {
  plus: "M10 4v12M4 10h12",
  menu: "M3 6h14M3 10h14M3 14h9",
  close: "M5 5l10 10M15 5L5 15",
  settings: "M3 6h8M15 6h2M3 14h2M9 14h8M13 4v4M7 12v4",
  folder: "M2.5 6.5v8a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-6A1.5 1.5 0 0 0 16 7h-5.5L8.5 4.5H4A1.5 1.5 0 0 0 2.5 6z",
  check: "M4 10.5l4 4 8-9",
  alert: "M10 6.5v4.5M10 13.8v.2M10 2.5l7.8 14H2.2z",
  link: "M8 12l4-4M9 6l1.5-1.5a3.2 3.2 0 0 1 4.5 4.5L13.5 10.5M11 14l-1.5 1.5A3.2 3.2 0 0 1 5 11l1.5-1.5",
  forward: "M7.5 4.5L13 10l-5.5 5.5",
  send: "M3.5 10h12M10.5 5l5 5-5 5",
} as const satisfies Readonly<Record<string, string>>;
export type Icon = keyof typeof ICONS;
const POINTING: readonly Icon[] = ["forward", "send", "menu"];

export const icon = (name: Icon): SVGSVGElement => drawing(20, [["path", { d: ICONS[name] }]], POINTING.includes(name) ? "icon pointing" : "icon");

/** The most moons drawn; the words beside the mark carry the true number. */
const MOONS = 5;

/** JUNO's mark: a planet and its orbit, with one moon for every conversation at work. */
export function orbit(running: number, className = "orbit"): SVGSVGElement {
  const moons = Math.min(running, MOONS);
  const at = (index: number): Shape => {
    const turn = (index / Math.max(moons, 1)) * 2 * Math.PI - Math.PI / 4;
    return ["circle", { cx: +(24 + 18 * Math.cos(turn)).toFixed(2), cy: +(24 + 18 * Math.sin(turn)).toFixed(2), r: 4, class: "moon" }];
  };
  return drawing(48, [["circle", { cx: 24, cy: 24, r: 18, class: "ring" }], ["circle", { cx: 24, cy: 24, r: 8, class: "planet" }], ...Array.from({ length: moons }, (_, index) => at(index))], running > 0 ? `${className} moving` : className);
}
