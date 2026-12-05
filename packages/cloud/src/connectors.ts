import type { HttpClient } from "./http";

/** A connector installed on the account (`GET /api/connectors`, Plugins → Connectors on the web). */
export interface CloudConnector {
  id: string;
  name: string;
  status: string;
  toolCount: number | null;
  iconUrl: string | null;
}

/** The installed connectors only; anything the list does not say becomes empty rather than a throw. */
export async function fetchConnectors(http: HttpClient, token: string, signal?: AbortSignal): Promise<CloudConnector[]> {
  const raw = (await http.request<unknown>("/api/connectors", { token, signal })) as { connectors?: unknown } | null;
  const rows = Array.isArray(raw?.connectors) ? (raw.connectors as Record<string, unknown>[]) : [];
  return rows
    .filter((row) => row && row.installed === true && typeof row.id === "string")
    .map((row) => ({
      id: row.id as string,
      name: typeof row.name === "string" && row.name ? row.name : (row.id as string),
      status: typeof row.status === "string" ? row.status : "ok",
      toolCount: typeof row.toolCount === "number" ? row.toolCount : null,
      iconUrl: typeof row.iconUrl === "string" && /^https:\/\//.test(row.iconUrl) ? row.iconUrl : null,
    }));
}
