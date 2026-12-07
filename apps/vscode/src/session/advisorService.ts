import type * as vscode from "vscode";

import type { DynamicToolCallParams, DynamicToolCallResponse } from "@ditfa-ide/protocol";
import type { RoundTableOption } from "@ditfa-ide/contract";
import {
  ADVISOR_SYSTEM_PROMPT,
  ADVISOR_TOOL_NAME,
  advisorMessages,
  type AdvisorChoice,
} from "@ditfa-ide/core/session/advisor";
import type { Logger } from "@ditfa-ide/vscode/util/logger";

const CHOICES_KEY = "ditfa.advisors";
const TOOL_THREADS_KEY = "ditfa.advisorThreads";
/** Thread ids kept in the "started with the advisor tool" list; the oldest drop off. */
const MAX_TOOL_THREADS = 500;
const CALL_TIMEOUT_MS = 180_000;

export interface AdvisorDeps {
  state: vscode.Memento;
  logger: Logger;
  /** One model call; the round table's access to the user's models. */
  consult: (ref: string, system: string, messages: { role: "user"; content: string }[], signal: AbortSignal) => Promise<string>;
}

/**
 * The advisor model each conversation uses, and the `ask_advisor` tool calls that reach it.
 *
 * Tools are fixed when a thread starts, so the tool joins every new thread and the list of those threads is kept:
 * a conversation from before has no tool, and choosing an advisor there says so instead of pretending.
 */
export class AdvisorService {
  /** Calls in flight, with the conversation each one is for. */
  private readonly calls = new Map<AbortController, string | null>();

  constructor(private readonly deps: AdvisorDeps) {}

  get(threadId: string | null): AdvisorChoice | null {
    if (!threadId) return null;
    return this.choices()[threadId] ?? null;
  }

  async set(threadId: string, choice: AdvisorChoice | null): Promise<void> {
    const choices = { ...this.choices() };
    if (choice) choices[threadId] = choice;
    else delete choices[threadId];
    await this.deps.state.update(CHOICES_KEY, choices);
  }

  /** A deleted conversation takes its advisor with it. */
  async forget(threadId: string): Promise<void> {
    await this.set(threadId, null);
    const threads = this.toolThreads().filter((id) => id !== threadId);
    await this.deps.state.update(TOOL_THREADS_KEY, threads);
  }

  /** Records a thread that started with the advisor tool. */
  async markToolThread(threadId: string | null): Promise<void> {
    if (!threadId || this.hasTool(threadId)) return;
    await this.deps.state.update(TOOL_THREADS_KEY, [...this.toolThreads(), threadId].slice(-MAX_TOOL_THREADS));
  }

  hasTool(threadId: string | null): boolean {
    return !!threadId && this.toolThreads().includes(threadId);
  }

  /** Answers an `item/tool/call` request. Never throws: a failure goes back to the agent as a failed tool result. */
  async handleCall(params: DynamicToolCallParams): Promise<DynamicToolCallResponse> {
    if (params.tool !== ADVISOR_TOOL_NAME) {
      return reply(`Ditfa Code has no tool named ${params.tool}.`, false);
    }
    const advisor = this.get(params.threadId);
    if (!advisor) {
      return reply(
        "No advisor is set for this conversation (the user sets one with /advisor). Continue with your own judgement, or ask the user if the choice is theirs.",
        false,
      );
    }
    const messages = advisorMessages(params.arguments);
    if (!messages) return reply("Pass a `question` (and the `context` the advisor needs).", false);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
    this.calls.set(controller, params.threadId);
    try {
      const text = await this.deps.consult(advisor.ref, ADVISOR_SYSTEM_PROMPT, messages, controller.signal);
      return text ? reply(text, true) : reply("The advisor sent an empty answer. Continue with your own judgement.", false);
    } catch (error) {
      // The question and context are the user's code: only the failure is logged.
      const reason = controller.signal.aborted ? "it took too long" : error instanceof Error ? error.message : String(error);
      this.deps.logger.warn(`advisor call failed: ${reason}`);
      return reply(`The advisor could not answer (${reason}). Continue with your own judgement.`, false);
    } finally {
      clearTimeout(timer);
      this.calls.delete(controller);
    }
  }

  /** Stops calls in flight, when the engine goes away. */
  cancelAll(): void {
    for (const controller of this.calls.keys()) controller.abort();
    this.calls.clear();
  }

  /** Stops one conversation's calls, when the user stops its turn; the others keep theirs. */
  cancelThread(threadId: string | null): void {
    for (const [controller, owner] of this.calls) {
      if (owner === threadId) {
        controller.abort();
        this.calls.delete(controller);
      }
    }
  }

  private choices(): Record<string, AdvisorChoice> {
    return this.deps.state.get<Record<string, AdvisorChoice>>(CHOICES_KEY) ?? {};
  }

  private toolThreads(): string[] {
    return this.deps.state.get<string[]>(TOOL_THREADS_KEY) ?? [];
  }
}

function reply(text: string, success: boolean): DynamicToolCallResponse {
  return { contentItems: [{ type: "inputText", text }], success };
}

/**
 * The models offered as advisor: the ones the round table can call, strongest first. A custom provider that needs
 * extra headers, a query string or the Responses format is left out: the direct call does not send those yet.
 */
export function advisorOptions(
  options: readonly RoundTableOption[],
  needsEngine: (provider: string) => boolean,
): RoundTableOption[] {
  return options.filter((option) => !needsEngine(option.provider)).sort((a, b) => b.score - a.score);
}
