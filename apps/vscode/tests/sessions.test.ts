import { describe, expect, it, vi } from "vitest";

import type { ServerNotification, ServerRequest } from "@ditfa-ide/protocol";
import type { AppServerClient } from "@ditfa-ide/vscode/client/appServerClient";
import { ApprovalService } from "@ditfa-ide/vscode/approvals/approvalService";
import { modelListAuth } from "@ditfa-ide/vscode/providers/providerRegistry";
import { ThreadSession } from "@ditfa-ide/vscode/session/threadSession";
import type { TranscriptStore } from "@ditfa-ide/core/session/transcriptStore";
import { threadTitle } from "@ditfa-ide/core/session/promptContext";
import type { Logger } from "@ditfa-ide/vscode/util/logger";

const logger = { info() {}, debug() {}, warn() {}, error() {} } as unknown as Logger;

describe("Anthropic's model list", () => {
  it("sends the key as x-api-key only, never also as a bearer token", () => {
    const headers = modelListAuth("anthropic", "sk-ant-api03-abc");
    expect(headers["x-api-key"]).toBe("sk-ant-api03-abc");
    expect(headers.Authorization).toBeUndefined();
    expect(headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("keeps bearer auth for OpenAI-style providers, and sends nothing without a key", () => {
    expect(modelListAuth("openai", "sk-1")).toEqual({ Authorization: "Bearer sk-1" });
    expect(modelListAuth("anthropic", undefined)).toEqual({});
  });
});

describe("conversation titles", () => {
  it("drop the context block the extension adds to a message", () => {
    expect(threadTitle("hi\n\n<ditfa-context>\n- note: Mode: Auto. Choose how to work\n</ditfa-context>")).toBe("hi");
    expect(threadTitle("فایل readme   را\nدرست کن")).toBe("فایل readme را درست کن");
    expect(threadTitle(null)).toBe("");
    expect(threadTitle("x".repeat(120))).toHaveLength(80);
  });
});

describe("approvals across conversations", () => {
  const request = (id: number, threadId: string): ServerRequest =>
    ({
      id,
      method: "item/commandExecution/requestApproval",
      params: { threadId, turnId: "u", itemId: `i${id}`, command: "ls", cwd: "/w" },
    }) as unknown as ServerRequest;

  it("shows each conversation only its own, and cancels one conversation's without touching the other's", async () => {
    const approvals = new ApprovalService(logger, () => []);
    const first = approvals.handle(request(1, "a"));
    const second = approvals.handle(request(2, "b"));
    expect(approvals.pendingFor("a")).toHaveLength(1);
    expect(approvals.pendingFor("b")).toHaveLength(1);
    expect([...approvals.waitingThreads()].sort()).toEqual(["a", "b"]);

    approvals.cancelThread("a");
    await expect(first).resolves.toEqual({ decision: "cancel" });
    expect(approvals.pendingFor("a")).toHaveLength(0);
    expect(approvals.pendingFor("b")).toHaveLength(1);

    approvals.cancelAll();
    await expect(second).resolves.toEqual({ decision: "cancel" });
  });
});

describe("ending a turn that had no conversation yet", () => {
  it("leaves the other conversations' approvals alone", async () => {
    const approvals = new ApprovalService(logger, () => []);
    const other = approvals.handle({
      id: 9,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "b", turnId: "u", itemId: "i9", command: "ls", cwd: "/w" },
    } as unknown as ServerRequest);
    approvals.cancelThread(null);
    expect(approvals.pendingFor("b")).toHaveLength(1);
    approvals.cancelThread("b");
    await expect(other).resolves.toEqual({ decision: "cancel" });
  });
});

describe("a blank conversation beside a running one", () => {
  it("ignores what the running conversation says", () => {
    const client = { request: vi.fn() } as unknown as AppServerClient;
    const store = { load: vi.fn(), save: vi.fn(), remove: vi.fn() } as unknown as TranscriptStore;
    const session = new ThreadSession(client, logger, store);
    session.handleNotification({
      method: "turn/started",
      params: { threadId: "other", turn: { id: "t", items: [], status: "inProgress", error: null } },
    } as unknown as ServerNotification);
    expect(session.turnActive).toBe(false);
    expect(session.snapshot().entries).toHaveLength(0);
  });
});
