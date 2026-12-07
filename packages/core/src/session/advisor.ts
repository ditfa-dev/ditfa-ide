/**
 * The advisor and the clarifying questions: two ways out for an agent that is stuck or unsure.
 *
 * - The advisor is a stronger model the user picks with /advisor for one conversation. The agent reaches it through
 *   the `ask_advisor` tool, which the extension answers by calling that model. The advisor never sees the conversation,
 *   so the agent has to hand it the facts.
 * - A question only the user can answer (their goal, a preference, something they have to do themselves) goes to the
 *   user instead, as a question card above the message box (the engine's `request_user_input` tool).
 */

export const ADVISOR_TOOL_NAME = "ask_advisor";

/** The `dynamicTools` entry a thread starts with. Tools are fixed when a thread starts, so every new thread gets it. */
export const ADVISOR_TOOL_SPEC = {
  type: "function",
  name: ADVISOR_TOOL_NAME,
  description: [
    "Consult the advisor: a stronger model the user chose for this conversation, for a second opinion before you commit.",
    "Use it when you are stuck after a real attempt, before a large or hard-to-undo design choice, or to check a plan or a diagnosis.",
    "The advisor cannot see the conversation, the files or your tools: put everything it needs into `context`",
    "(the goal, what you tried and what happened, relevant code or errors, the options you see).",
    "Do not use it for decisions that belong to the user; ask the user for those.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string", description: "The one thing you want advice on, stated plainly." },
      context: {
        type: "string",
        description: "Everything the advisor needs to answer: goal, constraints, what you tried, relevant code and errors.",
      },
    },
    required: ["question", "context"],
    additionalProperties: false,
  },
} as const;

/** A model chosen as advisor for one conversation. */
export interface AdvisorChoice {
  /** `provider:model`, as the round table lists models. */
  ref: string;
  label: string;
  providerLabel: string;
}

/** Told to the model with each message. Mode-independent: Chat, Plan, Agent and Auto all ask the same way. */
export function questionsNote(): string {
  return [
    "When the request is ambiguous, or a choice is the user's to make (their goal, a preference, a trade-off, something only they can do),",
    "do not guess: call request_user_input with one to three short questions, each with two or three options and the recommended one first.",
    "Write the questions and options in the language the user writes in.",
    "Skip it when the request is clear or the answer is in the code.",
  ].join(" ");
}

/** Told to the model with each message while an advisor is set. */
export function advisorNote(advisor: AdvisorChoice): string {
  return [
    `An advisor is set for this conversation: ${advisor.label}. Call ${ADVISOR_TOOL_NAME} when you are stuck, before a large or risky change,`,
    "or to check a plan, and pass it the full context, since it cannot see this conversation.",
    "Weigh its advice; you still decide. Questions about what the user wants go to the user (request_user_input), not to the advisor.",
  ].join(" ");
}

/** The advisor's own instructions. */
export const ADVISOR_SYSTEM_PROMPT = [
  "You advise a coding agent that is working in a user's codebase. The agent asks when it is stuck or about to make a hard choice.",
  "You see only what the agent sends you. Answer its question directly: the most likely cause or the best option first, then why,",
  "then concrete next steps (commands, code, what to check). Point out a wrong assumption when you see one.",
  "If the answer depends on something the agent did not send, say exactly what to look at. If the question is really about what the user wants,",
  "say that the agent should ask the user. Be brief: a few short paragraphs or a list, no preamble.",
].join(" ");

/** The advisor's input, built from the tool call's arguments. Null when the call has no question. */
export function advisorMessages(args: unknown): { role: "user"; content: string }[] | null {
  const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  const question = typeof record.question === "string" ? record.question.trim() : "";
  const context = typeof record.context === "string" ? record.context.trim() : "";
  if (!question) return null;
  return [{ role: "user", content: context ? `Question: ${question}\n\nContext:\n${context}` : `Question: ${question}` }];
}

/** The largest context window Ditfa Code asks the engine for. */
export const MAX_CONTEXT_WINDOW = 500_000;
/** Auto-compaction starts at this share of the window. */
export const AUTO_COMPACT_SHARE = 0.9;

/**
 * The context window and auto-compaction point to ask the engine for: 500K, never above what the model's listing says
 * it takes. A cloud model with no size listed (or a list not loaded yet) gets the full 500K. A model on this machine
 * keeps the engine's default (null): small local models hold far less, and a guess there breaks every long chat.
 */
export function contextLimits(
  listedWindow: number | null | undefined,
  where: "cloud" | "local",
): { window: number; compactAt: number } | null {
  const listed = listedWindow && Number.isFinite(listedWindow) && listedWindow > 0 ? Math.floor(listedWindow) : null;
  if (!listed && where === "local") return null;
  const window = Math.min(MAX_CONTEXT_WINDOW, listed ?? MAX_CONTEXT_WINDOW);
  return { window, compactAt: Math.floor(window * AUTO_COMPACT_SHARE) };
}
