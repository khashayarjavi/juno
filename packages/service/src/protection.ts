import { type FoundConfinement, PROTECTION_LEVELS, type ProtectionLevel } from "../../platform/src/index.js";
import { type ProjectView, grantCommand } from "./records.js";

/**
 * How strongly this machine holds an AI's program, and what that changes for a project (layer L1; spec/architecture.md
 * §5.6; Phase 3A Increment 3A.4; D-689). The level is the platform's finding. A lower one never loosens what the kernel
 * decides: it makes JUNO ask more, or refuse.
 */
export type Protection = Pick<FoundConfinement, "level" | "how" | "why">;

const NAMES: Readonly<Record<ProtectionLevel, string>> = { strong: "Strong", medium: "Medium", basic: "Basic" };

/** Whether `level` holds less than `than`: the levels are listed from the strongest. */
const lower = (level: ProtectionLevel, than: ProtectionLevel): boolean => PROTECTION_LEVELS.indexOf(level) > PROTECTION_LEVELS.indexOf(than);

/** THE plain words of a level (D-413), shown before the operator signs a project's grant and in the app. */
export function protectionWords({ level, how, why }: Protection): string[] {
  return [
    `Protection: ${NAMES[level]}. Here ${how}.`,
    ...(why === null ? [] : [`It is not stronger because ${why}.`]),
    ...(level === "basic" ? ["So every command waits for your yes, unless your grant names it exactly, and this computer does not hold a command you allow: it can reach whatever you can, JUNO's own files among it. No tool server or plugin of others runs, and nothing runs while you are away."] : []),
  ];
}

/**
 * THE judgement of whether a project's session may run at the level this machine gives now (D-413): null, or why not. A
 * grant from before 3A.4 names no level; those were all approved on Linux, at Medium.
 */
export function protectionRefusal(project: Pick<ProjectView, "id" | "grant">, attended: boolean, now: Protection): string | null {
  if (now.level === "basic" && !attended) return "nothing runs unattended at protection level Basic: nothing but JUNO's own judgement would hold a command while you are away";
  const approved = project.grant === null ? now.level : project.grant.protection;
  if (!lower(now.level, approved)) return null;
  return `you approved ${project.id} at protection level ${NAMES[approved]}, and this machine now gives ${NAMES[now.level]}: ${now.why ?? now.how}. To go on at this level, approve the project again: ${grantCommand(`renew ${project.id}`)}`;
}
