import {
  actionKey,
  type FeatureKey,
  type FeatureModel,
  type ModelCapabilities,
  type ModelSource,
  type SettingsModel,
  type SettingsProvider,
  type SettingsSnapshot,
} from "@ditfa-ide/contract/settings";
import { modelBadge } from "@ditfa-ide/webview/brands";
import { icons } from "@ditfa-ide/webview/icons";
import { escapeHtml } from "@ditfa-ide/webview/markdown";
import { button, chip, data, dot, row, select, type Choice, type Field } from "./controls";
import { capitalize, formatContext } from "./format";
import { settingsIcons } from "./icons";
import type { Group, Row, ViewContext } from "./view";

const esc = escapeHtml;

interface FeatureInfo {
  label: string;
  description: string;
  keywords: string;
}

export const FEATURES: Readonly<Record<FeatureKey, FeatureInfo>> = {
  chat: {
    label: "Chat and agent",
    description: "Answers in the chat and does the work in agent mode.",
    keywords: "default main assistant",
  },
  completion: {
    label: "Tab completion",
    description: "Suggests code as you type. Small, fast models work best.",
    keywords: "autocomplete inline suggestions",
  },
  roundtableLeader: {
    label: "Round table leader",
    description: "Leads a round table whose leader is set to Auto.",
    keywords: "moderator summary",
  },
  image: { label: "Image generation", description: "Creates and edits images.", keywords: "picture art" },
  video: { label: "Video generation", description: "Creates short video clips.", keywords: "clip movie" },
  speech: { label: "Text to speech", description: "Reads answers aloud.", keywords: "tts read aloud voice" },
  transcription: {
    label: "Speech to text",
    description: "Turns what you say into text.",
    keywords: "stt dictation transcribe",
  },
  voiceMode: {
    label: "Voice conversations",
    description: "Talks with you in real time in voice mode.",
    keywords: "realtime live talk",
  },
};

const FEATURE_ORDER: readonly FeatureKey[] = [
  "chat",
  "completion",
  "roundtableLeader",
  "image",
  "video",
  "speech",
  "transcription",
  "voiceMode",
];

const SOURCE_ORDER: Readonly<Record<ModelSource, number>> = { subscription: 0, apiKey: 1, local: 2 };

/** Option values carry the provider with the id: two providers can serve models with the same id. */
export function modelValue(provider: string, id: string): string {
  return JSON.stringify([provider, id]);
}

/** The model an option stands for; "" is the default. Null for anything this panel did not write. */
export function parseModelValue(value: string): FeatureModel | null {
  if (value === "") {
    return { modelId: null, provider: null };
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
      return { provider: parsed[0], modelId: parsed[1] };
    }
  } catch {
    // Falls through to null.
  }
  return null;
}

export function providerName(snapshot: SettingsSnapshot, id: string): string {
  return snapshot.providers.find((provider) => provider.id === id)?.name ?? capitalize(id);
}

export function lockLabel(model: SettingsModel): string {
  return `Requires ${model.requiredPlan ?? "an upgrade"}`;
}

function sourceGroup(snapshot: SettingsSnapshot, model: SettingsModel): string {
  switch (model.source) {
    case "subscription":
      return "Included with your plan";
    case "apiKey":
      return `${providerName(snapshot, model.provider)} (your key)`;
    case "local":
      return `${providerName(snapshot, model.provider)} (this machine)`;
  }
}

/** The choices for one feature: Default, then every model that can serve it, locked ones disabled. */
export function featureChoices(snapshot: SettingsSnapshot, feature: FeatureKey): Choice[] {
  const current = snapshot.features[feature];
  const usable = snapshot.models
    .filter((model) => model.usableFor.includes(feature))
    .sort(
      (a, b) =>
        SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] ||
        (a.source === "subscription" ? 0 : a.provider.localeCompare(b.provider)),
    );
  const choices: Choice[] = [{ value: "", label: "Default" }];
  for (const model of usable) {
    choices.push({
      value: modelValue(model.provider, model.id),
      label: model.locked ? `${model.label} (requires ${model.requiredPlan ?? "an upgrade"})` : model.label,
      disabled: model.locked,
      group: sourceGroup(snapshot, model),
    });
  }
  // A model that has gone away stays visible, so the select does not pretend the default is in use.
  if (
    current.modelId !== null &&
    !usable.some((model) => model.id === current.modelId && model.provider === current.provider)
  ) {
    choices.push({
      value: modelValue(current.provider ?? "", current.modelId),
      label: `${current.modelId} (no longer available)`,
      disabled: true,
    });
  }
  return choices;
}

export function featureRow(
  ctx: ViewContext,
  feature: FeatureKey,
  options: { id?: string; label?: string; alias?: boolean } = {},
): Row {
  const info = FEATURES[feature];
  const key = `features.${feature}` as const;
  const id = options.id ?? `feature-${feature}`;
  const field: Field = {
    id,
    label: options.label ?? info.label,
    description: info.description,
    busy: ctx.busy.has(key),
  };
  const current = ctx.snapshot.features[feature];
  const value = current.modelId === null ? "" : modelValue(current.provider ?? "", current.modelId);
  return {
    id,
    html: row(field, select(field, { kind: "model", key }, featureChoices(ctx.snapshot, feature), value)),
    search: `${info.label} ${info.description} ${info.keywords} model`,
    alias: options.alias ?? false,
  };
}

export function modelGroups(ctx: ViewContext): Group[] {
  return [
    { title: "Model for each feature", rows: FEATURE_ORDER.map((feature) => featureRow(ctx, feature)) },
    ...modelListGroups(ctx),
    {
      title: "API keys and local servers",
      note: "Keys are kept in your system keychain. This page never shows more than their last characters.",
      rows: ctx.snapshot.providers.flatMap((provider, index) =>
        provider.kind === "local" ? [localRow(ctx, provider, index)] : provider.kind === "apiKey" ? [keyRow(ctx, provider, index)] : [],
      ),
    },
    customGroup(ctx),
  ];
}

/** Providers the user added: any service with an OpenAI-compatible API, and the form that adds one. */
function customGroup(ctx: ViewContext): Group {
  const custom = ctx.snapshot.providers.filter((provider) => provider.kind === "custom");
  const form = ctx.providerForm;
  const rows = custom
    .filter((provider) => provider.id !== form?.editing)
    .map((provider) => customRow(ctx, provider));
  if (form) {
    rows.push(providerFormRow(ctx, form));
  } else {
    const id = "provider-add";
    rows.push({
      id,
      html: row(
        { id, label: "Add a provider", description: "Connect any model service or gateway that speaks the OpenAI API." },
        button("Add a provider", data({ action: "openProviderForm" }), { icon: icons.plus, focus: `${id}-open` }),
      ),
      search: `add custom provider other openai compatible gateway base url endpoint ${PROVIDER_SEARCH}`,
    });
  }
  return {
    title: "Other providers",
    note: "Chat Completions or Responses API services, hosted or on your network. Their keys stay in your system keychain.",
    rows,
  };
}

const PROVIDER_SEARCH = "self-hosted vllm azure groq together mistral xai fireworks company proxy";
const WIRE_LABELS = { chat: "Chat Completions", responses: "Responses" } as const;

/** Checks the saved key against the service right here, instead of in the chat's model menu. */
function testButton(ctx: ViewContext, provider: SettingsProvider, id: string): string {
  return button("Test", data({ action: "testProviderKey", "provider-id": provider.id }), {
    variant: "ghost",
    focus: `${id}-test`,
    busy: ctx.busy.has(actionKey({ type: "testProviderKey", providerId: provider.id })),
    label: `Test the connection to ${provider.name}`,
  });
}

function customRow(ctx: ViewContext, provider: SettingsProvider): Row {
  const id = `custom-${provider.id}`;
  const key = provider.hasKey ? `Key saved${provider.keyHint ? ` (${provider.keyHint})` : ""}` : "No key";
  const headers = provider.headerNames?.length ? ` · ${provider.headerNames.length} header${provider.headerNames.length === 1 ? "" : "s"}` : "";
  const description = `${provider.baseUrl ?? ""} · ${WIRE_LABELS[provider.wireApi ?? "chat"]} · ${key}${headers}`;
  const confirming = ctx.confirmingRemoval === `provider:${provider.id}`;
  const controls =
    button("Edit", data({ action: "editCustomProvider", "provider-id": provider.id }), {
      variant: "ghost",
      icon: settingsIcons.edit,
      focus: `${id}-edit`,
      label: `Edit ${provider.name}`,
    }) +
    testButton(ctx, provider, id) +
    (provider.hasKey
      ? button("Remove key", data({ action: "clearProviderKey", "provider-id": provider.id }), {
          variant: "ghost",
          focus: `${id}-forget`,
          busy: ctx.busy.has(actionKey({ type: "clearProviderKey", providerId: provider.id })),
          label: `Remove the ${provider.name} key`,
        })
      : "") +
    button(confirming ? "Confirm" : "Remove", data({ action: "removeCustomProvider", "provider-id": provider.id }), {
      variant: confirming ? "danger" : "ghost",
      icon: icons.trash,
      focus: `${id}-remove`,
      busy: ctx.busy.has(actionKey({ type: "removeCustomProvider", providerId: provider.id })),
      label: confirming ? `Confirm removing ${provider.name}` : `Remove ${provider.name}`,
    });
  return {
    id,
    html: row({ id, label: provider.name, description }, controls, { badge: dot(provider.status === "ready" ? "ok" : "muted") }),
    search: `${provider.name} ${provider.id} ${provider.baseUrl ?? ""} custom provider ${(provider.modelIds ?? []).join(" ")}`,
  };
}

/** Adds or edits a custom provider. The key field is filled in by `main.ts` after rendering, never in markup. */
function providerFormRow(ctx: ViewContext, form: NonNullable<ViewContext["providerForm"]>): Row {
  const editing = form.editing ? ctx.snapshot.providers.find((provider) => provider.id === form.editing) : undefined;
  const error = (field: string) => {
    const message = ctx.errors.get(`provider-${field}`);
    return message ? `<div class="row-error" id="provider-${field}-error">${icons.warn}<span>${esc(message)}</span></div>` : "";
  };
  const invalid = (field: string) =>
    ctx.errors.has(`provider-${field}`) ? ` aria-invalid="true" aria-describedby="provider-${field}-error"` : "";
  const busy = ctx.busy.has(actionKey(form.editing ? { type: "saveCustomProvider", providerId: form.editing, provider: EMPTY_INPUT } : { type: "saveCustomProvider", provider: EMPTY_INPUT }));
  const keyPlaceholder = editing?.hasKey
    ? `Leave empty to keep the saved key${editing.keyHint ? ` (${editing.keyHint})` : ""}`
    : "Optional: sent as Authorization: Bearer";
  const option = (value: "chat" | "responses", label: string) =>
    `<option value="${value}"${form.wireApi === value ? " selected" : ""}>${label}</option>`;
  const html =
    `<div class="card form">` +
    `<div class="form-grid">` +
    `<label class="form-field"><span class="form-label">Name</span>` +
    `<input type="text" class="input" placeholder="e.g. Team gateway" spellcheck="false" autocomplete="off" maxlength="40" value="${esc(form.name)}"` +
    `${data({ "provider-field": "name", focus: "provider-name" })}${invalid("name")} />${error("name")}</label>` +
    `<label class="form-field"><span class="form-label">API format</span>` +
    `<select class="select"${data({ "provider-field": "wireApi", focus: "provider-wire" })}>` +
    option("chat", "Chat Completions (/chat/completions)") +
    option("responses", "Responses (/responses)") +
    `</select></label>` +
    `<label class="form-field wide"><span class="form-label">Base URL</span>` +
    `<input type="text" class="input mono" placeholder="https://api.example.com/v1" spellcheck="false" autocomplete="off" value="${esc(form.baseUrl)}"` +
    `${data({ "provider-field": "baseUrl", focus: "provider-url" })}${invalid("baseUrl")} />${error("baseUrl")}</label>` +
    `<label class="form-field wide"><span class="form-label">API key</span>` +
    `<input type="password" class="input mono" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="${esc(keyPlaceholder)}"` +
    `${data({ "provider-key": "", focus: "provider-key" })}${invalid("key")} />${error("key")}</label>` +
    `<label class="form-field wide"><span class="form-label">Extra headers (optional)</span>` +
    `<textarea class="input mono" rows="2" spellcheck="false" autocomplete="off" placeholder="X-Team: platform"` +
    `${data({ "provider-field": "headers", focus: "provider-headers" })}${invalid("headers")}>${esc(form.headers)}</textarea>${error("headers")}</label>` +
    `<label class="form-field wide"><span class="form-label">Models (optional)</span>` +
    `<textarea class="input mono" rows="2" spellcheck="false" autocomplete="off" placeholder="model-a, model-b"` +
    `${data({ "provider-field": "models", focus: "provider-models" })}${invalid("models")}>${esc(form.models)}</textarea>${error("models")}</label>` +
    `</div>` +
    `<div class="row-desc">Works with services that speak the OpenAI Chat Completions or Responses API. Anthropic- and Gemini-style ` +
    `APIs are not supported; most of those services also offer an OpenAI-compatible endpoint. Models are read from ` +
    `<code>/models</code>; list them here if the service has none. Header values are kept in your keychain.</div>` +
    `<div class="form-foot"><span class="form-hint">Use https://, or http:// for this machine or your local network.</span><span class="form-actions">` +
    button("Cancel", data({ action: "cancelProviderForm" }), { variant: "ghost", focus: "provider-cancel" }) +
    button(form.editing ? "Save" : "Add provider", data({ action: "saveCustomProvider" }), {
      variant: "primary",
      icon: form.editing ? settingsIcons.check : icons.plus,
      focus: "provider-save",
      busy,
    }) +
    `</span></div></div>`;
  return {
    id: "provider-form",
    block: true,
    html,
    search: `add custom provider other openai compatible gateway base url endpoint headers ${PROVIDER_SEARCH}`,
  };
}

const EMPTY_INPUT = { name: "", baseUrl: "", wireApi: "chat", key: "", headers: "", models: "" } as const;

const SOURCES: readonly { source: ModelSource; title: string }[] = [
  { source: "subscription", title: "Included with your plan" },
  { source: "apiKey", title: "With your API keys" },
  { source: "local", title: "On this machine" },
];

function modelListGroups(ctx: ViewContext): Group[] {
  const groups = SOURCES.flatMap(({ source, title }) => {
    const models = ctx.snapshot.models.filter((model) => model.source === source);
    return models.length === 0
      ? []
      : [{ title, rows: models.map((model, index) => modelRow(ctx, model, `model-${source}-${index}`)) }];
  });
  if (groups.length > 0) {
    return groups;
  }
  const id = "models-empty";
  const field = {
    id,
    label: "No models yet",
    description: "Sign in with Ditfa, add an API key below, or start a model server on this machine.",
  };
  return [{ title: "Models", rows: [{ id, html: row(field, ""), search: "no models available" }] }];
}

function modelRow(ctx: ViewContext, model: SettingsModel, id: string): Row {
  const provider = model.source === "subscription" ? "" : providerName(ctx.snapshot, model.provider);
  const lock = model.locked ? chip(lockLabel(model), { icon: settingsIcons.lock, tone: "lock" }) : "";
  const chips = capabilityChips(model.capabilities);
  const extra =
    `<div class="row-desc"><code>${esc(model.id)}</code>${provider ? ` · ${esc(provider)}` : ""}</div>` +
    `${lock || chips ? `<div class="chips">${lock}${chips}</div>` : ""}`;
  const control =
    model.locked && ctx.snapshot.upgrade
      ? button("Upgrade", data({ action: "openLink", link: "upgrade" }), {
          focus: `${id}-upgrade`,
          label: `Upgrade to use ${model.label}`,
        })
      : "";
  return {
    id,
    html: row({ id, label: model.label }, control, {
      extra,
      lead: modelBadge(model.id, model.label, model.source === "subscription" ? "ditfa" : model.provider, "row-brand"),
      className: model.locked ? "locked" : "",
    }),
    search: [
      model.label,
      model.id,
      provider,
      capabilityLabels(model.capabilities).join(" "),
      model.locked ? `locked ${lockLabel(model)} upgrade` : "",
    ].join(" "),
  };
}

const CAPABILITIES: readonly { key: "vision" | "tools" | "reasoning" | "voice"; label: string; icon: string }[] = [
  { key: "vision", label: "Vision", icon: icons.eye },
  { key: "tools", label: "Tools", icon: icons.tool },
  { key: "reasoning", label: "Reasoning", icon: settingsIcons.spark },
  { key: "voice", label: "Voice", icon: settingsIcons.voice },
];

function capabilityLabels(capabilities: ModelCapabilities): string[] {
  const labels = CAPABILITIES.filter((item) => capabilities[item.key]).map((item) => item.label);
  return capabilities.contextWindow ? [...labels, `${formatContext(capabilities.contextWindow)} context`] : labels;
}

export function capabilityChips(capabilities: ModelCapabilities): string {
  const chips = CAPABILITIES.filter((item) => capabilities[item.key]).map((item) =>
    chip(item.label, { icon: item.icon }),
  );
  if (capabilities.contextWindow) {
    chips.push(chip(`${formatContext(capabilities.contextWindow)} context`));
  }
  return chips.join("");
}

function keyRow(ctx: ViewContext, provider: SettingsProvider, index: number): Row {
  const id = `provider-${index}`;
  const description = provider.hasKey ? `Key saved${provider.keyHint ? ` (${provider.keyHint})` : ""}` : "No key yet";
  const field: Field = {
    id,
    label: provider.name,
    description,
    ...(provider.status === "invalidKey" ? { error: `${provider.name} rejected this key. Replace it with a new one.` } : {}),
  };
  const tone = provider.status === "ready" ? "ok" : provider.status === "invalidKey" ? "danger" : "muted";
  const saving = ctx.busy.has(actionKey({ type: "setProviderKey", providerId: provider.id, key: "" }));
  if (ctx.keyForm?.providerId === provider.id || saving) {
    return {
      id,
      html: row(
        { ...field, ...(ctx.keyForm?.error ? { error: ctx.keyForm.error } : {}) },
        button("Cancel", data({ "key-cancel": provider.id }), { variant: "ghost", focus: `${id}-cancel` }),
        { badge: dot(tone), className: "has-form", extra: keyForm(provider, id, saving) },
      ),
      search: `${provider.name} ${provider.id} api key byok`,
    };
  }
  const replace = button(provider.hasKey ? "Replace key" : "Add key", data({ "key-open": provider.id }), {
    icon: icons.key,
    focus: `${id}-set`,
    label: `${provider.hasKey ? "Replace" : "Add"} the ${provider.name} key`,
  });
  const remove = provider.hasKey
    ? button("Remove", data({ action: "clearProviderKey", "provider-id": provider.id }), {
        variant: "ghost",
        icon: icons.trash,
        focus: `${id}-clear`,
        busy: ctx.busy.has(actionKey({ type: "clearProviderKey", providerId: provider.id })),
        label: `Remove the ${provider.name} key`,
      })
    : "";
  return {
    id,
    html: row(field, (provider.hasKey ? testButton(ctx, provider, id) : "") + replace + remove, { badge: dot(tone) }),
    search: `${provider.name} ${provider.id} api key byok ${description}`,
  };
}

/** The key form under a provider: the key goes to the system keychain and is never shown again. */
function keyForm(provider: SettingsProvider, id: string, saving: boolean): string {
  const create = provider.keyUrl
    ? ` ${button("Create a key", data({ action: "openLink", "key-url": provider.keyUrl }), {
        variant: "link",
        focus: `${id}-create`,
        label: `Create a ${provider.name} API key`,
      })}`
    : "";
  return (
    `<div class="key-form">` +
    `<input type="password" class="input mono" autocomplete="off" spellcheck="false" autocapitalize="off"` +
    `${data({ "key-input": provider.id, focus: `${id}-key` })} placeholder="Paste your ${escapeHtml(provider.name)} API key"` +
    ` aria-label="${escapeHtml(provider.name)} API key"${saving ? " disabled" : ""} />` +
    button(saving ? "Saving" : "Save", data({ action: "setProviderKey", "provider-id": provider.id }), {
      variant: "primary",
      focus: `${id}-save`,
      busy: saving,
      label: `Save the ${provider.name} key`,
    }) +
    `</div><div class="row-desc key-note">Kept in your system keychain, never in settings files.${create}</div>`
  );
}

function localRow(ctx: ViewContext, provider: SettingsProvider, index: number): Row {
  const id = `provider-${index}`;
  const at = provider.baseUrl ? ` at ${provider.baseUrl}` : "";
  const description =
    provider.status === "ready" ? `Running${at}` : provider.status === "offline" ? `Not running${at}` : `Not checked yet${at}`;
  const tone = provider.status === "ready" ? "ok" : provider.status === "offline" ? "warn" : "muted";
  const control = button(
    provider.status === "ready" ? "Use" : "Set up",
    data({ action: "useLocalModel", "provider-id": provider.id }),
    {
      icon: icons.cpu,
      focus: `${id}-use`,
      busy: ctx.busy.has(actionKey({ type: "useLocalModel", providerId: provider.id })),
      label: `Use ${provider.name}`,
    },
  );
  return {
    id,
    html: row({ id, label: provider.name, description }, control, { badge: dot(tone) }),
    search: `${provider.name} ${provider.id} local server ${description}`,
  };
}
