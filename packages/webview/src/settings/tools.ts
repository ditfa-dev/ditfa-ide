import type { ConnectionState } from "@ditfa-ide/contract";
import {
  actionKey,
  type McpServer,
  type SettingsLinks,
  type SkillInfo,
  type TerminalAccess,
  type TerminalBridgeState,
} from "@ditfa-ide/contract/settings";
import { icons } from "@ditfa-ide/webview/icons";
import { escapeHtml } from "@ditfa-ide/webview/markdown";
import { button, chip, data, dot, row, select, type Choice, type Field, type Tone } from "./controls";
import { settingsIcons } from "./icons";
import type { Group, Row, ViewContext } from "./view";

/** The Plugins and About sections. */

const esc = escapeHtml;

/**
 * Plugins: everything the agent can use. Your Ditfa account's tools and connectors (the same ones as on the web),
 * MCP servers on this computer, skills, and the project's rules.
 */
export function pluginGroups(ctx: ViewContext): Group[] {
  const { servers } = ctx.snapshot.mcp;
  return [
    {
      title: "From your Ditfa account",
      note: "The same tools and connectors as Plugins on the web. The agent here uses them through your sign-in.",
      rows: [ditfaToolsRow(ctx), ...connectorRows(ctx)],
    },
    {
      title: "MCP servers on this computer",
      note: "Servers give the agent more tools. They run with your permissions, so add only ones you trust.",
      rows: servers.length
        ? servers.map((server, index) => serverRow(ctx, server, index))
        : [
            {
              id: "mcp-empty",
              html: row({ id: "mcp-empty", label: "No servers yet", description: "Pick a popular one below, or add your own." }, ""),
              search: "mcp servers none",
            },
          ],
    },
    { title: ctx.mcpForm.editing ? `Edit ${ctx.mcpForm.editing}` : "Add a server", rows: [formRow(ctx)] },
    ...skillGroups(ctx),
    {
      title: "Terminal access",
      note: "Commands run in a terminal you can see. Output Ditfa reads has obvious secrets hidden first.",
      rows: [terminalAccessRow(ctx)],
    },
  ];
}

/** Popular servers that start with no keys: one click fills the form. */
export const MCP_PRESETS: readonly { id: string; label: string; transport: "stdio" | "http"; target: string }[] = [
  { id: "context7", label: "Context7 docs", transport: "http", target: "https://mcp.context7.com/mcp" },
  { id: "playwright", label: "Playwright browser", transport: "stdio", target: "npx -y @playwright/mcp@latest" },
  { id: "deepwiki", label: "DeepWiki", transport: "http", target: "https://mcp.deepwiki.com/mcp" },
  { id: "memory", label: "Memory", transport: "stdio", target: "npx -y @modelcontextprotocol/server-memory" },
  { id: "fetch", label: "Fetch", transport: "stdio", target: "uvx mcp-server-fetch" },
];

const CONNECTOR_STATUS: Readonly<Record<string, { label: string; tone: Tone }>> = {
  ok: { label: "Connected", tone: "ok" },
  connected: { label: "Connected", tone: "ok" },
  needs_reconnect: { label: "Connect again on the web", tone: "warn" },
  error: { label: "Not responding", tone: "danger" },
};

function connectorRows(ctx: ViewContext): Row[] {
  const { connectors } = ctx.snapshot.mcp;
  if (!ctx.snapshot.account.signedIn || connectors === null) return [];
  const add: Row = {
    id: "connectors-add",
    html: row(
      {
        id: "connectors-add",
        label: connectors.length ? "Add connectors" : "Connectors",
        description: connectors.length
          ? "Connect more apps on the web; they show up here."
          : "Connect GitHub, Notion, Linear and other apps on the web, and the agent here can use them too.",
      },
      button("Open Plugins", data({ action: "openConnectors" }), { icon: settingsIcons.external, focus: "connectors-open" }),
    ),
    search: "connectors connect apps add plugins web github notion linear",
  };
  return [
    ...connectors.map((connector, index): Row => {
      const id = `connector-${index}`;
      const status = CONNECTOR_STATUS[connector.status] ?? { label: connector.status, tone: "muted" as Tone };
      const tools = connector.toolCount ? `${connector.toolCount} tool${connector.toolCount === 1 ? "" : "s"}` : "Connector";
      return {
        id,
        html: row({ id, label: connector.name, description: tools }, "", { badge: chip(status.label, { tone: status.tone }) }),
        search: `connector ${connector.name} ${status.label}`,
      };
    }),
    add,
  ];
}

function ditfaToolsRow(ctx: ViewContext): Row {
  const id = "mcp-ditfa";
  const { connected, endpoint } = ctx.snapshot.mcp.ditfaTools;
  const signedIn = ctx.snapshot.account.signedIn;
  const field: Field = {
    id,
    label: "Ditfa tools",
    description: connected
      ? "Web search, image and video generation, and your connected apps, ready for the agent."
      : signedIn
        ? "Not connected. Check your connections, then refresh."
        : "Sign in with Ditfa to give the agent web search, media generation and your connected apps.",
  };
  const control = signedIn
    ? button("Manage connections", data({ action: "openLink", link: "connections" }), {
        icon: settingsIcons.external,
        focus: `${id}-manage`,
      })
    : button("Sign in", data({ action: "signIn" }), { focus: `${id}-sign-in`, busy: ctx.busy.has("signIn") });
  return {
    id,
    html: row(field, control, {
      badge: chip(connected ? "Connected" : "Not connected", { tone: connected ? "ok" : "muted" }),
      ...(endpoint ? { extra: `<div class="row-desc"><code>${esc(endpoint)}</code></div>` } : {}),
    }),
    search: "ditfa tools web search image video connected apps connections",
  };
}

const TERMINAL_ACCESS: readonly (Choice & { value: TerminalAccess })[] = [
  { value: "off", label: "Off" },
  { value: "ask", label: "Ask before running commands" },
  { value: "allow", label: "Read and run without asking" },
];

const BRIDGE: Readonly<Record<TerminalBridgeState, { label: string; tone: Tone }>> = {
  off: { label: "Off", tone: "muted" },
  signedOut: { label: "Sign in to connect", tone: "muted" },
  connecting: { label: "Connecting", tone: "muted" },
  connected: { label: "Connected", tone: "ok" },
  standby: { label: "Another window is connected", tone: "muted" },
  refused: { label: "Refused", tone: "danger" },
};

function terminalAccessRow(ctx: ViewContext): Row {
  const id = "mcp-terminal-access";
  const key = "mcp.terminalAccess";
  const { terminalAccess, terminalBridge, terminalBridgeError } = ctx.snapshot.mcp;
  const error = ctx.errors.get(id) ?? (terminalBridge === "refused" ? terminalBridgeError : undefined);
  const field: Field = {
    id,
    label: "Terminal access",
    description:
      "Lets Ditfa — in the web app, the desktop app and here — read your editor's terminals and, if you allow, run commands in them. Uses your Ditfa sign-in.",
    busy: ctx.busy.has(key),
    ...(error ? { error } : {}),
  };
  const status = BRIDGE[terminalBridge];
  return {
    id,
    html: row(field, select(field, { kind: "choice", key }, TERMINAL_ACCESS, terminalAccess), {
      badge: chip(status.label, { tone: status.tone }),
    }),
    search: `terminal access shell commands run read device bridge web desktop ${TERMINAL_ACCESS.map((choice) => choice.label).join(" ")} ${status.label}`,
  };
}

const STATUS: Readonly<Record<McpServer["status"], { label: string; tone: Tone }>> = {
  connected: { label: "Connected", tone: "ok" },
  error: { label: "Failed to start", tone: "danger" },
  disabled: { label: "Off", tone: "muted" },
  unknown: { label: "Not started yet", tone: "muted" },
};

function serverRow(ctx: ViewContext, server: McpServer, index: number): Row {
  const id = `mcp-server-${index}`;
  const toggleKey = actionKey({ type: "toggleMcpServer", name: server.name, enabled: !server.enabled });
  const removeKey = actionKey({ type: "removeMcpServer", name: server.name });
  const status = STATUS[server.status];
  const tools =
    server.status === "connected" && server.tools !== undefined
      ? ` · ${server.tools} tool${server.tools === 1 ? "" : "s"}`
      : "";
  const field: Field = {
    id,
    label: server.name,
    busy: ctx.busy.has(toggleKey) || ctx.busy.has(removeKey),
    ...(server.error ? { error: server.error } : {}),
  };
  const confirming = ctx.confirmingRemoval === server.name;
  const edit = button("Edit", data({ action: "editMcpServer", name: server.name }), {
    variant: "ghost",
    icon: settingsIcons.edit,
    focus: `${id}-edit`,
    label: `Edit ${server.name}`,
  });
  const toggleSwitch =
    `<input type="checkbox" role="switch" class="switch"${data({ "mcp-toggle": server.name, focus: `${id}-toggle` })}` +
    `${server.enabled ? " checked" : ""} aria-labelledby="${id}-label" />`;
  const remove = button(confirming ? "Confirm" : "Remove", data({ action: "removeMcpServer", name: server.name }), {
    variant: confirming ? "danger" : "ghost",
    icon: icons.trash,
    focus: `${id}-remove`,
    label: confirming ? `Confirm removing ${server.name}` : `Remove ${server.name}`,
  });
  const extra =
    `<div class="row-desc target"><code>${esc(server.target)}</code></div>` +
    `<div class="row-desc status">${dot(status.tone)}<span>${esc(status.label + tools)}</span></div>`;
  return {
    id,
    html: row(field, toggleSwitch + edit + remove, {
      badge: chip(server.transport === "stdio" ? "Command" : "HTTP"),
      extra,
      className: server.enabled ? "" : "muted-row",
    }),
    search: `mcp server ${server.name} ${server.target} ${server.transport} ${status.label}`,
  };
}

function formRow(ctx: ViewContext): Row {
  const { mcpForm: form } = ctx;
  const http = form.transport === "http";
  const nameError = ctx.errors.get("mcp-name");
  const targetError = ctx.errors.get("mcp-target");
  const error = (id: string, message: string | undefined) =>
    message ? `<div class="row-error" id="${id}-error">${icons.warn}<span>${esc(message)}</span></div>` : "";
  const invalid = (id: string, message: string | undefined) =>
    message ? ` aria-invalid="true" aria-describedby="${id}-error"` : "";
  const editing = form.editing ?? null;
  const presets = editing
    ? ""
    : `<div class="presets"><span class="form-label">Popular</span>` +
      MCP_PRESETS.map(
        (preset) =>
          `<button type="button" class="preset"${data({ action: "mcpPreset", preset: preset.id, focus: `mcp-preset-${preset.id}` })}>${esc(preset.label)}</button>`,
      ).join("") +
      `</div>`;
  const html =
    `<div class="card form">` +
    presets +
    `<div class="form-grid">` +
    `<label class="form-field"><span class="form-label">Name</span>` +
    `<input type="text" class="input" placeholder="e.g. my-server" spellcheck="false" autocomplete="off" value="${esc(form.name)}"` +
    `${editing ? " readonly" : ""}${data({ "mcp-field": "name", focus: "mcp-name" })}${invalid("mcp-name", nameError)} />${error("mcp-name", nameError)}</label>` +
    `<label class="form-field"><span class="form-label">Type</span>` +
    `<select class="select"${data({ "mcp-field": "transport", focus: "mcp-transport" })}>` +
    `<option value="stdio"${http ? "" : " selected"}>Command (stdio)</option>` +
    `<option value="http"${http ? " selected" : ""}>URL (HTTP)</option></select></label>` +
    `<label class="form-field wide"><span class="form-label">${http ? "URL" : "Command"}</span>` +
    `<input type="text" class="input mono" spellcheck="false" autocomplete="off" value="${esc(form.target)}"` +
    ` placeholder="${http ? "https://mcp.example.com/mcp" : "npx -y @modelcontextprotocol/server-github"}"` +
    `${data({ "mcp-field": "target", focus: "mcp-target" })}${invalid("mcp-target", targetError)} />` +
    `${error("mcp-target", targetError)}</label>` +
    `</div><div class="form-foot"><span class="form-hint">Ditfa starts the server the next time a conversation begins.</span>` +
    (editing ? button("Cancel", data({ action: "cancelMcpEdit" }), { variant: "ghost", focus: "mcp-cancel" }) : "") +
    button(editing ? "Save" : "Add server", data({ action: "addMcpServer" }), {
      variant: "primary",
      icon: editing ? settingsIcons.check : icons.plus,
      focus: "mcp-add",
      busy: ctx.busy.has("addMcpServer"),
    }) +
    `</div></div>`;
  return { id: "mcp-form", block: true, html, search: `add mcp server new command url stdio http popular ${MCP_PRESETS.map((preset) => preset.label).join(" ")}` };
}

const SKILL_SCOPE: Readonly<Record<string, string>> = {
  user: "Yours",
  repo: "This project",
  system: "Built in",
  admin: "Set by your admin",
};

function skillGroups(ctx: ViewContext): Group[] {
  const { skills } = ctx.snapshot;
  const nameError = ctx.errors.get("skill-name");
  const create: Row = {
    id: "skill-new",
    block: true,
    html:
      `<div class="card form"><div class="form-grid">` +
      `<label class="form-field wide"><span class="form-label">New skill</span>` +
      `<input type="text" class="input mono" placeholder="e.g. release-notes" spellcheck="false" autocomplete="off" value="${esc(ctx.skillName)}"` +
      `${data({ "skill-name": "", focus: "skill-name" })}${nameError ? ` aria-invalid="true" aria-describedby="skill-name-error"` : ""} />` +
      (nameError ? `<div class="row-error" id="skill-name-error">${icons.warn}<span>${esc(nameError)}</span></div>` : "") +
      `</label></div><div class="form-foot"><span class="form-hint">Creates ~/.ditfa/skills/&lt;name&gt;/SKILL.md and opens it. Use it with /name.</span>` +
      button("Open folder", data({ action: "openSkillsFolder" }), { variant: "ghost", icon: icons.folder, focus: "skills-folder-open" }) +
      button("Create", data({ action: "createSkill" }), {
        variant: "primary",
        icon: icons.plus,
        focus: "skill-create",
        busy: ctx.busy.has("createSkill"),
      }) +
      `</div></div>`,
    search: "skills new create add folder",
  };
  return [
    {
      title: "Skills",
      note: "A skill is a folder with a SKILL.md that teaches the agent a task. Type / in the chat to use one. Turn off the ones you do not want.",
      rows: [...skills.map((skill, index) => skillRow(ctx, skill, index)), create],
    },
    { title: "Project rules", rows: [rulesRow(ctx)] },
  ];
}

function skillRow(ctx: ViewContext, skill: SkillInfo, index: number): Row {
  const id = `skill-${index}`;
  const ownable = skill.scope === "user" || skill.scope === "repo";
  const toggleKey = actionKey({ type: "toggleSkill", path: skill.path, enabled: !skill.enabled });
  const deleteKey = actionKey({ type: "deleteSkill", path: skill.path });
  const confirming = ctx.confirmingRemoval === `skill:${skill.path}`;
  const toggleSwitch =
    `<input type="checkbox" role="switch" class="switch"${data({ "skill-toggle": skill.path, focus: `${id}-toggle` })}` +
    `${skill.enabled ? " checked" : ""} aria-labelledby="${id}-label" />`;
  const edit = button("Edit", data({ action: "editSkill", path: skill.path }), {
    variant: "ghost",
    icon: settingsIcons.edit,
    focus: `${id}-edit`,
    label: `Edit ${skill.name}`,
  });
  const remove = ownable
    ? button(confirming ? "Confirm" : "Delete", data({ action: "deleteSkill", path: skill.path }), {
        variant: confirming ? "danger" : "ghost",
        icon: icons.trash,
        focus: `${id}-delete`,
        label: confirming ? `Confirm deleting ${skill.name}` : `Delete ${skill.name}`,
      })
    : "";
  return {
    id,
    html: row(
      { id, label: skill.name, description: skill.description, busy: ctx.busy.has(toggleKey) || ctx.busy.has(deleteKey) },
      toggleSwitch + edit + remove,
      {
        badge: chip(SKILL_SCOPE[skill.scope] ?? skill.scope),
        extra: `<div class="row-desc"><code>${esc(skill.path)}</code></div>`,
        className: skill.enabled ? "" : "muted-row",
      },
    ),
    search: `skill ${skill.name} ${skill.description} ${SKILL_SCOPE[skill.scope] ?? ""}`,
  };
}

function rulesRow(ctx: ViewContext): Row {
  const id = "rules";
  const { projectRulesPath: path, exists } = ctx.snapshot.rules;
  const search = "project rules agents.md instructions conventions";
  if (path === null) {
    const field = { id, label: "Project rules", description: "Open a folder to give the agent rules for a project." };
    return { id, html: row(field, ""), search };
  }
  const field = {
    id,
    label: "Project rules",
    description: exists
      ? "The agent reads this file at the start of every conversation in this project."
      : "No rules yet. Tell the agent how this project builds and tests, its conventions, and what to avoid.",
  };
  const control = exists
    ? button("Open", data({ action: "openRules" }), { icon: icons.file, focus: "rules-open", busy: ctx.busy.has("openRules") })
    : button("Create", data({ action: "createRules" }), {
        variant: "primary",
        icon: icons.plus,
        focus: "rules-create",
        busy: ctx.busy.has("createRules"),
      });
  return { id, html: row(field, control, { extra: `<div class="row-desc"><code>${esc(path)}</code></div>` }), search };
}

const ENGINE: Readonly<Record<ConnectionState, { label: string; tone: Tone }>> = {
  starting: { label: "Starting", tone: "muted" },
  ready: { label: "Running", tone: "ok" },
  missingBinary: { label: "Not installed", tone: "warn" },
  installing: { label: "Installing", tone: "muted" },
  unavailable: { label: "Not running", tone: "danger" },
};

const HELP_LINKS: readonly { link: keyof SettingsLinks; label: string; description: string }[] = [
  { link: "docs", label: "Documentation", description: "Guides for every feature, and how to configure them." },
  { link: "changelog", label: "What's new", description: "Changes in each release." },
  { link: "issues", label: "Report an issue", description: "Tell us what went wrong. Diagnostics help us fix it fast." },
];

export function aboutGroups(ctx: ViewContext): Group[] {
  const { about } = ctx.snapshot;
  const engine = ENGINE[about.engineStatus];
  const versions: Row[] = [
    {
      id: "about-extension",
      html: row({ id: "about-extension", label: "Ditfa Code" }, `<span class="version">${esc(about.extensionVersion)}</span>`),
      search: `version extension ${about.extensionVersion}`,
    },
    {
      id: "about-engine",
      html: row(
        { id: "about-engine", label: "Engine" },
        `<span class="version">${esc(about.engineVersion ?? "Unknown")}</span>`,
        { badge: chip(engine.label, { tone: engine.tone }) },
      ),
      search: `version engine ${about.engineVersion ?? ""} ${engine.label}`,
    },
  ];
  const tools: Row[] = [
    actionRow(ctx, "about-doctor", "runDoctor", settingsIcons.doctor, {
      label: "Diagnostics",
      description: "Checks the engine, your keys and the network, and writes a report you can share. Key values are never in it.",
      text: "Run diagnostics",
      keywords: "doctor troubleshoot report",
    }),
    actionRow(ctx, "about-logs", "showLogs", icons.terminal, {
      label: "Logs",
      description: "What the extension and the engine have been doing.",
      text: "Show logs",
      keywords: "output debug",
    }),
    actionRow(ctx, "about-refresh", "refresh", settingsIcons.refresh, {
      label: "Account, usage and models",
      description: "Load them again, for example after changing your plan on the web.",
      text: "Refresh",
      keywords: "reload sync",
    }),
  ];
  const help = HELP_LINKS.map((link): Row => {
    const id = `about-${link.link}`;
    return {
      id,
      html: row(
        { id, label: link.label, description: link.description },
        button("Open", data({ action: "openLink", link: link.link }), {
          icon: settingsIcons.external,
          focus: `${id}-open`,
          label: `Open ${link.label}`,
        }),
      ),
      search: `${link.label} ${link.description} help`,
    };
  });
  return [
    { title: "Versions", rows: versions },
    { title: "Troubleshooting", rows: tools },
    { title: "Help", rows: help },
  ];
}

function actionRow(
  ctx: ViewContext,
  id: string,
  action: "runDoctor" | "showLogs" | "refresh",
  icon: string,
  copy: { label: string; description: string; text: string; keywords: string },
): Row {
  return {
    id,
    html: row(
      { id, label: copy.label, description: copy.description },
      button(copy.text, data({ action }), { icon, focus: `${id}-run`, busy: ctx.busy.has(action) }),
    ),
    search: `${copy.label} ${copy.description} ${copy.text} ${copy.keywords}`,
  };
}
