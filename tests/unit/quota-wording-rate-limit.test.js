// Regression for issues #5981 / #5982: provider quota/rate-limit errors whose
// wording the table did not cover were misclassified.
//
// #5981: Groq reports a per-minute token quota (TPM) as HTTP 413 with its own
// `rate_limit_exceeded` code in the body. The canonical classifier also saw
// "billing" inside the upgrade URL and parked the account for 30min as
// payment_required — no backoff, and the account removed from rotation.
//
// #5982: the canonical Gemini/OpenAI quota wording is "You exceeded your
// current quota" — the existing "quota exceeded" rule never matches it. The
// message also says "plan and billing details", so it landed on the same
// payment_required account lock instead of rate-limit backoff.
import { describe, expect, it } from "vitest";
import { checkFallbackError } from "../../open-sse/services/accountFallback.js";
import { classifyError } from "../../open-sse/utils/classifyError.js";
import { TRANSIENT_COOLDOWN_MS } from "../../open-sse/config/errorConfig.js";

// Exact message shape 9router produces for the groq 413 TPM error
// (formatProviderError wraps the upstream body as "[413]: <body>").
const GROQ_TPM_413 = `[413]: {"error":{"message":"Request too large for model \`openai/gpt-oss-120b\` in organization \`org_xyz\` service tier \`on_demand\` on tokens per minute (TPM): Limit 8000, Requested 21039, please reduce your message size and try again. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing","type":"tokens","code":"rate_limit_exceeded"}}`;

// Exact message shape the combo layer sees when every gemini account is
// quota-locked (unavailableResponse wraps the member's lastError).
const GEMINI_QUOTA_503 = `[gemini/gemini-3.1-pro-preview] [429]: { "error": { "code": 429, "message": "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google (reset after 3m 42s)"}`;

describe("checkFallbackError — provider quota wording (issues #5981/#5982)", () => {
  it.each([
    ["groq 413 TPM", 413, GROQ_TPM_413],
    ["gemini quota wording wrapped in the 503 envelope", 503, GEMINI_QUOTA_503],
  ])("treats %s as a rate limit with backoff", (_label, status, message) => {
    const result = checkFallbackError(status, message);

    expect(result.shouldFallback).toBe(true);
    expect(result.classification?.type).toBe("upstream_rate_limit");
    expect(result.classification?.scope).toBe("provider");
    expect(result.newBackoffLevel).toBe(1);
    expect(result.cooldownMs).toBe(2000);
    // Backoff must escalate like every other rate limit.
    const escalated = checkFallbackError(status, message, 1);
    expect(escalated.shouldFallback).toBe(true);
    expect(escalated.newBackoffLevel).toBe(2);
    expect(escalated.cooldownMs).toBe(4000);
  });

  it("does not let the billing URL / 'billing details' wording win over the rate limit", () => {
    expect(classifyError({ status: 413, bodyText: GROQ_TPM_413 }).type).toBe("upstream_rate_limit");
    expect(classifyError({ status: 503, bodyText: GEMINI_QUOTA_503 }).type).toBe("upstream_rate_limit");
  });

  it("classifies the provider's own rate_limit_exceeded code as a rate limit", () => {
    // The code field is the provider's own classification; honour it even when
    // the status code is not 429 (groq uses 413 for TPM).
    const result = checkFallbackError(413, `{"error":{"message":"limit hit","code":"rate_limit_exceeded"}}`);
    expect(result.shouldFallback).toBe(true);
    expect(result.classification?.type).toBe("upstream_rate_limit");
    expect(result.newBackoffLevel).toBe(1);
  });

  it("still honours per-minute quota wording without the code field", () => {
    expect(checkFallbackError(413, "Request too large on tokens per minute (TPM): Limit 8000").newBackoffLevel).toBe(1);
    const rpm = checkFallbackError(429, "exceeded requests per minute (RPM) limit");
    expect(rpm.shouldFallback).toBe(true);
    expect(rpm.classification?.type).toBe("gateway_rate_limit");
    expect(rpm.newBackoffLevel).toBe(1);
    expect(rpm.cooldownMs).toBe(2000);
  });

  it("keeps ordinary 4xx request failures request-scoped", () => {
    // The new rules must not swallow genuine request-scoped errors.
    expect(checkFallbackError(400, "This model's maximum context length is 1048576 tokens")).toEqual({
      shouldFallback: false, cooldownMs: 0,
    });
    expect(checkFallbackError(400, "Bad request")).toEqual({
      shouldFallback: false, cooldownMs: 0,
    });
  });

  it("keeps real billing/plan wording account-scoped payment, not rate limit", () => {
    const result = checkFallbackError(
      400,
      "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
    );
    expect(result.classification?.type).toBe("payment_required");
    expect(result.classification?.scope).toBe("account");
  });

  it("keeps the generic transient cooldown for unrelated server errors", () => {
    const result = checkFallbackError(503, "upstream exploded");
    expect(result.cooldownMs).toBe(TRANSIENT_COOLDOWN_MS);
    expect(result.newBackoffLevel).toBeUndefined();
  });
});
