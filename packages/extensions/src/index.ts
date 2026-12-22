/**
 * Extensions: packages and their store (layer L5; architecture §5.4, §7; Phase 2 Increment 2.1). An optional package:
 * the service loads it by name at run time, and runs without it. The package's public entry point (D-481).
 */
export { type PackageConformance, type PackageFixture, packZip, runPackageConformance } from "./conformance.js";
export { Extensions, type ExtensionsOptions } from "./control.js";
export { AGENT_FILE, AGENT_PROMPT_FILE, PROFILE_FILE } from "./definition.js";
export { type GitPrograms, SYSTEM_GIT, readAddress } from "./git.js";
export { hiddenCharacter } from "./hidden.js";
export { hostExtensions, runExtensionsCli } from "./host.js";
export { CONTRACTS, EXTENSION_POINTS, MANIFEST_FILES, Manifest, PACKAGE_CONTRACT_VERSION, SKILL_FILE, asksOf, manifestSchema, notYet } from "./manifest.js";
export type { SecretCheck } from "./package.js";
export { EXTENSIONS_FETCH_SECONDS, EXTENSIONS_MAX_AGENT_PROMPT_BYTES, EXTENSIONS_MAX_BYTES, EXTENSIONS_MAX_FILES, EXTENSIONS_MAX_FILE_BYTES, EXTENSIONS_MAX_SOURCE_BYTES, EXTENSIONS_PARAMETERS, EXTENSIONS_PROJECT_SKILLS, type PackageLimits, packageLimits } from "./parameters.js";
export { PackageRefusal } from "./refusal.js";
