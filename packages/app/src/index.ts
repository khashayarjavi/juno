/**
 * The desktop app (layer L8; docs/plans/phase-3b-desktop-app.md): screens that are web pages, the bridge that carries the
 * Service API to them, and the contract of the shell that shows them. The package's public entry point (D-481).
 */
export { type Approver, approvalIn } from "./approval.js";
export { APP_OPERATIONS, type AppOperation, type AppSettings, type ApprovalAnswer, type AskedApproval, BRIDGE_MAJOR, BRIDGE_VERSION, type BridgeAnswer, type BridgeEvent, type BridgeOperation, type BridgePort, type Language, type Opened, PACKAGE_KINDS, type PackageKind, type Place, SCREEN_OPERATIONS, type ScreenOperation, type ShownDraft, spoken } from "./bridge.js";
export type { ClaudeAccount } from "./claude.js";
export { type ShellReport, shellConformance } from "./conformance.js";
export { TOKENS_FILE, type Tokens, readTokens, tokensCss } from "./design.js";
export { BridgeHost, type HostOptions, webAddress } from "./host.js";
export { WORDS_FOLDER, loadLanguages, readLanguage } from "./languages.js";
export { type AppOptions, openApp } from "./open.js";
export { APPROVAL_PAGE, CONTENT_POLICY, PAGE_FILES, type PageFile, type ReadPage, START_PAGE, builtPages, ownHeaders, pageFile } from "./pages.js";
export { APP_APPROVAL_PAUSE_SECONDS, APP_LANGUAGE, APP_OPENS_ON, APP_PARAMETERS, APP_PROJECT_TRUST, APP_RECONNECT_SECONDS, APP_TEXT_SCALE, APP_THEME, APP_VIEW } from "./parameters.js";
export { type DesktopIo, runDesktop } from "./run.js";
export { type AppFiles, Settings, diskFiles } from "./settings.js";
export { SHELL_CONTRACT_VERSION, type FileKind, type Shell, type ShellPage, type ShellWindow } from "./shell.js";
export { OpenElsewhere, type WindowMenu, type WindowOptions, WindowShell, type WindowStood } from "./window.js";
