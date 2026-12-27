import { type ZipEntry, openZip } from "./zip.js";

/**
 * The text of a Word or an Excel file (D-783): each is a zip file of XML. JUNO reads the words and the cells, nothing
 * else: no macro runs, no link is followed, and no part unpacks past `room` bytes in all.
 */

export class UnreadableFile extends Error {
  override readonly name = "UnreadableFile";
}

const NAMED: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g, (whole, name: string) => {
    if (!name.startsWith("#")) return NAMED[name] ?? whole;
    const code = name.startsWith("#x") ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** The tags and texts of a part, in order. Linear in its length. */
const pieces = (xml: string): Iterable<RegExpMatchArray> => xml.matchAll(/<[^<>]*>|[^<]+/g);
const tagName = (tag: string): string => /^<\/?([^\s/>]+)/.exec(tag)?.[1] ?? "";
const attribute = (tag: string, name: string): string | null => {
  const found = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  return found === undefined ? null : plain(found);
};

type Parts = (path: string) => Promise<string | null>;

async function opened<T>(file: string, maxBytes: number, room: number, read: (part: Parts, entries: readonly ZipEntry[]) => Promise<T>): Promise<T> {
  const zip = openZip(file, maxBytes, "it is larger than a file may be");
  let left = room;
  try {
    return await read(async (path) => {
      const entry = zip.entries.find((each) => each.path === path && each.kind === "file");
      if (entry === undefined) return null;
      left -= entry.size;
      if (left < 0) throw new UnreadableFile("it unpacks to far more than a document holds");
      const [bytes] = await zip.read([entry]);
      return bytes?.toString("utf8") ?? null;
    }, zip.entries);
  } finally {
    zip.close();
  }
}

/** A Word file's paragraphs, a table's row on one line with its cells apart. */
export function wordText(file: string, maxBytes: number, room: number): Promise<string> {
  return opened(file, maxBytes, room, async (part) => {
    const xml = await part("word/document.xml");
    if (xml === null) throw new UnreadableFile("it is not a Word file (.docx)");
    let out = "";
    let inText = false;
    for (const [piece] of pieces(xml)) {
      if (!piece.startsWith("<")) {
        if (inText) out += plain(piece);
        continue;
      }
      const name = tagName(piece);
      if (name === "w:t") inText = !piece.startsWith("</") && !piece.endsWith("/>");
      else if (name === "w:tab") out += "\t";
      else if (name === "w:br" || name === "w:cr") out += "\n";
      else if (piece === "</w:p>") out += "\n";
      else if (piece === "</w:tc>") out = `${out.replace(/\n$/, "")}\t`;
      else if (piece === "</w:tr>") out = `${out.replace(/\t$/, "")}\n`;
    }
    return out.trim();
  });
}

/** An Excel file's sheets, a row on one line with its cells apart, each line begun by the row's number. */
export function excelText(file: string, maxBytes: number, room: number): Promise<string> {
  return opened(file, maxBytes, room, async (part) => {
    const book = await part("xl/workbook.xml");
    const links = await part("xl/_rels/workbook.xml.rels");
    if (book === null || links === null) throw new UnreadableFile("it is not an Excel file (.xlsx)");
    const targets = new Map<string, string>();
    for (const [piece] of pieces(links)) if (tagName(piece) === "Relationship") targets.set(attribute(piece, "Id") ?? "", attribute(piece, "Target") ?? "");
    const shared: string[] = [];
    let held = "";
    let inText = false;
    for (const [piece] of pieces((await part("xl/sharedStrings.xml")) ?? "")) {
      if (!piece.startsWith("<")) {
        if (inText) held += plain(piece);
      } else if (tagName(piece) === "t") inText = !piece.startsWith("</") && !piece.endsWith("/>");
      else if (piece === "</si>") {
        shared.push(held);
        held = "";
      }
    }
    const sheets: string[] = [];
    for (const [piece] of pieces(book)) {
      if (tagName(piece) !== "sheet" || piece.startsWith("</")) continue;
      const target = targets.get(attribute(piece, "r:id") ?? "") ?? "";
      const xml = await part(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
      if (xml !== null) sheets.push(`Sheet: ${attribute(piece, "name") ?? ""}\n${rowsOf(xml, shared)}`);
    }
    return sheets.join("\n\n").trim();
  });
}

function rowsOf(xml: string, shared: readonly string[]): string {
  const rows: string[] = [];
  let cells: string[] = [];
  let row = "";
  let column = 0;
  let type = "";
  let value = "";
  let formula = "";
  let reading: "value" | "formula" | null = null;
  for (const [piece] of pieces(xml)) {
    if (!piece.startsWith("<")) {
      if (reading === "value") value += plain(piece);
      else if (reading === "formula") formula += plain(piece);
      continue;
    }
    const name = tagName(piece);
    const closes = piece.startsWith("</");
    const alone = piece.endsWith("/>");
    if (name === "row" && !closes) row = attribute(piece, "r") ?? "";
    else if (name === "c" && !closes) {
      type = attribute(piece, "t") ?? "";
      column = columnOf(attribute(piece, "r")) ?? cells.length;
      value = "";
      formula = "";
    } else if (name === "v" || name === "t") reading = closes || alone ? null : "value";
    else if (name === "f") reading = closes || alone ? null : "formula";
    else if (piece === "</c>") {
      const said = type === "s" ? (shared[Number(value)] ?? "") : type === "b" ? (value === "1" ? "TRUE" : "FALSE") : value;
      while (cells.length < column) cells.push("");
      cells[column] = said === "" && formula !== "" ? `=${formula}` : said;
    } else if (piece === "</row>") {
      if (cells.some((cell) => cell !== "")) rows.push(`${row}\t${cells.join("\t")}`);
      cells = [];
    }
  }
  return rows.join("\n");
}

/** The place of a cell in its row, from its name (`C3` is the third); null when it has none. */
function columnOf(cell: string | null): number | null {
  const letters = /^[A-Z]{1,3}/.exec(cell ?? "")?.[0];
  return letters === undefined ? null : Array.from(letters).reduce((at, letter) => at * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}
