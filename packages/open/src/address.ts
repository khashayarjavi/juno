/**
 * THE judgement of a provider's address (D-413; D-777): where a key and his words may go. Https, and http only on this
 * computer itself. Every reader of an address asks here.
 */

/** Whether an address is this computer's own: no key and no word leaves it. */
export const isOwn = (url: URL): boolean => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

/** Why nothing is sent to an address, or null when it may be: no name or password in it, no query, and https but for this computer. */
export function addressRefusal(url: URL): string | null {
  if (!["https:", "http:"].includes(url.protocol)) return "it is not a web address (https://…)";
  if (url.username !== "" || url.password !== "") return "it has a name or a password in it";
  if (url.search !== "" || url.hash !== "") return "it has a question or a # part in it";
  return url.protocol === "http:" && !isOwn(url) ? "it is not an https address, so JUNO sends it nothing (plain http is only for this computer)" : null;
}
