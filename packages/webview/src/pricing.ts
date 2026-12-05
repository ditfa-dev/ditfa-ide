import type { ActivityMeta, ModelPrice, UsageMark } from "@ditfa-ide/contract";

import { brandForModel } from "./brands";
import { formatTokens } from "./markdown";

/**
 * A rough cost for a stretch of work, from the model's public API price (USD per million tokens).
 * It is an estimate and says so: a plan bills credits, a local model costs nothing, and prices
 * change. The user's own prices in `ditfa.activity.prices` come first.
 *
 * Anthropic's prices come from its published table (November 2026). The others are the makers'
 * list prices as last known, not checked live: treat them as a guide, and put exact ones in
 * `ditfa.activity.prices`. Patterns run most specific first; ids may be `5-5` or `5.5`.
 */
const PRICES: [RegExp, ModelPrice][] = [
  // Anthropic
  [/(fable|mythos)-5[.-]2/, { input: 8, output: 40, cachedInput: 0.2 }],
  [/fable|mythos/, { input: 10, output: 50 }],
  [/opus-5[.-]5/, { input: 4, output: 20, cachedInput: 0.2 }],
  [/opus-(5|4[.-][5-9])/, { input: 5, output: 25 }],
  [/opus/, { input: 15, output: 75 }],
  [/sonnet-5/, { input: 2, output: 10 }],
  [/haiku-5/, { input: 0.1, output: 0.5 }],
  [/haiku-4/, { input: 1, output: 5 }],
  [/haiku/, { input: 0.8, output: 4 }],
  [/sonnet|claude/, { input: 3, output: 15 }],
  // OpenAI
  [/gpt-5[.\d-]*-?nano/, { input: 0.05, output: 0.4 }],
  [/gpt-5[.\d-]*-?mini|codex-mini/, { input: 0.25, output: 2 }],
  [/gpt-5[.\d-]*-?pro/, { input: 15, output: 120 }],
  [/gpt-5|codex/, { input: 1.25, output: 10 }],
  [/gpt-4\.1-nano/, { input: 0.1, output: 0.4 }],
  [/gpt-4\.1-mini/, { input: 0.4, output: 1.6 }],
  [/gpt-4\.1/, { input: 2, output: 8 }],
  [/gpt-4o-mini/, { input: 0.15, output: 0.6 }],
  [/gpt-4o/, { input: 2.5, output: 10 }],
  [/gpt-oss/, { input: 0.1, output: 0.5 }],
  [/(^|[/\s])o4-mini|(^|[/\s])o3-mini/, { input: 1.1, output: 4.4 }],
  [/(^|[/\s])o3/, { input: 2, output: 8 }],
  // Google
  [/gemini-[3-9][.\d]*-pro/, { input: 2, output: 12 }],
  [/gemini-[\d.]+-flash-lite/, { input: 0.1, output: 0.4 }],
  [/gemini-[3-9][.\d]*-flash/, { input: 0.5, output: 3 }],
  [/gemini-[\d.]+-flash/, { input: 0.3, output: 2.5 }],
  [/gemini.*pro/, { input: 1.25, output: 10 }],
  [/gemma/, { input: 0.1, output: 0.2 }],
  // Others
  [/deepseek/, { input: 0.28, output: 0.42, cachedInput: 0.028 }],
  [/grok-code|grok-[\d.]+-fast|grok.*fast/, { input: 0.2, output: 1.5 }],
  [/grok/, { input: 3, output: 15 }],
  [/codestral/, { input: 0.3, output: 0.9 }],
  [/devstral|mistral-medium|magistral-medium/, { input: 0.4, output: 2 }],
  [/mistral-large/, { input: 0.5, output: 1.5 }],
  [/mistral-small|ministral/, { input: 0.1, output: 0.3 }],
  [/qwen3?-max/, { input: 1.2, output: 6 }],
  [/qwen.*coder/, { input: 0.3, output: 1.5 }],
  [/qwen|qwq/, { input: 0.2, output: 0.8 }],
  [/kimi|moonshot/, { input: 0.6, output: 2.5 }],
  [/glm/, { input: 0.6, output: 2.2 }],
  [/minimax/, { input: 0.3, output: 1.2 }],
  [/llama/, { input: 0.2, output: 0.6 }],
];

/** Providers that run on the user's own computer: their models cost nothing to call. */
const LOCAL = /ollama|lm-?studio|llama\.?cpp|local/i;

/** USD per million tokens, or null when there is no public price to go by. */
export function priceFor(model: string | null, provider: string | null, own: Record<string, ModelPrice> = {}): ModelPrice | null {
  if (!model) return null;
  const id = model.toLowerCase();
  const mine = own[id] ?? own[id.split("/").pop() ?? id];
  if (mine) return mine;
  if (provider && LOCAL.test(provider)) return { input: 0, output: 0 };
  // Ditfa's own models have no public API price, and nothing may guess one from a maker.
  if (brandForModel(model, null, provider) === "ditfa") return null;
  for (const [pattern, price] of PRICES) {
    if (pattern.test(id)) return price;
  }
  return null;
}

/** Tokens between two marks: input (cached included), cached input, output. */
export function spentBetween(from: UsageMark | undefined, to: UsageMark | undefined): UsageMark | null {
  if (!from || !to) return null;
  const spent: UsageMark = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  return spent.every((value) => value >= 0) ? spent : null;
}

export function totalTokens(spent: UsageMark): number {
  return spent[0] + spent[2];
}

export function estimateCost(spent: UsageMark, price: ModelPrice): number {
  const cached = Math.min(spent[1], spent[0]);
  const fresh = spent[0] - cached;
  const cachedPrice = price.cachedInput ?? price.input / 10;
  return (fresh * price.input + cached * cachedPrice + spent[2] * price.output) / 1_000_000;
}

export function formatCost(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return "<$0.01";
  if (usd < 10) return `$${usd.toFixed(2)}`;
  return `$${Math.round(usd)}`;
}

/** The short line beside a stretch of work or under a turn: "1m 12s · 18.4k tokens · ~$0.21". */
export function metaParts(
  meta: ActivityMeta,
  durationMs: number | null,
  spent: UsageMark | null,
  price: ModelPrice | null,
  formatDuration: (ms: number) => string,
): string[] {
  const parts: string[] = [];
  if (meta.time && durationMs !== null && durationMs >= 1000) parts.push(formatDuration(durationMs));
  if (meta.tokens && spent && totalTokens(spent) > 0) parts.push(`${formatTokens(totalTokens(spent))} tokens`);
  if (meta.cost && spent && price && totalTokens(spent) > 0) {
    const cost = formatCost(estimateCost(spent, price));
    // "<$0.01" is already an estimate; "~<$0.01" reads as a typo.
    parts.push(cost.startsWith("<") || cost === "$0" ? cost : `~${cost}`);
  }
  return parts;
}
