/**
 * Extensions: packages and their store (layer L5; architecture §5.4, §7; Phase 2 Increment 2.1). An optional package:
 * the service loads it by name at run time, and runs without it. The package's public entry point (D-481).
 */
export { type PackageConformance, type PackageFixture, runPackageConformance } from "./conformance.js";
export { packZip } from "./zip-made.js";
export { Extensions, type ExtensionsOptions } from "./control.js";
export { AGENT_FILE, AGENT_PROMPT_FILE, PLUGIN_FILE, PROFILE_FILE, SERVER_FILE } from "./definition.js";
export { type GitPrograms, SYSTEM_GIT, readAddress } from "./git.js";
export { hiddenCharacter } from "./hidden.js";
export { hostExtensions, runExtensionsCli } from "./host.js";
export { CONTRACTS, EXTENSION_POINTS, MANIFEST_FILES, Manifest, PACKAGE_CONTRACT_VERSION, SKILL_FILE, asksOf, groupedAsks, manifestSchema, notYet } from "./manifest.js";
export type { SecretCheck } from "./package.js";
export { EXTENSIONS_FETCH_SECONDS, EXTENSIONS_MAX_AGENT_PROMPT_BYTES, EXTENSIONS_MAX_BYTES, EXTENSIONS_MAX_FILES, EXTENSIONS_MAX_FILE_BYTES, EXTENSIONS_MAX_SOURCE_BYTES, EXTENSIONS_PARAMETERS, EXTENSIONS_PLUGIN_ANSWER_MS, EXTENSIONS_PLUGIN_MAX_ANSWER_BYTES, EXTENSIONS_PLUGIN_ORDER, EXTENSIONS_PLUGIN_START_SECONDS, EXTENSIONS_PROJECT_SKILLS, EXTENSIONS_SERVER_CALL_SECONDS, EXTENSIONS_SERVER_MAX_ANSWER_BYTES, EXTENSIONS_SERVER_MAX_TOOLS, EXTENSIONS_SERVER_START_SECONDS, type PackageLimits, packageLimits } from "./parameters.js";
export { PLUGIN_CONTRACT_VERSION, type PluginBounds, type PluginHost, connectPlugin } from "./plugin.js";
export { PackageRefusal } from "./refusal.js";
export { HttpTransport, type RemoteCall } from "./mcp/http.js";
export { ServerKeys } from "./mcp/keys.js";
export { MCP_OLDER_VERSIONS, MCP_VERSION, McpClient, ServerProblem } from "./mcp/protocol.js";
export { type LocalHost, type LocalPrograms } from "./programs.js";
export { type ServerHost, connectServer, proposedClass } from "./mcp/servers.js";
export { LATER, SYSTEM_FILE, SystemFile } from "./system.js";
export { StdioTransport } from "./mcp/stdio.js";
