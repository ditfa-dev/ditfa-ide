import type { CloudLinks, CloudUser } from "./auth";
import type { HttpClient } from "./http";

export type PlanId = "free" | "plus" | "pro" | "premium";

export interface MediaMeter {
  used: number;
  limit: number;
  remaining: number;
  resetsAt: string;
}

/** One rolling usage window of the plan, as a share left. Never money. */
export interface UsageWindow {
  /** Whole percent of the budget still left (100 when the window has no limit). */
  leftPercent: number;
  /** Length of the window in hours; usage older than that no longer counts. */
  hours: number;
  /** Start of the window (ISO). */
  since: string | null;
  unlimited: boolean;
}

/** `GET /api/ide/me`: everything the profile page shows, in one round trip. */
export interface CloudProfile {
  user: CloudUser;
  plan: { id: string; isPaid: boolean; isReward: boolean; periodEnd: string | null };
  /**
   * The plan's usage as a share left of its two rolling windows (the plan's short window and 7 days). `null` when
   * the server did not say.
   */
  usage: { window: UsageWindow; weekly: UsageWindow; limitedBy: "window" | "weekly" | null } | null;
  meters: {
    storage?: { usedBytes: number; quotaBytes: number };
    ai?: { used: number; limit: number };
    media: Partial<Record<"image" | "video" | "music" | "3d", MediaMeter>>;
  };
  entitlements: { plan: string; features: Record<string, boolean>; quotas: Record<string, number> };
  upgrade: { plan: string; url: string } | null;
  links: CloudLinks;
}

export async function fetchProfile(http: HttpClient, token: string, signal?: AbortSignal): Promise<CloudProfile> {
  return normalizeProfile(await http.request<unknown>("/api/ide/me", { token, signal }));
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const percent = (value: number) => Math.min(100, Math.max(0, Math.round(value)));

function usageWindow(raw: unknown, hours: number): UsageWindow | null {
  const value = record(raw);
  const left = count(value.leftPercent);
  if (left === null && value.unlimited !== true) return null;
  return {
    leftPercent: value.unlimited === true ? 100 : percent(left ?? 100),
    hours: count(value.hours) ?? hours,
    since: text(value.since),
    unlimited: value.unlimited === true,
  };
}

/**
 * The profile as the panel can trust it, whatever the server sent: missing parts become empty or `null` rather
 * than a throw later in rendering.
 */
export function normalizeProfile(raw: unknown): CloudProfile {
  const data = record(raw);
  const user = record(data.user);
  const plan = record(data.plan);
  const planId = text(plan.id) ?? "free";
  const usage = record(data.usage);
  const window = usageWindow(usage.window, 5);
  const weekly = usageWindow(usage.weekly, 24 * 7);
  const limitedBy = usage.limitedBy === "window" || usage.limitedBy === "weekly" ? usage.limitedBy : null;
  const meters = record(data.meters);
  const media: CloudProfile["meters"]["media"] = {};
  for (const [key, value] of Object.entries(record(meters.media))) {
    const meter = record(value);
    const used = count(meter.used);
    const limit = count(meter.limit);
    if (used === null || limit === null) continue;
    media[key as keyof typeof media] = {
      used,
      limit,
      remaining: Math.max(0, limit - used),
      resetsAt: text(meter.resetsAt) ?? "",
    };
  }
  const storage = record(meters.storage);
  const storageUsed = count(storage.usedBytes);
  const storageQuota = count(storage.quotaBytes);
  const entitlements = record(data.entitlements);
  const upgrade = record(data.upgrade);
  const links = record(data.links);
  return {
    user: { id: text(user.id) ?? "", name: text(user.name) ?? "", email: text(user.email) ?? "", image: text(user.image) },
    plan: { id: planId, isPaid: plan.isPaid === true, isReward: plan.isReward === true, periodEnd: text(plan.periodEnd) },
    usage: window && weekly ? { window, weekly, limitedBy } : null,
    meters: {
      ...(storageUsed !== null && storageQuota !== null ? { storage: { usedBytes: storageUsed, quotaBytes: storageQuota } } : {}),
      media,
    },
    // Only the features are read; quotas come through `meters`.
    entitlements: {
      plan: planId,
      features: Object.fromEntries(Object.entries(record(entitlements.features)).map(([key, value]) => [key, value === true])),
      quotas: {},
    },
    upgrade: text(upgrade.plan) && text(upgrade.url) ? { plan: text(upgrade.plan)!, url: text(upgrade.url)! } : null,
    links: { billing: text(links.billing) ?? "", apiKeys: text(links.apiKeys) ?? "", connections: text(links.connections) ?? "" },
  };
}

/** What is left of the plan's usage: the tighter window, in whole percent; `null` when unlimited or unknown. */
export function usageLeft(profile: Pick<CloudProfile, "usage"> | null | undefined): number | null {
  const usage = profile?.usage;
  if (!usage) return null;
  const limited = [usage.window, usage.weekly].filter((window) => !window.unlimited);
  if (limited.length === 0) return null;
  return Math.min(...limited.map((window) => window.leftPercent));
}

const PLAN_LABELS: Record<string, string> = { free: "Free", plus: "Plus", pro: "Pro", premium: "Premium" };

export function planLabel(plan: string | null | undefined): string {
  if (!plan) return "Free";
  return PLAN_LABELS[plan] ?? plan.charAt(0).toUpperCase() + plan.slice(1);
}

/** The engine's Ditfa models are an API feature: Plus and above. */
export function canUseDitfaModels(profile: Pick<CloudProfile, "entitlements">): boolean {
  return profile.entitlements.features.api_key === true;
}

/** 0..1 of a meter that has a limit; `null` when there is no limit to measure against. */
export function usageFraction(used: number, limit: number | null | undefined): number | null {
  if (limit === null || limit === undefined || !Number.isFinite(limit) || limit >= 1_000_000) return null;
  if (limit <= 0) return used > 0 ? 1 : 0;
  return Math.min(1, Math.max(0, used / limit));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}
