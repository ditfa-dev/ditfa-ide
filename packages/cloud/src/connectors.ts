import type { HttpClient } from "./http";

/**
 * A connector the account can see (`GET /api/connectors`, Plugins → Connectors on the web): the ones connected to the
 * account and the rest of the catalog, which can be connected on the web.
 */
export interface CloudConnector {
  id: string;
  /** The web's deep-link key (`/plugins?tab=connectors&connector=<slug>`). */
  slug: string | null;
  name: string;
  description: string | null;
  /** Connected to this account (installed and turned on). */
  installed: boolean;
  /** `active` or `needs_reconnect` for a connected one, `available` for the rest. */
  status: string;
  lastError: string | null;
  toolCount: number | null;
  /** An absolute `https:` logo, or a path on the Ditfa web app (`/api/connectors/<id>/icon`). */
  iconUrl: string | null;
}

export interface CloudConnectorList {
  connectors: CloudConnector[];
  /** Whether the plan includes connectors; null when the server did not say. */
  planIncludesConnectors: boolean | null;
  /** The plan that unlocks connectors, when the server named one. */
  requiredPlan: string | null;
}

const text = (value: unknown, max = 400): string | null =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

/** Everything the list says, connected first; anything it does not say becomes empty rather than a throw. */
export async function fetchConnectors(http: HttpClient, token: string, signal?: AbortSignal): Promise<CloudConnectorList> {
  const raw = (await http.request<unknown>("/api/connectors", { token, signal })) as {
    connectors?: unknown;
    access?: { connectors?: unknown; requiredPlan?: { connectors?: unknown } };
  } | null;
  const rows = Array.isArray(raw?.connectors) ? (raw.connectors as Record<string, unknown>[]) : [];
  const connectors = rows
    .filter((row) => row && typeof row === "object" && typeof row.id === "string")
    .map((row): CloudConnector => {
      const installed = row.installed === true;
      return {
        id: row.id as string,
        slug: text(row.slug, 120),
        name: text(row.name, 120) ?? (row.id as string),
        description: text(row.description),
        installed,
        status: installed ? (text(row.status, 40) ?? "active") : "available",
        lastError: installed ? text(row.lastError) : null,
        toolCount: typeof row.toolCount === "number" ? row.toolCount : null,
        iconUrl: iconPath(row.iconUrl),
      };
    });
  const access = raw?.access;
  return {
    connectors: [...connectors.filter((item) => item.installed), ...connectors.filter((item) => !item.installed)],
    planIncludesConnectors: typeof access?.connectors === "boolean" ? access.connectors : null,
    requiredPlan: text(access?.requiredPlan?.connectors, 40),
  };
}

/** Only an `https:` URL or a path on the web app itself; anything else is dropped. */
function iconPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/^https:\/\/[^\s"'<>]+$/.test(value)) return value;
  return /^\/api\/connectors\/[\w-]+\/icon$/.test(value) ? value : null;
}

/** Raster formats a webview `<img>` shows. SVG is left out on purpose: it can carry markup. */
const ICON_TYPES = /^image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon)$/;
/** Plenty for a 24px tile; the logo rides along in every settings snapshot. */
const MAX_ICON_BYTES = 64 * 1024;

/**
 * A connector's logo as a `data:` URI, or null. The settings webview may not load remote images, so the host fetches
 * the logo (a public route on the Ditfa web app, no token) and inlines it. Logos on other hosts are not fetched.
 */
export async function fetchConnectorIcon(http: HttpClient, iconUrl: string, signal?: AbortSignal): Promise<string | null> {
  if (!iconUrl.startsWith("/api/connectors/")) return null;
  const response = await http.send(iconUrl, { raw: true, signal, headers: { Accept: "image/*" } });
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ICON_TYPES.test(type)) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ICON_BYTES) return null;
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return `data:${type};base64,${btoa(binary)}`;
}
