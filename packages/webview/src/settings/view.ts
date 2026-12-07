import type { McpTransport, SettingsSnapshot, WireApi } from "@ditfa-ide/contract/settings";

/**
 * What every section builder reads. The builders are pure: they turn this into
 * markup, and `main.ts` owns everything that changes.
 */

export type SectionId =
  | "account"
  | "models"
  | "agent"
  | "completion"
  | "voice"
  | "roundtable"
  | "plugins"
  | "about";

/** The tabs inside Plugins. */
export const PLUGINS_TABS = ["connectors", "skills", "servers", "rules"] as const;
export type PluginsTab = (typeof PLUGINS_TABS)[number];

export function isPluginsTab(value: unknown): value is PluginsTab {
  return typeof value === "string" && (PLUGINS_TABS as readonly string[]).includes(value);
}

/** The add-server form keeps its text here, so a snapshot arriving mid-typing does not wipe it. */
export interface McpForm {
  name: string;
  transport: McpTransport;
  target: string;
  /** The server being edited (its name stays), or null when adding. */
  editing?: string | null;
}

/** The add/edit provider form. The key typed into it is kept apart, out of anything that renders. */
export interface ProviderForm {
  name: string;
  baseUrl: string;
  wireApi: WireApi;
  headers: string;
  models: string;
  /** The custom provider being edited, or null when adding. */
  editing: string | null;
}

export interface ViewContext {
  /** The saved snapshot with the user's pending edits on top. */
  snapshot: SettingsSnapshot;
  /** Setting keys and action keys the host is working on. */
  busy: ReadonlySet<string>;
  /** Text typed into a field and not committed yet, by field id. */
  drafts: ReadonlyMap<string, string>;
  /** Inline validation messages, by field id. */
  errors: ReadonlyMap<string, string>;
  mcpForm: McpForm;
  /** The name typed for a new skill. */
  skillName: string;
  /** The MCP server (or `skill:<path>`) whose Remove button is waiting for a second click. */
  confirmingRemoval: string | null;
  /** The add/edit provider form, when open. */
  providerForm: ProviderForm | null;
  /** The provider whose key form is open, and the reason its last key was refused. */
  keyForm: { providerId: string; error: string | null } | null;
  /** The open tab inside Plugins. Search still covers every tab. */
  pluginsTab: PluginsTab;
  now: number;
}

export interface Row {
  id: string;
  html: string;
  /** Plain text the search matches against. */
  search: string;
  /** Renders on its own rather than inside the group's card. */
  block?: boolean;
  /** Repeats a control that lives in another section, so search skips it. */
  alias?: boolean;
}

export interface Group {
  title: string;
  note?: string;
  rows: Row[];
  /** In a section with tabs, the tab that shows the group. */
  tab?: PluginsTab;
}
