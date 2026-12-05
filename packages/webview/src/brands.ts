import { BRAND_MARKS } from "./brandData";
import { markSvg } from "./mark";
import { escapeHtml } from "./markdown";

/**
 * Whose model is this? The catalog carries no maker, so it is read from the model's id and name,
 * then from the provider it is reached through. Ditfa's own models are checked first and always
 * wear the Ditfa mark: nothing may guess a maker behind them. A mark is shown in its maker's
 * colours on a white tile; a maker with a single-colour mark gets a tile in its house colours.
 */

export type BrandId = keyof typeof BRAND_MARKS | "ditfa";

/** A segment of an id such as `fa-2`, `ditfa/tem-pro` or `helixfa`: the name, then no further letter. */
const DITFA_OWN = /(^|[/:_\s-])(helixfa|helix|fa|tem)(?![a-z])/i;

/** Model families, most specific first. Tested against the id and the label together. */
const FAMILIES: [RegExp, BrandId][] = [
  [/claude/, "claude"],
  [/anthropic/, "anthropic"],
  [/gemini|gemma/, "gemini"],
  [/deepseek/, "deepseek"],
  [/grok/, "grok"],
  [/\bxai\b|x-ai/, "xai"],
  [/gpt|chatgpt|openai|codex|davinci|(^|[/\s])o[134](-|$|\s)/, "openai"],
  [/llama|meta-|\bmeta\b/, "meta"],
  [/mistral|mixtral|codestral|devstral|magistral|ministral|pixtral/, "mistral"],
  [/qwen|qwq/, "qwen"],
  [/kimi|moonshot/, "kimi"],
  [/\bglm|zhipu|z-ai|\bzai\b/, "zai"],
  [/minimax|abab/, "minimax"],
  [/cohere|command-r|command-a|\baya\b/, "cohere"],
  [/perplexity|sonar|pplx/, "perplexity"],
  [/\bnova\b|amazon|titan/, "nova"],
  [/\bphi-?\d|microsoft/, "microsoft"],
  [/nvidia|nemotron/, "nvidia"],
  [/doubao/, "doubao"],
  [/ernie|baidu/, "baidu"],
  [/hunyuan/, "hunyuan"],
  [/\byi-/, "yi"],
  [/\bstep-\d|stepfun/, "stepfun"],
  [/jamba|ai21/, "ai21"],
  [/\blfm|liquid/, "liquid"],
  [/mercury|inception/, "inception"],
  [/google|palm/, "google"],
  [/ditfa/, "ditfa"],
];

/** The way a model is reached, used when its name says nothing. */
const PROVIDERS: [RegExp, BrandId][] = [
  [/^ditfa$/, "ditfa"],
  [/openai/, "openai"],
  [/anthropic/, "anthropic"],
  [/gemini|google/, "gemini"],
  [/deepseek/, "deepseek"],
  [/openrouter/, "openrouter"],
  [/ollama/, "ollama"],
  [/lm-?studio/, "lmstudio"],
  [/groq/, "groq"],
  [/together/, "together"],
  [/fireworks/, "fireworks"],
  [/cerebras/, "cerebras"],
  [/copilot|github/, "githubcopilot"],
  [/azure/, "azure"],
  [/bedrock/, "bedrock"],
  [/xai|x-ai/, "xai"],
  [/mistral/, "mistral"],
];

const NAMES: Record<BrandId, string> = {
  ditfa: "Ditfa",
  openai: "OpenAI",
  claude: "Anthropic",
  anthropic: "Anthropic",
  gemini: "Google",
  google: "Google",
  deepseek: "DeepSeek",
  grok: "xAI",
  xai: "xAI",
  meta: "Meta",
  mistral: "Mistral AI",
  qwen: "Alibaba Qwen",
  kimi: "Moonshot AI",
  zai: "Z.ai",
  minimax: "MiniMax",
  cohere: "Cohere",
  perplexity: "Perplexity",
  nova: "Amazon",
  microsoft: "Microsoft",
  nvidia: "NVIDIA",
  doubao: "Doubao",
  baidu: "Baidu",
  hunyuan: "Tencent Hunyuan",
  yi: "01.AI",
  stepfun: "StepFun",
  ai21: "AI21 Labs",
  liquid: "Liquid AI",
  inception: "Inception",
  ollama: "Ollama",
  lmstudio: "LM Studio",
  openrouter: "OpenRouter",
  groq: "Groq",
  together: "Together AI",
  fireworks: "Fireworks AI",
  cerebras: "Cerebras",
  githubcopilot: "GitHub Copilot",
  azure: "Azure",
  bedrock: "Amazon Bedrock",
};

export function brandForModel(id: string, label?: string | null, provider?: string | null): BrandId | null {
  const text = `${id} ${label ?? ""}`.toLowerCase();
  // Only what Ditfa serves can be Ditfa's own: a local model called "llama-fa" is not.
  const fromDitfa = !provider || /ditfa/i.test(provider) || /(^|[/:])ditfa[/:]/i.test(id);
  if (fromDitfa && (DITFA_OWN.test(id) || (label && DITFA_OWN.test(label)))) {
    return "ditfa";
  }
  for (const [pattern, brand] of FAMILIES) {
    if (pattern.test(text)) return brand;
  }
  return provider ? brandForProvider(provider) : null;
}

export function brandForProvider(provider: string): BrandId | null {
  const text = provider.toLowerCase();
  for (const [pattern, brand] of PROVIDERS) {
    if (pattern.test(text)) return brand;
  }
  return null;
}

export function brandName(brand: BrandId): string {
  return NAMES[brand];
}

let copies = 0;

/** Whether the maker publishes a colour mark; the others are single-colour by their owners' design. */
export function brandHasColor(brand: BrandId): boolean {
  return brand === "ditfa" || BRAND_MARKS[brand].color;
}

export function brandSvg(brand: BrandId): string {
  if (brand === "ditfa") {
    return markSvg("none", "brand-mark");
  }
  const mark = BRAND_MARKS[brand];
  if (!mark.color) {
    return `<svg class="brand-mark" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true" focusable="false">${mark.body}</svg>`;
  }
  // Gradients and masks are found by id, and the same mark is on the page many times, some of
  // them inside a closed menu: each copy gets ids of its own.
  copies += 1;
  const body = mark.body.replace(/bm-[a-z0-9]+-[A-Za-z0-9]+/g, (id) => `${id}-${copies}`);
  return `<svg class="brand-mark color" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** Two letters for a model with no known maker: "Sky Large" -> "SL", "x-5" -> "X5". */
export function modelInitials(label: string): string {
  const words = label.replace(/[^A-Za-z0-9 .-]/g, " ").split(/[\s.-]+/).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => word[0] ?? "");
  return (letters.join("") || "?").toUpperCase();
}

/** The badge in front of a model: its maker's mark, or its initials. */
export function modelBadge(id: string, label: string, provider?: string | null, extraClass = ""): string {
  const brand = brandForModel(id, label, provider);
  const cls = `model-avatar${extraClass ? ` ${extraClass}` : ""}`;
  if (!brand) {
    return `<span class="${cls}">${escapeHtml(modelInitials(label))}</span>`;
  }
  const tone = brandHasColor(brand) ? "is-color" : "is-mono";
  return `<span class="${cls} has-brand ${tone} brand-${brand}" title="${escapeHtml(brandName(brand))}">${brandSvg(brand)}</span>`;
}

export function providerBadge(provider: string): string {
  const brand = brandForProvider(provider);
  return brand ? `<span class="provider-mark ${brandHasColor(brand) ? "is-color" : "is-mono"} brand-${brand}">${brandSvg(brand)}</span>` : "";
}
