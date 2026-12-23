import { platform } from "../../platform/src/index.js";

/** THE layout of an installed JUNO (D-552), as the system's driver has it (architecture §5.6). */
export const INSTALL_LAYOUT = platform().places;
