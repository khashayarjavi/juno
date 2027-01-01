import { type Shape, drawing } from "./dom.js";

/** The app's icons, drawn on a 20 by 20 grid with one line width. Those that point along the text turn with its direction. */
const ICONS = {
  plus: "M10 4v12M4 10h12",
  trash: "M4 6h12M8 6V4h4v2M6 6l.8 10h6.4L14 6M8.5 9v4.5M11.5 9v4.5",
  pencil: "M13.5 4l2.5 2.5L7 15.5 4 16l.5-3zM12 5.5L14.5 8",
  menu: "M3 6h14M3 10h14M3 14h9",
  close: "M5 5l10 10M15 5L5 15",
  settings: "M3 6h8M15 6h2M3 14h2M9 14h8M13 4v4M7 12v4",
  folder: "M2.5 6.5v8a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-6A1.5 1.5 0 0 0 16 7h-5.5L8.5 4.5H4A1.5 1.5 0 0 0 2.5 6z",
  package: "M10 2.5l6.5 3.5v8L10 17.5 3.5 14V6zM3.5 6L10 9.5 16.5 6M10 9.5v8",
  check: "M4 10.5l4 4 8-9",
  copy: "M8 7h8v10H8zM12 7V3H4v10h4",
  alert: "M10 6.5v4.5M10 13.8v.2M10 2.5l7.8 14H2.2z",
  link: "M8 12l4-4M9 6l1.5-1.5a3.2 3.2 0 0 1 4.5 4.5L13.5 10.5M11 14l-1.5 1.5A3.2 3.2 0 0 1 5 11l1.5-1.5",
  key: "M16.5 7a3.5 3.5 0 1 1-7 0a3.5 3.5 0 0 1 7 0zM10.5 9.5L4 16M5.5 14.5l2 2M8 12l2 2",
  chevron: "M6 8l4 4 4-4",
  library: "M4 4h3v12H4zM8.5 4h3v12h-3zM13 4.6l2.9-.6 2 11.4-2.9.6z",
  control: "M3 3.5h6v5H3zM11 3.5h6v8h-6zM3 10.5h6v6H3zM11 13.5h6v3h-6z",
  back: "M12.5 4.5L7 10l5.5 5.5",
  forward: "M7.5 4.5L13 10l-5.5 5.5",
  undo: "M4 8h8a4.5 4.5 0 0 1 0 9H8M4 8l3.5-3.5M4 8l3.5 3.5",
  stop: "M6 6h8v8H6z",
  hand: "M7 10V4.8a1.3 1.3 0 0 1 2.6 0V9M9.6 9V3.6a1.3 1.3 0 0 1 2.6 0V9M12.2 9V5a1.3 1.3 0 0 1 2.6 0v6.5c0 3.5-2 6-5 6-2.6 0-3.9-1.3-5-3.6L3.4 11a1.2 1.2 0 0 1 2-1.3L7 11.5",
  send: "M3.5 10h12M10.5 5l5 5-5 5",
  attach: "M14.5 9.5l-5 5a3.2 3.2 0 0 1-4.5-4.5l6-6a2.1 2.1 0 0 1 3 3l-6 6a1 1 0 0 1-1.5-1.5l5-5",
} as const satisfies Readonly<Record<string, string>>;
export type Icon = keyof typeof ICONS;
const POINTING: readonly Icon[] = ["forward", "back", "send", "menu", "undo"];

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
