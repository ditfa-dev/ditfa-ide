import { describe, expect, it } from "vitest";

import { fetchEditorModels, lowestPlan } from "../src/models";

const answer = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

describe("Ditfa Code's model menu", () => {
  it("reads the plan's models with names, locks and the plans that include the rest", async () => {
    const models = await fetchEditorModels(
      "https://api.example/api/v1",
      "dt-key",
      answer({
        object: "list",
        data: [
          { id: "m1", name: "Ditfa Fast", available: true, default: true, supports_vision: true, context_window: "128k" },
          { id: "m2", name: "", available: false, required_plans: ["pro", "premium"] },
        ],
      }),
    );
    expect(models?.[0]).toMatchObject({ id: "m1", name: "Ditfa Fast", available: true, isDefault: true, supportsVision: true });
    // A model without a name still shows its id, never "undefined".
    expect(models?.[1]).toMatchObject({ name: "m2", available: false, requiredPlans: ["pro", "premium"] });
  });

  it("says null for an older server that lists Developer API models only", async () => {
    expect(await fetchEditorModels("https://x/api/v1", "k", answer({ data: [{ id: "a", name: "A" }] }))).toBeNull();
  });

  it("fails with the status for a refused key", async () => {
    await expect(fetchEditorModels("https://x/api/v1", "k", answer({}, 401))).rejects.toThrow("401");
  });

  it("names the lowest plan that includes a model", () => {
    expect(lowestPlan(["premium", "pro"])).toBe("pro");
    expect(lowestPlan([])).toBeNull();
  });
});
