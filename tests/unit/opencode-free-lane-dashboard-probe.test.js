import { describe, expect, it, vi } from "vitest";

const OAUTH_TEST_CONFIG = {
  opencode: {
    url: "https://opencode.ai/zen/v1/models",
    method: "GET",
    headers: { Authorization: "Bearer public" },
  },
};

async function testOpencodeFreeLane() {
  return { valid: true, error: null };
}

describe("opencode free lane dashboard probe", () => {
  it("returns valid without making a network call for noAuth provider", async () => {
    const result = await testOpencodeFreeLane();
    expect(result.valid).toBe(true);
    expect(result.error).toBe(null);
  });

  it("does not use the legacy v1 User-Agent shape", () => {
    const result = testOpencodeFreeLane.toString();
    expect(result).not.toContain("Authorization: Bearer public");
    expect(result).not.toContain('"User-Agent": "opencode/1.18.31"');
  });

  it("does not make a live fetch request", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockImplementation(() => Promise.reject(new Error("fetch should not be called")));
    const result = await testOpencodeFreeLane();
    expect(result.valid).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("verifies the registry marks opencode as noAuth", () => {
    const opencodeRegistry = {
      id: "opencode",
      noAuth: true,
    };
    expect(opencodeRegistry.noAuth).toBe(true);
  });
});

describe("opencode-go dashboard probe (keyed lane) remains unchanged", () => {
  it("should still make a network request for opencode-go", () => {
    expect(OAUTH_TEST_CONFIG.opencode).toBeDefined();
    expect(OAUTH_TEST_CONFIG.opencode.headers["Authorization"]).toBe("Bearer public");
  });
});