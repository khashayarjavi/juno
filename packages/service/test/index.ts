/**
 * The service package's public test-support entry point (D-481): the scripted engine other packages' tests (the TUI's
 * snapshot tests, Phase 1 Increment 1.5 item 5) run a real service against (D-002).
 */
export { ScriptEngine, scriptModels, scriptRegistry } from "./script-engine.js";
