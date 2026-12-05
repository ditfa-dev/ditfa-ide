import { describe, expect, it } from "vitest";

import { normalizeProfile, usageLeft } from "@ditfa-ide/cloud";

// What `GET /api/ide/me` answers since token billing: usage as a share left, never counts.
const current = {
  user: { id: "u1", name: "Ada", email: "ada@example.com", image: null },
  plan: { id: "premium", isPaid: true, isReward: false, periodEnd: "2027-01-01T00:00:00.000Z" },
  usage: {
    window: { leftPercent: 73, hours: 5, since: "2026-12-05T04:00:00.000Z", unlimited: false },
    weekly: { leftPercent: 91, hours: 168, since: "2026-11-28T09:00:00.000Z", unlimited: false },
    limitedBy: null,
  },
  meters: {
    storage: { usedBytes: 5_000_000, quotaBytes: 50_000_000_000, reservedBytes: 0 },
    media: { image: { used: 3, limit: 500, remaining: 497, resetsAt: "2027-01-01T00:00:00.000Z" } },
  },
  entitlements: { plan: "premium", features: { api_key: true, voice: true }, quotas: { image: 500 } },
  upgrade: null,
  links: { billing: "https://ditfa.test/billing", apiKeys: "https://ditfa.test/api-keys", connections: "https://ditfa.test/integrations" },
};

describe("normalizeProfile", () => {
  it("reads the token-billing profile, with no credits field at all", () => {
    const profile = normalizeProfile(current);
    expect(profile.usage?.window.leftPercent).toBe(73);
    expect(profile.usage?.weekly.leftPercent).toBe(91);
    expect(usageLeft(profile)).toBe(73);
    expect(profile.entitlements.features.api_key).toBe(true);
    expect(profile.meters.media.image?.remaining).toBe(497);
    expect(profile.meters.storage?.quotaBytes).toBe(50_000_000_000);
  });

  it("takes the tighter window and ignores an unlimited one", () => {
    const profile = normalizeProfile({
      ...current,
      usage: { window: { leftPercent: 100, hours: 5, unlimited: true }, weekly: { leftPercent: 12, hours: 168 }, limitedBy: "weekly" },
    });
    expect(usageLeft(profile)).toBe(12);
    expect(profile.usage?.limitedBy).toBe("weekly");
    expect(usageLeft(normalizeProfile({ ...current, usage: { window: { unlimited: true }, weekly: { unlimited: true } } }))).toBeNull();
  });

  it("shows nothing rather than a guess when the server sends no usage", () => {
    const { usage: _usage, ...rest } = current;
    expect(usageLeft(normalizeProfile({ ...rest, credits: { used: 120, limit: 500 } }))).toBeNull();
  });

  it("never throws on a partial or broken answer", () => {
    for (const raw of [null, undefined, "oops", [], {}, { plan: null, usage: "x", meters: { media: { image: "no" } } }]) {
      const profile = normalizeProfile(raw);
      expect(profile.plan.id).toBe("free");
      expect(profile.usage).toBeNull();
      expect(usageLeft(profile)).toBeNull();
      expect(profile.entitlements.features).toEqual({});
      expect(profile.meters.media).toEqual({});
      expect(profile.upgrade).toBeNull();
    }
  });
});
