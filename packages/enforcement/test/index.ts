// The enforcement package's public test-support entry point (spec/architecture.md §5.3, DECISIONS.md D-481): the test
// keys, layers, anchoring and launchers other packages' tests build on. Another package's test imports this package's
// test support only through this file (lint rule `juno/module-boundary`); product code never imports it.
export { MemoryAnchorSink, testAnchoring, testJournalKey } from "./anchoring.js";
export { openTestLayer, ordinaryHost } from "./layer.js";
export { SLOW_PATTERN, SLOW_TEXT, manualTimer } from "./scan-helpers.js";
export { unsealedLauncher } from "./sealed.js";
export { TEST_ANCHOR, TEST_OPERATOR_KEY, signed } from "./test-keys.js";
