import { describe, it, expect } from "vitest";
import {
  buildKiroAdditionalModelRequestFieldsForModel,
} from "../../open-sse/config/kiroConstants.js";

describe("Kiro Sonnet 5.5 adaptive thinking", () => {
  it.each([
    ["claude-sonnet-5.5", { reasoning_effort: "high" }, { output_config: { effort: "high" } }],
    ["claude-sonnet-5.5-thinking", { thinking: { type: "enabled", budget_tokens: 8192 } }, {}],
  ])("sends adaptive thinking without a budget for %s", (model, body, extra) => {
    expect(buildKiroAdditionalModelRequestFieldsForModel(body, model)).toEqual({
      thinking: { type: "adaptive" },
      ...extra,
    });
  });

  it.each([{}, { reasoning_effort: "none" }])("leaves thinking off for %j", (body) => {
    expect(buildKiroAdditionalModelRequestFieldsForModel(body, "claude-sonnet-5.5")).toBeUndefined();
  });
});
