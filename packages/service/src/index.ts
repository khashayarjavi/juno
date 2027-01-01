/**
 * The service (layers L0 and L6; spec/architecture.md §3, §8): the Service API v1 over the control socket, and the
 * session manager behind it (Phase 1 Increment 1.2; D-514 to D-517). The package's public entry point (D-481).
 */
export { CHALLENGE_TIMEOUT_MS, type ChallengeTimer, answersChallenge, nothingAnswers, readChallengeFile, realChallengeTimer, removeChallenge, writeChallenge } from "./challenge.js";
export { AgentDefinition, AgentTool, type AgentView, type LoadedAgent, type LoadedProfile, ParameterValues, type ProfileView, SessionAgent, SessionProfile } from "./agents.js";
export { APPROVAL_METHODS, type ApprovalMethod, approvalWords, approvedWith, currentApproval } from "./approval.js";
export { type ConversationJournal, type ServiceJournal, ServiceJournalError, layerJournal } from "./journal.js";
export { API_LAYERS, type ApiLayer, type ChangeKeeper, type ChangeView, type DraftAnswer, type UndoView, ERROR_CODES, type ErrorCode, type ManagerOptions, SERVICE_PROMPTS_FILE, ServiceError, SessionManager, type SessionBrief, type SessionSettings, type ServerView, type SkillView, type ToolLook, type Watcher, describeParameter } from "./manager.js";
export type { ProjectServerView, ProjectServers, ServedProject } from "./project-servers.js";
export { APPROVAL_METHOD, PROJECT_DRAFT_MINUTES, PROJECT_GRANT_DAYS, PROJECT_GRANT_WARN_DAYS, PROJECT_SERVER_HOSTS, PROJECT_SERVER_LINES, PROJECT_SERVER_SCRIPT, PROJECT_SERVER_START_SECONDS, SERVICE_API_MAX_REQUEST_BYTES, SERVICE_DOCUMENTS_BYTES_PER_TOKEN, SERVICE_DOCUMENTS_WORKING_TOKENS, SERVICE_EVENT_INPUT_BYTES, SERVICE_HANDOFF_SUMMARY_BYTES, SERVICE_HISTORY_PAGE, SERVICE_INTERNET_SENSITIVITY, SERVICE_PARAMETERS, SERVICE_PLUGINS_MAX_FAILURES, SERVICE_PLUGINS_SENSITIVITY, SERVICE_RUN_MINUTES, SERVICE_RUN_TOOL_CALLS, SERVICE_SKILLS_LIST_BYTES, SERVICE_SKILLS_SENSITIVITY, SERVICE_TOOLS_CALL_MINUTES, SERVICE_TOOLS_SENSITIVITY, SERVICE_VIEW_DIFF_LINES, SERVICE_VIEW_PARTIAL_MS, SERVICE_VIEW_TITLE_CHARACTERS } from "./parameters.js";
export { type Continuation, EXTENSIONS_RECORD, type GrantStatus, ID, PACKAGE_HASH, type ProjectAccess, type ProjectGrant, grantStatus, INDEX_RECORD, LIVE_STATES, holdsRun, type NoteEntry, type ParkOffer, type ProjectView, SESSION_RECORD_PREFIX, SESSION_STATES, ServiceNote, type SessionState, type SessionView, continuation, parkOffer, projectAt, projectsOf, sessionRecord, sessionSensitivity, sessionView, sessionsOf, wants, grantCommand } from "./records.js";
export { API_PRINCIPAL, type Operation, SERVICE_API_VERSION, SERVICE_OPERATIONS, ServiceApiServer, type ServiceApiOptions, type ServiceClient, connectService } from "./server.js";
export { type Protection, protectionRefusal, protectionWords } from "./protection.js";
export { GRANT_PRINCIPAL, SHIPPED_TRUST_LEVELS, TRUST_SCHEMA_VERSION, type TrustAccess, type TrustLevel, TrustLevelError, accessHash, accessMatches, accessOf, draftGrant, grantPlainWords, loadTrustLevels, onThisSystem, type ParkFix, parkFix, parkRemedy, readTrustLevels, type RunValues, runRequest, sessionAccess } from "./trust.js";
export type { EngineTasks, TaskReport } from "./tasks.js";
export { freeProjectName, projectNameOf } from "./project-name.js";
export { STEP_STATES, type StepState, CALLED, type DiffLine, type DiffView, type EntryView, SCREENS, type Screen, entryView, screenLines, toolDiff, toolTarget } from "./view.js";
export type { CustomProvider, ProviderControl, ProviderOffer, ProviderView } from "./providers.js";
export { type SkillList, type SkillReading, skillFile, skillList } from "./skills.js";
export { type ExtensionControl, type FolderReading, type Found, type FoundSkill, type InstallFrom, type InstallResult, type LoadedDocument, type LoadedPackage, PACKAGE_KINDS, PACKAGE_SOURCES, type ProjectFolder, type PackageChanges, type PackageKind, type PackageSource, type PackageView } from "./extensions.js";
export { type DoorTools, type OfferedTool, type OpenDoor, type ToolDoors, ToolRuns } from "./tool-runs.js";
export { type JudgedCall, type PluginLimits, PluginRuns } from "./plugin-runs.js";
export { type LoadedPlugin, PLUGIN_ANSWERS, PLUGIN_POINTS, type PluginAnswers, type PluginConnection, PluginDefinition, type PluginPoint, type PluginQuestions, RESTRICT_POINT } from "./plugins.js";
export { ApprovedTool, CLASS_EFFECT, CLASS_WORDS, DOOR_TOOL_PREFIX, type LoadedServer, RunTool, type ServerOrigin, serverIdentity, ServerDefinition, DeclaredHost, holdWords, type ProgramHold, type ServerTool, TOOL_CLASSES, TOOL_DOOR, type ToolAnswer, type ToolClass, type ToolConnection, ToolsApproval, approvedTools, isApproved, offeredName, runTool, serverWords, shownInput, toolCapability } from "./tools.js";
export { transcript } from "./transcript.js";
export { type AttachedFile, AttachmentRefusal, Attachments } from "./attachments.js";
export { ATTACH_FILE_BYTES, ATTACH_MOST, ATTACH_PICTURE_BYTES, ATTACH_READ_SECONDS, ATTACH_TEXT_BYTES } from "./parameters.js";
export { filesSent, SentFile } from "./records.js";
