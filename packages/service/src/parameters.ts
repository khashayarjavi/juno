import { defineParameter } from "../../config/src/index.js";
import { SENSITIVITY_LEVELS } from "../../contracts/src/index.js";

/**
 * The Service API's parameters (spec/architecture.md §5.2; Phase 1 Increment 1.2; D-515), declared once and read only
 * through the service's effective parameters.
 */

/** The longest request line a client may send; a longer one ends its connection (a bound on the service's memory). */
export const SERVICE_API_MAX_REQUEST_BYTES = defineParameter({
  id: "service.api.max_request_bytes",
  type: "integer",
  range: { min: 4_096, max: 16_777_216 },
  default: 1_048_576,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The longest single request a Service API client may send before the service ends its connection.",
});

/** The most entries one history read answers; a client asks for the next page from where the last one ended. */
export const SERVICE_HISTORY_PAGE = defineParameter({
  id: "service.api.history_page",
  type: "integer",
  range: { min: 1, max: 10_000 },
  default: 500,
  unit: "entries",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The most entries of a session's history the Service API answers in one read.",
});

/** How long a project's grant lasts when the operator signs it (Phase 1 Increment 1.3 item 3; D-523). */
export const PROJECT_GRANT_DAYS = defineParameter({
  id: "project.grant.days",
  type: "integer",
  range: { min: 1, max: 365 },
  default: 30,
  unit: "days",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "How many days a project's grant lasts from the moment the operator signs it.",
});

/**
 * How long a drafted grant waits for the operator's signature (Increment 1.11 item 1; D-568): a signature handed back
 * later is refused, and he drafts again, so a draft shown long ago is never signed blind.
 */
export const PROJECT_DRAFT_MINUTES = defineParameter({
  id: "project.draft.minutes",
  type: "integer",
  range: { min: 1, max: 120 },
  default: 10,
  unit: "minutes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "How many minutes a drafted project grant waits for the operator's signature before a signature for it is refused.",
});

/** How many days before a project's grant expires JUNO starts warning and offering the renewal (item 3; D-523). */
export const PROJECT_GRANT_WARN_DAYS = defineParameter({
  id: "project.grant.warn_days",
  type: "integer",
  range: { min: 0, max: 60 },
  default: 3,
  unit: "days",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "How many days before a project's grant expires JUNO warns the operator and offers the one-step renewal.",
});

/**
 * The most bytes of a tool call's proposed input the service journals with its event (Phase 1 Increment 1.5; D-534): a
 * larger input is journalled without its fields, marked so, and shown without its diff.
 */
export const SERVICE_EVENT_INPUT_BYTES = defineParameter({
  id: "service.event.input_bytes",
  type: "integer",
  range: { min: 0, max: 4_194_304 },
  default: 262_144,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The most bytes of a tool call's proposed input the service keeps in the journal so that surfaces can show its diff.",
});

/** The most lines of a file's diff the service puts in one tool call's view (Phase 1 Increment 1.5; D-534). */
export const SERVICE_VIEW_DIFF_LINES = defineParameter({
  id: "service.view.diff_lines",
  type: "integer",
  range: { min: 0, max: 100_000 },
  default: 60,
  unit: "lines",
  scope: ["operator", "project", "session"],
  governance: "free",
  hot: true,
  owner: "service",
  doc: "The most lines of a file change's diff shown with one tool call; the rest is counted, not shown.",
});

/** The longest title a list shows for a session (D-1003). */
export const SERVICE_VIEW_TITLE_CHARACTERS = defineParameter({
  id: "service.view.title_characters",
  type: "integer",
  range: { min: 10, max: 1_000 },
  default: 80,
  unit: "characters",
  scope: ["operator"],
  governance: "free",
  hot: true,
  owner: "service",
  doc: "The longest title JUNO gives a conversation in a list; the title is the start of the first message.",
});

/**
 * The most bytes of a session's transcript summary handed to the session that continues it on another engine (Phase 1
 * Increment 1.6 item 2; D-544): the newest lines are kept, the oldest left out first.
 */
export const SERVICE_HANDOFF_SUMMARY_BYTES = defineParameter({
  id: "service.handoff.summary_bytes",
  type: "integer",
  range: { min: 0, max: 1_048_576 },
  default: 262_144,
  unit: "bytes",
  scope: ["operator", "project", "session"],
  governance: "free",
  hot: true,
  owner: "service",
  doc: "The most bytes of a conversation that a model which has not heard it is given, after a switch or where its own record of it is gone; the newest are kept.",
});

/** The same, as a part of what the model takes (D-766): the smaller of the two counts. */
export const SERVICE_HANDOFF_CONTEXT_PERCENT = defineParameter({
  id: "service.handoff.context_percent",
  type: "integer",
  range: { min: 0, max: 80 },
  default: 40,
  unit: "percent",
  scope: ["operator", "project", "session"],
  governance: "free",
  hot: true,
  owner: "service",
  doc: "How much of what a model takes at once a conversation it has not heard may fill, in percent; the rest stays for the work.",
});

/**
 * How long one run of a session may last before the kernel ends it (its time to live and its wall-clock budget; Phase 1
 * Increment 1.8, D-550): each run of an engine is admitted for this long, and the next input starts a new run.
 */
export const SERVICE_RUN_MINUTES = defineParameter({
  id: "service.run.minutes",
  type: "integer",
  range: { min: 1, max: 1_440 },
  default: 480,
  unit: "minutes",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "service",
  doc: "How many minutes one run of a session may last before JUNO's kernel ends it; the next message starts a new run.",
});

/** The most tool calls one run of a session may make (its budget; Phase 1 Increment 1.8, D-550). */
export const SERVICE_RUN_TOOL_CALLS = defineParameter({
  id: "service.run.tool_calls",
  type: "integer",
  range: { min: 1, max: 100_000 },
  default: 500,
  unit: "calls",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "service",
  doc: "The most tool calls one run of a session may make; past it the kernel parks the session.",
});

/**
 * The class of what a session reads from the public internet (a web page or a search's results; Phase 1 Increment 1.8,
 * D-550, closing B-136): declared as the session's `internet` source, so a web read is not counted at the highest class
 * the project allows. The operator's call (spec §1.5): public by default, since the internet is public.
 */
export const SERVICE_INTERNET_SENSITIVITY = defineParameter({
  id: "service.run.internet_sensitivity",
  type: "enum",
  values: [...SENSITIVITY_LEVELS],
  default: "public",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "service",
  doc: "How sensitive JUNO counts what a session reads from the public internet (web pages and search results).",
});

/**
 * How the operator approves (the director's ruling of 2026-12-22; D-584): JUNO Setup reads it (through `juno approval`)
 * and sets up that method. `auto` is Windows Hello when the PC has it set up, else the device method; outside Windows, and
 * where Windows gives neither, the kept one (D-732).
 */
export const APPROVAL_METHOD = defineParameter({
  id: "approval.method",
  type: "enum",
  values: ["auto", "hello", "device", "kept"],
  default: "auto",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "service",
  doc: "How you approve JUNO's grants: hello (Windows Hello), device (JUNO's approval window, with a key Windows keeps for you), kept (your yes in JUNO's own window, with a key JUNO keeps in your account), or auto (Windows Hello when this PC has it set up, else device; kept on macOS and Linux). JUNO Setup applies it each time it runs.",
});

/** The bound of the list of skills a model starts with (Phase 2 Increment 2.2 item 2). */
export const SERVICE_SKILLS_LIST_BYTES = defineParameter({
  id: "service.skills.list_bytes",
  type: "integer",
  range: { min: 0, max: 262_144 },
  default: 8_192,
  unit: "bytes",
  scope: ["operator", "project", "agent"],
  governance: "free",
  hot: true,
  owner: "service",
  doc: "The most bytes of skill names and descriptions a session's model starts with. A skill that does not fit is left off and JUNO says so; you can still name it with /skill.",
});

/** How sensitive a skill's files, and an agent's words, count (Phase 2 Increments 2.2 and 2.3): a model gets them only within its own ceiling. */
export const SERVICE_SKILLS_SENSITIVITY = defineParameter({
  id: "service.skills.sensitivity",
  type: "enum",
  values: [...SENSITIVITY_LEVELS],
  default: "internal",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "How sensitive JUNO counts the files of the skills, and the words of the agents, you turned on.",
});

/** What a tool server may be sent (Phase 2 Increment 2.4): a session that read something more sensitive sends it nothing. */
export const SERVICE_TOOLS_SENSITIVITY = defineParameter({
  id: "service.tools.sensitivity",
  type: "enum",
  values: [...SENSITIVITY_LEVELS],
  default: "internal",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The most sensitive session a tool server may be used from. A session that has read anything above it gets no call through to a tool server.",
});

/** How long his approval of one call of a tool that cannot be undone lasts (Phase 2 Increment 2.4). */
export const SERVICE_TOOLS_CALL_MINUTES = defineParameter({
  id: "service.tools.call_minutes",
  type: "integer",
  range: { min: 1, max: 1_440 },
  default: 15,
  unit: "minutes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "How long your approval of one call of a tool that cannot be undone lasts, from when JUNO asks you for it.",
});

/** What a plugin may be sent (Phase 2 Increment 2.5): nothing of a session that read something more sensitive. */
export const SERVICE_PLUGINS_SENSITIVITY = defineParameter({
  id: "service.plugins.sensitivity",
  type: "enum",
  values: [...SENSITIVITY_LEVELS],
  default: "internal",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The most sensitive session a plugin is asked in. Once a session has read anything above it, its plugins are sent nothing, and a plugin that checks calls stops every call.",
});

/** When a plugin that only observes or transforms is turned off (Phase 2 Increment 2.5 item 4). */
export const SERVICE_PLUGINS_MAX_FAILURES = defineParameter({
  id: "service.plugins.max_failures",
  type: "integer",
  range: { min: 1, max: 100 },
  default: 3,
  unit: "failures",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "How many times in a row a plugin may fail before JUNO turns it off in that project. A plugin that checks calls is not turned off: while it fails, its calls are denied.",
});

/** How JUNO sizes a reference document before it loads it (Phase 2 Increment 2.6 item 2): too few bytes a token only asks for more room than is needed. */
export const SERVICE_DOCUMENTS_BYTES_PER_TOKEN = defineParameter({
  id: "service.documents.bytes_per_token",
  type: "integer",
  range: { min: 1, max: 8 },
  default: 3,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "How many bytes of a reference document JUNO counts as one token when it checks that the whole document fits the model. English text is near 4; a lower number is more careful.",
});

/** The room a session keeps for its own work beside its documents (Phase 2 Increment 2.6 item 2). */
export const SERVICE_DOCUMENTS_WORKING_TOKENS = defineParameter({
  id: "service.documents.working_tokens",
  type: "integer",
  range: { min: 0, max: 10_000_000 },
  default: 20_000,
  unit: "tokens",
  scope: ["operator", "project", "agent"],
  governance: "free",
  hot: true,
  owner: "service",
  doc: "How many tokens JUNO keeps free for the work itself when it checks that a reference document fits the model.",
});

/** A project's own web server (Phase 3A Increment 3A.5): the script that runs it, when he names none. */
export const PROJECT_SERVER_SCRIPT = defineParameter({
  id: "project.server.script",
  type: "string",
  pattern: "^[A-Za-z0-9][A-Za-z0-9:._-]*$",
  max_length: 128,
  default: "dev",
  scope: ["operator", "project"],
  governance: "free",
  hot: false,
  owner: "service",
  doc: "Which script of a project's package.json runs its web server when you type /server without a name.",
});

/** The hosts a project's own web server may reach from the sandbox, over TLS alone. */
export const PROJECT_SERVER_HOSTS = defineParameter({
  id: "project.server.hosts",
  type: "string",
  pattern: "^((\\*\\.)?[a-z0-9.-]+( (\\*\\.)?[a-z0-9.-]+)*)?$",
  max_length: 4096,
  default: "",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "service",
  doc: "Which addresses a project's web server may reach from the sandbox: a name, or *. and a name for all below it, separated by spaces. Everything else is closed; empty closes all.",
});

/** How long `/server` waits for the server to say where it listens. */
export const PROJECT_SERVER_START_SECONDS = defineParameter({
  id: "project.server.start_seconds",
  type: "integer",
  range: { min: 1, max: 600 },
  default: 60,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "service",
  doc: "How long JUNO waits for a project's web server to say its address before it answers you; the server goes on starting.",
});

/** How many of the server's last lines JUNO keeps to show. */
export const PROJECT_SERVER_LINES = defineParameter({
  id: "project.server.lines",
  type: "integer",
  range: { min: 1, max: 1_000 },
  default: 20,
  unit: "count",
  scope: ["operator"],
  governance: "free",
  hot: false,
  owner: "service",
  doc: "How many of the last lines a project's web server printed JUNO shows.",
});

/** From how much free space on the journal's drive JUNO warns (D-750): without room for its journal, JUNO does nothing. */
export const SERVICE_ROOM_WARN_MB = defineParameter({
  id: "service.room.warn_mb",
  type: "integer",
  range: { min: 0, max: 1_048_576 },
  default: 2_048,
  unit: "MB",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "JUNO warns you when less than this is free on the drive that holds its journal.",
});

/** Below this JUNO starts no new work, so that what is under way can still be recorded to its end. */
export const SERVICE_ROOM_STOP_MB = defineParameter({
  id: "service.room.stop_mb",
  type: "integer",
  range: { min: 0, max: 1_048_576 },
  default: 256,
  unit: "MB",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "When less than this is free on the drive that holds JUNO's journal, JUNO takes no new message, so that it can still record the work under way.",
});

/** How often the words of an answer that is still being written reach a screen (Phase 3A Increment 3A.9; D-757). */
export const SERVICE_VIEW_PARTIAL_MS = defineParameter({
  id: "service.view.partial_ms",
  type: "integer",
  range: { min: 20, max: 10_000 },
  default: 80,
  unit: "milliseconds",
  scope: ["operator"],
  governance: "free",
  hot: true,
  owner: "service",
  doc: "How often the words of an answer that is still being written reach the screens that follow it.",
});

/** Every parameter the service package declares (D-485). */
/** The files he attaches (D-783): the most of each, and of what is read from it. */
export const ATTACH_FILE_BYTES = defineParameter({
  id: "service.attachments.file_bytes",
  type: "integer",
  range: { min: 1024, max: 104857600 },
  default: 20971520,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The largest file JUNO takes as an attachment.",
});

export const ATTACH_PICTURE_BYTES = defineParameter({
  id: "service.attachments.picture_bytes",
  type: "integer",
  range: { min: 1024, max: 52428800 },
  default: 5242880,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The largest picture JUNO takes as an attachment; providers refuse larger ones.",
});

export const ATTACH_MOST = defineParameter({
  id: "service.attachments.most",
  type: "integer",
  range: { min: 1, max: 100 },
  default: 10,
  unit: "files",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The most files one message may carry.",
});

export const ATTACH_TEXT_BYTES = defineParameter({
  id: "service.attachments.text_bytes",
  type: "integer",
  range: { min: 1024, max: 10485760 },
  default: 204800,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The most text of one attached file a model is given; a longer file is cut, and the model is told.",
});

export const ATTACH_READ_SECONDS = defineParameter({
  id: "service.attachments.read_seconds",
  type: "integer",
  range: { min: 1, max: 600 },
  default: 60,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The longest JUNO reads the text out of one attached PDF.",
});

export const SERVICE_PARAMETERS = Object.freeze([SERVICE_API_MAX_REQUEST_BYTES, SERVICE_HISTORY_PAGE, PROJECT_GRANT_DAYS, PROJECT_GRANT_WARN_DAYS, PROJECT_DRAFT_MINUTES, SERVICE_EVENT_INPUT_BYTES, SERVICE_VIEW_DIFF_LINES, SERVICE_HANDOFF_SUMMARY_BYTES, SERVICE_HANDOFF_CONTEXT_PERCENT, SERVICE_RUN_MINUTES, SERVICE_RUN_TOOL_CALLS, SERVICE_INTERNET_SENSITIVITY, APPROVAL_METHOD, SERVICE_SKILLS_LIST_BYTES, SERVICE_SKILLS_SENSITIVITY, SERVICE_TOOLS_SENSITIVITY, SERVICE_TOOLS_CALL_MINUTES, SERVICE_PLUGINS_SENSITIVITY, SERVICE_PLUGINS_MAX_FAILURES, SERVICE_DOCUMENTS_BYTES_PER_TOKEN, SERVICE_DOCUMENTS_WORKING_TOKENS, PROJECT_SERVER_SCRIPT, PROJECT_SERVER_HOSTS, PROJECT_SERVER_START_SECONDS, PROJECT_SERVER_LINES, SERVICE_ROOM_WARN_MB, SERVICE_ROOM_STOP_MB, SERVICE_VIEW_TITLE_CHARACTERS, SERVICE_VIEW_PARTIAL_MS, ATTACH_FILE_BYTES, ATTACH_PICTURE_BYTES, ATTACH_MOST, ATTACH_TEXT_BYTES, ATTACH_READ_SECONDS]);
