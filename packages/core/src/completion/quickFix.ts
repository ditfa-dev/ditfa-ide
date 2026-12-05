/**
 * "Fix with Ditfa" without leaving the editor: the lines around the problems go to a model, which answers with
 * those lines fixed, and the extension shows the change as a reviewable edit. Pure here (prompt, window, parsing);
 * the extension does the editor work.
 */

export interface ProblemInfo {
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source: string | null;
  code: string | null;
}

export interface FixWindow {
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
}

/** Context on both sides of the problems, so the model sees the code they belong to. */
const MARGIN = 12;
/** A fix that needs more than this many lines is a job for the agent, not a quick fix. */
const MAX_WINDOW = 160;

export function fixWindow(problems: ProblemInfo[], lineCount: number): FixWindow | null {
  if (problems.length === 0 || lineCount === 0) return null;
  const first = Math.min(...problems.map((problem) => problem.startLine));
  const last = Math.max(...problems.map((problem) => problem.endLine));
  const startLine = Math.max(1, first - MARGIN);
  const endLine = Math.min(lineCount, last + MARGIN);
  return endLine - startLine + 1 > MAX_WINDOW ? null : { startLine, endLine };
}

export const QUICK_FIX_SYSTEM = [
  "You fix code in an editor. You receive an excerpt of a file and the problems the editor reports in it.",
  "Reply with the corrected excerpt only: the same lines, fixed, inside one fenced code block.",
  "Change only what the problems require. Keep indentation, comments, naming and everything else exactly as it is.",
  "Do not add lines before or after the excerpt, and do not explain.",
].join(" ");

export function quickFixPrompt(input: {
  path: string;
  language: string;
  window: FixWindow;
  excerpt: string;
  problems: ProblemInfo[];
  /** The top of the file, when the window does not include it (imports, declarations). */
  header?: string | null;
}): string {
  const problems = input.problems
    .map((problem) => {
      const where =
        problem.startLine === problem.endLine ? `line ${problem.startLine}` : `lines ${problem.startLine}-${problem.endLine}`;
      const origin = [problem.source, problem.code].filter(Boolean).join(" ");
      return `- ${where} (${problem.severity}${origin ? `, ${origin}` : ""}): ${problem.message}`;
    })
    .join("\n");
  const header = input.header?.trim()
    ? `\nFor reference only, the top of the file (do not return it):\n\`\`\`${input.language}\n${input.header}\n\`\`\`\n`
    : "";
  return [
    `File: ${input.path} (${input.language})`,
    `Problems:\n${problems}`,
    header,
    `Excerpt to fix, lines ${input.window.startLine}-${input.window.endLine}:`,
    `\`\`\`${input.language}\n${input.excerpt}\n\`\`\``,
  ].join("\n");
}

/**
 * The fixed excerpt from a model's answer: the first fenced block, or the whole answer when there is none. `null`
 * when the answer is not a believable fix of the excerpt (empty, unchanged, or wildly different in size).
 */
export function parseQuickFix(answer: string, excerpt: string): string | null {
  const fence = /```[^\n]*\n([\s\S]*?)\n?```/.exec(answer);
  let fixed = (fence ? (fence[1] ?? "") : answer).replace(/\s+$/, "");
  if (!fixed.trim()) return null;
  // End exactly as the excerpt does (its blank last lines included), whatever the model sends after the code.
  fixed += /\n*$/.exec(excerpt)?.[0] ?? "";
  if (fixed === excerpt) return null;
  const ratio = fixed.length / Math.max(1, excerpt.length);
  if (ratio > 3 && fixed.length - excerpt.length > 800) return null;
  if (ratio < 0.2 && excerpt.length > 200) return null;
  return fixed;
}

/** What a fix did to the problems around it: the ones it was asked to fix that are still there, and new ones. */
export interface FixOutcome {
  left: number;
  introduced: number;
  /** The language server did not look at the fixed code in time, so nothing is known either way. */
  unchecked?: boolean;
}

/**
 * Compares the editor's problems before and after a fix, inside the lines the fix covers (`window` is where those
 * lines are now). A problem is the same one when its severity, source, code and message match; line numbers move.
 * Only errors and warnings count.
 */
export function fixOutcome(
  targeted: ProblemInfo[],
  before: ProblemInfo[],
  after: ProblemInfo[],
  window: FixWindow,
): FixOutcome {
  const serious = (problem: ProblemInfo) => problem.severity === "error" || problem.severity === "warning";
  const key = (problem: ProblemInfo) => [problem.severity, problem.source ?? "", problem.code ?? "", problem.message].join("\u0000");
  const inside = after.filter((problem) => serious(problem) && problem.endLine >= window.startLine && problem.startLine <= window.endLine);
  const pool = (list: ProblemInfo[]) => {
    const counts = new Map<string, number>();
    for (const problem of list) if (serious(problem)) counts.set(key(problem), (counts.get(key(problem)) ?? 0) + 1);
    return counts;
  };
  const wanted = pool(targeted);
  const known = pool(before);
  let left = 0;
  let introduced = 0;
  for (const problem of inside) {
    const id = key(problem);
    const want = wanted.get(id) ?? 0;
    if (want > 0) {
      wanted.set(id, want - 1);
      left += 1;
      continue;
    }
    const seen = known.get(id) ?? 0;
    if (seen > 0) known.set(id, seen - 1);
    else introduced += 1;
  }
  return { left, introduced };
}

/** The line above fixed code: what happened, in a few words. */
export function fixHeadline(problems: number, outcome: FixOutcome | null): string {
  if (!outcome) return "Fixed by Ditfa";
  if (outcome.unchecked) return "Ditfa's fix is in, not yet checked";
  if (outcome.introduced > 0) {
    return `The fix brought ${outcome.introduced === 1 ? "a new problem" : `${outcome.introduced} new problems`}`;
  }
  if (outcome.left > 0) {
    return outcome.left === problems
      ? `Ditfa's change did not fix ${problems === 1 ? "the problem" : "these problems"}`
      : `Fixed ${problems - outcome.left} of ${problems} problems`;
  }
  return problems === 1 ? "Fixed by Ditfa" : `Fixed ${problems} problems`;
}

/**
 * Runs the fix through the account, and through `direct` (the provider's own key) only when the server does not
 * have the account route yet, which it answers with 404. Every other failure, and a missing `direct`, is the
 * account's own error: a spent plan must not quietly fall through to a key.
 */
export async function accountFirst<T>(
  account: () => Promise<T>,
  direct: () => Promise<(() => Promise<T>) | null>,
): Promise<T> {
  try {
    return await account();
  } catch (error) {
    if ((error as { status?: unknown } | null)?.status !== 404) throw error;
    const run = await direct();
    if (!run) throw error;
    return run();
  }
}
