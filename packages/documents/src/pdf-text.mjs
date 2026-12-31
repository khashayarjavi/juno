/**
 * Reads the text of one PDF in a program of its own (D-783): the file is somebody else's, so it is read with a deadline
 * and a memory limit, apart from the service. Plain JavaScript, so node runs it as it stands. It takes the file and the
 * most pages as its two words, and prints one line of JSON.
 */
import { readFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import console from "node:console";

const [file, most] = process.argv.slice(2);
// The reading library says its warnings on standard output, which holds the answer alone.
for (const each of ["log", "info", "warn", "debug", "error"]) console[each] = () => undefined;
let answer;
try {
  const { getDocumentProxy, extractText } = await import(new URL("../parts/node_modules/unpdf/dist/index.mjs", import.meta.url).href);
  const pdf = await getDocumentProxy(new Uint8Array(readFileSync(file)), { isEvalSupported: false });
  const { text } = await extractText(pdf, { mergePages: false });
  answer = { pages: text.slice(0, Number(most)), total: text.length };
} catch (error) {
  answer = { failed: error instanceof Error ? error.message : String(error), name: error instanceof Error ? error.name : "" };
}
process.stdout.write(JSON.stringify(answer));
