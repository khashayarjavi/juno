import { describe, expect, it } from "vitest";
import { turnFailure } from "../src/index.js";

/** Phase 2 Increment 2.9 item 5 (D-663): a failed turn says why, in plain words, with the provider's reason and what to do. */
describe("Increment 2.9 item 5: a failed turn in plain words (D-663)", () => {
  // The bodies as the real OpenCode 2.5.1 and Claude Code 2.1.356 pass them on (observed 2026-12-23).
  const GOOGLE = (limit: number): string => `Provider request failed with HTTP 429: [{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.\\n* Quota exceeded for metric: generate_content_free_tier_requests, limit: ${String(limit)}, model: gemini-4-carbon","status":"RESOURCE_EXHAUSTED"}}]`;

  // proves item 5: a model with no free tier is said to need payment, and one whose free quota is used up is not
  it("tells a model that needs payment from one whose quota is used", () => {
    expect(turnFailure("gemini/gemini-4-carbon", { code: 429, said: GOOGLE(0) })).toMatch(/^gemini\/gemini-4-carbon needs payment: .*The provider says: "You exceeded your current quota, .*limit: 0, model: gemini-4-carbon"\. Pick another model with \/model/);
    expect(turnFailure("gemini/gemini-3.8-flash", { code: 429, said: GOOGLE(250) })).toMatch(/^gemini\/gemini-3\.8-flash has no quota left for now\./);
    expect(turnFailure("openrouter/x", { code: 402, said: "Insufficient credits. Add more" })).toMatch(/needs payment/);
    expect(turnFailure("Claude (sonnet)", { code: "billing_error", said: "Credit balance is too low" })).toMatch(/needs payment/);
  });

  // proves item 5: "the provider's own reason in plain words and what to do", for each kind, and for one no kind fits
  it.each([
    [401, "Invalid API Key", /did not accept the sign-in or the key.*"Invalid API Key".*\/keys/],
    ["authentication_failed", "OAuth session expired", /sign in again with JUNO Setup/],
    [404, "The model `x` does not exist", /does not offer m to you/],
    [503, "try later", /is not working right now/],
    [418, "I am a teapot.", /could not answer\. The reason given: "I am a teapot"\. Send/],
  ])("says what to do about %s", (code, said, words) => {
    expect(turnFailure("m", { code, said })).toMatch(words);
  });

  // proves item 5: a turn with no words and no call is a failure too
  it("says when the model answered with nothing", () => {
    expect(turnFailure("m", null)).toMatch(/^m answered with nothing/);
  });

  // proves CLAUDE.md §2 rule 14: a key a provider repeats is never shown, and a long message is cut
  it("never shows a key, and cuts a long message", () => {
    expect(turnFailure("m", { code: 401, said: "Incorrect API key provided: sk-abcdef0123" }, ["", "sk-abcdef0123"])).toContain('"Incorrect API key provided: (the key)"');
    expect(turnFailure("m", { code: 500, said: "x".repeat(5000) }).length).toBeLessThan(600);
    expect(turnFailure("m", { code: 500, said: "a {broken" })).toContain('"a {broken"');
  });
});
