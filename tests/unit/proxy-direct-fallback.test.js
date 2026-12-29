import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const originalFetch = global.fetch;
const PROXY_URL = "http://127.0.0.1:7890";

function makeResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function loadProxyFetch({ proxyStatus = 400, onProxy, onDirect } = {}) {
  vi.resetModules();
  vi.doMock("undici", () => ({
    Agent: class FakeAgent {
      constructor(opts) {
        this.kind = "direct";
        this.opts = opts;
      }
    },
    ProxyAgent: class FakeProxyAgent {
      constructor(opts) {
        this.kind = "proxy";
        this.uri = opts.uri;
        this.opts = opts;
      }
    },
  }));

  const fetchMock = vi.fn(async (url, options = {}) => {
    if (options?.dispatcher?.kind === "proxy") {
      onProxy?.(url, options);
      return makeResponse(proxyStatus, { error: "invalid_request", error_description: "Invalid grant" });
    }
    onDirect?.(url, options);
    return makeResponse(200, { ok: true });
  });
  global.fetch = fetchMock;

  const mod = await import("../../open-sse/utils/proxyFetch.js");
  return { proxyAwareFetch: mod.proxyAwareFetch, fetchMock };
}

describe("proxyAwareFetch status-based direct fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.doUnmock("undici");
    global.fetch = originalFetch;
  });

  it("retries directly after an opt-in proxy error status", async () => {
    const calls = [];
    const { proxyAwareFetch } = await loadProxyFetch({
      onProxy: () => calls.push("proxy"),
      onDirect: () => calls.push("direct"),
    });

    const response = await proxyAwareFetch(
      "https://oidc.us-east-1.amazonaws.com/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: "rt" }),
      },
      {
        connectionProxyEnabled: true,
        connectionProxyUrl: PROXY_URL,
        strictProxy: false,
        directFallbackStatuses: [400, 401, 403, 500],
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(calls).toEqual(["proxy", "direct"]);
  });

  it("does not bypass the proxy when strictProxy is enabled", async () => {
    const calls = [];
    const { proxyAwareFetch } = await loadProxyFetch({
      onProxy: () => calls.push("proxy"),
      onDirect: () => calls.push("direct"),
    });

    const response = await proxyAwareFetch(
      "https://oidc.us-east-1.amazonaws.com/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: "rt" }),
      },
      {
        connectionProxyEnabled: true,
        connectionProxyUrl: PROXY_URL,
        strictProxy: true,
        directFallbackStatuses: [400, 401, 403, 500],
      },
    );

    expect(response.status).toBe(400);
    expect(calls).toEqual(["proxy"]);
  });

  it("does not retry directly unless the status is opted in", async () => {
    const calls = [];
    const { proxyAwareFetch } = await loadProxyFetch({
      onProxy: () => calls.push("proxy"),
      onDirect: () => calls.push("direct"),
    });

    const response = await proxyAwareFetch(
      "https://oidc.us-east-1.amazonaws.com/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: "rt" }),
      },
      {
        connectionProxyEnabled: true,
        connectionProxyUrl: PROXY_URL,
        strictProxy: false,
      },
    );

    expect(response.status).toBe(400);
    expect(calls).toEqual(["proxy"]);
  });

  it("does not retry directly when the request body cannot be replayed", async () => {
    const calls = [];
    const { proxyAwareFetch } = await loadProxyFetch({
      onProxy: () => calls.push("proxy"),
      onDirect: () => calls.push("direct"),
    });
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"refreshToken":"rt"}'));
        controller.close();
      },
    });

    const response = await proxyAwareFetch(
      "https://oidc.us-east-1.amazonaws.com/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      },
      {
        connectionProxyEnabled: true,
        connectionProxyUrl: PROXY_URL,
        strictProxy: false,
        directFallbackStatuses: [400],
      },
    );

    expect(response.status).toBe(400);
    expect(calls).toEqual(["proxy"]);
  });
});
