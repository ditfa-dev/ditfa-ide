import { describe, expect, it, vi } from "vitest";

import { fetchConnectorIcon, fetchConnectors } from "@ditfa-ide/cloud/connectors";
import { HttpClient } from "@ditfa-ide/cloud/http";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

/** The shape `GET /api/connectors` answers with on the web, trimmed to what matters here. */
const LIST = {
  success: true,
  data: {
    connectors: [
      { id: "lin", slug: "linear", name: "Linear", description: "Issues.", installed: false, status: null, toolCount: null, iconUrl: "/api/connectors/lin/icon" },
      {
        id: "gh",
        slug: "github",
        name: "GitHub",
        description: "Code and pull requests.",
        installed: true,
        status: "needs_reconnect",
        lastError: "Token expired",
        toolCount: 26,
        iconUrl: "/api/connectors/gh/icon",
      },
      { id: "x", name: "", installed: true, status: null, toolCount: 3, iconUrl: "javascript:alert(1)" },
      { name: "No id" },
    ],
    access: { connectors: false, requiredPlan: { connectors: "plus" } },
  },
};

describe("fetchConnectors", () => {
  it("lists connected connectors first, then the catalog, and keeps what the plan allows", async () => {
    const fetch = vi.fn(async () => jsonResponse(LIST));
    const http = new HttpClient({ webUrl: "https://chat.example", fetch });
    const list = await fetchConnectors(http, "tok");

    expect(list.connectors.map((item) => item.id)).toEqual(["gh", "x", "lin"]);
    expect(list.connectors[0]).toEqual({
      id: "gh",
      slug: "github",
      name: "GitHub",
      description: "Code and pull requests.",
      installed: true,
      status: "needs_reconnect",
      lastError: "Token expired",
      toolCount: 26,
      iconUrl: "/api/connectors/gh/icon",
    });
    // A connected one with no status is active; a nameless one goes by its id; a script URL is no logo.
    expect(list.connectors[1]).toMatchObject({ name: "x", status: "active", iconUrl: null });
    expect(list.connectors[2]).toMatchObject({ installed: false, status: "available", lastError: null });
    expect(list.planIncludesConnectors).toBe(false);
    expect(list.requiredPlan).toBe("plus");
  });

  it("reads a list with no access block or no rows as empty", async () => {
    const http = new HttpClient({ fetch: async () => jsonResponse({ success: true, data: {} }) });
    await expect(fetchConnectors(http, "tok")).resolves.toEqual({ connectors: [], planIncludesConnectors: null, requiredPlan: null });
  });
});

describe("fetchConnectorIcon", () => {
  const image = (type: string, bytes: number) =>
    new Response(new Uint8Array(bytes).fill(1), { status: 200, headers: { "content-type": type } });

  it("inlines a raster logo from the web app, without a token", async () => {
    const fetch = vi.fn(async () => image("image/png", 3));
    const http = new HttpClient({ webUrl: "https://chat.example", fetch });
    await expect(fetchConnectorIcon(http, "/api/connectors/gh/icon")).resolves.toBe("data:image/png;base64,AQEB");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe("https://chat.example/api/connectors/gh/icon");
    expect(init.headers.Authorization).toBeUndefined();
  });

  it("refuses SVG, oversized images and logos on other hosts", async () => {
    const svg = new HttpClient({ fetch: async () => image("image/svg+xml", 10) });
    await expect(fetchConnectorIcon(svg, "/api/connectors/gh/icon")).resolves.toBeNull();
    const huge = new HttpClient({ fetch: async () => image("image/png", 300 * 1024) });
    await expect(fetchConnectorIcon(huge, "/api/connectors/gh/icon")).resolves.toBeNull();
    const fetch = vi.fn(async () => image("image/png", 3));
    await expect(fetchConnectorIcon(new HttpClient({ fetch }), "https://cdn.example/logo.png")).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
