import { hunkStats, listHunks, type DiffHunk } from "@ditfa-ide/core/diff/patch";
import { diffRows, type Segment } from "@ditfa-ide/core/diff/rows";
import type {
  ApprovalRequest,
  ChatEntry,
  CommandEntry,
  FileChangeEntry,
  FileChangeSummary,
  PlanStep,
  TurnStatsEntry,
} from "@ditfa-ide/contract";
import { icons } from "./icons";
import { escapeHtml, renderMarkdown, stripAnsi, token, whole } from "./markdown";
import { cardTree, newCardState, renderEl } from "./roundtableView";

/**
 * Pure rendering of transcript rows and approval cards. Everything that comes
 * from the model or the workspace goes through `escapeHtml` or `renderMarkdown`.
 */

export interface RenderContext {
  expanded: Set<string>;
  showReasoning: boolean;
  /** Code blocks per entry, for the copy buttons. */
  codeBlocks: Map<string, string[]>;
  turnActive: boolean;
  /** The user message being edited in place, if any. */
  editing?: string | null;
  /** What a finished turn's card says about itself. */
  turnCard?: (entry: TurnStatsEntry) => TurnCardInfo;
  /** The Done card asking whether to rewind its turn, if any. */
  rewindAsk?: string | null;
  /** Answers whose time details are open. */
  infoOpen?: Set<string>;
  /** Read aloud: whether answers can be read (a voice is set up), and the one being read. */
  readAloud?: { available: boolean; entryId: string | null; status: "loading" | "playing" | null };
}

/** The speaker under an answer: read it aloud, or stop reading it. */
function readAloudButton(entryId: string, ctx: RenderContext): string {
  const reading = ctx.readAloud;
  if (!reading?.available) return "";
  const status = reading.entryId === entryId ? reading.status : null;
  const label = status === "loading" ? "Getting the voice ready… (click to stop)" : status === "playing" ? "Stop reading" : "Read aloud";
  const icon = status === "playing" ? icons.stop : icons.speaker;
  return `<button class="row-icon read-aloud${status ? ` ${status}` : ""}" type="button" data-read-entry="${escapeHtml(entryId)}" title="${label}" aria-label="${label}" aria-pressed="${status ? "true" : "false"}">${icon}</button>`;
}

export interface TurnCardInfo {
  /** Time, tokens and cost, as the settings ask. */
  meta: string[];
  files: number;
  additions: number;
  deletions: number;
  /** Plan steps not done yet, for the latest turn only. */
  left: number;
  /** The turn ended on an error card, which carries its own Try again. */
  retryable?: boolean;
  /** A turn the user never started (the engine compacting the context, say): no card. */
  hidden?: boolean;
  latest: boolean;
}

/** Copy, Edit and Back under a user message; Copy and Retry under an answer. Between turns only. */
function userActions(entryId: string, turnId: string | null | undefined, ctx: RenderContext): string {
  const copy = `<button class="row-icon" type="button" data-copy-entry="${escapeHtml(entryId)}" title="Copy" aria-label="Copy">${icons.copy}</button>`;
  if (!turnId || ctx.turnActive) {
    return `<div class="row-actions">${copy}</div>`;
  }
  const turn = escapeHtml(turnId);
  return `<div class="row-actions">
      ${copy}
      <button class="row-icon" type="button" data-edit-entry="${escapeHtml(entryId)}" title="Edit and send again" aria-label="Edit">${icons.pencil}</button>
      <button class="row-icon" type="button" data-restore="${turn}" title="Back: restore the code and the conversation to before this message" aria-label="Back to before this message">${icons.undo}</button>
    </div>`;
}

function planActions(entryId: string): string {
  const id = escapeHtml(entryId);
  return `<div class="plan-actions">
      <button class="primary small" type="button" data-plan-action="implement" data-plan-entry="${id}">${icons.play}<span>Implement</span></button>
      <button class="ghost-button" type="button" data-plan-action="save" data-plan-entry="${id}">${icons.save}<span>Save to project</span></button>
      <button class="ghost-button" type="button" data-plan-action="download" data-plan-entry="${id}">${icons.download}<span>Download</span></button>
    </div>`;
}

export function renderEntry(entry: ChatEntry, ctx: RenderContext): string | null {
  switch (entry.kind) {
    case "user": {
      const chips = entry.attachments
        .map((label) => `<span class="mini-chip">${escapeHtml(label)}</span>`)
        .join("");
      if (ctx.editing === entry.id && entry.turnId) {
        return `
          <div class="bubble editing">
            <textarea class="edit-input" dir="auto" data-edit-input="${escapeHtml(entry.id)}" rows="3">${escapeHtml(entry.text)}</textarea>
            <div class="edit-actions">
              <span class="edit-note">Sending rewinds the conversation and the code to this point.</span>
              <button class="ghost-button" type="button" data-edit-cancel>Cancel</button>
              <button class="primary small" type="button" data-edit-send="${escapeHtml(entry.turnId)}" data-edit-entry-id="${escapeHtml(entry.id)}">Send</button>
            </div>
          </div>`;
      }
      return `
        <div class="bubble" dir="auto">
          <div class="entry-text">${escapeHtml(entry.text).replace(/\n/g, "<br />")}</div>
          ${chips ? `<div class="chips">${chips}</div>` : ""}
        </div>
        ${userActions(entry.id, entry.turnId, ctx)}`;
    }

    case "assistant": {
      const rendered = renderMarkdown(entry.text);
      ctx.codeBlocks.set(entry.id, rendered.codeBlocks);
      const done = !entry.streaming && entry.text.trim().length > 0;
      const actions = done
        ? `<div class="row-actions assistant-actions">
            <button class="row-icon" type="button" data-copy-entry="${escapeHtml(entry.id)}" title="Copy" aria-label="Copy">${icons.copy}</button>
            ${readAloudButton(entry.id, ctx)}
            ${entry.turnId && !ctx.turnActive ? `<button class="row-icon" type="button" data-retry="${escapeHtml(entry.turnId)}" title="Ask again" aria-label="Ask again">${icons.retry}</button>` : ""}
            <button class="row-icon" type="button" data-info-entry="${escapeHtml(entry.id)}" title="Message details" aria-label="Message details" aria-expanded="${ctx.infoOpen?.has(entry.id) ? "true" : "false"}">${icons.info}</button>
          </div>${ctx.infoOpen?.has(entry.id) ? entryInfo(entry.at) : ""}`
        : "";
      const plan = done && entry.mode === "plan" ? planActions(entry.id) : "";
      return `<div class="markdown" dir="auto">${rendered.html}</div>${plan}${actions}`;
    }

    case "reasoning": {
      if (!ctx.showReasoning || (!entry.summary.trim() && !entry.streaming)) {
        return null;
      }
      const open = Boolean(entry.streaming) || ctx.expanded.has(entry.id);
      return `
        <button class="fold" type="button" data-toggle="${escapeHtml(entry.id)}" aria-expanded="${open}">
          <span class="caret${open ? " open" : ""}">${icons.caret}</span>
          <span>${entry.streaming ? "Thinking" : "Thought process"}</span>
        </button>
        ${open ? `<div class="reasoning-body" dir="auto">${escapeHtml(entry.summary).replace(/\n/g, "<br />")}</div>` : ""}`;
    }

    case "command":
      return renderCommand(entry, ctx);

    case "fileChange": {
      const totals = sumChanges(entry.changes);
      const bare = entry.status === "applied";
      return `
        <div class="tool-card patch-${token(entry.status)}${bare ? " bare" : ""}">
          <div class="tool-head"${bare ? " hidden" : ""}>
            <span class="tool-icon">${icons.file}</span>
            <span class="tool-title">${entry.changes.length} file${entry.changes.length === 1 ? "" : "s"}</span>
            <span class="diffstat">${diffStat(totals.additions, totals.deletions)}</span>
            <span class="tool-status">${patchStatusLabel(entry.status)}</span>
          </div>
          <div class="file-list">${entry.changes
            .map((change) =>
              entry.status === "applied" ? renderReviewItem(entry, change, ctx) : renderFileRow(entry.id, change),
            )
            .join("")}</div>
        </div>`;
    }

    case "toolCall": {
      const open = entry.status === "failed" ? !ctx.expanded.has(entry.id) : ctx.expanded.has(entry.id);
      const status = entry.status === "running" ? "running" : entry.status === "failed" ? "failed" : entry.durationMs ? formatDuration(entry.durationMs) : "";
      const head = `
          <span class="tool-icon">${entry.status === "running" ? spinner() : icons.tool}</span>
          <span class="tool-title">${escapeHtml(entry.title)}</span>
          <span class="tool-status">${status}</span>
          ${entry.detail ? `<span class="caret${open ? " open" : ""}">${icons.caret}</span>` : ""}`;
      return entry.detail
        ? `<div class="tool-card status-${token(entry.status)}">
            <button class="tool-head" type="button" data-toggle="${escapeHtml(entry.id)}" aria-expanded="${open}">${head}</button>
            ${open ? `<pre class="tool-output">${escapeHtml(entry.detail)}</pre>` : ""}
          </div>`
        : `<div class="tool-line status-${token(entry.status)}">${head}</div>`;
    }

    case "webSearch":
      return `
        <div class="tool-line">
          <span class="tool-icon">${icons.globe}</span>
          <span class="tool-title">Searched the web for “${escapeHtml(entry.query)}”</span>
        </div>`;

    case "plan": {
      const rendered = renderMarkdown(entry.text);
      ctx.codeBlocks.set(entry.id, rendered.codeBlocks);
      return `<div class="plan-doc"><div class="plan-doc-head">${icons.plan}<span>Plan</span></div><div class="markdown" dir="auto">${rendered.html}</div>${ctx.turnActive ? "" : planActions(entry.id)}</div>`;
    }

    case "turnStats":
      return renderTurnCard(entry, ctx);

    case "notice":
      return `<div class="notice notice-${token(entry.tone)}">${escapeHtml(entry.text)}</div>`;

    case "roundtable": {
      // The chat mounts a live RoundTableCard instead; this static copy serves everything else.
      const blocks: string[] = [];
      const html = renderEl(cardTree(entry, newCardState(), Date.now(), `rt-${token(entry.id)}`, blocks));
      ctx.codeBlocks.set(entry.id, blocks);
      return html;
    }

    case "error": {
      const action = entry.action ? ERROR_ACTIONS[entry.action] : null;
      return `
        <div class="error-card${entry.retrying ? " retrying" : ""}">
          <div class="error-title">${escapeHtml(entry.message)}</div>
          ${entry.details ? `<pre class="error-details">${escapeHtml(entry.details)}</pre>` : ""}
          ${action ? `<button type="button" class="ghost-button" data-error-action="${token(entry.action)}">${action}</button>` : ""}
        </div>`;
    }
  }
}

const ERROR_ACTIONS = {
  signIn: "Set up access",
  retry: "Try again",
  selectModel: "Change provider",
  compact: "Free up context",
};

function renderCommand(entry: CommandEntry, ctx: RenderContext): string {
  const output = stripAnsi(entry.output);
  const hasOutput = output.trim() !== "";
  const failed = entry.status === "failed" || (entry.exitCode ?? 0) !== 0;
  const open = entry.status === "running" || ctx.expanded.has(entry.id) !== failed;
  return `
    <div class="tool-card command status-${failed ? "failed" : token(entry.status)}">
      <button class="tool-head" type="button" ${hasOutput ? `data-toggle-inverse="${failed ? "1" : ""}" data-toggle="${escapeHtml(entry.id)}"` : ""} aria-expanded="${open}">
        <span class="tool-icon">${entry.status === "running" ? spinner() : icons.terminal}</span>
        <span class="tool-title" title="${escapeHtml(entry.command)}">${entry.summary ? escapeHtml(entry.summary) : `<code>${escapeHtml(entry.command)}</code>`}</span>
        <span class="tool-status">${commandStatusLabel(entry)}</span>
        ${hasOutput ? `<span class="caret${open ? " open" : ""}">${icons.caret}</span>` : ""}
      </button>
      ${open && entry.summary ? `<pre class="tool-command">$ ${escapeHtml(entry.command)}</pre>` : ""}
      ${open && hasOutput ? `<pre class="tool-output">${escapeHtml(tailLines(output, 400))}</pre>` : ""}
    </div>`;
}

export function commandOutputHtml(entry: CommandEntry): string {
  return escapeHtml(tailLines(stripAnsi(entry.output), 400));
}

export function renderFileRow(entryId: string, change: FileChangeSummary): string {
  const verb = change.kind === "add" ? "Created" : change.kind === "delete" ? "Deleted" : "Updated";
  return `
    <button class="file-row" type="button" data-diff-entry="${escapeHtml(entryId)}" data-diff-path="${escapeHtml(change.path)}" title="${escapeHtml(change.path)}">
      <span class="file-kind kind-${token(change.kind)}">${verb}</span>
      <span class="file-name">${escapeHtml(change.label)}</span>
      <span class="diffstat">${diffStat(change.additions, change.deletions)}</span>
    </button>`;
}

/** Where a hunk sits in the edited file, for people rather than for patch tools. */
function hunkRange(hunk: DiffHunk): string {
  const last = hunk.newStart + Math.max(hunk.newLines, 1) - 1;
  return hunk.newStart === last ? `Line ${whole(hunk.newStart)}` : `Lines ${whole(hunk.newStart)}–${whole(last)}`;
}

function segmentsHtml(segments: Segment[]): string {
  const html = segments
    .map((segment) => (segment.changed ? `<mark>${escapeHtml(segment.text)}</mark>` : escapeHtml(segment.text)))
    .join("");
  return html || " ";
}

/** Rows with old and new line numbers, a sign column, and the changed words marked inside replaced lines. */
function hunkLines(hunk: DiffHunk, limit: number): string {
  const rows = diffRows(hunk);
  const shown = rows
    .slice(0, limit)
    .map((row) => {
      const type = row.type === "context" ? "" : row.type;
      const sign = row.type === "add" ? "+" : row.type === "del" ? "−" : " ";
      return `<div class="diff-line ${type}"><span class="ln">${row.oldNo ?? ""}</span><span class="ln">${row.newNo ?? ""}</span><span class="sign">${sign}</span><span class="code">${segmentsHtml(row.segments)}</span></div>`;
    })
    .join("");
  const more = rows.length > limit ? `<div class="diff-line hunk">… ${whole(rows.length - limit)} more lines</div>` : "";
  return `${shown}${more}`;
}

/**
 * One file of an applied edit: open its diff, look at each hunk, and take back the
 * ones that are not wanted. The edit has already landed, so undoing is a second
 * step the user chooses, never one they have to remember to make.
 */
function renderReviewItem(entry: FileChangeEntry, change: FileChangeSummary, ctx: RenderContext): string {
  const hunks = change.kind === "update" ? listHunks(change.diff) : [];
  const reverted = new Set(change.reverted ?? []);
  const gone = change.undone === true || (hunks.length > 0 && reverted.size >= hunks.length);
  const remaining = hunks.length - reverted.size;
  const key = `hunks:${entry.id}:${change.path}`;
  // A small edit is shown at once, so reviewing it takes no click; a large one opens on demand.
  const small = hunks.length > 0 && hunks.length <= 3 && change.additions + change.deletions <= 40;
  const open = (small ? !ctx.expanded.has(key) : ctx.expanded.has(key)) && !gone;
  const where = `data-review-entry="${escapeHtml(entry.id)}" data-review-path="${escapeHtml(change.path)}"`;

  let action = "";
  if (gone) {
    action = '<span class="undone-mark">Undone</span>';
  } else if (hunks.length > 0) {
    action = `<button type="button" class="mini-action" ${where} data-review-toggle="${escapeHtml(key)}" aria-expanded="${open}">${hunks.length > 1 ? `${whole(remaining)} changes` : "Review"}</button>`;
  } else {
    action = `<button type="button" class="mini-action" ${where} data-undo-file="1">Undo</button>`;
  }

  let body = "";
  if (open) {
    body = `<div class="hunk-list">${hunks
      .map((hunk, index) => {
        const stats = hunkStats(hunk);
        const isGone = reverted.has(index);
        return `
          <div class="hunk${isGone ? " reverted" : ""}">
            <div class="hunk-head">
              <span class="hunk-range">${hunkRange(hunk)}</span>
              <span class="diffstat">${diffStat(stats.additions, stats.deletions)}</span>
              ${
                isGone
                  ? '<span class="undone-mark">Undone</span>'
                  : `<button type="button" class="mini-action" ${where} data-revert-hunk="${whole(index)}">Undo</button>`
              }
            </div>
            <div class="diff-body">${hunkLines(hunk, 40)}</div>
          </div>`;
      })
      .join("")}${
      remaining > 1
        ? `<div class="hunk-foot"><button type="button" class="mini-action" ${where} data-undo-file="1">Undo all in this file</button></div>`
        : ""
    }</div>`;
  }

  return `
    <div class="file-item${gone ? " undone" : ""}">
      <div class="file-line">${renderFileRow(entry.id, change)}${action}</div>
      ${body}
    </div>`;
}

/** The ring that turns while something runs. */
export function spinner(): string {
  return '<svg class="spinner" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="26 38"/></svg>';
}

/** The task list: a dashed ring for what waits, a turning ring for what runs, a tick for what is done. */
export function renderPlanList(plan: PlanStep[], explanation: string | null, turnActive: boolean, open: boolean): string {
  const done = plan.filter((step) => step.status === "completed").length;
  const current = plan.find((step) => step.status === "in_progress");
  const finished = done === plan.length;
  const title = finished ? "All tasks done" : (current?.step ?? "Tasks");
  const marker = (status: PlanStep["status"]) =>
    status === "completed"
      ? `<span class="task-marker done">${icons.check}</span>`
      : status === "in_progress"
        ? // The current task is a place, not a wait: a still target. What is loading turns elsewhere, once.
          `<span class="task-marker now${turnActive ? " active" : ""}"><svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.6"/>${turnActive ? '<circle cx="8" cy="8" r="2.6" fill="currentColor"/>' : ""}</svg></span>`
        : '<span class="task-marker wait"><svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.6 2.6"/></svg></span>';
  const label = (status: PlanStep["status"]) =>
    status === "completed" ? "Done" : status === "in_progress" ? (turnActive ? "In progress" : "Stopped here") : "To do";
  return `
    <button class="tasks-head" type="button" data-toggle-plan aria-expanded="${open}">
      <span class="tasks-title" dir="auto">${open ? "Tasks" : escapeHtml(title)}</span>
      <span class="tasks-count">${whole(done)} of ${whole(plan.length)}</span>
      <span class="tasks-bar" aria-hidden="true"><span style="width:${whole(Math.round((done / Math.max(plan.length, 1)) * 100))}%"></span></span>
      <span class="caret${open ? " open" : ""}">${icons.caret}</span>
    </button>
    ${
      open
        ? `<ol class="tasks-list">${plan
            .map(
              (step) =>
                `<li class="task task-${token(step.status)}">${marker(step.status)}<span class="task-text" dir="auto">${escapeHtml(step.step)}</span><span class="sr-only">, ${label(step.status)}</span></li>`,
            )
            .join("")}</ol>${explanation ? `<div class="tasks-note" dir="auto">${escapeHtml(explanation)}</div>` : ""}`
        : ""
    }`;
}

/** Rows that are the agent's work rather than its words: they fold into one line per stretch. */
export function isActivity(entry: ChatEntry): boolean {
  return (
    entry.kind === "reasoning" ||
    entry.kind === "command" ||
    entry.kind === "fileChange" ||
    entry.kind === "toolCall" ||
    entry.kind === "webSearch"
  );
}

export interface ActivitySummary {
  text: string;
  additions: number;
  deletions: number;
  running: boolean;
  failed: boolean;
  /** Something in it waits for the user, such as an edit that was not applied yet. */
  waiting: boolean;
}

const count = (n: number, one: string, many: string) => `${whole(n)} ${n === 1 ? one : many}`;

/** "Ran 2 commands, edited 5 files, created 2 files", with the lines added and removed. */
export function activitySummary(entries: ChatEntry[]): ActivitySummary {
  let commands = 0;
  let tools = 0;
  let searches = 0;
  let thoughts = 0;
  let running = false;
  let failed = false;
  let waiting = false;
  let additions = 0;
  let deletions = 0;
  const files = { add: new Set<string>(), update: new Set<string>(), delete: new Set<string>() };

  for (const entry of entries) {
    switch (entry.kind) {
      case "command":
        commands += 1;
        running ||= entry.status === "running";
        failed ||= entry.status === "failed" || (entry.exitCode ?? 0) !== 0;
        break;
      case "toolCall":
        tools += 1;
        running ||= entry.status === "running";
        failed ||= entry.status === "failed";
        break;
      case "webSearch":
        searches += 1;
        break;
      case "reasoning":
        thoughts += 1;
        running ||= entry.streaming;
        break;
      case "fileChange":
        failed ||= entry.status === "failed";
        waiting ||= entry.status === "pending";
        if (entry.status === "failed" || entry.status === "aborted") break;
        for (const change of entry.changes) {
          files[change.kind].add(change.path);
          additions += change.additions;
          deletions += change.deletions;
        }
        break;
      default:
        break;
    }
  }
  // A file made and then edited in the same stretch was created, not both.
  for (const path of files.add) files.update.delete(path);

  const only = entries.length === 1 ? entries[0] : undefined;
  let text = "";
  if (only?.kind === "command") {
    text = only.summary ?? `${only.status === "running" ? "Running" : "Ran"} ${only.command}`;
  } else if (only?.kind === "toolCall") {
    text = only.title;
  } else if (only?.kind === "webSearch") {
    text = `Searched the web for “${only.query}”`;
  } else if (only?.kind === "fileChange" && only.changes.length === 1 && only.changes[0]) {
    const change = only.changes[0];
    text = `${change.kind === "add" ? "Created" : change.kind === "delete" ? "Deleted" : "Edited"} ${change.label}`;
  } else {
    const parts: string[] = [];
    if (commands) parts.push(`ran ${count(commands, "command", "commands")}`);
    if (files.update.size) parts.push(`edited ${count(files.update.size, "file", "files")}`);
    if (files.add.size) parts.push(`created ${count(files.add.size, "file", "files")}`);
    if (files.delete.size) parts.push(`deleted ${count(files.delete.size, "file", "files")}`);
    if (searches) parts.push(searches === 1 ? "searched the web" : `searched the web ${whole(searches)} times`);
    if (tools) parts.push(`used ${count(tools, "tool", "tools")}`);
    if (parts.length === 0 && thoughts) parts.push(running ? "thinking" : "thought it through");
    text = parts.join(", ");
    text = text.charAt(0).toUpperCase() + text.slice(1);
  }
  return { text, additions, deletions, running, failed, waiting };
}

/**
 * The one line a stretch of work folds into. It turns only while something in it runs and it is folded: open,
 * the running row turns instead, and one spinner says it once.
 */
export function renderActivityHead(key: string, summary: ActivitySummary, open: boolean, live: boolean, meta: string[] = []): string {
  const state = summary.failed ? " failed" : live ? " live" : "";
  return `
    <button class="activity-head${state}" type="button" data-toggle-group="${escapeHtml(key)}" aria-expanded="${open}">
      ${summary.running && !open ? `<span class="activity-spin">${spinner()}</span>` : ""}
      <span class="activity-text" dir="auto">${escapeHtml(summary.text || "Working")}</span>
      ${summary.additions || summary.deletions ? `<span class="diffstat">${diffStat(summary.additions, summary.deletions)}</span>` : ""}
      ${meta.length ? `<span class="activity-meta">${meta.map(escapeHtml).join(" · ")}</span>` : ""}
      ${summary.failed ? '<span class="activity-flag">failed</span>' : summary.waiting ? '<span class="activity-flag wait">waiting</span>' : ""}
      <span class="caret${open ? " open" : ""}">${icons.caret}</span>
    </button>`;
}

/** When an answer came: its date and time, in the user's locale, and how long ago. */
function entryInfo(at: number | undefined): string {
  if (!at) return `<div class="entry-info">No time recorded for this message.</div>`;
  const when = new Date(at);
  const date = when.toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const time = when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return `<div class="entry-info" role="note"><span>Answered</span><strong>${escapeHtml(date)}</strong><strong>${escapeHtml(time)}</strong><span class="entry-info-ago">${escapeHtml(ago(at))}</span></div>`;
}

function ago(at: number, now = Date.now()): string {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** Where a turn ended: what it did, what it took, what is left, and the next step. */
function renderTurnCard(entry: TurnStatsEntry, ctx: RenderContext): string {
  const info: TurnCardInfo = ctx.turnCard?.(entry) ?? {
    meta: entry.durationMs ? [formatDuration(entry.durationMs)] : [],
    files: 0,
    additions: 0,
    deletions: 0,
    left: 0,
    latest: false,
  };
  if (info.hidden) return "";
  const status = entry.status ?? "completed";
  const title = status === "interrupted" ? "Stopped" : status === "failed" ? "Stopped by an error" : "Done";
  const icon = status === "completed" ? icons.check : status === "failed" ? icons.warn : icons.stop;
  const meta = [entry.model, ...info.meta].filter(Boolean).map((part) => escapeHtml(String(part))).join(" · ");
  const lines: string[] = [];
  if (info.files) {
    lines.push(
      `<span class="turn-end-files">${whole(info.files)} file${info.files === 1 ? "" : "s"} changed <span class="diffstat">${diffStat(info.additions, info.deletions)}</span></span>`,
    );
  }
  if (info.latest && info.left) {
    lines.push(`<span class="turn-end-left">${whole(info.left)} task${info.left === 1 ? "" : "s"} left</span>`);
  }
  const actions: string[] = [];
  if (info.latest && !ctx.turnActive && (info.left || status !== "completed") && !(status === "failed" && info.retryable)) {
    actions.push(
      `<button type="button" class="ghost-button primary-ghost" data-continue="${escapeHtml(info.left ? "Continue with the remaining tasks." : "Continue.")}">Continue</button>`,
    );
  }
  // The latest turn's changes already have Review and Undo in the bar above the composer.
  if (info.files && entry.turnId && !ctx.turnActive && !info.latest) {
    actions.push(`<button type="button" class="ghost-button" data-review="${escapeHtml(entry.turnId)}">Review</button>`);
  }
  const turn = entry.turnId ? escapeHtml(entry.turnId) : null;
  const rewind =
    turn && !ctx.turnActive
      ? `<button type="button" class="row-icon turn-end-rewind" data-rewind-ask="${turn}" title="Go back to before this turn" aria-label="Go back to before this turn" aria-expanded="${ctx.rewindAsk === entry.turnId ? "true" : "false"}">${icons.undo}</button>`
      : "";
  const asking = turn && ctx.rewindAsk === entry.turnId && !ctx.turnActive;
  const confirm = asking
    ? `<div class="turn-rewind" role="alertdialog" aria-label="Go back to before this turn">
        <div class="turn-rewind-title">${icons.undo}<span>Go back to before this turn?</span></div>
        <ul class="turn-rewind-list">
          <li>Files the agent changed in this turn${info.latest ? "" : " and every later one"} go back to how they were.</li>
          <li>This message${info.latest ? "" : " and everything after it"} leaves the conversation; your message returns to the box so you can change it.</li>
          <li>Side effects of commands, such as installed packages, stay. Files with unsaved edits are left alone.</li>
        </ul>
        <div class="turn-rewind-actions">
          <button type="button" class="ghost-button" data-rewind-cancel>Cancel</button>
          <button type="button" class="primary small danger-fill" data-rewind-confirm="${turn}">Go back</button>
        </div>
      </div>`
    : "";
  return `<div class="turn-end ${token(status)}${info.latest ? " latest" : ""}">
    <div class="turn-end-head"><span class="turn-end-icon">${icon}</span><span class="turn-end-title">${title}</span>${meta ? `<span class="turn-end-meta">${meta}</span>` : ""}${rewind}</div>
    ${lines.length || actions.length ? `<div class="turn-end-body">${lines.join("")}<span class="turn-end-actions">${actions.join("")}</span></div>` : ""}
    ${confirm}
  </div>`;
}

export function sumChanges(changes: FileChangeSummary[]): { additions: number; deletions: number } {
  return changes.reduce(
    (acc, change) => ({
      additions: acc.additions + change.additions,
      deletions: acc.deletions + change.deletions,
    }),
    { additions: 0, deletions: 0 },
  );
}

export function diffStat(additions: number, deletions: number): string {
  // A side with nothing in it says nothing: a new file is "+27", not "+27 -0".
  const add = additions || !deletions ? `<span class="add">+${whole(additions)}</span>` : "";
  const del = deletions ? `<span class="del">−${whole(deletions)}</span>` : "";
  return [add, del].filter(Boolean).join(" ");
}

/**
 * Shows what an edit will do right in the card, before anything reaches the disk.
 * An edit with several hunks gets a checkbox on each: the engine takes a patch
 * whole, so unticked hunks are taken back out the moment it lands.
 */
function renderDiffPreview(change: FileChangeSummary): string {
  const hunks = change.kind === "update" ? listHunks(change.diff) : [];
  if (hunks.length > 1) {
    const blocks = hunks
      .map((hunk, index) => {
        const stats = hunkStats(hunk);
        return `
          <div class="hunk-pick">
            <label class="hunk-pick-head">
              <input type="checkbox" checked data-hunk-pick="${whole(index)}" data-hunk-path="${escapeHtml(change.path)}" />
              <span class="hunk-range">${hunkRange(hunk)}</span>
              <span class="diffstat">${diffStat(stats.additions, stats.deletions)}</span>
            </label>
            <div class="diff-body">${hunkLines(hunk, 60)}</div>
          </div>`;
      })
      .join("");
    return `<details class="diff-preview" open><summary>${escapeHtml(change.label)} <span class="diffstat">${diffStat(change.additions, change.deletions)}</span> <span class="hunk-count">${whole(hunks.length)} changes</span></summary>${blocks}</details>`;
  }

  const raw = change.diff.split("\n");
  const lines =
    change.kind === "update"
      ? raw.filter((line) => !/^(---|\+\+\+|diff --git|index )/.test(line))
      : raw.map((line) => `${change.kind === "add" ? "+" : "-"}${line}`);
  const shown = lines.slice(0, 200);
  const rows = shown
    .map((line) => {
      const type = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("@@") ? "hunk" : "";
      return `<div class="diff-line ${type}">${escapeHtml(line) || " "}</div>`;
    })
    .join("");
  const more = lines.length > shown.length ? `<div class="diff-line hunk">… ${lines.length - shown.length} more lines</div>` : "";
  return `<details class="diff-preview" open><summary>${escapeHtml(change.label)} <span class="diffstat">${diffStat(change.additions, change.deletions)}</span></summary><div class="diff-body">${rows}${more}</div></details>`;
}

export function renderApproval(request: ApprovalRequest): string {
  const head = (title: string, reason: string | null) => `
    <div class="approval-title">${icons.shield}<span>${title}</span></div>
    ${reason ? `<div class="approval-reason" dir="auto">${escapeHtml(reason)}</div>` : ""}`;
  const card = (kind: string, body: string) =>
    `<div class="approval" data-approval-id="${escapeHtml(request.id)}" data-approval-kind="${token(kind)}">${body}</div>`;

  switch (request.kind) {
    case "command":
      return card(
        "command",
        `${head("Run this command?", request.reason)}
        <pre class="approval-command">${escapeHtml(request.command)}</pre>
        ${request.cwd ? `<div class="approval-cwd">in ${escapeHtml(request.cwd)}</div>` : ""}
        <div class="approval-actions">
          <button class="primary" data-decision="accept" type="button">Run</button>
          ${request.canAlwaysAllow ? '<button data-decision="acceptForSession" type="button">Always this session</button>' : ""}
          <button data-decision="decline" type="button">Skip</button>
          <button class="ghost" data-decision="cancel" type="button">Stop</button>
        </div>`,
      );

    case "fileChange": {
      const totals = sumChanges(request.changes);
      return card(
        "fileChange",
        `${head(`Apply ${request.changes.length} file edit${request.changes.length === 1 ? "" : "s"}?`, request.reason)}
        <div class="approval-diffstat">${diffStat(totals.additions, totals.deletions)}</div>
        ${request.changes.map(renderDiffPreview).join("")}
        <div class="file-list">${request.changes.map((change) => renderFileRow(request.id, change)).join("")}</div>
        <div class="approval-actions">
          <button class="primary" data-decision="accept" type="button">Apply</button>
          <button data-decision="acceptForSession" type="button">Always this session</button>
          <button data-decision="decline" type="button">Skip</button>
          <button class="ghost" data-decision="cancel" type="button">Stop</button>
        </div>`,
      );
    }

    case "permissions":
      return card(
        "permissions",
        `${head(`Grant ${escapeHtml(request.summary)}?`, request.reason)}
        <div class="approval-cwd">in ${escapeHtml(request.cwd)}</div>
        <div class="approval-actions">
          <button class="primary" data-decision="accept" type="button">Grant</button>
          <button data-decision="decline" type="button">Deny</button>
        </div>`,
      );

    case "elicitation":
      return card(
        "elicitation",
        `${head(`${escapeHtml(request.server)} needs your input`, request.message)}
        ${request.url ? `<a class="approval-link" href="${escapeHtml(request.url)}">${escapeHtml(request.url)}</a>` : ""}
        <div class="approval-actions">
          <button class="primary" data-decision="accept" type="button">Continue</button>
          <button data-decision="decline" type="button">Decline</button>
        </div>`,
      );

    case "userInput":
      return card(
        "userInput",
        `${head(escapeHtml(request.question), null)}
        <div class="approval-actions">
          ${request.options
            .map((option) => `<button data-value="${escapeHtml(option.value)}" type="button">${escapeHtml(option.label)}</button>`)
            .join("")}
        </div>
        ${
          request.allowFreeform
            ? `<div class="approval-freeform">
                 <input type="text" class="approval-input" placeholder="Type an answer…" dir="auto" />
                 <button class="primary" data-freeform="1" type="button">Reply</button>
               </div>`
            : ""
        }`,
      );
  }
}

export function commandStatusLabel(entry: Pick<CommandEntry, "status" | "exitCode" | "durationMs">): string {
  if (entry.status === "running") {
    return "running";
  }
  if (entry.status === "aborted") {
    return "stopped";
  }
  if (entry.exitCode) {
    return `exit ${whole(entry.exitCode)}`;
  }
  // A command the engine timed at 0ms reads as broken; say nothing instead.
  return entry.durationMs ? formatDuration(entry.durationMs) : "";
}

function patchStatusLabel(status: string): string {
  switch (status) {
    case "pending":
      return "waiting";
    case "applied":
      return "applied";
    case "aborted":
      return "skipped";
    default:
      return "failed";
  }
}

export function formatDuration(value: number): string {
  const ms = whole(value);
  if (ms < 1000) {
    return `${ms}ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

/** Terminal output can be enormous; only the tail is interesting while scanning. */
function tailLines(text: string, max: number): string {
  const lines = text.split("\n");
  if (lines.length <= max) {
    return text;
  }
  return `… ${lines.length - max} earlier lines hidden\n${lines.slice(-max).join("\n")}`;
}

export function timeAgo(at: number, now = Date.now()): string {
  at = whole(at);
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  return days < 30 ? `${days}d ago` : new Date(at).toLocaleDateString();
}
