import { tmpdir } from "node:os";
import { ordinaryHost } from "../../enforcement/test/index.js";
import { scratchLayers } from "../../mediated/src/index.js";

/** Each world's scratch journal, opened by the hook service's own opener on the test's host (root is seen as an ordinary user, as in every test). */
export const testLayers = scratchLayers({ folder: tmpdir(), host: ordinaryHost() });
