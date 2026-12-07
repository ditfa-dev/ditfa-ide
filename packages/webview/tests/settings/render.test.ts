import { describe, expect, it } from "vitest";

import type { SettingsSnapshot } from "@ditfa-ide/contract/settings";
import { avatarSource } from "@ditfa-ide/webview/settings/account";
import { featureChoices, parseModelValue } from "@ditfa-ide/webview/settings/models";
import { renderNav, renderResults, renderSection, SECTIONS, searchRows } from "@ditfa-ide/webview/settings/sections";
import { PLUGINS_TABS } from "@ditfa-ide/webview/settings/view";
import { context, model, snapshot } from "./fixture";

const HOSTILE = `<img src=x onerror="alert(1)">`;

/** A snapshot whose every string tries to break out of the markup. */
function hostile(): SettingsSnapshot {
  const base = snapshot();
  return snapshot({
    account: { ...base.account, name: HOSTILE, email: `"><script>alert(2)</script>`, initials: "<b>" },
    usage: { credits: { used: 1, limit: 2 }, quotas: [{ key: HOSTILE, label: HOSTILE, used: 1, limit: null }] },
    upgrade: { nextPlan: HOSTILE, label: HOSTILE, url: "https://ditfa.test/pricing", perks: [HOSTILE] },
    models: [model({ id: HOSTILE, label: HOSTILE, provider: HOSTILE, source: "apiKey", locked: true, requiredPlan: HOSTILE })],
    providers: [{ id: HOSTILE, name: HOSTILE, kind: "apiKey", hasKey: true, keyHint: HOSTILE, status: "invalidKey" }],
    features: { ...base.features, chat: { modelId: HOSTILE, provider: HOSTILE } },
    completion: { ...base.completion, disabledLanguages: [HOSTILE] },
    voice: { ...base.voice, language: HOSTILE, voice: HOSTILE, voices: [HOSTILE] },
    roundtable: { ...base.roundtable, participants: [HOSTILE], leader: HOSTILE },
    mcp: {
      servers: [
        { name: `x" onmouseover="alert(3)`, transport: "http", target: HOSTILE, enabled: true, status: "error", error: HOSTILE },
      ],
      ditfaTools: { connected: true, endpoint: HOSTILE },
      terminalAccess: "ask",
      terminalBridge: "refused",
      terminalBridgeError: HOSTILE,
      connectors: {
        state: "ready",
        planIncludes: false,
        requiredPlan: HOSTILE,
        items: [
          { id: HOSTILE, slug: HOSTILE, name: HOSTILE, description: HOSTILE, connected: true, status: HOSTILE, lastError: HOSTILE, toolCount: 1, iconUrl: HOSTILE },
          { id: HOSTILE, slug: HOSTILE, name: HOSTILE, description: HOSTILE, connected: false, status: "available", lastError: null, toolCount: null, iconUrl: `data:image/png;base64,AAAA" onerror="alert(4)` },
        ],
      },
    },
    skills: [{ name: HOSTILE, description: HOSTILE, path: HOSTILE, enabled: true, scope: "user" }],
    rules: { projectRulesPath: HOSTILE, exists: true },
    about: { extensionVersion: HOSTILE, engineVersion: HOSTILE, engineStatus: "ready" },
  });
}

function expectInert(html: string, where: string): void {
  expect(html, where).not.toContain("<img src=x");
  expect(html, where).not.toContain("<script>");
  expect(html, where).not.toContain("<b>");
  expect(html, where).not.toContain('onmouseover="alert');
}

describe("custom providers", () => {
  const custom = {
    id: "custom-gw",
    name: HOSTILE,
    kind: "custom" as const,
    hasKey: true,
    keyHint: "…abcd",
    baseUrl: HOSTILE,
    status: "ready" as const,
    wireApi: "chat" as const,
    headerNames: [HOSTILE],
    modelIds: [HOSTILE],
  };

  it("lists them with edit and remove, and offers the add form", () => {
    const html = renderSection(context(snapshot({ providers: [...snapshot().providers, custom] })), "models");
    expectInert(html, "models");
    expect(html).toContain('data-action="editCustomProvider"');
    expect(html).toContain('data-action="removeCustomProvider"');
    expect(html).toContain('data-action="openProviderForm"');
    expect(html).toContain("Key saved (…abcd)");
  });

  it("renders the form without ever putting a key in the markup", () => {
    const form = { name: HOSTILE, baseUrl: HOSTILE, wireApi: "responses" as const, headers: HOSTILE, models: HOSTILE, editing: "custom-gw" };
    const ctx = context(snapshot({ providers: [custom] }), {
      providerForm: form,
      errors: new Map([["provider-baseUrl", HOSTILE]]),
    });
    const html = renderSection(ctx, "models");
    expectInert(html, "form");
    expect(html).toContain('data-provider-key=""');
    expect(html).toContain('value="responses" selected');
    expect(html).toContain("Leave empty to keep the saved key (…abcd)");
    expect(html).toContain('aria-invalid="true" aria-describedby="provider-baseUrl-error"');
    expect(html).not.toContain('data-action="openProviderForm"');
    // The provider being edited is the form, not also a row.
    expect(html).not.toContain('data-action="editCustomProvider"');
    expect(html).toContain("Anthropic- and Gemini-style");
  });
});

describe("rendering", () => {
  it("escapes everything from the snapshot and from what the user typed, in every section", () => {
    const ctx = context(hostile(), {
      drafts: new Map([["completion-languages", HOSTILE]]),
      errors: new Map([["mcp-name", HOSTILE]]),
      mcpForm: { name: HOSTILE, transport: "http", target: HOSTILE },
    });
    for (const section of SECTIONS) {
      const html = renderSection(ctx, section.id);
      expectInert(html, section.id);
    }
    for (const pluginsTab of PLUGINS_TABS) {
      const html = renderSection({ ...ctx, pluginsTab }, "plugins");
      expectInert(html, `plugins ${pluginsTab}`);
      expect(html, pluginsTab).not.toContain('onerror="alert(4)');
    }
    expect(renderSection(ctx, "account")).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expectInert(renderResults(searchRows(ctx, "img"), HOSTILE), "search results");
  });

  it("puts link names in the markup, never URLs, so the page cannot be steered to another site", () => {
    const html = SECTIONS.map((section) => renderSection(context(), section.id)).join("");
    expect(html).toContain('data-link="manage"');
    expect(html).toContain('data-link="upgrade"');
    expect(html).not.toContain("https://ditfa.test");
  });

  it("accepts only inline raster pictures as avatars", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    expect(avatarSource(png)).toBe(png);
    expect(avatarSource("https://example.com/me.png")).toBeNull();
    expect(avatarSource("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(avatarSource(`${png}" onerror="alert(1)`)).toBeNull();
    expect(avatarSource(null)).toBeNull();
    const html = renderSection(context(snapshot({ account: { ...snapshot().account, avatarUrl: png } })), "account");
    expect(html).toContain(`<img src="${png}" alt="" data-avatar />`);
    expect(html).toContain("<span>SL</span>");
  });

  it("welcomes a signed-out user with all three ways in", () => {
    const html = renderSection(context(snapshot({ account: { ...snapshot().account, signedIn: false } })), "account");
    expect(html).toContain("Welcome to Ditfa Code");
    expect(html).toContain('data-action="signIn"');
    expect(html).toContain('data-action="useApiKey"');
    expect(html).toContain('data-action="useLocalModel"');
    expect(html).not.toContain('data-action="signOut"');
  });

  it("shows the upgrade card only when the host offers one", () => {
    expect(renderSection(context(), "account")).toContain('data-link="upgrade"');
    expect(renderSection(context(snapshot({ upgrade: null })), "account")).not.toContain('data-link="upgrade"');
  });

  it("shows a token-billed plan's usage as a share left, never as counts", () => {
    const usage = { credits: { used: 27, limit: 100, unit: "percent" as const, windowHours: 5 }, quotas: [] };
    const html = renderSection(context(snapshot({ usage })), "account");
    expect(html).toContain(">Usage</div>");
    expect(html).toContain("73% left");
    expect(html).toContain("Refills over 5 hours");
    expect(html).not.toContain("27 / 100");
    const low = renderSection(context(snapshot({ usage: { ...usage, credits: { ...usage.credits, used: 95 } } })), "account");
    expect(low).toContain("You&#39;re running low on usage");
    const unlimited = renderSection(context(snapshot({ usage: { credits: { used: 0, limit: null, unit: "percent" as const }, quotas: [] } })), "account");
    expect(unlimited).toContain("No usage limit on your plan");
  });

  it("tells near, over and unlimited usage apart in text, not only in color", () => {
    const usage = {
      credits: { used: 450, limit: 500 },
      quotas: [
        { key: "video", label: "Video seconds", used: 70, limit: 60 },
        { key: "voice", label: "Voice minutes", used: 5, limit: null },
      ],
    };
    const html = renderSection(context(snapshot({ usage })), "account");
    expect(html).toContain('class="meter tone-near" role="meter"');
    expect(html).toContain('aria-valuetext="450 / 500, 50 left"');
    expect(html).toContain("You&#39;re running low on credits");
    expect(html).toContain("10 over the limit");
    // A meter cannot report more than its maximum.
    expect(html).toContain('aria-valuemax="60" aria-valuenow="60"');
    expect(html).toContain('<div class="meter unlimited" aria-hidden="true"></div>');
    expect(html).toContain("Unlimited");
  });

  it("shows what unlocks a locked model, with a way to get it", () => {
    const html = renderSection(context(), "models");
    expect(html).toContain("Requires Pro");
    expect(html).toContain('aria-label="Upgrade to use Claude Opus"');
    expect(html).toContain("200K context");
  });

  it("marks a row the host is saving as busy", () => {
    const html = renderSection(context(snapshot(), { busy: new Set(["agent.permission"]) }), "agent");
    expect(html).toContain('aria-busy="true"');
    expect(renderSection(context(), "agent")).not.toContain('aria-busy="true"');
  });

  it("asks for a second click before removing an MCP server", () => {
    const servers = context(snapshot(), { pluginsTab: "servers" });
    expect(renderSection(servers, "plugins")).toContain('aria-label="Remove github"');
    const armed = renderSection({ ...servers, confirmingRemoval: "github" }, "plugins");
    expect(armed).toContain('aria-label="Confirm removing github"');
  });

  it("shows Plugins as tabs, and only the open tab's groups", () => {
    const html = renderSection(context(), "plugins");
    expect(html).toContain('role="tablist"');
    expect(html).toContain('id="plugins-tab-connectors" aria-selected="true"');
    expect(html).toContain('id="plugins-tab-servers" aria-selected="false"');
    expect(html).toContain('aria-labelledby="plugins-tab-connectors"');
    // The connectors tab does not draw the other tabs' rows.
    expect(html).not.toContain('data-action="mcpPreset"');
    expect(html).not.toContain('data-action="createSkill"');
    // Counts: one connected connector, two skills, one server.
    expect(html).toMatch(/plugins-tab-skills"[^>]*>.*?<span class="subtab-count">2<\/span>/);
  });

  it("lists the account's connectors read-only, each linking to the web", () => {
    const html = renderSection(context(), "plugins");
    expect(html).toContain("GitHub");
    expect(html).toContain("Issues and pull requests.");
    expect(html).toContain("12 tools");
    expect(html).toContain("Connected");
    expect(html).toContain("Available on the web");
    expect(html).toContain("Not connected");
    expect(html).toContain('data-action="openConnectors" data-connector="c1"');
    expect(html).toContain('aria-label="Manage GitHub on the web"');
    expect(html).toContain('aria-label="Connect Linear on the web"');
    expect(html).toContain('data-focus="connectors-manage"');
    // Nothing on this tab edits the account: no switches, no remove buttons.
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain("Remove");
    // The initial stands in for a missing logo.
    expect(html).toContain('<span class="plugin-logo" aria-hidden="true"><span>G</span></span>');
  });

  it("shows a connector logo only when it is an inlined raster image", () => {
    const base = snapshot();
    const items = (iconUrl: string) =>
      snapshot({
        mcp: {
          ...base.mcp,
          connectors: {
            state: "ready",
            planIncludes: true,
            requiredPlan: null,
            items: [{ id: "c1", slug: null, name: "GitHub", description: null, connected: true, status: "active", lastError: null, toolCount: null, iconUrl }],
          },
        },
      });
    expect(renderSection(context(items("data:image/png;base64,iVBORw0KGgo=")), "plugins")).toContain(
      '<img src="data:image/png;base64,iVBORw0KGgo=" alt="" data-avatar />',
    );
    expect(renderSection(context(items("data:image/svg+xml;base64,PHN2Zz4=")), "plugins")).not.toContain("<img");
    expect(renderSection(context(items("https://example.com/logo.png")), "plugins")).not.toContain("<img");
  });

  it("says why there are no connectors: signed out, failed to load, or none connected", () => {
    const base = snapshot();
    const withConnectors = (connectors: SettingsSnapshot["mcp"]["connectors"]) =>
      renderSection(context(snapshot({ mcp: { ...base.mcp, connectors } })), "plugins");
    // A snapshot that is signed out shows no account data, even if it still carries a list.
    const stale = renderSection(context(snapshot({ account: { ...base.account, signedIn: false } })), "plugins");
    expect(stale).toContain("Sign in to see your connectors");
    expect(stale).not.toContain("Issues and pull requests.");
    const signedOut = withConnectors({ state: "signedOut" });
    expect(signedOut).toContain("Sign in to see your connectors");
    expect(signedOut).toContain('data-focus="connectors-sign-in"');
    const failed = withConnectors({ state: "error", error: "Request failed (502)" });
    expect(failed).toContain("Your connectors did not load");
    expect(failed).toContain("Request failed (502)");
    expect(failed).toContain('data-focus="connectors-retry"');
    const empty = withConnectors({ state: "ready", items: [], planIncludes: true, requiredPlan: null });
    expect(empty).toContain("No connectors yet");
    expect(empty).not.toContain("Available on the web");
    const locked = withConnectors({ state: "ready", items: [], planIncludes: false, requiredPlan: "Plus" });
    expect(locked).toContain("Your plan does not include connectors. They come with Plus and above.");
  });

  it("lists a few connectors that are not connected, and links to the rest", () => {
    const base = snapshot();
    const items = Array.from({ length: 11 }, (_, index) => ({
      id: `a${index}`,
      slug: null,
      name: `App ${index}`,
      description: null,
      connected: false,
      status: "available",
      lastError: null,
      toolCount: null,
      iconUrl: null,
    }));
    const html = renderSection(
      context(snapshot({ mcp: { ...base.mcp, connectors: { state: "ready", items, planIncludes: true, requiredPlan: null } } })),
      "plugins",
    );
    expect(html).toContain("App 7");
    expect(html).not.toContain("App 8");
    expect(html).toContain("3 more connectors on the web");
  });

  it("keeps MCP servers manageable on their own tab, with presets and terminal access", () => {
    const html = renderSection(context(snapshot(), { pluginsTab: "servers" }), "plugins");
    expect(html).toContain('data-action="mcpPreset"');
    expect(html).toContain('aria-label="Edit github"');
    expect(html).toContain('data-mcp-toggle="github"');
    expect(html).toContain("Terminal access");
    expect(html).not.toContain("GitHub</span>");
  });

  it("puts skills and project rules on their own tabs", () => {
    const skills = renderSection(context(snapshot(), { pluginsTab: "skills" }), "plugins");
    expect(skills).toContain('data-skill-toggle="~/.ditfa/skills/release-notes/SKILL.md"');
    expect(skills).toContain('aria-label="Delete release-notes"');
    // Built-in skills can be turned off and read, but not deleted.
    expect(skills).not.toContain('aria-label="Delete imagegen"');
    expect(skills).toContain("Built in");
    expect(skills).toContain('data-action="createSkill"');
    expect(skills).not.toContain('data-focus="rules-create"');
    const none = renderSection(context(snapshot({ skills: [] }), { pluginsTab: "skills" }), "plugins");
    expect(none).toContain("No skills yet");
    const rules = renderSection(context(snapshot(), { pluginsTab: "rules" }), "plugins");
    expect(rules).toContain('data-focus="rules-create"');
    expect(rules).not.toContain('data-action="createSkill"');
  });

  it("asks for a second click before deleting a skill, and turns the add form into an edit form", () => {
    const path = "~/.ditfa/skills/release-notes/SKILL.md";
    const armed = renderSection(context(snapshot(), { confirmingRemoval: `skill:${path}`, pluginsTab: "skills" }), "plugins");
    expect(armed).toContain('aria-label="Confirm deleting release-notes"');
    const editing = renderSection(
      context(snapshot(), {
        mcpForm: { name: "github", transport: "stdio", target: "npx server-github", editing: "github" },
        pluginsTab: "servers",
      }),
      "plugins",
    );
    expect(editing).toContain("Edit github");
    expect(editing).toContain("<span>Save</span>");
    expect(editing).not.toContain('data-action="mcpPreset"');
  });

  it("finds rows on Plugins tabs that are not open", () => {
    const ids = (query: string) => searchRows(context(), query).map((hit) => hit.row.id);
    expect(ids("github")).toContain("mcp-server-0");
    expect(ids("github")).toContain("connector-0");
    expect(ids("release notes")).toContain("skill-0");
    expect(ids("agents.md")).toContain("rules");
    // The tab strip itself is not a search result.
    expect(renderResults(searchRows(context(), "github"), "github")).not.toContain('role="tablist"');
  });

  it("counts matches per section in the navigation while searching", () => {
    const hits = searchRows(context(), "network");
    const nav = renderNav(null, hits);
    expect(nav).toContain('aria-label="Agent, 1 result"');
    expect(nav).toContain('aria-label="Voice, 0 results"');
    expect(nav).not.toContain('aria-current="page"');
    expect(renderNav("agent", null)).toContain('data-nav="agent" data-focus="nav-agent" tabindex="0" aria-current="page"');
  });
});

describe("model choices", () => {
  it("lists Default first, then the models that can serve the feature, locked ones disabled", () => {
    const choices = featureChoices(snapshot(), "chat");
    expect(choices[0]).toEqual({ value: "", label: "Default" });
    expect(choices.find((choice) => choice.label.startsWith("Claude Opus"))).toMatchObject({
      label: "Claude Opus (requires Pro)",
      disabled: true,
    });
    // The coder model serves completion only.
    expect(choices.some((choice) => choice.label === "Qwen Coder")).toBe(false);
  });

  it("keeps a chosen model that has gone away visible", () => {
    const state = snapshot({ features: { ...snapshot().features, chat: { modelId: "retired", provider: "ditfa" } } });
    expect(featureChoices(state, "chat").at(-1)).toMatchObject({ label: "retired (no longer available)", disabled: true });
  });

  it("round-trips provider and id through an option value", () => {
    const [, sonnet] = featureChoices(snapshot(), "chat");
    expect(parseModelValue(sonnet?.value ?? "")).toEqual({ provider: "ditfa", modelId: "sonnet" });
    expect(parseModelValue("")).toEqual({ modelId: null, provider: null });
    expect(parseModelValue("not json")).toBeNull();
    expect(parseModelValue('["only-one"]')).toBeNull();
  });
});
