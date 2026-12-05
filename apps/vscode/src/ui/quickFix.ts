import * as vscode from "vscode";

import { DitfaApiError, streamChat, type LlmEndpoint, type LlmRequest, type LlmResult } from "@ditfa-ide/cloud";
import {
  QUICK_FIX_SYSTEM,
  accountFirst,
  fixHeadline,
  fixOutcome,
  fixWindow,
  parseQuickFix,
  quickFixPrompt,
  type FixOutcome,
  type ProblemInfo,
} from "@ditfa-ide/core/completion/quickFix";
import type { TargetResult } from "@ditfa-ide/vscode/completion/target";
import type { Logger } from "@ditfa-ide/vscode/util/logger";
import { readSettings } from "@ditfa-ide/vscode/util/settings";

export interface QuickFixDeps {
  /**
   * Signed in to Ditfa with Ditfa as the provider: the fix goes through the account (its plan's models, its usage),
   * with no API key. Null otherwise, and the fix calls the chat's provider with its key.
   */
  account(): { run(request: LlmRequest, signal: AbortSignal): Promise<LlmResult> } | null;
  /** The chat's provider, model and key. */
  target(): Promise<TargetResult>;
  /** Opens the plans page. */
  upgrade(): Promise<void>;
  logger: Logger;
  /** The problems are too big for a quick fix, or no model can be reached: let the agent take them. */
  askAgent(uri: vscode.Uri, diagnostics: readonly vscode.Diagnostic[]): Promise<void>;
  /** Sign in or set up a provider, when that is what stands in the way. */
  setUp(): Promise<void>;
  /** Shows the work in the editor, and the result with Keep, Undo and Diff above it. */
  review: QuickFixReview;
}

const SEVERITY: Record<vscode.DiagnosticSeverity, ProblemInfo["severity"]> = {
  [vscode.DiagnosticSeverity.Error]: "error",
  [vscode.DiagnosticSeverity.Warning]: "warning",
  [vscode.DiagnosticSeverity.Information]: "info",
  [vscode.DiagnosticSeverity.Hint]: "hint",
};

export function problemInfo(diagnostic: vscode.Diagnostic): ProblemInfo {
  const code =
    typeof diagnostic.code === "object" && diagnostic.code !== null ? String(diagnostic.code.value) : diagnostic.code;
  return {
    startLine: diagnostic.range.start.line + 1,
    endLine: diagnostic.range.end.line + 1,
    severity: SEVERITY[diagnostic.severity],
    message: diagnostic.message,
    source: diagnostic.source ?? null,
    code: code === undefined || code === null ? null : String(code),
  };
}

/** The scheme of the read-only "before" side of a fix's diff. */
export const QUICK_FIX_SCHEME = "ditfa-quickfix";

/** The note about fixing in place with an API key is shown once a session, not on every fix. */
let toldAboutDirectFix = false;

/** How long to wait for the language server to look at the fixed code before saying what the fix did. */
const SETTLE_MS = 4000;

interface Working {
  range: vscode.Range;
  abort: AbortController;
}

interface Fixed {
  uri: vscode.Uri;
  /** Where the fixed lines are now. */
  range: vscode.Range;
  original: string;
  fixed: string;
  /** The whole file before the fix, for the diff. */
  before: string;
  /** The document version right after the fix: Undo is exact only while it holds. */
  version: number;
  problems: ProblemInfo[];
  diagnostics: readonly vscode.Diagnostic[];
  /** Null until the language server has looked at the fixed code. */
  outcome: FixOutcome | null;
}

/**
 * The quick fix in the editor, where the problem is. While Ditfa works, the lines are tinted and a line above them
 * says so, with Cancel (Esc does it too); the only spinner is the status bar's. When the fix lands, the new lines
 * are marked as added and the line above says what the fix did once the language server has checked it, with Keep,
 * Undo and Diff. Any other edit to the file, VS Code's own Undo included, settles it.
 */
export class QuickFixReview implements vscode.CodeLensProvider, vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly working = new Map<string, Working>();
  private readonly fixed = new Map<string, Fixed>();
  private readonly lensEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.lensEmitter.event;
  private readonly workingLines = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor("editor.findRangeHighlightBackground"),
  });
  private readonly addedLines = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor("diffEditor.insertedLineBackground"),
    overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.addedForeground"),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly askAgent: (uri: vscode.Uri, diagnostics: readonly vscode.Diagnostic[]) => Promise<void>) {
    this.disposables.push(
      this.workingLines,
      this.addedLines,
      this.lensEmitter,
      vscode.workspace.onDidChangeTextDocument((event) => {
        const session = this.fixed.get(event.document.uri.toString());
        if (session && event.contentChanges.length > 0 && event.document.version !== session.version) {
          this.settle(event.document.uri);
        }
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        this.cancel(document.uri);
        this.settle(document.uri);
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.paint()),
    );
  }

  /** Marks the lines as being fixed; the returned signal aborts on Cancel or Esc. */
  start(uri: vscode.Uri, range: vscode.Range): AbortSignal {
    this.cancel(uri);
    this.settle(uri);
    const abort = new AbortController();
    this.working.set(uri.toString(), { range, abort });
    void vscode.commands.executeCommand("setContext", "ditfa.quickFixRunning", true);
    this.changed();
    return abort.signal;
  }

  finish(uri: vscode.Uri): void {
    this.working.delete(uri.toString());
    void vscode.commands.executeCommand("setContext", "ditfa.quickFixRunning", this.working.size > 0);
    this.changed();
  }

  cancel(uri?: vscode.Uri): void {
    const key = uri?.toString() ?? vscode.window.activeTextEditor?.document.uri.toString();
    const running = key ? this.working.get(key) : undefined;
    if (!running || !key) return;
    running.abort.abort();
    this.working.delete(key);
    void vscode.commands.executeCommand("setContext", "ditfa.quickFixRunning", this.working.size > 0);
    this.changed();
  }

  /** Shows a fix that just landed, then says what it did once the language server has looked. */
  landed(session: Omit<Fixed, "outcome">, before: ProblemInfo[]): void {
    const key = session.uri.toString();
    const entry: Fixed = { ...session, outcome: null };
    this.fixed.set(key, entry);
    this.changed();
    void settledDiagnostics(session.uri, SETTLE_MS).then((after) => {
      if (this.fixed.get(key) !== entry) return;
      const window = { startLine: entry.range.start.line + 1, endLine: entry.range.end.line + 1 };
      entry.outcome = after
        ? fixOutcome(entry.problems, before, after.map(problemInfo), window)
        : { left: 0, introduced: 0, unchecked: true };
      this.changed();
      const headline = fixHeadline(entry.problems.length, entry.outcome);
      vscode.window.setStatusBarMessage(
        `$(${entry.outcome.left || entry.outcome.introduced ? "warning" : entry.outcome.unchecked ? "info" : "check"}) ${headline}`,
        5000,
      );
    });
  }

  /** Keeps the fix: the marks go, the code stays. */
  settle(uri?: vscode.Uri): void {
    const key = uri?.toString() ?? vscode.window.activeTextEditor?.document.uri.toString();
    if (key && this.fixed.delete(key)) this.changed();
  }

  async undo(uri?: vscode.Uri): Promise<void> {
    const key = uri?.toString() ?? vscode.window.activeTextEditor?.document.uri.toString();
    const session = key ? this.fixed.get(key) : undefined;
    if (!session) return;
    const document = await vscode.workspace.openTextDocument(session.uri);
    this.fixed.delete(session.uri.toString());
    this.changed();
    if (document.version !== session.version || document.getText(session.range) !== session.fixed) {
      // Something else changed the file since; VS Code's own history knows how to unwind it.
      await vscode.commands.executeCommand("undo");
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(session.uri, session.range, session.original);
    if (await vscode.workspace.applyEdit(edit)) {
      vscode.window.setStatusBarMessage("$(discard) Ditfa's fix is undone", 3000);
    }
  }

  async diff(uri?: vscode.Uri): Promise<void> {
    const key = uri?.toString() ?? vscode.window.activeTextEditor?.document.uri.toString();
    const session = key ? this.fixed.get(key) : undefined;
    if (!session) return;
    const name = session.uri.path.split("/").pop() ?? "file";
    const before = vscode.Uri.from({ scheme: QUICK_FIX_SCHEME, path: session.uri.path, query: key });
    await vscode.commands.executeCommand("vscode.diff", before, session.uri, `${name}: Ditfa's fix`, {
      selection: session.range,
    });
  }

  async handOff(uri?: vscode.Uri): Promise<void> {
    const key = uri?.toString() ?? vscode.window.activeTextEditor?.document.uri.toString();
    const session = key ? this.fixed.get(key) : undefined;
    if (!session) return;
    this.settle(session.uri);
    await this.askAgent(session.uri, vscode.languages.getDiagnostics(session.uri).filter((diagnostic) => diagnostic.range.intersection(session.range)));
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.fixed.get(uri.query)?.before ?? "";
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const key = document.uri.toString();
    const running = this.working.get(key);
    if (running) {
      const at = new vscode.Range(running.range.start, running.range.start);
      return [
        new vscode.CodeLens(at, { title: "$(sparkle) Ditfa is fixing this…", command: "" }),
        new vscode.CodeLens(at, { title: "Cancel (Esc)", command: "ditfa.cancelQuickFix", arguments: [document.uri] }),
      ];
    }
    const session = this.fixed.get(key);
    if (!session) return [];
    const at = new vscode.Range(session.range.start, session.range.start);
    const outcome = session.outcome;
    const troubled = outcome !== null && (outcome.left > 0 || outcome.introduced > 0);
    const headline = outcome
      ? `$(${troubled ? "warning" : outcome.unchecked ? "info" : "check"}) ${fixHeadline(session.problems.length, outcome)}`
      : "$(check) Fixed by Ditfa · checking…";
    const lenses = [
      new vscode.CodeLens(at, { title: headline, command: "" }),
      new vscode.CodeLens(at, { title: "Keep", command: "ditfa.quickFixKeep", arguments: [document.uri] }),
      new vscode.CodeLens(at, { title: "Undo", command: "ditfa.quickFixUndo", arguments: [document.uri] }),
      new vscode.CodeLens(at, { title: "Diff", command: "ditfa.quickFixDiff", arguments: [document.uri] }),
    ];
    if (troubled) {
      lenses.push(new vscode.CodeLens(at, { title: "Ask the agent", command: "ditfa.quickFixAskAgent", arguments: [document.uri] }));
    }
    return lenses;
  }

  dispose(): void {
    for (const running of this.working.values()) running.abort.abort();
    this.working.clear();
    this.fixed.clear();
    for (const disposable of this.disposables) disposable.dispose();
  }

  private changed(): void {
    this.lensEmitter.fire();
    this.paint();
  }

  private paint(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const key = editor.document.uri.toString();
      const running = this.working.get(key);
      const session = this.fixed.get(key);
      editor.setDecorations(this.workingLines, running ? [running.range] : []);
      editor.setDecorations(this.addedLines, session ? [shownLines(session.range)] : []);
    }
  }
}

/** A range that ends with its newline reaches column 0 of the next line; mark the lines it changed, not that one. */
function shownLines(range: vscode.Range): vscode.Range {
  return range.end.character === 0 && range.end.line > range.start.line
    ? new vscode.Range(range.start, new vscode.Position(range.end.line - 1, Number.MAX_SAFE_INTEGER))
    : range;
}

/** The file's problems once the language server has reported on it again, or null if it says nothing in time. */
function settledDiagnostics(uri: vscode.Uri, timeoutMs: number): Promise<readonly vscode.Diagnostic[] | null> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let heard = false;
    const done = (value: readonly vscode.Diagnostic[] | null) => {
      listener.dispose();
      clearTimeout(limit);
      clearTimeout(quiet);
      resolve(value);
    };
    // Servers often report twice (syntax, then types): wait for a short quiet after the last report.
    const listener = vscode.languages.onDidChangeDiagnostics((event) => {
      if (!event.uris.some((changed) => changed.toString() === uri.toString())) return;
      heard = true;
      clearTimeout(quiet);
      quiet = setTimeout(() => done(vscode.languages.getDiagnostics(uri)), 400);
    });
    const limit = setTimeout(() => done(heard ? vscode.languages.getDiagnostics(uri) : null), timeoutMs);
  });
}

interface DirectCall {
  ok: true;
  providerName: string;
  run(request: LlmRequest, signal: AbortSignal): Promise<LlmResult>;
}

/** The chat's provider called with its own key, or why it cannot be. */
async function directCall(deps: QuickFixDeps): Promise<DirectCall | { ok: false; message: string }> {
  const resolved = await deps.target();
  if (!resolved.ok) return { ok: false, message: resolved.message };
  const target = resolved.target;
  const endpoint: LlmEndpoint = {
    kind: target.providerId === "anthropic" ? "anthropic" : "openai-compatible",
    baseUrl: target.baseUrl,
    apiKey: target.apiKey ?? null,
    model: target.model,
  };
  return {
    ok: true,
    providerName: target.providerName,
    run: (request, signal) => streamChat(endpoint, request, signal, () => undefined),
  };
}

/**
 * Fixes the problems in place: the model gets the lines around them and returns those lines fixed, and the change
 * lands as one edit, marked in the editor with Keep, Undo and Diff. With `ditfa.quickFix.preview` on, VS Code's
 * refactor preview shows the change first instead. Either way Undo takes it back.
 */
export async function runQuickFix(
  document: vscode.TextDocument,
  diagnostics: readonly vscode.Diagnostic[],
  deps: QuickFixDeps,
): Promise<void> {
  const problems = diagnostics.map(problemInfo);
  const window = fixWindow(problems, document.lineCount);
  if (!window) {
    await deps.askAgent(document.uri, diagnostics);
    return;
  }

  const account = deps.account();
  let providerName = "Ditfa";
  let direct: DirectCall | null = null;
  if (!account) {
    const resolved = await directCall(deps);
    if (!resolved.ok) {
      // No account and no key: the agent takes the fix at once, and the faster path is offered once, quietly.
      await deps.askAgent(document.uri, diagnostics);
      if (!toldAboutDirectFix) {
        toldAboutDirectFix = true;
        void vscode.window
          .showInformationMessage(`${resolved.message} Until then the agent fixes it in the chat.`, "Set up")
          .then((choice) => (choice ? deps.setUp() : undefined));
      }
      return;
    }
    direct = resolved;
    providerName = resolved.providerName;
  }
  const call = async (request: LlmRequest, signal: AbortSignal): Promise<LlmResult> => {
    if (!account) return (direct as DirectCall).run(request, signal);
    // A server without the account route yet answers 404: the key the sign-in stored still works, as before.
    return accountFirst(
      () => account.run(request, signal),
      async () => {
        const fallback = await directCall(deps);
        return fallback.ok ? () => fallback.run(request, signal) : null;
      },
    );
  };

  const range = new vscode.Range(window.startLine - 1, 0, window.endLine - 1, document.lineAt(window.endLine - 1).text.length);
  const excerpt = document.getText(range);
  const headerEnd = Math.min(window.startLine - 1, 25);
  const header = window.startLine > 1 ? document.getText(new vscode.Range(0, 0, headerEnd, 0)) : null;
  const prompt = quickFixPrompt({
    path: vscode.workspace.asRelativePath(document.uri, false),
    language: document.languageId,
    window,
    excerpt,
    problems,
    header,
  });
  const before = document.getText();
  const beforeProblems = vscode.languages.getDiagnostics(document.uri).map(problemInfo);
  const problemLines = new vscode.Range(
    Math.min(...diagnostics.map((diagnostic) => diagnostic.range.start.line)),
    0,
    Math.max(...diagnostics.map((diagnostic) => diagnostic.range.end.line)),
    0,
  );

  const signal = deps.review.start(document.uri, problemLines);
  let fixed: string | null | undefined;
  try {
    fixed = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: "Ditfa is fixing…" },
      async () => {
        const result = await call(
          {
            messages: [
              { role: "system", content: QUICK_FIX_SYSTEM },
              { role: "user", content: prompt },
            ],
            maxTokens: Math.min(8192, Math.max(512, Math.ceil(excerpt.length / 2.5))),
            temperature: 0,
          },
          signal,
        );
        return parseQuickFix(result.text, excerpt);
      },
    );
  } catch (error) {
    deps.review.finish(document.uri);
    if (signal.aborted) return;
    deps.logger.warn(`quick fix failed: ${error instanceof Error ? error.message : String(error)}`);
    const code = error instanceof DitfaApiError ? error.code : "";
    // Out of usage, or a plan with no model for this: the plans page helps, another try does not.
    const limit =
      code === "insufficient_quota"
        ? "You have used up your Ditfa usage for now. It refills on its own, and a higher plan has more."
        : error instanceof DitfaApiError && error.planRequired
          ? "Fix with Ditfa needs a plan with Ditfa models, or your own API key."
          : null;
    const agent = "Ask the agent instead";
    const choice = limit
      ? await vscode.window.showWarningMessage(limit, "See plans", agent)
      : await vscode.window.showWarningMessage(
          `Fix with Ditfa could not reach ${providerName}: ${error instanceof Error ? error.message : String(error)}`,
          agent,
        );
    if (choice === "See plans") await deps.upgrade();
    else if (choice) await deps.askAgent(document.uri, diagnostics);
    return;
  }
  deps.review.finish(document.uri);
  if (signal.aborted || fixed === undefined) return;

  if (fixed === null) {
    const choice = await vscode.window.showInformationMessage(
      "Ditfa did not find a small fix for this. The agent can look at the wider code.",
      "Ask the agent",
    );
    if (choice) await deps.askAgent(document.uri, diagnostics);
    return;
  }
  // Typing elsewhere in the file while Ditfa worked is fine; only a change to these very lines makes the fix stale.
  const now = new vscode.Range(range.start, document.lineAt(Math.min(window.endLine, document.lineCount) - 1).range.end);
  if (document.getText(now) !== excerpt) {
    const choice = await vscode.window.showWarningMessage(
      "These lines changed while Ditfa was working, so the fix no longer fits.",
      "Try again",
    );
    if (choice) await vscode.commands.executeCommand("ditfa.quickFix", document.uri, vscode.languages.getDiagnostics(document.uri).filter((diagnostic) => diagnostic.range.intersection(now)));
    return;
  }

  // parseQuickFix already matches the excerpt's last newline; stripping it here ate the file's final newline.
  const replacement = fixed;
  const preview = readSettings().quickFixPreview;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, now, replacement, {
    needsConfirmation: preview,
    label: "Fix with Ditfa",
    description: problems.map((problem) => problem.message).join("; ").slice(0, 200),
  });
  const applied = await vscode.workspace.applyEdit(edit, { isRefactoring: preview });
  if (!applied || preview) return;

  const lines = replacement.split("\n");
  const end = new vscode.Position(now.start.line + lines.length - 1, (lines.length === 1 ? now.start.character : 0) + (lines.at(-1)?.length ?? 0));
  deps.review.landed(
    {
      uri: document.uri,
      range: new vscode.Range(now.start, end),
      original: excerpt,
      fixed: replacement,
      before,
      version: document.version,
      problems,
      diagnostics,
    },
    beforeProblems,
  );
}
