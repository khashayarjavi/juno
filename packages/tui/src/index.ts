/**
 * The terminal app `juno` (layer L8; Phase 1 Increment 1.5; D-535, D-536): a thin client of the Service API. An optional
 * module (architecture §5.3): the `juno` command loads it by name, and the core builds and passes its tests without it.
 * The package's public entry point (D-481).
 */
export { SHIPPED_TUI_CONFIG, TUI_ACTIONS, TuiConfig, TuiConfigError, type TuiAction, fill, loadTuiConfig, readTuiConfig } from "./config.js";
export { Painter } from "./render.js";
export { TerminalApp, type TuiIo, type WindowsResult, runTui } from "./app.js";
