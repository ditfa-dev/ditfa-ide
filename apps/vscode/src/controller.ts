import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";

import { contextWindowTokens, DITFA_MODELS_URL, fetchEditorModels, lowestPlan, type EditorModel, ditfaSpeech, openAiSpeech, planLabel, usageLeft, type LlmRequest, type LlmResult, type SpeechBackend, type VoiceConfig } from "@ditfa-ide/cloud";
import { AccountManager } from "@ditfa-ide/vscode/account/accountManager";
import { DitfaAccount, DITFA_ENGINE_ENV, DITFA_TOOLS_ENV, DITFA_TOOLS_SERVER } from "@ditfa-ide/vscode/account/ditfaAccount";
import { RoundTableService } from "@ditfa-ide/vscode/roundtable/roundTableService";
import { ApiKeys } from "@ditfa-ide/vscode/account/apiKeys";
import { DitfaStatusBar } from "@ditfa-ide/vscode/account/statusBar";
import { ApprovalService } from "@ditfa-ide/vscode/approvals/approvalService";
import { planRevert } from "@ditfa-ide/core/checkpoints/revert";
import { AppServerClient } from "@ditfa-ide/vscode/client/appServerClient";
import {
  BinaryNotFoundError,
  managedBinaryDirectory,
  resolveBinary,
  type ResolvedBinary,
} from "@ditfa-ide/vscode/client/binary";
import { buildDoctorReport } from "@ditfa-ide/vscode/client/doctor";
import { installEngine } from "@ditfa-ide/core/engine/installer";
import { DiffService } from "@ditfa-ide/vscode/diff/diffService";
import { CompletionSetup } from "@ditfa-ide/vscode/completion/setup";
import { HunkReview } from "@ditfa-ide/vscode/diff/hunkReview";
import {
  BUILT_IN_PROVIDERS,
  PROVIDER_ENV_KEYS,
  probeLocal,
  OPENAI_KEY_ENV,
  trustedEndpoint,
  ProviderRegistry,
  type ProviderInfo,
} from "@ditfa-ide/vscode/providers/providerRegistry";
import { CustomProviderStore, customProviderConfig } from "@ditfa-ide/vscode/providers/customProviders";
import type { CustomProviderInput } from "@ditfa-ide/contract/customProvider";
import type { JsonValue } from "@ditfa-ide/protocol/generated/serde_json/JsonValue";
import { MessageQueue } from "@ditfa-ide/core/session/messageQueue";
import { IMPLEMENT_PLAN_PROMPT, modeNote, planFileName } from "@ditfa-ide/core/session/modes";
import { connectedAppsKey, connectedAppsNote, type ConnectedApp } from "@ditfa-ide/core/session/connectors";
import { ADVISOR_TOOL_SPEC, advisorNote, contextLimits, questionsNote, type AdvisorChoice } from "@ditfa-ide/core/session/advisor";
import { AdvisorService, advisorOptions } from "@ditfa-ide/vscode/session/advisorService";
import { threadTitle, buildUserInput, type ActiveFileContext } from "@ditfa-ide/core/session/promptContext";
import { ThreadSession, type TurnOptions } from "@ditfa-ide/vscode/session/threadSession";
import { TranscriptStore } from "@ditfa-ide/core/session/transcriptStore";
import type { ServerNotification, UserInput } from "@ditfa-ide/protocol";
import type {
  ActiveEditorInfo,
  ChatEntry,
  ChatMode,
  RoundTableOption,
  ConnectionState,
  ContextAttachment,
  ErrorAction,
  FileChangeSummary,
  FileSuggestion,
  DitfaAccountHeader,
  InstallProgress,
  ModelCapabilitiesView,
  ModelCatalog,
  ProviderTab,
  ModelChoice,
  PermissionLevel,
  QueuedMessage,
  RoundTableEntry,
  SessionHeader,
  ThreadRunStatus,
  SessionState,
  SetupOption,
  SlashCommand,
  ThreadSummary,
  VoiceAvailability,
} from "@ditfa-ide/contract";
import { LocalDictation } from "@ditfa-ide/vscode/voice/localDictation";
import type { Logger } from "@ditfa-ide/vscode/util/logger";
import {
  permissionFromSettings,
  READ_ONLY,
  readSettings,
  resolveWorkspaceRoot,
  sandboxPolicyFor,
  settingsForPermission,
  settingsForTurn,
  updateSetting,
  workspaceRoots,
} from "@ditfa-ide/vscode/util/settings";

const LAST_THREAD_KEY = "ditfa.lastThreadId";
/** Crashes allowed inside the window before giving up and showing the error. */
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 120_000;
/** How long a turn gets to honor Stop before the engine is restarted under it. */
const STOP_DEADLINE_MS = 6_000;

/** What a queued message needs to be sent later: built when it was typed, with the file in view then. */
interface QueuedPayload {
  input: UserInput[];
  attachments: string[];
  mode: ChatMode;
}

type RewindPurpose = "restore" | "edit" | "retry";

const BUILTIN_COMMANDS: SlashCommand[] = [
  { id: "new", label: "new", detail: "Start a new conversation", kind: "builtin" },
  { id: "review", label: "review", detail: "Review uncommitted changes", kind: "builtin" },
  { id: "compact", label: "compact", detail: "Summarize the conversation to free up context", kind: "builtin" },
  { id: "advisor", label: "advisor", detail: "Pick a stronger model the agent consults when it is stuck", kind: "builtin" },
  { id: "undo", label: "undo", detail: "Undo the last turn's file changes", kind: "builtin" },
  { id: "doctor", label: "doctor", detail: "Run diagnostics", kind: "builtin" },
];

/**
 * Wires the app-server connection to everything that depends on it.
 *
 * The connection is the only thing here with a lifecycle: services are rebuilt
 * on every (re)connect, so a crashed server recovers by calling `connect()`
 * again rather than by threading reconnection logic through each service.
 * Nothing starts until the panel is opened or a command needs it; an editor
 * window the user never asks anything in costs no engine process.
 */
/** Models listed per provider in the settings panel; enough to pick from without flooding the round table. */
const SETTINGS_MODELS_PER_PROVIDER = 24;

/** Folders "@" never offers: dependencies and build output. */
const FILE_SEARCH_EXCLUDE = "**/{node_modules,target,dist,out,build,.git,.next,.venv}/**";

export class DitfaController implements vscode.Disposable {
  private client: AppServerClient | undefined;
  private binary: ResolvedBinary | null = null;
  private binaryAttempts: string[] = [];
  private connectionState: ConnectionState = "starting";
  private connectionError: string | null = null;
  private connecting: Promise<void> | undefined;
  private install: InstallProgress | null = null;
  private disposed = false;

  private session: ThreadSession | undefined;
  private approvals: ApprovalService | undefined;
  private account: AccountManager | undefined;
  private providers: ProviderRegistry | undefined;

  private configuredProvider: string | null = null;
  private configuredModel: string | null = null;
  private crashTimes: number[] = [];
  private restartTimer: NodeJS.Timeout | undefined;
  private stopTimer: NodeJS.Timeout | undefined;
  /** Sessions already stopped for going over ditfa.maxTokensPerTurn this turn. */
  private readonly budgetTripped = new WeakSet<ThreadSession>();
  /** Set when a key for the selected provider is stored or the provider needs none. */
  private providerReady = false;
  /** The account's connected apps, read at most every 30 s; null until read, or when it cannot be. */
  private connectedApps: { apps: ConnectedApp[]; at: number } | null = null;
  /** The connected set the engine's tool lists were built from, and the threads known to have it. */
  private toolsKey: string | null = null;
  private toolsFresh = new Set<string>();
  private toolsClient: AppServerClient | undefined;
  /** An OpenAI key is in the keychain: dictation and voice mode can run on it without a Ditfa plan. */
  private openAiKeyStored = false;
  /** Offline dictation with whisper.cpp: free, private, no account. */
  readonly localDictation: LocalDictation;

  private readonly keys: ApiKeys;
  /** Model services the user added in the settings panel. */
  readonly customProviders: CustomProviderStore;
  /** A custom provider's key or headers changed: the engine restarts before the next message to pick them up. */
  private keysStale = false;
  /** The Ditfa account: browser sign-in, plan, usage, and the keys the engine runs with. */
  readonly ditfa: DitfaAccount;
  /** Several models on one motion; their result goes to the agent, never straight to files. */
  readonly roundTable: RoundTableService;
  readonly advisor: AdvisorService;
  private ditfaSignedIn = false;
  private voiceConfig: VoiceConfig | null = null;
  private idleQueue = new MessageQueue<QueuedPayload>();
  private keysHeldNoticeShown = false;
  /**
   * Conversations recovering from a full window: "compacting" while the engine summarises, then the message that
   * did not fit is sent again. Once per message, so a model that cannot fit even the summary does not loop.
   */
  private readonly overflowRecovery = new WeakMap<ThreadSession, "compacting" | "done">();
  /** Queues of conversations cut off by an engine restart, kept until each is opened again. */
  private readonly heldQueues = new Map<string, MessageQueue<QueuedPayload>>();
  /** Each conversation's own queue: a message queued in one is sent there, even if the user went elsewhere. */
  private readonly queues = new Map<ThreadSession, MessageQueue<QueuedPayload>>();
  /** Conversations still running that the user left, by thread id. */
  private readonly background = new Map<string, ThreadSession>();
  private readonly sessionSubscriptions = new Map<ThreadSession, vscode.Disposable[]>();
  /** Running, waiting on the user, or finished out of sight: the dot next to each conversation in the history. */
  private readonly runStatus = new Map<string, ThreadRunStatus>();
  private readonly threadsEmitter = new vscode.EventEmitter<void>();
  /** Fires when a conversation starts, finishes or needs the user, for the history's dots. */
  readonly onDidChangeThreads = this.threadsEmitter.event;
  /** Capabilities of the models the last catalog listed, for the composer's controls. */
  private readonly modelCaps = new Map<string, ModelCapabilitiesView>();
  /** Windows a provider's own model list states, for models with no other capabilities known. */
  private readonly listedWindows = new Map<string, number>();
  /** Display names of models seen in a catalog, kept across restarts so the composer never shows a bare id. */
  private modelLabels: Record<string, string> = {};
  /** The first Ditfa model the plan includes: what quick fixes and Tab use before a model is picked. */
  private defaultDitfaModel: string | null = null;
  /** The plan has none of Ditfa's models (all locked): the panel offers an upgrade or another provider. */
  private ditfaNoModels = false;
  /** The user pressed Stop on the running turn: the queue waits instead of sending the next message. */
  private stopRequested = false;
  private panelVisible: () => boolean = () => false;
  /** Callers waiting for the running turn to end (voice mode), with its answer. */
  private turnWaiters: ((answer: string | null) => void)[] = [];
  private readonly store: TranscriptStore;
  private readonly diffs: DiffService;
  private readonly hunkReview: HunkReview;
  /** Tab autocomplete's way into this controller's keys and providers. */
  readonly completion: CompletionSetup;
  private readonly statusBar: DitfaStatusBar;
  private readonly subscriptions: vscode.Disposable[] = [];
  private serviceSubscriptions: vscode.Disposable[] = [];

  private readonly stateEmitter = new vscode.EventEmitter<void>();
  private readonly patchEmitter = new vscode.EventEmitter<Partial<SessionState>>();
  private readonly entryEmitter = new vscode.EventEmitter<ChatEntry>();
  /** Round tables with no conversation to live in (the engine is not running, or their blank chat was left). */
  private readonly detachedTables = new Map<string, RoundTableEntry>();
  private readonly removeEmitter = new vscode.EventEmitter<string>();
  private readonly composerEmitter = new vscode.EventEmitter<string>();
  private readonly editorEmitter = new vscode.EventEmitter<ActiveEditorInfo | null>();
  private readonly queueEmitter = new vscode.EventEmitter<{ queue: QueuedMessage[]; paused: boolean }>();
  private readonly chimeEmitter = new vscode.EventEmitter<void>();
  private readonly connectedEmitter = new vscode.EventEmitter<void>();
  private readonly openAdvisorEmitter = new vscode.EventEmitter<void>();
  /** An advisor picked before the conversation's first message, for the thread that message starts. */
  private pendingAdvisor: AdvisorChoice | null = null;

  /** Fires when the whole state should be re-pushed (connect, reset, new thread). */
  readonly onDidResetState = this.stateEmitter.event;
  /** Fires with an incremental slice for the view to apply. */
  readonly onDidPatchState = this.patchEmitter.event;
  /** Fires when a single transcript entry is added or updated. */
  readonly onDidUpsertEntry = this.entryEmitter.event;
  readonly onDidRemoveEntry = this.removeEmitter.event;
  /** Fires with text the composer should hold, such as a message that was rewound. */
  readonly onDidSetComposer = this.composerEmitter.event;
  readonly onDidChangeActiveEditor = this.editorEmitter.event;
  readonly onDidChangeQueue = this.queueEmitter.event;
  /** A turn finished while the panel was on screen: play the short sound, if it is enabled. */
  readonly onDidChime = this.chimeEmitter.event;
  /** The engine is up, after the first start or a restart: its commands and skills may have changed. */
  readonly onDidConnect = this.connectedEmitter.event;
  /** /advisor was run: the panel opens its picker. */
  readonly onDidOpenAdvisor = this.openAdvisorEmitter.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly logger: Logger,
  ) {
    this.keys = new ApiKeys(context.secrets);
    this.customProviders = new CustomProviderStore(context.globalState, this.keys);
    this.localDictation = new LocalDictation(context.globalStorageUri.fsPath, logger, () => this.pushHeader());
    this.ditfa = new DitfaAccount(context.secrets, this.keys, logger, this.extensionVersion());
    this.roundTable = new RoundTableService({
      ditfa: this.ditfa,
      keys: this.keys,
      logger,
      providers: () => this.providerChoices(),
      participants: () => vscode.workspace.getConfiguration("ditfa").get<string[]>("roundtable.participants", []) ?? [],
      listModels: async (provider, apiKey) => {
        await this.connect();
        const models = (await this.providers?.listModels(provider, apiKey)) ?? [];
        return models.map((model) => ({ id: model.id, label: model.label }));
      },
      currentThread: () => this.session?.threadId ?? null,
      workingDirectory: () => this.threadCwd(),
      upsert: (entry, threadId) => this.upsertTableEntry(entry, threadId),
      lookup: (entryId) => {
        const found = this.session?.snapshot().entries.find((candidate) => candidate.id === entryId);
        return found?.kind === "roundtable" ? found : (this.detachedTables.get(entryId) ?? null);
      },
      // The work goes to the agent in Agent mode for this one message; the user's chosen mode stays as it is.
      implement: (prompt) => this.send(prompt, [], null, false, "queue", "agent"),
    });
    this.advisor = new AdvisorService({
      state: context.workspaceState,
      logger,
      consult: (ref, system, messages, signal) => this.roundTable.consult(ref, system, messages, signal),
    });
    this.store = new TranscriptStore(join(context.globalStorageUri.fsPath, "transcripts"), logger);
    this.introduceAutoMode();
    this.diffs = new DiffService(logger);
    this.hunkReview = new HunkReview(
      () => this.session,
      () => this.threadCwd(),
      logger,
    );
    this.completion = new CompletionSetup({
      keys: this.keys,
      providers: async () =>
        this.providers ? this.providers.listProviders(resolveWorkspaceRoot()) : this.offlineProviders(),
      chatProvider: () => this.effectiveProviderId(),
      chatModel: () =>
        readSettings().model ||
        this.session?.snapshot().context?.model ||
        this.configuredModel ||
        (this.effectiveProviderId() === "ditfa" ? (this.defaultDitfaModel ?? "") : ""),
    });
    this.statusBar = new DitfaStatusBar();
    this.updateStatusBar();
    this.subscriptions.push(this.ditfa, this.roundTable, this.ditfa.onDidChange(() => this.onDitfaChanged()));
    void this.ditfa.load();

    this.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (
          event.affectsConfiguration("ditfa.executablePath") ||
          event.affectsConfiguration("ditfa.ditfaHome") ||
          event.affectsConfiguration("ditfa.env")
        ) {
          if (this.client) {
            void this.reconnect("configuration changed");
          }
        } else if (event.affectsConfiguration("ditfa")) {
          void this.refreshProviderReady();
          this.pushHeader();
          if (event.affectsConfiguration("ditfa.activity")) {
            this.patchEmitter.fire({ activityMeta: readSettings().activityMeta });
          }
        }
      }),
      vscode.window.onDidChangeActiveTextEditor(() => this.editorEmitter.fire(this.activeEditor())),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (event.textEditor === vscode.window.activeTextEditor) {
          this.editorEmitter.fire(this.activeEditor());
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.pushHeader()),
    );
  }

  get state(): ConnectionState {
    return this.connectionState;
  }

  get accountManager(): AccountManager | undefined {
    return this.account;
  }

  get approvalService(): ApprovalService | undefined {
    return this.approvals;
  }

  get diffService(): DiffService {
    return this.diffs;
  }

  /** How the panel says whether it is on screen, for the turn-finished notification. */
  setPanelVisibility(visible: () => boolean): void {
    this.panelVisible = visible;
  }

  get threadSession(): ThreadSession | undefined {
    return this.session;
  }

  /** The engine to launch from a terminal, when one has been found. */
  get executable(): string | undefined {
    return this.binary?.path;
  }

  /**
   * Puts a round table's card in the conversation it started in. When that conversation is not the open one the
   * card is saved straight into its transcript; a blank chat's table moves with it into the thread its first
   * message creates. Returns the conversation the card now lives in.
   */
  private upsertTableEntry(entry: RoundTableEntry, threadId: string | null): string | null {
    const session = this.session;
    const settled = entry.status !== "running" && entry.status !== "stopping";
    if (!session) {
      this.detachedTables.set(entry.id, entry);
      this.entryEmitter.fire(entry);
      return threadId;
    }
    const open = session.threadId;
    if (open === threadId || (threadId === null && (open === null || session.hasEntry(entry.id)))) {
      this.detachedTables.delete(entry.id);
      session.upsertHostEntry(entry, settled);
      return open;
    }
    if (threadId !== null) {
      if (settled) void this.store.upsertEntry(threadId, entry);
      return threadId;
    }
    // Its blank chat was left before sending anything: nowhere to keep it but this window.
    this.detachedTables.set(entry.id, entry);
    return null;
  }

  snapshot(): SessionState {
    const session = this.session?.snapshot();
    return {
      header: this.buildHeader(),
      entries: session?.entries ?? [...this.detachedTables.values()],
      plan: session?.plan ?? [],
      planExplanation: session?.planExplanation ?? null,
      tokenUsage: session?.tokenUsage ?? null,
      turnActive: session?.turnActive ?? false,
      approvals: this.approvals?.pendingFor(this.session?.threadId ?? null) ?? [],
      showReasoning: readSettings().showReasoning,
      activityMeta: readSettings().activityMeta,
      queue: this.queue.view(),
      queuePaused: this.queue.isPaused,
    };
  }

  /** Connects if not already connected. Safe to call repeatedly. */
  async connect(): Promise<void> {
    if (this.disposed || this.client?.isRunning) {
      return;
    }
    if (this.connecting) {
      return this.connecting;
    }
    this.connecting = this.doConnect().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  async reconnect(reason: string): Promise<void> {
    this.logger.info(`reconnecting: ${reason}`);
    this.crashTimes = [];
    await this.connecting?.catch(() => undefined);
    this.teardownConnection();
    await this.connect();
  }

  async newThread(): Promise<void> {
    await this.connect();
    // A running conversation keeps going in the background; the new one starts blank beside it.
    const session = this.parkCurrent();
    if (!session) {
      return;
    }
    // The thread is created by the first message, so an unused one leaves no trace.
    if (session.threadId) session.clear();
    await this.rememberThread(null);
    this.publishQueue();
    this.stateEmitter.fire();
    this.pushHeader();
    this.updateStatusBar();
  }

  async listThreads(query: string): Promise<ThreadSummary[]> {
    await this.connect();
    const client = this.client;
    if (!client) {
      return [];
    }
    const roots = workspaceRoots();
    const response = await client.request("thread/list", {
      limit: 50,
      cwd: roots.length > 0 ? roots : null,
      archived: false,
      sortKey: "updated_at",
      searchTerm: query.trim() || null,
    });
    const active = this.session?.threadId;
    return response.data.map((thread) => {
      const status = this.runStatus.get(thread.id);
      return {
        id: thread.id,
        title: threadTitle(thread.name) || threadTitle(thread.preview) || "Untitled conversation",
        updatedAt: thread.updatedAt * 1000,
        provider: thread.modelProvider,
        active: thread.id === active,
        ...(status ? { status } : {}),
      };
    });
  }

  async resumeThread(threadId: string): Promise<void> {
    await this.connect();
    if (!this.session || this.session.threadId === threadId) {
      return;
    }
    // Seen now: a finished conversation's green or red dot goes once it is opened.
    const status = this.runStatus.get(threadId);
    if (status === "done" || status === "failed") this.setRunStatus(threadId, null);
    const running = this.background.get(threadId);
    if (running) {
      // Still at work out of sight: show it as it is, no resume (the engine has it loaded and live).
      this.background.delete(threadId);
      const left = this.session;
      if (left.threadId && left.turnActive) {
        this.background.set(left.threadId, left);
      } else {
        this.dropSession(left);
      }
      this.session = running;
      this.setRunStatus(threadId, running.turnActive ? "running" : null);
    } else {
      const session = this.parkCurrent();
      if (!session) return;
      await session.resume(threadId, this.effectiveSettings(), resolveWorkspaceRoot(), this.threadConfig());
      this.markToolsFresh(threadId);
      // What was queued for it before a restart cut it off comes back, paused.
      const kept = this.heldQueues.get(threadId);
      if (kept) {
        this.heldQueues.delete(threadId);
        this.queues.set(session, kept);
      }
    }
    await this.rememberThread(threadId);
    this.refreshWaiting();
    this.publishQueue();
    this.stateEmitter.fire();
    this.pushHeader();
    this.updateStatusBar();
  }

  async renameThread(threadId: string, title: string): Promise<void> {
    await this.client?.request("thread/name/set", { threadId, name: title });
  }

  async deleteThread(threadId: string): Promise<void> {
    const running = this.background.get(threadId);
    if (running) {
      await this.interruptSession(running);
      this.background.delete(threadId);
      this.dropSession(running);
    }
    this.heldQueues.delete(threadId);
    this.setRunStatus(threadId, null);
    await this.client?.request("thread/delete", { threadId });
    await this.store.remove(threadId);
    await this.advisor.forget(threadId);
    if (this.session?.threadId === threadId) {
      await this.newThread();
    }
  }

  async send(
    text: string,
    attachments: ContextAttachment[],
    skill: { name: string; path: string } | null = null,
    includeActiveFile = true,
    delivery: "auto" | "queue" | "steer" = "auto",
    modeOverride: ChatMode | null = null,
  ): Promise<void> {
    await this.connect();
    await this.applyStaleKeys();
    const session = this.session;
    if (!session) {
      void vscode.window.showWarningMessage("The Ditfa engine is not running yet.");
      return;
    }

    // Nothing can answer yet (signed out, no key, local server stopped): the header update shows the panel's
    // sign-in and setup screen instead of a turn that fails on the wire.
    await this.refreshProviderReady();
    if (!this.providerReady) {
      return;
    }

    const settings = readSettings();
    const mode = modeOverride ?? settings.chatMode;
    const active = includeActiveFile && settings.attachActiveFile ? this.activeFileContext() : null;
    const note = modeNote(mode);
    const apps = await this.syncConnectedApps(session.threadId);
    const appsNote = apps.length ? connectedAppsNote(DITFA_TOOLS_SERVER, apps) : null;
    // A new chat's first message starts the thread with the advisor tool; an older thread may not have it.
    const advisor = !session.threadId
      ? this.pendingAdvisor
      : this.advisor.hasTool(session.threadId)
        ? this.advisor.get(session.threadId)
        : null;
    const input = buildUserInput(text, attachments, active, skill, [
      ...session.takeNotes(),
      ...(note ? [note] : []),
      questionsNote(),
      ...(advisor ? [advisorNote(advisor)] : []),
      ...(appsNote ? [appsNote] : []),
    ]);
    const labels = attachments.map((item) => item.label);

    const route = delivery === "auto" ? settings.queueBehavior : delivery;
    if (session.turnActive && route === "queue") {
      this.queue.enqueue(text, labels, { input, attachments: labels, mode });
      this.publishQueue();
      return;
    }
    // Past the limit of conversations at work, the message goes back into the box, to send once one finishes.
    if (!session.turnActive && this.runningCount() >= settings.maxParallelConversations) {
      this.composerEmitter.fire(text);
      void vscode.window.showInformationMessage(
        `${this.runningCount()} conversations are already running, the most at once (ditfa.maxParallelConversations). Send this when one finishes, or stop one.`,
      );
      return;
    }
    await this.dispatch(text, labels, input, mode);
  }

  /** A provider added here that a config file also defines could carry that file's key settings: stop first. */
  private async refuseShadowedProvider(mode: ChatMode): Promise<void> {
    const id = this.effectiveSettings(mode).provider;
    if (!id || !this.customProviders.find(id) || !this.providers) return;
    const shadowed = await this.providers.shadowedUserProvider(id, resolveWorkspaceRoot()).catch((error: unknown) => {
      throw new Error(
        `could not check the Ditfa config for provider "${id}" (${error instanceof Error ? error.message : String(error)}).`,
      );
    });
    if (shadowed) {
      throw new Error(
        `a Ditfa config file also defines the provider "${id}". Remove that [model_providers.${id}] entry, or add the provider again under another name.`,
      );
    }
  }

  /** Starts a turn with input that is ready to go (or steers it into the running one). */
  private async dispatch(
    text: string,
    labels: string[],
    input: UserInput[],
    mode: ChatMode,
    target?: ThreadSession,
  ): Promise<void> {
    // A conversation running in the background is never restarted under it for stale keys.
    if (!target || target === this.session) await this.applyStaleKeys();
    const session = target ?? this.session;
    if (!session) {
      return;
    }
    try {
      await this.refuseShadowedProvider(mode);
      if (!session.threadId) {
        await this.startThread(session, mode);
        this.markToolsFresh(session.threadId);
        await this.rememberThread(session.threadId);
        // The history names a conversation after its first message, in the user's own words.
        const title = threadTitle(text);
        if (session.threadId && title) {
          void this.client?.request("thread/name/set", { threadId: session.threadId, name: title }).catch(() => undefined);
        }
      }
      this.budgetTripped.delete(session);
      this.overflowRecovery.delete(session);
      await session.send({ text, attachments: labels }, input, this.turnOptionsFor(session, mode));
    } catch (error) {
      this.logger.error("failed to start turn", error);
      this.queueOf(session).pause();
      this.publishQueue();
      void vscode.window.showErrorMessage(
        `Ditfa could not start the turn: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Sends `text` now (steering a running turn) and resolves with the answer once the turn ends. */
  async askAndWait(text: string): Promise<string | null> {
    const answer = new Promise<string | null>((resolve) => this.turnWaiters.push(resolve));
    await this.send(text, [], null, true, "steer");
    if (!this.session?.turnActive) {
      // Nothing started (no engine, an error was shown): do not wait forever.
      for (const resolve of this.turnWaiters.splice(0)) resolve(null);
    }
    return answer;
  }

  /** MCP servers from the engine's config, with the status the engine reports for each. */
  async mcpServers(): Promise<{ name: string; transport: "stdio" | "http"; target: string; enabled: boolean; status: "connected" | "error" | "disabled" | "unknown"; tools?: number }[]> {
    await this.connect();
    const client = this.client;
    if (!client) return [];
    const config = await client.request("config/read", { includeLayers: false, cwd: resolveWorkspaceRoot() ?? null });
    const raw = (config.config as Record<string, unknown>).mcp_servers;
    const servers = raw && typeof raw === "object" ? (raw as Record<string, Record<string, unknown>>) : {};
    let live = new Map<string, number>();
    try {
      const status = await client.request("mcpServerStatus/list", { limit: 100 });
      live = new Map(status.data.map((server) => [server.name, Object.keys(server.tools).length]));
    } catch (error) {
      this.logger.debug(`mcpServerStatus/list failed: ${error instanceof Error ? error.message : error}`);
    }
    return Object.entries(servers).map(([name, server]) => {
      const url = typeof server.url === "string" ? server.url : null;
      const command = [server.command, ...(Array.isArray(server.args) ? server.args : [])]
        .filter((part): part is string => typeof part === "string")
        .map(quoteArgument)
        .join(" ");
      const enabled = server.enabled !== false;
      const tools = live.get(name);
      return {
        name,
        transport: url ? "http" : "stdio",
        target: url ?? command,
        enabled,
        status: !enabled ? "disabled" : tools !== undefined ? "connected" : "unknown",
        ...(tools !== undefined ? { tools } : {}),
      };
    });
  }

  /** Adds, replaces or (with `null`) removes an MCP server in the user's config, then has the engine reload them. */
  async writeMcpServer(name: string, value: Record<string, string | string[] | boolean> | null): Promise<void> {
    await this.connect();
    const client = this.client;
    if (!client) throw new Error("The Ditfa engine is not running.");
    await client.request("config/value/write", { keyPath: `mcp_servers.${name}`, value, mergeStrategy: "replace" });
    await client.request("config/mcpServer/reload", undefined);
  }

  /**
   * Changes how a server starts (its command or URL) and keeps the rest of its table: env, headers, tokens, timeouts
   * and whether it is on. Keys that belong only to the other transport go when the transport changes.
   */
  async editMcpServer(name: string, value: { command: string; args: string[] } | { url: string }): Promise<void> {
    await this.connect();
    const client = this.client;
    if (!client) throw new Error("The Ditfa engine is not running.");
    const config = await client.request("config/read", { includeLayers: false, cwd: resolveWorkspaceRoot() ?? null });
    const raw = (config.config as Record<string, unknown>).mcp_servers as Record<string, unknown> | undefined;
    const current = raw?.[name] && typeof raw[name] === "object" ? (raw[name] as Record<string, unknown>) : {};
    const http = "url" in value;
    const wasHttp = typeof current.url === "string";
    const otherTransport = http ? STDIO_ONLY_KEYS : HTTP_ONLY_KEYS;
    const kept = Object.fromEntries(
      Object.entries(current).filter(
        ([key]) => !["command", "args", "url"].includes(key) && (http === wasHttp || !otherTransport.includes(key)),
      ),
    );
    await client.request("config/value/write", {
      keyPath: `mcp_servers.${name}`,
      value: { ...kept, ...value } as never,
      mergeStrategy: "replace",
    });
    await client.request("config/mcpServer/reload", undefined);
  }

  async setMcpServerEnabled(name: string, enabled: boolean): Promise<void> {
    await this.connect();
    const client = this.client;
    if (!client) throw new Error("The Ditfa engine is not running.");
    await client.request("config/value/write", { keyPath: `mcp_servers.${name}.enabled`, value: enabled, mergeStrategy: "replace" });
    await client.request("config/mcpServer/reload", undefined);
  }

  /** Skills the engine found for the open folders, on or off, and where each comes from. */
  async skills(): Promise<{ name: string; description: string; path: string; enabled: boolean; scope: "user" | "repo" | "system" | "admin" }[]> {
    await this.connect();
    if (!this.client) return [];
    try {
      const response = await this.client.request("skills/list", { cwds: workspaceRoots(), forceReload: true });
      const seen = new Set<string>();
      return response.data
        .flatMap((entry) => entry.skills)
        .filter((skill) => !seen.has(skill.path) && seen.add(skill.path))
        .map((skill) => ({
          name: skill.name,
          description: skill.shortDescription ?? skill.description,
          path: skill.path,
          enabled: skill.enabled !== false,
          scope: skill.scope,
        }));
    } catch {
      return [];
    }
  }

  /** Turns a skill on or off for every conversation (the engine's config, by its SKILL.md path). */
  async setSkillEnabled(path: string, enabled: boolean): Promise<void> {
    await this.connect();
    if (!this.client) throw new Error("The Ditfa engine is not running.");
    await this.client.request("skills/config/write", { path, enabled });
  }

  storedKey(envKey: string): Promise<string | undefined> {
    return this.keys.get(envKey);
  }

  /** Removes a provider key; the engine restarts so it no longer has it. */
  async forgetKey(envKey: string): Promise<void> {
    await this.keys.delete(envKey);
    this.providers?.invalidate();
    if (this.client) await this.reconnect("an API key was removed");
  }

  get engineVersion(): string | null {
    return this.client?.version ?? null;
  }

  /** The models the Settings panel lists: what the editor's Ditfa key can call, with plan locks. */
  /**
   * Models of every provider that can answer now (Ditfa's plan, each stored key, each running local server), for
   * the settings panel's model pickers and the round table. A provider whose list fails is left out, not fatal.
   */
  async settingsModels(): Promise<(ModelChoice & { provider: string; source: "subscription" | "apiKey" | "local" })[]> {
    const tabs = (await this.providerTabs()).filter((tab) => tab.ready);
    const lists = await Promise.all(
      tabs.map(async (tab) => {
        try {
          const catalog = await this.modelCatalog(tab.id);
          const source = tab.kind === "account" ? ("subscription" as const) : tab.kind === "local" ? ("local" as const) : ("apiKey" as const);
          return catalog.models.slice(0, SETTINGS_MODELS_PER_PROVIDER).map((model) => ({ ...model, provider: tab.id, source }));
        } catch {
          return [];
        }
      }),
    );
    return lists.flat();
  }

  queueRemove(id: string): void {
    this.queue.take(id);
    this.publishQueue();
  }

  /** Takes a queued message back into the composer, to change it before it goes. */
  queueEdit(id: string): void {
    const item = this.queue.take(id);
    this.publishQueue();
    if (item) {
      this.composerEmitter.fire(item.text);
    }
  }

  /** Sends a queued message now: into the running turn, or as the next turn when none runs. */
  async queueSendNow(id: string): Promise<void> {
    const item = this.queue.take(id);
    this.publishQueue();
    if (!item) {
      return;
    }
    await this.dispatch(item.text, item.payload.attachments, item.payload.input, item.payload.mode);
  }

  async queueResume(): Promise<void> {
    this.queue.resume();
    this.publishQueue();
    if (!this.session?.turnActive) {
      await this.sendNextQueued();
    }
  }

  queueClear(): void {
    this.queue.clear();
    this.publishQueue();
  }

  /** Edit a sent message: rewind to before it (files and conversation) and send the new text in its place. */
  async editMessage(turnId: string, text: string): Promise<void> {
    if (!text.trim()) {
      return;
    }
    if (await this.rewindTo(turnId, "edit")) {
      await this.send(text, [], null, true, "steer");
    }
  }

  /** Ask again: rewind the turn and send exactly what started it. */
  async retryTurn(turnId: string): Promise<void> {
    const session = this.session;
    const original = session?.userEntryFor(turnId);
    if (!session || !original) {
      return;
    }
    const input = session.turnInput(turnId);
    if (await this.rewindTo(turnId, "retry")) {
      if (input) {
        await this.dispatch(original.text, original.attachments, input, readSettings().chatMode);
      } else {
        await this.send(original.text, [], null, false, "steer");
      }
    }
  }

  /** The text of a chat entry (a message, a plan, a command and its output), or null. */
  entryText(entryId: string): string | null {
    const entry = this.session?.snapshot().entries.find((candidate) => candidate.id === entryId);
    return entry?.kind === "user" || entry?.kind === "assistant" || entry?.kind === "plan"
      ? entry.text
      : entry?.kind === "command"
        ? `${entry.command}\n${entry.output}`
        : null;
  }

  async copyEntry(entryId: string): Promise<void> {
    const text = this.entryText(entryId);
    if (text) {
      await vscode.env.clipboard.writeText(text);
    }
  }

  /** Puts a code block from the chat into the editor, replacing the selection. */
  async insertCode(text: string): Promise<void> {
    const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
    if (!editor) {
      const document = await vscode.workspace.openTextDocument({ content: text });
      await vscode.window.showTextDocument(document);
      return;
    }
    await editor.edit((builder) => {
      for (const selection of editor.selections) {
        builder.replace(selection, text);
      }
    });
    await vscode.window.showTextDocument(editor.document, editor.viewColumn);
  }

  /** Download, save into the project, or carry out a plan the agent wrote in Plan mode. */
  async planAction(action: "download" | "save" | "implement", entryId: string): Promise<void> {
    const entry = this.session?.snapshot().entries.find((candidate) => candidate.id === entryId);
    const markdown = entry?.kind === "assistant" || entry?.kind === "plan" ? entry.text.trim() : "";
    if (!markdown) {
      return;
    }
    const name = planFileName(markdown);
    const root = resolveWorkspaceRoot();

    if (action === "implement") {
      await this.setChatMode("agent");
      await this.send(IMPLEMENT_PLAN_PROMPT, [], null, false, "queue");
      return;
    }
    if (action === "save" && root) {
      const target = vscode.Uri.joinPath(vscode.Uri.file(root), ".ditfa", "plans", name);
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(target, ".."));
      await vscode.workspace.fs.writeFile(target, Buffer.from(`${markdown}\n`, "utf8"));
      await vscode.window.showTextDocument(target, { preview: true });
      void vscode.window.showInformationMessage(`Plan saved to ${vscode.workspace.asRelativePath(target)}.`);
      return;
    }
    const defaultUri = root
      ? vscode.Uri.joinPath(vscode.Uri.file(root), name)
      : vscode.Uri.file(join(process.env.HOME ?? process.cwd(), name));
    const target = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { Markdown: ["md"] },
      title: "Download plan",
    });
    if (target) {
      await vscode.workspace.fs.writeFile(target, Buffer.from(`${markdown}\n`, "utf8"));
      void vscode.window.showInformationMessage(`Plan saved to ${target.fsPath}.`);
    }
  }

  private async sendNextQueued(): Promise<void> {
    const next = this.queue.next();
    this.publishQueue();
    if (next) {
      await this.dispatch(next.text, next.payload.attachments, next.payload.input, next.payload.mode);
    }
  }

  private publishQueue(): void {
    this.queueEmitter.fire({ queue: this.queue.view(), paused: this.queue.isPaused });
  }

  /** Stop means stop: a turn that does not end promptly loses its engine. */
  async interrupt(): Promise<void> {
    if (this.session) await this.interruptSession(this.session);
  }

  /** Stops one conversation's turn; the others keep running. */
  private async interruptSession(session: ThreadSession): Promise<void> {
    this.advisor.cancelThread(session.threadId);
    if (session !== this.session) {
      if (session.turnActive) await session.interrupt().catch((error: unknown) => this.logger.error("interrupt failed", error));
      return;
    }
    if (!session.turnActive) {
      return;
    }
    this.stopRequested = true;
    try {
      await session.interrupt();
    } catch (error) {
      this.logger.error("interrupt failed", error);
    }
    clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => {
      if (this.session === session && session.turnActive) {
        this.logger.warn("turn ignored the interrupt; restarting the engine");
        void this.restartKeepingThread("The turn did not stop, so the engine was restarted.");
      }
    }, STOP_DEADLINE_MS);
  }

  async review(): Promise<void> {
    await this.ensureThread();
    await this.session?.review();
  }

  async compact(): Promise<void> {
    if (!this.session?.threadId) {
      void vscode.window.showInformationMessage("Nothing to compact yet: this conversation is empty.");
      return;
    }
    await this.session.compact();
  }

  async runSlashCommand(id: string): Promise<void> {
    switch (id) {
      case "new":
        await this.newThread();
        break;
      case "review":
        await this.review();
        break;
      case "compact":
        await this.compact();
        break;
      case "advisor":
        this.openAdvisorEmitter.fire();
        break;
      case "undo": {
        const turnId = this.session?.latestTurnId;
        if (turnId) {
          await this.restoreCheckpoint(turnId);
        }
        break;
      }
      case "doctor":
        await this.runDoctor();
        break;
    }
  }

  async runErrorAction(action: ErrorAction): Promise<void> {
    switch (action) {
      case "signIn":
        await this.setupProvider(this.effectiveProviderId() ?? "ditfa");
        break;
      case "retry":
        await this.session?.resend(this.turnOptions());
        break;
      case "compact":
        await this.compact();
        break;
      case "selectModel":
        await vscode.commands.executeCommand("ditfa.selectProvider");
        break;
    }
  }

  /** Opens the diff for one file inside a transcript entry or a pending approval. */
  async openDiff(entryId: string, path: string): Promise<void> {
    const change = this.findChange(entryId, path);
    if (!change) {
      void vscode.window.showWarningMessage(`Ditfa has no recorded diff for ${path}.`);
      return;
    }
    const entry = this.session
      ?.snapshot()
      .entries.find((candidate) => candidate.id === entryId && candidate.kind === "fileChange");
    const applied = entry?.kind === "fileChange" && entry.status === "applied";
    await this.diffs.showChange(change, applied, this.threadCwd());
  }

  /**
   * The agent believes the whole patch landed. When the user left hunks out mid-turn,
   * say so now, as a steer, instead of letting it build on lines that are gone.
   */
  private async tellAgentWhatWasLeftOut(session: ThreadSession): Promise<void> {
    if (!session.turnActive) {
      return;
    }
    const notes = session.takeNotes();
    if (notes.length === 0) {
      return;
    }
    const text = notes.join("\n");
    try {
      await session.send({ text, attachments: [] }, [{ type: "text", text, text_elements: [] }], this.turnOptions());
    } catch (error) {
      this.logger.warn(`could not tell the agent about the hunks left out: ${error instanceof Error ? error.message : error}`);
    }
  }

  /** Takes chosen hunks of an applied edit back out. */
  async revertHunks(entryId: string, path: string, hunks: number[]): Promise<void> {
    await this.hunkReview.revertHunks(entryId, path, hunks);
  }

  async undoFile(entryId: string, path: string): Promise<void> {
    await this.hunkReview.undoFile(entryId, path);
  }

  async reviewTurn(turnId: string): Promise<void> {
    const changes = this.session?.changesIn(turnId) ?? [];
    if (changes.length > 0) {
      await this.diffs.showAll("Ditfa: changes in this turn", changes, this.threadCwd());
    }
  }

  /**
   * Rewinds to just before `turnId`: reverts the files the agent changed since,
   * drops those turns from the conversation, and puts the message back in the
   * composer so it can be edited and sent again.
   */
  async restoreCheckpoint(turnId: string, confirmed = false): Promise<void> {
    await this.rewindTo(turnId, "restore", confirmed);
  }

  /**
   * Reverts the files changed from `turnId` on and drops those turns. Asks first whenever files would change;
   * Edit and Retry on a turn that changed nothing go straight through. Returns whether it rewound.
   */
  private async rewindTo(turnId: string, purpose: RewindPurpose, confirmed = false): Promise<boolean> {
    const session = this.session;
    const cwd = this.threadCwd();
    if (!session || !cwd) {
      return false;
    }
    if (session.turnActive) {
      void vscode.window.showWarningMessage("Stop the current turn first.");
      return false;
    }

    const changes = session.changesSince(turnId);
    const plan = await planRevert(changes, cwd, readText);

    // A file with unsaved edits would be silently overwritten on disk.
    const dirty = new Set(
      vscode.workspace.textDocuments.filter((doc) => doc.isDirty).map((doc) => doc.uri.fsPath),
    );
    const steps = plan.steps.filter((step) => !dirty.has(step.path));
    const skipped = [
      ...plan.skipped,
      ...plan.steps
        .filter((step) => dirty.has(step.path))
        .map((step) => ({ path: step.path, reason: "it has unsaved edits" })),
    ];
    const later = session.isLatestTurn(turnId) ? "" : " Later messages are removed too.";

    // Confirmed in the panel's card: the dialog only comes back to name files that will be left alone.
    if (confirmed ? skipped.length > 0 : purpose === "restore" || steps.length > 0 || skipped.length > 0) {
      const fileLine =
        steps.length === 0
          ? "No files need reverting."
          : `${steps.length} file${steps.length === 1 ? "" : "s"} will be reverted.`;
      const skippedLine =
        skipped.length > 0
          ? `\n\nLeft alone:\n${skipped.map((item) => `• ${vscode.workspace.asRelativePath(item.path)}: ${item.reason}`).join("\n")}`
          : "";
      const title =
        purpose === "edit"
          ? "Edit this message and send it again?"
          : purpose === "retry"
            ? "Ask this again?"
            : "Go back to before this message?";
      const button = purpose === "edit" ? "Edit and send" : purpose === "retry" ? "Ask again" : "Restore";
      const confirmed = await vscode.window.showWarningMessage(
        title,
        {
          modal: true,
          detail: `${fileLine} The conversation rewinds to this point.${later}\n\nEffects of commands the agent ran, such as installed packages, are not undone.${skippedLine}`,
        },
        button,
      );
      if (confirmed !== button) {
        return false;
      }
    }

    for (const step of steps) {
      const uri = vscode.Uri.file(step.path);
      if (step.content === null) {
        await vscode.workspace.fs.delete(uri, { useTrash: true });
      } else {
        await vscode.workspace.fs.writeFile(uri, Buffer.from(step.content, "utf8"));
      }
    }

    const original = session.userEntryFor(turnId);
    try {
      await session.rollbackTo(turnId);
      if (original && purpose === "restore") {
        this.composerEmitter.fire(original.text);
      }
      return true;
    } catch (error) {
      this.logger.error("rollback failed", error);
      session.notice("Files were restored, but the conversation could not be rewound.", "warning");
      return false;
    }
  }

  async searchFiles(query: string, limit = 12): Promise<FileSuggestion[]> {
    const client = this.client;
    const roots = workspaceRoots();
    if (roots.length === 0) {
      return [];
    }

    const relative = (uri: vscode.Uri) => vscode.workspace.asRelativePath(uri, roots.length > 1);
    const fromUris = (uris: readonly vscode.Uri[]): FileSuggestion[] =>
      uris.map((uri) => ({ label: uri.path.split("/").pop() ?? uri.fsPath, path: relative(uri), kind: "file" as const }));

    // An empty query means "what am I working on": the open tabs of this workspace, then its files.
    if (query.length === 0) {
      const seen = new Set<string>();
      const tabs = vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .flatMap((tab) => (tab.input instanceof vscode.TabInputText ? [tab.input.uri] : []))
        .filter((uri) => uri.scheme === "file" && vscode.workspace.getWorkspaceFolder(uri) !== undefined)
        .filter((uri) => !seen.has(uri.fsPath) && seen.add(uri.fsPath) !== undefined)
        .slice(0, limit);
      if (tabs.length >= limit) return fromUris(tabs);
      // With no file open the list used to stay empty, so "@" seemed to do nothing.
      const more = await vscode.workspace.findFiles("**/*", FILE_SEARCH_EXCLUDE, limit * 2);
      const rest = more.filter((uri) => !seen.has(uri.fsPath)).slice(0, limit - tabs.length);
      return fromUris([...tabs, ...rest]);
    }

    try {
      if (!client) {
        throw new Error("not connected");
      }
      const response = await client.request("fuzzyFileSearch", {
        query,
        roots,
        cancellationToken: null,
      });
      return response.files.slice(0, limit).map((file) => ({
        label: file.file_name,
        path: roots.length === 1 ? file.path : join(file.root, file.path),
        kind: (file as { match_type?: string }).match_type === "directory" ? ("folder" as const) : ("file" as const),
      }));
    } catch (error) {
      this.logger.debug(
        `fuzzyFileSearch failed, falling back to workspace.findFiles: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      const uris = await vscode.workspace.findFiles(`**/*${query.replace(/[*?[\]{}]/g, "")}*`, FILE_SEARCH_EXCLUDE, limit);
      return fromUris(uris);
    }
  }

  activeEditor(): ActiveEditorInfo | null {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") {
      return null;
    }
    const selection = editor.selection;
    return {
      path: vscode.workspace.asRelativePath(editor.document.uri, false),
      label: editor.document.uri.path.split("/").pop() ?? editor.document.fileName,
      selection: selection.isEmpty
        ? null
        : { start: selection.start.line + 1, end: selection.end.line + 1 },
    };
  }

  /** Commands and skills for the `/` menu. Skills are the user's own, so they go first. */
  async slashCommands(): Promise<SlashCommand[]> {
    if (!this.client) {
      return BUILTIN_COMMANDS;
    }
    try {
      const roots = workspaceRoots();
      const response = await this.client.request("skills/list", { cwds: roots });
      const skills = response.data
        .flatMap((entry) => entry.skills)
        .filter((skill) => skill.enabled)
        .map(
          (skill): SlashCommand => ({
            id: `skill:${skill.name}`,
            label: skill.name,
            detail: skill.shortDescription ?? skill.description,
            kind: "skill",
            path: skill.path,
          }),
        );
      return [...BUILTIN_COMMANDS, ...skills];
    } catch (error) {
      this.logger.debug(`skills/list failed: ${error instanceof Error ? error.message : error}`);
      return BUILTIN_COMMANDS;
    }
  }

  async setupOptions(): Promise<SetupOption[]> {
    const options: SetupOption[] = [];
    for (const provider of BUILT_IN_PROVIDERS) {
      const ready =
        provider.kind === "local" && provider.baseUrl
          ? await probeLocal(provider.baseUrl)
          : provider.envKey
            ? await this.keys.has(provider.envKey)
            : false;
      options.push({
        id: provider.id,
        label: provider.id === "ditfa" ? "Sign in with Ditfa" : provider.name,
        detail:
          provider.kind === "local"
            ? ready
              ? "Running on this machine"
              : "Not running"
            : provider.kind === "account"
              ? "Your Ditfa plan, every model, nothing to configure"
              : "Use your own API key",
        kind: provider.kind,
        ready,
      });
    }
    return options;
  }

  /**
   * A key typed in the panel (`given`), or one asked for with an input box when a command started this from the
   * Command Palette. Empty input is no key.
   */
  private async keyFor(given: string | undefined, title: string, prompt: string): Promise<string | null> {
    if (given !== undefined) {
      const key = given.trim();
      return key.length >= 8 && key.length <= 512 && !/\s/.test(key) ? key : null;
    }
    const typed = await vscode.window.showInputBox({
      title,
      prompt,
      password: true,
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim().length === 0 ? "Enter an API key" : undefined),
    });
    return typed?.trim() || null;
  }

  /** Checks again whether anything can answer (a local server that just started, a key added elsewhere). */
  async refreshSetup(): Promise<void> {
    await this.refreshProviderReady();
  }

  /**
   * Saves a key typed into the settings panel without switching the chat's provider: adding a key there
   * (for the round table, say) should not move the conversation to that provider.
   */
  async saveProviderKey(id: string, key: string): Promise<void> {
    const provider = BUILT_IN_PROVIDERS.find((candidate) => candidate.id === id && candidate.kind === "apiKey");
    const apiKey = provider ? await this.keyFor(key, "", "") : null;
    if (!provider || !apiKey) {
      throw new Error("That does not look like an API key.");
    }
    if (provider.envKey) {
      await this.keys.set(provider.envKey, apiKey);
    } else {
      await this.account?.saveOpenAiKey(apiKey);
    }
    // A first provider makes the chat usable right away; otherwise the user picks it from the model menu.
    await this.refreshProviderReady();
    if (!this.providerReady) {
      await this.activateProvider(provider);
    }
  }

  /** Makes `id` the active provider, collecting whatever it needs first. */
  async setupProvider(id: string, givenKey?: string): Promise<void> {
    const provider = BUILT_IN_PROVIDERS.find((candidate) => candidate.id === id);
    if (!provider) {
      return;
    }

    if (provider.kind === "account") {
      await this.setupDitfaAccount(provider, "browser");
      return;
    }

    if (provider.kind === "apiKey") {
      const apiKey = await this.keyFor(
        givenKey,
        `${provider.name} API key`,
        provider.keyUrl ? `Stored in your system keychain. Create one at ${provider.keyUrl}` : "Stored in your system keychain",
      );
      if (!apiKey) {
        return;
      }
      if (provider.envKey) {
        await this.keys.set(provider.envKey, apiKey);
      } else {
        await this.account?.saveOpenAiKey(apiKey);
        // The engine keeps OpenAI's key in its own login; the round table and Tab read it from the keychain.
        await this.keys.set(OPENAI_KEY_ENV, apiKey);
      }
    }

    if (provider.kind === "local" && provider.baseUrl && !(await probeLocal(provider.baseUrl))) {
      // Switching to a server that is not running would only fail on the next message.
      void vscode.window.showWarningMessage(`${provider.name} is not running at ${provider.baseUrl}. Start it, then choose it again.`);
      return;
    }

    await this.activateProvider(provider);
  }

  /** Signing in to Ditfa happens in the browser; a pasted Ditfa API key is the alternative. */
  private async setupDitfaAccount(provider: ProviderInfo, method: "browser" | "key" = "browser", givenKey?: string): Promise<void> {
    if (method === "browser") {
      if (await this.ditfa.signIn()) {
        await this.activateProvider(provider);
      }
      return;
    }
    if (provider.envKey) {
      const apiKey = await this.keyFor(givenKey, "Ditfa API key", "Stored in your system keychain. Create one at chat.ditfa.com/api-keys");
      if (apiKey) {
        await this.keys.set(provider.envKey, apiKey);
        await this.activateProvider(provider);
      }
    }
  }

  async signIn(): Promise<void> {
    const provider = BUILT_IN_PROVIDERS.find((candidate) => candidate.id === "ditfa");
    if (provider) {
      await this.setupDitfaAccount(provider, "browser");
    }
  }

  async useDitfaKey(key?: string): Promise<void> {
    const provider = BUILT_IN_PROVIDERS.find((candidate) => candidate.id === "ditfa");
    if (provider) {
      await this.setupDitfaAccount(provider, "key", key);
    }
  }

  async signOut(): Promise<void> {
    if (!this.ditfa.signedIn) {
      await this.account?.signOut();
      return;
    }
    const confirmed = await vscode.window.showWarningMessage(
      "Sign out of Ditfa on this machine?",
      {
        modal: true,
        detail:
          "Ditfa Code stops using your Ditfa plan in this editor and turns off the keys it was given. Your conversations stay.",
      },
      "Sign out",
    );
    if (confirmed === "Sign out") {
      await this.ditfa.signOut();
      void vscode.window.showInformationMessage("Signed out of Ditfa.");
    }
  }

  /**
   * The editor's own short model calls through the Ditfa account, for someone signed in with Ditfa as the provider:
   * no API key, the plan's models, the account's usage. Null otherwise.
   */
  accountAssist(): { run(request: LlmRequest, signal: AbortSignal): Promise<LlmResult> } | null {
    if (this.effectiveProviderId() !== "ditfa" || !this.ditfa.signedIn) return null;
    const model = this.completion.chatModel();
    return { run: (request, signal) => this.ditfa.cloud.assist(model, request, signal) };
  }

  /** The billing page with the next plan selected, or the plans page. */
  async openUpgrade(): Promise<void> {
    const view = this.ditfa.view;
    const url = view.profile?.upgrade?.url ?? view.links?.billing ?? "https://chat.ditfa.com/billing";
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  /** Switches to `provider` and restarts so the engine sees any new key. */
  private async activateProvider(provider: ProviderInfo): Promise<void> {
    await updateSetting("provider", provider.id);
    await updateSetting("model", "");
    await this.reconnect(`provider set to ${provider.id}`);
    await this.newThread();
  }

  async providerChoices(): Promise<ProviderInfo[]> {
    await this.connect();
    return (await this.providers?.listProviders(resolveWorkspaceRoot())) ?? this.offlineProviders();
  }

  private offlineProviders(): ProviderInfo[] {
    return [...BUILT_IN_PROVIDERS, ...this.customProviders.providerInfos()];
  }

  /**
   * Adds or edits a custom provider. Its definition reaches the engine when a thread starts or resumes, its key and
   * header values when the engine starts: a change restarts it (resuming the open thread), now or, while a turn
   * runs, before the next message.
   */
  async saveCustomProvider(input: CustomProviderInput, editingId?: string): Promise<string> {
    const { record, engineChanged } = await this.customProviders.save(input, editingId);
    this.providers?.invalidate();
    if (engineChanged) {
      this.keysStale = true;
      await this.applyStaleKeys();
    }
    await this.refreshProviderReady();
    // Like a first key: with nothing else that can answer, the chat moves to the new provider.
    if (editingId === undefined && !this.providerReady) {
      await this.selectProvider(record.id);
    }
    this.pushHeader();
    return record.id;
  }

  async removeCustomProvider(id: string): Promise<void> {
    const removed = await this.customProviders.remove(id);
    if (!removed) return;
    this.providers?.invalidate();
    // The engine no longer knows this provider, so a thread on it could not even resume.
    if (this.effectiveProviderId() === id) {
      await updateSetting("provider", "");
      await updateSetting("model", "");
      if (this.session?.threadId) await this.newThread();
    }
    if (removed.hasKey || removed.headerNames.length > 0) {
      this.keysStale = true;
      await this.applyStaleKeys();
    }
    await this.refreshProviderReady();
    this.pushHeader();
  }

  async clearCustomProviderKey(id: string): Promise<void> {
    if (!(await this.customProviders.clearKey(id))) return;
    this.providers?.invalidate();
    this.keysStale = true;
    await this.applyStaleKeys();
  }

  /** Restarts the engine with the current keys, unless a turn is running (the next message does it then). */
  private async applyStaleKeys(): Promise<void> {
    if (!this.keysStale || !this.client || this.session?.turnActive) return;
    if (this.backgroundRunning()) {
      if (!this.keysHeldNoticeShown) {
        this.keysHeldNoticeShown = true;
        void vscode.window.showInformationMessage("The new keys apply once the conversations running in the background finish.");
      }
      return;
    }
    this.keysHeldNoticeShown = false;
    this.keysStale = false;
    await this.reconnect("custom provider keys changed");
  }

  /** Settings' Test button: asks the service anew (not the cached list) and says what came back. */
  async testProvider(providerId: string): Promise<string> {
    await this.connect();
    this.providers?.forgetModels(providerId);
    const catalog = await this.modelCatalog(providerId, true);
    const name = catalog.providerLabel ?? providerId;
    if (catalog.error) throw new Error(catalog.error);
    if (catalog.models.length === 0) throw new Error(`${name} answered but listed no models.`);
    const count = catalog.models.length;
    return `${name} works: ${count} model${count === 1 ? "" : "s"} available.`;
  }

  /** Every provider as a tab of the model menu, with whether it can answer now. */
  async providerTabs(): Promise<ProviderTab[]> {
    const providers = await this.providerChoices();
    return Promise.all(
      providers.map(async (provider): Promise<ProviderTab> => {
        const builtIn = BUILT_IN_PROVIDERS.some((candidate) => candidate.id === provider.id);
        let ready: boolean;
        if (provider.kind === "account") {
          ready = this.ditfa.signedIn || (provider.envKey ? await this.keys.has(provider.envKey) : false);
        } else if (provider.kind === "local") {
          ready = provider.baseUrl ? await probeLocal(provider.baseUrl) : false;
        } else if (provider.envKey) {
          ready = (await this.keys.has(provider.envKey)) || Boolean(process.env[provider.envKey]);
        } else {
          // OpenAI keeps its key in the engine's own login; a custom provider brings its own settings.
          ready = provider.id === "openai" ? Boolean(this.account?.current.account) || (await this.keys.has("OPENAI_API_KEY")) : !builtIn;
        }
        return {
          id: provider.id,
          label: provider.name,
          kind: builtIn ? provider.kind : "custom",
          ready,
          ...(provider.keyUrl ? { keyUrl: provider.keyUrl } : {}),
          ...(provider.baseUrl && provider.kind === "local" ? { baseUrl: provider.baseUrl } : {}),
        };
      }),
    );
  }

  /**
   * `strict` is Settings' key test: the service has to answer with its list; ids typed when a provider was added
   * prove nothing about the key.
   */
  async modelCatalog(providerId?: string, strict = false): Promise<ModelCatalog> {
    await this.connect();
    const providers = await this.providerChoices();
    const activeProvider = this.effectiveProviderId();
    const id = providerId ?? activeProvider;
    const provider = providers.find((candidate) => candidate.id === id) ?? null;
    const tabs = await this.providerTabs();
    const base = { provider: id, providerLabel: provider?.name ?? null, activeProvider, providers: tabs };
    if (!this.providers) {
      return { ...base, models: [], error: "The Ditfa engine is not running." };
    }
    if (provider && !tabs.find((tab) => tab.id === provider.id)?.ready) {
      // The menu shows the provider's own setup (key form, sign-in, local help) instead of a failed request.
      return { ...base, models: [], error: null };
    }
    if (provider?.id === "ditfa" && this.ditfa.signedIn) {
      try {
        const models = await this.ditfaModelChoices();
        this.rememberCapabilities(models);
        return { ...base, models, error: null };
      } catch (error) {
        this.logger.debug(`Ditfa model list failed, using the engine's: ${error instanceof Error ? error.message : error}`);
      }
    }
    try {
      // A stored key only goes to the built-in provider's own URL, whatever a (project) config says.
      const trusted = provider ? trustedEndpoint(provider) : null;
      if (provider && !trusted) {
        return { ...base, models: [], error: `${provider.name} is defined in your Ditfa config; pick its models by id.` };
      }
      const apiKey = trusted?.keyEnv ? await this.keys.get(trusted.keyEnv) : undefined;
      const custom = provider?.userAdded ? this.customProviders.find(provider.id) : undefined;
      if (custom) return { ...base, ...(await this.customModels(custom, apiKey, strict)) };
      const models = await this.providers.listModels(trusted?.provider ?? provider, apiKey);
      this.rememberCapabilities(models);
      return { ...base, models, error: null };
    } catch (error) {
      return { ...base, models: [], error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** What a custom provider's `/models` lists, else the ids typed when it was added. */
  private async customModels(
    record: NonNullable<ReturnType<CustomProviderStore["find"]>>,
    apiKey: string | undefined,
    strict = false,
  ): Promise<{ models: ModelChoice[]; error: string | null }> {
    const typed = record.models.map(
      (id): ModelChoice => ({ id, label: id, description: null, efforts: [], isDefault: false }),
    );
    let listed: ModelChoice[] = [];
    let failure: string | null = null;
    try {
      const provider = (await this.providerChoices()).find((candidate) => candidate.id === record.id);
      listed = provider ? await this.providers!.listModels(provider, apiKey, await this.customProviders.headerValues(record)) : [];
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    const models = [...listed, ...typed.filter((model) => !listed.some((other) => other.id === model.id))];
    this.rememberCapabilities(listed);
    if (strict && listed.length === 0) return { models: [], error: failure ?? `${record.name} answered but listed no models.` };
    if (models.length > 0) return { models, error: null };
    return { models, error: failure ? `${failure} It may not list its models.` : `${record.name} did not list any models.` };
  }

  /**
   * The models of Ditfa's menu: the plan's own chat models usable (every plan, Free included, paid from the plan's
   * usage), the others locked with the lowest plan that includes them. An older server lists only Developer API
   * models, locked unless the plan has API access.
   */
  private async ditfaModelChoices(): Promise<ModelChoice[]> {
    const key = await this.keys.get(DITFA_ENGINE_ENV);
    const editor = key ? await fetchEditorModels(DITFA_MODELS_URL, key).catch(() => null) : null;
    const upgrade = this.ditfa.view.profile?.upgrade?.plan ?? null;
    const included = editor !== null || this.ditfa.view.modelsIncluded !== false;
    const models: EditorModel[] =
      editor ??
      (await this.ditfa.cloud.apiModels()).models.map((model) => ({ ...model, isDefault: false, requiredPlans: [] }));
    const usable = models.filter((model) => included && model.available);
    this.ditfaNoModels = models.length > 0 && usable.length === 0;
    this.defaultDitfaModel = (usable.find((model) => model.isDefault) ?? usable[0])?.id ?? null;
    return models.map((model) => {
      const locked = !included || !model.available;
      return {
        id: model.id,
        label: model.name || model.id,
        description: model.description,
        efforts: [],
        isDefault: model.isDefault,
        capabilities: {
          vision: model.supportsVision,
          tools: model.supportsTools,
          reasoning: model.supportsReasoning,
          efforts: [],
          contextWindow: contextWindowTokens(model.contextWindow),
        },
        locked,
        requiredPlan: locked ? (lowestPlan(model.requiredPlans.filter((plan) => plan !== "free")) ?? upgrade) : null,
      };
    });
  }

  private rememberCapabilities(models: ModelChoice[]): void {
    let labelsChanged = false;
    for (const model of models) {
      if (model.capabilities) {
        this.modelCaps.set(model.id, model.capabilities);
      }
      if (model.contextWindow) this.listedWindows.set(model.id, model.contextWindow);
      if (model.label && model.label !== model.id && this.knownModelLabels()[model.id] !== model.label) {
        this.modelLabels = { ...this.knownModelLabels(), [model.id]: model.label };
        labelsChanged = true;
      }
    }
    if (labelsChanged) {
      void this.context.globalState.update(MODEL_LABELS_KEY, this.modelLabels);
    }
    this.pushHeader();
  }

  /**
   * A model change applies to the next message; the conversation carries on. A model of another provider moves
   * the chat to that provider first, which starts a new conversation (a thread keeps its provider).
   */
  async selectModel(model: string, effort: string | null, providerId?: string): Promise<void> {
    if (providerId && providerId !== this.effectiveProviderId()) {
      const provider = (await this.providerChoices()).find((candidate) => candidate.id === providerId);
      if (!provider) {
        return;
      }
      await updateSetting("provider", provider.id);
      this.providers?.invalidate();
      if (this.session?.threadId) {
        await this.newThread();
      }
    }
    await updateSetting("model", model);
    await updateSetting("reasoningEffort", effort ?? "");
    await this.refreshProviderReady();
  }

  /** A provider is fixed for the life of a thread, so changing it starts a new one. */
  async selectProvider(id: string): Promise<void> {
    const provider = (await this.providerChoices()).find((candidate) => candidate.id === id);
    if (!provider) {
      return;
    }
    const needsKey = provider.envKey !== null && !(await this.keys.has(provider.envKey));
    if (needsKey || provider.kind === "account") {
      await this.setupProvider(id);
      return;
    }
    await updateSetting("provider", id);
    // The engine's default model belongs to another service; a custom provider starts on a model it named.
    await updateSetting("model", this.customProviders.find(id)?.models[0] ?? "");
    this.providers?.invalidate();
    if (this.session?.threadId) {
      await this.newThread();
    }
    await this.refreshProviderReady();
    this.pushHeader();
    // The new provider's model sizes, known before its first message.
    void this.modelCatalog(id).catch(() => undefined);
  }

  async setChatMode(mode: ChatMode): Promise<void> {
    await updateSetting("chatMode", mode);
    this.pushHeader();
  }

  async setPermission(level: PermissionLevel): Promise<void> {
    if (level === "full") {
      const confirmed = await vscode.window.showWarningMessage(
        "Full access removes the sandbox. The agent can run any command and change any file this account can reach, without asking.",
        { modal: true },
        "Enable full access",
      );
      if (confirmed !== "Enable full access") {
        this.pushHeader();
        return;
      }
    }
    const next = settingsForPermission(level);
    await updateSetting("approvalPolicy", next.approvalPolicy);
    await updateSetting("sandboxMode", next.sandboxMode);
    this.pushHeader();
  }

  /** Installs the engine, then connects. Driven by a button, never by surprise. */
  async installEngine(): Promise<void> {
    if (this.connectionState === "installing") {
      return;
    }
    this.connectionState = "installing";
    this.connectionError = null;
    this.setInstallProgress({ stage: "download", percent: 0 });
    try {
      await this.connecting?.catch(() => undefined);
      this.teardownConnection();
      await installEngine(
        managedBinaryDirectory(this.context),
        (progress) => this.setInstallProgress(progress),
        this.logger,
      );
      this.install = null;
      this.connectionState = "starting";
      await this.connect();
    } catch (error) {
      this.logger.error("engine install failed", error);
      this.install = null;
      this.failConnection(error instanceof Error ? error.message : String(error));
    }
  }

  async runDoctor(): Promise<void> {
    const settings = readSettings();
    const stored: string[] = [];
    for (const envKey of [...PROVIDER_ENV_KEYS, ...this.customProviders.envNames()]) {
      if (await this.keys.has(envKey)) {
        stored.push(envKey);
      }
    }
    const content = await buildDoctorReport({
      extensionVersion: this.extensionVersion(),
      binary: this.binary,
      binaryAttempts: this.binaryAttempts,
      connection: this.connectionState,
      connectionError: this.connectionError,
      engineVersion: this.client?.version ?? null,
      provider: this.effectiveProviderId(),
      model: settings.model || this.session?.snapshot().context?.model || this.configuredModel,
      storedKeys: stored,
    });
    const document = await vscode.workspace.openTextDocument({ content, language: "markdown" });
    await vscode.window.showTextDocument(document, { preview: true });
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.restartTimer);
    clearTimeout(this.stopTimer);
    this.teardownConnection();
    this.diffs.dispose();
    this.statusBar.dispose();
    this.stateEmitter.dispose();
    this.patchEmitter.dispose();
    this.entryEmitter.dispose();
    this.removeEmitter.dispose();
    this.composerEmitter.dispose();
    this.editorEmitter.dispose();
    this.queueEmitter.dispose();
    this.chimeEmitter.dispose();
    this.connectedEmitter.dispose();
    this.openAdvisorEmitter.dispose();
    this.threadsEmitter.dispose();
    this.advisor.cancelAll();
    for (const subscription of this.subscriptions) {
      subscription.dispose();
    }
  }

  private async ensureThread(): Promise<void> {
    await this.connect();
    const session = this.session;
    if (session && !session.threadId) {
      await this.startThread(session);
      await this.rememberThread(session.threadId);
    }
  }

  private async doConnect(): Promise<void> {
    this.connectionState = "starting";
    this.connectionError = null;
    this.pushHeader();
    this.updateStatusBar();

    const settings = readSettings();
    try {
      this.binary = resolveBinary(this.context, this.logger);
      this.binaryAttempts = [];
    } catch (error) {
      if (error instanceof BinaryNotFoundError) {
        this.binary = null;
        this.binaryAttempts = error.attempts;
        this.connectionState = "missingBinary";
        this.publishState();
        this.pushHeader();
        this.updateStatusBar();
        return;
      }
      throw error;
    }

    // The environment is read fresh below, so any key saved until now is in it.
    this.keysStale = false;
    try {
      const client = await AppServerClient.start({
        executable: this.binary.path,
        cwd: resolveWorkspaceRoot(),
        ditfaHome: settings.ditfaHome || undefined,
        env: {
          ...(await this.keys.environment([...PROVIDER_ENV_KEYS, DITFA_TOOLS_ENV, ...this.customProviders.envNames()])),
          ...settings.env,
        },
        clientVersion: this.extensionVersion(),
        logger: this.logger,
      });
      this.client = client;
      this.wireClient(client);
      await this.startServices(client);

      this.connectionState = "ready";
      this.connectionError = null;
      this.publishState();
      this.stateEmitter.fire();
      this.updateStatusBar();
    } catch (error) {
      this.logger.error("could not start the ditfa app-server", error);
      this.failConnection(error instanceof Error ? error.message : String(error));
    }
  }

  private wireClient(client: AppServerClient): void {
    client.onNotification((notification) => {
      this.routeNotification(notification);
      this.account?.handleNotification(notification);
      if (notification.method === "serverRequest/resolved") {
        this.approvals?.serverResolved(notification.params.requestId);
      }
    });

    client.onExit(() => {
      if (!this.disposed && client === this.client) {
        this.handleCrash(client.lastError());
      }
    });
  }

  /**
   * One session per conversation. The open one is `this.session`; a conversation left while its turn runs keeps
   * going in `background` and its row in the history shows how it is doing.
   */
  private createSession(client: AppServerClient): ThreadSession {
    const session = new ThreadSession(client, this.logger, this.store);
    const shown = () => this.session === session;
    const subscriptions: vscode.Disposable[] = [
      session.onEntry((entry) => shown() && this.entryEmitter.fire(entry)),
      session.onRemoveEntry((id) => shown() && this.removeEmitter.fire(id)),
      session.onReset(() => shown() && this.stateEmitter.fire()),
      session.onPlan(({ plan, explanation }) => {
        if (shown()) this.patchEmitter.fire({ plan, planExplanation: explanation });
      }),
      session.onUsage((usage) => {
        // The limit holds for every conversation, the ones running out of sight too.
        this.enforceBudget(session);
        if (shown()) this.patchEmitter.fire({ tokenUsage: usage });
      }),
      session.onTurnActiveChanged((active) => this.onTurnActive(session, active)),
      session.onContextChanged(() => {
        if (!shown()) return;
        this.pushHeader();
        this.updateStatusBar();
      }),
      session.onFileChangeApplied((entry) => {
        const skips = this.approvals?.takeSkips(entry.id);
        if (skips) {
          void this.hunkReview.applySkips(entry, skips).then(() => this.tellAgentWhatWasLeftOut(session));
        }
      }),
      session.onLoopDetected((command) => {
        session.notice(`Stopped: the agent ran \`${command}\` six times in a row without progress.`, "warning");
        void this.interruptSession(session);
      }),
    ];
    this.sessionSubscriptions.set(session, subscriptions);
    return session;
  }

  private dropSession(session: ThreadSession): void {
    for (const subscription of this.sessionSubscriptions.get(session) ?? []) subscription.dispose();
    this.sessionSubscriptions.delete(session);
    this.queues.delete(session);
    session.dispose();
  }

  private disposeSessions(): void {
    for (const session of [...this.sessionSubscriptions.keys()]) this.dropSession(session);
    this.background.clear();
  }

  /** Every notification goes to the session of the conversation it is about. */
  private routeNotification(notification: ServerNotification): void {
    const params = notification.params as Record<string, unknown> | undefined;
    const threadId =
      params && typeof params.threadId === "string"
        ? params.threadId
        : notification.method === "thread/started"
          ? notification.params.thread.id
          : null;
    const owner = threadId ? this.background.get(threadId) : undefined;
    (owner ?? this.session)?.handleNotification(notification);
  }

  private onTurnActive(session: ThreadSession, active: boolean): void {
    if (!active && this.recoverFromOverflow(session)) return;
    const threadId = session.threadId;
    const shown = this.session === session;
    if (active) {
      if (threadId) this.setRunStatus(threadId, "running");
    } else if (threadId) {
      const status = session.lastTurnStatus;
      // A finished conversation the user is looking at needs no mark; one they left shows green (or red) until opened.
      this.setRunStatus(threadId, status === "interrupted" ? null : shown ? null : status === "failed" ? "failed" : "done");
    }
    if (shown) {
      this.patchEmitter.fire({ turnActive: active });
      this.updateStatusBar();
      if (!active) {
        clearTimeout(this.stopTimer);
        this.approvals?.cancelThread(threadId);
        void this.account?.refreshRateLimits();
        void this.afterTurn(session);
      }
      return;
    }
    if (!active) {
      this.approvals?.cancelThread(threadId);
      void this.afterBackgroundTurn(session);
    }
  }

  /**
   * A turn that failed because the window was full: compact, then send the same message again, without the user
   * having to. Returns true while the recovery is under way, so the turn does not count as finished yet.
   */
  private recoverFromOverflow(session: ThreadSession): boolean {
    const stage = this.overflowRecovery.get(session);
    if (stage === "compacting") {
      this.overflowRecovery.set(session, "done");
      if (session.lastTurnStatus === "completed" && session.hasLastMessage) {
        session.notice("Sending your message again with the shorter context.", "info");
        void session.resend(this.turnOptionsFor(session)).catch((error: unknown) => {
          this.logger.error("resend after compaction failed", error);
          this.onTurnActive(session, false);
        });
        return true;
      }
      return false;
    }
    if (stage === undefined && session.lastTurnStatus === "failed" && session.lastTurnOverflowed && session.threadId) {
      this.overflowRecovery.set(session, "compacting");
      session.notice("The conversation filled the model's context window, so it is being compacted and your message sent again.", "info");
      void session.compact().catch((error: unknown) => {
        this.logger.error("automatic compaction failed", error);
        this.overflowRecovery.set(session, "done");
        this.onTurnActive(session, false);
      });
      return true;
    }
    return false;
  }

  /** A conversation running out of sight finished: say so, send what was queued for it, or let it go. */
  private async afterBackgroundTurn(session: ThreadSession): Promise<void> {
    const status = session.lastTurnStatus ?? "completed";
    const queue = this.queueOf(session);
    if (status !== "completed") queue.pause();
    if (status !== "interrupted" && queue.size === 0) this.notifyTurnFinished(session, status);
    const next = status === "completed" ? queue.next() : undefined;
    if (next) {
      await this.dispatch(next.text, next.payload.attachments, next.payload.input, next.payload.mode, session);
      return;
    }
    const threadId = session.threadId;
    if (this.session !== session && !session.turnActive && threadId && this.background.get(threadId) === session) {
      this.background.delete(threadId);
      this.dropSession(session);
      this.threadsEmitter.fire();
    }
    // New keys waited for this run to end.
    if (!this.session?.turnActive) await this.applyStaleKeys();

  }

  /** How many conversations are working right now, the open one included. */
  private runningCount(): number {
    let count = this.session?.turnActive ? 1 : 0;
    for (const session of this.background.values()) if (session.turnActive) count += 1;
    return count;
  }

  /** Stops every conversation at work, the open one and those out of sight. */
  async interruptAll(): Promise<void> {
    const sessions = [...this.background.values(), ...(this.session ? [this.session] : [])].filter((session) => session.turnActive);
    // Stopped means stopped: nothing queued starts on its own afterwards.
    for (const session of sessions) this.queueOf(session).pause();
    this.publishQueue();
    await Promise.all(sessions.map((session) => this.interruptSession(session)));
  }

  /** Whether a conversation out of sight is still working; restarting the engine would cut it off. */
  private backgroundRunning(): boolean {
    return [...this.background.values()].some((session) => session.turnActive);
  }

  private setRunStatus(threadId: string, status: ThreadRunStatus | null): void {
    if ((this.runStatus.get(threadId) ?? null) === status) return;
    if (status) this.runStatus.set(threadId, status);
    else this.runStatus.delete(threadId);
    this.threadsEmitter.fire();
  }

  /** Conversations waiting on an approval or a question show amber in the history. */
  private refreshWaiting(): void {
    const waiting = this.approvals?.waitingThreads() ?? new Set<string>();
    let changed = false;
    for (const [threadId, status] of this.runStatus) {
      if (status === "waiting" && !waiting.has(threadId)) {
        this.runStatus.set(threadId, this.background.get(threadId)?.turnActive || this.session?.threadId === threadId ? "running" : "done");
        changed = true;
      }
    }
    for (const threadId of waiting) {
      if (threadId !== this.session?.threadId && this.runStatus.get(threadId) !== "waiting") {
        this.runStatus.set(threadId, "waiting");
        changed = true;
      }
    }
    if (changed) this.threadsEmitter.fire();
  }

  /** How each conversation is doing, for the dots in the history. */
  runStatuses(): Record<string, ThreadRunStatus> {
    return Object.fromEntries(this.runStatus);
  }

  /**
   * Leaves the open conversation for another. A running one keeps going in the background; an idle one's session
   * is reused for the next conversation, so nothing piles up.
   */
  private parkCurrent(): ThreadSession | undefined {
    const current = this.session;
    if (!current || !this.client) return undefined;
    const threadId = current.threadId;
    if (threadId && current.turnActive) {
      this.background.set(threadId, current);
      this.setRunStatus(threadId, this.approvals?.waitingThreads().has(threadId) ? "waiting" : "running");
      const fresh = this.createSession(this.client);
      this.session = fresh;
      return fresh;
    }
    // The idle session is reused: what was held for the conversation being left must not follow into the next one.
    // (A fresh queue is made on first use; one a restart kept for the next conversation is taken up then.)
    this.queues.get(current)?.clear();
    this.queues.delete(current);
    return current;
  }

  private queueOf(session: ThreadSession): MessageQueue<QueuedPayload> {
    let queue = this.queues.get(session);
    if (!queue) {
      // The open conversation takes over what was held while there was no session (before the engine was up, or
      // across a restart).
      const kept = session.threadId ? this.heldQueues.get(session.threadId) : undefined;
      if (kept) {
        queue = kept;
        this.heldQueues.delete(session.threadId!);
      } else if (session === this.session && this.idleQueue.size > 0) {
        queue = this.idleQueue;
        this.idleQueue = new MessageQueue<QueuedPayload>();
      } else {
        queue = new MessageQueue<QueuedPayload>();
      }
      this.queues.set(session, queue);
    }
    return queue;
  }

  /** The open conversation's queue. A blank window, before the engine is up, gets one that is kept for it. */
  private get queue(): MessageQueue<QueuedPayload> {
    return this.session ? this.queueOf(this.session) : this.idleQueue;
  }

  private async startServices(client: AppServerClient): Promise<void> {
    const approvals = new ApprovalService(this.logger, (itemId) => this.lookupFileChanges(itemId));
    const account = new AccountManager(client, this.logger);
    const providers = new ProviderRegistry(client, this.logger, () => this.customProviders.providerInfos());

    client.setServerRequestHandler((request) =>
      request.method === "item/tool/call" ? this.advisor.handleCall(request.params) : approvals.handle(request),
    );

    this.approvals = approvals;
    const session = this.createSession(client);
    this.session = session;
    this.account = account;
    this.providers = providers;

    this.serviceSubscriptions.push(
      approvals,
      account,
      { dispose: () => this.disposeSessions() },
      approvals.onChange(() => {
        this.patchEmitter.fire({ approvals: approvals.pendingFor(this.session?.threadId ?? null) });
        this.refreshWaiting();
      }),
      account.onChange(() => {
        void this.refreshProviderReady();
        this.pushHeader();
        this.updateStatusBar();
      }),
    );

    const defaults = await providers.configuredDefaults(resolveWorkspaceRoot());
    this.configuredProvider = defaults.provider;
    this.configuredModel = defaults.model;

    await this.restoreLastThread(session);
    // Account state is a nicety; a failure here must not block the chat.
    await account.refresh();
    await this.refreshProviderReady();
    // The model's size, known before the first message, sets the new conversation's window.
    void this.modelCatalog().catch(() => undefined);
    this.connectedEmitter.fire();
  }

  /** Brings back the conversation that was open, so a reload loses nothing. */
  private async restoreLastThread(session: ThreadSession): Promise<void> {
    const threadId = this.context.workspaceState.get<string>(LAST_THREAD_KEY);
    if (!threadId) {
      return;
    }
    try {
      await session.resume(threadId, this.effectiveSettings(), resolveWorkspaceRoot(), this.threadConfig());
    } catch (error) {
      this.logger.info(`could not resume ${threadId}: ${error instanceof Error ? error.message : error}`);
      session.clear();
      await this.rememberThread(null);
    }
  }

  private async rememberThread(threadId: string | null): Promise<void> {
    await this.context.workspaceState.update(LAST_THREAD_KEY, threadId ?? undefined);
  }

  /** The engine died. Bring it back and resume, unless it keeps dying. */
  private handleCrash(detail: string): void {
    const now = Date.now();
    this.crashTimes = this.crashTimes.filter((time) => now - time < RESTART_WINDOW_MS);
    this.crashTimes.push(now);
    this.teardownConnection();

    if (this.crashTimes.length > MAX_RESTARTS) {
      this.failConnection(detail || "The Ditfa engine keeps stopping unexpectedly.");
      return;
    }

    const delay = 1000 * 2 ** (this.crashTimes.length - 1);
    this.logger.warn(`engine stopped; restarting in ${delay}ms`);
    this.connectionState = "starting";
    this.pushHeader();
    this.updateStatusBar();
    this.restartTimer = setTimeout(() => {
      void this.connect().then(() => {
        this.session?.notice("The Ditfa engine restarted. Your conversation is intact.", "warning");
      });
    }, delay);
  }

  /** A turn ended: say so if the user is elsewhere, then send the next queued message unless something went wrong. */
  private async afterTurn(session: ThreadSession): Promise<void> {
    const status = session.lastTurnStatus;
    const answer = status === "completed" ? session.lastAnswerText() : null;
    for (const resolve of this.turnWaiters.splice(0)) resolve(answer);
    const stopped = this.stopRequested || status === "interrupted";
    this.stopRequested = false;
    if (stopped || status === "failed") {
      this.queue.pause();
    }
    this.notifyTurnFinished(session, stopped ? "interrupted" : (status ?? "completed"));
    void this.ditfa.refreshProfile();
    if (this.session === session && !session.turnActive) {
      await this.sendNextQueued();
    }
  }

  private notifyTurnFinished(session: ThreadSession, status: "completed" | "failed" | "interrupted"): void {
    if (status === "interrupted" || this.queue.size > 0) {
      return;
    }
    const settings = readSettings();
    const visible = this.panelVisible();
    if (visible && settings.chime) {
      this.chimeEmitter.fire();
    }
    const watching = visible && vscode.window.state.focused;
    if (settings.notifyOnComplete === "never" || (settings.notifyOnComplete === "unfocused" && watching)) {
      return;
    }
    const preview = session.lastAnswerPreview();
    const title = status === "failed" ? "Ditfa stopped with an error" : "Ditfa finished";
    const show = status === "failed" ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    void show(`${title}${preview ? `: ${preview}` : "."}`, "Show").then((choice) => {
      if (choice === "Show") {
        void vscode.commands.executeCommand("ditfa.openChat");
      }
    });
  }

  private async restartKeepingThread(message: string): Promise<void> {
    await this.reconnect(message);
    this.session?.notice(message, "warning");
  }

  private enforceBudget(session: ThreadSession): void {
    const limit = readSettings().maxTokensPerTurn;
    if (limit > 0 && !this.budgetTripped.has(session) && session.turnActive && session.turnTokens > limit) {
      this.budgetTripped.add(session);
      session.notice(
        `Stopped: this turn used more than the ${limit.toLocaleString()} token limit set in ditfa.maxTokensPerTurn.`,
        "warning",
      );
      void this.interruptSession(session);
    }
  }

  private teardownConnection(): void {
    clearTimeout(this.stopTimer);
    // Messages waiting in any conversation survive the restart: the open one's are sent as before, a background
    // one's wait, paused, until that conversation is opened again. Taken before the sessions are dropped.
    const shownThread = this.session?.threadId;
    const held = this.session ? this.queues.get(this.session) : undefined;
    if (held && held.size > 0) this.idleQueue = held;
    for (const [threadId, session] of this.background) {
      const queue = this.queues.get(session);
      if (queue && queue.size > 0) {
        queue.pause();
        this.heldQueues.set(threadId, queue);
      }
    }
    this.approvals?.cancelAll();
    this.client?.dispose();
    this.client = undefined;
    for (const subscription of this.serviceSubscriptions) {
      subscription.dispose();
    }
    this.serviceSubscriptions = [];
    this.session = undefined;
    // A conversation still working out of sight when the engine went away was cut off: it shows red, not a silent
    // stop. The open one says so in its own transcript.
    if (shownThread) this.runStatus.delete(shownThread);
    for (const [threadId, status] of this.runStatus) {
      if (status === "running" || status === "waiting") this.runStatus.set(threadId, "failed");
    }
    this.threadsEmitter.fire();
    this.approvals = undefined;
    this.account = undefined;
    this.providers = undefined;
  }

  private failConnection(message: string): void {
    this.connectionState = "unavailable";
    this.connectionError = message;
    this.publishState();
    this.pushHeader();
    this.updateStatusBar();
  }

  private setInstallProgress(progress: InstallProgress): void {
    this.install = progress;
    this.pushHeader();
  }

  /** Mirrors the connection state into a context key for `when` clauses. */
  private publishState(): void {
    void vscode.commands.executeCommand("setContext", "ditfa.state", this.connectionState);
  }

  /**
   * Settings a turn in `mode` runs with: Chat and Plan are read-only, and a window with no folder is limited to
   * read-only whatever the mode.
   */
  private effectiveSettings(mode: ChatMode = readSettings().chatMode) {
    const settings = readSettings();
    const base = settings.provider || !this.configuredProvider ? settings : { ...settings, provider: this.configuredProvider };
    return this.applyFolderLimit(settingsForTurn({ ...base, chatMode: mode }));
  }

  /** Without a folder there is no workspace to sandbox writes into, so nothing is writable. */
  private applyFolderLimit<T extends ReturnType<typeof readSettings>>(settings: T): T {
    return workspaceRoots().length > 0 ? settings : { ...settings, ...READ_ONLY };
  }

  /** A conversation out of sight keeps its own model: the menu may have moved to another (or another provider). */
  private turnOptionsFor(session: ThreadSession, mode: ChatMode = readSettings().chatMode): TurnOptions {
    const options = this.turnOptions(mode);
    const model = session !== this.session ? session.contextModel : null;
    return model ? { ...options, settings: { ...options.settings, model } } : options;
  }

  private turnOptions(mode: ChatMode = readSettings().chatMode): TurnOptions {
    const settings = this.effectiveSettings(mode);
    return {
      settings,
      sandboxPolicy: sandboxPolicyFor(settings.sandboxMode, workspaceRoots(), settings.allowNetwork),
      mode,
    };
  }

  /**
   * 1.3 adds Auto and makes it the default. Agent was the default before, and the chat remembers the last mode, so
   * nearly everyone has "agent" stored without ever having picked it: move them to Auto once. A later choice stays.
   */
  private introduceAutoMode(): void {
    const key = "ditfa.autoModeIntroduced";
    if (this.context.globalState.get<boolean>(key)) return;
    void this.context.globalState.update(key, true);
    const stored = vscode.workspace.getConfiguration("ditfa").inspect<string>("chatMode");
    if (stored?.globalValue === "agent") void updateSetting("chatMode", "auto");
  }

  /** The account's connected apps, cached for 30 s; the last known list when the web cannot be reached. */
  async accountApps(force = false): Promise<ConnectedApp[]> {
    if (!this.ditfa.signedIn || !this.ditfa.toolsConfig()) return [];
    const cached = this.connectedApps;
    if (cached && !force && Date.now() - cached.at < 30_000) return cached.apps;
    try {
      const list = await this.ditfa.cloud.connectors(AbortSignal.timeout(4_000));
      this.noteConnectedApps(
        list.connectors.flatMap((item) =>
          item.installed && item.status !== "needs_reconnect" && item.slug ? [{ name: item.name, slug: item.slug }] : [],
        ),
      );
    } catch (error) {
      this.logger.debug(`connected apps unavailable: ${error instanceof Error ? error.message : error}`);
    }
    return this.connectedApps?.apps ?? [];
  }

  /** Plugins → Connectors read the list too: the next message uses it rather than asking again. */
  noteConnectedApps(apps: ConnectedApp[]): void {
    this.connectedApps = { apps, at: Date.now() };
  }

  /**
   * The engine lists the `ditfa` server's tools when a thread first needs them and keeps that list. An app
   * connected on the web afterwards stays invisible to the agent until the tools are listed again, so a change in
   * the connected set (or a thread whose list predates what we know) reloads MCP before the message goes out.
   */
  private async syncConnectedApps(threadId: string | null): Promise<ConnectedApp[]> {
    const apps = await this.accountApps();
    const client = this.client;
    if (!client || !this.connectedApps) return apps;
    if (client !== this.toolsClient) {
      this.toolsClient = client;
      this.toolsFresh.clear();
      this.toolsKey = null;
    }
    const key = connectedAppsKey(apps);
    if (key !== this.toolsKey) {
      if (this.toolsKey !== null) this.toolsFresh.clear();
      this.toolsKey = key;
    }
    // A thread that has not started builds its tool list on its first step, from the set the server has now.
    if (!threadId || this.toolsFresh.has(threadId)) {
      if (threadId) this.toolsFresh.add(threadId);
      return apps;
    }
    try {
      await client.request("config/mcpServer/reload", undefined);
      this.logger.info(`reloaded tools for the connected apps: ${key || "none"}`);
    } catch (error) {
      this.logger.warn(`could not reload tools: ${error instanceof Error ? error.message : error}`);
    }
    this.toolsFresh.add(threadId);
    return apps;
  }

  /** A thread just started or resumed lists its tools fresh: no reload is needed for it. */
  private markToolsFresh(threadId: string | null): void {
    if (threadId && this.client === this.toolsClient && this.connectedApps) this.toolsFresh.add(threadId);
  }

  /**
   * Per-thread engine config: Ditfa's own tools join every thread of a signed-in editor, and the user's custom
   * providers are defined for every thread, so one on any of them can start or resume.
   */
  private threadConfig(): Record<string, JsonValue> | null {
    const config: Record<string, JsonValue> = {
      ...this.ditfa.toolsConfig(),
      ...customProviderConfig(this.customProviders.list()),
      ...this.contextConfig(),
    };
    return Object.keys(config).length > 0 ? config : null;
  }

  /**
   * Up to a 500K window for the thread's model, with auto-compaction at 90% of it, so the "compact soon" card has
   * room to show first. Never more than the model's listing says it takes.
   */
  private contextConfig(): Record<string, JsonValue> {
    const settings = this.effectiveSettings();
    const model = settings.model || this.session?.snapshot().context?.model || this.configuredModel;
    // The list may not have loaded yet (the first message of a window): a cloud model still gets the full window.
    const caps = model ? this.modelCaps.get(model) : undefined;
    const local = this.isLocalProvider(settings.provider);
    const listed = caps?.contextWindow ?? (model ? this.listedWindows.get(model) : undefined) ?? null;
    const limits = contextLimits(listed, local ? "local" : "cloud");
    return limits ? { model_context_window: limits.window, model_auto_compact_token_limit: limits.compactAt } : {};
  }

  /** A model server on this machine or the local network, where windows are small. */
  private isLocalProvider(id: string): boolean {
    if (BUILT_IN_PROVIDERS.some((provider) => provider.id === id && provider.kind === "local")) return true;
    const custom = this.customProviders.list().find((provider) => provider.id === id);
    if (!custom) return false;
    try {
      const host = new URL(custom.baseUrl).hostname;
      return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|.*\.local$)/.test(host);
    } catch {
      return false;
    }
  }

  /** A new thread, with the advisor tool (tools are fixed when a thread starts). */
  private async startThread(session: ThreadSession, mode?: ChatMode): Promise<void> {
    await session.start(this.effectiveSettings(mode), resolveWorkspaceRoot(), this.threadConfig(), [ADVISOR_TOOL_SPEC as unknown as JsonValue]);
    await this.advisor.markToolThread(session.threadId);
    // An advisor picked in a blank chat belongs to the thread its first message creates.
    if (this.pendingAdvisor && session.threadId) {
      await this.advisor.set(session.threadId, this.pendingAdvisor);
      this.pendingAdvisor = null;
    }
  }

  /** The models the advisor can be. */
  async advisorChoices(): Promise<{ options: RoundTableOption[]; error: string | null }> {
    const { options, error } = await this.roundTable.options(true);
    const needsEngine = (provider: string) => {
      const record = this.customProviders.find(provider);
      return !!record && (record.wireApi === "responses" || record.headerNames.length > 0 || Object.keys(record.query).length > 0);
    };
    return { options: advisorOptions(options, needsEngine), error };
  }

  /** Sets (or clears) this conversation's advisor. */
  async setAdvisor(ref: string | null): Promise<void> {
    const threadId = this.session?.threadId ?? null;
    let choice: AdvisorChoice | null = null;
    if (ref) {
      const { options } = await this.roundTable.options(false);
      const option = options.find((candidate) => candidate.ref === ref);
      if (!option) {
        void vscode.window.showWarningMessage("That model is not reachable now. Pick another advisor.");
        return;
      }
      choice = { ref: option.ref, label: option.label, providerLabel: option.providerLabel };
    }
    if (threadId) await this.advisor.set(threadId, choice);
    else this.pendingAdvisor = choice;
    this.pushHeader();
  }

  /** Sign-in or sign-out changes the keys the engine runs with, so it restarts with the new environment. */
  private onDitfaChanged(): void {
    const signedIn = this.ditfa.signedIn;
    if (signedIn !== this.ditfaSignedIn) {
      this.ditfaSignedIn = signedIn;
      this.voiceConfig = null;
      if (signedIn) {
        void this.loadVoiceConfig();
        void this.ditfaModelChoices()
          .then((models) => this.rememberCapabilities(models))
          .catch(() => undefined);
      } else {
        this.defaultDitfaModel = null;
      }
      // During our own sign-in, activating the provider reconnects; another window's sign-in or any sign-out
      // needs it here.
      if (this.client && (!signedIn || this.ditfa.view.signInStep === "idle")) {
        void this.reconnect(signedIn ? "signed in to Ditfa" : "signed out of Ditfa");
      }
    }
    void this.refreshProviderReady();
    this.pushHeader();
    this.updateStatusBar();
  }

  private async loadVoiceConfig(): Promise<void> {
    try {
      this.voiceConfig = await this.ditfa.cloud.voiceConfig();
      this.pushHeader();
    } catch (error) {
      this.logger.debug(`voice config failed: ${error instanceof Error ? error.message : error}`);
    }
  }

  private ditfaHeader(): DitfaAccountHeader {
    const view = this.ditfa.view;
    const profile = view.profile;
    return {
      signedIn: view.signedIn,
      signInStep: view.signInStep,
      signInError: view.signInError,
      name: view.user?.name ?? null,
      email: view.user?.email ?? null,
      avatarUrl: view.user?.image ?? null,
      plan: view.plan,
      planLabel: view.planLabel,
      // Every plan has Ditfa's models in the editor now; the banner is only for a plan the server gives none.
      modelsIncluded: this.ditfaNoModels ? false : view.modelsIncluded === null ? null : true,
      usageLeft: usageLeft(profile),
      upgrade: profile?.upgrade ? { planLabel: planLabel(profile.upgrade.plan), url: profile.upgrade.url } : null,
    };
  }

  /** Ditfa's voice when the plan includes it. */
  private ditfaVoiceReady(): boolean {
    const config = this.voiceConfig;
    return this.ditfa.signedIn && Boolean(config?.planAllowsVoice && config.transcription);
  }

  /**
   * What dictation and voice mode run on: the Ditfa plan's voice when it has one, otherwise the user's own
   * OpenAI key (transcription and speech), otherwise nothing.
   */
  async voiceBackend(): Promise<SpeechBackend | null> {
    if (this.ditfaVoiceReady()) {
      return ditfaSpeech(this.ditfa.cloud, Boolean(this.voiceConfig?.speech));
    }
    const key = await this.keys.get(OPENAI_KEY_ENV);
    return key ? openAiSpeech(key) : null;
  }

  /**
   * What dictation runs on. `auto` prefers offline dictation on this computer (free, private) and falls back to
   * the Ditfa plan or an OpenAI key; `ditfa` is Ditfa Voice through the signed-in account (free, online, no
   * download), with offline dictation when signed out; `local` and `cloud` keep to one side.
   */
  async dictationBackend(): Promise<SpeechBackend | null> {
    const engine = vscode.workspace.getConfiguration("ditfa").get<string>("voice.dictationEngine", "auto");
    if (engine === "ditfa") {
      if (this.ditfaVoiceReady()) return ditfaSpeech(this.ditfa.cloud, Boolean(this.voiceConfig?.speech));
      return this.localDictation.backend(() => this.dictationVocabulary());
    }
    if (engine !== "cloud") {
      const local = this.localDictation.backend(() => this.dictationVocabulary());
      if (local || engine === "local") return local;
    }
    return this.voiceBackend();
  }

  /** Words Whisper should expect: the open file, its language and the project, so code names come out right. */
  private dictationVocabulary(): string {
    const editor = vscode.window.activeTextEditor;
    const folder = vscode.workspace.workspaceFolders?.[0]?.name ?? "";
    const file = editor ? editor.document.fileName.split(/[\\/]/).pop() ?? "" : "";
    const language = editor?.document.languageId ?? "";
    return [folder, file, language].filter(Boolean).join(", ");
  }

  /** Dictation on Ditfa Voice from now on: chosen from the microphone's setup card. */
  async useFreeDictation(): Promise<void> {
    await vscode.workspace.getConfiguration("ditfa").update("voice.dictationEngine", "ditfa", vscode.ConfigurationTarget.Global);
  }

  private dictationLabel(): string | null {
    const engine = vscode.workspace.getConfiguration("ditfa").get<string>("voice.dictationEngine", "auto");
    if (engine === "ditfa") {
      if (this.ditfaVoiceReady()) return "Ditfa Voice";
      return this.localDictation.ready() ? "On this computer" : null;
    }
    if (engine !== "cloud" && this.localDictation.ready()) return "On this computer";
    if (engine === "local") return null;
    return this.ditfaVoiceReady() ? "Ditfa Voice" : this.openAiKeyStored ? "OpenAI" : null;
  }

  private voiceAvailability(): VoiceAvailability {
    const local = this.localDictation.view();
    const dictationBackend = this.dictationLabel();
    const withDictation = (availability: Omit<VoiceAvailability, "local" | "dictationBackend" | "dictation">): VoiceAvailability => ({
      ...availability,
      dictation: dictationBackend !== null,
      dictationBackend,
      local,
    });
    const config = this.voiceConfig;
    if (this.ditfaVoiceReady()) {
      return withDictation({
        conversation: Boolean(config?.speech),
        reason: config?.speech ? null : "Ditfa Voice is not available right now.",
        upgradeUrl: null,
        backend: "Ditfa Voice",
      });
    }
    if (this.openAiKeyStored) {
      return withDictation({ conversation: true, reason: null, upgradeUrl: null, backend: "OpenAI" });
    }
    if (this.ditfa.signedIn && config && !config.planAllowsVoice) {
      const view = this.ditfa.view;
      return withDictation({
        conversation: false,
        reason: "Voice comes with Ditfa Plus and above, or add an OpenAI API key in Settings → Models.",
        upgradeUrl: view.profile?.upgrade?.url ?? view.links?.billing ?? null,
        backend: null,
      });
    }
    return withDictation({
      conversation: false,
      reason: this.ditfa.signedIn && !config ? "Checking voice…" : "Sign in to Ditfa, or add an OpenAI API key, to use voice mode.",
      upgradeUrl: null,
      backend: null,
    });
  }

  private activeFileContext(): ActiveFileContext | null {
    const info = this.activeEditor();
    const editor = vscode.window.activeTextEditor;
    return info && editor ? { path: info.path, line: editor.selection.active.line + 1 } : null;
  }

  private threadCwd(): string | undefined {
    return this.session?.snapshot().context?.cwd ?? resolveWorkspaceRoot();
  }

  private effectiveProviderId(): string | null {
    return (
      readSettings().provider ||
      this.session?.snapshot().context?.provider ||
      this.configuredProvider ||
      null
    );
  }

  private async refreshProviderReady(): Promise<void> {
    // Voice can run on the user's own OpenAI key; the header says so without an async check.
    this.openAiKeyStored = await this.keys.has(OPENAI_KEY_ENV);
    const id = this.effectiveProviderId();
    const provider = BUILT_IN_PROVIDERS.find((candidate) => candidate.id === id);
    const signedIn = Boolean(this.account?.current.account) || (provider?.id === "ditfa" && this.ditfa.signedIn);
    let ready = signedIn;
    if (!provider) {
      // A custom provider from config.toml: the user has already set it up.
      ready = Boolean(id) || signedIn;
    } else if (provider.kind === "local") {
      // A local server counts only while it answers; otherwise the panel offers sign-in and keys
      // instead of sending turns to a port nothing listens on.
      ready = provider.baseUrl ? await probeLocal(provider.baseUrl) : false;
    } else if (provider.envKey) {
      ready =
        signedIn ||
        (await this.keys.has(provider.envKey)) ||
        Boolean(process.env[provider.envKey]) ||
        Boolean(readSettings().env[provider.envKey]);
    }
    if (ready !== this.providerReady) {
      this.providerReady = ready;
    }
    this.pushHeader();
  }

  /** The edit an approval is about, in whichever conversation asked for it. */
  private lookupFileChanges(itemId: string): FileChangeSummary[] {
    for (const session of [this.session, ...this.background.values()]) {
      if (!session?.hasEntry(itemId)) continue;
      const entry = session.snapshot().entries.find((candidate) => candidate.id === itemId);
      if (entry?.kind === "fileChange") return entry.changes;
    }
    return [];
  }

  private findChange(entryId: string, path: string): FileChangeSummary | undefined {
    const entry = this.session?.snapshot().entries.find((candidate) => candidate.id === entryId);
    if (entry?.kind === "fileChange") {
      const match = entry.changes.find((change) => change.path === path);
      if (match) {
        return match;
      }
    }
    // Approvals are not part of the transcript yet, so look there too.
    for (const approval of this.approvals?.pending ?? []) {
      if (approval.id === entryId && approval.kind === "fileChange") {
        const match = approval.changes.find((change) => change.path === path);
        if (match) {
          return match;
        }
      }
    }
    return undefined;
  }

  private buildHeader(): SessionHeader {
    const settings = readSettings();
    const context = this.session?.snapshot().context ?? null;
    const accountView = this.account?.view();
    const ditfa = this.ditfa.view;
    const provider = this.effectiveProviderId();
    const open = workspaceRoots().length > 0;
    const model = settings.model || context?.model || this.configuredModel;

    return {
      connection: this.connectionState,
      connectionError: this.connectionError,
      install: this.install,
      threadId: context?.threadId ?? null,
      threadName: context?.name ?? null,
      cwd: context?.cwd ?? resolveWorkspaceRoot() ?? null,
      workspaceOpen: open,
      provider,
      providerLabel: BUILT_IN_PROVIDERS.find((item) => item.id === provider)?.name ?? provider,
      // The setting wins: it is what the next turn will actually use.
      model,
      reasoningEffort: settings.reasoningEffort ?? context?.reasoningEffort ?? null,
      chatMode: settings.chatMode,
      permission: permissionFromSettings(settings),
      accountLabel: ditfa.signedIn ? (ditfa.user?.email ?? ditfa.user?.name ?? null) : (accountView?.label ?? null),
      planLabel: ditfa.signedIn ? ditfa.planLabel : (accountView?.planLabel ?? null),
      usagePercent: accountView?.usagePercent ?? null,
      needsSetup: this.connectionState === "ready" && !this.providerReady,
      ditfa: this.ditfaHeader(),
      modelCapabilities: model ? (this.modelCaps.get(model) ?? null) : null,
      modelLabel: model ? (this.knownModelLabels()[model] ?? null) : null,
      voice: this.voiceAvailability(),
      advisor: context?.threadId ? this.advisor.get(context.threadId) : this.pendingAdvisor,
      advisorAvailable: !context?.threadId || this.advisor.hasTool(context.threadId),
    };
  }

  private knownModelLabels(): Record<string, string> {
    if (Object.keys(this.modelLabels).length === 0) {
      const stored = this.context.globalState.get<Record<string, string>>(MODEL_LABELS_KEY);
      if (stored && typeof stored === "object") {
        this.modelLabels = { ...stored };
      }
    }
    return this.modelLabels;
  }

  private pushHeader(): void {
    if (!this.disposed) {
      this.patchEmitter.fire({ header: this.buildHeader() });
    }
  }

  private updateStatusBar(): void {
    const context = this.session?.snapshot().context ?? null;
    const settings = readSettings();
    this.statusBar.update({
      connection: this.connectionState,
      provider: this.effectiveProviderId(),
      model: settings.model || context?.model || this.configuredModel,
      turnActive: this.session?.turnActive ?? false,
      account: this.account?.view() ?? { label: null, planLabel: null, usagePercent: null },
    });
  }

  private extensionVersion(): string {
    const version = this.context.extension.packageJSON as { version?: string };
    return version.version ?? "0.0.0";
  }
}

const MODEL_LABELS_KEY = "ditfa.modelLabels";

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/** Server settings only a command (stdio) server has, and only a URL (http) server has. */
const STDIO_ONLY_KEYS = ["env", "env_vars", "cwd"];
const HTTP_ONLY_KEYS = ["bearer_token", "bearer_token_env_var", "http_headers", "env_http_headers"];

/** One command-line argument as the settings form shows it, quoted when it has spaces, so editing keeps it whole. */
function quoteArgument(part: string): string {
  if (part === "") return '""';
  if (!/\s/.test(part)) return part;
  return part.includes('"') ? `'${part}'` : `"${part}"`;
}
