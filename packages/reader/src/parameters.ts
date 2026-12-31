import { defineParameter } from "../../config/src/index.js";

/** The page reader's parameters (spec/architecture.md §5.2; D-798), declared once. */
const about = { scope: ["operator", "project", "agent", "session", "request"] as const, governance: "bounded" as const, hot: false, owner: "reader" };

export const READER_ON = defineParameter({ id: "web.reader.on", ...about, scope: ["operator"], governance: "free", type: "boolean", default: true, doc: "Whether an AI is offered JUNO's page reader, which runs a page's scripts before reading it. Off: only the plain web reading." });
export const READER_SECONDS = defineParameter({ id: "web.reader.seconds", ...about, type: "integer", range: { min: 1, max: 600 }, default: 30, unit: "seconds", doc: "How long the page reader may take for one page before JUNO ends it." });
export const READER_BYTES = defineParameter({ id: "web.reader.bytes", ...about, type: "integer", range: { min: 65536, max: 134217728 }, default: 16777216, unit: "bytes", doc: "The most the page reader may give back for one page, a screenshot and a PDF included." });
export const READER_MOST_PAGES = defineParameter({ id: "web.reader.most_pages", ...about, type: "integer", range: { min: 1, max: 100 }, default: 10, unit: "addresses", doc: "The most addresses one call of the page reader reads. They are read one after another." });
export const READER_PAUSE = defineParameter({ id: "web.reader.pause_ms", ...about, type: "integer", range: { min: 0, max: 60000 }, default: 1000, unit: "milliseconds", doc: "How long the page reader waits before it asks the same site again within one call." });
export const READER_CHARS = defineParameter({ id: "web.reader.chars", ...about, type: "integer", range: { min: 1000, max: 1000000 }, default: 30000, unit: "characters", doc: "The most of what the page reader found that a model is told at once; it can ask for the rest." });
export const READER_OTHER_SITES = defineParameter({ id: "web.reader.other_sites", ...about, governance: "free", type: "boolean", default: true, doc: "Whether a page read by the page reader may load its own parts (scripts, styles, data) from other public sites, as it does in any browser. Off: only from the site of the address, and many pages then show little." });

export const READER_PARAMETERS = Object.freeze([READER_ON, READER_SECONDS, READER_BYTES, READER_MOST_PAGES, READER_PAUSE, READER_CHARS, READER_OTHER_SITES]);
