import { describe, expect, it } from "vitest";
import { appToolPrefix, connectedAppsKey, connectedAppsNote } from "../src/session/connectors";

describe("connected apps", () => {
  it("names each app's tools the way the Ditfa API names them", () => {
    expect(appToolPrefix("ditfa", "github")).toBe("mcp__ditfa__github__");
    expect(appToolPrefix("ditfa", "google.drive")).toBe("mcp__ditfa__google_drive__");
    // Long slugs are hashed by the server: the note falls back to the description tag.
    expect(appToolPrefix("ditfa", "a-very-long-personal-connector-slug")).toBeNull();
  });

  it("tells the model the apps are reachable, and says nothing when none is connected", () => {
    const note = connectedAppsNote("ditfa", [
      { name: "GitHub", slug: "github" },
      { name: "My Server", slug: "a-very-long-personal-connector-slug" },
    ]);
    expect(note).toContain("GitHub (mcp__ditfa__github__*)");
    expect(note).toContain('My Server (tools described as "[My Server] …")');
    expect(note).toContain("do not say you have no access");
    expect(connectedAppsNote("ditfa", [])).toBeNull();
  });

  it("keys the connected set by slug, in any order", () => {
    const a = connectedAppsKey([
      { name: "GitHub", slug: "github" },
      { name: "Neon", slug: "neon" },
    ]);
    const b = connectedAppsKey([
      { name: "Neon", slug: "neon" },
      { name: "GitHub", slug: "github" },
    ]);
    expect(a).toBe(b);
    expect(connectedAppsKey([{ name: "GitHub", slug: "github" }])).not.toBe(a);
  });
});
