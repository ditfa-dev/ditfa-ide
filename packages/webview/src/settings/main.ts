import {
  MAX_DISABLED_LANGUAGES,
  MAX_ROUNDTABLE_PARTICIPANTS,
  SETTING_RANGES,
  actionKey,
  isLanguageId,
  mcpServerProblem,
  skillNameProblem,
  readSetting,
  type BooleanSettingKey,
  type FeatureSettingKey,
  type NumberSettingKey,
  type SettingKey,
  type SettingValue,
  type SettingsAction,
  type SettingsHostMessage,
  type SettingsLinks,
  type SettingsSnapshot,
  type SettingsWebviewMessage,
  type StringSettingKey,
} from "@ditfa-ide/contract/settings";
import { customProviderProblem, SAVED_HEADER_VALUE, type CustomProviderInput } from "@ditfa-ide/contract/customProvider";
import { icons } from "@ditfa-ide/webview/icons";
import { escapeHtml } from "@ditfa-ide/webview/markdown";
import { markSvg } from "@ditfa-ide/webview/mark";
import { SPINNER } from "./controls";
import { applyPending, Pending } from "./edits";
import { parseModelValue } from "./models";
import { PRICES_FIELD, readPriceForm } from "./preferences";
import { isSectionId, renderNav, renderResults, renderSection, searchRows } from "./sections";
import { MCP_PRESETS } from "./tools";
import {
  PLUGINS_TABS,
  isPluginsTab,
  type McpForm,
  type PluginsTab,
  type ProviderForm,
  type SectionId,
  type ViewContext,
} from "./view";

/**
 * The Settings & Profile panel.
 *
 * A pure renderer like the chat: the host sends snapshots, and every change the
 * user makes leaves as an `update` or an `action` message. Edits show at once
 * and are rolled back if the host reports an error for them.
 */

declare function acquireVsCodeApi(): { postMessage(message: SettingsWebviewMessage): void };

const vscode = acquireVsCodeApi();

const TOAST_MS = { info: 4000, error: 9000 } as const;
const MAX_TOASTS = 3;
const LANGUAGES_FIELD = "completion-languages";
const PARTICIPANTS_FIELD = "roundtable-participants";

let snapshot: SettingsSnapshot | null = null;
let loadError: string | null = null;
let section: SectionId = "account";
let query = "";
let confirmingRemoval: string | null = null;
/** The open key form. The key itself stays out of state that renders: only the input holds it. */
let keyForm: { providerId: string; error: string | null } | null = null;
let keyDraft = "";
let mcpForm: McpForm = { name: "", transport: "stdio", target: "", editing: null };
let providerForm: ProviderForm | null = null;
/** The key typed into the provider form; like `keyDraft`, only the input ever holds it. */
let providerKeyDraft = "";
const PROVIDER_FIELDS = ["name", "baseUrl", "key", "headers", "models"] as const;
let skillName = "";
let pluginsTab: PluginsTab = "connectors";
let announceTimer = 0;
let resultCount = 0;

const settings = new Pending<SettingValue<SettingKey>>();
const toggles = new Pending<boolean>();
const busy = new Set<string>();
/** Keys whose last write or action failed, so settling them does not count as success. */
const failed = new Set<string>();
const drafts = new Map<string, string>();
const errors = new Map<string, string>();

const root = document.getElementById("root") as HTMLDivElement;
root.innerHTML = `
  <div class="layout">
    <aside class="sidebar">
      <div class="brand">${markSvg("none", "brand-mark")}<div><div class="brand-name">Ditfa Code</div><div class="brand-sub">Settings</div></div></div>
      <label class="search">${icons.search}<input id="search" type="search" placeholder="Search settings" aria-label="Search settings" autocomplete="off" spellcheck="false" /><kbd aria-hidden="true">/</kbd></label>
      <nav id="nav" aria-label="Settings sections"></nav>
    </aside>
    <main id="content" class="content" tabindex="-1" aria-labelledby="page-title"></main>
  </div>
  <div id="toasts" class="toasts"></div>
  <div id="announcer" class="sr-only" aria-live="polite"></div>
`;

const nav = document.getElementById("nav") as HTMLElement;
const content = document.getElementById("content") as HTMLElement;
const search = document.getElementById("search") as HTMLInputElement;
const toasts = document.getElementById("toasts") as HTMLElement;
const announcer = document.getElementById("announcer") as HTMLElement;

root.addEventListener("click", onClick);
root.addEventListener("change", onChange);
root.addEventListener("input", onInput);
// On the document, not the root: with nothing focused, keys go to the body.
document.addEventListener("keydown", onKeydown);
search.addEventListener("input", () => {
  query = search.value;
  render();
  announceResults();
});
window.addEventListener("message", (event: MessageEvent<SettingsHostMessage>) => receive(event.data));

render();
vscode.postMessage({ type: "ready" });

function receive(message: SettingsHostMessage): void {
  switch (message.type) {
    case "showSection":
      open(message.section);
      return;
    case "snapshot":
      snapshot = message.snapshot;
      loadError = null;
      break;
    case "busy":
      if (message.busy) {
        busy.add(message.key);
      } else {
        busy.delete(message.key);
        settle(message.key);
      }
      break;
    case "toast":
      if (message.kind === "error" && message.key !== undefined) {
        failed.add(message.key);
        settings.rollback(message.key);
        toggles.rollback(message.key);
      }
      if (message.kind === "error" && !snapshot) {
        // Nothing to show yet: the error takes the page instead of a toast.
        loadError = message.text;
      } else {
        showToast(message.kind, message.text);
      }
      break;
  }
  render();
}

function settle(key: string): void {
  settings.settle(key);
  toggles.settle(key);
  const succeeded = !failed.delete(key);
  if (key === "addMcpServer" && succeeded) {
    mcpForm = { name: "", transport: mcpForm.transport, target: "", editing: null };
  }
  if (key === "createSkill" && succeeded) {
    skillName = "";
  }
  if (key.startsWith("saveCustomProvider") && succeeded) {
    closeProviderForm();
  }
}

function effective(): SettingsSnapshot | null {
  return snapshot && applyPending(snapshot, settings, toggles);
}

function viewContext(): ViewContext | null {
  const view = effective();
  return view && {
      snapshot: view,
      busy,
      drafts,
      errors,
      mcpForm,
      skillName,
      confirmingRemoval,
      keyForm,
      providerForm,
      pluginsTab,
      now: Date.now(),
    };
}

function render(): void {
  const focus = rememberFocus();
  const ctx = viewContext();
  const searching = query.trim().length > 0;
  const hits = ctx && searching ? searchRows(ctx, query) : null;
  resultCount = hits?.length ?? 0;
  nav.innerHTML = renderNav(searching ? null : section, hits);
  content.innerHTML = !ctx ? placeholder() : hits ? renderResults(hits, query) : renderSection(ctx, section);
  // A picture the webview cannot decode leaves the initials underneath showing.
  for (const image of content.querySelectorAll<HTMLImageElement>("img[data-avatar]")) {
    image.addEventListener("error", () => image.remove(), { once: true });
  }
  // The key is written into the input after rendering, never into markup.
  const keyInput = content.querySelector<HTMLInputElement>("input[data-key-input]");
  if (keyInput) {
    keyInput.value = keyDraft;
  }
  const providerKey = content.querySelector<HTMLInputElement>("input[data-provider-key]");
  if (providerKey) {
    providerKey.value = providerKeyDraft;
  }
  restoreFocus(focus);
}

function openKeyForm(providerId: string): void {
  keyForm = { providerId, error: null };
  keyDraft = "";
  render();
  content.querySelector<HTMLInputElement>("input[data-key-input]")?.focus();
}

function closeKeyForm(): void {
  keyForm = null;
  keyDraft = "";
  render();
}

function placeholder(): string {
  if (!loadError) {
    return `<div class="page"><div class="state">${SPINNER}<h1 id="page-title">Loading settings…</h1></div></div>`;
  }
  return (
    `<div class="page"><div class="card state"><h1 id="page-title">Settings did not load</h1>` +
    `<p>${escapeHtml(loadError)}</p><div class="state-actions">` +
    `<button type="button" class="btn primary" data-action="refresh" data-focus="state-retry"><span>Try again</span></button>` +
    `<button type="button" class="btn secondary" data-action="showLogs" data-focus="state-logs"><span>Show logs</span></button>` +
    `</div></div></div>`
  );
}

interface FocusMemory {
  id: string;
  start: number | null;
  end: number | null;
}

/** Re-rendering replaces the markup, so focus is found again by its `data-focus` id. */
function rememberFocus(): FocusMemory | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.dataset.focus) {
    return null;
  }
  const text = (active instanceof HTMLInputElement && active.type === "text") || active instanceof HTMLTextAreaElement;
  return {
    id: active.dataset.focus,
    start: text ? active.selectionStart : null,
    end: text ? active.selectionEnd : null,
  };
}

function restoreFocus(memory: FocusMemory | null): void {
  if (!memory) {
    return;
  }
  const next = root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(memory.id)}"]`);
  next?.focus({ preventScroll: true });
  if (((next instanceof HTMLInputElement && next.type === "text") || next instanceof HTMLTextAreaElement) && memory.start !== null) {
    next.setSelectionRange(memory.start, memory.end ?? memory.start);
  }
}

function focusField(id: string): void {
  root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(id)}"]`)?.focus();
}

function open(id: string | undefined): void {
  if (!id || !isSectionId(id)) {
    return;
  }
  section = id;
  query = "";
  search.value = "";
  confirmingRemoval = null;
  render();
  content.scrollTop = 0;
  // In a narrow editor the sections are a strip that scrolls sideways: keep the open one in sight.
  nav.querySelector(".nav-item.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function edit<K extends SettingKey>(key: K, value: SettingValue<K>): void {
  settings.set(key, value);
  failed.delete(key);
  vscode.postMessage({ type: "update", key, value } as SettingsWebviewMessage);
}

function dispatch(action: SettingsAction): void {
  const key = actionKey(action);
  if (busy.has(key)) {
    return;
  }
  if (action.type === "toggleMcpServer") {
    toggles.set(key, action.enabled);
  }
  failed.delete(key);
  vscode.postMessage({ type: "action", action });
}

function onClick(event: MouseEvent): void {
  const target = event.target as HTMLElement;
  const hit = <T extends HTMLElement = HTMLElement>(selector: string) => target.closest<T>(selector);

  const dismiss = hit("[data-dismiss]");
  if (dismiss) {
    dismiss.closest(".toast")?.remove();
    return;
  }
  const navItem = hit("[data-nav]");
  if (navItem) {
    open(navItem.dataset.nav);
    return;
  }
  const tab = hit("[data-plugins-tab]")?.dataset.pluginsTab;
  if (tab !== undefined) {
    openPluginsTab(tab);
    return;
  }
  const removeLanguage = hit("[data-remove-language]")?.dataset.removeLanguage;
  if (removeLanguage !== undefined) {
    const languages = effective()?.completion.disabledLanguages ?? [];
    edit(
      "completion.disabledLanguages",
      languages.filter((language) => language !== removeLanguage),
    );
    render();
    focusField(`${LANGUAGES_FIELD}-input`);
    return;
  }
  if (hit("[data-add-language]")) {
    addLanguage();
    return;
  }
  const removePrice = hit("[data-remove-price]")?.dataset.removePrice;
  if (removePrice !== undefined) {
    const prices = { ...(effective()?.agent.stepPrices ?? {}) };
    delete prices[removePrice];
    edit("agent.stepPrices", prices);
    render();
    focusField(`${PRICES_FIELD}-model`);
    return;
  }
  if (hit("[data-add-price]")) {
    addPrice();
    return;
  }

  const keyOpen = hit("[data-key-open]")?.dataset.keyOpen;
  if (keyOpen) {
    openKeyForm(keyOpen);
    return;
  }
  if (hit("[data-key-cancel]")) {
    closeKeyForm();
    return;
  }

  const actionButton = hit("button[data-action]");
  const name = actionButton?.dataset.action;
  if (!actionButton || !name) {
    if (confirmingRemoval !== null) {
      confirmingRemoval = null;
      render();
    }
    return;
  }
  if (actionButton.getAttribute("aria-disabled") === "true") {
    return;
  }
  if (name === "removeMcpServer" && confirmingRemoval !== actionButton.dataset.name) {
    // The first click arms the button; only a second one removes.
    confirmingRemoval = actionButton.dataset.name ?? null;
    render();
    return;
  }
  if (name === "removeCustomProvider" && confirmingRemoval !== `provider:${actionButton.dataset.providerId}`) {
    confirmingRemoval = `provider:${actionButton.dataset.providerId ?? ""}`;
    render();
    return;
  }
  if (name === "deleteSkill" && confirmingRemoval !== `skill:${actionButton.dataset.path}`) {
    confirmingRemoval = `skill:${actionButton.dataset.path ?? ""}`;
    render();
    return;
  }
  confirmingRemoval = null;
  if (formAction(name, actionButton)) {
    return;
  }
  const action = actionFrom(actionButton);
  if (action) {
    dispatch(action);
  }
  render();
}

function actionFrom(element: HTMLElement): SettingsAction | null {
  const { action, providerId, name, link } = element.dataset;
  switch (action) {
    case "signIn":
    case "signOut":
    case "useApiKey":
    case "openSkillsFolder":
    case "openRules":
    case "createRules":
    case "runDoctor":
    case "showLogs":
    case "refresh":
      return { type: action };
    case "useLocalModel":
      return providerId ? { type: action, providerId } : { type: action };
    case "setProviderKey":
      return providerId ? keyToSave(providerId) : null;
    case "clearProviderKey":
    case "testProviderKey":
    case "removeCustomProvider":
      return providerId ? { type: action, providerId } : null;
    case "saveCustomProvider":
      return providerToSave();
    case "openLink": {
      const url = element.dataset.keyUrl ? keyPageUrl(element.dataset.keyUrl) : linkUrl(link);
      return url ? { type: action, url } : null;
    }
    case "removeMcpServer":
      return name ? { type: action, name } : null;
    case "addMcpServer":
      return serverToAdd();
    case "openConnectors":
      return element.dataset.connector ? { type: action, connectorId: element.dataset.connector } : { type: action };
    case "editSkill":
    case "deleteSkill":
      return element.dataset.path ? { type: action, path: element.dataset.path } : null;
    case "createSkill":
      return skillToCreate();
    default:
      return null;
  }
}

/** Links travel as names in the markup and become URLs only here, from the snapshot the host sent. */
function linkUrl(link: string | undefined): string | null {
  if (!snapshot || !link) {
    return null;
  }
  if (link === "upgrade") {
    return snapshot.upgrade?.url ?? null;
  }
  return Object.hasOwn(snapshot.links, link) ? snapshot.links[link as keyof SettingsLinks] : null;
}

/** The key in the open form, checked before it leaves the panel; the form closes once it is on its way. */
function keyToSave(providerId: string): SettingsAction | null {
  const key = keyDraft.trim();
  if (key.length < 8 || key.length > 512 || /\s/.test(key)) {
    keyForm = { providerId, error: key ? "That does not look like an API key." : "Paste the key first." };
    return null;
  }
  keyForm = null;
  keyDraft = "";
  return { type: "setProviderKey", providerId, key };
}

/** A provider's key page, only when the snapshot lists it. */
function keyPageUrl(url: string): string | null {
  return snapshot?.providers.some((provider) => provider.keyUrl === url) ? url : null;
}

/** Buttons that only change the forms on this page; nothing leaves for the host. */
function formAction(name: string, element: HTMLElement): boolean {
  if (name === "mcpPreset") {
    const preset = MCP_PRESETS.find((item) => item.id === element.dataset.preset);
    if (preset) {
      const taken = new Set(snapshot?.mcp.servers.map((server) => server.name.toLowerCase()) ?? []);
      let serverName = preset.id;
      for (let n = 2; taken.has(serverName); n++) serverName = `${preset.id}-${n}`;
      mcpForm = { name: serverName, transport: preset.transport, target: preset.target, editing: null };
      errors.delete("mcp-name");
      errors.delete("mcp-target");
      render();
      focusField("mcp-add");
    }
    return true;
  }
  if (name === "editMcpServer") {
    const server = snapshot?.mcp.servers.find((item) => item.name === element.dataset.name);
    if (server) {
      mcpForm = { name: server.name, transport: server.transport, target: server.target, editing: server.name };
      // Edit can be pressed in search results; the form lives on the servers tab.
      pluginsTab = "servers";
      errors.delete("mcp-name");
      errors.delete("mcp-target");
      render();
      focusField("mcp-target");
    }
    return true;
  }
  if (name === "openProviderForm") {
    openProviderForm({ name: "", baseUrl: "", wireApi: "chat", headers: "", models: "", editing: null });
    return true;
  }
  if (name === "editCustomProvider") {
    const provider = snapshot?.providers.find((item) => item.kind === "custom" && item.id === element.dataset.providerId);
    if (provider) {
      openProviderForm({
        name: provider.name,
        baseUrl: provider.baseUrl ?? "",
        wireApi: provider.wireApi ?? "chat",
        // Saved values never come back to the panel; leaving `(saved)` keeps them.
        headers: (provider.headerNames ?? []).map((header) => `${header}: ${SAVED_HEADER_VALUE}`).join("\n"),
        models: (provider.modelIds ?? []).join(", "),
        editing: provider.id,
      });
    }
    return true;
  }
  if (name === "cancelProviderForm") {
    closeProviderForm();
    render();
    return true;
  }
  if (name === "cancelMcpEdit") {
    mcpForm = { name: "", transport: mcpForm.transport, target: "", editing: null };
    errors.delete("mcp-name");
    errors.delete("mcp-target");
    render();
    return true;
  }
  return false;
}

function serverToAdd(): SettingsAction | null {
  errors.delete("mcp-name");
  errors.delete("mcp-target");
  const editing = mcpForm.editing ?? null;
  const others = (snapshot?.mcp.servers ?? []).map((server) => server.name).filter((other) => other !== editing);
  const problem = mcpServerProblem(mcpForm, others);
  if (problem) {
    errors.set(`mcp-${problem.field}`, problem.message);
    render();
    focusField(`mcp-${problem.field}`);
    return null;
  }
  const action = { type: "addMcpServer", name: mcpForm.name.trim(), transport: mcpForm.transport, target: mcpForm.target.trim() } as const;
  return editing ? { ...action, replace: true } : action;
}

function openProviderForm(form: ProviderForm): void {
  providerForm = form;
  providerKeyDraft = "";
  for (const field of PROVIDER_FIELDS) errors.delete(`provider-${field}`);
  render();
  focusField("provider-name");
}

function closeProviderForm(): void {
  providerForm = null;
  providerKeyDraft = "";
  for (const field of PROVIDER_FIELDS) errors.delete(`provider-${field}`);
}

/** The provider form, checked here first so a problem shows next to its field. */
function providerToSave(): SettingsAction | null {
  if (!providerForm) {
    return null;
  }
  for (const field of PROVIDER_FIELDS) errors.delete(`provider-${field}`);
  const editing = providerForm.editing;
  const custom = snapshot?.providers.filter((provider) => provider.kind === "custom") ?? [];
  const input: CustomProviderInput = {
    name: providerForm.name,
    baseUrl: providerForm.baseUrl,
    wireApi: providerForm.wireApi,
    key: providerKeyDraft.trim(),
    headers: providerForm.headers,
    models: providerForm.models,
  };
  const problem = customProviderProblem(
    input,
    custom.filter((provider) => provider.id !== editing).map((provider) => provider.name),
    custom.find((provider) => provider.id === editing)?.headerNames ?? [],
  );
  if (problem) {
    errors.set(`provider-${problem.field}`, problem.message);
    render();
    focusField(problem.field === "baseUrl" ? "provider-url" : `provider-${problem.field}`);
    return null;
  }
  return editing ? { type: "saveCustomProvider", provider: input, providerId: editing } : { type: "saveCustomProvider", provider: input };
}

function skillToCreate(): SettingsAction | null {
  errors.delete("skill-name");
  const problem = skillNameProblem(skillName, snapshot?.skills.map((skill) => skill.name) ?? []);
  if (problem) {
    errors.set("skill-name", problem);
    render();
    focusField("skill-name");
    return null;
  }
  return { type: "createSkill", name: skillName.trim() };
}

function onChange(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.dataset.mcpToggle !== undefined) {
    dispatch({ type: "toggleMcpServer", name: target.dataset.mcpToggle, enabled: target.checked });
    render();
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.skillToggle !== undefined) {
    dispatch({ type: "toggleSkill", path: target.dataset.skillToggle, enabled: target.checked });
    render();
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.participant !== undefined) {
    toggleParticipant(target.dataset.participant, target.checked);
    return;
  }
  if (target instanceof HTMLSelectElement && target.dataset.providerField === "wireApi") {
    if (providerForm) providerForm = { ...providerForm, wireApi: target.value === "responses" ? "responses" : "chat" };
    return;
  }
  if (target instanceof HTMLSelectElement && target.dataset.mcpField === "transport") {
    mcpForm = { ...mcpForm, transport: target.value === "http" ? "http" : "stdio" };
    errors.delete("mcp-target");
    render();
    return;
  }
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) {
    return;
  }
  const key = target.dataset.key as SettingKey | undefined;
  if (!key) {
    return;
  }
  switch (target.dataset.kind) {
    case "toggle":
      edit(key as BooleanSettingKey, (target as HTMLInputElement).checked);
      break;
    case "choice":
      edit(key as StringSettingKey, target.value as SettingValue<StringSettingKey>);
      break;
    case "number":
      commitNumber(target as HTMLInputElement, key as NumberSettingKey);
      break;
    case "model": {
      const choice = parseModelValue(target.value);
      if (choice) {
        edit(key as FeatureSettingKey, choice);
      }
      break;
    }
  }
  render();
}

function commitNumber(input: HTMLInputElement, key: NumberSettingKey): void {
  const id = input.dataset.focus ?? key;
  const { min, max } = SETTING_RANGES[key];
  const text = input.value.trim();
  const value = Number(text);
  if (text === "" || !Number.isInteger(value) || value < min || value > max) {
    drafts.set(id, input.value);
    errors.set(id, `Enter a whole number from ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")}.`);
    return;
  }
  drafts.delete(id);
  errors.delete(id);
  const view = effective();
  if (view && readSetting(view, key) !== value) {
    edit(key, value);
  }
}

function toggleParticipant(id: string, checked: boolean): void {
  const view = effective();
  if (!view) {
    return;
  }
  const { participants, leader } = view.roundtable;
  const next = checked ? [...participants.filter((other) => other !== id), id] : participants.filter((other) => other !== id);
  if (next.length > MAX_ROUNDTABLE_PARTICIPANTS) {
    errors.set(PARTICIPANTS_FIELD, `A round table takes up to ${MAX_ROUNDTABLE_PARTICIPANTS} models.`);
    render();
    return;
  }
  errors.delete(PARTICIPANTS_FIELD);
  edit("roundtable.participants", next);
  // A leader who left the table hands the lead back.
  if (!checked && leader === id) {
    edit("roundtable.leader", "auto");
  }
  render();
}

function addLanguage(): void {
  const value = (drafts.get(LANGUAGES_FIELD) ?? "").trim();
  const languages = effective()?.completion.disabledLanguages ?? [];
  const problem = !value
    ? null
    : !isLanguageId(value)
      ? "Use a language id such as markdown, python or plaintext."
      : languages.includes(value)
        ? `Tab completion is already off for ${value}.`
        : languages.length >= MAX_DISABLED_LANGUAGES
          ? `Up to ${MAX_DISABLED_LANGUAGES} languages can be turned off.`
          : null;
  if (problem) {
    errors.set(LANGUAGES_FIELD, problem);
  } else if (value) {
    errors.delete(LANGUAGES_FIELD);
    drafts.delete(LANGUAGES_FIELD);
    edit("completion.disabledLanguages", [...languages, value]);
  }
  render();
  focusField(`${LANGUAGES_FIELD}-input`);
}

function addPrice(): void {
  const result = readPriceForm((part) => drafts.get(`${PRICES_FIELD}-${part}`) ?? "", effective()?.agent.stepPrices ?? {});
  if ("problem" in result) {
    errors.set(PRICES_FIELD, result.problem);
  } else {
    errors.delete(PRICES_FIELD);
    for (const part of ["model", "input", "output", "cached"]) drafts.delete(`${PRICES_FIELD}-${part}`);
    edit("agent.stepPrices", result.prices);
  }
  render();
  focusField(`${PRICES_FIELD}-model`);
}

function onInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
    const field = target.dataset.providerField;
    if (providerForm && (field === "name" || field === "baseUrl" || field === "headers" || field === "models")) {
      providerForm = { ...providerForm, [field]: target.value };
      return;
    }
    if (target.dataset.providerKey !== undefined) {
      providerKeyDraft = target.value;
      return;
    }
  }
  if (!(target instanceof HTMLInputElement) || target === search) {
    return;
  }
  // Typing only updates state; the markup catches up on the next render, which keeps the caret and IME alone.
  if (target.dataset.keyInput !== undefined) {
    keyDraft = target.value;
    return;
  }
  if (target.dataset.skillName !== undefined) {
    skillName = target.value;
    return;
  }
  const field = target.dataset.mcpField;
  if (field === "name" || field === "target") {
    mcpForm = { ...mcpForm, [field]: target.value };
  } else if (target.dataset.draft) {
    drafts.set(target.dataset.draft, target.value);
  }
}

function onKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement;
  const typing = target instanceof HTMLInputElement || target instanceof HTMLSelectElement;

  if (target instanceof HTMLInputElement && target.dataset.keyInput !== undefined) {
    if (event.key === "Enter") {
      event.preventDefault();
      const action = keyToSave(target.dataset.keyInput);
      if (action) {
        dispatch(action);
      }
      render();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeKeyForm();
      return;
    }
  }

  if ((event.key === "/" && !typing) || (event.key.toLowerCase() === "f" && (event.metaKey || event.ctrlKey))) {
    event.preventDefault();
    search.focus();
    search.select();
    return;
  }
  if (event.key === "Escape") {
    if (target === search && query) {
      query = "";
      search.value = "";
      render();
      announceResults();
    } else if (confirmingRemoval !== null) {
      confirmingRemoval = null;
      render();
    }
    return;
  }
  if (event.key === "Enter" && target instanceof HTMLInputElement && !event.isComposing) {
    if (target.dataset.languageInput !== undefined) {
      event.preventDefault();
      addLanguage();
    } else if (target.dataset.priceInput !== undefined) {
      event.preventDefault();
      addPrice();
    } else if (target.dataset.skillName !== undefined) {
      event.preventDefault();
      const action = skillToCreate();
      if (action) {
        dispatch(action);
        render();
      }
    } else if (target.dataset.providerField || target.dataset.providerKey !== undefined) {
      event.preventDefault();
      const action = providerToSave();
      if (action) {
        dispatch(action);
        render();
      }
    } else if (target.dataset.mcpField) {
      event.preventDefault();
      const action = serverToAdd();
      if (action) {
        dispatch(action);
        render();
      }
    }
    return;
  }
  if (target.closest("#nav") && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
    moveThroughNav(event);
  }
  if (target.dataset.pluginsTab !== undefined && ["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) {
    event.preventDefault();
    const index = PLUGINS_TABS.indexOf(target.dataset.pluginsTab as PluginsTab);
    const last = PLUGINS_TABS.length - 1;
    const next =
      event.key === "Home" ? 0 : event.key === "End" ? last : event.key === "ArrowRight" ? (index === last ? 0 : index + 1) : index <= 0 ? last : index - 1;
    openPluginsTab(PLUGINS_TABS[next]);
    focusField(`plugins-tab-${PLUGINS_TABS[next] ?? ""}`);
  }
}

/** A tab inside Plugins. Like changing section, it drops a pending removal. */
function openPluginsTab(tab: string | undefined): void {
  if (!isPluginsTab(tab) || tab === pluginsTab) {
    return;
  }
  pluginsTab = tab;
  confirmingRemoval = null;
  render();
}

/** Arrow keys walk the section list and open what they land on, like tabs. */
function moveThroughNav(event: KeyboardEvent): void {
  const items = [...nav.querySelectorAll<HTMLElement>("[data-nav]")];
  const index = items.findIndex((item) => item === document.activeElement);
  if (index < 0) {
    return;
  }
  event.preventDefault();
  const last = items.length - 1;
  const next =
    event.key === "Home" ? 0 : event.key === "End" ? last : event.key === "ArrowDown" ? (index === last ? 0 : index + 1) : index === 0 ? last : index - 1;
  const id = items[next]?.dataset.nav;
  open(id);
  focusField(`nav-${id ?? ""}`);
}

function announceResults(): void {
  window.clearTimeout(announceTimer);
  announceTimer = window.setTimeout(() => {
    announcer.textContent = query.trim() ? `${resultCount} result${resultCount === 1 ? "" : "s"}` : "";
  }, 400);
}

function showToast(kind: "info" | "error", text: string): void {
  const node = document.createElement("div");
  node.className = `toast ${kind}`;
  node.setAttribute("role", kind === "error" ? "alert" : "status");
  node.innerHTML =
    `${kind === "error" ? icons.warn : icons.check}<span class="toast-text">${escapeHtml(text)}</span>` +
    `<button type="button" class="toast-close" data-dismiss aria-label="Dismiss">${icons.close}</button>`;
  toasts.append(node);
  while (toasts.childElementCount > MAX_TOASTS) {
    toasts.firstElementChild?.remove();
  }
  window.setTimeout(() => node.remove(), TOAST_MS[kind]);
}
