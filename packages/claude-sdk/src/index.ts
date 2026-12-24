/**
 * Engine `claude-sdk` (layer L2; spec/architecture.md §4.2; Phase 0 Increment 0.4, Spike A; D-495 to D-497): Claude
 * through the Claude Agent SDK on the operator's plan, every tool call judged by JUNO's kernel. The package's public
 * entry point (D-481). An optional module: removing this package and its configuration leaves the core whole.
 */
export { API_KEY_VARIABLES, CLAUDE_SDK_DISABLED_TOOLS, CLAUDE_SDK_ENGINE_VERSION, CLAUDE_SDK_PROMPTS_FILE, CLAUDE_SDK_PROVIDER, ClaudeSdkEngine, COMMAND_TOOL, type ClaudeSdkEngineOptions, type ClaudeSdkKernel } from "./engine.js";
export { CLAUDE_SDK_API_KEY_ALLOWED, CLAUDE_SDK_EFFORT, CLAUDE_SDK_MAX_TURNS, CLAUDE_SDK_MODEL, CLAUDE_SDK_PARAMETERS, CLAUDE_SDK_THINKING } from "./parameters.js";
export { type ClaudeSdk, ClaudeSdkLoadError, type PreToolUseOutput, type SdkCanUseTool, type SdkContentBlock, type SdkEffort, type SdkHookCallback, type SdkHookMatcher, type SdkMessage, type SdkOptions, type SdkPermission, type SdkQuery, type SdkSpawnOptions, type SdkSpawnedProcess, type SdkUsage, loadClaudeSdk } from "./sdk.js";
export { ClaudeSdkWorld, type WorldOptions as ClaudeSdkWorldOptions, claudeSdkParameters, claudeSdkSubject } from "./conformance.js";
export { type FakeCall, FakeClaudeSdk, type FakeTurn } from "./scripted-sdk.js";
export { ClaudeSdkHostSettings, ENGINE_PARAMETERS, hostEngine, signIn, signedIn } from "./host.js";
