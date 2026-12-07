/**
 * A model service the user adds by hand: any endpoint that speaks OpenAI Chat Completions or Responses. The panel
 * and the host share these checks, so the form explains a problem in place and the host refuses the same input.
 */

/** `chat`: `POST <base>/chat/completions`. `responses`: `POST <base>/responses`. */
export type WireApi = "chat" | "responses";

/** What the add/edit form sends. `headers` and `models` are the raw text typed into their fields. */
export interface CustomProviderInput {
  name: string;
  baseUrl: string;
  wireApi: WireApi;
  /** Empty: no key, or (when editing) keep the saved one. */
  key: string;
  /** `Name: value`, one per line. */
  headers: string;
  /** Model ids, separated by commas or new lines. */
  models: string;
}

export interface CustomProviderProblem {
  field: "name" | "baseUrl" | "key" | "headers" | "models";
  message: string;
}

export interface ParsedHeader {
  name: string;
  value: string;
}

/**
 * Header values can be secrets (some gateways take their key in a header), so the panel never gets them back. When
 * editing, a saved header shows as `Name: (saved)`; leaving that line as it is keeps the saved value.
 */
export const SAVED_HEADER_VALUE = "(saved)";

export const CUSTOM_PROVIDER_LIMITS = {
  name: 40,
  url: 2048,
  queryParams: 8,
  headers: 16,
  headerName: 64,
  headerValue: 2048,
  models: 100,
  modelId: 200,
} as const;

/** RFC 9110 token characters: anything else cannot be a header name. */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Set by the HTTP client or by the key field; a header here would clash with them. */
const RESERVED_HEADERS = new Set(["host", "content-length", "content-type", "transfer-encoding", "connection", "authorization"]);
const CONTROL = /[\u0000-\u001f\u007f]/;
/** What people paste when they copy a full request URL; the engine adds these paths itself. */
const ENDPOINT_SUFFIX = /\/(chat\/completions|responses|completions|models)$/;

/**
 * Loopback and private-network hosts: a model server on this machine or the local network may use plain `http`.
 * Link-local addresses (cloud metadata lives there) are not included.
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "::1") return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  // fc00::/7, IPv6 unique local addresses.
  return /^f[cd][0-9a-f]{0,2}:/.test(host);
}

/** The base URL the engine appends paths to, and any query parameters it should add to every request. */
export function parseProviderUrl(text: string): { baseUrl: string; query: Record<string, string> } | { problem: string } {
  const raw = text.trim();
  if (!raw) return { problem: "Enter the service's base URL." };
  if (raw.length > CUSTOM_PROVIDER_LIMITS.url || CONTROL.test(raw) || /\s/.test(raw)) {
    return { problem: "Keep the URL to one line without spaces." };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { problem: "Enter a full URL, such as https://api.example.com/v1." };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { problem: "Use an https:// URL." };
  }
  if (url.protocol === "http:" && !isPrivateHost(url.hostname)) {
    return { problem: "Use https://. Plain http:// is only allowed for this machine or your local network." };
  }
  if (url.username || url.password) {
    return { problem: "Leave the key out of the URL; put it in the API key field." };
  }
  if (url.hash) {
    return { problem: "Remove the # part from the URL." };
  }
  const query: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of url.searchParams) {
    count += 1;
    if (!key || count > CUSTOM_PROVIDER_LIMITS.queryParams) {
      return { problem: `Keep the URL to at most ${CUSTOM_PROVIDER_LIMITS.queryParams} query parameters.` };
    }
    query[key] = value;
  }
  const path = url.pathname.replace(/\/+$/, "").replace(ENDPOINT_SUFFIX, "");
  return { baseUrl: `${url.origin}${path}`, query };
}

/** `Name: value` lines. Blank lines are skipped; a repeated name is refused rather than silently merged. */
export function parseHeaderLines(text: string): { headers: ParsedHeader[] } | { problem: string } {
  const headers: ParsedHeader[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const colon = line.indexOf(":");
    const name = colon > 0 ? line.slice(0, colon).trim() : "";
    const value = colon > 0 ? line.slice(colon + 1).trim() : "";
    if (!name || !TOKEN.test(name) || name.length > CUSTOM_PROVIDER_LIMITS.headerName) {
      return { problem: "Write each header as Name: value, with a name of letters, digits and dashes." };
    }
    if (RESERVED_HEADERS.has(name.toLowerCase())) {
      return {
        problem:
          name.toLowerCase() === "authorization"
            ? "Put the key in the API key field; it is sent as Authorization: Bearer."
            : `${name} is set automatically and cannot be changed.`,
      };
    }
    if (!value || value.length > CUSTOM_PROVIDER_LIMITS.headerValue || CONTROL.test(value)) {
      return { problem: `Give ${name} a value of up to ${CUSTOM_PROVIDER_LIMITS.headerValue} characters on one line.` };
    }
    if (seen.has(name.toLowerCase())) return { problem: `${name} is listed twice.` };
    seen.add(name.toLowerCase());
    headers.push({ name, value });
    if (headers.length > CUSTOM_PROVIDER_LIMITS.headers) {
      return { problem: `Add at most ${CUSTOM_PROVIDER_LIMITS.headers} headers.` };
    }
  }
  return { headers };
}

/** Model ids separated by commas or new lines, duplicates dropped. */
export function parseModelIds(text: string): { models: string[] } | { problem: string } {
  const models: string[] = [];
  for (const part of text.split(/[\n,]/)) {
    const id = part.trim();
    if (!id || models.includes(id)) continue;
    if (id.length > CUSTOM_PROVIDER_LIMITS.modelId || /\s/.test(id) || CONTROL.test(id)) {
      return { problem: "Separate model ids with commas or new lines; an id has no spaces." };
    }
    models.push(id);
    if (models.length > CUSTOM_PROVIDER_LIMITS.models) {
      return { problem: `List at most ${CUSTOM_PROVIDER_LIMITS.models} models.` };
    }
  }
  return { models };
}

/** One line of printable characters, the length API keys come in. */
export function isPlausibleApiKey(key: string): boolean {
  return key.length >= 8 && key.length <= 512 && /^[\x21-\x7e]+$/.test(key);
}

/**
 * What is wrong with a provider the user is about to save, or null. `otherNames` are the other custom providers'
 * names; `savedHeaders` the header names already saved for the provider being edited (they may stay `(saved)`).
 */
export function customProviderProblem(
  input: CustomProviderInput,
  otherNames: readonly string[],
  savedHeaders: readonly string[] = [],
): CustomProviderProblem | null {
  const name = input.name.trim();
  if (!name) return { field: "name", message: "Give the provider a name." };
  if (name.length > CUSTOM_PROVIDER_LIMITS.name || CONTROL.test(name) || !/[A-Za-z0-9]/.test(name)) {
    return { field: "name", message: `Use up to ${CUSTOM_PROVIDER_LIMITS.name} characters, with at least one letter or digit.` };
  }
  if (otherNames.some((other) => other.trim().toLowerCase() === name.toLowerCase())) {
    return { field: "name", message: `There is already a provider called ${name}.` };
  }
  const url = parseProviderUrl(input.baseUrl);
  if ("problem" in url) return { field: "baseUrl", message: url.problem };
  if (input.wireApi !== "chat" && input.wireApi !== "responses") {
    return { field: "baseUrl", message: "Choose the API format." };
  }
  const key = input.key.trim();
  if (key && !isPlausibleApiKey(key)) {
    return { field: "key", message: "That does not look like an API key." };
  }
  const headers = parseHeaderLines(input.headers);
  if ("problem" in headers) return { field: "headers", message: headers.problem };
  const unknown = headers.headers.find(
    (header) => header.value === SAVED_HEADER_VALUE && !savedHeaders.some((saved) => saved.toLowerCase() === header.name.toLowerCase()),
  );
  if (unknown) return { field: "headers", message: `Enter a value for ${unknown.name}.` };
  const models = parseModelIds(input.models);
  if ("problem" in models) return { field: "models", message: models.problem };
  return null;
}
