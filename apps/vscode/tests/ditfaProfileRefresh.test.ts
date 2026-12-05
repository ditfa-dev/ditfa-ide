import { describe, expect, it, vi } from "vitest";

import { DitfaAccount } from "@ditfa-ide/vscode/account/ditfaAccount";
import { normalizeProfile } from "@ditfa-ide/cloud";

// The server builds each usage window's `since` from "now", so no two profiles are ever equal.
const profileAt = (ms: number, plan = "premium") =>
  normalizeProfile({
    user: { id: "u1", name: "A", email: "a@example.com" },
    plan: { id: plan, isPaid: true },
    usage: {
      window: { leftPercent: 80, hours: 5, since: new Date(ms).toISOString(), unlimited: false },
      weekly: { leftPercent: 90, hours: 168, since: new Date(ms).toISOString(), unlimited: false },
      limitedBy: null,
    },
  });

function account(plan = "premium") {
  const secrets = { get: async () => undefined, store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) };
  const logger = { debug() {}, info() {}, warn() {}, error() {}, show() {} };
  const ditfa = new DitfaAccount(secrets as never, {} as never, logger as never, "1.0.1");
  let clock = 0;
  const fetches = vi.fn(async () => profileAt((clock += 1000), plan));
  const internals = ditfa as unknown as { stored: unknown; cloud: { profile: typeof fetches }; persist: () => Promise<void> };
  internals.stored = { token: "t", plan: "premium", user: {}, links: {} };
  internals.persist = async () => {};
  Object.defineProperty(ditfa, "cloud", { value: { profile: fetches } });
  return { ditfa, fetches };
}

describe("profile refresh", () => {
  it("does not wake the settings page for a profile it asked for itself", async () => {
    const { ditfa, fetches } = account();
    const changes = vi.fn();
    ditfa.onDidChange(changes);
    // The settings page re-reads on every change: three quiet reads must stay three, with no change events.
    await ditfa.refreshProfile(true);
    await ditfa.refreshProfile(true);
    const profile = await ditfa.refreshProfile(true);
    expect(fetches).toHaveBeenCalledTimes(3);
    expect(changes).not.toHaveBeenCalled();
    expect(profile?.usage?.window.leftPercent).toBe(80);
  });

  it("still tells everyone when the plan changed", async () => {
    const { ditfa } = account("pro");
    const changes = vi.fn();
    ditfa.onDidChange(changes);
    await ditfa.refreshProfile(true);
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it("announces a fresh profile to the panel on a normal refresh", async () => {
    const { ditfa } = account();
    const changes = vi.fn();
    ditfa.onDidChange(changes);
    await ditfa.refreshProfile();
    expect(changes).toHaveBeenCalledTimes(1);
  });
});
