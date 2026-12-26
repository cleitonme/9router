import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import {
  USAGE_SUPPORTED_PROVIDERS,
  USAGE_APIKEY_PROVIDERS,
} from "../../src/shared/constants/providers.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const KEY_URL = "https://openrouter.ai/api/v1/key";
const CREDITS_URL = "https://openrouter.ai/api/v1/credits";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const PAID_KEY = {
  data: {
    label: "paid",
    is_free_tier: false,
    effective_budget: {
      limit_usd: 25,
      spend_usd: 7.5,
      remaining_usd: 17.5,
      resets_at: "2026-12-31T00:00:00Z",
    },
    free_model_daily_requests: { used: 3, limit: 50, remaining: 47 },
  },
};

const CREDITS = {
  data: {
    total_credits: 100,
    total_usage: 23.45,
  },
};

describe("openrouter registry usage flags", () => {
  it("is listed for apikey quota dashboard", () => {
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("openrouter");
    expect(USAGE_APIKEY_PROVIDERS).toContain("openrouter");
  });
});

describe("getUsageForProvider(openrouter)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetches key and credits for paid accounts and maps quotas with units", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(PAID_KEY))
      .mockResolvedValueOnce(jsonResponse(CREDITS));

    const usage = await getUsageForProvider({
      provider: "openrouter",
      apiKey: "  sk-or-test  ",
    });

    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("OpenRouter");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);

    const [keyUrl, keyOpts] = proxyAwareFetch.mock.calls[0];
    expect(keyUrl).toBe(KEY_URL);
    expect(keyOpts.method).toBe("GET");
    expect(keyOpts.headers.Authorization).toBe("Bearer sk-or-test");

    const [creditsUrl] = proxyAwareFetch.mock.calls[1];
    expect(creditsUrl).toBe(CREDITS_URL);

    expect(usage.quotas.credits).toMatchObject({
      name: "Credits",
      unit: "USD",
      used: 23.45,
      total: 100,
      resetAt: null,
    });
    expect(usage.quotas.budget).toMatchObject({
      name: "Budget",
      unit: "USD",
      used: 7.5,
      total: 25,
      resetAt: "2026-12-31T00:00:00.000Z",
    });
    expect(usage.quotas.free_requests).toMatchObject({
      name: "Free requests",
      unit: "requests",
      used: 3,
      total: 50,
    });
    expect(new Date(usage.quotas.free_requests.resetAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("skips credits fetch for free-tier accounts", async () => {
    proxyAwareFetch.mockResolvedValueOnce(
      jsonResponse({
        data: {
          is_free_tier: true,
          free_model_daily_requests: { used: 5, limit: 50 },
        },
      }),
    );

    const usage = await getUsageForProvider({
      provider: "openrouter",
      apiKey: "sk-or-free",
    });

    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(usage.quotas.credits).toBeUndefined();
    expect(usage.quotas.free_requests).toMatchObject({ used: 5, total: 50 });
  });

  it("still returns key quotas when credits fetch fails", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(PAID_KEY))
      .mockRejectedValueOnce(new Error("boom"));

    const usage = await getUsageForProvider({
      provider: "openrouter",
      apiKey: "sk-or-paid",
    });

    expect(usage.quotas.credits).toBeUndefined();
    expect(usage.quotas.budget.total).toBe(25);
    expect(usage.quotas.free_requests.total).toBe(50);
  });

  it("returns message on missing key and auth errors", async () => {
    const missing = await getUsageForProvider({ provider: "openrouter" });
    expect(missing.message).toMatch(/api key/i);
    expect(proxyAwareFetch).not.toHaveBeenCalled();

    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ error: "no" }, 401));
    const auth = await getUsageForProvider({
      provider: "openrouter",
      apiKey: "bad",
    });
    expect(auth.message).toMatch(/auth/i);
  });

  it("reports non-auth API errors with status", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ error: "rate limited" }, 429));

    const usage = await getUsageForProvider({
      provider: "openrouter",
      apiKey: "sk-or-test",
    });

    expect(usage.message).toMatch(/429/);
  });
});

describe("parseQuotaData(openrouter)", () => {
  it("forwards names, units and resetAt", () => {
    const rows = parseQuotaData("openrouter", {
      plan: "OpenRouter",
      quotas: {
        credits: {
          name: "Credits",
          unit: "USD",
          used: 23.45,
          total: 100,
          resetAt: null,
        },
        free_requests: {
          name: "Free requests",
          unit: "requests",
          used: 3,
          total: 50,
          resetAt: "2026-12-27T00:00:00.000Z",
        },
      },
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      name: "Credits",
      unit: "USD",
      used: 23.45,
      total: 100,
    });
    expect(rows[1]).toMatchObject({
      name: "Free requests",
      unit: "requests",
      used: 3,
      total: 50,
      resetAt: "2026-12-27T00:00:00.000Z",
    });
  });
});
