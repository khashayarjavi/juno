/**
 * Engines (layer L2; spec/architecture.md §4): the Engine contract, its conformance suite and the engine registry
 * (Phase 0 Increment 0.3; D-489 to D-491). The package's public entry point (D-481).
 */
export { type ScriptedTool, ScriptedToolClient } from "./scripted-tools.js";
export {
  ENGINE_CONTRACT_VERSION,
  ENGINE_STATES,
  HELD_ANSWERS,
  type HeldAnswer,
  type ParkTarget,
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
  type GivenFile,
  destinationOf,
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
export { TURN_FAILURES_FILE, type TurnError, failureKind, turnFailure, withoutSecrets } from "./turn-failure.js";
export { EngineRegistry, type Proving, type Registration } from "./registry.js";
export { type AgentLaunch, type AgentLauncher, type AgentProcess, IsolationError, LaunchedProcess, agentAccountLauncher, isolationRefusal, processUids } from "../../platform/src/index.js";
export { AGENT_RESERVED_VARIABLES, accountHome, parseLauncherConfig, readLauncherConfig, serveLauncher } from "../../platform/src/index.js";
export type { LauncherConfig } from "../../platform/src/index.js";
export { Door, OWN_NETWORKS, type DoorOptions } from "./door.js";
export { RecordingLauncher, StandInProcess } from "./recording-launcher.js";
export { type FetchPage, type Page, PageRefused, pageFetcher } from "./web-fetch.js";
export { type PageReader, type ReaderDone, type ReaderHands, type ReaderTool, readerServer } from "./reader.js";
