import type {
  ActiveEditorInfo,
  ApprovalAnswer,
  ChatEntry,
  ChatMode,
  ContextAttachment,
  FileChangeSummary,
  FileSuggestion,
  HostMessage,
  ModelCatalog,
  ProviderTab,
  ModelChoice,
  ModelPrice,
  PermissionLevel,
  RoundTableEntry,
  RoundTableMode,
  RoundTableOption,
  SessionHeader,
  SessionState,
  SetupOption,
  SlashCommand,
  ThreadRunStatus,
  ThreadSummary,
  PlanStep,
  TurnStatsEntry,
  UsageMark,
  VoiceView,
  WebviewMessage,
} from "@ditfa-ide/contract";
import { modeWrites, motionProblem } from "@ditfa-ide/contract";
import { MAX_ROUNDTABLE_PARTICIPANTS } from "@ditfa-ide/contract/settings";
import { brandForModel, brandSvg, modelBadge, providerBadge } from "./brands";
import {
  activitySummary,
  commandOutputHtml,
  commandStatusLabel,
  diffStat,
  formatDuration,
  isActivity,
  renderActivityHead,
  renderApproval,
  renderEntry,
  renderPlanList,
  spinner,
  sumChanges,
  timeAgo,
  type RenderContext,
  type TurnCardInfo,
} from "./entries";
import { metaParts, priceFor, spentBetween } from "./pricing";
import { icons, sparkle } from "./icons";
import { escapeHtml, formatTokens, renderMarkdown, token, whole } from "./markdown";
import { markSvg } from "./mark";
import { createVoiceIo } from "./voice";
import { RoundTableCard, seatColor, seatInitials } from "./roundtableView";
import { joinDictation } from "@ditfa-ide/core/voice/dictationText";
import { QuestionCards } from "./questions";

/** The context card comes up on its own at this share of the window: about 400K-425K of a 475K-500K window. */
const COMPACT_NUDGE_PERCENT = 85;

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewMessage): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
};

interface Draft {
  text: string;
  attachments: ContextAttachment[];
}

type Popover =
  | { kind: "files"; items: FileSuggestion[]; index: number }
  | { kind: "slash"; items: SlashCommand[]; index: number }
  | { kind: "modes"; index: number }
  | {
      kind: "models";
      catalog: ModelCatalog | null;
      index: number;
      filter: string;
      /** The provider tab that is open; null until the first catalog says which one is active. */
      provider: string | null;
      /** The last tabs seen, so the strip stays put while another tab loads. */
      tabs: ProviderTab[];
    }
  | { kind: "attach" }
  | { kind: "advisor"; options: RoundTableOption[] | null; error: string | null }
  | {
      kind: "roundtable";
      options: RoundTableOption[] | null;
      selected: string[];
      mode: RoundTableMode;
      error: string | null;
      /** Why the table cannot start: the request's problem, or the host's refusal. */
      note: string | null;
      /** The request as typed in the sheet. Written into the field after each render, never into markup. */
      motion: string;
      /** The composer text the request started from, so a started table can clear it. */
      prefill: string;
      filter: string;
      /** The start sent and not yet answered. */
      pending: string | null;
    };

const CHAT_MODES: { id: ChatMode; label: string; detail: string; icon: string }[] = [
  { id: "auto", label: "Auto", detail: "Decides for each message: answers, or plans the work, does it and checks it.", icon: icons.sparkles },
  { id: "chat", label: "Chat", detail: "Answers and explains. Read-only.", icon: icons.chat },
  { id: "plan", label: "Plan", detail: "Explores and writes a plan you can save or carry out. Read-only.", icon: icons.plan },
  { id: "agent", label: "Agent", detail: "Does the work: edits files and runs commands.", icon: icons.agent },
];

const PERMISSIONS: { id: PermissionLevel; label: string; detail: string; icon: string }[] = [
  { id: "ask", label: "Ask first", detail: "Asks before every edit and command.", icon: icons.shield },
  { id: "auto", label: "Auto", detail: "Works inside this workspace; asks to step outside it.", icon: icons.bolt },
  { id: "full", label: "Full access", detail: "No sandbox and no questions. Disposable machines only.", icon: icons.warn },
];

/** Rows of the mode menu, in order: the three modes, then (in Agent mode) the three permission levels. */
type ModeRow = { kind: "mode"; id: ChatMode } | { kind: "permission"; id: PermissionLevel };

const STARTERS = [
  "Explain how this project is structured",
  "Find the most likely bug in this codebase",
  "Write tests for the code I have open",
];

const IMAGE_LIMIT_BYTES = 8_000_000;

const vscode = acquireVsCodeApi();

const state: SessionState = {
  header: {
    connection: "starting",
    connectionError: null,
    install: null,
    threadId: null,
    threadName: null,
    cwd: null,
    workspaceOpen: true,
    provider: null,
    providerLabel: null,
    model: null,
    reasoningEffort: null,
    chatMode: "auto",
    permission: "auto",
    accountLabel: null,
    planLabel: null,
    usagePercent: null,
    needsSetup: false,
    ditfa: {
      signedIn: false,
      signInStep: "idle",
      signInError: null,
      name: null,
      email: null,
      avatarUrl: null,
      plan: null,
      planLabel: null,
      modelsIncluded: null,
      usageLeft: null,
      upgrade: null,
    },
    modelCapabilities: null,
    modelLabel: null,
    voice: {
      dictation: false,
      conversation: false,
      reason: null,
      upgradeUrl: null,
      backend: null,
      dictationBackend: null,
      local: { state: "missing", model: null, step: null, percent: null, error: null, canInstall: false, installHint: null, recorderProblem: null },
    },
    advisor: null,
    advisorAvailable: true,
  },
  entries: [],
  plan: [],
  planExplanation: null,
  tokenUsage: null,
  turnActive: false,
  approvals: [],
  showReasoning: true,
  activityMeta: { time: true, tokens: false, cost: false, prices: {} },
  queue: [],
  queuePaused: false,
};

let voice: VoiceView = {
  active: false,
  mode: null,
  phase: "idle",
  level: 0,
  transcript: "",
  answer: "",
  muted: false,
  backend: null,
  error: null,
  source: null,
};
let editing: string | null = null;

/** Rendered rows, so a delta touches one row instead of the transcript. */
const entryNodes = new Map<string, HTMLElement>();
/** Live round-table cards: built once, then patched on every update. */
const roundTables = new Map<string, RoundTableCard>();
let tableTimer = 0;
/** Whether the composer's button currently stops a table. */
let tableRunning = false;
let tableMode: RoundTableMode = "review";
/** A start sheet closed while its start was in flight: it opens again if the host refuses. */
let parkedSheet: Extract<Popover, { kind: "roundtable" }> | null = null;
const entriesById = new Map<string, ChatEntry>();
const expanded = new Set<string>();
/** Activity groups the user opened or folded by hand, by the id of their first row. */
const groupOpen = new Map<string, boolean>();
const codeBlocks = new Map<string, string[]>();

const saved = safeState();
let attachments: ContextAttachment[] = saved.attachments;
let activeEditor: ActiveEditorInfo | null = null;
let includeActiveFile = true;
let pendingSkill: { name: string; path: string } | null = null;
let slashCommands: SlashCommand[] = [];
let setupOptions: SetupOption[] = [];
let suggestionToken = 0;
let popover: Popover | null = null;
let threads: ThreadSummary[] | null = null;
let historyOpen = false;
/** How each conversation is doing, pushed by the extension whenever one starts, needs the user or finishes. */
let runStatuses: Record<string, ThreadRunStatus> = {};
let historySearchTimer = 0;
let confirmingDelete: string | null = null;
let promptCursor = -1;
let planOpen = true;
let turnStartedAt = 0;
let workingTimer = 0;
let lastGate = "";
/** Onboarding: the welcome page, or choosing an API key or a local model. */
let onboardStep: "welcome" | "connect" = "welcome";
let connectKind: "apiKey" | "local" = "apiKey";
/** The setup row whose inline form is open: a provider's key, Ditfa's own key ("ditfa:key"), or a local server's help. */
let setupForm: string | null = null;
/** What is typed in the open key or code field. Written into the input after each render, never into markup. */
let gateDraft = "";
let gateError: string | null = null;
/** The waiting screen's paste field is open. */
let pasteOpen = false;
/** A sign-in code: base64url of 32 bytes. */
const SIGN_IN_CODE = /^[A-Za-z0-9_-]{43}$/;

const root = document.getElementById("root") as HTMLDivElement;
root.innerHTML = `
  <header class="topbar" id="topbar"></header>
  <main class="scroll" id="scroll">
    <div class="transcript" id="transcript"></div>
    <div class="tasks" id="plan" hidden></div>
    <div class="working" id="working" hidden></div>
    <div class="approvals" id="approvals"></div>
    <div class="sr-only" id="announcer" role="status" aria-live="polite" aria-atomic="true"></div>
  </main>
  <div class="panel-drop" id="panel-drop" aria-hidden="true">
    <div class="panel-drop-card">
      <span class="panel-drop-icon">${icons.upload}</span>
      <strong>Drop to attach</strong>
      <span>Images go to the model as pictures; other files are attached by path.</span>
      <small>From the Explorer or an editor tab, hold Shift while you drop.</small>
    </div>
  </div>
  <button class="jump" id="jump" type="button" hidden>${icons.chevron}<span>Latest</span></button>
  <footer class="footer" id="footer">
    <div class="popover" id="popover" hidden></div>
    <div class="changes" id="changes" hidden></div>
    <div class="banner" id="banner" hidden></div>
    <div class="queue" id="queue" hidden></div>
    <div class="questions" id="questions" hidden></div>
    <div class="context-card" id="context-card" role="dialog" aria-label="Context" hidden></div>
    <div class="composer" id="composer-box">
      <div class="drop-hint" aria-hidden="true">${icons.eyeSmall}<span>Drop images or files to attach</span><small>From the Explorer or an editor tab, hold Shift while you drop</small></div>
      <div class="chips-row" id="attachments"></div>
      <textarea id="composer" rows="1" dir="auto" placeholder="Ask Ditfa to build, explain, or fix something"></textarea>
      <div class="voice-bar" id="voice-bar" hidden></div>
      <div class="toolbar" id="toolbar">
        <button class="tool icon-only" id="attach" type="button" aria-label="Add files, commands and tools" aria-haspopup="menu">${icons.sliders}</button>
        <span class="spacer"></span>
        <button class="tool model" id="model-button" type="button" aria-haspopup="menu"></button>
        <button class="tool icon-only" id="dictate" type="button" aria-label="Dictate">${icons.mic}</button>
        <button class="round send" id="send" type="button" title="Send">${icons.send}</button>
      </div>
      <div class="composer-hint" id="composer-hint" hidden></div>
      <div class="composer-hint" id="drop-note" role="status" hidden></div>
    </div>
  </footer>
  <section class="gate" id="gate" hidden></section>
  <section class="voice-mode" id="voice-mode" role="dialog" aria-modal="true" aria-label="Voice mode" hidden></section>
  <section class="history" id="history" hidden></section>
`;

const composer = document.getElementById("composer") as HTMLTextAreaElement;
const voiceIo = createVoiceIo({
  post: (message) => vscode.postMessage(message),
});
const scroll = document.getElementById("scroll") as HTMLElement;
const transcript = document.getElementById("transcript") as HTMLElement;
const questionCards = new QuestionCards(document.getElementById("questions") as HTMLElement, (answer) =>
  vscode.postMessage({ type: "approval", answer }),
);

composer.value = saved.text;
autoGrow();
wireEvents();
renderAll();

window.addEventListener("message", (event: MessageEvent<HostMessage>) => handleMessage(event.data));
window.addEventListener("error", (event) =>
  vscode.postMessage({ type: "webviewError", message: event.message }),
);
window.addEventListener("unhandledrejection", (event) =>
  vscode.postMessage({ type: "webviewError", message: String(event.reason) }),
);

vscode.postMessage({ type: "ready" });

function safeState(): Draft {
  const stored = vscode.getState<Partial<Draft>>();
  return { text: stored?.text ?? "", attachments: stored?.attachments ?? [] };
}

function saveDraft(): void {
  // Pasted images would bloat the saved state; they stay in memory only.
  vscode.setState<Draft>({
    text: composer.value,
    attachments: attachments.filter((item) => item.kind !== "image"),
  });
}

function handleMessage(message: HostMessage): void {
  switch (message.type) {
    case "state":
      Object.assign(state, message.state);
      renderAll();
      break;
    case "entryUpsert":
      upsertEntry(message.entry);
      break;
    case "entryRemove":
      removeEntry(message.id);
      break;
    case "header": {
      const couldRead = state.header.voice.conversation;
      state.header = message.header;
      // A voice was set up or went away (signed in or out): show or hide the speaker under the answers.
      if (couldRead !== state.header.voice.conversation) rerenderAnswers();
      renderHeader();
      renderGate();
      renderToolbar();
      if (voiceSetup !== null || dictationSetupOpen) renderVoice();
      renderBanner();
      renderEmpty();
      break;
    }
    case "plan":
      announcePlan(state.plan, message.plan);
      state.plan = message.plan;
      state.planExplanation = message.explanation;
      renderPlan();
      refreshTurnCards();
      break;
    case "tokenUsage":
      state.tokenUsage = message.usage;
      renderToolbar();
      if (contextCard) renderContextCard();
      maybeNudgeContext();
      break;
    case "activityMeta":
      state.activityMeta = message.meta;
      refreshGroups();
      refreshTurnCards();
      break;
    case "turnActive":
      setTurnActive(message.active);
      break;
    case "approvals":
      state.approvals = message.approvals;
      renderApprovals();
      break;
    case "composerInsert":
      if (message.dictation) {
        insertDictated(message.text);
      } else {
        insertText(message.text);
      }
      break;
    case "composerSet":
      composer.value = message.text;
      autoGrow();
      saveDraft();
      composer.focus();
      break;
    case "composerAttach":
      addAttachment(message.attachment);
      break;
    case "focusComposer":
      composer.focus();
      break;
    case "fileSuggestions":
      // Only the latest search may open the list, and never over another menu (models, the sliders menu).
      if (message.token === String(suggestionToken) && (popover === null || popover.kind === "files")) {
        popover = message.results.length > 0 ? { kind: "files", items: message.results, index: 0 } : null;
        renderPopover();
      }
      break;
    case "threads":
      threads = message.threads;
      renderHistory();
      break;
    case "threadStatus":
      runStatuses = message.statuses;
      if (threads) threads = threads.map((thread) => ({ ...thread, status: runStatuses[thread.id] }));
      renderHistory();
      renderHistoryBadge();
      break;
    case "models":
      // A catalog for another tab than the open one (a late answer) is dropped.
      if (popover?.kind === "models" && (popover.provider === null || popover.provider === message.catalog.provider)) {
        popover.catalog = message.catalog;
        popover.provider = message.catalog.provider;
        popover.tabs = message.catalog.providers;
        if (setupForm === null && message.catalog.provider) {
          setupForm = message.catalog.provider;
        }
        renderPopover();
      }
      break;
    case "setupOptions":
      setupOptions = message.options;
      lastGate = "";
      renderGate();
      break;
    case "slashCommands":
      slashCommands = message.commands;
      break;
    case "activeEditor":
      activeEditor = message.editor;
      renderAttachments();
      break;
    case "queue":
      state.queue = message.queue;
      state.queuePaused = message.paused;
      renderQueue();
      renderToolbar();
      break;
    case "voice": {
      const was = voice;
      voice = message.voice;
      trackDictation(was);
      renderVoice();
      break;
    }
    case "voiceCapture":
      if (message.capture) {
        void voiceIo.startCapture();
      } else {
        voiceIo.stopCapture();
      }
      break;
    case "voicePlayback":
      voiceIo.play(message.id, message.pcm16, message.sampleRate);
      break;
    case "voicePlaybackFile":
      void voiceIo.playFile(message.data);
      break;
    case "readAloudAudio": {
      const run = reading;
      if (!run || run.entryId !== message.entryId) break;
      run.queued += 1;
      if (run.status !== "playing") {
        run.status = "playing";
        rerenderEntry(run.entryId);
      }
      const played = () => {
        if (reading !== run) return;
        run.queued -= 1;
        finishReading(run);
      };
      void voiceIo.playFile(message.data, played).then((queued) => {
        if (!queued) played();
      });
      break;
    }
    case "readAloudEnd":
    case "readAloudFailed":
      // On a failure the pieces already queued still play; the host has said what went wrong.
      if (reading?.entryId === message.entryId) {
        reading.sent = true;
        finishReading(reading);
      }
      break;
    case "voicePlaybackStop":
      voiceIo.stopPlayback();
      break;
    case "chime":
      voiceIo.chime();
      break;
    case "advisorOptions":
      if (popover?.kind === "advisor") {
        popover.options = message.options;
        popover.error = message.error;
        renderPopover();
      }
      break;
    case "openAdvisor":
      openAdvisor();
      break;
    case "roundTableOptions":
      if (popover?.kind === "roundtable") {
        popover.options = message.options;
        popover.selected = message.suggested.slice(0, MAX_ROUNDTABLE_PARTICIPANTS);
        popover.error = message.error;
        renderPopover();
      }
      break;
    case "roundTableStarted": {
      const sheet = sheetWaitingFor(message.requestId);
      if (sheet) {
        // The request came from the composer: it now lives in the card.
        if (sheet.prefill.trim() && composer.value.trim() === sheet.prefill.trim()) {
          composer.value = "";
          autoGrow();
          saveDraft();
          renderToolbar();
        }
        sheet.pending = null;
        parkedSheet = null;
        if (popover === sheet) closePopover();
        scrollToBottom();
        updateJump();
      }
      break;
    }
    case "roundTableRejected": {
      const sheet = sheetWaitingFor(message.requestId);
      if (sheet) {
        // Nothing typed is lost: the sheet opens again with the request and says why.
        sheet.pending = null;
        sheet.note = message.reason;
        parkedSheet = null;
        popover = sheet;
        renderPopover();
      }
      break;
    }
  }
}

function renderAll(): void {
  renderHeader();
  renderGate();
  renderTranscript();
  renderPlan();
  renderApprovals();
  renderAttachments();
  renderToolbar();
  renderChanges();
  renderWorking();
  renderBanner();
  renderQueue();
  renderVoice();
}

function renderHeader(): void {
  const host = document.getElementById("topbar") as HTMLElement;
  const title = state.header.threadName ?? firstUserText() ?? "New conversation";
  host.innerHTML = `
    <span class="topbar-mark">${markSvg("none")}</span>
    <button class="thread-title" type="button" data-open-history title="Conversations">
      <span>${escapeHtml(title)}</span>${icons.chevron}
    </button>
    <button class="tool" type="button" data-new-thread title="New conversation">${icons.plus}</button>
    <button class="tool history-button" type="button" data-open-history title="Conversations">${icons.history}<span class="history-badge" id="history-badge" hidden></span></button>
    ${accountChip()}
  `;
  renderHistoryBadge();
}

function initials(name: string | null, email: string | null): string {
  const source = (name || email || "?").trim();
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}` : source.slice(0, 2);
  return letters.toUpperCase();
}

/** Who is signed in and on which plan; opens the profile. Signed out, it is the way in. */
function accountChip(): string {
  const ditfa = state.header.ditfa;
  if (!ditfa.signedIn) {
    return `<button class="account-chip signed-out" type="button" data-sign-in title="Sign in to Ditfa" aria-label="Sign in to Ditfa">${icons.user}<span>Sign in</span></button>`;
  }
  const left = ditfa.usageLeft !== null ? `${ditfa.usageLeft}% of your plan's usage left` : "";
  const title = [ditfa.email ?? ditfa.name, ditfa.planLabel ? `${ditfa.planLabel} plan` : null, left].filter(Boolean).join(" · ");
  return `<button class="account-chip" type="button" data-open-profile title="${escapeHtml(title)}">
      <span class="avatar">${escapeHtml(initials(ditfa.name, ditfa.email))}</span>
      ${ditfa.planLabel ? `<span class="plan-badge plan-${token(ditfa.plan ?? "free")}">${escapeHtml(ditfa.planLabel)}</span>` : ""}
    </button>`;
}

function firstUserText(): string | null {
  const first = state.entries.find((entry) => entry.kind === "user");
  return first?.kind === "user" ? first.text.split("\n")[0]?.slice(0, 60) ?? null : null;
}

/** Everything that stands between the user and a working chat. */
function renderGate(): void {
  const host = document.getElementById("gate") as HTMLElement;
  const { connection, connectionError, install, needsSetup, ditfa } = state.header;
  const key = `${connection}|${connectionError ?? ""}|${needsSetup}|${install?.stage ?? ""}|${ditfa.signInStep}|${ditfa.signedIn}|${ditfa.signInError ?? ""}|${setupForm ?? ""}|${pasteOpen}|${gateError ?? ""}|${onboardStep}|${connectKind}|${setupOptions.length}`;

  // While the engine starts, the chat stays on screen (send waits for it): no opening or "starting" screen.
  const show = connection === "ready" ? needsSetup : connection !== "starting";
  host.hidden = !show;
  document.getElementById("footer")?.classList.toggle("gated", show);
  if (!show) {
    lastGate = "";
    return;
  }

  if (key === lastGate && install) {
    // Keep the mark's animation and only move the bar.
    const bar = host.querySelector<HTMLElement>(".progress-fill");
    if (bar) {
      bar.style.width = `${whole(install.percent, 100)}%`;
    }
    const label = host.querySelector(".progress-label");
    if (label) {
      label.textContent = installLabel();
    }
    return;
  }
  if (key === lastGate) {
    return;
  }
  lastGate = key;

  const lines = "";
  switch (connection) {
    case "missingBinary":
      host.innerHTML = `${lines}<div class="gate-body">
        ${markSvg("assemble", "gate-mark")}
        <h1>One step to go</h1>
        <p>Ditfa Code runs on a small engine on this machine. It is downloaded once from GitHub and checked against its published checksum.</p>
        <button class="primary large" type="button" data-install>Install the engine</button>
        <button class="link" type="button" data-locate>I already have ditfa installed</button>
      </div>`;
      break;
    case "installing":
      host.innerHTML = `${lines}<div class="gate-body">
        ${markSvg("ripple", "gate-mark")}
        <h1>Setting up</h1>
        <div class="progress"><div class="progress-fill" style="width:${whole(install?.percent, 100)}%"></div></div>
        <p class="progress-label">${installLabel()}</p>
      </div>`;
      break;
    case "unavailable":
      host.innerHTML = `${lines}<div class="gate-body">
        ${markSvg("none", "gate-mark")}
        <h1>The engine could not start</h1>
        <pre class="gate-error">${escapeHtml(connectionError ?? "Unknown error")}</pre>
        <button class="primary large" type="button" data-retry>Try again</button>
        <button class="link" type="button" data-doctor>Run diagnostics</button>
        <button class="link" type="button" data-logs>Show logs</button>
      </div>`;
      break;
    case "ready":
      if (ditfa.signInStep !== "idle") {
        host.innerHTML = `${lines}<div class="gate-body setup">${markSvg("ripple", "gate-mark")}
          <h1>${ditfa.signInStep === "exchanging" ? "Signing you in…" : "Continue in your browser"}</h1>
          <p>Sign in on the page that opened, with Google, a passkey or your password. Ditfa Code finishes on its own when you are done.</p>
          ${ditfa.signInStep === "waiting" ? `<div class="wait-actions">
            <button class="primary large" type="button" data-sign-in>Open the sign-in page again</button>
            ${pasteOpen ? inlineField({
              field: "code",
              placeholder: "Paste the code from the sign-in page",
              label: "Sign-in code",
              submit: "Continue",
              note: "The code is on the sign-in page in your browser. It works once and expires in 2 minutes.",
            }) : `<button class="link" type="button" data-paste-code>The editor did not open? Paste the sign-in code</button>`}
            <button class="link" type="button" data-cancel-sign-in>Cancel</button>
          </div>` : `<p class="gate-note">${sparkle("Signing in", 16)}</p>`}
        </div>`;
        restoreGateDraft(host);
        break;
      }
      host.innerHTML = onboardStep === "welcome" ? welcomeScreen() : connectScreen();
      restoreGateDraft(host);
      break;
  }
}

/** A key or code field inside the setup screen, with its submit button and a note under it. */
function inlineField(options: { field: "key" | "code"; placeholder: string; label: string; submit: string; note: string; link?: string }): string {
  return `<div class="gate-form" data-gate-form="${options.field}">
    <div class="gate-form-row">
      <input class="gate-input" type="${options.field === "key" ? "password" : "text"}" data-gate-input="${options.field}"
        autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="${escapeHtml(options.placeholder)}" aria-label="${escapeHtml(options.label)}" />
      <button class="primary" type="button" data-gate-submit="${options.field}">${escapeHtml(options.submit)}</button>
    </div>
    ${gateError ? `<p class="gate-form-error" role="alert">${escapeHtml(gateError)}</p>` : ""}
    <p class="gate-form-note">${escapeHtml(options.note)}${options.link ? ` <a href="${escapeHtml(options.link)}">Create a key</a>` : ""}</p>
  </div>`;
}

/** Re-rendering the gate replaces the input: put back what was typed, and the caret. */
function restoreGateDraft(host: HTMLElement): void {
  const input = host.querySelector<HTMLInputElement>("[data-gate-input]");
  if (input) {
    input.value = gateDraft;
    input.focus();
  }
}

/** Where to create a key for each provider the setup screen lists. */
const KEY_PAGES: Record<string, string> = {
  "ditfa:key": "https://chat.ditfa.com/api-keys",
  openai: "https://platform.openai.com/api-keys",
  anthropic: "https://console.anthropic.com/settings/keys",
  gemini: "https://aistudio.google.com/apikey",
  openrouter: "https://openrouter.ai/keys",
  deepseek: "https://platform.deepseek.com/api_keys",
};

/** How to start each local model server, for the inline help under it. */
const LOCAL_HELP: Record<string, { start: string; download: string }> = {
  ollama: { start: "ollama serve", download: "https://ollama.com/download" },
  lmstudio: { start: "lms server start", download: "https://lmstudio.ai" },
};

function openSetupForm(id: string | null): void {
  setupForm = id;
  gateDraft = "";
  gateError = null;
  lastGate = "";
  renderGate();
  if (popover?.kind === "models") {
    renderPopover();
  }
}

/** The gate and the model menu share the key and code forms; after a change, both show it. */
function rerenderForms(): void {
  lastGate = "";
  renderGate();
  if (popover?.kind === "models") {
    renderPopover();
  }
}

function submitGateField(field: string): void {
  const value = gateDraft.trim();
  if (field === "code") {
    if (!SIGN_IN_CODE.test(value)) {
      gateError = value ? "That does not look like a sign-in code." : "Paste the code first.";
      rerenderForms();
      return;
    }
    vscode.postMessage({ type: "pasteSignInCode", code: value });
  } else {
    if (!setupForm || value.length < 8 || /\s/.test(value)) {
      gateError = value ? "That does not look like an API key." : "Paste the key first.";
      rerenderForms();
      return;
    }
    vscode.postMessage({ type: "setupProvider", id: setupForm, key: value });
    if (popover?.kind === "models") {
      // The host answers with this provider's models once the key is saved.
      popover.catalog = null;
    }
  }
  gateDraft = "";
  gateError = null;
  pasteOpen = false;
  setupForm = popover?.kind === "models" ? popover.provider : null;
  rerenderForms();
}

/** Onboarding, page one: what Ditfa Code is, and the one button most people need. */
function welcomeScreen(): string {
  const error = state.header.ditfa.signInError;
  const feature = (icon: string, title: string, detail: string) =>
    `<li><span class="ob-feature-icon">${icon}</span><span><strong>${escapeHtml(title)}</strong><small>${escapeHtml(detail)}</small></span></li>`;
  return `<div class="ob ob-welcome">
    <div class="ob-hero">
      ${markSvg("none", "ob-mark")}
      <h1>Welcome to Ditfa Code</h1>
      <p>The coding agent that reads, edits and runs your project, and shows you every change before it lands.</p>
    </div>
    <ul class="ob-features">
      ${feature(icons.sparkles, "Every top model in one place", "Your Ditfa plan, your own keys, or models on this computer")}
      ${feature(icons.undo, "Nothing lands unseen", "Review each change, keep it or undo it, even without Git")}
      ${feature(icons.table, "Talk, dictate, or ask a round table", "Voice, offline dictation, and several models on one task")}
    </ul>
    ${error ? `<p class="ob-error" role="alert">${icons.warn}<span>${escapeHtml(error)}</span></p>` : ""}
    <div class="ob-actions">
      <button class="primary large ob-cta" type="button" data-setup="ditfa">${icons.sparkles}<span>Sign in with Ditfa</span></button>
      <button class="ob-secondary" type="button" data-ob-step="connect">Use my own API key or a local model</button>
    </div>
    <p class="ob-legal">Free plan available. Keys stay in your system keychain.</p>
  </div>`;
}

/** Onboarding, page two: an API key or a model server on this computer, set up right here. */
function connectScreen(): string {
  const keys = setupOptions.filter((option) => option.kind === "apiKey");
  const local = setupOptions.filter((option) => option.kind === "local");
  const tabs = `<div class="ob-tabs" role="tablist">
    <button class="ob-tab${connectKind === "apiKey" ? " on" : ""}" type="button" role="tab" aria-selected="${connectKind === "apiKey"}" data-ob-kind="apiKey">${icons.key}<span>API key</span></button>
    <button class="ob-tab${connectKind === "local" ? " on" : ""}" type="button" role="tab" aria-selected="${connectKind === "local"}" data-ob-kind="local">${icons.cpu}<span>On this computer</span></button>
  </div>`;
  const pill = (option: SetupOption) =>
    `<button class="ob-provider${setupForm === option.id ? " on" : ""}" type="button" data-setup-form="${escapeHtml(option.id)}" aria-pressed="${setupForm === option.id}">
      <span class="ob-provider-dot${option.ready ? " ready" : ""}" aria-hidden="true"></span>${escapeHtml(option.label)}</button>`;
  let body: string;
  if (setupOptions.length === 0) {
    body = `<p class="gate-note">${sparkle("Looking", 14)} Looking for what is available…</p>`;
  } else if (connectKind === "apiKey") {
    if (setupForm === null && keys[0]) {
      // The first provider is chosen until the user picks another, so its form can be submitted.
      setupForm = keys[0].id;
    }
    const chosen = keys.find((option) => option.id === setupForm) ?? (setupForm === "ditfa:key" ? null : keys[0]);
    const form =
      setupForm === "ditfa:key"
        ? inlineField({ field: "key", placeholder: "Paste your Ditfa API key (dt-…)", label: "Ditfa API key", submit: "Connect", note: "Kept in your system keychain.", link: KEY_PAGES["ditfa:key"] })
        : chosen
          ? inlineField({
              field: "key",
              placeholder: `Paste your ${chosen.label} API key`,
              label: `${chosen.label} API key`,
              submit: "Connect",
              note: "Kept in your system keychain, never in settings files.",
              ...(KEY_PAGES[chosen.id] ? { link: KEY_PAGES[chosen.id] } : {}),
            })
          : "";
    body = `<div class="ob-providers">${keys.map(pill).join("")}</div>${form}
      <button class="link ob-small" type="button" data-setup-form="ditfa:key">I have a Ditfa API key</button>`;
  } else {
    body = `<div class="ob-locals">${local
      .map(
        (option) => `<div class="ob-local">
          <span class="ob-local-icon">${icons.cpu}</span>
          <span class="ob-local-text"><strong>${escapeHtml(option.label)}</strong><small class="${option.ready ? "ok" : ""}">${escapeHtml(option.ready ? "Running" : "Not running")}</small></span>
          ${option.ready ? `<button class="primary small" type="button" data-setup="${escapeHtml(option.id)}">Use</button>` : `<button class="ghost-button" type="button" data-setup-form="${escapeHtml(option.id)}">How to start</button>`}
        </div>${setupForm === option.id && !option.ready ? localHelp(option) : ""}`,
      )
      .join("")}</div>`;
  }
  return `<div class="ob ob-connect">
    <button class="ob-back" type="button" data-ob-step="welcome">${icons.chevron}<span>Back</span></button>
    <h1>Connect a model</h1>
    <p class="ob-lead">Bring a key from a provider you already use, or run models on this computer.</p>
    ${tabs}
    <div class="ob-panel">${body}</div>
  </div>`;
}

function localHelp(option: SetupOption): string {
  const help = LOCAL_HELP[option.id];
  return `<div class="gate-form">
    <p class="gate-form-note">${escapeHtml(option.label)} is not running on this machine.${help ? ` Start it in a terminal, then check again:` : ""}</p>
    ${help ? `<code class="gate-command">${escapeHtml(help.start)}</code>` : ""}
    <div class="gate-form-row">
      <button class="primary" type="button" data-setup-refresh>Check again</button>
      ${help ? `<a class="link" href="${escapeHtml(help.download)}">Download ${escapeHtml(option.label)}</a>` : ""}
    </div>
  </div>`;
}

function installLabel(): string {
  const install = state.header.install;
  switch (install?.stage) {
    case "verify":
      return "Checking the download";
    case "unpack":
      return "Unpacking";
    default:
      return install?.percent !== null && install?.percent !== undefined
        ? `Downloading ${whole(install.percent)}%`
        : "Downloading";
  }
}

function renderContext(): RenderContext {
  return {
    expanded,
    showReasoning: state.showReasoning,
    codeBlocks,
    turnActive: state.turnActive,
    editing,
    turnCard,
    rewindAsk,
    infoOpen,
    readAloud: {
      available: state.header.voice.conversation,
      entryId: reading?.entryId ?? null,
      status: reading?.status ?? null,
    },
  };
}

/** The Done card asking to go back (its turn id), and the answers whose time details are open. */
let rewindAsk: string | null = null;
const infoOpen = new Set<string>();

/** Re-renders the turn card of `turnId` (and the previously asking one). */
function rerenderTurnCards(...turnIds: (string | null)[]): void {
  for (const entry of entriesById.values()) {
    if (entry.kind === "turnStats" && entry.turnId && turnIds.includes(entry.turnId)) rerenderEntry(entry.id);
  }
}

/** Read aloud: the answer being read, how many of its pieces are queued to play, and whether all were sent. */
let reading: { entryId: string; status: "loading" | "playing"; queued: number; sent: boolean } | null = null;

function startReading(entryId: string): void {
  // Dictation and voice mode have the microphone and the speaker: reading waits until they end.
  if (voice.active) return;
  stopReading();
  // Inside the click, so the panel may play audio.
  voiceIo.unlock();
  reading = { entryId, status: "loading", queued: 0, sent: false };
  rerenderEntry(entryId);
  vscode.postMessage({ type: "readAloud", entryId });
}

function stopReading(): void {
  const run = reading;
  if (!run) return;
  reading = null;
  voiceIo.stopPlayback();
  vscode.postMessage({ type: "stopReadAloud" });
  rerenderEntry(run.entryId);
}

function finishReading(run: NonNullable<typeof reading>): void {
  if (reading !== run || !run.sent || run.queued > 0) return;
  reading = null;
  rerenderEntry(run.entryId);
}

/** Every finished answer again, for its row of buttons. */
function rerenderAnswers(): void {
  for (const entry of state.entries) if (entry.kind === "assistant") rerenderEntry(entry.id);
}

/** The model and provider a turn ran on, for its price. */
function turnModel(turnId: string | null | undefined): { model: string | null; provider: string | null } {
  const stats = turnId ? state.entries.find((entry) => entry.kind === "turnStats" && entry.turnId === turnId) : undefined;
  return {
    model: (stats?.kind === "turnStats" ? stats.model : null) ?? state.header.model,
    provider: state.header.provider,
  };
}

function priceOf(turnId: string | null | undefined): ModelPrice | null {
  if (!state.activityMeta.cost) return null;
  const { model, provider } = turnModel(turnId);
  return priceFor(model, provider, state.activityMeta.prices);
}

function turnCard(entry: TurnStatsEntry): TurnCardInfo {
  const changes = state.entries.flatMap((candidate) =>
    candidate.kind === "fileChange" && candidate.status === "applied" && candidate.turnId === entry.turnId ? candidate.changes : [],
  );
  const totals = sumChanges(changes);
  const hidden = !shownTurn(entry);
  let latest = !hidden;
  for (let index = state.entries.length - 1; index >= 0 && !hidden; index -= 1) {
    const candidate = state.entries[index];
    if (candidate?.kind === "turnStats" && shownTurn(candidate)) {
      latest = candidate.id === entry.id;
      break;
    }
  }
  const spent: UsageMark | null = entry.spent ?? (entry.tokens ? [entry.tokens, 0, 0] : null);
  return {
    meta: metaParts(state.activityMeta, entry.durationMs, spent, entry.spent ? priceOf(entry.turnId) : null, formatDuration),
    files: new Set(changes.map((change) => change.path)).size,
    additions: totals.additions,
    deletions: totals.deletions,
    // While the next turn runs, the task list is that turn's, not this one's.
    left: latest && !state.turnActive ? state.plan.filter((step) => step.status !== "completed").length : 0,
    latest,
    hidden,
    retryable: state.entries.some((candidate) => candidate.kind === "error" && Boolean(candidate.action) && candidate.turnId === entry.turnId),
  };
}

/** Whether a turn did anything of its own: a user message, or work. A turn that only compacted the context did not. */
/**
 * A turn that finished on its own with nothing of the user's in it (a background compaction) gets no
 * card. A stopped or failed turn always keeps its card: the user's message may not have been tied to
 * the turn yet when it ended, and the card holds the Continue action.
 */
function shownTurn(entry: TurnStatsEntry): boolean {
  return (entry.status ?? "completed") !== "completed" || userTurn(entry.turnId);
}

function userTurn(turnId: string | null | undefined): boolean {
  if (!turnId) return true;
  return state.entries.some(
    (candidate) => candidate.turnId === turnId && candidate.kind !== "turnStats" && candidate.kind !== "notice",
  );
}

/** Rebuilds the finished-turn cards, which depend on the settings and on the task list. */
function refreshTurnCards(): void {
  for (const entry of state.entries) {
    if (entry.kind !== "turnStats") continue;
    const node = entryNodes.get(entry.id);
    const fresh = node ? buildEntry(entry) : null;
    if (node && fresh) {
      node.replaceWith(fresh);
      entryNodes.set(entry.id, fresh);
    }
  }
}

/** Time, tokens and cost of a folded stretch of work: from its first row to whatever came next. */
function groupMeta(entries: ChatEntry[], live: boolean): string[] {
  const first = entries[0];
  const last = entries[entries.length - 1];
  if (!first || !last || live) return [];
  const index = state.entries.findIndex((entry) => entry.id === last.id);
  const next = index >= 0 ? state.entries[index + 1] : undefined;
  // Only what came next in the same turn closes the stretch; a later turn may be hours away.
  const after = next && next.turnId === first.turnId ? next : undefined;
  let durationMs: number | null = after ? after.at - first.at : null;
  if (durationMs === null || durationMs < 0) {
    const timed = entries.reduce((sum, entry) => sum + ("durationMs" in entry && entry.durationMs ? entry.durationMs : 0), 0);
    durationMs = timed || null;
  }
  const end = after?.spentAt ?? (next ? undefined : state.tokenUsage?.mark);
  const spent = spentBetween(first.spentAt, end);
  return metaParts(state.activityMeta, durationMs, spent, priceOf(first.turnId), formatDuration);
}

function renderTranscript(): void {
  transcript.innerHTML = "";
  entryNodes.clear();
  entriesById.clear();
  const cards = new Map(roundTables);
  roundTables.clear();
  for (const entry of state.entries) {
    entriesById.set(entry.id, entry);
    // A card that is already live keeps its node, so what the user opened stays open.
    const card = entry.kind === "roundtable" ? cards.get(entry.id) : undefined;
    if (card && entry.kind === "roundtable") {
      card.update(entry);
      roundTables.set(entry.id, card);
    }
    const node = card?.node ?? buildEntry(entry);
    if (node) {
      entryNodes.set(entry.id, node);
      placeEntry(node, entry);
    }
  }
  refreshGroups();
  renderEmpty();
  scrollToBottom();
  syncTables();
}

/** The welcome screen lives inside the transcript and only exists while it is empty. */
function renderEmpty(): void {
  const existing = transcript.querySelector(".empty");
  if (state.entries.length > 0) {
    existing?.remove();
    return;
  }
  if (existing) {
    existing.toggleAttribute("data-no-folder", !state.header.workspaceOpen);
    return;
  }
  const node = document.createElement("div");
  node.className = "empty";
  node.toggleAttribute("data-no-folder", !state.header.workspaceOpen);
  node.innerHTML = `
    <div class="moving-lines" aria-hidden="true">${"<span></span>".repeat(9)}</div>
    ${markSvg("assemble", "empty-mark")}
    <h1>What are we building?</h1>
    <div class="starters">
      ${STARTERS.map((text) => `<button type="button" data-starter="${escapeHtml(text)}">${escapeHtml(text)}</button>`).join("")}
    </div>
    <p class="no-folder-note">No folder is open, so Ditfa can read but not change anything.
      <button class="link" type="button" data-open-folder>Open a folder</button></p>
    <p class="empty-hints"><kbd>@</kbd> files &nbsp;·&nbsp; <kbd>/</kbd> commands and skills</p>
  `;
  transcript.appendChild(node);
}

/**
 * A stretch of the agent's work (commands, edits, tool calls, thinking) lives in one group: a line
 * that says what happened, and the rows themselves underneath. Every row stays its own node, so
 * running output is still patched in place.
 */
function placeEntry(node: HTMLElement, entry: ChatEntry): void {
  if (!isActivity(entry)) {
    transcript.appendChild(node);
    return;
  }
  const last = transcript.lastElementChild as HTMLElement | null;
  let group = last?.classList.contains("activity") ? last : null;
  if (!group) {
    group = document.createElement("div");
    group.className = "activity";
    group.dataset.group = entry.id;
    group.innerHTML = '<div class="activity-top"></div><div class="activity-body"></div>';
    transcript.appendChild(group);
  }
  (group.lastElementChild as HTMLElement).appendChild(node);
}

function groupEntries(group: HTMLElement): ChatEntry[] {
  const found: ChatEntry[] = [];
  for (const child of Array.from((group.lastElementChild as HTMLElement).children)) {
    const entry = entriesById.get((child as HTMLElement).dataset.entryId ?? "");
    if (entry) found.push(entry);
  }
  return found;
}

/** Redraws a group's line. Open while its work runs or went wrong, folded once it is done; a click overrides both. */
function refreshGroup(group: HTMLElement | null | undefined): void {
  if (!group) return;
  const entries = groupEntries(group);
  if (entries.length === 0) {
    group.remove();
    return;
  }
  const key = group.dataset.group ?? "";
  const summary = activitySummary(entries);
  const isLast = !group.nextElementSibling;
  const live = summary.running || (state.turnActive && isLast);
  const open = groupOpen.get(key) ?? (live || summary.failed || summary.waiting);
  group.classList.toggle("open", open);
  // Output streams in many times a second: the line is rewritten only when it says something new,
  // so its spinner keeps turning and a click or focus on it is never lost.
  const head = renderActivityHead(key, summary, open, live, groupMeta(entries, live));
  const top = group.firstElementChild as HTMLElement;
  if (top.dataset.html !== head) {
    const focused = top.contains(document.activeElement);
    top.dataset.html = head;
    top.innerHTML = head;
    if (focused) top.querySelector("button")?.focus();
  }
  (group.lastElementChild as HTMLElement).hidden = !open;
  syncWorkingMotion();
}

/**
 * One thing turns at a time, where the work is. While a command or tool runs, its own spinner says so and the
 * "Working" line holds still; while the model thinks or writes, the "Working" sparkle is the only motion.
 */
function syncWorkingMotion(): void {
  const host = document.getElementById("working");
  if (!host) return;
  const busyRow = Array.from(transcript.querySelectorAll<HTMLElement>(".spinner")).some((node) => node.getClientRects().length > 0);
  host.classList.toggle("still", busyRow);
}

function refreshGroups(): void {
  for (const group of Array.from(transcript.querySelectorAll<HTMLElement>(".activity"))) {
    refreshGroup(group);
  }
}

function groupOf(node: Element | null | undefined): HTMLElement | null {
  return node?.closest<HTMLElement>(".activity") ?? null;
}

function buildEntry(entry: ChatEntry): HTMLElement | null {
  const node = document.createElement("div");
  node.className = `entry entry-${token(entry.kind)}`;
  node.dataset.entryId = entry.id;
  if (entry.kind === "roundtable") {
    roundTables.set(entry.id, mountTable(node, entry));
    return node;
  }
  const html = renderEntry(entry, renderContext());
  if (html === null) {
    return null;
  }
  node.innerHTML = html;
  return node;
}

function mountTable(node: HTMLElement, entry: RoundTableEntry): RoundTableCard {
  return new RoundTableCard(node, entry, {
    post: (message) => vscode.postMessage(message),
    codeBlocks: (id, blocks) => codeBlocks.set(id, blocks),
  });
}

/** The newest table still running, for the composer's Stop and Esc. */
function runningTable(): RoundTableCard | null {
  let latest: RoundTableCard | null = null;
  for (const card of roundTables.values()) {
    if (card.running) latest = card;
  }
  return latest;
}

/** Keeps the clocks of live cards ticking, and the composer's Stop in step with them. */
function syncTables(): void {
  const running = runningTable() !== null;
  if (running !== tableRunning) {
    tableRunning = running;
    renderToolbar();
  }
  const live = [...roundTables.values()].some((card) => card.live);
  if (live && !tableTimer) {
    tableTimer = window.setInterval(() => {
      for (const card of roundTables.values()) {
        if (card.live) card.tick();
      }
      syncTables();
    }, 1000);
  } else if (!live && tableTimer) {
    window.clearInterval(tableTimer);
    tableTimer = 0;
  }
}

function stopTable(card: RoundTableCard): void {
  card.stop();
  syncTables();
}

function upsertEntry(entry: ChatEntry): void {
  const known = entriesById.has(entry.id);
  entriesById.set(entry.id, entry);
  if (known) {
    const index = state.entries.findIndex((existing) => existing.id === entry.id);
    state.entries[index] = entry;
  } else {
    state.entries.push(entry);
    renderEmpty();
    if (entry.kind === "turnStats") announceTurnEnd(entry);
  }

  const stick = isNearBottom();
  const existingNode = entryNodes.get(entry.id);
  // The group that was last until now stops being the live one when something follows it.
  const before = transcript.lastElementChild as HTMLElement | null;

  if (existingNode && patchInPlace(existingNode, entry)) {
    // Patched without replacing the row.
    if (entry.kind === "command") refreshGroup(groupOf(existingNode));
  } else {
    const fresh = buildEntry(entry);
    if (!fresh) {
      const group = groupOf(existingNode);
      existingNode?.remove();
      entryNodes.delete(entry.id);
      refreshGroup(group);
    } else {
      if (existingNode) {
        existingNode.replaceWith(fresh);
      } else {
        placeEntry(fresh, entry);
      }
      entryNodes.set(entry.id, fresh);
      refreshGroup(groupOf(fresh));
      if (before?.classList.contains("activity") && before !== groupOf(fresh)) refreshGroup(before);
      if (entry.kind === "roundtable") syncTables();
    }
  }

  if (entry.kind === "fileChange") {
    renderChanges();
  }
  if (entry.kind === "user" && !known) {
    renderHeader();
    scrollToBottom();
  } else if (stick) {
    scrollToBottom();
  }
  updateJump();
}

/** Updates a streaming row in place, which keeps scroll position and text selection. */
function patchInPlace(node: HTMLElement, entry: ChatEntry): boolean {
  if (entry.kind === "roundtable") {
    const card = roundTables.get(entry.id);
    if (card?.node === node) {
      card.update(entry);
      syncTables();
      return true;
    }
  }
  if (entry.kind === "assistant") {
    const body = node.querySelector(".markdown");
    if (body) {
      const rendered = renderMarkdown(entry.text);
      codeBlocks.set(entry.id, rendered.codeBlocks);
      body.innerHTML = rendered.html;
      return true;
    }
  }
  if (entry.kind === "command" && entry.status === "running") {
    const output = node.querySelector<HTMLElement>(".tool-output");
    const status = node.querySelector(".tool-status");
    if (output && status) {
      const pinned = output.scrollHeight - output.scrollTop - output.clientHeight < 24;
      output.innerHTML = commandOutputHtml(entry);
      status.textContent = commandStatusLabel(entry);
      if (pinned) {
        output.scrollTop = output.scrollHeight;
      }
      return true;
    }
  }
  return false;
}

function removeEntry(id: string): void {
  if (roundTables.delete(id)) syncTables();
  entriesById.delete(id);
  state.entries = state.entries.filter((entry) => entry.id !== id);
  const group = groupOf(entryNodes.get(id));
  entryNodes.get(id)?.remove();
  entryNodes.delete(id);
  refreshGroup(group);
  codeBlocks.delete(id);
}

function rerenderEntry(id: string): void {
  const entry = entriesById.get(id);
  if (entry?.kind === "roundtable") {
    roundTables.get(id)?.update(entry);
    return;
  }
  const node = entryNodes.get(id);
  if (entry && node) {
    const fresh = buildEntry(entry);
    if (fresh) {
      node.replaceWith(fresh);
      entryNodes.set(id, fresh);
    }
  }
}

/**
 * A screen reader hears what a sighted user sees at a glance: a turn starting and ending, and a
 * task ticked off. The transcript itself is not a live region; streamed text would drown everything.
 */
function announce(text: string): void {
  const host = document.getElementById("announcer");
  if (!host || !text) return;
  // Clearing first makes the same words announce twice in a row (two turns that both end "Done").
  host.textContent = "";
  window.setTimeout(() => {
    host.textContent = text;
  }, 60);
}

function announcePlan(before: PlanStep[], after: PlanStep[]): void {
  const done = after.filter((step) => step.status === "completed").length;
  const finished = after.find(
    (step, index) => step.status === "completed" && before[index]?.step === step.step && before[index]?.status !== "completed",
  );
  if (finished) {
    announce(done === after.length ? `All ${after.length} tasks done.` : `Done: ${finished.step}. ${done} of ${after.length} tasks.`);
  } else if (before.length === 0 && after.length > 0) {
    announce(`Task list: ${after.length} tasks.`);
  }
}

function announceTurnEnd(entry: TurnStatsEntry): void {
  const info = turnCard(entry);
  if (info.hidden) return;
  const status = entry.status ?? "completed";
  const parts = [status === "interrupted" ? "Stopped." : status === "failed" ? "Stopped by an error." : "Done."];
  if (info.files) parts.push(`${info.files} file${info.files === 1 ? "" : "s"} changed.`);
  const left = state.plan.filter((step) => step.status !== "completed").length;
  if (left && status !== "completed") parts.push(`${left} task${left === 1 ? "" : "s"} left.`);
  announce(parts.join(" "));
}

function setTurnActive(active: boolean): void {
  if (state.turnActive === active) {
    return;
  }
  state.turnActive = active;
  if (active) announce(state.header.chatMode === "plan" ? "Planning." : state.header.chatMode === "chat" ? "Thinking." : "Working.");
  turnStartedAt = active ? Date.now() : 0;
  renderHeader();
  renderToolbar();
  renderWorking();
  renderChanges();
  renderPlan();
  refreshGroups();
  refreshTurnCards();
  // Message actions (Edit, Back, Retry, plan actions) only exist between turns.
  for (const entry of state.entries) {
    if (entry.kind === "user" || entry.kind === "assistant" || entry.kind === "plan") {
      rerenderEntry(entry.id);
    }
  }
}

function renderWorking(): void {
  const host = document.getElementById("working") as HTMLElement;
  window.clearInterval(workingTimer);
  host.hidden = !state.turnActive;
  if (!state.turnActive) {
    host.innerHTML = "";
    return;
  }
  const label = state.header.chatMode === "plan" ? "Planning" : state.header.chatMode === "chat" ? "Thinking" : "Working";
  host.innerHTML = `${sparkle(label, 15)}<span class="working-text">${label}</span><span class="working-time"></span>`;
  const time = host.querySelector(".working-time") as HTMLElement;
  const tick = () => {
    const seconds = Math.floor((Date.now() - (turnStartedAt || Date.now())) / 1000);
    time.textContent = seconds >= 3 ? `${seconds}s` : "";
  };
  tick();
  workingTimer = window.setInterval(tick, 1000);
  syncWorkingMotion();
}

function renderPlan(): void {
  const host = document.getElementById("plan") as HTMLElement;
  host.hidden = state.plan.length === 0;
  if (state.plan.length === 0) {
    host.innerHTML = "";
    return;
  }
  const stick = isNearBottom();
  host.innerHTML = renderPlanList(state.plan, state.planExplanation, state.turnActive, planOpen);
  if (stick) scrollToBottom();
}

function latestChanges(): { turnId: string; changes: FileChangeSummary[] } | null {
  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    const entry = state.entries[index];
    if (entry?.kind === "fileChange" && entry.status === "applied" && entry.turnId) {
      const turnId = entry.turnId;
      const changes = state.entries.flatMap((candidate) =>
        candidate.kind === "fileChange" && candidate.status === "applied" && candidate.turnId === turnId
          ? candidate.changes
          : [],
      );
      return { turnId, changes };
    }
  }
  return null;
}

function renderChanges(): void {
  const host = document.getElementById("changes") as HTMLElement;
  const latest = state.turnActive ? null : latestChanges();
  host.hidden = !latest;
  if (!latest) {
    host.innerHTML = "";
    return;
  }
  const files = new Set(latest.changes.map((change) => change.path)).size;
  const totals = sumChanges(latest.changes);
  host.innerHTML = `
    <span class="changes-text">${whole(files)} file${files === 1 ? "" : "s"} changed <span class="diffstat">${diffStat(totals.additions, totals.deletions)}</span></span>
    <button type="button" class="ghost-button" data-review="${escapeHtml(latest.turnId)}">Review</button>
    <button type="button" class="ghost-button" data-restore="${escapeHtml(latest.turnId)}">Undo</button>
  `;
}

function renderApprovals(): void {
  const host = document.getElementById("approvals") as HTMLElement;
  const cards = state.approvals.filter((request) => request.kind !== "questions");
  host.innerHTML = cards.map(renderApproval).join("");
  const asked = state.approvals.some((request) => request.kind === "questions");
  questionCards.render(state.approvals);
  if (asked && !cards.length) {
    // The question card sits above the message box; the first option is one key away.
    if (document.activeElement !== composer || composer.value.length === 0) {
      document.querySelector<HTMLButtonElement>("#questions .q-option, #questions [data-q-next]")?.focus();
    }
  }
  if (cards.length > 0) {
    scrollToBottom();
    // With the composer idle, Enter answers the card.
    if (document.activeElement !== composer || composer.value.length === 0) {
      host.querySelector<HTMLButtonElement>("button.primary")?.focus();
    }
  }
}

function renderAttachments(): void {
  const host = document.getElementById("attachments") as HTMLElement;
  const chips = attachments.map(
    (item, index) =>
      `<span class="mini-chip">${item.kind === "image" && item.dataUrl ? `<img src="${escapeHtml(item.dataUrl)}" alt="" />` : icons.file}<span>${escapeHtml(item.label)}</span><button data-remove-attachment="${index}" type="button" title="Remove">${icons.close}</button></span>`,
  );
  if (activeEditor) {
    const selection = activeEditor.selection
      ? `:${whole(activeEditor.selection.start)}${activeEditor.selection.end !== activeEditor.selection.start ? `-${whole(activeEditor.selection.end)}` : ""}`
      : "";
    chips.unshift(
      `<button class="mini-chip active-file${includeActiveFile ? "" : " off"}" type="button" data-toggle-active title="${includeActiveFile ? "Ditfa can see this file. Click to hide it." : "Click to let Ditfa see this file."}">${icons.eye}<span>${escapeHtml(activeEditor.label)}${selection}</span></button>`,
    );
  }
  if (pendingSkill) {
    chips.push(
      `<span class="mini-chip">${icons.bolt}<span>${escapeHtml(pendingSkill.name)}</span><button data-remove-skill type="button" title="Remove">${icons.close}</button></span>`,
    );
  }
  host.innerHTML = chips.join("");
  host.hidden = chips.length === 0;
  // An attachment makes the round button send instead of starting voice mode.
  renderToolbar();
}

function renderToolbar(): void {
  const header = state.header;
  const send = document.getElementById("send") as HTMLButtonElement;
  const typed = composer.value.trim().length > 0;
  const table = runningTable() !== null;
  const stop = (state.turnActive || table) && !typed;
  // Nothing to send and nothing running: the round button starts voice mode, as in a phone's chat apps. The first
  // character typed (or a file or skill attached) turns it back into Send.
  const voiceButton = !stop && !state.turnActive && !typed && attachments.length === 0 && pendingSkill === null;
  const icon = stop ? "stop" : state.turnActive ? "queue" : voiceButton ? "wave" : "send";
  // Swapping the icon under a pressed button can lose the click, so it only changes when it has to.
  if (send.dataset.icon !== icon) {
    send.dataset.icon = icon;
    send.innerHTML = icons[icon];
  }
  const voiceReady = header.voice.conversation;
  send.title = stop
    ? table
      ? "Stop the round table (Esc)"
      : "Stop (Esc)"
    : state.turnActive
      ? "Queue: send when this turn ends"
      : voiceButton
        ? voiceReady
          ? `Voice mode: talk with Ditfa${header.voice.backend ? ` (${header.voice.backend})` : ""}`
          : (header.voice.reason ?? "Voice mode")
        : "Send";
  send.setAttribute("aria-label", voiceButton ? "Voice mode" : send.title);
  send.classList.toggle("stop", stop);
  send.classList.toggle("voice", voiceButton);
  send.classList.toggle("unavailable", voiceButton && !voiceReady);
  // Voice mode explains itself when it cannot start, so its button stays clickable without a connection.
  send.disabled = header.connection !== "ready" && !table && !voiceButton;


  const hint = document.getElementById("composer-hint") as HTMLElement;
  hint.hidden = !(state.turnActive && typed);
  hint.innerHTML = `<kbd>Enter</kbd> queues it for after this turn · <kbd>${isMac() ? "⌘" : "Ctrl"}</kbd>+<kbd>Enter</kbd> adds it to the turn now`;

  const caps = header.modelCapabilities;
  const dictate = document.getElementById("dictate") as HTMLButtonElement;
  dictate.classList.toggle("unavailable", !header.voice.dictation);
  dictate.title = header.voice.dictation
    ? `Dictate: say it and Ditfa types it${header.voice.backend ? ` (${header.voice.backend})` : ""}`
    : (header.voice.reason ?? "Dictation");
  const dictating = voice.active && voice.mode === "dictation";
  dictate.hidden = dictating;
  send.hidden = dictating;
  (document.getElementById("attach") as HTMLButtonElement).title =
    caps && !caps.vision ? "Files, commands and tools. This model does not read images." : "Files, commands and tools";

  const model = document.getElementById("model-button") as HTMLButtonElement;
  const name = modelDisplayName(header);
  const reasoning = caps?.reasoning && header.reasoningEffort ? ` · ${escapeHtml(header.reasoningEffort)}` : "";
  model.innerHTML = `${header.model ? modelBadge(header.model, header.modelLabel ?? name, header.provider, "tiny") : ""}<span class="model-name">${escapeHtml(name)}${reasoning}</span>${icons.updown}`;
  model.title = `${name}${header.providerLabel && header.providerLabel !== name ? ` (${header.providerLabel})` : ""}: change model`;

  // Mode, permission and context live in the sliders menu; its button says when one needs a look.
  const attach = document.getElementById("attach") as HTMLButtonElement;
  const usage = state.tokenUsage;
  const fullAccess = modeWrites(header.chatMode) && header.permission === "full";
  attach.classList.toggle("attention", (usage?.percentUsed ?? 0) >= COMPACT_NUDGE_PERCENT);
  attach.classList.toggle("danger", fullAccess);
  if ((!usage || usage.percentUsed === null) && contextCard) {
    contextCard = null;
  }
  renderContextCard();
}

/**
 * The context card above the composer: "info" (opened from the sliders menu) shows what is used, "nudge" comes up
 * on its own once the window is nearly full, and "confirm" asks before compacting.
 */
let contextCard: "info" | "nudge" | "confirm" | null = null;
/** Conversations whose "nearly full" card has been shown, so it comes up once each. */
const contextNudged = new Set<string>();

function renderContextCard(): void {
  const card = document.getElementById("context-card") as HTMLElement;
  const usage = state.tokenUsage;
  if (!contextCard || !usage || usage.percentUsed === null) {
    card.hidden = true;
    card.innerHTML = "";
    return;
  }
  const percent = Math.max(0, Math.min(100, usage.percentUsed));
  const size = usage.contextWindow ?? 0;
  const left = Math.max(0, size - usage.used);
  const level = percent > 85 ? " high" : percent > 60 ? " mid" : "";
  const busy = state.turnActive;
  const full = percent >= COMPACT_NUDGE_PERCENT;
  const actions =
    contextCard === "confirm"
      ? `<div class="context-confirm">
          <span>Compact this conversation? Earlier messages are summarized to free up space. Recent ones stay as they are.</span>
          <div class="context-actions">
            <button class="ghost-button" type="button" data-compact-cancel>Not now</button>
            <button class="primary small" type="button" data-compact-confirm${busy ? " disabled" : ""}>Compact</button>
          </div>
          ${busy ? `<small class="context-note">Wait for the current reply to finish.</small>` : ""}
        </div>`
      : contextCard === "nudge"
        ? `<div class="context-confirm">
            <span>This conversation is nearly full. Compact it now to keep going smoothly; otherwise Ditfa compacts it on its own just before it fills up.</span>
            <div class="context-actions">
              <button class="ghost-button" type="button" data-compact-cancel>Not now</button>
              <button class="primary small" type="button" data-compact-confirm${busy ? " disabled" : ""}>Compact now</button>
            </div>
            ${busy ? `<small class="context-note">You can compact once the current reply finishes.</small>` : ""}
          </div>`
        : `<div class="context-foot"><span>${full ? "Almost full. Compact soon to keep going." : "Ditfa compacts on its own when it fills up. You can also type /compact."}</span><button class="link" type="button" data-compact-ask>Compact now</button></div>`;
  card.innerHTML = `
    <div class="context-head">
      <span class="context-title">Context</span>
      <span class="context-percent${level}">${Math.round(percent)}% used</span>
      <button class="icon-button context-close" type="button" data-compact-cancel aria-label="Close">${icons.close}</button>
    </div>
    <div class="context-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}"><span class="context-bar-fill${level}" style="width:${whole(percent * 10) / 10}%"></span></div>
    <div class="context-stats">
      <span><b>${formatTokens(left)}</b> left</span>
      <span>${formatTokens(usage.used)} of ${formatTokens(size)}</span>
      <span>${formatTokens(usage.total)} this conversation</span>
    </div>
    ${actions}`;
  card.hidden = false;
}

function showContextCard(mode: "info" | "nudge" | "confirm" | null): void {
  contextCard = mode;
  renderContextCard();
}

/** Once per conversation, the card comes up by itself when the window is nearly full. */
function maybeNudgeContext(): void {
  const usage = state.tokenUsage;
  const key = state.header.threadId ?? "";
  if (!usage || usage.percentUsed === null || usage.percentUsed < COMPACT_NUDGE_PERCENT || contextNudged.has(key)) return;
  contextNudged.add(key);
  if (contextCard !== "confirm") showContextCard("nudge");
}

/** The name the composer shows: the catalog's label; an opaque id (a UUID) is never shown as a name. */
function modelDisplayName(header: Pick<SessionHeader, "model" | "modelLabel" | "providerLabel">): string {
  if (header.modelLabel) {
    return header.modelLabel;
  }
  if (header.model && !OPAQUE_ID.test(header.model)) {
    return header.model;
  }
  return header.model ? "Choose a model" : (header.providerLabel ?? "Model");
}

const OPAQUE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function modeMenuRows(): ModeRow[] {
  const rows: ModeRow[] = CHAT_MODES.map((mode) => ({ kind: "mode", id: mode.id }));
  if (modeWrites(state.header.chatMode) && state.header.workspaceOpen) {
    rows.push(...PERMISSIONS.map((level): ModeRow => ({ kind: "permission", id: level.id })));
  }
  return rows;
}

function modeRows(index: number): string {
  const rows = modeMenuRows();
  const html = rows.map((row, position) => {
    const item =
      row.kind === "mode"
        ? CHAT_MODES.find((mode) => mode.id === row.id)
        : PERMISSIONS.find((level) => level.id === row.id);
    const current = row.kind === "mode" ? row.id === state.header.chatMode : row.id === state.header.permission;
    const data = row.kind === "mode" ? `data-chat-mode="${token(row.id)}"` : `data-permission="${token(row.id)}"`;
    const heading =
      row.kind === "permission" && rows[position - 1]?.kind === "mode"
        ? `<div class="pop-heading">Permissions</div>`
        : position === 0
          ? `<div class="pop-heading">Mode</div>`
          : "";
    return `${heading}
      <button class="pop-row${position === index ? " selected" : ""}${current ? " current" : ""}" type="button" ${data}>
        <span class="pop-icon">${item?.icon ?? ""}</span>
        <span class="pop-text"><span>${item?.label ?? ""}</span><small>${item?.detail ?? ""}</small></span>
        ${current ? icons.check : ""}
      </button>`;
  });
  const note = state.header.workspaceOpen
    ? ""
    : `<div class="pop-note">No folder is open, so every mode is read-only.</div>`;
  return `${html.join("")}${note}`;
}

/** Small chips for what a model can do: images, extended thinking, context size. */
function capabilityChips(caps: NonNullable<ModelChoice["capabilities"]>, compact = false): string {
  const chips: string[] = [];
  if (caps.vision) chips.push(`<span class="cap" title="Reads images">${icons.eyeSmall}</span>`);
  if (caps.reasoning) chips.push(`<span class="cap" title="Thinks before answering">${icons.brain}</span>`);
  if (!compact && caps.contextWindow) {
    chips.push(`<span class="cap cap-text" title="Context window">${escapeHtml(formatTokens(caps.contextWindow))}</span>`);
  }
  return chips.length ? `<span class="caps">${chips.join("")}</span>` : "";
}

function isMac(): boolean {
  return navigator.platform.toLowerCase().includes("mac");
}

function filteredModels(pop: Extract<Popover, { kind: "models" }>) {
  const filter = pop.filter.trim().toLowerCase();
  return (pop.catalog?.models ?? []).filter(
    (model) => !filter || `${model.id} ${model.label ?? ""}`.toLowerCase().includes(filter),
  );
}

function modelRows(pop: Extract<Popover, { kind: "models" }>): string {
  const catalog = pop.catalog;
  const tabs = catalog?.providers ?? pop.tabs;
  const viewing = pop.provider ?? catalog?.provider ?? null;
  const tab = tabs.find((candidate) => candidate.id === viewing) ?? null;
  const strip = tabs.length
    ? `<div class="provider-tabs" role="tablist" aria-label="Providers">${tabs
        .map(
          (candidate) => `<button class="provider-tab${candidate.id === viewing ? " on" : ""}" type="button" role="tab"
            aria-selected="${candidate.id === viewing}" data-provider-tab="${escapeHtml(candidate.id)}">
            ${providerBadge(candidate.id) || ""}<span>${escapeHtml(candidate.label)}</span><span class="tab-dot${candidate.ready ? " ready" : ""}" aria-hidden="true"></span>
          </button>`,
        )
        .join("")}</div>`
    : "";

  // A provider that cannot answer yet shows how to set it up, right here.
  if (catalog && tab && !tab.ready) {
    return `${strip}<div class="pop-scroll provider-setup">${providerSetup(tab)}</div>${modelMenuFooter()}`;
  }

  const models = filteredModels(pop);
  const usingOther = catalog !== null && catalog.provider !== catalog.activeProvider;
  const rows = models
    .slice(0, 80)
    .map((model, position) => {
      const current = !usingOther && model.id === state.header.model;
      const efforts =
        current && model.efforts.length > 1
          ? `<span class="effort-row">${model.efforts
              .map(
                (effort) =>
                  `<span class="effort${effort === state.header.reasoningEffort ? " on" : ""}" role="button" tabindex="0" data-model="${escapeHtml(model.id)}" data-effort="${escapeHtml(effort)}">${escapeHtml(effort)}</span>`,
              )
              .join("")}</span>`
          : "";
      if (model.locked) {
        return `
        <div class="pop-row model-row locked${position === pop.index ? " selected" : ""}">
          ${modelBadge(model.id, model.label, catalog?.provider)}
          <span class="pop-text"><span>${escapeHtml(model.label)}</span><small>${model.requiredPlan ? `Comes with ${escapeHtml(model.requiredPlan.charAt(0).toUpperCase() + model.requiredPlan.slice(1))}` : "Not on your plan"}</small></span>
          <button class="upgrade-pill" type="button" data-open-upgrade>${icons.lock}<span>Upgrade</span></button>
        </div>`;
      }
      return `
        <button class="pop-row model-row${position === pop.index ? " selected" : ""}${current ? " current" : ""}" type="button" data-model="${escapeHtml(model.id)}">
          ${modelBadge(model.id, model.label, catalog?.provider)}
          <span class="pop-text"><span class="model-title">${escapeHtml(model.label)}${model.capabilities ? capabilityChips(model.capabilities) : ""}</span>${model.description ? `<small>${escapeHtml(model.description)}</small>` : model.label !== model.id ? `<small class="mono">${escapeHtml(model.id)}</small>` : ""}${efforts}</span>
          ${current ? `<span class="pop-check">${icons.check}</span>` : ""}
        </button>`;
    })
    .join("");

  const typed = pop.filter.trim();
  const custom =
    typed && !models.some((model) => model.id === typed)
      ? `<button class="pop-row model-row" type="button" data-model="${escapeHtml(typed)}"><span class="model-avatar">${icons.plus}</span><span class="pop-text"><span>Use “${escapeHtml(typed)}”</span><small>A model id this provider does not list</small></span></button>`
      : "";
  const switchNote = usingOther
    ? `<div class="pop-note">Choosing a ${escapeHtml(catalog?.providerLabel ?? "")} model starts a new conversation with it.</div>`
    : "";
  const body = !catalog
    ? `<div class="pop-loading">${sparkle("Loading models", 14)}<span>Loading models…</span></div>`
    : catalog.error
      ? `<div class="pop-note">${escapeHtml(catalog.error)} Type a model id above.</div>`
      : rows || (custom ? "" : `<div class="pop-note">No models found.</div>`);
  return `${strip}
    <div class="pop-search-row">${icons.search}<input class="pop-search" id="model-filter" type="text" placeholder="Search models or type an id" value="${escapeHtml(pop.filter)}" /></div>
    ${switchNote}
    <div class="pop-scroll">${body}${custom}</div>
    ${modelMenuFooter()}`;
}

function modelMenuFooter(): string {
  return `<button class="pop-row footer-row" type="button" data-open-profile="models">
      <span class="pop-icon">${icons.gear}</span>
      <span class="pop-text"><span>Keys, models and providers</span></span>
    </button>`;
}

/** Sign-in, a key form, or a local server's help, inside the model menu. */
function providerSetup(tab: ProviderTab): string {
  if (tab.kind === "account") {
    return `<div class="provider-setup-body">
      <p class="setup-title">${escapeHtml(tab.label)}</p>
      <p class="gate-form-note">Sign in to use every Ditfa model on your plan, Ditfa's tools and voice.</p>
      <button class="primary large" type="button" data-sign-in>${icons.sparkles}<span>Sign in with Ditfa</span></button>
      ${setupForm === "ditfa:key"
        ? inlineField({ field: "key", placeholder: "Paste your Ditfa API key (dt-…)", label: "Ditfa API key", submit: "Save", note: "Kept in your system keychain.", link: KEY_PAGES["ditfa:key"] })
        : `<button class="link" type="button" data-setup-form="ditfa:key">I have a Ditfa API key</button>`}
    </div>`;
  }
  if (tab.kind === "local") {
    return `<div class="provider-setup-body">${localHelp({ id: tab.id, label: tab.label, detail: "", kind: "local", ready: false })}</div>`;
  }
  if (tab.kind === "custom") {
    return `<div class="provider-setup-body"><p class="gate-form-note">${escapeHtml(tab.label)} is not ready. Check its URL and key under Keys, models and providers.</p></div>`;
  }
  return `<div class="provider-setup-body">
    <p class="setup-title">${escapeHtml(tab.label)}</p>
    ${inlineField({
      field: "key",
      placeholder: `Paste your ${tab.label} API key`,
      label: `${tab.label} API key`,
      submit: "Save",
      note: "Kept in your system keychain, never in settings files.",
      ...(tab.keyUrl ? { link: tab.keyUrl } : KEY_PAGES[tab.id] ? { link: KEY_PAGES[tab.id] } : {}),
    })}
  </div>`;
}

/** The sliders menu's status rows: mode and permission, context, advisor. Each opens its own panel. */
function statusRows(): string {
  const header = state.header;
  const mode = CHAT_MODES.find((item) => item.id === header.chatMode) ?? CHAT_MODES[0];
  const permission = PERMISSIONS.find((item) => item.id === header.permission);
  const writes = modeWrites(header.chatMode);
  const row = (id: string, icon: string, label: string, value: string, extra = "", tone = "") =>
    `<button class="pop-row attach-row status-row${tone}" type="button" role="menuitem" data-attach-item="${id}">
      <span class="pop-icon">${icon}</span>
      <span class="pop-text"><span>${escapeHtml(label)}</span>${extra}</span>
      <span class="status-value">${value}</span>${icons.chevron}
    </button>`;
  const modeValue = `${escapeHtml(mode?.label ?? "")}${writes && permission ? `<span class="status-sep">·</span>${escapeHtml(permission.label)}` : ""}`;
  const usage = state.tokenUsage;
  const percent = usage?.percentUsed ?? null;
  const contextRow =
    usage && percent !== null
      ? row(
          "context",
          icons.gauge,
          "Context",
          `${Math.round(percent)}%`,
          `<small>${formatTokens(Math.max(0, (usage.contextWindow ?? 0) - usage.used))} left of ${formatTokens(usage.contextWindow ?? 0)}</small><span class="status-bar"><span class="${percent > 85 ? "high" : percent > 60 ? "mid" : ""}" style="width:${whole(Math.min(100, percent) * 10) / 10}%"></span></span>`,
          percent >= COMPACT_NUDGE_PERCENT ? " warn" : "",
        )
      : row("context", icons.gauge, "Context", "Empty", `<small>Fills as you talk; /compact frees it</small>`);
  const advisor = header.advisor;
  const advisorRow = row(
    "advisor",
    icons.bulb,
    "Advisor",
    advisor ? escapeHtml(advisor.label) : "Off",
    `<small>${advisor ? "Consulted when the agent is stuck" : "A stronger model to consult when stuck"}</small>`,
  );
  return `${row("mode", mode?.icon ?? "", "Mode", modeValue, `<small>${escapeHtml(writes ? "How it works and what it may change" : (mode?.detail ?? ""))}</small>`, writes && header.permission === "full" ? " danger" : "")}
    ${contextRow}
    ${advisorRow}`;
}

/** Everything the sliders button offers, like the composer on Ditfa's web app. */
function attachMenu(): string {
  const caps = state.header.modelCapabilities;
  const item = (id: string, icon: string, label: string, detail?: string) =>
    `<button class="pop-row attach-row" type="button" role="menuitem" data-attach-item="${id}">
      <span class="pop-icon">${icon}</span><span class="pop-text"><span>${escapeHtml(label)}</span>${detail ? `<small>${escapeHtml(detail)}</small>` : ""}</span>
    </button>`;
  return `<div class="attach-grid" role="menu">
      <button class="attach-tile" type="button" role="menuitem" data-attach-item="files">${icons.clip}<span>Files</span></button>
      <button class="attach-tile" type="button" role="menuitem" data-attach-item="commands">${icons.slash}<span>Commands</span></button>
      <button class="attach-tile" type="button" role="menuitem" data-attach-item="reference">${icons.at}<span>Reference</span></button>
    </div>
    <div class="pop-divider"></div>
    ${statusRows()}
    <div class="pop-divider"></div>
    ${item("selection", icons.selection, "Add the open file or selection")}
    ${caps && !caps.vision ? "" : item("image", icons.image, "Add an image", "Paste or drop one into the box")}
    <div class="pop-divider"></div>
    ${item("roundtable", icons.table, "Round table", "Several models on one question")}
    ${item("skills", icons.wand, "Skills and commands", "Type / to run one")}
    <div class="pop-divider"></div>
    ${item("settings", icons.gear, "Settings")}`;
}

function openAdvisor(): void {
  popover = { kind: "advisor", options: null, error: null };
  renderPopover();
  vscode.postMessage({ type: "requestAdvisorOptions" });
}

/** The /advisor picker: the models the agent can consult, strongest first. */
function advisorMenu(sheet: Extract<Popover, { kind: "advisor" }>): string {
  const header = state.header;
  const current = header.advisor?.ref ?? null;
  const worker = modelDisplayName(header);
  const intro = `<div class="advisor-head">
      <div class="advisor-title">${icons.bulb}<span>Advisor</span></div>
      <p>A stronger model the agent consults when it is stuck, before a risky change, or to check a plan. <b>${escapeHtml(worker)}</b> still does the work. Questions only you can answer still come to you.</p>
    </div>`;
  if (!header.advisorAvailable) {
    return `${intro}<div class="pop-note">This conversation started before advisors were available. Start a new conversation to use one.</div>
      <button class="pop-row" type="button" data-new-thread><span class="pop-icon">${icons.plus}</span><span class="pop-text"><span>New conversation</span></span></button>`;
  }
  if (!sheet.options) return `${intro}<div class="pop-note">${spinner()} Finding the models you can use…</div>`;
  const off = `<button class="pop-row${current ? "" : " current"}" type="button" data-advisor-ref="">
      <span class="pop-icon">${icons.close}</span><span class="pop-text"><span>No advisor</span><small>The agent works on its own</small></span>${current ? "" : icons.check}
    </button>`;
  const rows = sheet.options
    .map((option) => {
      const chosen = option.ref === current;
      const same = header.model && option.ref.endsWith(`:${header.model}`);
      return `<button class="pop-row advisor-row${chosen ? " current" : ""}" type="button" data-advisor-ref="${escapeHtml(option.ref)}">
        <span class="pop-icon">${modelBadge(option.ref.slice(option.provider.length + 1), option.label, option.provider, "tiny")}</span>
        <span class="pop-text"><span>${escapeHtml(option.label)}${same ? ` <small class="advisor-same">same as the agent</small>` : ""}</span><small>${escapeHtml([option.providerLabel, ...option.strengths.slice(0, 2)].join(" · "))}</small></span>
        <span class="advisor-score" title="Estimated strength"><span style="width:${whole(option.score)}%"></span></span>
        ${chosen ? icons.check : ""}
      </button>`;
    })
    .join("");
  const empty = sheet.options.length === 0 ? `<div class="pop-note">${escapeHtml(sheet.error ?? "No models are available. Sign in or add an API key first.")}</div>` : "";
  return `${intro}<div class="pop-heading">Strongest first</div><div class="advisor-list">${off}${rows}</div>${empty}`;
}

function renderPopover(): void {
  const host = document.getElementById("popover") as HTMLElement;
  host.hidden = popover === null;
  if (!popover) {
    host.innerHTML = "";
    return;
  }
  switch (popover.kind) {
    case "modes":
      host.innerHTML = modeRows(popover.index);
      break;
    case "models": {
      const hadFocus = document.activeElement?.id === "model-filter";
      host.innerHTML = modelRows(popover);
      const keyInput = host.querySelector<HTMLInputElement>("[data-gate-input]");
      if (keyInput) {
        // A provider's key form: the draft is written in after rendering, never into markup.
        keyInput.value = gateDraft;
        keyInput.focus();
        break;
      }
      const input = document.getElementById("model-filter") as HTMLInputElement | null;
      if (input && (hadFocus || !popover.catalog)) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
      break;
    }
    case "roundtable":
      renderTableSheet(host, popover);
      break;
    case "attach":
      host.innerHTML = attachMenu();
      break;
    case "advisor":
      host.innerHTML = advisorMenu(popover);
      break;
    case "files":
      host.innerHTML = popover.items
        .map(
          (item, index) => `
          <button class="pop-row${index === (popover as { index: number }).index ? " selected" : ""}" type="button" data-pick="${whole(index)}">
            <span class="pop-icon">${item.kind === "folder" ? icons.folder : icons.file}</span>
            <span class="pop-text"><span>${escapeHtml(item.label)}</span><small>${escapeHtml(item.path)}</small></span>
          </button>`,
        )
        .join("");
      break;
    case "slash":
      host.innerHTML = popover.items
        .map(
          (item, index) => `
          <button class="pop-row${index === (popover as { index: number }).index ? " selected" : ""}" type="button" data-pick="${whole(index)}">
            <span class="pop-text"><span>/${escapeHtml(item.label)}</span><small>${escapeHtml(item.detail)}</small></span>
            ${item.kind === "skill" ? '<span class="pop-tag">skill</span>' : ""}
          </button>`,
        )
        .join("");
      break;
  }
  host.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
}

function closePopover(): void {
  suggestionToken += 1;
  if (popover) {
    if (popover.kind === "roundtable" && popover.pending) parkedSheet = popover;
    popover = null;
    renderPopover();
  }
}

function renderHistory(): void {
  const host = document.getElementById("history") as HTMLElement;
  host.hidden = !historyOpen;
  if (!historyOpen) {
    return;
  }
  let list = host.querySelector(".history-list");
  if (!list) {
    host.innerHTML = `
      <div class="history-head">
        <div class="history-search-box">${icons.search}<input class="pop-search" id="history-search" type="text" placeholder="Search conversations" /></div>
        <button class="tool" type="button" data-history-new title="New conversation">${icons.plus}</button>
        <button class="tool" type="button" data-close-history title="Close">${icons.close}</button>
      </div>
      <div class="history-summary" role="status"></div>
      <div class="history-list"></div>`;
    list = host.querySelector(".history-list") as HTMLElement;
    (document.getElementById("history-search") as HTMLInputElement).focus();
  }
  if (threads === null) {
    list.innerHTML = `<div class="pop-note">Loading…</div>`;
    return;
  }
  if (threads.length === 0) {
    list.innerHTML = `<div class="pop-note">No conversations here yet.</div>`;
    return;
  }
  const running = threads.filter((thread) => thread.status === "running" || thread.status === "waiting").length;
  const summary = host.querySelector(".history-summary");
  if (summary) {
    summary.innerHTML = running
      ? `<span>${running} running</span><button class="history-stop" type="button" data-stop-all title="Stop every running conversation">${icons.stop}<span>Stop all</span></button>`
      : "";
  }
  let group = "";
  list.innerHTML = threads
    .map((thread) => {
      const day = dayGroup(thread.updatedAt);
      const heading = day !== group ? `<div class="history-group">${day}</div>` : "";
      group = day;
      const status = thread.status ?? null;
      return `${heading}
      <div class="history-row${thread.active ? " active" : ""}${status ? ` ${status}` : ""}">
        <button class="history-open" type="button" data-resume="${escapeHtml(thread.id)}">
          <span class="run-dot${status ? ` ${status}` : ""}" title="${status ? RUN_LABELS[status] : ""}" aria-hidden="${status ? "false" : "true"}"></span>
          <span class="history-text">
            <span class="history-title" dir="auto">${escapeHtml(thread.title)}</span>
            <small>${status ? `<span class="run-label ${status}">${RUN_LABELS[status]}</span> · ` : ""}${timeAgo(thread.updatedAt)} · ${escapeHtml(providerName(thread.provider))}${thread.active ? " · open" : ""}</small>
          </span>
        </button>
        <button class="tool" type="button" data-rename="${escapeHtml(thread.id)}" title="Rename">${icons.pencil}</button>
        <button class="tool${confirmingDelete === thread.id ? " danger" : ""}" type="button" data-delete="${escapeHtml(thread.id)}" title="${confirmingDelete === thread.id ? "Click again to delete" : "Delete"}">${icons.trash}</button>
      </div>`;
    })
    .join("");
}

const RUN_LABELS: Record<ThreadRunStatus, string> = {
  running: "Working",
  waiting: "Needs you",
  done: "Done",
  failed: "Stopped with an error",
};

const PROVIDER_NAMES: Record<string, string> = {
  ditfa: "Ditfa",
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  ollama: "Ollama",
  lmstudio: "LM Studio",
};

function providerName(id: string): string {
  return PROVIDER_NAMES[id] ?? id;
}

/** Today, Yesterday, This week, Earlier: the history's headings. */
function dayGroup(at: number): string {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  if (at >= start.getTime()) return "Today";
  if (at >= start.getTime() - day) return "Yesterday";
  if (at >= start.getTime() - 6 * day) return "This week";
  return "Earlier";
}

/** A dot on the history button while another conversation works, needs the user, or finished out of sight. */
function renderHistoryBadge(): void {
  const badge = document.getElementById("history-badge");
  if (!badge) return;
  const open = state.header.threadId;
  const others = Object.entries(runStatuses).filter(([id]) => id !== open).map(([, status]) => status);
  const status: ThreadRunStatus | null = others.includes("waiting")
    ? "waiting"
    : others.includes("failed")
      ? "failed"
      : others.includes("running")
        ? "running"
        : others.includes("done")
          ? "done"
          : null;
  badge.hidden = status === null;
  badge.className = `history-badge${status ? ` ${status}` : ""}`;
  const button = badge.closest<HTMLElement>("[data-open-history]");
  if (button) {
    const busy = others.filter((item) => item === "running" || item === "waiting").length;
    button.title = busy ? `Conversations · ${busy} running` : "Conversations";
  }
}

function openHistory(): void {
  historyOpen = true;
  threads = null;
  confirmingDelete = null;
  renderHistory();
  vscode.postMessage({ type: "listThreads", query: "" });
}

function closeHistory(): void {
  historyOpen = false;
  (document.getElementById("history") as HTMLElement).innerHTML = "";
  renderHistory();
  composer.focus();
}

function wireEvents(): void {
  composer.addEventListener("input", () => {
    autoGrow();
    saveDraft();
    promptCursor = -1;
    updateSuggestions();
    renderToolbar();
  });

  composer.addEventListener("keydown", onComposerKey);
  composer.addEventListener("paste", onPaste);



  // The whole panel takes drops, not just the composer: anywhere it is dropped, it lands in the message.
  document.addEventListener("dragover", (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });
  document.addEventListener("dragenter", (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    setDropping(true);
  });
  document.addEventListener("dragleave", (event) => {
    if (!carriesFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    // Leaving the window (no element under the pointer) ends it whatever the count says.
    if (dragDepth === 0 || !event.relatedTarget) setDropping(false);
  });
  document.addEventListener("drop", (event) => {
    if (!carriesFiles(event)) return;
    onDrop(event);
  });
  document.addEventListener("dragend", () => setDropping(false));

  // Menus and the Latest button sit above the footer, so they follow its height as the composer grows.
  const footer = document.getElementById("footer") as HTMLElement;
  new ResizeObserver(() => root.style.setProperty("--footer-h", `${Math.round(footer.offsetHeight)}px`)).observe(footer);

  scroll.addEventListener("scroll", updateJump, { passive: true });
  // Stop acts on the press, not the release: a click can still be lost if anything moves under the pointer.
  root.addEventListener("pointerdown", (event) => {
    const button = event.button === 0 ? (event.target as Element | null)?.closest<HTMLElement>("[data-rt-stop]") : null;
    const card = button ? roundTables.get(button.dataset.rtStop ?? "") : undefined;
    if (card) stopTable(card);
  });
  root.addEventListener("click", onClick);
  root.addEventListener("input", onInput);
  root.addEventListener("keydown", onRootKey);
}

function onRootKey(event: KeyboardEvent): void {
  const target = event.target as HTMLElement;
  if (questionCards.handleKey(event)) return;
  if (event.key === "Escape" && contextCard) {
    event.preventDefault();
    showContextCard(null);
    return;
  }
  if (voice.mode === "dictation" && voice.active && !event.isComposing) {
    if (event.key === "Escape") {
      event.preventDefault();
      discardDictation();
      return;
    }
    if (event.key === "Enter" && target === composer && !event.shiftKey) {
      event.preventDefault();
      vscode.postMessage({ type: "voiceStop" });
      return;
    }
  }
  if (event.key === "Escape" && root.classList.contains("voice-open")) {
    event.preventDefault();
    voiceSetup = null;
    if (voice.active) vscode.postMessage({ type: "voiceStop" });
    renderVoice();
    return;
  }
  if (target.matches("[data-gate-input]")) {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      submitGateField((target as HTMLInputElement).dataset.gateInput ?? "key");
    } else if (event.key === "Escape") {
      event.preventDefault();
      pasteOpen = false;
      openSetupForm(null);
    }
    return;
  }
  if (popover?.kind === "roundtable" && target.closest(".rt-sheet")) {
    if (target.id === "rt-motion" && event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      startTable(popover);
      return;
    }
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step && target.dataset.rtMode) {
      // The modes are a radio group: arrows move the choice.
      event.preventDefault();
      const index = TABLE_MODES.findIndex((mode) => mode.id === target.dataset.rtMode);
      const next = TABLE_MODES[(index + step + TABLE_MODES.length) % TABLE_MODES.length]?.id ?? "review";
      popover.mode = next;
      tableMode = next;
      popover.note = null;
      renderPopover();
      document.querySelector<HTMLElement>(`[data-rt-mode="${next}"]`)?.focus();
      return;
    }
  }
  if (target.matches("[data-edit-input]")) {
    if (event.key === "Escape") {
      event.preventDefault();
      const id = editing;
      editing = null;
      if (id) rerenderEntry(id);
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      const send = target.closest(".bubble")?.querySelector<HTMLElement>("[data-edit-send]");
      if (send) sendEdit(send);
    }
    return;
  }
  if (event.key === "Escape") {
    const table = runningTable();
    const typing = (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) && target.value.length > 0;
    if (historyOpen) {
      closeHistory();
    } else if (popover) {
      closePopover();
      composer.focus();
    } else if (table && !typing) {
      stopTable(table);
    } else if (state.turnActive) {
      vscode.postMessage({ type: "interrupt" });
    }
    return;
  }
  if (target.id === "model-filter" && popover?.kind === "models") {
    const models = filteredModels(popover);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      popover.index = (popover.index + delta + Math.max(models.length, 1)) % Math.max(models.length, 1);
      renderPopover();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const row = models[popover.index];
      // A locked model opens the upgrade page; Enter never starts a conversation on a model the plan lacks.
      if (row?.locked) {
        vscode.postMessage({ type: "openUpgrade" });
        return;
      }
      const picked = row?.id ?? popover.filter.trim();
      if (picked) {
        chooseModel(picked, null);
      }
    }
  }
}

function onInput(event: Event): void {
  const target = event.target as HTMLInputElement;
  if (questionCards.handleInput(target, state.approvals)) return;
  if (target.matches("[data-gate-input]")) {
    // Typing only updates the draft; the gate keeps its markup until something else changes.
    gateDraft = target.value;
    return;
  }
  const card = target.closest<HTMLElement>("[data-approval-kind]");
  if (card && target.matches("input[data-hunk-pick]")) {
    syncApprovalButtons(card);
    return;
  }
  if (popover?.kind === "roundtable" && (target.id === "rt-motion" || target.id === "rt-filter")) {
    if (target.id === "rt-filter") {
      popover.filter = target.value;
      renderPopover();
    } else {
      popover.motion = target.value;
      // A problem shown for the last attempt goes once the request changes.
      if (popover.note && !popover.pending) {
        popover.note = null;
        renderPopover();
      }
    }
    return;
  }
  if (target.id === "model-filter" && popover?.kind === "models") {
    popover.filter = target.value;
    popover.index = 0;
    renderPopover();
    target.focus();
  } else if (target.id === "history-search") {
    window.clearTimeout(historySearchTimer);
    historySearchTimer = window.setTimeout(() => {
      vscode.postMessage({ type: "listThreads", query: target.value });
    }, 200);
  }
}

function onComposerKey(event: KeyboardEvent): void {
  // While dictating, Enter finishes (the text stays to be read over) and Esc cancels; see onRootKey.
  if (voice.mode === "dictation" && voice.active && (event.key === "Enter" || event.key === "Escape") && !event.shiftKey) {
    return;
  }
  // Shift+Enter is always a new line, even with a list open.
  if (popover && (popover.kind === "files" || popover.kind === "slash") && popover.items.length > 0 && !event.shiftKey) {
    const count = popover.items.length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      popover.index = (popover.index + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
      renderPopover();
      return;
    }
    if ((event.key === "Enter" && !event.isComposing) || event.key === "Tab") {
      event.preventDefault();
      pickSuggestion(popover.index);
      return;
    }
  }

  if (event.key === "ArrowUp" && composer.value.length === 0 && !event.shiftKey) {
    recallPrompt(1);
    event.preventDefault();
    return;
  }
  if (event.key === "ArrowDown" && promptCursor >= 0) {
    recallPrompt(-1);
    event.preventDefault();
    return;
  }

  // During IME composition Enter confirms the candidate; it must not send.
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    submit(event.metaKey || event.ctrlKey ? "steer" : "auto", true);
  }
}

function recallPrompt(direction: number): void {
  const prompts = state.entries.flatMap((entry) => (entry.kind === "user" ? [entry.text] : [])).reverse();
  const next = promptCursor + direction;
  if (next >= prompts.length) {
    return;
  }
  promptCursor = next;
  composer.value = next < 0 ? "" : (prompts[next] ?? "");
  autoGrow();
}

function onPaste(event: ClipboardEvent): void {
  for (const item of event.clipboardData?.items ?? []) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file && file.size <= IMAGE_LIMIT_BYTES) {
        event.preventDefault();
        attachImage(file);
      }
    }
  }
}

/** Drop data VS Code and the OS put on a drag, in the order they are trusted. */
const URI_LIST_TYPES = ["application/vnd.code.uri-list", "text/uri-list"];
const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i;

function droppedUris(data: DataTransfer | null): string[] {
  if (!data) {
    return [];
  }
  const uris = new Set<string>();
  for (const type of URI_LIST_TYPES) {
    const raw = data.getData(type);
    if (!raw) continue;
    let lines: string[];
    try {
      // The editor's own list is JSON; the standard one is a line per URI, # lines are comments.
      lines = raw.trim().startsWith("[") ? (JSON.parse(raw) as string[]) : raw.split(/\r?\n/);
    } catch {
      lines = raw.split(/\r?\n/);
    }
    for (const line of lines) {
      const uri = String(line).trim();
      if (uri && !uri.startsWith("#") && /^[a-z][a-z0-9+.-]*:\/\//i.test(uri)) uris.add(uri);
    }
  }
  return [...uris];
}

function onDrop(event: DragEvent): void {
  event.preventDefault();
  setDropping(false);
  const data = event.dataTransfer;
  const uris = droppedUris(data);
  // Files that come with their bytes (from the OS, or a picture dragged from a page) are read here;
  // the rest go to the extension, which reads images from disk and attaches files by path.
  const files = [...(data?.files ?? [])];
  const imageFiles = files.filter((file) => file.type.startsWith("image/") || IMAGE_NAME.test(file.name));
  const tooBig = imageFiles.filter((file) => file.size > IMAGE_LIMIT_BYTES);
  for (const file of imageFiles) {
    if (file.size <= IMAGE_LIMIT_BYTES) attachImage(file);
  }
  const read = new Set(imageFiles.map((file) => file.name));
  const rest = uris.filter((uri) => !read.has(decodeURIComponent(uri.split("/").pop() ?? "")));
  if (rest.length > 0) {
    vscode.postMessage({ type: "attachDropped", uris: rest });
  }
  if (tooBig.length > 0) {
    flashComposerHint(`${tooBig[0]?.name ?? "That image"} is over 8 MB, so it was not added.`);
  } else if (uris.length === 0 && files.length > 0 && imageFiles.length === 0) {
    flashComposerHint("Only images can be dropped from outside the editor. Drag files from the Explorer with Shift held.");
  }
}

let dragDepth = 0;
function setDropping(on: boolean): void {
  if (!on) dragDepth = 0;
  document.getElementById("composer-box")?.classList.toggle("dropping", on);
  document.getElementById("panel-drop")?.classList.toggle("on", on);
}

/** A drag of files, images or editor resources; text dragged inside the panel is left to the browser. */
function carriesFiles(event: DragEvent): boolean {
  const types = [...(event.dataTransfer?.types ?? [])];
  return types.includes("Files") || types.includes("text/uri-list") || types.includes("application/vnd.code.uri-list");
}

function flashComposerHint(text: string): void {
  const hint = document.getElementById("drop-note") as HTMLElement;
  hint.textContent = text;
  hint.hidden = false;
  setTimeout(() => {
    if (hint.textContent === text) {
      hint.hidden = true;
      hint.textContent = "";
    }
  }, 5000);
}

function attachImage(file: File): void {
  const reader = new FileReader();
  reader.onload = () => {
    addAttachment({
      kind: "image",
      path: file.name || "image",
      label: file.name || "Pasted image",
      dataUrl: String(reader.result),
    });
  };
  reader.readAsDataURL(file);
}

function addAttachment(attachment: ContextAttachment): void {
  if (!attachments.some((item) => item.path === attachment.path && item.label === attachment.label)) {
    attachments.push(attachment);
    renderAttachments();
    saveDraft();
  }
}

function onClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  if (!target) {
    return;
  }
  const hit = (selector: string) => target.closest<HTMLElement>(selector);

  if (!hit("#popover") && !hit("#model-button") && !hit("#attach")) {
    closePopover();
  }
  const card = roundTables.get(hit(".entry-roundtable")?.dataset.entryId ?? "");
  if (card?.handleClick(target)) {
    syncTables();
    return;
  }
  if (onAccountOrQueueClick(hit)) {
    return;
  }
  if (hit("[data-q-card]")) {
    questionCards.handleClick(target, state.approvals);
    return;
  }

  const fileLink = hit("[data-open-file]");
  if (fileLink) {
    event.preventDefault();
    const line = fileLink.dataset.line;
    vscode.postMessage({
      type: "openFile",
      path: fileLink.dataset.openFile ?? "",
      ...(line ? { line: Number(line) } : {}),
    });
    return;
  }
  const link = hit("a[href]");
  if (link) {
    event.preventDefault();
    vscode.postMessage({ type: "openExternal", url: link.getAttribute("href") ?? "" });
    return;
  }

  if (hit("#send")) {
    if (hit("#send")?.dataset.icon === "wave") startVoice("conversation");
    else submit();
  } else if (hit("#attach")) {
    popover = popover?.kind === "attach" ? null : { kind: "attach" };
    renderPopover();
  } else if (hit("[data-attach-item]")) {
    onAttachItem(hit("[data-attach-item]")?.dataset.attachItem ?? "");
  } else if (hit("[data-advisor-ref]")) {
    const ref = hit("[data-advisor-ref]")?.dataset.advisorRef ?? "";
    vscode.postMessage({ type: "setAdvisor", ref: ref || null });
    closePopover();

  } else if (hit("[data-provider-tab]")) {
    const id = hit("[data-provider-tab]")?.dataset.providerTab ?? null;
    if (popover?.kind === "models" && id) {
      popover = { ...popover, provider: id, catalog: null, index: 0, filter: "", tabs: popover.catalog?.providers ?? popover.tabs };
      setupForm = id;
      gateDraft = "";
      gateError = null;
      renderPopover();
      vscode.postMessage({ type: "requestModels", provider: id });
    }
  } else if (hit("#dictate")) {
    startVoice("dictation");
  } else if (hit("[data-voice-mode]")) {
    startVoice("conversation");
  } else if (hit("[data-dictation-install]")) {
    const model = hit("[data-dictation-install]")?.dataset.dictationInstall === "fast" ? "fast" : "accurate";
    dictationSetupOpen = true;
    vscode.postMessage({ type: "setupLocalDictation", model });
  } else if (hit("[data-dictation-free]")) {
    // Ditfa Voice: nothing to download, so dictation starts as soon as the host says it is on.
    dictationSetupOpen = true;
    dictationFreePending = true;
    vscode.postMessage({ type: "useFreeDictation" });
    renderVoice();
  } else if (hit("[data-dictation-cancel]")) {
    vscode.postMessage({ type: "cancelLocalDictation" });
  } else if (hit("[data-dictation-close]")) {
    dictationSetupOpen = false;
    dictationFreePending = false;
    renderVoice();
  } else if (hit("[data-dictation-setup]")) {
    voice = { ...voice, mode: null, phase: "idle", error: null };
    dictationSetupOpen = true;
    renderVoice();
  } else if (hit("[data-voice-mute]")) {
    vscode.postMessage({ type: "voiceMute", muted: !voice.muted });
  } else if (hit("[data-voice-close]")) {
    voiceSetup = null;
    if (voice.active) vscode.postMessage({ type: "voiceStop" });
    renderVoice();
  } else if (hit("[data-voice-orb]") && voice.phase === "speaking") {
    vscode.postMessage({ type: "voiceInterrupt" });
  } else if (hit("[data-voice-add-key]")) {
    voiceSetup = null;
    renderVoice();
    popover = { kind: "models", catalog: null, index: 0, filter: "", provider: "openai", tabs: [] };
    setupForm = "openai";
    renderPopover();
    vscode.postMessage({ type: "requestModels", provider: "openai" });
  } else if (hit("#model-button")) {
    if (popover?.kind === "models") {
      closePopover();
    } else {
      popover = { kind: "models", catalog: null, index: 0, filter: "", provider: null, tabs: [] };
      renderPopover();
      vscode.postMessage({ type: "requestModels" });
    }
  } else if (hit("[data-compact-ask]")) {
    showContextCard("confirm");
  } else if (hit("[data-compact-confirm]")) {
    showContextCard(null);
    vscode.postMessage({ type: "slashCommand", id: "compact" });
  } else if (hit("[data-compact-cancel]")) {
    showContextCard(null);
  } else if (hit("#jump")) {
    scrollToBottom();
    updateJump();
  } else if (hit("[data-open-history]")) {
    openHistory();
  } else if (hit("[data-close-history]")) {
    closeHistory();
  } else if (hit("[data-stop-all]")) {
    vscode.postMessage({ type: "stopAll" });
  } else if (hit("[data-history-new]")) {
    closeHistory();
    vscode.postMessage({ type: "newThread" });
  } else if (hit("[data-new-thread]")) {
    vscode.postMessage({ type: "newThread" });
  } else if (hit("[data-install]")) {
    vscode.postMessage({ type: "installEngine" });
  } else if (hit("[data-locate]")) {
    vscode.postMessage({ type: "locateBinary" });
  } else if (hit("[data-retry]")) {
    vscode.postMessage({ type: "retryConnection" });
  } else if (hit("[data-doctor]")) {
    vscode.postMessage({ type: "runDoctor" });
  } else if (hit("[data-logs]")) {
    vscode.postMessage({ type: "showLogs" });
  } else if (hit("[data-open-folder]")) {
    vscode.postMessage({ type: "openFolder" });
  } else if (hit("[data-remove-skill]")) {
    pendingSkill = null;
    renderAttachments();
  } else if (hit("[data-toggle-group]")) {
    const head = hit("[data-toggle-group]") as HTMLElement;
    const group = groupOf(head);
    const key = head.dataset.toggleGroup ?? "";
    groupOpen.set(key, !group?.classList.contains("open"));
    refreshGroup(group);
  } else if (hit("[data-toggle-plan]")) {
    planOpen = !planOpen;
    renderPlan();
  } else if (hit("[data-toggle-active]")) {
    includeActiveFile = !includeActiveFile;
    renderAttachments();
  } else if (hit("[data-change-provider]")) {
    // The model menu is where providers are switched and set up, all inline.
    popover = { kind: "models", catalog: null, index: 0, filter: "", provider: null, tabs: [] };
    renderPopover();
    vscode.postMessage({ type: "requestModels" });
  } else {
    onDataClick(target, hit);
  }
}

function onDataClick(target: HTMLElement, hit: (selector: string) => HTMLElement | null): void {
  const setup = hit("[data-setup]")?.dataset.setup;
  const chatMode = hit("[data-chat-mode]")?.dataset.chatMode as ChatMode | undefined;
  const permission = hit("[data-permission]")?.dataset.permission as PermissionLevel | undefined;
  const effort = hit("[data-effort]");
  const model = hit("[data-model]")?.dataset.model;
  const pick = hit("[data-pick]")?.dataset.pick;
  const starter = hit("[data-starter]")?.dataset.starter;
  const toggle = hit("[data-toggle]")?.dataset.toggle;
  const copyIndex = hit("[data-copy-index]")?.dataset.copyIndex;
  const insertIndex = hit("[data-insert-index]")?.dataset.insertIndex;
  const diffRow = hit("[data-diff-path]");
  const restore = hit("[data-restore]")?.dataset.restore;
  const review = hit("[data-review]")?.dataset.review;
  const errorAction = hit("[data-error-action]")?.dataset.errorAction;
  const removeAttachment = hit("[data-remove-attachment]")?.dataset.removeAttachment;
  const resume = hit("[data-resume]")?.dataset.resume;
  const rename = hit("[data-rename]")?.dataset.rename;
  const remove = hit("[data-delete]")?.dataset.delete;
  const approval = hit("[data-approval-id]");
  const reviewToggle = hit("[data-review-toggle]");
  const revertHunk = hit("[data-revert-hunk]");
  const undoFile = hit("[data-undo-file]");

  if (reviewToggle) {
    const key = reviewToggle.dataset.reviewToggle ?? "";
    if (expanded.has(key)) {
      expanded.delete(key);
    } else {
      expanded.add(key);
    }
    rerenderEntry(reviewToggle.dataset.reviewEntry ?? "");
  } else if (revertHunk) {
    vscode.postMessage({
      type: "revertHunks",
      entryId: revertHunk.dataset.reviewEntry ?? "",
      path: revertHunk.dataset.reviewPath ?? "",
      hunks: [Number(revertHunk.dataset.revertHunk)],
    });
  } else if (undoFile) {
    vscode.postMessage({
      type: "undoFile",
      entryId: undoFile.dataset.reviewEntry ?? "",
      path: undoFile.dataset.reviewPath ?? "",
    });
  } else if (hit("[data-ob-step]")) {
    onboardStep = hit("[data-ob-step]")?.dataset.obStep === "connect" ? "connect" : "welcome";
    gateError = null;
    setupForm = onboardStep === "connect" && connectKind === "apiKey" ? (setupOptions.find((option) => option.kind === "apiKey")?.id ?? null) : null;
    lastGate = "";
    renderGate();
  } else if (hit("[data-ob-kind]")) {
    connectKind = hit("[data-ob-kind]")?.dataset.obKind === "local" ? "local" : "apiKey";
    setupForm = connectKind === "apiKey" ? (setupOptions.find((option) => option.kind === "apiKey")?.id ?? null) : null;
    gateError = null;
    lastGate = "";
    renderGate();
  } else if (hit("[data-setup-form]")) {
    const id = hit("[data-setup-form]")?.dataset.setupForm ?? null;
    // In onboarding a provider pill stays chosen; elsewhere a second click closes its form.
    openSetupForm(setupForm === id && !hit(".ob-provider") ? null : id);
  } else if (hit("[data-gate-submit]")) {
    submitGateField(hit("[data-gate-submit]")?.dataset.gateSubmit ?? "key");
  } else if (hit("[data-setup-refresh]")) {
    if (popover?.kind === "models" && popover.provider) {
      popover.catalog = null;
      renderPopover();
      vscode.postMessage({ type: "requestModels", provider: popover.provider });
    } else {
      setupForm = null;
    }
    vscode.postMessage({ type: "requestSetupOptions" });
  } else if (setup) {
    if (setup === "ditfa") {
      vscode.postMessage({ type: "signIn" });
    } else {
      vscode.postMessage({ type: "setupProvider", id: setup });
    }
  } else if (chatMode) {
    vscode.postMessage({ type: "setChatMode", mode: chatMode });
    if (modeWrites(chatMode)) {
      // Stay open: the permission levels appear under Auto and Agent.
      state.header.chatMode = chatMode;
      popover = { kind: "modes", index: CHAT_MODES.length + PERMISSIONS.findIndex((level) => level.id === state.header.permission) };
      renderPopover();
    } else {
      closePopover();
    }
  } else if (permission) {
    closePopover();
    vscode.postMessage({ type: "setPermission", level: permission });
  } else if (insertIndex !== undefined) {
    const entryId = hit("[data-entry-id]")?.dataset.entryId;
    const code = entryId ? codeBlocks.get(entryId)?.[Number(insertIndex)] : undefined;
    if (code !== undefined) {
      vscode.postMessage({ type: "insertCode", text: code });
    }
  } else if (effort) {
    chooseModel(effort.dataset.model ?? "", effort.dataset.effort ?? null);
  } else if (model) {
    chooseModel(model, null);
  } else if (pick !== undefined) {
    pickSuggestion(Number(pick));
  } else if (hit("[data-continue]")) {
    // Sends the request without losing what the user is typing.
    const draft = composer.value;
    composer.value = hit("[data-continue]")?.dataset.continue ?? "Continue.";
    submit();
    if (draft.trim()) {
      composer.value = draft;
      composer.dispatchEvent(new Event("input"));
    }
  } else if (starter) {
    composer.value = starter;
    submit();
  } else if (toggle) {
    if (expanded.has(toggle)) {
      expanded.delete(toggle);
    } else {
      expanded.add(toggle);
    }
    rerenderEntry(hit("[data-toggle]")?.dataset.toggleEntry ?? toggle);
  } else if (copyIndex !== undefined) {
    const entryId = hit("[data-entry-id]")?.dataset.entryId;
    const code = entryId ? codeBlocks.get(entryId)?.[Number(copyIndex)] : undefined;
    const button = target.closest("button");
    if (code !== undefined && button) {
      vscode.postMessage({ type: "copy", text: code });
      button.textContent = "Copied";
      window.setTimeout(() => {
        button.textContent = "Copy";
      }, 1200);
    }
  } else if (diffRow) {
    vscode.postMessage({
      type: "openDiff",
      entryId: diffRow.dataset.diffEntry ?? "",
      path: diffRow.dataset.diffPath ?? "",
    });
  } else if (hit("[data-rewind-ask]")) {
    const turnId = hit("[data-rewind-ask]")?.dataset.rewindAsk ?? null;
    const previous = rewindAsk;
    rewindAsk = rewindAsk === turnId ? null : turnId;
    rerenderTurnCards(previous, turnId);
    if (rewindAsk) document.querySelector<HTMLElement>("[data-rewind-cancel]")?.focus({ preventScroll: true });
  } else if (hit("[data-rewind-cancel]")) {
    const previous = rewindAsk;
    rewindAsk = null;
    rerenderTurnCards(previous);
  } else if (hit("[data-rewind-confirm]")) {
    const turnId = hit("[data-rewind-confirm]")?.dataset.rewindConfirm ?? "";
    rewindAsk = null;
    rerenderTurnCards(turnId);
    if (turnId) vscode.postMessage({ type: "restoreCheckpoint", turnId, confirmed: true });
  } else if (hit("[data-info-entry]")) {
    const id = hit("[data-info-entry]")?.dataset.infoEntry ?? "";
    if (infoOpen.has(id)) infoOpen.delete(id);
    else infoOpen.add(id);
    rerenderEntry(id);
  } else if (restore) {
    vscode.postMessage({ type: "restoreCheckpoint", turnId: restore });
  } else if (review) {
    vscode.postMessage({ type: "reviewTurn", turnId: review });
  } else if (errorAction) {
    vscode.postMessage({ type: "errorAction", action: errorAction as "retry" });
  } else if (removeAttachment !== undefined) {
    attachments.splice(Number(removeAttachment), 1);
    renderAttachments();
    saveDraft();
  } else if (resume) {
    vscode.postMessage({ type: "resumeThread", threadId: resume });
    closeHistory();
  } else if (rename) {
    startRename(rename);
  } else if (remove) {
    if (confirmingDelete === remove) {
      confirmingDelete = null;
      vscode.postMessage({ type: "deleteThread", threadId: remove });
    } else {
      confirmingDelete = remove;
      renderHistory();
    }
  } else if (approval) {
    handleApprovalClick(approval, target);
  }
}

function startRename(threadId: string): void {
  const row = document.querySelector(`[data-resume="${CSS.escape(threadId)}"]`);
  const thread = threads?.find((item) => item.id === threadId);
  if (!row || !thread) {
    return;
  }
  const input = document.createElement("input");
  input.className = "pop-search";
  input.value = thread.title;
  row.replaceWith(input);
  input.focus();
  input.select();
  const commit = () => {
    const title = input.value.trim();
    if (title && title !== thread.title) {
      thread.title = title;
      vscode.postMessage({ type: "renameThread", threadId, title });
    }
    renderHistory();
  };
  input.addEventListener("blur", commit, { once: true });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      input.blur();
    }
  });
}

function chooseModel(model: string, effort: string | null): void {
  const catalog = popover?.kind === "models" ? popover.catalog : null;
  const choice = catalog?.models.find((item) => item.id === model);
  const provider = catalog && catalog.provider && catalog.provider !== catalog.activeProvider ? catalog.provider : undefined;
  vscode.postMessage({ type: "selectModel", model, effort, ...(provider ? { provider } : {}) });
  // Stay open when a model offers effort levels, so the choice is one click away.
  if (effort === null && choice && choice.efforts.length > 1 && popover?.kind === "models") {
    state.header.model = model;
    renderPopover();
    return;
  }
  closePopover();
  composer.focus();
}

function handleApprovalClick(node: HTMLElement, target: HTMLElement): void {
  const id = node.dataset.approvalId ?? "";
  const kind = node.dataset.approvalKind ?? "";
  const answer = (value: ApprovalAnswer) => {
    vscode.postMessage({ type: "approval", answer: value });
    node.classList.add("answered");
  };

  const decision = target.closest<HTMLElement>("[data-decision]")?.dataset.decision;
  if (decision) {
    if (kind === "fileChange") {
      const skip = unticked(node);
      answer({ id, kind, decision: decision as "accept", ...(skip.length > 0 ? { skip } : {}) });
    } else if (kind === "command") {
      answer({ id, kind, decision: decision as "accept" });
    } else if (kind === "permissions" || kind === "elicitation") {
      answer({ id, kind, decision: decision as "accept" });
    }
    return;
  }
}

/** Hunks left unticked on an approval card, grouped by file. */
function unticked(card: HTMLElement): { path: string; hunks: number[] }[] {
  const byPath = new Map<string, number[]>();
  for (const box of card.querySelectorAll<HTMLInputElement>("input[data-hunk-pick]")) {
    if (!box.checked) {
      const path = box.dataset.hunkPath ?? "";
      byPath.set(path, [...(byPath.get(path) ?? []), Number(box.dataset.hunkPick)]);
    }
  }
  return [...byPath].map(([path, hunks]) => ({ path, hunks }));
}

/** Keeps the Apply button honest about how much of the edit it will keep. */
function syncApprovalButtons(card: HTMLElement): void {
  const boxes = [...card.querySelectorAll<HTMLInputElement>("input[data-hunk-pick]")];
  if (boxes.length === 0) {
    return;
  }
  const kept = boxes.filter((box) => box.checked).length;
  const apply = card.querySelector<HTMLButtonElement>('button[data-decision="accept"]');
  if (apply) {
    apply.textContent = kept === boxes.length ? "Apply" : `Apply ${kept} of ${boxes.length}`;
    apply.disabled = kept === 0;
  }
}

function submit(delivery: "auto" | "steer" = "auto", fromKey = false): void {
  suggestionToken += 1;
  const text = composer.value.trim();
  if (text.length === 0) {
    const table = runningTable();
    // Only the Stop button stops a team: a habitual Enter in the empty composer must not throw away a long run.
    if (table && !fromKey) {
      stopTable(table);
    } else if (table) {
      return;
    } else if (state.turnActive) {
      vscode.postMessage({ type: "interrupt" });
    }
    return;
  }
  if (state.header.connection !== "ready") {
    return;
  }

  const command = /^\/(\S+)$/.exec(text)?.[1];
  const builtin = slashCommands.find((item) => item.kind === "builtin" && item.label === command);
  if (builtin) {
    vscode.postMessage({ type: "slashCommand", id: builtin.id });
  } else {
    vscode.postMessage({
      type: "send",
      text,
      attachments: [...attachments],
      skill: pendingSkill,
      includeActiveFile,
      delivery,
    });
  }

  composer.value = "";
  attachments = [];
  pendingSkill = null;
  promptCursor = -1;
  closePopover();
  renderAttachments();
  autoGrow();
  saveDraft();
  renderToolbar();
}

function updateSuggestions(): void {
  const upToCursor = composer.value.slice(0, composer.selectionStart);

  const slash = /^\/([^\s]*)$/.exec(upToCursor);
  if (slash) {
    const query = (slash[1] ?? "").toLowerCase();
    const label = (item: (typeof slashCommands)[number]) => item.label.toLowerCase().replace(/^\//, "");
    const items = slashCommands
      .filter((item) => label(item).includes(query))
      .sort((a, b) => Number(!label(a).startsWith(query)) - Number(!label(b).startsWith(query)))
      .slice(0, 12);
    popover = items.length > 0 ? { kind: "slash", items, index: 0 } : null;
    renderPopover();
    return;
  }

  const mention = /(?:^|[\s\u200c])@([^\s@]*)$/.exec(upToCursor);
  if (!mention) {
    // A search still on its way must not open a list the user has typed past.
    suggestionToken += 1;
    if (popover?.kind === "files" || popover?.kind === "slash") {
      closePopover();
    }
    return;
  }
  suggestionToken += 1;
  vscode.postMessage({
    type: "requestFileSuggestions",
    token: String(suggestionToken),
    query: mention[1] ?? "",
  });
}

function pickSuggestion(index: number): void {
  suggestionToken += 1;
  if (popover?.kind === "files") {
    const item = popover.items[index];
    if (item) {
      const cursor = composer.selectionStart;
      const before = composer.value.slice(0, cursor).replace(/@[^\s@]*$/, "");
      const after = composer.value.slice(cursor);
      composer.value = `${before}${after}`;
      composer.selectionStart = before.length;
      composer.selectionEnd = before.length;
      addAttachment({ kind: item.kind, path: item.path, label: item.label });
    }
  } else if (popover?.kind === "slash") {
    const item = popover.items[index];
    // Only the "/name" being typed goes; the rest of the message stays.
    const rest = composer.value.slice(composer.selectionStart).replace(/^\s+/, "");
    if (item?.kind === "builtin") {
      composer.value = rest;
      vscode.postMessage({ type: "slashCommand", id: item.id });
    } else if (item?.path) {
      pendingSkill = { name: item.label, path: item.path };
      composer.value = rest;
      renderAttachments();
    }
  }
  closePopover();
  autoGrow();
  saveDraft();
  composer.focus();
}

function insertText(text: string, atCursor = false): void {
  if (atCursor) {
    const start = composer.selectionStart;
    composer.setRangeText(text, start, composer.selectionEnd, "end");
  } else {
    const separator = composer.value.trim().length > 0 ? "\n\n" : "";
    composer.value = `${composer.value}${separator}${text}`;
    composer.selectionStart = composer.value.length;
    composer.selectionEnd = composer.value.length;
  }
  autoGrow();
  saveDraft();
  composer.focus();
}

/** A dictated phrase at the cursor, spaced like typed words (see `joinDictation`). */
function insertDictated(text: string): void {
  const phrase = text.trim();
  // Cancelled: words still on their way from the last phrase are dropped with the rest.
  if (!phrase || dictation.discard) return;
  const start = composer.selectionStart;
  composer.setRangeText(joinDictation(composer.value.slice(0, start), phrase), start, composer.selectionEnd, "end");
  autoGrow();
  saveDraft();
  renderToolbar();
}

function autoGrow(): void {
  composer.style.height = "auto";
  composer.style.height = `${Math.min(composer.scrollHeight, 240)}px`;
}

function isNearBottom(): boolean {
  return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
}

function scrollToBottom(): void {
  scroll.scrollTop = scroll.scrollHeight;
}

function updateJump(): void {
  (document.getElementById("jump") as HTMLElement).hidden = isNearBottom();
}


/** What stands between a signed-in user and Ditfa models: their plan. Offer the upgrade, and the way around it. */
function renderBanner(): void {
  const host = document.getElementById("banner") as HTMLElement;
  const { ditfa, provider, connection } = state.header;
  const show = connection === "ready" && provider === "ditfa" && ditfa.signedIn && ditfa.modelsIncluded === false;
  host.hidden = !show;
  if (!show) {
    host.innerHTML = "";
    return;
  }
  const next = ditfa.upgrade?.planLabel ?? "Plus";
  host.innerHTML = `
    <div class="banner-text">
      <strong>No Ditfa model is on your plan yet</strong>
      <span>You are on ${escapeHtml(ditfa.planLabel ?? "Free")}. Upgrade to ${escapeHtml(next)}, or keep going with your own API key or a local model.</span>
    </div>
    <div class="banner-actions">
      <button class="primary small" type="button" data-open-upgrade>${icons.sparkles}<span>Get ${escapeHtml(next)}</span></button>
      <button class="ghost-button" type="button" data-change-provider>Use my own key</button>
    </div>`;
}

function renderQueue(): void {
  const host = document.getElementById("queue") as HTMLElement;
  host.hidden = state.queue.length === 0;
  if (state.queue.length === 0) {
    host.innerHTML = "";
    return;
  }
  const rows = state.queue
    .map(
      (item, index) => `
      <div class="queue-row">
        <span class="queue-index">${whole(index + 1)}</span>
        <span class="queue-text" dir="auto" title="${escapeHtml(item.text)}">${escapeHtml(item.text.split("\n")[0] ?? "")}</span>
        ${item.attachments.length ? `<span class="queue-attachments">+${whole(item.attachments.length)}</span>` : ""}
        <button class="row-icon" type="button" data-queue-now="${escapeHtml(item.id)}" title="Send now, into the running turn">${icons.bolt}</button>
        <button class="row-icon" type="button" data-queue-edit="${escapeHtml(item.id)}" title="Edit">${icons.pencil}</button>
        <button class="row-icon" type="button" data-queue-remove="${escapeHtml(item.id)}" title="Remove">${icons.close}</button>
      </div>`,
    )
    .join("");
  host.innerHTML = `
    <div class="queue-head">
      ${icons.queue}<span>${state.queuePaused ? "Queue paused" : "Up next"} · ${whole(state.queue.length)}</span>
      <span class="spacer"></span>
      ${state.queuePaused ? `<button class="ghost-button" type="button" data-queue-resume>${icons.play}<span>Resume</span></button>` : ""}
      <button class="ghost-button" type="button" data-queue-clear>Clear</button>
    </div>
    ${rows}`;
}

/** Voice mode's screen, when it is open for setup (nothing to talk with yet): the reason to show. */
let voiceSetup: string | null = null;
/** What the voice screen was last drawn for, so level updates only move the orb. */
let voiceScreenKey = "";

function renderVoice(): void {
  renderDictationBar();
  renderVoiceScreen();
}

/** The offline dictation setup card is open above the composer. */
let dictationSetupOpen = false;
/** Ditfa Voice was picked in the card; dictation starts once the host has switched to it. */
let dictationFreePending = false;

/**
 * Dictation stays in the composer. While it runs: a slim bar with the level, the last phrase typed, and a check
 * to finish. Before it is set up: a card that sets up offline dictation in place.
 */
function renderDictationBar(): void {
  const bar = document.getElementById("voice-bar") as HTMLElement;
  const toolbar = document.getElementById("toolbar") as HTMLElement;
  const local = state.header.voice.local;
  if (dictationSetupOpen && (local.state === "ready" || (dictationFreePending && state.header.voice.dictation))) {
    // Set up while the card was open: start talking right away.
    dictationSetupOpen = false;
    dictationFreePending = false;
    window.setTimeout(() => startVoice("dictation"), 0);
  }
  const dictating = voice.mode === "dictation" && (voice.active || voice.phase === "error");
  bar.hidden = !dictating && !dictationSetupOpen;
  toolbar.classList.toggle("voice-on", dictating && voice.active);
  bar.classList.toggle("error", dictating && voice.phase === "error");
  bar.classList.toggle("setup", !dictating && dictationSetupOpen);
  if (!dictating && dictationSetupOpen) {
    bar.innerHTML = dictationSetupCard();
    renderToolbar();
    return;
  }
  if (!dictating) {
    bar.innerHTML = "";
    renderToolbar();
    return;
  }
  const listening = voice.phase === "listening";
  const status =
    voice.phase === "connecting"
      ? "Starting the microphone…"
      : listening
        ? "Listening"
        : voice.phase === "transcribing"
          ? "Writing it down…"
          : voice.phase === "error"
            ? (voice.error ?? "Dictation stopped")
            : "";
  const fix =
    voice.phase === "error" && !state.header.voice.dictation && local.state !== "installing"
      ? `<button class="ghost-button" type="button" data-dictation-setup>Set up offline dictation</button>`
      : "";
  if (voice.phase === "error") {
    bar.innerHTML = `
      <span class="dict-status error" dir="auto">${icons.warn}<span>${escapeHtml(status)}</span></span>
      ${fix}
      <button class="dict-btn" type="button" data-voice-stop aria-label="Close">${icons.close}</button>`;
    renderToolbar();
    return;
  }
  const wave = dictation.levels
    .map((level) => `<span style="transform:scaleY(${Math.max(0.12, Math.min(1, level)).toFixed(2)})"></span>`)
    .join("");
  const where = voice.source === "browser" ? " · microphone in your browser window" : "";
  bar.innerHTML = `
    <button class="dict-btn cancel" type="button" data-dictation-discard title="Cancel: remove what was dictated (Esc)" aria-label="Cancel dictation">${icons.close}</button>
    <div class="dict-track${listening ? " live" : ""}">
      <span class="dict-rec" aria-hidden="true"></span>
      <span class="dict-wave" aria-hidden="true">${wave}</span>
      <span class="dict-time" id="dict-time">${formatClock(dictation.startedAt)}</span>
    </div>
    <button class="dict-btn done" type="button" data-voice-stop title="Done: keep the text (Enter)" aria-label="Done">${icons.check}</button>
    <button class="dict-btn send" type="button" data-dictation-send title="Send it" aria-label="Stop and send">${icons.send}</button>
    ${voice.interim ? `<div class="dict-interim" dir="auto" aria-live="polite">${escapeHtml(voice.interim)}…</div>` : ""}
    <div class="dict-status" role="status" dir="auto">${voice.phase === "transcribing" ? sparkle("Writing", 11) : ""}<span>${escapeHtml(status)}${escapeHtml(voice.backend ? ` · ${voice.backend}` : "")}${escapeHtml(where)}</span></div>`;
  renderToolbar();
}

/** One dictation run: when it started, the text before it (for Cancel), the meter's recent levels. */
const dictation = {
  startedAt: 0,
  baseline: null as string | null,
  discard: false,
  sendWhenDone: false,
  levels: Array.from({ length: 32 }, () => 0.12),
  clock: 0,
};

/** Notes when dictation starts and ends: Cancel needs the text before it, Send waits for the last words. */
function trackDictation(was: VoiceView): void {
  const on = voice.mode === "dictation" && voice.active;
  const wasOn = was.mode === "dictation" && was.active;
  if (on && !wasOn) {
    dictation.startedAt = Date.now();
    dictation.baseline = composer.value;
    dictation.discard = false;
    dictation.sendWhenDone = false;
    dictation.levels = dictation.levels.map(() => 0.12);
    window.clearInterval(dictation.clock);
    dictation.clock = window.setInterval(() => {
      const clock = document.getElementById("dict-time");
      if (clock) clock.textContent = formatClock(dictation.startedAt);
    }, 500);
  }
  if (on) {
    dictation.levels.shift();
    dictation.levels.push(voice.phase === "listening" ? Math.min(1, voice.level * 1.8) : 0.12);
  }
  if (!on && wasOn) {
    window.clearInterval(dictation.clock);
    dictation.baseline = null;
    if (dictation.sendWhenDone && !dictation.discard) {
      dictation.sendWhenDone = false;
      if (composer.value.trim()) window.setTimeout(() => submit(), 0);
    }
    composer.focus();
  }
}

/** Cancel: stop listening and put the message box back as it was before dictating. */
function discardDictation(): void {
  dictation.discard = true;
  if (dictation.baseline !== null) {
    composer.value = dictation.baseline;
    autoGrow();
    saveDraft();
  }
  vscode.postMessage({ type: "voiceStop" });
}

function formatClock(since: number): string {
  const seconds = since ? Math.max(0, Math.floor((Date.now() - since) / 1000)) : 0;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Offline dictation: what it is, the two models, and the setup's progress, all in the composer. */
function dictationSetupCard(): string {
  const local = state.header.voice.local;
  const close = `<button class="tool icon-only dict-close" type="button" data-dictation-close aria-label="Close">${icons.close}</button>`;
  const head = `<div class="dict-head"><span class="dict-icon">${icons.mic}</span><span class="dict-title"><strong>Dictation</strong>
    <small>Free on every plan. Use Ditfa Voice right away, or download a model to dictate offline and privately.</small></span>${close}</div>`;
  // Ditfa Voice runs through the account, so signed out the same choice signs in first.
  const signedIn = state.header.ditfa.signedIn;
  const free = `<button class="dict-option free" type="button" ${signedIn ? "data-dictation-free" : "data-sign-in"}${dictationFreePending ? ' aria-busy="true"' : ""}>
      <span class="dict-option-title">Ditfa Voice<span class="dict-badge">Free</span></span>
      <small>${signedIn ? "Ditfa's own model, online, in many languages. Nothing to download." : "Sign in to your Ditfa account to use Ditfa's own model, free and online."}</small><span class="dict-size">${signedIn ? "Online" : "Sign in"}</span></button>`;
  const recorder = local.recorderProblem
    ? `<p class="dict-note warn">${icons.warn}<span>Microphone: ${escapeHtml(local.recorderProblem)}${local.canInstall ? " Setup installs sox to record instead." : ""}</span></p>`
    : "";
  if (local.state === "installing") {
    const percent = local.percent;
    return `${head}<div class="dict-progress">
      <div class="progress${percent === null ? " indeterminate" : ""}"><div class="progress-fill" style="width:${percent === null ? 35 : whole(percent, 100)}%"></div></div>
      <div class="dict-progress-row"><span>${escapeHtml(local.step ?? "Setting up…")}${percent === null ? "" : ` ${whole(percent, 100)}%`}</span>
      <button class="ghost-button" type="button" data-dictation-cancel>Cancel</button></div></div>`;
  }
  const option = (id: "accurate" | "fast", title: string, size: string, detail: string, recommended: boolean) =>
    `<button class="dict-option${recommended ? " recommended" : ""}" type="button" data-dictation-install="${id}">
      <span class="dict-option-title">${escapeHtml(title)}${recommended ? `<span class="dict-badge">Recommended</span>` : ""}</span>
      <small>${escapeHtml(detail)}</small><span class="dict-size">${escapeHtml(size)}</span></button>`;
  const choices = local.canInstall
    ? `<div class="dict-options">
        ${free}
        ${option("accurate", "Offline · Accurate", "574 MB", "Every major language, Persian and Arabic included. Fast on Apple Silicon.", true)}
        ${option("fast", "Offline · Fast", "82 MB", "Quickest on any computer; best for English.", false)}
      </div>`
    : `<div class="dict-options">${free}</div><p class="dict-note">${escapeHtml(local.installHint ?? "Install whisper.cpp to dictate offline.")}</p>`;
  const error = local.error ? `<p class="dict-note error" role="alert">${icons.warn}<span>${escapeHtml(local.error)}</span></p>` : "";
  const cloud = state.header.voice.backend
    ? ""
    : `<p class="dict-alt">Or dictate through <button class="link" type="button" data-sign-in>your Ditfa plan</button> or <button class="link" type="button" data-voice-add-key>an OpenAI key</button>.</p>`;
  return `${head}${error}${recorder}${choices}<p class="dict-alt">Offline models download once and are checked against their published checksum.</p>${cloud}`;
}

/** Voice mode: the whole panel becomes a conversation with Ditfa, like Ditfa's own voice mode. */
function renderVoiceScreen(): void {
  const host = document.getElementById("voice-mode") as HTMLElement;
  if (voiceSetup !== null && state.header.voice.conversation) {
    // Signed in or a key was added while the screen was open: start talking right away.
    voiceSetup = null;
    voiceIo.unlock();
    vscode.postMessage({ type: "voiceStart", mode: "conversation" });
  }
  const conversing = voice.mode === "conversation" && (voice.active || voice.phase === "error");
  const open = conversing || voiceSetup !== null;
  host.hidden = !open;
  root.classList.toggle("voice-open", open);
  if (!open) {
    host.innerHTML = "";
    voiceScreenKey = "";
    return;
  }
  host.style.setProperty("--level", (voice.muted ? 0 : Math.min(1, voice.level * 1.6)).toFixed(3));

  const key = `${voiceSetup ?? ""}|${voice.phase}|${voice.muted}|${voice.transcript}|${voice.answer}|${voice.error ?? ""}|${voice.backend ?? ""}`;
  if (key === voiceScreenKey) {
    return;
  }
  voiceScreenKey = key;

  if (voiceSetup !== null) {
    const signedIn = state.header.ditfa.signedIn;
    host.innerHTML = `
      <div class="vm-top"><span class="vm-badge">Voice mode</span></div>
      <div class="vm-center">
        <div class="vm-ring"><button class="vm-orb idle" type="button" aria-hidden="true" tabindex="-1"></button></div>
        <p class="vm-status">Talk with Ditfa</p>
        <p class="vm-note">${escapeHtml(voiceSetup)}</p>
        <div class="vm-setup">
          ${signedIn ? (state.header.voice.upgradeUrl ? `<button class="vm-pill primary" type="button" data-open-upgrade>${icons.sparkles}<span>Upgrade for voice</span></button>` : "") : `<button class="vm-pill primary" type="button" data-sign-in>${icons.sparkles}<span>Sign in with Ditfa</span></button>`}
          <button class="vm-pill" type="button" data-voice-add-key>${icons.key}<span>Use my OpenAI key</span></button>
        </div>
      </div>
      <div class="vm-controls"><button class="vm-close" type="button" data-voice-close aria-label="Close">${icons.close}</button></div>`;
    return;
  }

  const status =
    voice.phase === "connecting"
      ? "Connecting…"
      : voice.muted
        ? "Microphone off"
        : voice.phase === "listening"
          ? "Listening…"
          : voice.phase === "transcribing"
            ? "Got it…"
            : voice.phase === "thinking"
              ? "Thinking…"
              : voice.phase === "speaking"
                ? "Speaking"
                : voice.phase === "error"
                  ? "Voice stopped"
                  : "";
  const hint =
    voice.phase === "error"
      ? (voice.error ?? "")
      : voice.phase === "speaking"
        ? "Talk or tap the circle to interrupt"
        : voice.source === "browser"
          ? "Your microphone is in a browser window. Keep it open while you talk."
          : "";
  host.innerHTML = `
    <div class="vm-top"><span class="vm-badge">Voice mode${voice.backend ? ` · ${escapeHtml(voice.backend)}` : ""}</span></div>
    <div class="vm-center">
      <div class="vm-ring"><button class="vm-orb ${token(voice.phase)}${voice.muted ? " muted" : ""}" type="button" data-voice-orb
        aria-label="${voice.phase === "speaking" ? "Interrupt" : status}"></button></div>
      <p class="vm-status" role="status">${escapeHtml(status)}</p>
      ${hint ? `<p class="vm-note${voice.phase === "error" ? " error" : ""}">${escapeHtml(hint)}</p>` : ""}
      ${voice.transcript ? `<p class="vm-line you" dir="auto"><span>You</span>${escapeHtml(voice.transcript)}</p>` : ""}
      ${voice.answer ? `<p class="vm-line ditfa" dir="auto"><span>Ditfa</span>${escapeHtml(voice.answer)}</p>` : ""}
    </div>
    <div class="vm-controls">
      <button class="vm-mic${voice.muted ? " off" : ""}" type="button" data-voice-mute aria-pressed="${voice.muted}"
        aria-label="${voice.muted ? "Turn the microphone on" : "Mute the microphone"}">${voice.muted ? icons.micOff : icons.mic}</button>
      <button class="vm-close" type="button" data-voice-close aria-label="End voice mode">${icons.close}</button>
    </div>`;
}

function startVoice(mode: "dictation" | "conversation"): void {
  // Voice mode and dictation use the same speaker and microphone: reading an answer stops first.
  stopReading();
  const available = mode === "dictation" ? state.header.voice.dictation : state.header.voice.conversation;
  if (!available) {
    if (mode === "conversation") {
      // Voice mode opens anyway and says what it needs, with the way to set it up right there.
      voiceSetup = state.header.voice.reason ?? "Sign in to Ditfa, or add an OpenAI API key, to talk with Ditfa.";
      renderVoice();
      return;
    }
    // Dictation sets itself up in place: offline, free, no account.
    dictationSetupOpen = true;
    renderVoice();
    return;
  }
  voiceSetup = null;
  voiceIo.unlock();
  vscode.postMessage({ type: "voiceStart", mode });
}

function openRoundTable(): void {
  if (popover?.kind === "roundtable") {
    closePopover();
    return;
  }
  const text = composer.value.trim();
  popover = parkedSheet ?? {
    kind: "roundtable",
    options: null,
    selected: [],
    mode: tableMode,
    error: null,
    note: null,
    motion: text,
    prefill: text,
    filter: "",
    pending: null,
  };
  parkedSheet = null;
  renderPopover();
  document.getElementById("rt-motion")?.focus();
  if (!popover.options) vscode.postMessage({ type: "requestRoundTableOptions" });
}

function onAttachItem(item: string): void {
  closePopover();
  switch (item) {
    case "mode":
      popover = { kind: "modes", index: CHAT_MODES.findIndex((mode) => mode.id === state.header.chatMode) };
      renderPopover();
      return;
    case "context":
      showContextCard(contextCard === "info" ? null : "info");
      return;
    case "advisor":
      openAdvisor();
      return;
    case "files":
      vscode.postMessage({ type: "pickFiles" });
      return;
    case "commands":
    case "skills":
      // The list opens whatever is in the box; a "/" only goes in when the box is empty.
      if (!composer.value.trim()) insertText("/", true);
      composer.focus();
      popover = slashCommands.length ? { kind: "slash", items: slashCommands.slice(0, 12), index: 0 } : null;
      renderPopover();
      return;
    case "reference": {
      const before = composer.value.slice(0, composer.selectionStart);
      insertText(before && !/\s$/.test(before) ? " @" : "@", true);
      updateSuggestions();
      return;
    }
    case "selection":
      vscode.postMessage({ type: "attachActiveEditor" });
      return;
    case "image":
      composer.focus();
      return;
    case "roundtable":
      openRoundTable();
      return;
    case "settings":
      vscode.postMessage({ type: "openProfile" });
      return;
  }
}

/** Clicks on the account chip, the banner, the sign-in card, the queue and message actions. */
function onAccountOrQueueClick(hit: (selector: string) => HTMLElement | null): boolean {
  if (onRoundTableClick(hit)) {
    return true;
  }
  if (hit("[data-sign-in]")) {
    vscode.postMessage({ type: "signIn" });
  } else if (hit("[data-paste-code]")) {
    pasteOpen = true;
    gateDraft = "";
    gateError = null;
    lastGate = "";
    renderGate();
  } else if (hit("[data-cancel-sign-in]")) {
    vscode.postMessage({ type: "cancelSignIn" });
  } else if (hit("[data-open-profile]")) {
    const section = hit("[data-open-profile]")?.dataset.openProfile;
    closePopover();
    vscode.postMessage({ type: "openProfile", ...(section ? { section } : {}) });
  } else if (hit("[data-open-upgrade]")) {
    closePopover();
    vscode.postMessage({ type: "openUpgrade" });
  } else if (hit("[data-queue-now]")) {
    vscode.postMessage({ type: "queueSendNow", id: hit("[data-queue-now]")?.dataset.queueNow ?? "" });
  } else if (hit("[data-queue-edit]")) {
    vscode.postMessage({ type: "queueEdit", id: hit("[data-queue-edit]")?.dataset.queueEdit ?? "" });
  } else if (hit("[data-queue-remove]")) {
    vscode.postMessage({ type: "queueRemove", id: hit("[data-queue-remove]")?.dataset.queueRemove ?? "" });
  } else if (hit("[data-queue-resume]")) {
    vscode.postMessage({ type: "queueResume" });
  } else if (hit("[data-queue-clear]")) {
    vscode.postMessage({ type: "queueClear" });
  } else if (hit("[data-read-entry]")) {
    const entryId = hit("[data-read-entry]")?.dataset.readEntry ?? "";
    if (reading?.entryId === entryId) stopReading();
    else if (entryId) startReading(entryId);
  } else if (hit("[data-copy-entry]")) {
    const button = hit("[data-copy-entry]") as HTMLElement;
    vscode.postMessage({ type: "copyEntry", entryId: button.dataset.copyEntry ?? "" });
    flashCopied(button);
  } else if (hit("[data-edit-entry]")) {
    editing = hit("[data-edit-entry]")?.dataset.editEntry ?? null;
    if (editing) {
      rerenderEntry(editing);
      const input = document.querySelector<HTMLTextAreaElement>(`[data-edit-input="${CSS.escape(editing)}"]`);
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    }
  } else if (hit("[data-edit-cancel]")) {
    const id = editing;
    editing = null;
    if (id) rerenderEntry(id);
  } else if (hit("[data-edit-send]")) {
    sendEdit(hit("[data-edit-send]") as HTMLElement);
  } else if (hit("[data-retry]")) {
    vscode.postMessage({ type: "retryTurn", turnId: hit("[data-retry]")?.dataset.retry ?? "" });
  } else if (hit("[data-plan-action]")) {
    const button = hit("[data-plan-action]") as HTMLElement;
    vscode.postMessage({
      type: "planAction",
      action: button.dataset.planAction as "download" | "save" | "implement",
      entryId: button.dataset.planEntry ?? "",
    });
  } else if (hit("[data-dictation-discard]")) {
    discardDictation();
  } else if (hit("[data-dictation-send]")) {
    dictation.sendWhenDone = true;
    vscode.postMessage({ type: "voiceStop" });
  } else if (hit("[data-voice-stop]")) {
    vscode.postMessage({ type: "voiceStop" });
  } else if (hit("[data-voice-interrupt]")) {
    voiceIo.stopPlayback();
    vscode.postMessage({ type: "voiceInterrupt" });
  } else {
    return false;
  }
  return true;
}

function sendEdit(button: HTMLElement): void {
  const id = button.dataset.editEntryId ?? "";
  const input = document.querySelector<HTMLTextAreaElement>(`[data-edit-input="${CSS.escape(id)}"]`);
  const text = input?.value.trim() ?? "";
  if (!text) {
    return;
  }
  editing = null;
  rerenderEntry(id);
  vscode.postMessage({ type: "editMessage", turnId: button.dataset.editSend ?? "", text });
}

function flashCopied(button: HTMLElement): void {
  button.classList.add("copied");
  const previous = button.innerHTML;
  button.innerHTML = icons.check;
  window.setTimeout(() => {
    button.classList.remove("copied");
    button.innerHTML = previous;
  }, 1200);
}

const TABLE_MODES: { id: RoundTableMode; label: string; icon: string; detail: string }[] = [
  { id: "review", label: "Review", icon: icons.table, detail: "Each model answers blind, they critique and rank each other, the leader writes the verdict." },
  { id: "team", label: "Team", icon: icons.agent, detail: "The leader splits the task, each part goes to the model best at it, then it is reviewed and merged." },
  { id: "code", label: "Code review", icon: icons.search, detail: "Every model reviews your changes blind, they vote on each other's findings, and only what they agree on is shown." },
];

/** Review and code review compare models, so they need two; a team can be one model working alone. */
/** A seat's badge at the round table: the maker's mark when the model says whose it is. */
function seatMark(option: RoundTableOption): string {
  const brand = brandForModel(option.ref.slice(option.provider.length + 1) || option.ref, option.label, option.provider);
  return brand ? brandSvg(brand) : escapeHtml(seatInitials(option.label));
}

function seatsNeeded(mode: RoundTableMode): number {
  return mode === "team" ? 1 : 2;
}

function newRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The sheet whose start `requestId` answers, open or parked. */
function sheetWaitingFor(requestId: string): Extract<Popover, { kind: "roundtable" }> | null {
  if (popover?.kind === "roundtable" && popover.pending === requestId) return popover;
  return parkedSheet?.pending === requestId ? parkedSheet : null;
}

/** The start sheet: how the table works, what it works on, and who sits at it. */
function roundTableSheet(pop: Extract<Popover, { kind: "roundtable" }>): string {
  const head = `<div class="rt-sheet-head"><span class="rt-sheet-title">${icons.table}<span>Round table</span></span>
    <button class="tool icon-only" type="button" data-rt-close aria-label="Close">${icons.close}</button></div>`;
  if (!pop.options) {
    return `<div class="rt-sheet">${head}<div class="pop-loading">${sparkle("Loading", 14)}<span>Finding the models you can seat…</span></div></div>`;
  }
  if (pop.options.length === 0) {
    return `<div class="rt-sheet">${head}
      <div class="rt-sheet-empty">
        <p>${escapeHtml(pop.error ?? "Sign in to Ditfa or add an API key to seat models at the table.")}</p>
        <button class="primary large" type="button" data-sign-in>${icons.sparkles}<span>Sign in with Ditfa</span></button>
        <button class="link" type="button" data-change-provider>Add an API key or a local model</button>
      </div></div>`;
  }

  const modes = `<div class="rt-modes" role="radiogroup" aria-label="How the table works">${TABLE_MODES.map(
    (mode) => `<button type="button" class="rt-mode${pop.mode === mode.id ? " on" : ""}" data-rt-mode="${mode.id}" role="radio"
      aria-checked="${pop.mode === mode.id}" tabindex="${pop.mode === mode.id ? 0 : -1}">
      <span class="rt-mode-name">${mode.icon}<span>${mode.label}</span></span><small>${escapeHtml(mode.detail)}</small></button>`,
  ).join("")}</div>`;

  const code = pop.mode === "code";
  const field = `<div class="rt-field">
      <label class="rt-field-label" for="rt-motion">${code ? "Focus (optional)" : "Request"}</label>
      <textarea id="rt-motion" rows="3" dir="auto" placeholder="${code ? "For example: check the error handling in the auth changes" : "A question, an idea or a task for the team"}"
        aria-describedby="rt-motion-note"${pop.note ? ' aria-invalid="true"' : ""}></textarea>
      <p class="rt-field-note" id="rt-motion-note">${
        pop.note
          ? `<span class="rt-problem" role="alert">${icons.warn}<span>${escapeHtml(pop.note)}</span></span>`
          : code
            ? "Reviews your uncommitted changes with every seated model."
            : `<kbd>${isMac() ? "⌘" : "Ctrl"}</kbd>+<kbd>Enter</kbd> starts the table.`
      }</p>
    </div>`;

  const leader = pop.selected
    .map((ref) => pop.options?.find((option) => option.ref === ref))
    .filter((option): option is RoundTableOption => Boolean(option))
    .sort((a, b) => b.score - a.score)[0];
  const full = pop.selected.length >= MAX_ROUNDTABLE_PARTICIPANTS;
  const filter = pop.filter.trim().toLowerCase();
  const shown = pop.options.filter(
    (option) =>
      !filter ||
      option.label.toLowerCase().includes(filter) ||
      option.providerLabel.toLowerCase().includes(filter) ||
      option.strengths.some((strength) => strength.toLowerCase().includes(filter)),
  );
  const groups = new Map<string, RoundTableOption[]>();
  for (const option of shown.slice(0, 80)) {
    groups.set(option.providerLabel, [...(groups.get(option.providerLabel) ?? []), option]);
  }
  const list = [...groups.entries()]
    .map(
      ([provider, options]) => `<div class="rt-group" role="group" aria-label="${escapeHtml(provider)}"><div class="pop-heading">${escapeHtml(provider)}</div>${options
        .map((option) => {
          const on = pop.selected.includes(option.ref);
          const locked = !on && full;
          return `<label class="rt-option${on ? " on" : ""}${locked ? " off" : ""}" style="--seat:${seatColor(option.ref)}">
            <input type="checkbox" data-rt-pick="${escapeHtml(option.ref)}" ${on ? "checked" : ""}${locked ? " disabled" : ""} />
            <span class="rt-option-avatar" aria-hidden="true">${on ? icons.check : seatMark(option)}</span>
            <span class="pop-text"><span>${escapeHtml(option.label)}${leader?.ref === option.ref ? ' <span class="rt-badge">Leader</span>' : ""}</span>
              <small>${escapeHtml(option.strengths.length ? option.strengths.slice(0, 3).join(" · ") : option.providerLabel)}</small></span>
          </label>`;
        })
        .join("")}</div>`,
    )
    .join("");

  const count = pop.selected.length;
  const need = seatsNeeded(pop.mode);
  const hint =
    count < need
      ? `Seat ${whole(need - count)} more model${need - count === 1 ? "" : "s"} for ${code ? "a code review" : pop.mode === "team" ? "a team" : "a review"}.`
      : full
        ? `${whole(count)} seated, the most a table takes.`
        : leader
          ? `${whole(count)} seated · ${leader.label} leads.`
          : `${whole(count)} seated.`;
  const busy = pop.pending !== null;
  const search =
    pop.options.length > 8
      ? `<div class="pop-search-row rt-search">${icons.search}<input class="pop-search" id="rt-filter" type="search" placeholder="Search models" aria-label="Search models" value="${escapeHtml(pop.filter)}" /></div>`
      : "";
  return `
    <div class="rt-sheet" role="group" aria-label="Start a round table">
      ${head}
      ${modes}
      ${field}
      <div class="rt-seats-head"><span>Models</span><span class="rt-count">${whole(count)} of ${whole(MAX_ROUNDTABLE_PARTICIPANTS)}</span></div>
      ${search}
      <div class="rt-options" id="rt-options">${list || `<div class="pop-note">No models match “${escapeHtml(pop.filter)}”.</div>`}
        <button class="link rt-more" type="button" data-change-provider>${icons.plus} Add models from another provider</button>
      </div>
      <div class="rt-start-row">
        <span class="rt-hint">${escapeHtml(hint)}</span>
        <button class="primary small" type="button" data-rt-start ${count < need || busy ? "disabled" : ""}${busy ? ' aria-busy="true"' : ""}>${
          busy ? `${sparkle("Starting", 12)}<span>Starting…</span>` : `${icons.play}<span>Start</span>`
        }</button>
      </div>
    </div>`;
}

/** Re-draws the sheet without losing the typed request, the list's scroll or the focused control. */
function renderTableSheet(host: HTMLElement, pop: Extract<Popover, { kind: "roundtable" }>): void {
  const active = document.activeElement as HTMLElement | null;
  const focus = active && host.contains(active)
    ? active.id
      ? `#${active.id}`
      : active.dataset.rtPick
        ? `[data-rt-pick="${CSS.escape(active.dataset.rtPick)}"]`
        : active.dataset.rtMode
          ? `[data-rt-mode="${active.dataset.rtMode}"]`
          : null
    : null;
  const selection = takesSelection(active) ? [active.selectionStart, active.selectionEnd] : null;
  const scrolled = host.querySelector("#rt-options")?.scrollTop ?? 0;
  host.innerHTML = roundTableSheet(pop);
  const motion = host.querySelector<HTMLTextAreaElement>("#rt-motion");
  if (motion) motion.value = pop.motion;
  const options = host.querySelector("#rt-options");
  if (options) options.scrollTop = scrolled;
  const next = focus ? host.querySelector<HTMLElement>(focus) : null;
  next?.focus({ preventScroll: true });
  if (selection && takesSelection(next)) {
    next.setSelectionRange(selection[0] ?? null, selection[1] ?? null);
  }
}

/** Text fields only: a checkbox or radio throws on `setSelectionRange` (the round table's model picks are checkboxes). */
function takesSelection(el: Element | null): el is HTMLTextAreaElement | HTMLInputElement {
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && ["text", "search", "url", "tel", "password", ""].includes(el.type);
}

function startTable(pop: Extract<Popover, { kind: "roundtable" }>): void {
  if (pop.pending || pop.selected.length < seatsNeeded(pop.mode)) return;
  const problem = motionProblem(pop.motion, pop.mode);
  if (problem) {
    pop.note = problem;
    renderPopover();
    document.getElementById("rt-motion")?.focus();
    return;
  }
  pop.note = null;
  pop.pending = newRequestId();
  // Kept aside at once: typing @ or / or opening another menu replaces the popover, and the answer must still find it.
  parkedSheet = pop;
  vscode.postMessage({ type: "startRoundTable", requestId: pop.pending, motion: pop.motion.trim(), mode: pop.mode, participants: pop.selected });
  renderPopover();
}

function onRoundTableClick(hit: (selector: string) => HTMLElement | null): boolean {
  const pop = popover?.kind === "roundtable" ? popover : null;
  if (!pop) return false;
  const pick = hit("[data-rt-pick]") as HTMLInputElement | null;
  const mode = hit("[data-rt-mode]")?.dataset.rtMode as RoundTableMode | undefined;
  if (hit("[data-rt-close]")) {
    closePopover();
    composer.focus();
  } else if (pick) {
    const ref = pick.dataset.rtPick ?? "";
    const next = pick.checked ? [...new Set([...pop.selected, ref])] : pop.selected.filter((item) => item !== ref);
    pop.selected = next.slice(0, MAX_ROUNDTABLE_PARTICIPANTS);
    renderPopover();
  } else if (mode) {
    pop.mode = mode;
    tableMode = mode;
    pop.note = null;
    renderPopover();
  } else if (hit("[data-rt-start]")) {
    startTable(pop);
  } else {
    return false;
  }
  return true;
}
