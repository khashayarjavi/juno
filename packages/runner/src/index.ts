// The runner package's public entry point (spec/architecture.md §5.3, DECISIONS.md D-481): JUNO's own loop (mode A)
// and the commands other packages' tests drive. Another package imports this package only through this file (lint rule
// `juno/module-boundary`). The programs `main.ts`, `juno.ts`, `runner-main.ts` and `juno-build-check.ts` are run,
// never imported, so nothing of theirs is here.
export { dispatch } from "./entry-points.js";
export { runGrantCli } from "./grant-cli.js";
export { runCheckpointCli } from "./restore.js";
export { Runner } from "./runner.js";
export { OWN_LOOP_MAX_TASKS, RUNNER_PARAMETERS, runnerDefaults } from "./parameters.js";
export { NATIVE_ENGINE_VERSION, NativeEngine, type NativeEngineOptions } from "./native-engine.js";
export { type ExtensionsHosting, extensionsHosting } from "./extensions.js";
export { engineBoxes } from "./boxes.js";
export { inOneAccount, packagePrograms } from "./package-programs.js";
export { BoxedProjectServers } from "./project-servers.js";
export { EnginesFile, type EngineHosting, engineHosting, readEnginesFile } from "./engines.js";
export { INSTALL_LAYOUT } from "./layout.js";
export { INSTALL_PARAMETERS, INSTALL_SERVICE_START, type InstallIo, type InstallOptions, install, launcherUnit, serviceUnit } from "./install.js";
export { DOCTOR_CHECK_SECONDS, DOCTOR_PARAMETERS, DOCTOR_TASK_SECONDS, type DoctorIo, type EngineTask, type Verdict, doctorChecks, runDoctor } from "./doctor.js";
export { OWN_SERVICE_PARAMETERS, type OwnServiceIo, SERVICE_LOG_LINES, SERVICE_STOP_SECONDS, makeOwnFolders, ownServiceArguments, ownServiceLog, runOwnService } from "./own-service.js";
export { UPDATE_PARAMETERS } from "./own-update.js";
export { SERVICE_COLD_START_SECONDS, UP_PARAMETERS, type UpIo, runUp, startingLine } from "./up.js";
export { systemUpIo } from "./optional-commands.js";
export { type ClaudeLoginPlan, type HeldLoginIo, claudeLoginPlan, runClaudeLoginCli, runHeldClaudeLoginCli } from "./claude-login.js";
export { IMPORT_GIT_SECONDS, IMPORT_MAX_BYTES, IMPORT_PARAMETERS, type ImportIo, checkHistory, cleanOrigin, runProjectImport, scanFiles } from "./project-import.js";
export { type AppHostIo, type AskWindows, runAppHost } from "./app-host.js";
export { APP_LINK_PARAMETERS, APP_LINK_POLL_MS, APP_LINK_SECONDS, type WindowsAnswer, type WindowsNews, WindowsLink, nextNews } from "./windows-link.js";
