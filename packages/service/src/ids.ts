/** A session or project id: lower-case letters, digits and `-`, starting with a letter (never `juno`, D-202). */
export const ID = /^[a-z][a-z0-9-]{0,62}$/;

/** A package's content hash: SHA-256, in lower-case hex. */
export const PACKAGE_HASH = /^[0-9a-f]{64}$/;
