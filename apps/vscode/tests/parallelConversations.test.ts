import { describe, expect, it, vi } from "vitest";

// The controller reads settings and shows messages through these; nothing else of the editor is needed here.
vi.mock("vscode", async (original) => ({
  ...(await original<typeof import("vscode")>()),
  workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) },
  window: {
    state: { focused: true },
    showInformationMessage: vi.fn(() => Promise.resolve(undefined)),
    showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
    showErrorMessage: vi.fn(() => Promise.resolve(undefined)),
  },
  commands: { executeCommand: vi.fn() },
}));

import * as vscode from "vscode";
import type { AppServerClient } from "@ditfa-ide/vscode/client/appServerClient";
import { DitfaController } from "@ditfa-ide/vscode/controller";
import { MessageQueue } from "@ditfa-ide/core/session/messageQueue";
import type { ThreadSession } from "@ditfa-ide/vscode/session/threadSession";
import type { ServerNotification } from "@ditfa-ide/protocol";
import type { Logger } from "@ditfa-ide/vscode/util/logger";

const logger = { info() {}, debug() {}, warn() {}, error() {} } as unknown as Logger;

/**
 * A controller with only what the parallel-conversation paths touch: sessions, their queues and dots. The engine is
 * a fake client that records what it is asked.
 */
function harness() {
  const requests: Array<{ method: string; params: unknown }> = [];
  const client = {
    isRunning: true,
    request: vi.fn(async (method: string, params: unknown) => {
      requests.push({ method, params });
      return {};
    }),
    dispose: vi.fn(),
  } as unknown as AppServerClient;
  const controller = Object.create(DitfaController.prototype) as Record<string, unknown> & DitfaController;
  Object.assign(controller, {
    logger,
    client,
    store: { load: vi.fn(async () => null), save: vi.fn(async () => undefined), remove: vi.fn() },
    background: new Map(),
    queues: new Map(),
    sessionSubscriptions: new Map(),
    runStatus: new Map(),
    idleQueue: new MessageQueue(),
    heldQueues: new Map(),
    overflowRecovery: new WeakMap(),
    budgetTripped: new WeakSet(),
    serviceSubscriptions: [],
    threadsEmitter: new vscode.EventEmitter(),
    patchEmitter: new vscode.EventEmitter(),
    entryEmitter: new vscode.EventEmitter(),
    removeEmitter: new vscode.EventEmitter(),
    stateEmitter: new vscode.EventEmitter(),
    chimeEmitter: new vscode.EventEmitter(),
    queueEmitter: new vscode.EventEmitter(),
    advisor: { cancelThread: vi.fn() },
    ditfa: { refreshProfile: vi.fn(async () => undefined) },
    turnWaiters: [],
    keysStale: false,
    panelVisible: () => true,
    updateStatusBar: () => undefined,
    pushHeader: () => undefined,
    turnOptions: () => ({ settings: { model: "m", reasoningEffort: null, approvalPolicy: "on-request" }, sandboxPolicy: null, mode: "agent" }),
  });
  const internals = controller as unknown as {
    session: ThreadSession | undefined;
    background: Map<string, ThreadSession>;
    heldQueues: Map<string, MessageQueue<unknown>>;
    createSession(client: AppServerClient): ThreadSession;
    routeNotification(notification: ServerNotification): void;
    parkCurrent(): ThreadSession | undefined;
    queueOf(session: ThreadSession): MessageQueue<unknown>;
    teardownConnection(): void;
    runningCount(): number;
  };
  internals.session = internals.createSession(client);
  const say = (notification: unknown) => internals.routeNotification(notification as ServerNotification);
  /** The open conversation becomes thread `id` and starts a turn. */
  const start = (id: string) => {
    // What `thread/start` answers with, cut to the part these paths read.
    (internals.session as unknown as { context: unknown }).context = { threadId: id, name: null, model: null };
    say({ method: "turn/started", params: { threadId: id, turn: { id: `turn-${id}`, items: [], status: "inProgress", error: null } } });
  };
  const finish = (id: string, status: "completed" | "failed" = "completed", error: unknown = null) =>
    say({
      method: "turn/completed",
      params: { threadId: id, turn: { id: `turn-${id}`, items: [], status, error, durationMs: 1 } },
    });
  return { controller, internals, client, requests, say, start, finish };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("several conversations at once", () => {
  it("keeps a running conversation going out of sight, and routes its events to it", () => {
    const { controller, internals, start } = harness();
    start("A");
    const first = internals.session!;
    expect(controller.runStatuses()).toEqual({ A: "running" });

    const fresh = internals.parkCurrent()!;
    expect(fresh).not.toBe(first);
    expect(internals.background.get("A")).toBe(first);
    start("B");
    expect(internals.runningCount()).toBe(2);
    expect(first.threadId).toBe("A");
    expect(fresh.threadId).toBe("B");
    expect(controller.runStatuses()).toEqual({ A: "running", B: "running" });
  });

  it("shows green for a conversation that finished out of sight, and lets its session go", async () => {
    const { controller, internals, start, finish } = harness();
    start("A");
    internals.parkCurrent();
    finish("A");
    await settle();
    expect(controller.runStatuses()).toEqual({ A: "done" });
    expect(internals.background.has("A")).toBe(false);
  });

  it("reuses an idle session without carrying its queue into the next conversation", () => {
    const { internals } = harness();
    const idle = internals.session!;
    internals.queueOf(idle).enqueue("left over", [], {});
    expect(internals.parkCurrent()).toBe(idle);
    expect(internals.queueOf(idle).size).toBe(0);
  });

  it("marks a conversation cut off by a restart red, and keeps what was queued for it", () => {
    const { controller, internals, start } = harness();
    start("A");
    const running = internals.session!;
    internals.queueOf(running).enqueue("next", [], {});
    internals.parkCurrent();
    internals.teardownConnection();
    expect(controller.runStatuses()).toEqual({ A: "failed" });
    expect(internals.heldQueues.get("A")?.size).toBe(1);

    // Opened again on the new engine, the conversation gets its message back, paused for the user to send.
    const reopened = internals.createSession({} as AppServerClient);
    (reopened as unknown as { context: unknown }).context = { threadId: "A", name: null, model: null };
    const queue = internals.queueOf(reopened);
    expect(queue.size).toBe(1);
    expect(queue.isPaused).toBe(true);
    expect(internals.heldQueues.has("A")).toBe(false);
  });
});

describe("a full context window", () => {
  it("is compacted and the message sent again, once", async () => {
    const { internals, requests, say, start, finish } = harness();
    const session = internals.session!;
    (session as unknown as { lastUserMessage: unknown }).lastUserMessage = { text: "hi", input: [{ type: "text", text: "hi" }] };
    start("A");
    say({
      method: "error",
      params: { threadId: "A", turnId: "turn-A", willRetry: false, error: { message: "too long", ditfaErrorInfo: "contextWindowExceeded" } },
    });
    finish("A", "failed", { message: "too long", ditfaErrorInfo: "contextWindowExceeded" });
    await settle();
    expect(requests.map((request) => request.method)).toContain("thread/compact/start");

    // The compaction is a turn of its own; once it ends, the message goes again.
    say({ method: "turn/started", params: { threadId: "A", turn: { id: "turn-A", items: [], status: "inProgress", error: null } } });
    finish("A");
    await settle();
    expect(requests.map((request) => request.method)).toEqual(["thread/compact/start", "turn/start"]);

    // The resent message fails again: no second compaction, the error stays for the user.
    say({ method: "turn/started", params: { threadId: "A", turn: { id: "turn-A", items: [], status: "inProgress", error: null } } });
    say({
      method: "error",
      params: { threadId: "A", turnId: "turn-A", willRetry: false, error: { message: "too long", ditfaErrorInfo: "contextWindowExceeded" } },
    });
    finish("A", "failed", { message: "too long", ditfaErrorInfo: "contextWindowExceeded" });
    await settle();
    expect(requests.filter((request) => request.method === "thread/compact/start")).toHaveLength(1);
  });

  it("is recognised from the service's words when the engine does not tag it", () => {
    const { internals, say, start, finish } = harness();
    start("A");
    const message = "This model's maximum context length is 8192 tokens. However, your messages resulted in 9100 tokens.";
    say({ method: "error", params: { threadId: "A", turnId: "turn-A", willRetry: false, error: { message, ditfaErrorInfo: "badRequest" } } });
    finish("A", "failed", { message, ditfaErrorInfo: "badRequest" });
    expect(internals.session!.lastTurnOverflowed).toBe(true);
  });
});
