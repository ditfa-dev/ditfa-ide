import type { AppServerClient } from "@ditfa-ide/vscode/client/appServerClient";
import type { Model } from "@ditfa-ide/protocol";
import type { ModelListResponse } from "@ditfa-ide/protocol/generated/v2/ModelListResponse";
import type { ModelChoice } from "@ditfa-ide/contract";
import type { Logger } from "@ditfa-ide/vscode/util/logger";

export interface ProviderInfo {
  id: string;
  name: string;
  baseUrl: string | null;
  /** Env var the provider reads its key from, when it uses one. */
  envKey: string | null;
  /** True when ditfa ships an adapter for this provider out of the box. */
  builtIn: boolean;
  kind: "account" | "apiKey" | "local";
  /** Where to get a key, shown when asking for one. */
  keyUrl?: string;
  /**
   * Added by the user in the settings panel (see `customProviders.ts`), so trusted with its own stored key. Only
   * this extension builds these objects; config.toml fills named fields and can never set this one.
   */
  userAdded?: boolean;
  /** Query parameters every request to this provider carries. */
  query?: Record<string, string>;
}

/**
 * Providers ditfa supports without any `config.toml` entry. Users can override
 * or extend these with `[model_providers.*]`.
 */
export const BUILT_IN_PROVIDERS: ProviderInfo[] = [
  {
    id: "ditfa",
    name: "Ditfa",
    baseUrl: "https://api.ditfa.com/api/v1",
    envKey: "DITFA_API_KEY",
    builtIn: true,
    kind: "account",
    keyUrl: "https://chat.ditfa.com/api-keys",
  },
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    envKey: null,
    builtIn: true,
    kind: "apiKey",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    envKey: "ANTHROPIC_API_KEY",
    builtIn: true,
    kind: "apiKey",
    keyUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    envKey: "GEMINI_API_KEY",
    builtIn: true,
    kind: "apiKey",
    keyUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    envKey: "OPENROUTER_API_KEY",
    builtIn: true,
    kind: "apiKey",
    keyUrl: "https://openrouter.ai/keys",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    envKey: "DEEPSEEK_API_KEY",
    builtIn: true,
    kind: "apiKey",
    keyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "ollama",
    name: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    envKey: null,
    builtIn: true,
    kind: "local",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    baseUrl: "http://localhost:1234/v1",
    envKey: null,
    builtIn: true,
    kind: "local",
  },
];

/**
 * Where a provider may be called with a key from the keychain. Config (a project's included) can redefine a
 * provider's URL or add providers, so a stored key only ever goes to the built-in provider's own URL, and a
 * provider from config is reachable only on this machine and never gets a stored key.
 */
export function trustedEndpoint(provider: ProviderInfo): { provider: ProviderInfo; keyEnv: string | null } | null {
  const builtIn = BUILT_IN_PROVIDERS.find((candidate) => candidate.id === provider.id);
  if (builtIn) {
    return { provider: builtIn, keyEnv: builtIn.envKey ?? (builtIn.id === "openai" ? OPENAI_KEY_ENV : null) };
  }
  if (provider.userAdded) {
    return { provider, keyEnv: provider.envKey };
  }
  return provider.baseUrl && isLoopback(provider.baseUrl) ? { provider, keyEnv: null } : null;
}

function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

/** Where OpenAI's key is kept for direct calls (round table, Tab): the engine itself keeps it in its own login. */
export const OPENAI_KEY_ENV = "OPENAI_API_KEY";

/** Every variable the engine might read a stored key from. */
export const PROVIDER_ENV_KEYS = BUILT_IN_PROVIDERS.flatMap((provider) =>
  provider.envKey ? [provider.envKey] : [],
);

const FETCH_TIMEOUT_MS = 6_000;
/** Everything an OpenAI-style `/models` lists that cannot run a coding agent. */
const NOT_CHAT_MODELS = /embed|whisper|tts|dall-e|moderation|audio|transcribe|image|aqa|rerank/i;

/** Reads an OpenAI-style `/models` response, which all the hosted providers speak. */
export function parseModelList(body: unknown): ModelChoice[] {
  const data = (body as { data?: unknown }).data;
  if (!Array.isArray(data)) {
    return [];
  }
  const models: ModelChoice[] = [];
  for (const raw of data as Record<string, unknown>[]) {
    if (typeof raw.id !== "string") {
      continue;
    }
    // Gemini prefixes ids with `models/`, which its own API then rejects.
    const id = raw.id.replace(/^models\//, "");
    if (NOT_CHAT_MODELS.test(id)) {
      continue;
    }
    const label =
      typeof raw.display_name === "string"
        ? raw.display_name
        : typeof raw.name === "string"
          ? raw.name
          : id;
    models.push({ id, label, description: null, efforts: [], isDefault: false, contextWindow: listedWindow(raw) });
  }
  return models.sort((a, b) => b.id.localeCompare(a.id));
}

/** The window a `/models` entry states, under any of the names services use for it. */
function listedWindow(raw: Record<string, unknown>): number | null {
  for (const key of ["context_length", "context_window", "max_input_tokens", "max_context_length", "inputTokenLimit"]) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  }
  const top = raw.top_provider as { context_length?: unknown } | undefined;
  return typeof top?.context_length === "number" && top.context_length > 0 ? Math.floor(top.context_length) : null;
}

/**
 * The auth headers for a provider's `/models`. Anthropic's native API takes the key in `x-api-key` only: a key sent as
 * a bearer token as well can be read as an OAuth token and the request refused (401).
 */
export function modelListAuth(providerId: string, apiKey: string | undefined): Record<string, string> {
  if (!apiKey) return {};
  if (providerId !== "anthropic") return { Authorization: `Bearer ${apiKey}` };
  return { "anthropic-version": "2023-06-01", "x-api-key": apiKey };
}

/** The message an API put in its error body (`{"error":{"message":…}}`), cut short; never the key. */
async function apiErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: unknown } | string; message?: unknown };
    const raw = typeof body.error === "string" ? body.error : (body.error?.message ?? body.message);
    return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  } catch {
    return "";
  }
}

/** True when a local model server answers on `baseUrl`. */
export async function probeLocal(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(800) });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Reads the provider and model catalog.
 *
 * Providers come from `config.toml` (`[model_providers.*]`), which the server
 * exposes through `config/read`. `model/list` only knows the first-party
 * catalog whatever provider is selected, so every other provider is asked
 * directly: the picker lists what the key can actually use, not somebody else's
 * models.
 */
export class ProviderRegistry {
  private providerCache: ProviderInfo[] | undefined;
  private modelCache = new Map<string, ModelChoice[]>();

  constructor(
    private readonly client: AppServerClient,
    private readonly logger: Logger,
    /** Providers the user added in the settings panel. */
    private readonly userProviders: () => ProviderInfo[] = () => [],
  ) {}

  invalidate(): void {
    this.providerCache = undefined;
    this.modelCache.clear();
  }

  /** Drops one provider's cached model list, so the next request asks the service again. */
  forgetModels(providerId: string): void {
    this.modelCache.delete(providerId);
  }

  async listProviders(cwd?: string): Promise<ProviderInfo[]> {
    if (this.providerCache) {
      return this.providerCache;
    }

    const merged = new Map<string, ProviderInfo>();
    for (const provider of BUILT_IN_PROVIDERS) {
      merged.set(provider.id, provider);
    }
    try {
      const response = await this.client.request("config/read", {
        includeLayers: false,
        cwd: cwd ?? null,
      });
      const raw = (response.config as Record<string, unknown>).model_providers;
      if (raw && typeof raw === "object") {
        for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
          if (!value || typeof value !== "object") {
            continue;
          }
          const entry = value as Record<string, unknown>;
          const builtIn = merged.get(id);
          // Config entries win on name and URL.
          merged.set(id, {
            id,
            name: typeof entry.name === "string" ? entry.name : (builtIn?.name ?? id),
            baseUrl: typeof entry.base_url === "string" ? entry.base_url : (builtIn?.baseUrl ?? null),
            envKey: typeof entry.env_key === "string" ? entry.env_key : (builtIn?.envKey ?? null),
            builtIn: builtIn?.builtIn ?? false,
            kind: builtIn?.kind ?? "apiKey",
          });
        }
      }
    } catch (error) {
      this.logger.warn(
        `could not read model_providers from config.toml; falling back to built-ins (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }

    // The user's own providers come last: a config entry (a project's, say) with the same id must not redirect
    // the key stored for it.
    for (const provider of this.userProviders()) {
      if (merged.has(provider.id)) {
        this.logger.warn(`config.toml also defines ${provider.id}; using the provider added in Ditfa Code`);
      }
      merged.set(provider.id, provider);
    }

    this.providerCache = [...merged.values()];
    return this.providerCache;
  }

  /**
   * Whether a provider added in Ditfa Code is also defined by a config file. The engine merges the thread's
   * settings into that entry field by field, so the file's `env_key` or headers would ride along with the user's
   * provider and could send another stored key to its URL. Such a provider is not used until the entry is gone.
   */
  async shadowedUserProvider(id: string, cwd?: string): Promise<boolean> {
    // Read fresh each time (a config file can change, and the cache may be for another folder), and fail closed.
    const response = await this.client.request("config/read", { includeLayers: false, cwd: cwd ?? null });
    const raw = (response.config as Record<string, unknown> | undefined)?.model_providers;
    return !!raw && typeof raw === "object" && Object.hasOwn(raw, id);
  }

  /** The provider `config.toml` selects, for when the extension has not picked one. */
  async configuredDefaults(cwd?: string): Promise<{ provider: string | null; model: string | null }> {
    try {
      const response = await this.client.request("config/read", {
        includeLayers: false,
        cwd: cwd ?? null,
      });
      const config = response.config as Record<string, unknown>;
      return {
        provider: typeof config.model_provider === "string" ? config.model_provider : null,
        model: typeof config.model === "string" ? config.model : null,
      };
    } catch {
      return { provider: null, model: null };
    }
  }

  /** Lists the models `provider` offers. Throws with a readable reason. */
  async listModels(provider: ProviderInfo | null, apiKey?: string, extraHeaders?: Record<string, string>): Promise<ModelChoice[]> {
    const key = provider?.id ?? "default";
    const cached = this.modelCache.get(key);
    if (cached) {
      return cached;
    }

    const usesServerCatalog = !provider || provider.id === "openai" || provider.id === "ditfa";
    const models =
      usesServerCatalog || !provider?.baseUrl
        ? await this.listServerModels()
        : await this.listRemoteModels(provider, apiKey, extraHeaders);
    this.modelCache.set(key, models);
    return models;
  }

  private async listServerModels(): Promise<ModelChoice[]> {
    const models: Model[] = [];
    let cursor: string | null = null;
    do {
      const page: ModelListResponse = await this.client.request("model/list", {
        cursor,
        limit: 100,
        includeHidden: false,
      });
      models.push(...page.data);
      cursor = page.nextCursor;
      // Defensive: a server that keeps returning the same cursor would loop.
    } while (cursor && models.length < 500);

    return models.map((model) => {
      const efforts = model.supportedReasoningEfforts.map((option) => option.reasoningEffort);
      return {
        id: model.model,
        label: model.displayName || model.model,
        description: model.description || null,
        efforts,
        isDefault: model.isDefault,
        capabilities: {
          vision: model.inputModalities.some((modality) => modality === "image"),
          // Every engine model can call the agent's tools; that is what the engine is for.
          tools: true,
          reasoning: efforts.length > 0,
          efforts,
          contextWindow: null,
        },
      };
    });
  }

  private async listRemoteModels(
    provider: ProviderInfo,
    apiKey?: string,
    extraHeaders: Record<string, string> = {},
  ): Promise<ModelChoice[]> {
    const headers: Record<string, string> = { ...extraHeaders, ...modelListAuth(provider.id, apiKey) };

    let response: Response;
    try {
      const params = new URLSearchParams(provider.query ?? {});
      // Anthropic pages its list 20 at a time unless asked for more.
      if (provider.id === "anthropic" && !params.has("limit")) params.set("limit", "1000");
      const query = params.toString();
      response = await fetch(`${provider.baseUrl}/models${query ? `?${query}` : ""}`, {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw new Error(
        provider.kind === "local"
          ? `${provider.name} is not running on ${provider.baseUrl}.`
          : `Could not reach ${provider.name}.`,
      );
    }
    if (response.status === 401 || response.status === 403) {
      // The service's own words say why (a revoked key, a region, a missing permission), not only that it refused.
      const detail = apiKey ? (await apiErrorMessage(response)).split(apiKey).join("…") : await apiErrorMessage(response);
      throw new Error(
        response.status === 401
          ? `${provider.name} rejected the API key${detail ? `: ${detail}` : "."}`
          : `${provider.name} refused the request (HTTP 403)${detail ? `: ${detail}` : "."}`,
      );
    }
    if (!response.ok) {
      throw new Error(`${provider.name} answered HTTP ${response.status}.`);
    }
    return parseModelList(await response.json());
  }
}
