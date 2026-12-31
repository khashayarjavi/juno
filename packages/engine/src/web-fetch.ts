import { lookup } from "node:dns";
import { request } from "node:https";
import { type BlockList, type LookupFunction, isIP } from "node:net";
import { OWN_NETWORKS } from "./door.js";

/** An address JUNO does not read, and why. */
export class PageRefused extends Error {
  override readonly name = "PageRefused";
}

/**
 * Reading a page of the internet from JUNO's own process (Phase 3A Increment 3A.9), once the kernel has allowed its
 * address. Over TLS alone, never an address of this machine or its own network whatever name leads there, and never on
 * to another address than the one that was judged: where a page leads on, the model is told, and asks for that one.
 */
export type Page = { readonly status: number; readonly type: string; readonly bytes: Buffer; /** The address it leads on to. */ readonly moved: string | null };
export type FetchPage = (url: string, limits: { readonly bytes: number; readonly seconds: number; readonly signal: AbortSignal }) => Promise<Page>;

/** `own`: the networks nothing is read from; `ca`: tests only, who signed the server. */
export const pageFetcher = (own: BlockList = OWN_NETWORKS, ca?: string): FetchPage => async (given, { bytes, seconds, signal }) => {
  const url = URL.parse(given);
  if (url?.protocol !== "https:") throw new PageRefused("the address must start with https://");
  const page = await once(url, own, bytes, AbortSignal.any([signal, AbortSignal.timeout(seconds * 1000)]), ca);
  return page.moved === null ? page : { ...page, moved: URL.parse(page.moved, url.href)?.href ?? null };
};

const NEARER = "that name leads to an address of this computer or its own network, which JUNO does not read for an AI";
const isOwn = (own: BlockList, address: string): boolean => own.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");

const once = (url: URL, own: BlockList, most: number, signal: AbortSignal, ca?: string): Promise<Page> =>
  new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const nearer = (): PageRefused => new PageRefused(NEARER);
    if (isIP(host) !== 0 && isOwn(own, host)) return reject(nearer());
    // The line goes to one of the addresses this answers with and to no other, so a name cannot lead elsewhere a moment later.
    const judged: LookupFunction = (name, asked, answer) => {
      lookup(name, { ...asked, all: true }, (error, found) => {
        const [first] = found ?? [];
        if (error !== null || first === undefined) answer(error ?? new Error(`${name} has no address`), "", 0);
        else if (found.some(({ address }) => isOwn(own, address))) answer(nearer(), "", 0);
        else if (asked.all === true) answer(null, found);
        else answer(null, first.address, first.family);
      });
    };
    const options = { method: "GET", signal, agent: false, lookup: judged, headers: { accept: "text/html, text/plain, application/json;q=0.9, */*;q=0.1", "accept-encoding": "identity", "user-agent": "JUNO" }, ...(ca === undefined ? {} : { ca }) };
    const call = request(url, options, (answer) => {
      const status = answer.statusCode ?? 0;
      const to = status >= 300 && status < 400 ? (answer.headers.location ?? null) : null;
      const pieces: Buffer[] = [];
      let length = 0;
      const done = (): void => resolve({ status, type: answer.headers["content-type"] ?? "", bytes: Buffer.concat(pieces).subarray(0, most), moved: to });
      answer.on("data", (piece: Buffer) => {
        pieces.push(piece);
        length += piece.length;
        if (length < most) return;
        done();
        answer.destroy();
      });
      answer.on("end", done);
      answer.on("error", reject);
    });
    call.on("error", reject);
    // A server that goes on in another protocol gives no answer and no error: the line only closes.
    call.on("close", () => reject(new Error("the server closed the line without an answer")));
    call.end();
  });
