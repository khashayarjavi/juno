/**
 * Slice 2 Increment 5 (plan's "No token" test; D-286, D-438): the one shape of a Telegram bot token that the repository
 * scan (test/lint/telegram.test.ts) and the image scan (test/containers/no-token.test.ts) both look for. It is at least as
 * wide as the relay's own check of a token (1 to 20 digits, a colon, 20 or more characters of base64url), with no word
 * boundary at its end, so a token ending in "-" is found. Its digits may follow anything but a letter, digit, underscore
 * or hyphen (so `sha256:<hash>` and OpenSSL's `sha3-512:id-...` names are not tokens), or the word "bot", as a token does
 * in a Bot API URL.
 */
export const TOKEN_SHAPE = /(?:(?<![A-Za-z0-9_-])|(?<=bot))\d{1,20}:[A-Za-z0-9_-]{20,}/;
