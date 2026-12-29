import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const originalFetch = global.fetch;

describe("Kiro refresh recovery classification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    global.fetch = originalFetch;
  });

  afterEach(() => {
    vi.doUnmock("../../src/lib/localDb.js");
    vi.doUnmock("../../src/lib/network/connectionProxy.js");
    vi.doUnmock("../../open-sse/services/tokenRefresh/providers.js");
    global.fetch = originalFetch;
  });

  it("returns an unrecoverable error for AWS OIDC 400 invalid_request", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: "invalid_request", error_description: "Invalid grant" }),
    });
    global.fetch = fetchMock;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const { refreshKiroToken } = await import("../../open-sse/services/tokenRefresh.js");
    const result = await refreshKiroToken(
      "refresh-token",
      { authMethod: "builder-id", clientId: "cid", clientSecret: "secret", region: "us-east-1" },
      log,
    );

    expect(result).toMatchObject({
      error: "unrecoverable_refresh_error",
      code: "invalid_request",
      status: 400,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(
      "TOKEN_REFRESH",
      expect.stringContaining("reconnect required"),
      expect.objectContaining({ status: 400, code: "invalid_request" }),
    );
  });

  it("returns null for transient 429 and 503 responses", async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    for (const status of [429, 503]) {
      vi.resetModules();
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status,
        text: async () => JSON.stringify({ error: "ThrottlingException" }),
      });

      const { refreshKiroToken } = await import("../../open-sse/services/tokenRefresh.js");
      const result = await refreshKiroToken(
        `refresh-token-${status}`,
        { authMethod: "builder-id", clientId: "cid", clientSecret: "secret", region: "us-east-1" },
        log,
      );

      expect(result).toBeNull();
    }
  });

  it("skips the network when the stored client registration is expired", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const { refreshKiroToken } = await import("../../open-sse/services/tokenRefresh.js");
    const result = await refreshKiroToken(
      "refresh-token",
      {
        authMethod: "builder-id",
        clientId: "cid",
        clientSecret: "secret",
        region: "us-east-1",
        clientSecretExpiresAt: Math.floor(Date.now() / 1000) - 60,
      },
      log,
    );

    expect(result).toMatchObject({
      error: "unrecoverable_refresh_error",
      code: "invalid_client",
      clientSecretExpired: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("warns when the client registration expires soon but still refreshes", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        accessToken: "new-access",
        refreshToken: "new-refresh",
        expiresIn: 3600,
        profileArn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/ABC",
      }),
    });
    global.fetch = fetchMock;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const { refreshKiroToken } = await import("../../open-sse/services/tokenRefresh.js");
    const result = await refreshKiroToken(
      "refresh-token",
      {
        authMethod: "builder-id",
        clientId: "cid",
        clientSecret: "secret",
        region: "us-east-1",
        clientSecretExpiresAt: Math.floor(Date.now() / 1000) + 2 * 24 * 60 * 60,
      },
      log,
    );

    expect(result.accessToken).toBe("new-access");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      "TOKEN_REFRESH",
      expect.stringContaining("expires soon"),
      expect.objectContaining({ daysLeft: expect.any(Number) }),
    );
  });

  it("persists reauth_required and marks the connection unavailable after permanent rejection", async () => {
    const updateProviderConnection = vi.fn(async () => ({}));
    vi.doMock("../../src/lib/localDb.js", () => ({
      getProviderConnectionById: vi.fn(async () => null),
      updateProviderConnection,
    }));
    vi.doMock("../../src/lib/network/connectionProxy.js", () => ({
      resolveConnectionProxyConfig: vi.fn(async () => ({
        connectionProxyEnabled: false,
        connectionProxyUrl: "",
        strictProxy: false,
      })),
    }));
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: "invalid_request" }),
    });

    const { checkAndRefreshToken } = await import("../../src/sse/services/tokenRefresh.js");
    const result = await checkAndRefreshToken(
      "kiro",
      {
        connectionId: "conn-kiro",
        refreshToken: "refresh-token",
        expiresAt: new Date(Date.now() - 1000).toISOString(),
        providerSpecificData: {
          authMethod: "builder-id",
          clientId: "cid",
          clientSecret: "secret",
          region: "us-east-1",
        },
      },
      { force: true },
    );

    expect(result.accessToken).toBeUndefined();
    expect(result.errorCode).toBe("reauth_required");
    expect(updateProviderConnection).toHaveBeenCalledWith(
      "conn-kiro",
      expect.objectContaining({
        testStatus: "unavailable",
        errorCode: "reauth_required",
        lastError: expect.stringContaining("reconnect required"),
      }),
    );
  });

  it("propagates resolved proxy config into the Kiro refresh request", async () => {
    const resolveConnectionProxyConfig = vi.fn(async () => ({
      connectionProxyEnabled: true,
      connectionProxyUrl: "http://127.0.0.1:7890",
      connectionNoProxy: "",
      strictProxy: false,
    }));
    vi.doMock("../../src/lib/localDb.js", () => ({
      getProviderConnectionById: vi.fn(async () => null),
      updateProviderConnection: vi.fn(async () => ({})),
    }));
    vi.doMock("../../src/lib/network/connectionProxy.js", () => ({
      resolveConnectionProxyConfig,
    }));
    const refreshKiroToken = vi.fn(async () => ({ accessToken: "new-access", expiresIn: 3600 }));
    vi.doMock("../../open-sse/services/tokenRefresh/providers.js", async (importOriginal) => {
      const actual = await importOriginal();
      return { ...actual, refreshKiroToken };
    });

    const { checkAndRefreshToken } = await import("../../src/sse/services/tokenRefresh.js");
    await checkAndRefreshToken(
      "kiro",
      {
        connectionId: "conn-kiro",
        refreshToken: "refresh-token",
        expiresAt: new Date(Date.now() - 1000).toISOString(),
        providerSpecificData: {
          authMethod: "builder-id",
          clientId: "cid",
          clientSecret: "secret",
          region: "us-east-1",
        },
      },
      { force: true },
    );

    expect(resolveConnectionProxyConfig).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "cid" }),
    );
    expect(refreshKiroToken).toHaveBeenCalledWith(
      "refresh-token",
      expect.objectContaining({ clientId: "cid" }),
      expect.anything(),
      expect.objectContaining({
        connectionProxyEnabled: true,
        connectionProxyUrl: "http://127.0.0.1:7890",
        strictProxy: false,
      }),
    );
  });
});

describe("Kiro OAuth client registration expiry persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    global.fetch = originalFetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("carries clientSecretExpiresAt from registration to providerSpecificData", async () => {
    const expiresAt = 1893456000;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          clientId: "cid",
          clientSecret: "secret",
          clientSecretExpiresAt: expiresAt,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          deviceCode: "dc",
          userCode: "uc",
          verificationUri: "https://example.com/device",
          expiresIn: 600,
          interval: 5,
        }),
      });
    global.fetch = fetchMock;

    const { default: kiro } = await import("../../src/lib/oauth/providers/kiro.js");
    const device = await kiro.requestDeviceCode(kiro.config, null, { region: "us-east-1" });

    expect(device._clientSecretExpiresAt).toBe(expiresAt);

    const mapped = kiro.mapTokens({
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 3600,
      _clientId: "cid",
      _clientSecret: "secret",
      _clientSecretExpiresAt: device._clientSecretExpiresAt,
      _region: "us-east-1",
      _authMethod: "builder-id",
      _startUrl: "https://example.com/start",
    });

    expect(mapped.providerSpecificData).toMatchObject({
      clientId: "cid",
      clientSecret: "secret",
      clientSecretExpiresAt: expiresAt,
    });
  });
});
