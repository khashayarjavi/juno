/** The versions a part says it works with (Phase 2 Increment 2.6 item 3): `>=1.2.0 <2.0.0`, each bound a whole version, all of them to hold. */

const VERSION = String.raw`(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?`;
export const RANGE = new RegExp(`^(?:>=|<=|>|<|=)?${VERSION}(?: (?:>=|<=|>|<|=)?${VERSION}){0,9}$`);

type Read = { readonly numbers: readonly number[]; readonly early: readonly string[] };

function read(version: string): Read {
  const [plain = ""] = version.split("+");
  const dash = plain.indexOf("-");
  return { numbers: (dash === -1 ? plain : plain.slice(0, dash)).split(".").map(Number), early: dash === -1 ? [] : plain.slice(dash + 1).split(".") };
}

/** Semantic Versioning's order (semver.org 2.0.0 §11): negative when `a` comes first. */
function compare(a: Read, b: Read): number {
  for (const index of [0, 1, 2]) {
    const difference = (a.numbers[index] ?? 0) - (b.numbers[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (a.early.length === 0 || b.early.length === 0) return b.early.length - a.early.length;
  for (let index = 0; index < Math.max(a.early.length, b.early.length); index += 1) {
    const [one, other] = [a.early[index], b.early[index]];
    if (one === undefined || other === undefined) return one === undefined ? -1 : 1;
    if (one === other) continue;
    const [number, otherNumber] = [/^\d+$/.test(one), /^\d+$/.test(other)];
    if (number && otherNumber) return Number(one) - Number(other);
    if (number !== otherNumber) return number ? -1 : 1;
    return one < other ? -1 : 1;
  }
  return 0;
}

/** THE rule whether a version is in a range (D-413). An early version of 2.0.0 (`2.0.0-beta`) is not below 2.0.0 here: it is already the next one. */
export function inRange(version: string, range: string): boolean {
  const asked = read(version);
  return range.split(" ").every((bound) => {
    const [, sign = "=", named = ""] = /^(>=|<=|>|<|=)?(.*)$/.exec(bound) ?? [];
    const limit = read(named);
    const order = compare(asked, limit);
    if (sign === "<") return order < 0 && !(asked.early.length > 0 && limit.early.length === 0 && asked.numbers.join(".") === limit.numbers.join("."));
    return sign === ">=" ? order >= 0 : sign === "<=" ? order <= 0 : sign === ">" ? order > 0 : order === 0;
  });
}
