// The mediated package's public entry point (spec/architecture.md §5.3, DECISIONS.md D-481): the guest modes (the hook
// service, the MCP gateway), the console and the phone relay, as other packages use them. Another package imports this
// package only through this file (lint rule `juno/module-boundary`). The programs `juno-hook.ts` and `juno-mcp.ts` are
// run, never imported, so nothing of theirs is here.
export { parseCommand, renderAnswer, runConsoleCli, systemConsoleIo } from "./console-cli.js";
export { ConsoleService, type HostedOwnLoop } from "./console-service.js";
export { type FilesystemIo, caseFoldingRefusals, systemFilesystemIo } from "./filesystem.js";
export { runGatewayCli } from "./gateway-cli.js";
export { GatewayService } from "./gateway-service.js";
export { StdioUpstream } from "./gateway-stdio.js";
export { MCP_REVISION, McpGateway, type Upstream } from "./gateway.js";
export { HookAdmissionService } from "./hook-admission.js";
export { runHookClient } from "./hook-client.js";
export { type HookServeIo, type HostedEngines, runHookAdmitCli, runHookServeCli, scratchLayers, serviceRegistry, systemHookServeIo } from "./hook-serve.js";
export { CONFORMANCE_MARKER, CONFORMANCE_PRINCIPAL, CONFORMANCE_T0, ConformanceKernel, type ScratchLayer, type ScratchLayers, scratchFolders, standInBoxes, traceDecision } from "./conformance-kernel.js";
export { HookService } from "./hook-service.js";
export { REAL_TASK_FILE, type RealTaskOptions, ownText, runRealTask } from "./real-task.js";
export { ASKER_GONE, type HostedConversation, HostedCalls, type HostedJudge, sameCall, settledInput, unclearPath } from "./hosted-calls.js";
export { runHookInstallCli } from "./install.js";
export { relay } from "./mcp-shim.js";
export { type ToolDoorOptions, ToolDoorService } from "./tool-door.js";
export { PhoneService } from "./phone-service.js";
export { runTelegramRelayCli } from "./relay-link.js";
export { hookEngineEvents } from "./engine-events.js";
export { judgedCommand } from "./rebuild.js";
export { type PatchOperation, readPatch } from "./patch.js";
export { CLAUDE_CODE_TOOLS, COMMAND_TOOLS, FIXED_BARRED_PROGRAMS, FIXED_COMMAND_CAPABILITY, FixedProgram, type HookDecision, MediatedSessions, PathMap, SUPPORTED_TOOLS, SessionRequest, fixedCommandRefusal, fixedProgramRefusals, withinTools } from "./session.js";
export { type EngineBox, type EngineBoxes, type EngineHostContext, type EngineHostModule, type HostedEngine, type ModelsFile, type SignInContext } from "./engine-host.js";
export { systemProxy } from "./system-proxy.js";
export { runMachineProgram, runProgramWithInput, startMachineProgram, type ProgramResult } from "./machine-programs.js";
