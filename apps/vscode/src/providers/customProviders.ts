import type * as vscode from "vscode";

import {
  customProviderProblem,
  parseHeaderLines,
  parseModelIds,
  parseProviderUrl,
  SAVED_HEADER_VALUE,
  type CustomProviderInput,
  type WireApi,
} from "@ditfa-ide/contract/customProvider";
import type { JsonValue } from "@ditfa-ide/protocol/generated/serde_json/JsonValue";
import type { ApiKeys } from "@ditfa-ide/vscode/account/apiKeys";
import { BUILT_IN_PROVIDERS, type ProviderInfo } from "./providerRegistry";

/**
 * Model services the user added in the settings panel. The definition lives in the editor's global state, its key
 * and header values in the keychain. Nothing is written to config.toml: each thread gets the definition as
 * per-thread engine config (`model_providers.<id>.*`), and the secrets reach the engine as environment variables on
 * the process this extension spawns, the way built-in keys do.
 */
export interface CustomProviderRecord {
  /** `custom-<slug>`: never a built-in id, and kept when the provider is renamed. */
  id: string;
  name: string;
  /** Without a query string or trailing slash; the engine appends `/chat/completions` or `/responses`. */
  baseUrl: string;
  /** Added to every request (Azure's `api-version`, say). */
  query: Record<string, string>;
  wireApi: WireApi;
  /** In order: header `i` is read from `headerEnv(id, i)`. */
  headerNames: string[];
  /** Typed when added, listed when the service has no `/models`. */
  models: string[];
  hasKey: boolean;
}

const STATE_KEY = "ditfa.customProviders";
export const CUSTOM_PREFIX = "custom-";
const MAX_PROVIDERS = 32;

function envStem(id: string): string {
  return `DITFA_CUSTOM_${id.slice(CUSTOM_PREFIX.length).toUpperCase().replace(/-/g, "_")}`;
}

/** The variable the engine reads the key from (`Authorization: Bearer`). */
export function customKeyEnv(id: string): string {
  return `${envStem(id)}_KEY`;
}

export function customHeaderEnv(id: string, index: number): string {
  return `${envStem(id)}_H${index}`;
}

/** A new id from the name: lowercase letters, digits and dashes, unique among `taken`. */
export function customProviderId(name: string, taken: ReadonlySet<string>): string {
  const slug =
    name
      .normalize("NFKD")
      // Accents fall away rather than splitting a word: "Über" is "uber".
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24)
      .replace(/-+$/, "") || "provider";
  let id = `${CUSTOM_PREFIX}${slug}`;
  for (let n = 2; taken.has(id); n++) id = `${CUSTOM_PREFIX}${slug}-${n}`;
  return id;
}

/** The URL as the user typed it back, query included, for the edit form. */
export function displayUrl(record: Pick<CustomProviderRecord, "baseUrl" | "query">): string {
  const query = new URLSearchParams(record.query).toString();
  return query ? `${record.baseUrl}?${query}` : record.baseUrl;
}

export function customProviderInfo(record: CustomProviderRecord): ProviderInfo {
  return {
    id: record.id,
    name: record.name,
    baseUrl: record.baseUrl,
    // No key, no variable: the engine refuses a provider whose env_key is unset.
    envKey: record.hasKey ? customKeyEnv(record.id) : null,
    builtIn: false,
    kind: "apiKey",
    userAdded: true,
    ...(Object.keys(record.query).length > 0 ? { query: record.query } : {}),
  };
}

/** Per-thread engine config defining every custom provider, so any of them can start or resume a thread. */
export function customProviderConfig(records: readonly CustomProviderRecord[]): Record<string, JsonValue> {
  const config: Record<string, JsonValue> = {};
  for (const record of records) {
    const at = `model_providers.${record.id}`;
    config[`${at}.name`] = record.name;
    config[`${at}.base_url`] = record.baseUrl;
    config[`${at}.wire_api`] = record.wireApi;
    if (record.hasKey) config[`${at}.env_key`] = customKeyEnv(record.id);
    if (Object.keys(record.query).length > 0) config[`${at}.query_params`] = { ...record.query };
    if (record.headerNames.length > 0) {
      // Values stay in the environment: thread config can end up in the engine's session files.
      config[`${at}.env_http_headers`] = Object.fromEntries(
        record.headerNames.map((name, index) => [name, customHeaderEnv(record.id, index)]),
      );
    }
  }
  return config;
}

/** Every variable custom providers read, for the engine's environment. */
export function customEnvNames(records: readonly CustomProviderRecord[]): string[] {
  return records.flatMap((record) => [
    customKeyEnv(record.id),
    ...record.headerNames.map((_name, index) => customHeaderEnv(record.id, index)),
  ]);
}

/** A stored list is read defensively: anything that does not look like a record is dropped. */
function readRecords(raw: unknown): CustomProviderRecord[] {
  if (!Array.isArray(raw)) return [];
  const strings = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string");
  return raw.filter(
    (item): item is CustomProviderRecord =>
      !!item &&
      typeof item === "object" &&
      typeof item.id === "string" &&
      /^custom-[a-z0-9-]+$/.test(item.id) &&
      typeof item.name === "string" &&
      typeof item.baseUrl === "string" &&
      (item.wireApi === "chat" || item.wireApi === "responses") &&
      !!item.query &&
      typeof item.query === "object" &&
      strings(item.headerNames) &&
      strings(item.models) &&
      typeof item.hasKey === "boolean",
  );
}

export class CustomProviderStore {
  constructor(
    private readonly state: vscode.Memento,
    private readonly keys: ApiKeys,
  ) {}

  list(): CustomProviderRecord[] {
    return readRecords(this.state.get(STATE_KEY));
  }

  find(id: string): CustomProviderRecord | undefined {
    return this.list().find((record) => record.id === id);
  }

  providerInfos(): ProviderInfo[] {
    return this.list().map(customProviderInfo);
  }

  envNames(): string[] {
    return customEnvNames(this.list());
  }

  /** The saved header values, by name, for the extension's own calls (listing models). */
  async headerValues(record: CustomProviderRecord): Promise<Record<string, string>> {
    const headers: Record<string, string> = {};
    for (const [index, name] of record.headerNames.entries()) {
      const value = await this.keys.get(customHeaderEnv(record.id, index));
      if (value) headers[name] = value;
    }
    return headers;
  }

  /**
   * Adds a provider, or edits `editingId`. `engineChanged` says the running engine has an outdated view: a key or
   * header value changed (it reads them at start), or the definition an open thread was started or resumed with.
   */
  async save(
    input: CustomProviderInput,
    editingId?: string,
  ): Promise<{ record: CustomProviderRecord; engineChanged: boolean }> {
    const records = this.list();
    const previous = editingId === undefined ? undefined : records.find((record) => record.id === editingId);
    if (editingId !== undefined && !previous) throw new Error("That provider no longer exists.");
    if (!previous && records.length >= MAX_PROVIDERS) throw new Error(`Add at most ${MAX_PROVIDERS} providers.`);

    const others = records.filter((record) => record.id !== previous?.id);
    const problem = customProviderProblem(
      input,
      others.map((record) => record.name),
      previous?.headerNames ?? [],
    );
    if (problem) throw new Error(problem.message);
    const url = parseProviderUrl(input.baseUrl);
    const headers = parseHeaderLines(input.headers);
    const models = parseModelIds(input.models);
    if ("problem" in url || "problem" in headers || "problem" in models) throw new Error("Check the form and try again.");

    const taken = new Set([...BUILT_IN_PROVIDERS.map((provider) => provider.id), ...others.map((record) => record.id)]);
    const id = previous?.id ?? customProviderId(input.name, taken);

    // Header values: a line left as `Name: (saved)` keeps what the keychain holds.
    const oldValues = previous ? await this.headerValues(previous) : {};
    const values: string[] = [];
    for (const header of headers.headers) {
      const saved = Object.entries(oldValues).find(([name]) => name.toLowerCase() === header.name.toLowerCase())?.[1];
      const value = header.value === SAVED_HEADER_VALUE ? saved : header.value;
      if (!value) throw new Error(`Enter a value for ${header.name}.`);
      values.push(value);
    }

    let secretsChanged = false;
    const key = input.key.trim();
    if (key) {
      secretsChanged = key !== (await this.keys.get(customKeyEnv(id)));
      await this.keys.set(customKeyEnv(id), key);
    }
    const names = headers.headers.map((header) => header.name);
    for (const [index, value] of values.entries()) {
      const env = customHeaderEnv(id, index);
      if ((await this.keys.get(env)) !== value) {
        secretsChanged = true;
        await this.keys.set(env, value);
      }
    }
    for (let index = names.length; index < (previous?.headerNames.length ?? 0); index++) {
      await this.keys.delete(customHeaderEnv(id, index));
      secretsChanged = true;
    }
    if (previous && previous.headerNames.join("\n") !== names.join("\n")) secretsChanged = true;

    const record: CustomProviderRecord = {
      id,
      name: input.name.trim(),
      baseUrl: url.baseUrl,
      query: url.query,
      wireApi: input.wireApi,
      headerNames: names,
      models: models.models,
      hasKey: Boolean(key) || (previous?.hasKey ?? false),
    };
    const next = previous ? records.map((item) => (item.id === id ? record : item)) : [...records, record];
    await this.state.update(STATE_KEY, next);
    const definitionChanged =
      !!previous &&
      (previous.baseUrl !== record.baseUrl ||
        previous.wireApi !== record.wireApi ||
        previous.hasKey !== record.hasKey ||
        JSON.stringify(previous.query) !== JSON.stringify(record.query));
    return { record, engineChanged: secretsChanged || definitionChanged };
  }

  /** Removes the provider and its secrets. Returns what was removed, or undefined. */
  async remove(id: string): Promise<CustomProviderRecord | undefined> {
    const records = this.list();
    const record = records.find((item) => item.id === id);
    if (!record) return undefined;
    await this.state.update(
      STATE_KEY,
      records.filter((item) => item.id !== id),
    );
    for (const env of customEnvNames([record])) await this.keys.delete(env);
    return record;
  }

  /** Forgets the key; the provider stays, without one. */
  async clearKey(id: string): Promise<boolean> {
    const records = this.list();
    const record = records.find((item) => item.id === id);
    if (!record?.hasKey) return false;
    await this.keys.delete(customKeyEnv(id));
    await this.state.update(
      STATE_KEY,
      records.map((item) => (item.id === id ? { ...item, hasKey: false } : item)),
    );
    return true;
  }
}
