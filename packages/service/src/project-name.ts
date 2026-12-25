/** THE name of a project from its folder's name (D-413): lower-case letters, digits and -, starting with a letter, on either system. */
export function projectNameOf(folder: string): string {
  const name = (folder.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return /^[a-z]/.test(name) ? name : `p-${name || "project"}`.slice(0, 60);
}

/** THE name a new project gets (D-413): the one wanted, with a number after it where a project has it already. */
export function freeProjectName(wanted: string, taken: readonly string[]): string {
  let name = wanted;
  for (let next = 2; taken.includes(name); next += 1) name = `${wanted}-${String(next)}`;
  return name;
}
