export { canonicalJson, contentAddress } from "./canonical.js";
export {
  CHAIN_FAILURE_CODES,
  ChainHead,
  type ChainTail,
  type ChainFailure,
  type ChainFailureCode,
  type ChainVerdict,
  encodeEntry,
  encodeHead,
  entryHash,
  verifyAppended,
  verifyChain,
} from "./chain.js";
export { type BlobRead } from "./blobs.js";
export { JournalLocationError, journalRoot } from "./layout.js";
export { type JournalHandle, JournalHandleError, journalLayoutRefusals, openJournalFolder } from "./handle.js";
export { type EntryDraft, JournalIntegrityError, JournalWriter, type JournalWriterOptions } from "./writer.js";
export { PendingRepair, type TornTail, clearPendingRepairs, dropTornTail, readPendingRepairs, tornTail, writePendingRepairs } from "./repair.js";
export { type StoredRecord, listRecords, readAppended, readPayload, readTrajectory, verifyTrajectory } from "./read.js";
export {
  Anchor,
  type AnchorCheck,
  type AnchorFailure,
  AnchorFields,
  TaskDigest,
  anchorOf,
  anchorPath,
  anchorSignatureValid,
  checkAnchors,
  encodeAnchor,
  journalPublicKeyFromPem,
  signAnchor,
  taskDigest,
} from "./anchor.js";
export {
  AnchorExistsError,
  AnchorReadBackError,
  AnchorUnreachableError,
  type AnchorSink,
  AnchorSinkError,
  ContainerAnchorSink,
  GitAnchorSink,
  JOURNAL_KEY_PUBLIC_FILE,
  type JournalKey,
  JournalKeyError,
  type PinnedRepository,
  defaultSshWrapper,
  loadOrCreateJournalKey,
  readAnchorDirectory,
  sameKey,
} from "./sinks.js";
export { SSH_ENVIRONMENT, sshInvocation } from "./anchor-ssh.js";
export { HISTORY_GIT, type HistoryVerdict, anchorHistoryVerdict } from "./history.js";
export { type HostProbe, LOCK_FILE, RunnerLockError, RunnerLockRefused, type RunnerLock, acquireRunnerLock, ensureLivenessPipe, judgeLock, systemProbe } from "./lock.js";
export {
  GUIDE_SECTIONS,
  HOOK_SERVICE_UNIT,
  OPERATOR_GUIDE,
  asRootCommand,
  LOCK_HOLDING_COMMANDS,
  TAKEOVER_FILE,
  LIVENESS_PIPE,
  commandText,
  displayLine,
  guidePointer,
  junoCommand,
  junoEntry,
  junoProgramText,
  livenessPipeOf,
  lockFileOf,
  noJunoProcessCommand,
  operatorPath,
  operatorText,
  ownerName,
  quoteArgument,
  quoted,
  removeCommand,
  removeIfNoJunoRuns,
  serviceCommand,
  shownName,
  socketInUse,
  takeoverFileOf,
  userName,
} from "./operator-names.js";
