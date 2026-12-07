import { describe, expect, it } from "vitest";

import { AdvisorService, advisorOptions } from "@ditfa-ide/vscode/session/advisorService";
import { toAgentQuestion } from "@ditfa-ide/vscode/approvals/approvalService";
import type { RoundTableOption } from "@ditfa-ide/contract";

class Memory {
  private readonly values = new Map<string, unknown>();
  keys(): readonly string[] {
    return [...this.values.keys()];
  }
  get<T>(key: string, fallback?: T): T | undefined {
    return (this.values.has(key) ? this.values.get(key) : fallback) as T | undefined;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
  }
}

const logger = { warn: () => undefined, info: () => undefined, debug: () => undefined, error: () => undefined };

function service(consult: (ref: string) => Promise<string>) {
  return new AdvisorService({
    state: new Memory() as never,
    logger: logger as never,
    consult: (ref) => consult(ref),
  });
}

const call = (args: unknown) => ({ threadId: "t1", turnId: "u1", callId: "c1", namespace: null, tool: "ask_advisor", arguments: args as never });

describe("advisor service", () => {
  it("answers without an advisor set, so the agent goes on instead of hanging", async () => {
    const advisor = service(async () => "never");
    const result = await advisor.handleCall(call({ question: "q", context: "c" }));
    expect(result.success).toBe(false);
    expect(result.contentItems[0]).toMatchObject({ type: "inputText" });
  });

  it("calls the conversation's advisor and hands its answer back", async () => {
    const asked: string[] = [];
    const advisor = service(async (ref) => {
      asked.push(ref);
      return "Use a transaction.";
    });
    await advisor.set("t1", { ref: "ditfa:helixfa-pro", label: "Helixfa Pro", providerLabel: "Ditfa" });
    const result = await advisor.handleCall(call({ question: "How do I keep these writes consistent?", context: "two tables" }));
    expect(asked).toEqual(["ditfa:helixfa-pro"]);
    expect(result).toEqual({ contentItems: [{ type: "inputText", text: "Use a transaction." }], success: true });
  });

  it("turns a failed call into a failed tool result", async () => {
    const advisor = service(async () => {
      throw new Error("HTTP 503");
    });
    await advisor.set("t1", { ref: "ditfa:x", label: "X", providerLabel: "Ditfa" });
    const result = await advisor.handleCall(call({ question: "q", context: "c" }));
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.contentItems)).toContain("HTTP 503");
  });

  it("remembers which threads have the tool, and forgets a deleted conversation", async () => {
    const advisor = service(async () => "");
    await advisor.markToolThread("t1");
    await advisor.set("t1", { ref: "ditfa:x", label: "X", providerLabel: "Ditfa" });
    expect(advisor.hasTool("t1")).toBe(true);
    expect(advisor.hasTool("old")).toBe(false);
    await advisor.forget("t1");
    expect(advisor.get("t1")).toBeNull();
    expect(advisor.hasTool("t1")).toBe(false);
  });

  it("offers the strongest models first and leaves out providers the direct call cannot reach", () => {
    const option = (ref: string, provider: string, score: number): RoundTableOption => ({
      ref,
      label: ref,
      provider,
      providerLabel: provider,
      source: "apiKey",
      score,
      strengths: [],
    });
    const listed = advisorOptions(
      [option("a:1", "a", 50), option("b:1", "b", 90), option("custom-x:1", "custom-x", 99)],
      (provider) => provider === "custom-x",
    );
    expect(listed.map((item) => item.ref)).toEqual(["b:1", "a:1"]);
  });
});

describe("agent questions", () => {
  it("keeps the header and trade-off, and turns the (Recommended) suffix into a flag", () => {
    const question = toAgentQuestion({
      id: "db",
      header: "Database",
      question: "کدام پایگاه داده؟",
      isOther: true,
      isSecret: false,
      options: [
        { label: "Postgres (Recommended)", description: "Already in the stack." },
        { label: "SQLite", description: "Simpler, single file." },
      ],
    });
    expect(question).toEqual({
      id: "db",
      header: "Database",
      question: "کدام پایگاه داده؟",
      options: [
        { label: "Postgres", description: "Already in the stack.", recommended: true },
        { label: "SQLite", description: "Simpler, single file.", recommended: false },
      ],
      secret: false,
    });
  });
});
