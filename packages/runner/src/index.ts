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
export { engineBoxes, serverBox } from "./boxes.js";
export { inOneAccount, packagePrograms } from "./package-programs.js";
export { BoxedProjectServers } from "./project-servers.js";
export { EnginesFile, type EngineHosting, engineHosting, readEnginesFile } from "./engines.js";
export { INSTALL_LAYOUT } from "./layout.js";
export { DOCTOR_CHECK_SECONDS, DOCTOR_PARAMETERS, DOCTOR_TASK_SECONDS, type DoctorIo, type EngineTask, type Verdict, doctorChecks, runDoctor } from "./doctor.js";
export { OWN_SERVICE_PARAMETERS, type OwnServiceIo, SERVICE_LOG_LINES, SERVICE_STOP_SECONDS, makeOwnFolders, ownServiceArguments, ownServiceLog, runOwnService } from "./own-service.js";
export { DOWNLOAD_PARAMETERS } from "./own-download.js";
export { UPDATE_PARAMETERS } from "./own-update.js";
export { SERVICE_COLD_START_SECONDS, UP_PARAMETERS, type UpIo, runUp, startingLine } from "./up.js";
export { systemUpIo } from "./optional-commands.js";
export { type HeldLoginIo, runClaudeLoginCli } from "./claude-login.js";
