/**
 * The desktop app (layer L8; docs/plans/phase-3b-desktop-app.md): screens that are web pages, the bridge that carries the
 * Service API to them, and the contract of the shell that shows them. The package's public entry point (D-481).
 */
export { APP_OPERATIONS, type AppOperation, type AppSettings, BRIDGE_MAJOR, BRIDGE_VERSION, type BridgeAnswer, type BridgeEvent, type BridgeOperation, type BridgePort, type Language, type Opened, type Place, SCREEN_OPERATIONS, type ScreenOperation, type ShownDraft } from "./bridge.js";
export { type ShellReport, shellConformance } from "./conformance.js";
export { TOKENS_FILE, type Tokens, readTokens, tokensCss } from "./design.js";
export { BridgeHost, type HostOptions, webAddress } from "./host.js";
export { WORDS_FOLDER, loadLanguages, readLanguage } from "./languages.js";
export { openApp } from "./open.js";
export { CONTENT_POLICY, PAGE_FILES, type PageFile, type ReadPage, START_PAGE, builtPages, ownHeaders, pageFile } from "./pages.js";
export { APP_LANGUAGE, APP_OPENS_ON, APP_PARAMETERS, APP_PROJECT_TRUST, APP_RECONNECT_SECONDS, APP_TEXT_SCALE, APP_THEME, APP_VIEW } from "./parameters.js";
export { type AppFiles, Settings, diskFiles } from "./settings.js";
export { SHELL_CONTRACT_VERSION, type Shell, type ShellWindow } from "./shell.js";
export { type WindowOptions, WindowShell } from "./window.js";
