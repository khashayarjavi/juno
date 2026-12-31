// The runner package's public test-support entry point (spec/architecture.md §5.3, DECISIONS.md D-481). Another
// package's test imports this package's test support only through this file (lint rule `juno/module-boundary`).
export { type Harness, SHELL_RUN_FILE, grant, harness, request, standInAdapter, turn, writeWork } from "./helpers.js";
export { HostingWorld, type RealAccounts, realAccounts, realMachine } from "./engine-hosting.js";
export { type AcceptanceEngine, type AcceptanceRan, type AcceptanceStep, EXTRA_COMMAND, EXTRA_LEVEL, decisions, ok, runAcceptance, signProject } from "./acceptance.js";
export { runDeleteAcceptance } from "./delete-acceptance.js";
export { runBasicAcceptance } from "./basic-acceptance.js";
export { runInstallAcceptance } from "./install-acceptance.js";
export { runConversationAcceptance, runHeardAcceptance } from "./conversation-acceptance.js";
export { runHeldAcceptance } from "./held-acceptance.js";
export { runAgentAcceptance } from "./agent-acceptance.js";
export { PlainLauncher, type ToolEngine, runToolAcceptance } from "./tool-acceptance.js";
export { runPluginAcceptance } from "./plugin-acceptance.js";
export { handbook, runSystemAcceptance } from "./system-acceptance.js";
export { runPhase2Acceptance } from "./phase-2-acceptance.js";
export { runStopAcceptance } from "./stop-acceptance.js";
export { type Repository, REPOSITORIES, runAnchorAcceptance } from "./anchor-acceptance.js";
export { runAttackAcceptance } from "./attack-acceptance.js";
export { runSteeringAcceptance } from "./steering-acceptance.js";
export { type SkillEngine, runSkillAcceptance } from "./skill-acceptance.js";
export { claudePackages } from "../src/own-claude.js";
export { witnessed } from "./witness.js";
