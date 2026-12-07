/**
 * The account's connected apps (GitHub, Supabase, …) reach the agent as tools of the `ditfa` MCP server, named
 * `mcp__ditfa__<slug>__<tool>`. Two things go wrong without help:
 *
 * - The engine lists a server's tools once, when the thread's tools are first needed. An app connected on the web
 *   after that is invisible until the tools are listed again, so a change in the connected set has to reload them.
 * - Seen only as `mcp__ditfa__…`, the model takes them for Ditfa's own workspace tools and answers that it cannot
 *   reach GitHub while holding 46 GitHub tools. A short note with each message names the apps and their prefixes.
 */

export interface ConnectedApp {
  name: string;
  slug: string;
}

/** The server's tool-name prefix for an app's slug (`toModelToolName` in the Ditfa API): long slugs are hashed. */
export function appToolPrefix(server: string, slug: string): string | null {
  const clean = slug.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!clean || clean.length > 20) return null;
  return `mcp__${server}__${clean}__`;
}

/** A stable key for the connected set: a change means the engine's tool list is out of date. */
export function connectedAppsKey(apps: readonly ConnectedApp[]): string {
  return apps
    .map((app) => app.slug)
    .sort()
    .join(",");
}

/** What the model is told about the apps, or null when none is connected. */
export function connectedAppsNote(server: string, apps: readonly ConnectedApp[]): string | null {
  if (!apps.length) return null;
  const listed = apps
    .slice(0, 20)
    .map((app) => {
      const prefix = appToolPrefix(server, app.slug);
      return prefix ? `${app.name} (${prefix}*)` : `${app.name} (tools described as "[${app.name}] …")`;
    })
    .join(", ");
  return [
    `Connected apps: ${listed}.`,
    `These are the user's own accounts, reached through the ${server} MCP server alongside Ditfa's workspace tools.`,
    "When the user asks about one of these apps, use its tools directly; do not say you have no access to it.",
  ].join(" ");
}
