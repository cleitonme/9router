import { describe, expect, it } from "vitest";
import { buildModelGroups } from "@/shared/utils/selectableModels.js";

const providerAlias = "ollama-local";
const connection = { provider: providerAlias, isActive: true };
const model = (id, type, name = id) => ({ providerAlias, id, type, name });

function pickModels(kindFilter, options = {}) {
  const providerId = options.connections?.[0]?.provider ?? providerAlias;
  return buildModelGroups({ connections: [connection], kindFilter, ...options })[providerId]?.models ?? [];
}

describe("typed custom model selection", () => {
  it.each(["systemone", "tts", "image", "embedding", "stt", "imageToText"])(
    "keeps the registration matching %s when another kind uses the same ID",
    (kind) => {
      const models = pickModels(kind, {
        customModels: [model("custom", "llm", "Custom Chat"), model("custom", kind, "Custom Typed")],
      });

      expect(models.filter((item) => item.id === "custom")).toEqual([
        { id: "custom", name: "Custom Typed", kind, value: `${providerAlias}/custom`, isCustom: true },
      ]);
    },
  );

  it("keeps typed registrations when an untyped live catalog model or alias shares the ID", () => {
    const models = pickModels("systemone", {
      connections: [{ provider: "cursor", isActive: true }],
      liveModels: { cursor: [{ id: "shared", name: "Catalog Chat" }] },
      modelAliases: { aliased: "cu/aliased" },
      customModels: [
        { providerAlias: "cu", id: "shared", type: "systemone" },
        { providerAlias: "cu", id: "aliased", type: "systemone" },
        { providerAlias: "cu", id: "disabled", type: "systemone" },
      ],
      disabledModels: { cu: ["disabled"] },
    });

    expect(models.map((item) => item.id)).toEqual(["shared", "aliased"]);
  });

  it("preserves catalog and alias precedence in the chat picker", () => {
    const models = pickModels(null, {
      connections: [{ provider: "cursor", isActive: true }],
      liveModels: { cursor: [{ id: "shared", name: "Catalog Chat" }] },
      modelAliases: { aliased: "cu/aliased" },
      customModels: [
        { providerAlias: "cu", id: "shared", type: "systemone" },
        { providerAlias: "cu", id: "aliased", type: "systemone" },
        { providerAlias: "cu", id: "vision", type: "imageToText" },
      ],
    });

    expect(models.map((item) => item.name)).toEqual(["Catalog Chat", "aliased", "vision"]);
  });
});
