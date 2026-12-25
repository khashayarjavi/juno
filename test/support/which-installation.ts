import process from "node:process";

/**
 * Which of Linux's two installations a run of the tests is of (D-729): the accounts an administrator made, which the
 * containers and the rootless jobs prove, unless the run says JUNO_TEST_ACCOUNTS=0: JUNO installed for one person, as on
 * Windows and macOS (`verify-native`). A program a test starts is of the same.
 */
export const installation = { JUNO_TEST_ACCOUNTS: process.env["JUNO_TEST_ACCOUNTS"] ?? "1" };
