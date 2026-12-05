import { describe, expect, it } from "vitest";

import { cleanPrices, isPriceModelId, MAX_STEP_PRICES } from "@ditfa-ide/contract/settings";
import { renderSection } from "@ditfa-ide/webview/settings/sections";
import { readPriceForm } from "@ditfa-ide/webview/settings/preferences";
import { context, snapshot } from "./fixture";

const withPrices = (stepPrices: Record<string, { input: number; output: number; cachedInput?: number }>) =>
  context(snapshot({ agent: { ...snapshot().agent, showStepCost: true, stepPrices } }));

describe("your prices", () => {
  it("lists each price with a labelled remove button, and a form to add one", () => {
    const html = renderSection(withPrices({ "my-model": { input: 3, output: 15, cachedInput: 0.3 } }), "agent");
    expect(html).toContain("Your prices");
    expect(html).toContain("my-model");
    expect(html).toContain("$3 in · $15 out · $0.3 cached");
    expect(html).toContain('aria-label="Remove your price for my-model"');
    expect(html).toContain("data-add-price");
    expect(html).toContain('aria-label="Input price, USD per million tokens"');
  });

  it("stays out of the way while the estimate is off", () => {
    expect(renderSection(context(), "agent")).not.toContain("Your prices");
  });

  it("says what happens with none", () => {
    expect(renderSection(withPrices({}), "agent")).toContain("the estimate uses public list prices");
  });

  it("escapes model ids", () => {
    const html = renderSection(withPrices({ "<img src=x onerror=alert(1)>": { input: 1, output: 2 } }), "agent");
    expect(html).not.toContain("<img src=x");
  });
});

describe("cleanPrices", () => {
  it("keeps good rows, lower-cases ids and drops unknown fields", () => {
    expect(cleanPrices({ "GPT-5.5": { input: 1.25, output: 10, extra: 1 } })).toEqual({ "gpt-5.5": { input: 1.25, output: 10 } });
  });

  it("skips bad rows from a settings file, but refuses a bad message outright", () => {
    const mixed = { good: { input: 1, output: 2 }, bad: { input: -1, output: 2 }, "two words": { input: 1, output: 1 } };
    expect(cleanPrices(mixed)).toEqual({ good: { input: 1, output: 2 } });
    expect(cleanPrices(mixed, true)).toBeUndefined();
    expect(cleanPrices([], true)).toBeUndefined();
    expect(cleanPrices({ x: { input: 1, output: 1e9 } }, true)).toBeUndefined();
    const many = Object.fromEntries(Array.from({ length: MAX_STEP_PRICES + 1 }, (_, i) => [`m${i}`, { input: 1, output: 1 }]));
    expect(cleanPrices(many, true)).toBeUndefined();
  });

  it("knows a model id when it sees one", () => {
    for (const id of ["gpt-5.5", "anthropic/claude-opus-5-5", "qwen3:32b", "llama-3.1@q4"]) expect(isPriceModelId(id), id).toBe(true);
    for (const id of ["", " gpt", "a b", "<x>", "x".repeat(200)]) expect(isPriceModelId(id), id).toBe(false);
  });
});

describe("adding a price", () => {
  const form = (fields: Record<string, string>) => (part: string) => fields[part] ?? "";

  it("adds a row, lower-cased, with the cached price only when given", () => {
    expect(readPriceForm(form({ model: " GPT-5.5 ", input: "1.25", output: "10" }), {})).toEqual({
      prices: { "gpt-5.5": { input: 1.25, output: 10 } },
    });
    expect(readPriceForm(form({ model: "m", input: "0", output: "2", cached: "0.1" }), { a: { input: 1, output: 1 } })).toEqual({
      prices: { a: { input: 1, output: 1 }, m: { input: 0, output: 2, cachedInput: 0.1 } },
    });
  });

  it("says what to fix, one thing at a time", () => {
    const problem = (fields: Record<string, string>) => {
      const result = readPriceForm(form(fields), {});
      return "problem" in result ? result.problem : null;
    };
    expect(problem({})).toMatch(/model id/);
    expect(problem({ model: "two words", input: "1", output: "1" })).toMatch(/model's id/);
    expect(problem({ model: "m", input: "1" })).toMatch(/both/);
    expect(problem({ model: "m", input: "-1", output: "1" })).toMatch(/from 0 to/);
    expect(problem({ model: "m", input: "abc", output: "1" })).toMatch(/from 0 to/);
    expect(problem({ model: "m", input: "1", output: "1", cached: "99999" })).toMatch(/from 0 to/);
  });

  it("lets a full table change a price it already has, but not grow", () => {
    const full = Object.fromEntries(Array.from({ length: MAX_STEP_PRICES }, (_, i) => [`m${i}`, { input: 1, output: 1 }]));
    expect(readPriceForm(form({ model: "new", input: "1", output: "1" }), full)).toEqual({ problem: `Up to ${MAX_STEP_PRICES} prices can be set.` });
    const changed = readPriceForm(form({ model: "m0", input: "2", output: "3" }), full);
    expect("prices" in changed && changed.prices.m0).toEqual({ input: 2, output: 3 });
  });
});
