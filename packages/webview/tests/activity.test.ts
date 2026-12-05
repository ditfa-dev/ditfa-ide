import { describe, expect, it } from "vitest";

import type { ChatEntry, FileChangeSummary } from "@ditfa-ide/contract";
import { BRAND_MARKS } from "@ditfa-ide/webview/brandData";
import { brandForModel, brandForProvider, brandHasColor, modelBadge } from "@ditfa-ide/webview/brands";
import { estimateCost, formatCost, metaParts, priceFor, spentBetween } from "@ditfa-ide/webview/pricing";
import { activitySummary, diffStat, isActivity, renderActivityHead, renderEntry, renderPlanList } from "@ditfa-ide/webview/entries";

const change = (path: string, kind: FileChangeSummary["kind"], additions: number, deletions: number): FileChangeSummary => ({
  path,
  label: path.split("/").pop() ?? path,
  kind,
  movePath: null,
  additions,
  deletions,
  diff: "",
});
const command = (id: string, extra: Partial<Extract<ChatEntry, { kind: "command" }>> = {}): ChatEntry => ({
  id,
  kind: "command",
  at: 1,
  command: "pnpm test",
  summary: null,
  cwd: "/w",
  status: "completed",
  output: "",
  exitCode: 0,
  durationMs: 10,
  ...extra,
});
const edit = (id: string, changes: FileChangeSummary[], status: "applied" | "pending" | "failed" = "applied"): ChatEntry => ({
  id,
  kind: "fileChange",
  at: 1,
  status,
  changes,
});

describe("activitySummary", () => {
  it("says what a stretch of work did, with the lines added and removed", () => {
    const summary = activitySummary([
      command("c1"),
      command("c2"),
      edit("f1", [change("a.ts", "update", 29, 9), change("b.ts", "add", 27, 0)]),
      edit("f2", [change("c.ts", "update", 30, 38)]),
    ]);
    expect(summary.text).toBe("Ran 2 commands, edited 2 files, created 1 file");
    expect(summary.additions).toBe(86);
    expect(summary.deletions).toBe(47);
    expect(summary.running).toBe(false);
    expect(summary.failed).toBe(false);
  });

  it("counts a file once, and a file made then edited as created", () => {
    const summary = activitySummary([
      edit("f1", [change("a.ts", "add", 10, 0)]),
      edit("f2", [change("a.ts", "update", 2, 1)]),
      edit("f3", [change("b.ts", "update", 1, 1)]),
      edit("f4", [change("b.ts", "update", 1, 1)]),
    ]);
    expect(summary.text).toBe("Edited 1 file, created 1 file");
  });

  it("names a single row instead of counting it", () => {
    expect(activitySummary([command("c1", { summary: "Check the types" })]).text).toBe("Check the types");
    expect(activitySummary([command("c1")]).text).toBe("Ran pnpm test");
    expect(activitySummary([edit("f1", [change("src/nav.ts", "update", 1, 1)])]).text).toBe("Edited nav.ts");
  });

  it("flags work that runs, failed, or waits for the user", () => {
    expect(activitySummary([command("c1", { status: "running", exitCode: null })]).running).toBe(true);
    expect(activitySummary([command("c1", { exitCode: 1 })]).failed).toBe(true);
    const waiting = activitySummary([edit("f1", [change("a.ts", "update", 1, 1)], "pending")]);
    expect(waiting.waiting).toBe(true);
    // An edit that failed changed nothing, so it adds no lines.
    expect(activitySummary([edit("f1", [change("a.ts", "update", 5, 5)], "failed")]).additions).toBe(0);
  });

  it("treats only work rows as activity", () => {
    expect(isActivity(command("c1"))).toBe(true);
    expect(isActivity({ id: "a", kind: "assistant", at: 1, text: "hi", streaming: false })).toBe(false);
  });

  it("escapes what it shows in the head", () => {
    const html = renderActivityHead("k", activitySummary([command("c1", { summary: "<b>x</b>" })]), false, false);
    expect(html).not.toContain("<b>");
    expect(html).toContain('aria-expanded="false"');
  });
});

describe("diffStat", () => {
  it("leaves out a side with nothing in it", () => {
    expect(diffStat(27, 0)).toBe('<span class="add">+27</span>');
    expect(diffStat(0, 4)).toBe('<span class="del">−4</span>');
    expect(diffStat(0, 0)).toBe('<span class="add">+0</span>');
  });
});

describe("renderPlanList", () => {
  const plan = [
    { step: "Read <the> code", status: "completed" as const },
    { step: "Write it", status: "in_progress" as const },
    { step: "Test it", status: "pending" as const },
  ];

  it("ticks what is done, turns on what runs, and counts", () => {
    const html = renderPlanList(plan, null, true, true);
    expect(html).toContain("1 of 3");
    expect(html).toContain("task-marker done");
    // The current task is marked, not spun: the one spinner belongs to whatever is actually running.
    expect(html).toContain("task-marker now active");
    expect(html).not.toContain("spinner");
    expect(html).toContain("Read &lt;the&gt; code");
  });

  it("marks where it stopped when the turn is over", () => {
    expect(renderPlanList(plan, null, false, true)).not.toContain("task-marker now active");
  });

  it("shows the current task when folded", () => {
    const html = renderPlanList(plan, null, true, false);
    expect(html).toContain("Write it");
    expect(html).not.toContain("tasks-list");
  });
});

describe("brands", () => {
  it("reads the maker from the model's name", () => {
    expect(brandForModel("claude-sonnet-4.5")).toBe("claude");
    expect(brandForModel("gpt-5.1")).toBe("openai");
    expect(brandForModel("openai/o3-mini")).toBe("openai");
    expect(brandForModel("gemini-3-pro")).toBe("gemini");
    expect(brandForModel("deepseek-chat")).toBe("deepseek");
    expect(brandForModel("meta-llama/llama-4-70b")).toBe("meta");
    expect(brandForModel("x", "Mistral Large")).toBe("mistral");
  });

  it("never guesses a maker behind Ditfa's own models", () => {
    expect(brandForModel("fa-2", "Fa 2")).toBe("ditfa");
    expect(brandForModel("ditfa/tem-pro")).toBe("ditfa");
    expect(brandForModel("helixfa")).toBe("ditfa");
    expect(brandForModel("helixfa-flash", "Fa Flash", "ditfa")).toBe("ditfa");
    // Only what Ditfa serves can be Ditfa's own.
    expect(brandForModel("llama-fa", "Llama FA", "ollama")).toBe("meta");
    expect(brandForModel("my-fa", "My FA", "lmstudio")).toBe("lmstudio");
    // A name that only starts with the same letters is not one of them.
    expect(brandForModel("falcon-7b")).toBe(null);
    expect(brandForModel("template-1")).toBe(null);
  });

  it("names other makers' models openly, even through Ditfa", () => {
    expect(brandForModel("ditfa/claude-sonnet-4.5")).toBe("claude");
  });

  it("falls back to the provider, then to initials", () => {
    expect(brandForModel("my-model", "My Model", "ollama")).toBe("ollama");
    expect(brandForProvider("lmstudio")).toBe("lmstudio");
    expect(modelBadge("sky-large", "Sky Large")).toContain(">SL<");
    expect(modelBadge("gpt-5", "GPT-5")).toContain("brand-openai");
  });
});

describe("brand colours", () => {
  it("draws a maker's colour mark in colour, with ids of its own on every copy", () => {
    const first = modelBadge("gemini-3-pro", "Gemini 3 Pro");
    const second = modelBadge("gemini-3-pro", "Gemini 3 Pro");
    expect(first).toContain("is-color");
    expect(first).not.toContain('fill="currentColor"');
    const ids = (html: string) => [...html.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
    expect(ids(first).length).toBeGreaterThan(0);
    expect(ids(first).some((id) => ids(second).includes(id))).toBe(false);
    // Every reference points at an id in the same copy.
    for (const [, ref] of first.matchAll(/url\(#([^)]+)\)/g)) expect(ids(first)).toContain(ref);
  });

  it("keeps a single-colour mark in one colour, on a tile", () => {
    const badge = modelBadge("gpt-5.1", "GPT-5.1");
    expect(badge).toContain("is-mono");
    expect(badge).toContain('fill="currentColor"');
    expect(brandHasColor("claude")).toBe(true);
    expect(brandHasColor("openai")).toBe(false);
  });

  it("carries no inline style, which the panel's content policy refuses", () => {
    for (const brand of Object.keys(BRAND_MARKS)) {
      expect(BRAND_MARKS[brand as keyof typeof BRAND_MARKS].body).not.toMatch(/\sstyle=|<script|href=/i);
    }
  });
});

describe("pricing", () => {
  it("finds a public price by model id, most specific first", () => {
    expect(priceFor("claude-sonnet-4.5", "anthropic")).toEqual({ input: 3, output: 15 });
    expect(priceFor("claude-haiku-4-5", "anthropic")).toEqual({ input: 1, output: 5 });
    expect(priceFor("claude-opus-5-5", "anthropic")).toMatchObject({ input: 4, output: 20 });
    expect(priceFor("claude-fable-5-2", "anthropic")).toMatchObject({ input: 8, output: 40 });
    expect(priceFor("claude-sonnet-5-5", "anthropic")).toEqual({ input: 2, output: 10 });
    expect(priceFor("claude-haiku-5-5", "anthropic")).toEqual({ input: 0.1, output: 0.5 });
    expect(priceFor("claude-opus-4-8", "anthropic")).toEqual({ input: 5, output: 25 });
    expect(priceFor("gpt-5-mini", "openai")).toEqual({ input: 0.25, output: 2 });
    expect(priceFor("openai/gpt-5.1", "openrouter")).toEqual({ input: 1.25, output: 10 });
    expect(priceFor("sky-large", "openai")).toBeNull();
  });

  it("charges nothing for a local model, and guesses nothing for Ditfa's own", () => {
    expect(priceFor("llama3.1:8b", "ollama")).toEqual({ input: 0, output: 0 });
    expect(priceFor("helixfa-flash", "ditfa")).toBeNull();
    expect(priceFor("fa-2", "ditfa")).toBeNull();
  });

  it("puts the user's own prices first", () => {
    expect(priceFor("Sky-Large", "openai", { "sky-large": { input: 1, output: 2 } })).toEqual({ input: 1, output: 2 });
  });

  it("prices cached input at a tenth unless told otherwise", () => {
    // 1M input of which 0.5M cached, 0.1M output, at $3 / $15.
    expect(estimateCost([1_000_000, 500_000, 100_000], { input: 3, output: 15 })).toBeCloseTo(1.5 + 0.15 + 1.5);
    expect(formatCost(0.004)).toBe("<$0.01");
    expect(formatCost(0.213)).toBe("$0.21");
  });

  it("shows only what the settings ask for, time by default", () => {
    const fmt = (ms: number) => `${ms / 1000}s`;
    const spent: [number, number, number] = [10_000, 0, 2_000];
    const price = { input: 3, output: 15 };
    const off = { time: true, tokens: false, cost: false, prices: {} };
    expect(metaParts(off, 12_000, spent, price, fmt)).toEqual(["12s"]);
    expect(metaParts({ ...off, tokens: true, cost: true }, 12_000, spent, price, fmt)).toEqual(["12s", "12.0k tokens", "~$0.06"]);
    expect(metaParts(off, 400, spent, price, fmt)).toEqual([]);
    expect(spentBetween([5, 1, 2], [3, 1, 2])).toBeNull();
  });
});

describe("turn card", () => {
  const stats = (status?: "completed" | "interrupted" | "failed"): ChatEntry => ({
    id: "s1",
    kind: "turnStats",
    at: 1,
    turnId: "T1",
    model: "gpt-5.1",
    tokens: 1200,
    durationMs: 9000,
    ...(status ? { status } : {}),
  });
  const ctx = (left: number) => ({
    expanded: new Set<string>(),
    showReasoning: true,
    codeBlocks: new Map(),
    turnActive: false,
    turnCard: () => ({ meta: ["9.0s"], files: 2, additions: 5, deletions: 1, left, latest: true }),
  });

  it("says how the turn ended, what it changed, and offers the next step", () => {
    const html = renderEntry(stats(), ctx(2));
    expect(html).toContain("Done");
    expect(html).toContain("2 files changed");
    expect(html).toContain("2 tasks left");
    expect(html).toContain("data-continue");
    expect(html).not.toContain("data-review");
  });

  it("offers to continue a stopped turn even with nothing left on the list", () => {
    expect(renderEntry(stats("interrupted"), ctx(0))).toContain("Stopped");
    expect(renderEntry(stats("interrupted"), ctx(0))).toContain("Continue");
    expect(renderEntry(stats(), ctx(0))).not.toContain("Continue");
  });

  it("leaves Try again to the error card, and draws no card for a turn the user never started", () => {
    const base = ctx(1);
    const failed = renderEntry(stats("failed"), { ...base, turnCard: () => ({ ...base.turnCard(), retryable: true }) });
    expect(failed).toContain("Stopped by an error");
    expect(failed).not.toContain("data-continue");
    expect(renderEntry(stats(), { ...base, turnCard: () => ({ ...base.turnCard(), hidden: true }) })).toBe("");
  });
});

describe("small honest labels", () => {
  it("names a running command in the present tense, and hides a 0ms duration", () => {
    expect(activitySummary([command("c1", { status: "running", durationMs: null })]).text).toBe("Running pnpm test");
    expect(activitySummary([command("c1")]).text).toBe("Ran pnpm test");
    expect(renderEntry(command("c1", { durationMs: 0 }), { expanded: new Set(), showReasoning: true, codeBlocks: new Map(), turnActive: false })).not.toContain("0ms");
  });

  it("does not stack a tilde on a figure that already says less than", () => {
    const spent: [number, number, number] = [100, 0, 10];
    expect(metaParts({ time: false, tokens: false, cost: true, prices: {} }, null, spent, { input: 1, output: 1 }, String)).toEqual(["<$0.01"]);
  });
});

describe("one spinner at a time", () => {
  const running = command("c1", { status: "running" });
  it("turns on a folded group while something in it runs", () => {
    expect(renderActivityHead("k", activitySummary([running]), false, true)).toContain("activity-spin");
  });
  it("leaves it to the running row when the group is open", () => {
    expect(renderActivityHead("k", activitySummary([running]), true, true)).not.toContain("activity-spin");
  });
  it("does not turn a group whose work is done, even while the turn goes on", () => {
    expect(renderActivityHead("k", activitySummary([command("c1")]), false, true)).not.toContain("activity-spin");
  });
});
