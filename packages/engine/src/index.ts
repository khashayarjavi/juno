/**
 * Engines (layer L2; spec/architecture.md §4): the Engine contract, its conformance suite and the engine registry
 * (Phase 0 Increment 0.3; D-489 to D-491). The package's public entry point (D-481).
 */
export { type ScriptedTool, ScriptedToolClient } from "./scripted-tools.js";
export {
  ENGINE_CONTRACT_VERSION,
  ENGINE_STATES,
  type Engine,
  type EngineDescription,
  EngineError,
  NeedsNewRun,
  type EngineEvent,
  type ToolCallInput,
  type EngineOutcome,
  type EngineSession,
  type EngineSessionSpec,
  type EngineState,
  type EngineUsage,
  KERNEL_DECISIONS,
  type KernelDecision,
  contractMajor,
  kernelDecisionOf,
} from "./contract.js";
export {
  CONFORMANCE_PROPERTIES,
  type ConformanceProperty,
  type ConformanceReport,
  type ConformanceSubject,
  type ConformanceWorld,
  type PropertyResult,
  type ScriptedCall,
  type ScriptedTurn,
  type TraceEvent,
  type WorldSetup,
  issuedReport,
  runConformance,
} from "./conformance.js";
export { TURN_FAILURES_FILE, type TurnError, turnFailure } from "./turn-failure.js";
export { EngineRegistry, type Registration } from "./registry.js";
export { type AgentLaunch, type AgentLauncher, type AgentProcess, IsolationError, LaunchedProcess, agentAccountLauncher, isolationRefusal, processUids } from "./agent-account.js";
export { RESERVED_VARIABLES as AGENT_RESERVED_VARIABLES, accountHome, parseConfig as parseLauncherConfig, readConfigFile as readLauncherConfig, serve as serveLauncher } from "./agent-launcher.mjs";
export type { LauncherConfig } from "./agent-launcher.mjs";
export { RecordingLauncher, StandInProcess } from "./recording-launcher.js";
