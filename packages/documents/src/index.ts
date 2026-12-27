/**
 * The files he attaches (layer L4; D-783): what a file is, the text in it, the words it is given to a model in, and THE
 * reader of a zip file. The package's public entry point (D-481).
 */
export { type Givable, type GivenTo, type Media, givenAs } from "./give.js";
export { FILE_KINDS, type FileKind, type ReadFile, type ReadLimits, UnreadableFile, readAttached } from "./read.js";
export { readingOrder } from "./visual.js";
export { DOCUMENT_PROMPTS_FILE, framedText, notGivenWords, shownWords, whyNotGiven } from "./words.js";
export { type OpenedZip, type ZipEntry, ZipRefusal, openZip } from "./zip.js";
