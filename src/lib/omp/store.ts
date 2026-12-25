import { invoke, reportStartupPhase } from "@/lib/diagnostics";
import { remoteMessageDirectories } from "@/lib/remote-preview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { OmpClient, RpcFailure, type OmpClientEvent } from "./client";
import { catalogCacheKey, catalogSnapshot, fetchCatalog, splitExtraArgs, subscribeCatalog } from "./model-catalog";
import { projectMessageBranches, sessionTreeFromEntries, type MessageBranch } from "./branches";
import { configureSessionNavigation, rememberActiveSession, sessionPathKey, useSessionNavigation } from "./navigation";
import type {
  AgentMessage,
  AvailableCommand,
  BtwRecord,
  BtwTurn,
  ExtensionUIRequest,
  ExtensionUIResponse,
  GoalModeState,
  GitStatus,
  ImageContent,
  Model,
  NavigateTreeResult,
  RemoteHost,
  RemoteSessionPage,
  PromptResultFrame,
  RpcCommand,
  RpcFrame,
  RpcSessionState,
  SessionStats,
  SessionCursor,
  SessionListing,
  SessionTree,
  SessionEntries,
  StartInfo,
  SubagentSnapshot,
  SubagentProgress,
  SubagentMessagesResult,
  TodoPhase,
  UserMessage,
} from "./types";
import { firstLine, imageBlocks, messagePlainText, stripPrivateUse } from "./format";
import { formatPathReferences } from "./file-reference";
import { sameHost, useWorkspaceRegistry, workspaceRecord, type WorkspaceRef } from "./workspaces";
import { MAX_STAGE_PANES, stageCanAdd, useStageStore } from "./stage";
import { parseLocalExecution, pythonShellCommand, type LocalExecution } from "./local-execution";
import { parseBtwShortcut, parseQueueInput } from "./queue-input";
import type { RetryProgress } from "./transcript";

const LAST_CWD_KEY = "ompd:lastCwd";
const LAST_SESSION_KEY = "ompd:lastSession";
const LAST_PROJECT_KEY = "ompd:lastProject";
const LAST_REMOTE_KEY = "ompd:lastRemote";
const PREFS_KEY = "ompd:prefs";
const TUI_ONLY_COMMANDS = [
  "agents", "branch", "cleanse", "clear", "collab", "copy", "delete", "exit", "extensions", "fork", "git",
  "hotkeys", "hub", "join", "leave", "live", "local", "login", "logout", "loop", "omfg",
  "open", "pause", "plan", "plan-review", "providers", "q", "quit", "record", "rewind", "setup",
  "status", "subagents", "tan", "tree", "vibe",
];

interface ModelDefaults {
  model?: Pick<Model, "provider" | "id">;
  thinking?: string;
}

export interface Preferences {
  binary: string;
  extraArgs: string;
  model: string;
  modelDefaults?: ModelDefaults;
  theme: "dark" | "light";
}

const DEFAULT_PREFS: Preferences = { binary: "omp", extraArgs: "", model: "", theme: "light" };

export function loadPreferences(): Preferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_PREFS;
    const defaults = (parsed as Preferences).modelDefaults;
    const model = defaults?.model;
    const thinking = typeof defaults?.thinking === "string" ? defaults.thinking : undefined;
    return {
      binary: typeof (parsed as Preferences).binary === "string" ? (parsed as Preferences).binary : DEFAULT_PREFS.binary,
      extraArgs:
        typeof (parsed as Preferences).extraArgs === "string" ? (parsed as Preferences).extraArgs : DEFAULT_PREFS.extraArgs,
      model: typeof (parsed as Preferences).model === "string" ? (parsed as Preferences).model : DEFAULT_PREFS.model,
      modelDefaults: (typeof model?.provider === "string" && typeof model.id === "string") || thinking
        ? { model: typeof model?.provider === "string" && typeof model.id === "string" ? model : undefined, thinking }
        : undefined,
      theme: (parsed as Preferences).theme === "dark" ? "dark" : DEFAULT_PREFS.theme,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePreferences(prefs: Preferences) {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}

export type DialogRequest = Extract<
  ExtensionUIRequest,
  { method: "select" | "confirm" | "input" | "editor" | "ask" | "form" }
>;

export interface Toast {
  id: number;
  kind: "info" | "success" | "warning" | "error";
  title?: string;
  message: string;
}

export interface ToolRun {
  toolCallId: string;
  toolName: string;
  args?: Record<string, unknown>;
  status: "running" | "success" | "error";
  startedAt: number;
  updatedAt: number;
  output?: string;
  images?: ImageContent[];
  details?: unknown;
}

export interface NoticeItem {
  id: number;
  kind: "info" | "warning" | "error" | "progress";
  message: string;
  at: number;
}

export interface PendingMessage {
  messageId: string;
  message: AgentMessage;
}

export type ConnectionStatus = "idle" | "starting" | "ready" | "error" | "stopped";


export interface OpenSession {
  id: number;
  sessionId?: string;
  path?: string;
  cwd?: string;
  remote?: RemoteHost;
  title: string;
  busy: boolean;
  modifiedMs: number;
  dialogs: number;
  status: ConnectionStatus;
}

type AsideRun = { topic?: string; pending: string[]; active?: string };

export interface AppState {
  initialized: boolean;
  activeRuntimeId: number;
  openSessions: OpenSession[];
  protocolVersion?: number;
  selectRuntime: (id: number) => void;
  draftText: string;
  draftImages: ImageContent[];
  submitting: boolean;
  localExecution?: LocalExecution;
  droppedImagesPending: number;
  readDroppedImages: (paths: string[]) => Promise<void>;
  setDraftText: (text: string) => void;
  setDraftImages: (images: ImageContent[] | ((current: ImageContent[]) => ImageContent[])) => void;
  status: ConnectionStatus;
  hydrating: boolean;
  switching: boolean;
  error?: string;
  cwd?: string;
  remote?: RemoteHost;
  startInfo?: StartInfo;
  preferences: Preferences;

  session?: RpcSessionState;
  stats?: SessionStats;
  gitStatus?: GitStatus | null;
  gitStatusError?: string;
  messages: AgentMessage[];
  messageKeys: Set<string>;
  pending: PendingMessage[];
  promptEcho?: { id: string; message: UserMessage };
  toolRuns: Record<string, ToolRun>;
  retryProgress: Record<number, RetryProgress>;
  subagents: Record<string, SubagentSnapshot>;
  subagentsAvailable?: boolean;
  subagentMessages: Record<string, AgentMessage[]>;
  refreshSubagents: () => Promise<void>;
  refreshSubagentMessages: (id: string) => Promise<void>;
  queue: { steering: string[]; followUp: string[]; liveSteered?: number };
  busy: boolean;
  sessionTree?: SessionTree;
  messageBranches: Array<MessageBranch | undefined>;
  treeLoading: boolean;
  branching: boolean;

  commands: AvailableCommand[];
  thinkingLevels: string[];
  models?: Model[];
  modelRoles: Record<string, string>;
  modelsLoading: boolean;
  modelsError?: string;
  rolesLoading: boolean;
  rolesError?: string;

  sessionListing?: SessionListing;
  sessionsLoading: boolean;

  dialogs: DialogRequest[];
  notifications: Toast[];
  notices: NoticeItem[];
  statusMarks: Record<string, string>;
  widgets: Record<string, string[]>;
  diagnostics: string[];
  editorToken: number;

  bootstrap: () => Promise<void>;
  connect: (cwd: string, prefs?: Partial<Preferences>, reuseSessionPath?: string, cached?: CachedTranscript) => Promise<void>;
  openRemote: (remote: RemoteHost, cwd: string, sessionPath?: string) => Promise<void>;
  restart: () => Promise<void>;
  disconnect: () => Promise<void>;
  updatePreferences: (partial: Partial<Preferences>) => void;
  openProjectDialog: () => Promise<void>;

  refreshAll: () => Promise<void>;
  refreshTree: () => Promise<void>;
  refreshState: () => Promise<void>;
  refreshGitStatus: () => Promise<void>;
  refreshMessages: () => Promise<void>;
  forkMessage: (entryId: string, text: string) => Promise<boolean>;
  switchBranch: (entryId: string) => Promise<boolean>;
  loadSessions: () => Promise<void>;
  listRemoteSessions: (query: string, cursor?: SessionCursor) => Promise<RemoteSessionPage>;

  prompt: (mode?: PromptMode, command?: string) => Promise<void>;
  abort: () => Promise<void>;
  interruptAndSend: () => Promise<void>;
  sendQueuedNow: () => Promise<void>;
  compact: () => Promise<void>;
  removeQueued: (message: string, queue: "steering" | "followUp") => Promise<void>;
  promoteQueued: (message: string) => Promise<void>;
  editQueued: (message: string, queue: "steering" | "followUp") => Promise<void>;

  steeringTarget: "steer" | "aside";
  asideRun?: AsideRun;
  aside?: {
    id: number;
    question: string;
    folded: boolean;
    delivery?: "sending" | "sent" | "returned";
    recordId?: string;
    turn: number;
    queued: number;
  };
  toggleAside: () => void;
  dismissAside: () => void;
  btwView?: "topic" | "history";
  btwRecords: BtwRecord[];
  btwRunningId?: string;
  btwStarting: boolean;
  btwLoading: boolean;
  btwHistoryError?: string;
  closeBtw: () => void;
  askBtw: (question: string, recordId?: string) => Promise<boolean>;
  cancelBtw: () => Promise<void>;
  sendBtwInject: (recordId: string, turn: number) => Promise<void>;

  newSession: (targetCwd?: string) => Promise<void>;
  switchSession: (path: string, cwd?: string) => Promise<void>;
  renameSession: (name: string) => Promise<void>;
  regenerateTitle: (runtimeId: number | undefined, path: string, cwd: string) => Promise<void>;
  requestTitle: () => Promise<void>;

  fetchModels: (force?: boolean) => Promise<void>;
  setModel: (provider: string, id: string) => Promise<boolean>;
  setThinkingLevel: (level: string) => Promise<void>;

  answerDialog: (dialogId: string, response: Omit<ExtensionUIResponse, "type" | "id">) => Promise<void>;
  cancelDialog: (dialogId: string) => Promise<void>;
  notify: (kind: Toast["kind"], message: string, title?: string) => void;
  dismissToast: (id: number) => void;
  setEditorText: (text: string) => void;

  applyFrame: (frame: RpcFrame) => void;
  handleEvent: (event: OmpClientEvent) => void;
}

export type PromptMode = "steer" | "followUp" | "aside";

function canRouteAside(state: AppState, text: string, hasImages: boolean): boolean {
  if (!state.busy || hasImages || !text || text.startsWith("/") || parseBtwShortcut(text) !== undefined
    || parseQueueInput(text) || (text === "." && (state.session?.continueShortcuts?.includes(".") ?? true))
    || parseLocalExecution(text)) return false;
  return !(state.btwStarting || state.btwRunningId) || Boolean(state.aside && !state.aside.delivery
    && (!state.aside.recordId || state.aside.recordId === state.btwRunningId));
}

export function canAskAside(state: AppState): boolean {
  return canRouteAside(state, state.draftText.trim(), state.draftImages.length > 0);
}

export function routesToAside(state: AppState): boolean {
  return state.steeringTarget === "aside" && canAskAside(state);
}

function hasAgentCommit(state: AppState): boolean {
  return state.commands.some((command) => command.name === "commit" && command.source === "builtin");
}

export function canCommitSession(state: AppState): boolean {
  return hasAgentCommit(state) && state.status === "ready" && !state.hydrating && !state.branching
    && !state.submitting && !state.localExecution && !state.busy && !state.session?.isCompacting && !state.session?.hasPendingAsyncWork
    && !state.session?.queuedMessageCount && !state.queue.steering.length && !state.queue.followUp.length
    && !state.statusMarks["ompd:plan"] && !state.statusMarks["ompd:plan-applying"];
}

let toastSeq = 0;
let noticeSeq = 0;
let initialized = false;
let frontend: Promise<number> | undefined;
const runtimeModifiedTimes = new Map<number, number>();
interface CachedTranscript {
  session: RpcSessionState;
  messages: AgentMessage[];
  messageKeys: Set<string>;
}
const TRANSCRIPT_CACHE_LIMIT = 8;
const transcriptCache = new Map<string, CachedTranscript>();
function rememberTranscript(session: RpcSessionState | undefined, messages: AgentMessage[], messageKeys: Set<string>) {
  const path = session?.sessionFile;
  if (!path || !messages.length) return;
  const key = sessionPathKey(path);
  transcriptCache.delete(key);
  transcriptCache.set(key, { session, messages, messageKeys });
  while (transcriptCache.size > TRANSCRIPT_CACHE_LIMIT) {
    const oldest = transcriptCache.keys().next().value;
    if (oldest === undefined) break;
    transcriptCache.delete(oldest);
  }
}
function recallTranscript(path: string): CachedTranscript | undefined {
  const key = sessionPathKey(path);
  const cached = transcriptCache.get(key);
  if (!cached) return undefined;
  transcriptCache.delete(key);
  transcriptCache.set(key, cached);
  return cached;
}
const runtimeDisposers = new WeakMap<RuntimeStore, () => Promise<void>>();
const runtimeReclaimers = new WeakMap<RuntimeStore, () => boolean>();
function createRuntimeStore(id: number, initialSessionPath?: string, remote?: RemoteHost) {
const omp = new OmpClient();
let connectTicket = 0;
let catalogSubscription: (() => void) | undefined;
let subscribedCatalogKey: string | undefined;
function bindCatalog(key: string) {
  if (key === subscribedCatalogKey) return;
  catalogSubscription?.();
  subscribedCatalogKey = key;
  catalogSubscription = subscribeCatalog(key, (snapshot) => {
    if (runtime.getState().status === "starting" || runtime.getState().status === "ready") runtime.setState(snapshot);
  });
}
runtimeModifiedTimes.set(id, initialSessionPath ? 0 : Date.now());
let refreshing: Promise<void> | undefined;
let refreshAgain = false;
let refreshRequest = 0;
let gitRefreshKey: string | undefined;
let gitRefreshAt = 0;
let conversationRevision = 0;
let lastErrorTimestamp: number | undefined;
let latestRetryProgress: RetryProgress | undefined;
let promptSequence = 0;
let titleCandidate: { sessionId: string; promptId: string; revision: number; completed: boolean } | undefined;
let titleRequest: { id: string; automatic: boolean; canRetry: boolean } | undefined;
let retryTitleFor: string | undefined;

async function generateTitle(automatic: boolean) {
  const state = runtime.getState();
  const { session, status, busy, hydrating, branching } = state;
  if (!session || status !== "ready" || busy || hydrating || branching || state.localExecution
    || !state.commands.some((command) => command.name === "rename" && command.source === "builtin")) {
    if (!automatic) pushToast(runtime.setState, "warning", "Title generation requires an idle session with /rename support.");
    return;
  }
  titleCandidate = undefined;
  if (automatic && (session.sessionName || session.sessionTitle)) return;
  const request = { id: `ompd-title-${++promptSequence}`, automatic, canRetry: automatic && !retryTitleFor };
  retryTitleFor = undefined;
  titleRequest = request;
  try {
    await omp.send({ type: "prompt", id: request.id, message: "/rename" });
  } catch (error) {
    if (titleRequest !== request) return;
    titleRequest = undefined;
    if (!automatic) pushToast(runtime.setState, "error", describeError(error));
  }
}

async function refreshSettledSession() {
  const candidate = titleCandidate;
  await runtime.getState().refreshAll();
  // A replan or a manual rename may already have supplied a title during the turn.
  if (candidate?.completed && titleCandidate === candidate && candidate.revision === conversationRevision
    && candidate.sessionId === runtime.getState().session?.sessionId) await generateTitle(true);
}

let treeRequest = 0;
let treeWarningGeneration: number | undefined;
let workspaceQuerySeq = 0;
let remoteHistorySequence = 0;
const historyPromptPrefix = "ompd-workspace-history-";
const remoteHistoryReplies = new Map<string, PromiseWithResolvers<string>>();

function cancelRemoteHistory() {
  for (const reply of remoteHistoryReplies.values()) {
    reply.reject(new Error("SSH workspace changed while loading sessions."));
  }
  remoteHistoryReplies.clear();
}
let planReviewSequence = 0;
let subagentSubscriptionGeneration: number | undefined;
let subagentRefresh: Promise<void> | undefined;
let subagentEventRevision = 0;
const subagentMessageRequests = new Map<string, number>();
let pythonInterpreter: string | undefined;
let btwRevision = 0;
// RPC has one /btw slot. A working run owns a single topic and its pending questions.
let asideSeq = 0;
let commitAdmission: RpcCommand | undefined;
// Apply each global selection once per runtime, without undoing later role or
// slash-command overrides on every refresh.
let attemptedDefaults: ModelDefaults | undefined;
let applyingDefaults: Promise<boolean> | undefined;

function syncModelDefaults(): Promise<boolean> | undefined {
  if (applyingDefaults) return applyingDefaults;
  const state = runtime.getState();
  const defaults = state.preferences.modelDefaults;
  if (remote || !defaults || defaults === attemptedDefaults || state.status !== "ready" || state.hydrating
    || state.busy || state.submitting || state.branching || state.localExecution || state.btwStarting || state.btwRunningId
    || state.session?.isStreaming || state.session?.isCompacting || state.session?.hasPendingAsyncWork
    || state.session?.queuedMessageCount || state.queue.steering.length || state.queue.followUp.length
    || state.statusMarks["ompd:plan"] || state.statusMarks["ompd:plan-applying"]) return;
  attemptedDefaults = defaults;
  const generation = omp.generation;
  const revision = conversationRevision;
  const current = () => generation === omp.generation && revision === conversationRevision
    && runtime.getState().status === "ready";
  applyingDefaults = (async () => {
    const { model, thinking } = defaults;
    const modelChanged = model && (model.provider !== state.session?.model?.provider || model.id !== state.session?.model?.id);
    const thinkingChanged = thinking !== undefined && (modelChanged || thinking !== state.session?.thinkingLevel);
    if (!modelChanged && !thinkingChanged) return true;
    try {
      if (modelChanged) await omp.send({ type: "set_model", provider: model.provider, modelId: model.id });
      if (!current()) return false;
      const response = await omp.send<{ levels: string[] }>({ type: "get_available_thinking_levels" });
      if (!current()) return false;
      const levels = response.data?.levels ?? [];
      runtime.setState({ thinkingLevels: levels });
      if (thinkingChanged && levels.includes(thinking)) {
        await omp.send({ type: "set_thinking_level", level: thinking });
      }
      return current();
    } catch (error) {
      if (current()) pushToast(runtime.setState, "error", `Could not apply global model preferences: ${describeError(error)}`);
      return false;
    } finally {
      if (current()) await runtime.getState().refreshState();
    }
  })().finally(() => {
    applyingDefaults = undefined;
    void syncModelDefaults();
  });
  return applyingDefaults;
}

function resetBtw() {
  ++btwRevision;
  return {
    asideRun: undefined,
    aside: undefined,
    btwView: undefined, btwRecords: [], btwRunningId: undefined,
    btwStarting: false, btwLoading: false, btwHistoryError: undefined,
  };
}

function prependDraft(set: SetState, texts: readonly string[], images: readonly ImageContent[] = []) {
  const block = texts.filter(Boolean).join("\n\n");
  if (!block && !images.length) return;
  set((state) => ({
    draftText: block ? [block, state.draftText].filter(Boolean).join("\n\n") : state.draftText,
    draftImages: images.length ? [...images, ...state.draftImages] : state.draftImages,
    editorToken: state.editorToken + 1,
  }));
}

function returnAside(set: SetState, questions: string[]) {
  if (!questions.length) return;
  prependDraft(set, questions);
  set((state) => ({
    aside: state.aside && { ...state.aside, delivery: "returned", folded: false, queued: 0 },
  }));
}

function patchBtwTurn(record: BtwRecord, turn: number, patch: Partial<BtwTurn>): BtwRecord {
  if (turn === 0) return { ...record, ...patch };
  const followUps = record.followUps?.slice();
  const target = followUps?.[turn - 1];
  if (!followUps || !target) return record;
  followUps[turn - 1] = { ...target, ...patch };
  return { ...record, followUps };
}

function mergeBtwRecord(previous: BtwRecord | undefined, incoming: BtwRecord): BtwRecord {
  if (!previous || previous.id !== incoming.id) return incoming;
  return {
    ...previous,
    ...incoming,
    ...(incoming.inject === undefined && previous.inject ? { inject: previous.inject } : {}),
    ...(previous.injectSent ? { injectSent: true } : {}),
    ...(incoming.followUps ? {
      followUps: incoming.followUps.map((turn, index) => {
        const before = previous.followUps?.[index];
        return {
          ...before,
          ...turn,
          ...(turn.inject === undefined && before?.inject ? { inject: before.inject } : {}),
          ...(before?.injectSent ? { injectSent: true } : {}),
        };
      }),
    } : {}),
  };
}

async function startAside(run: AsideRun, set: SetState, get: () => AppState) {
  if (get().asideRun !== run || run.active || !run.pending.length || get().btwStarting || get().btwRunningId) return;
  const question = run.pending.shift()!;
  run.active = question;
  set({ btwStarting: true, aside: { id: ++asideSeq, question, folded: false, turn: 0, queued: run.pending.length }, btwView: undefined });
  try {
    await omp.send({ type: "btw", question, inject: true, ...(run.topic && { recordId: run.topic }) });
  } catch (error) {
    if (get().asideRun === run && run.active === question) {
      pushToast(set, "warning", describeError(error));
      void finishAside(run, true, set, get);
    }
  } finally {
    if (get().asideRun === run) {
      set({ btwStarting: false });
      void startAside(run, set, get);
    }
  }
}

async function finishAside(run: AsideRun, forward: boolean, set: SetState, get: () => AppState) {
  const question = run.active!;
  run.active = undefined;
  if (forward) {
    // The RPC side model proposes an instruction. Only forward the user's own text.
    const card = get().aside!;
    set({ aside: { ...card, delivery: "sending" } });
    try {
      await omp.send({ type: "steer", message: question });
      const aside = get().aside;
      if (aside?.id === card.id && aside.delivery === "sending") {
        set({ aside: { ...aside, delivery: "sent" } });
      }
    } catch (error) {
      const aside = get().aside;
      if (aside?.id !== card.id) return;
      pushToast(set, "error", describeError(error));
      returnAside(set, [question]);
    }
  }
  void startAside(run, set, get);
}

async function endAsides(set: SetState, get: () => AppState, outcome: "finished" | "stopped") {
  const run = get().asideRun;
  if (!run) return;
  set({ asideRun: undefined });
  const aside = get().aside;
  const pending = run.active ? [run.active, ...run.pending] : run.pending.splice(0);
  if (run.active) {
    await get().cancelBtw();
    set({ btwStarting: false, btwRunningId: undefined });
  }
  if (!pending.length) {
    if (aside && !aside.delivery) set({ aside: { ...aside, folded: true } });
    return;
  }
  if (outcome === "stopped") {
    returnAside(set, pending);
    return;
  }
  if (aside) set({ aside: { ...aside, delivery: "sending", folded: true } });
  for (const question of pending) {
    try {
      await omp.send({ type: "steer", message: question });
    } catch (error) {
      pushToast(set, "error", describeError(error));
      returnAside(set, [question]);
      const current = get().aside;
      if (aside && current?.id === aside.id) set({ aside: { ...current, delivery: "returned" } });
      return;
    }
  }
  const current = get().aside;
  if (aside && current?.id === aside.id && current.delivery === "sending") {
    set({ aside: { ...current, delivery: "sent" } });
  }
}

function messageKey(message: AgentMessage): string {
  const timestamp = typeof message.timestamp === "number" ? message.timestamp : 0;
  if (message.role === "toolResult") return `toolResult:${message.toolCallId}:${timestamp}`;
  if (message.role === "assistant") {
    const firstCall = Array.isArray(message.content)
      ? message.content.find((block) => block.type === "toolCall")
      : undefined;
    const callId = firstCall && "id" in firstCall ? String(firstCall.id) : "";
    return `assistant:${timestamp}:${callId}`;
  }
  return `${message.role}:${timestamp}`;
}

function isDirectUserMessage(message: AgentMessage): boolean {
  return message.role === "user" && !message.synthetic && message.attribution !== "agent"
    && !message.steering && !message.liveSteered;
}

function withMessageKeys(messages: AgentMessage[]): { messages: AgentMessage[]; messageKeys: Set<string> } {
  return { messages, messageKeys: new Set(messages.map(messageKey)) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}


function describeError(error: unknown): string {
  if (error instanceof RpcFailure) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

function sessionReset(): Partial<AppState> {
  return {
    error: undefined,
    ...(remote ? { diagnostics: [] } : {}),
    pending: [],
    promptEcho: undefined,
    localExecution: undefined,
    ...resetBtw(),
    steeringTarget: "steer",
    toolRuns: {},
    retryProgress: {},
    subagents: {},
    subagentMessages: {},
    subagentsAvailable: undefined,
    sessionTree: undefined,
    messageBranches: [],
    treeLoading: false,
    branching: false,
    commands: [],
    thinkingLevels: [],
    dialogs: [],
    notices: [],
    statusMarks: {},
    widgets: {},
    session: undefined,
    stats: undefined,
    gitStatus: undefined,
    gitStatusError: undefined,
  };
}

const runtime = create<AppState>()((set, get) => ({
  initialized: true,
  activeRuntimeId: id,
  openSessions: [],
  selectRuntime,
  remote,
  openRemote: async (host, cwd, sessionPath) => {
    useWorkspaceRegistry.getState().touch({ cwd, remote: host });
    if (sessionPath) {
      const existing = findRuntimeBySession(sessionPath, host);
      if (existing) {
        selectRuntime(existing.store.getState().activeRuntimeId);
        return;
      }
      await openRuntime(cwd, sessionPath, undefined, host);
      return;
    }
    const existing = findWorkspaceRuntime(host, cwd);
    if (existing) {
      selectRuntime(existing.store.getState().activeRuntimeId);
      return;
    }
    await openRuntime(cwd, workspaceRecord({ cwd, remote: host })?.lastSession, undefined, host);
  },
  draftText: "",
  draftImages: [],
  submitting: false,
  droppedImagesPending: 0,
  readDroppedImages: async (paths) => {
    set((state) => ({ droppedImagesPending: state.droppedImagesPending + 1 }));
    const results = await invoke<(Omit<ImageContent, "type"> | null)[]>("read_dropped_images", { paths })
      .catch(() => undefined);
    const images: ImageContent[] = [];
    const missing: string[] = [];
    for (const [index, path] of paths.entries()) {
      const image = results?.[index];
      if (image) images.push({ type: "image", ...image });
      else missing.push(path);
    }
    const references = remote ? "" : formatPathReferences(missing);
    set((state) => ({
      droppedImagesPending: state.droppedImagesPending - 1,
      ...(images.length && { draftImages: [...state.draftImages, ...images] }),
      ...(references && { draftText: `${state.draftText}${/\S$/.test(state.draftText) ? " " : ""}${references}` }),
    }));
  },
  setDraftText: (draftText) => set({ draftText }),
  setDraftImages: (images) => set((state) => ({ draftImages: typeof images === "function" ? images(state.draftImages) : images })),
  status: "idle",
  hydrating: false,
  switching: false,
  preferences: loadPreferences(),

  messages: [],
  messageKeys: new Set<string>(),
  pending: [],
  toolRuns: {},
  retryProgress: {},
  subagents: {},
  subagentMessages: {},
  queue: { steering: [], followUp: [] },
  busy: false,
  messageBranches: [],
  treeLoading: false,
  branching: false,
  ...resetBtw(),
  steeringTarget: "steer",

  commands: [],
  thinkingLevels: [],
  modelsLoading: false,
  rolesLoading: false,
  modelRoles: {},
  sessionListing: undefined,
  sessionsLoading: false,

  dialogs: [],
  notifications: [],
  notify: (kind, message, title) => pushToast(set, kind, message, title),
  notices: [],
  statusMarks: {},
  widgets: {},
  diagnostics: [],
  editorToken: 0,

  bootstrap: async () => {
    if (remote || initialized) return;
    if (get().cwd && get().status !== "idle") return;
    initialized = true;
    set({ initialized: true });
    const previousRemote = readLastRemote();
    if (previousRemote) {
      await openRuntime(previousRemote.cwd, previousRemote.path, undefined, previousRemote.remote);
      return;
    }
    // Each runtime subscribes at construction, including while it is hidden.
    let cwd = localStorage.getItem(LAST_CWD_KEY);
    const previousSession = localStorage.getItem(LAST_SESSION_KEY);
    const project = localStorage.getItem(LAST_PROJECT_KEY);
    if (project) useSessionNavigation.setState({ repositoryCwd: project });
    if (previousSession && cwd) {
      try {
        const listing = await invoke<SessionListing>("list_sessions", { cwd: project ?? cwd, paths: [previousSession], limit: 1 });
        const previous = listing.sessions[0];
        if (previous) {
          initialSessionPath = previous.path;
          cwd = previous.cwd;
        }
      } catch {
        // Let connect report an unavailable project rather than fail bootstrap early.
      }
    }
    if (!cwd) {
      const initial = await invoke<string | null>("initial_folder");
      if (!initial) {
        set({ status: "idle" });
        return;
      }
      await get().connect(initial);
      return;
    }
    await get().connect(cwd);
  },

  connect: async (cwd, prefs, reuseSessionPath, cached) => {
    const ticket = ++connectTicket;
    const reuse = reuseSessionPath !== undefined;
    const previousState = get();
    const previousSessionPath = previousState.session?.sessionFile;
    const optimistic = reuse && !remote && cached !== undefined;
    const previousStartInfo = reuse ? previousState.startInfo : undefined;
    const previousProtocolVersion = reuse ? previousState.protocolVersion : undefined;
    const started = performance.now();
    const recordPhase = (phase: "restore" | "hydrate" | "total", since: number) => {
      const duration = reportStartupPhase(phase, since);
      set((state) => ({ diagnostics: [...state.diagnostics.slice(-199), `startup_${phase}: ${duration.toFixed(1)} ms`] }));
    };
    ++conversationRevision;
    titleCandidate = titleRequest = retryTitleFor = undefined;
    attemptedDefaults = undefined;
    gitRefreshKey = undefined;
    gitRefreshAt = 0;
    pythonInterpreter = undefined;
    subagentRefresh = undefined;
    subagentSubscriptionGeneration = undefined;
    const restoreSession = reuse ? reuseSessionPath : initialSessionPath;
    runtimeModifiedTimes.set(id, restoreSession ? 0 : Date.now());
    const entry = runtimes.get(id);
    if (entry && !reuse && initialSessionPath) entry.path = initialSessionPath;
    const preferences = { ...get().preferences, ...prefs };
    const cachedCatalog = remote
      ? { models: undefined, modelRoles: {}, modelsLoading: false, rolesLoading: false, modelsError: undefined, rolesError: undefined }
      : catalogSnapshot(catalogCacheKey(cwd, preferences));
    lastErrorTimestamp = undefined;
    latestRetryProgress = undefined;
    if (optimistic) {
      // Show the last known transcript immediately; the reused client resyncs below.
      set({
        ...sessionReset(),
        status: "starting",
        hydrating: false,
        switching: true,
        cwd,
        preferences,
        ...cachedCatalog,
        session: cached.session,
        messages: cached.messages,
        messageKeys: cached.messageKeys,
        busy: false,
        queue: { steering: [], followUp: [] },
      });
    } else {
      set({
        status: "starting",
        hydrating: true,
        switching: false,
        cwd,
        preferences,
        ...cachedCatalog,
        messages: withMessageKeys([]).messages,
        messageKeys: new Set<string>(),
        ...sessionReset(),
      });
      set({ busy: false, queue: { steering: [], followUp: [] },
        ...(reuse ? { startInfo: previousStartInfo, protocolVersion: previousProtocolVersion }
          : { startInfo: undefined, protocolVersion: undefined }) });
    }
    if (!remote) bindCatalog(catalogCacheKey(cwd, preferences));
    savePreferences(preferences);
    try {
      // Reusing an idle client only switches its loaded session; never spawn.
      if (!reuse) {
        // All runtimes in this renderer share ownership. A reloaded renderer must
        // wait for the old children to exit before it can restore a session.
        const owner = await (frontend ??= invoke<number>("attach_frontend"));
        if (ticket !== connectTicket) return;
        const info = await omp.start(owner, remote ? { cwd, remote } : {
          cwd,
          binary: preferences.binary.trim() || "omp",
          model: preferences.model.trim() || null,
          extraArgs: splitExtraArgs(preferences.extraArgs),
        });
        if (ticket !== connectTicket) return;
        set({ startInfo: info, cwd: info.cwd });
        if (!remote) void get().fetchModels();
        await omp.send({ type: "set_ask_dialog", enabled: true }).catch(() => {});
        if (ticket !== connectTicket) return;
      }
      if (restoreSession) {
        const restoreStarted = performance.now();
        const target = remote && !restoreSession.startsWith("/")
          ? { sessionId: restoreSession } : { sessionPath: restoreSession };
        let restored = false;
        try {
          const response = await omp.send<{ cancelled: boolean }>({ type: "switch_session", ...target });
          if (ticket !== connectTicket) return;
          restored = !response.data?.cancelled;
        } catch {
          if (ticket !== connectTicket) return;
        }
        if (!reuse) initialSessionPath = undefined;
        if (optimistic && !restored) {
          transcriptCache.delete(sessionPathKey(restoreSession));
          if (entry) entry.path = previousSessionPath;
          set({
            ...sessionReset(),
            status: "starting",
            hydrating: true,
            switching: false,
            messages: withMessageKeys([]).messages,
            messageKeys: new Set<string>(),
          });
        }
        if (restored) recordPhase("restore", restoreStarted);
        else pushNotice(set, "warning", "The previous session is unavailable; starting a fresh conversation.");
      }
      set({ status: "ready" });
      const hydrateStarted = performance.now();
      await get().refreshAll();
      if (ticket !== connectTicket) return;
      set({ hydrating: false, switching: false });
      if (remote) void get().fetchModels();
      await syncModelDefaults();
      if (ticket !== connectTicket) return;
      recordPhase("hydrate", hydrateStarted);
      recordPhase("total", started);
      const navigation = useSessionNavigation.getState();
      if (!navigation.switchingProject && !navigation.switchingWorktree && !navigation.sessionsLoading) void get().loadSessions();
    } catch (error) {
      if (remote && ticket === connectTicket) await omp.stop().catch(() => {});
      if (ticket !== connectTicket) return;
      set({ status: "error", hydrating: false, switching: false, error: describeError(error), sessionsLoading: false });
    }
  },

  restart: async () => {
    const cwd = get().cwd;
    const state = get();
    const previousSession = (hasSessionActivity(state) ? state.session?.sessionFile : undefined)
      ?? initialSessionPath;
    if (!cwd) return;
    initialSessionPath = previousSession;
    if (remote && sameHost(remote, spareRuntime?.store.getState().remote)) discardSpare();
    await get().connect(cwd);
  },

  disconnect: async () => {
    ++connectTicket;
    set({ ...resetBtw(), status: "stopped", hydrating: false, switching: false, promptEcho: undefined, localExecution: undefined });
    if (activeRuntime === runtime) discardSpare();
    catalogSubscription?.();
    subscribedCatalogKey = undefined;
    await omp.stop();
    set({ status: "stopped", subagents: {}, subagentMessages: {}, subagentsAvailable: undefined, busy: false, branching: false, treeLoading: false, queue: { steering: [], followUp: [] }, modelsLoading: false, rolesLoading: false, sessionsLoading: false });
  },

  updatePreferences: (partial) => {
    const previous = get().preferences;
    const preferences = { ...get().preferences, ...partial };
    savePreferences(preferences);
    set({ preferences });
    for (const entry of runtimes.values()) {
      if (entry.store !== runtime) {
        entry.store.setState({ preferences });
        const cwd = entry.store.getState().cwd;
        if (!entry.store.getState().remote && cwd && catalogCacheKey(cwd, previous) !== catalogCacheKey(cwd, preferences)) void entry.store.getState().fetchModels(true);
      }
    }
    const cwd = get().cwd;
    if (!remote && cwd && catalogCacheKey(cwd, previous) !== catalogCacheKey(cwd, preferences)) {
      bindCatalog(catalogCacheKey(cwd, preferences));
      void get().fetchModels(true);
    }
  },

  openProjectDialog: async () => {
    const selected = await openDialog({ directory: true, multiple: false, title: "Open a project folder" });
    if (typeof selected === "string" && selected) {
      await useSessionNavigation.getState().selectProject(selected);
    }
  },

  refreshSubagents: async () => {
    if (get().status !== "ready" || get().subagentsAvailable === false) return;
    if (subagentRefresh) return subagentRefresh;
    const generation = omp.generation;
    const revision = conversationRevision;
    const current = () => generation === omp.generation && revision === conversationRevision && get().status === "ready";
    const refresh = async () => {
      try {
        if (subagentSubscriptionGeneration !== generation) {
          await omp.send({ type: "set_subagent_subscription", level: "progress" });
          if (!current()) return;
          subagentSubscriptionGeneration = generation;
        }
        const eventRevision = subagentEventRevision;
        const response = await omp.send<{ subagents: SubagentSnapshot[] }>({ type: "get_subagents" });
        if (!current()) return;
        set((state) => {
          const subagents = { ...state.subagents };
          // Events observed during the query are newer than its snapshot.
          if (eventRevision === subagentEventRevision) {
            for (const agent of response.data?.subagents ?? []) subagents[agent.id] = agent;
          }
          return { subagents, subagentsAvailable: true };
        });
      } catch {
        // Optional RPC capability: older omp versions must not show startup errors.
        if (current()) set({ subagentsAvailable: false });
      }
    };
    const pending = refresh();
    subagentRefresh = pending;
    try { await pending; } finally { if (subagentRefresh === pending) subagentRefresh = undefined; }
  },

  refreshSubagentMessages: async (subagentId) => {
    if (get().subagentsAvailable !== true || get().status !== "ready") return;
    const generation = omp.generation;
    const revision = conversationRevision;
    const request = (subagentMessageRequests.get(subagentId) ?? 0) + 1;
    subagentMessageRequests.set(subagentId, request);
    try {
      const sessionFile = get().subagents[subagentId]?.sessionFile;
      const response = await omp.send<SubagentMessagesResult>({
        type: "get_subagent_messages",
        ...(sessionFile ? { sessionFile } : { subagentId }),
      });
      if (generation !== omp.generation || revision !== conversationRevision || get().status !== "ready"
        || subagentMessageRequests.get(subagentId) !== request) return;
      if (response.data) set((state) => ({
        subagentMessages: { ...state.subagentMessages, [subagentId]: response.data!.messages },
      }));
    } catch {
      // A historical/removed agent may no longer have an available transcript.
    }
  },

  refreshAll: async () => {
    if (refreshing) {
      refreshAgain = true;
      await refreshing;
      return;
    }
    const { promise, resolve: complete } = Promise.withResolvers<void>();
    refreshing = promise;
    const generation = omp.generation;
    const revision = conversationRevision;
    const request = ++refreshRequest;
    const current = () => omp.generation === generation && revision === conversationRevision
      && request === refreshRequest && get().status === "ready";
    void get().refreshTree();
    void get().refreshSubagents();
    try {
      const state = omp.send<RpcSessionState>({ type: "get_state" }).catch(() => undefined);
      const messages = omp.send<{ messages: AgentMessage[] }>({ type: "get_messages" }).catch(() => undefined);
      // These results have their own consumers and don't gate transcript restoration.
      void omp.send<SessionStats>({ type: "get_session_stats" }).then((response) => {
        if (current() && response.data) set({ stats: response.data });
      }, () => {});
      void omp.send<{ levels: string[] }>({ type: "get_available_thinking_levels" }).then((response) => {
        if (current() && response.data) set({ thinkingLevels: response.data.levels });
      }, () => {});
      void omp.send<{ commands: AvailableCommand[] }>({ type: "get_available_commands" }).then((response) => {
        if (current() && response.data) set({ commands: response.data.commands });
      }, () => {});
      const workspace = state.then(async (response) => {
        const session = response?.data;
        if (!current() || !session) return;
        set((previous) => ({
          session,
          queue: session.queuedMessages
            ? {
                steering: session.queuedMessages.steering ?? [],
                followUp: session.queuedMessages.followUp ?? [],
                liveSteered: session.queuedMessages.liveSteered,
              }
            : previous.queue,
          busy: Boolean(session.isStreaming ?? previous.busy),
        }));
        await syncSessionWorkspace(set, current);
      });
      const [response] = await Promise.all([messages, workspace]);
      if (!current()) return;
      const transcript = response?.data?.messages;
      if (transcript) {
        runtimeModifiedTimes.set(id, transcript.reduce((modified, message) =>
          Math.max(modified, typeof message.timestamp === "number" ? message.timestamp : 0), runtimeModifiedTimes.get(id) ?? 0));
        set((previous) => ({
          ...withMessageKeys(transcript),
          messageBranches: previous.sessionTree ? projectMessageBranches(previous.sessionTree, transcript) : [],
          pending: [],
          toolRuns: {},
        }));
        if (!remote) {
          const latest = get();
          rememberTranscript(latest.session, latest.messages, latest.messageKeys);
        }
      }
    } catch (error) {
      if (current()) {
        pushToast(set, "warning", describeError(error));
      }
    } finally {
      refreshing = undefined;
      if (refreshAgain) {
        refreshAgain = false;
        await get().refreshAll();
      }
      complete();
    }
  },

  refreshTree: async () => {
    const generation = omp.generation;
    const revision = conversationRevision;
    const request = ++treeRequest;
    const current = () => generation === omp.generation && revision === conversationRevision && request === treeRequest && get().status === "ready";
    set({ treeLoading: true });
    try {
      const response = await omp.send<SessionEntries>({ type: "get_entries" });
      if (!current()) return;
      if (!response.data) throw new Error("The runtime did not return session entries.");
      const sessionTree = sessionTreeFromEntries(response.data);
      set((state) => ({ sessionTree, messageBranches: projectMessageBranches(sessionTree, state.messages) }));
    } catch (error) {
      if (!current()) return;
      set({ sessionTree: undefined, messageBranches: [] });
      if (treeWarningGeneration !== generation) {
        treeWarningGeneration = generation;
        pushToast(set, "warning", `Conversation branches unavailable: ${describeError(error)}`);
      }
    } finally {
      if (current()) set({ treeLoading: false });
    }
  },

  refreshGitStatus: async () => {
    const { cwd, status } = get();
    if (!cwd || status !== "ready") return;
    // A remote status opens an SSH connection; repeated prompt-time refreshes
    // reuse the recent answer instead of reconnecting each time.
    if (remote && Date.now() - gitRefreshAt < 3000) return;
    const ticket = connectTicket;
    const key = `${ticket}:${cwd}:${remote?.destination ?? ""}`;
    if (gitRefreshKey === key) return;
    gitRefreshKey = key;
    try {
      const gitStatus = await invoke<GitStatus | null>("git_status", { cwd, remote });
      if (ticket === connectTicket && get().cwd === cwd && get().status === "ready") {
        gitRefreshAt = Date.now();
        set({ gitStatus, gitStatusError: undefined });
        if (activeRuntime === runtime) {
          const navigation = useSessionNavigation.getState();
          const directory = navigation.sessionListing?.directories.find((item) => sessionPathKey(item.cwd) === sessionPathKey(cwd));
          if (directory && directory.branch !== (gitStatus?.branch ?? null)) void navigation.refresh();
        }
      }
    } catch (error) {
      if (ticket === connectTicket && get().cwd === cwd && get().status === "ready") {
        set({ gitStatus: undefined, gitStatusError: describeError(error) });
      }
    } finally {
      if (gitRefreshKey === key) gitRefreshKey = undefined;
    }
  },

  refreshState: async () => {
    const generation = omp.generation;
    const revision = conversationRevision;
    try {
      const res = await omp.send<RpcSessionState>({ type: "get_state" });
      if (!res.data) return;
      const session = res.data;
      const current = () => omp.generation === generation && revision === conversationRevision;
      if (!current()) return;
      await syncSessionWorkspace(set, current);
      if (!current()) return;
      const previousSessionId = get().session?.sessionId;
      const changedSession = previousSessionId !== undefined && previousSessionId !== session.sessionId;
      const btwReset = changedSession ? resetBtw() : undefined;
      set((state) => ({
        ...btwReset,
        session,
        busy: Boolean(session.isStreaming),
        queue: {
          steering: session.queuedMessages?.steering ?? state.queue.steering,
          followUp: session.queuedMessages?.followUp ?? state.queue.followUp,
          liveSteered: session.queuedMessages?.liveSteered,
        },
      }));
    } catch {
      // State refresh is best-effort; command failures surface through toasts.
    }
  },

  refreshMessages: async () => {
    const generation = omp.generation;
    const revision = conversationRevision;
    try {
      const res = await omp.send<{ messages: AgentMessage[] }>({ type: "get_messages" });
      if (generation !== omp.generation || revision !== conversationRevision) return;
      if (res.data?.messages) runtimeModifiedTimes.set(id, res.data.messages.reduce((modified, message) =>
        Math.max(modified, typeof message.timestamp === "number" ? message.timestamp : 0), runtimeModifiedTimes.get(id) ?? 0));
      set((state) => ({
        ...withMessageKeys(res.data?.messages ?? []),
        messageBranches: state.sessionTree ? projectMessageBranches(state.sessionTree, res.data?.messages ?? []) : [],
        pending: [],
      }));
      if (!remote && res.data?.messages) {
        const latest = get();
        rememberTranscript(latest.session, latest.messages, latest.messageKeys);
      }
    } catch {
      // ignore
    }
  },

  forkMessage: async (entryId, text) => {
    if (!text.trim()) return false;
    const state = get();
    const index = state.messageBranches.findIndex((branch) => branch?.entryId === entryId);
    if (index < 0) return false;
    return navigateConversation(set, get, entryId, { text, images: imageBlocks(state.messages[index]?.content) });
  },

  switchBranch: async (entryId) => {
    const valid = get().messageBranches.some((branch) => branch?.alternatives.some((choice) => choice.leafId === entryId));
    if (!valid) return false;
    return navigateConversation(set, get, entryId);
  },
  loadSessions: async () => {
    if (remote || activeRuntime !== runtime) return;
    await useSessionNavigation.getState().refresh();
  },

  listRemoteSessions: async (query, cursor) => {
    const { cwd, status } = get();
    if (!remote || status !== "ready") throw new Error("Connect to the SSH host to load sessions.");
    const generation = omp.generation;
    const ticket = String(++remoteHistorySequence);
    const reply = Promise.withResolvers<string>();
    remoteHistoryReplies.set(ticket, reply);
    const timeoutMs = 15_000;
    const timer = window.setTimeout(() => reply.reject(new Error("Timed out loading SSH session history.")), timeoutMs);
    try {
      const args = encodeURIComponent(JSON.stringify({ query: query.slice(0, 200), cursor }));
      // The prompt response can acknowledge admission before the extension sends setStatus.
      const [, text] = await Promise.all([
        omp.send({
          type: "prompt",
          id: `${historyPromptPrefix}${ticket}`,
          message: `/ompd-workspace history ${ticket} ${args}`,
        }, { timeoutMs }),
        reply.promise,
      ]);
      if (generation !== omp.generation || cwd !== get().cwd || get().status !== "ready") {
        throw new Error("SSH workspace changed while loading sessions.");
      }
      const page: unknown = JSON.parse(text);
      if (isRecord(page) && typeof page.error === "string") throw new Error(page.error);
      if (!isRecord(page) || !Array.isArray(page.sessions) || page.sessions.some((row: unknown) =>
        !isRecord(row) || typeof row.path !== "string" || !row.path.startsWith("/") ||
        typeof row.cwd !== "string" || !row.cwd.startsWith("/") || typeof row.sessionId !== "string" ||
        !Number.isFinite(row.modifiedMs) || !Number.isFinite(row.size) ||
        (row.title != null && typeof row.title !== "string") ||
        (row.preview != null && typeof row.preview !== "string")) ||
        (page.nextCursor !== undefined && (!isRecord(page.nextCursor) ||
          typeof page.nextCursor.path !== "string" || !Number.isFinite(page.nextCursor.modifiedMs)))) {
        throw new Error("The SSH agent returned invalid session history.");
      }
      return { sessions: page.sessions, nextCursor: page.nextCursor as SessionCursor | undefined };
    } finally {
      window.clearTimeout(timer);
      remoteHistoryReplies.delete(ticket);
    }
  },

  toggleAside: () => set(({ aside }) => aside ? { aside: { ...aside, folded: !aside.folded } } : {}),
  dismissAside: () => set({ aside: undefined }),
  closeBtw: () => set({ btwView: undefined }),

  askBtw: async (question, recordId) => {
    while (applyingDefaults) await applyingDefaults;
    const state = get();
    question = question.trim();
    if (!question || state.status !== "ready" || state.hydrating || state.branching) return false;
    if (state.btwStarting || state.btwRunningId) {
      pushToast(set, "warning", "A side question is already running. Cancel it before asking another.");
      return false;
    }
    const revision = btwRevision;
    set({ btwStarting: true, ...(recordId === undefined && { btwView: "topic" }) });
    try {
      await omp.send({ type: "btw", question, ...(recordId !== undefined && { recordId }) });
      return revision === btwRevision;
    } catch (error) {
      if (revision === btwRevision) pushToast(set, "error", describeError(error));
      return false;
    } finally {
      if (revision === btwRevision) set({ btwStarting: false });
    }
  },

  cancelBtw: async () => {
    const recordId = get().btwRunningId;
    if (!recordId || get().status !== "ready") return;
    const revision = btwRevision;
    try {
      await omp.send({ type: "btw_cancel", recordId });
    } catch (error) {
      if (revision === btwRevision) pushToast(set, "error", describeError(error));
    }
  },

  sendBtwInject: async (recordId, turn) => {
    const state = get();
    if (state.status !== "ready" || state.branching || state.submitting) return;
    const record = state.btwRecords.find((entry) => entry.id === recordId);
    const target = record && (turn === 0 ? record : record.followUps?.[turn - 1]);
    const inject = target?.inject?.trim();
    if (!record || !target || !inject || target.injectSent) return;
    set((current) => ({
      btwRecords: current.btwRecords.map((entry) => entry.id === recordId
        ? patchBtwTurn(entry, turn, { injectSent: true }) : entry),
    }));
    try {
      await omp.send({ type: "steer", message: inject });
    } catch (error) {
      set((current) => ({
        btwRecords: current.btwRecords.map((entry) => entry.id === recordId
          ? patchBtwTurn(entry, turn, { injectSent: false }) : entry),
      }));
      pushToast(set, "error", describeError(error));
    }
  },

  prompt: async (behavior, commandOverride) => {
    while (applyingDefaults) await applyingDefaults;
    const state = get();
    const { status, hydrating, branching, submitting, droppedImagesPending, busy, session } = state;
    const transient = commandOverride !== undefined && commandOverride !== "/commit";
    if (status !== "ready" || hydrating || branching || submitting || state.localExecution
      || (!commandOverride && droppedImagesPending) || state.statusMarks["ompd:plan-applying"]) {
      if (transient) prependDraft(set, [commandOverride]);
      return;
    }
    const draftText = commandOverride ?? state.draftText;
    const draftImages = commandOverride ? [] : state.draftImages;
    const trimmed = draftText.trim();
    if (!trimmed && !draftImages.length) return;
    const execution = parseLocalExecution(draftText);
    if (execution) {
      const { kind, source, excludeFromContext } = execution;
      if (draftImages.length) {
        pushToast(set, "warning", "Remove the image attachments before running a command.");
        return;
      }
      if (excludeFromContext && omp.ready?.supportsBashExcludeFromContext !== true) {
        pushToast(set, "warning", "Update Oh My Pi to run commands outside model context.");
        return;
      }
      let command = source;
      if (kind === "python") {
        if (!pythonInterpreter) {
          pushToast(set, "warning", remote ? "Configure Python on the SSH host." : "Install Python or set the Python interpreter in Settings.");
          return;
        }
        command = pythonShellCommand(pythonInterpreter, source);
      }
      set({ draftText: "", localExecution: execution });
      const current = () => get().localExecution === execution;
      try {
        await omp.send({ type: "bash", command, ...(excludeFromContext && { excludeFromContext: true }) });
        if (!current()) return;
        if (get().session?.sessionFile) await syncSessionWorkspace(set, current, true);
        if (!current()) return;
        // omp records a mid-turn result when the turn settles. Do not replace live messages.
        if (!get().busy) await get().refreshMessages();
        if (!current()) return;
        void get().refreshTree();
        void get().refreshGitStatus();
        void get().loadSessions();
      } catch (error) {
        if (!current()) return;
        pushToast(set, "error", describeError(error));
        if (!get().draftText) set({ draftText });
      } finally {
        if (current()) set({ localExecution: undefined });
      }
      return;
    }
    const commandName = /^\/([^\s:]+)(?:[\s:]|$)/.exec(trimmed)?.[1];
    if (commandName === "restart") {
      if (trimmed !== "/restart" || busy || session?.hasPendingAsyncWork || draftImages.length) {
        pushToast(set, "warning", "Use /restart without arguments or attachments when the session is idle.");
        return;
      }
      set({ draftText: "" });
      await get().restart();
      return;
    }
    if (commandName === "commit") {
      if (!hasAgentCommit(state)) {
        pushToast(set, "warning", "/commit is unavailable in this omp runtime.");
        return;
      }
      if (!canCommitSession(state) || draftImages.length) {
        pushToast(set, "warning", "Use /commit without attachments when the session is idle and outside plan mode.");
        return;
      }
    }
    if (commandName && TUI_ONLY_COMMANDS.includes(commandName)
      && !get().commands.some((command) => command.name === commandName || command.aliases?.includes(commandName))) {
      pushToast(set, "warning", `/${commandName} is unavailable in this desktop runtime.`);
      return;
    }
    if (commandName === "plan" && session?.goal) {
      pushToast(set, "warning", "Drop the current goal before entering plan mode.");
      return;
    }
    if (commandName === "goal" && get().statusMarks["ompd:plan"] && !/^\/goal(?:\s+show)?$/.test(trimmed)) {
      pushToast(set, "warning", "Exit plan mode before changing the goal.");
      return;
    }
    const btwCommand = /^\/btw(?:\s|$)/.test(trimmed);
    const btwQuestion = btwCommand ? trimmed.slice(4).trim() : parseBtwShortcut(trimmed);
    if (btwCommand || btwQuestion !== undefined) {
      if (!btwQuestion) {
        set({ draftText: "" });
        await openBtwHistory(set, get);
        return;
      }
      if (draftImages.length) {
        pushToast(set, "warning", "/btw questions do not accept image attachments in omp RPC.");
        return;
      }
      const revision = btwRevision;
      set({ draftText: "" });
      if (!await get().askBtw(btwQuestion) && revision === btwRevision) {
        set((current) => !current.draftText ? { draftText } : current);
      }
      return;
    }
    const queueInput = parseQueueInput(trimmed);
    if (queueInput) {
      const messages = queueInput.messages.length
        ? queueInput.messages
        : draftImages.length ? [""] : [];
      if (!messages.length) {
        pushToast(set, "warning", "Usage: /queue <message> (or start a prompt with =>)");
        return;
      }
      const firstImages = draftImages;
      set({ draftText: "", draftImages: [], submitting: true, busy: true });
      let sent = 0;
      let consumedLocally = false;
      try {
        for (let index = 0; index < messages.length; index++) {
          const command: RpcCommand = { type: "prompt", message: messages[index]! };
          if (index === 0 && firstImages.length) command.images = firstImages;
          if (busy || index > 0) command.streamingBehavior = "followUp";
          const response = await omp.send<{ agentInvoked?: boolean }>(command);
          sent++;
          if (response.data?.agentInvoked === false) consumedLocally = true;
        }
        if (!busy && consumedLocally) {
          set({ busy: false });
          await get().refreshAll();
        }
      } catch (error) {
        pushToast(set, "error", describeError(error));
        const remaining = messages.slice(sent);
        if (remaining.length) prependDraft(set, remaining, sent === 0 ? firstImages : []);
        set({ busy });
      } finally {
        set({ submitting: false });
      }
      return;
    }
    const goalCommand = /^\/(?:goal|guided-goal)(?:\s|$)/.test(trimmed);
    const resume = trimmed === "." && !draftImages.length && (session?.continueShortcuts?.includes(".") ?? true);
    const canAside = canRouteAside(state, trimmed, draftImages.length > 0);
    if (behavior === "aside" && busy && !canAside) {
      pushToast(set, "warning", state.btwStarting || state.btwRunningId
        ? "A side question is already running. Cancel it before asking another."
        : "Asides need a plain text message without image attachments.");
      if (commandOverride) prependDraft(set, [trimmed]);
      return;
    }
    if ((behavior === "aside" && canAside) || (!behavior && !commandOverride && routesToAside(state))) {
      const run: AsideRun = state.asideRun ?? { pending: [] };
      if (!state.asideRun) set({ asideRun: run });
      run.pending.push(trimmed);
      set({ draftText: "", ...(behavior && { draftImages: [] }),
        ...(run.active && state.aside && { aside: { ...state.aside, queued: run.pending.length } }) });
      await startAside(run, set, get);
      return;
    }
    const clearedImages: ImageContent[] = [];
    const promptEcho = !busy && !resume && !trimmed.startsWith("/") ? {
      id: `ui-prompt-${++promptSequence}`,
      message: {
        role: "user" as const,
        content: draftImages.length ? [...(trimmed ? [{ type: "text" as const, text: trimmed }] : []), ...draftImages] : trimmed,
        timestamp: Date.now(),
      },
    } : undefined;
    if (promptEcho && session && !session.sessionName && !session.sessionTitle
      && ((!session.messageCount && !state.messages.length) || retryTitleFor === session.sessionId)) {
      titleCandidate = { sessionId: session.sessionId, promptId: promptEcho.id, revision: conversationRevision, completed: false };
    }
    set({ submitting: true, busy: busy || (!goalCommand && !resume),
      ...(!commandOverride && { draftText: "", draftImages: clearedImages }), ...(promptEcho && { promptEcho }) });
    let accepted = false;
    try {
      // A resume can interrupt a running turn. Let agent_start/end own its busy state.
      if (resume) {
        await omp.send({ type: "resume" });
        accepted = true;
        return;
      }
      // Goal lifecycle commands must not mark an idle session as streaming.
      if (goalCommand) {
        if (draftImages.length) throw new Error("Goal commands do not accept image attachments.");
        if (trimmed.startsWith("/guided-goal")) {
          throw new Error("Guided goals are not supported by the installed omp RPC API.");
        }
        const args = trimmed.slice(5).trim();
        const [subcommand = "", ...words] = args.split(/\s+/);
        const rest = words.join(" ");
        let op: "get" | "create" | "pause" | "resume" | "drop";
        let objective: string | undefined;
        switch (subcommand) {
          case "":
          case "show":
            op = "get";
            break;
          case "set":
            if (!rest) throw new Error("Usage: /goal set <objective>");
            op = "create";
            objective = args.slice(3).trim();
            break;
          case "pause":
          case "resume":
          case "drop":
            if (rest) throw new Error(`Usage: /goal ${subcommand}`);
            op = subcommand;
            break;
          case "budget":
            throw new Error("Budget editing is not supported by the installed omp RPC API.");
          default:
            op = "create";
            objective = args;
        }
        if (op === "get" && rest) throw new Error("Usage: /goal show");
        const response = await omp.send<{ state: GoalModeState | null }>({ type: "goal", op, ...(objective ? { objective } : {}) });
        accepted = true;
        if (response.data) {
          const goalState = response.data.state;
          set((state) => state.session ? { session: { ...state.session, goal: goalState } } : {});
          const goal = goalState?.goal;
          pushNotice(set, "info", goal
            ? `Goal ${goal.status}: ${goal.objective}`
            : "No current goal. Use /goal set <objective> to start one.");
        }
        await get().refreshState();
        return;
      }

      const command: RpcCommand = { type: "prompt", message: trimmed };
      if (promptEcho) command.id = promptEcho.id;
      if (draftImages.length) command.images = draftImages;
      if (busy) command.streamingBehavior = behavior === "followUp" ? "followUp" : "steer";
      if (commandName === "commit") commitAdmission = command;
      const response = await omp.send<{ agentInvoked?: boolean }>(command).catch((error) => {
        set((state) => ({ busy: false, promptEcho: state.promptEcho === promptEcho ? undefined : state.promptEcho }));
        throw error;
      }).finally(() => {
        if (commitAdmission === command) commitAdmission = undefined;
      });
      accepted = true;
      if (response.data?.agentInvoked === false) {
        set((state) => ({ busy: false, promptEcho: state.promptEcho === promptEcho ? undefined : state.promptEcho }));
        await get().refreshAll();
      }
    } catch (error) {
      pushToast(set, "error", describeError(error));
    } finally {
      // An acknowledgement belongs to this runtime and must leave any new draft intact.
      if (!accepted && transient) {
        prependDraft(set, [draftText], draftImages);
        set({ submitting: false });
      } else {
        set((state) => !commandOverride && !accepted && !state.draftText && state.draftImages === clearedImages
          ? { submitting: false, draftText, draftImages }
          : { submitting: false });
      }
    }
  },

  abort: async () => {
    const execution = get().localExecution;
    if (execution) {
      try {
        await omp.send({ type: "abort_bash" }, { timeoutMs: 30_000 });
      } catch (error) {
        if (get().localExecution === execution) pushToast(set, "error", describeError(error));
      }
      return;
    }
    await endAsides(set, get, "stopped");
    try {
      const response = await omp.send<{
        steering?: Array<{ text: string; images?: ImageContent[] }>;
        followUp?: Array<{ text: string; images?: ImageContent[] }>;
      }>({ type: "abort_and_restore_queue" }, { timeoutMs: 30_000 });
      const restored = [...(response.data?.steering ?? []), ...(response.data?.followUp ?? [])];
      if (restored.length) {
        prependDraft(set, restored.map((item) => item.text), restored.flatMap((item) => item.images ?? []));
      }
      await get().refreshState();
    } catch (error) {
      pushToast(set, "error", describeError(error));
    }
  },

  interruptAndSend: async () => {
    const state = get();
    if (state.status !== "ready" || state.hydrating || state.branching || state.submitting
      || state.localExecution || state.statusMarks["ompd:plan-applying"]) return;
    const text = state.draftText.trim();
    const images = state.draftImages;
    if (!text && !images.length) return;
    if (!state.busy || parseLocalExecution(state.draftText) || text.startsWith("/")) {
      await get().prompt();
      return;
    }
    set({ draftText: "", draftImages: [], submitting: true });
    await endAsides(set, get, "stopped");
    try {
      await omp.send({ type: "abort_and_prompt", message: text, ...(images.length && { images }) }, { timeoutMs: 30_000 });
    } catch (error) {
      pushToast(set, "error", describeError(error));
      prependDraft(set, [text], images);
    } finally {
      set({ submitting: false });
    }
  },

  sendQueuedNow: async () => {
    const state = get();
    if (!state.busy || state.branching || state.submitting
      || (!state.queue.steering.length && !state.queue.followUp.length)) return;
    set({ submitting: true });
    await endAsides(set, get, "stopped");
    try {
      await omp.send({ type: "abort_and_deliver_queue" }, { timeoutMs: 30_000 });
      await get().refreshState();
    } catch (error) {
      pushToast(set, "error", describeError(error));
    } finally {
      set({ submitting: false });
    }
  },

  compact: async () => {
    if (get().branching || get().localExecution) return;
    set({ busy: true });
    pushNotice(set, "progress", "Compacting conversation…");
    try {
      await omp.send({ type: "compact", customInstructions: "" }, { timeoutMs: 300_000 });
      pushToast(set, "success", "Compaction finished.");
      await get().refreshAll();
    } catch (error) {
      pushToast(set, "error", describeError(error));
    } finally {
      set({ busy: false });
    }
  },

  removeQueued: async (message, queue) => {
    try {
      await omp.send({ type: "remove_queued_message", message, queue });
    } catch (error) {
      pushToast(set, "error", describeError(error));
    }
  },

  promoteQueued: async (message) => {
    try {
      const response = await omp.send<{ promoted: boolean }>({ type: "promote_queued_message", message });
      if (response.data?.promoted === false) pushToast(set, "warning", "That follow-up is no longer queued.");
    } catch (error) {
      pushToast(set, "error", describeError(error));
    }
  },

  editQueued: async (message, queue) => {
    try {
      const response = await omp.send<{ removed: boolean; images?: ImageContent[] }>({
        type: "remove_queued_message", message, queue,
      });
      if (!response.data?.removed) return;
      prependDraft(set, [message], response.data.images ?? []);
    } catch (error) {
      pushToast(set, "error", describeError(error));
    }
  },

  newSession: async (targetCwd) => {
    const state = get();
    const navigation = useSessionNavigation.getState();
    const cwd = targetCwd ?? state.cwd ?? navigation.recentWorktrees[0] ?? navigation.repositoryCwd;
    if (!cwd || state.branching) return;
    const draft = state.messages.length === 0 ? { draftText: state.draftText, draftImages: state.draftImages } : undefined;
    await openRuntime(cwd, undefined, draft, remote);
  },

  switchSession: async (path, targetCwd) => {
    if (get().branching) return;
    const existing = findRuntimeBySession(path, remote);
    if (existing) {
      selectRuntime(existing.store.getState().activeRuntimeId);
      return;
    }
    const navigation = useSessionNavigation.getState();
    const cwd = targetCwd ?? (!remote ? navigation.sessionListing?.sessions.find((entry) =>
      sessionPathKey(entry.path) === sessionPathKey(path))?.cwd : undefined) ?? get().cwd;
    if (cwd) await openRuntime(cwd, path, undefined, remote);
  },

  renameSession: async (name) => {
    const value = name.trim();
    if (!value) return;
    titleCandidate = titleRequest = retryTitleFor = undefined;
    try {
      await omp.send({ type: "set_session_name", name: value });
      await get().refreshState();
      await get().loadSessions();
    } catch (error) {
      pushToast(set, "error", describeError(error));
    }
  },

  regenerateTitle: async (runtimeId, path, cwd) => {
    const target = runtimeId !== undefined ? runtimes.get(runtimeId)?.store
      : findRuntimeBySession(path, remote)?.store ?? await openRuntime(cwd, path, undefined, remote);
    if (!target || (path && findRuntimeBySession(path, remote)?.store !== target)) return;
    await target.getState().requestTitle();
  },
  requestTitle: () => generateTitle(false),

  fetchModels: async (force = false) => {
    const { cwd, preferences, status } = get();
    if (!cwd || (status !== "ready" && status !== "starting")) return;
    if (remote) {
      if (get().modelsLoading || (!force && get().models)) return;
      const ticket = connectTicket;
      set({ modelsLoading: true, modelsError: undefined });
      try {
        const response = await omp.send<{ models: Model[] }>({ type: "get_available_models" });
        if (ticket === connectTicket && ["ready", "starting"].includes(get().status)) set({ models: response.data?.models });
      } catch (error) {
        if (ticket === connectTicket && ["ready", "starting"].includes(get().status)) set({ modelsError: describeError(error) });
      } finally {
        if (ticket === connectTicket) set({ modelsLoading: false });
      }
      return;
    }
    const key = catalogCacheKey(cwd, preferences);
    bindCatalog(key);
    await fetchCatalog(key, { cwd, binary: preferences.binary.trim() || "omp", extraArgs: splitExtraArgs(preferences.extraArgs) }, force);
  },

  setModel: async (provider, id) => {
    if (remote) return changeRemoteModel({ type: "set_model", provider, modelId: id });
    const state = get();
    const previous = state.preferences.modelDefaults;
    const model = previous?.model;
    if (model?.provider === provider && model.id === id && state.session?.model?.provider === provider && state.session.model.id === id) return true;
    state.updatePreferences({ modelDefaults: { ...previous, model: { provider, id } } });
    return await syncModelDefaults() ?? true;
  },

  setThinkingLevel: async (level) => {
    const state = get();
    if (!state.thinkingLevels.includes(level)) return;
    if (remote) { await changeRemoteModel({ type: "set_thinking_level", level }); return; }
    state.updatePreferences({ modelDefaults: { ...state.preferences.modelDefaults, thinking: level } });
    await syncModelDefaults();
  },

  answerDialog: async (dialogId, response) => {
    set((state) => ({ dialogs: state.dialogs.filter((dialog) => dialog.id !== dialogId) }));
    try {
      await omp.sendRaw({ type: "extension_ui_response", id: dialogId, ...response });
    } catch (error) {
      pushToast(set, "error", describeError(error));
    }
  },

  cancelDialog: async (dialogId) => {
    await get().answerDialog(dialogId, { cancelled: true });
  },

  dismissToast: (id) => set((state) => ({ notifications: state.notifications.filter((toast) => toast.id !== id) })),

  setEditorText: (text) => set((state) => ({ draftText: text, draftImages: [], editorToken: state.editorToken + 1 })),

  applyFrame: (frame) => {
    switch (frame.type) {
      case "btw_record": {
        const incoming = frame.record as BtwRecord | undefined;
        if (!incoming?.id) return;
        const previous = get().btwRecords.find((entry) => entry.id === incoming.id);
        let record = mergeBtwRecord(previous, incoming);
        const inject = typeof frame.inject === "string" ? frame.inject.trim() : "";
        if (inject) record = patchBtwTurn(record, record.followUps?.length ?? 0, { inject });
        const latest = record.followUps?.at(-1) ?? record;
        const running = latest.status === "running";
        const run = get().asideRun;
        const ownsTurn = run?.active === latest.question && run?.active !== undefined
          && (!run.topic || run.topic === record.id);
        if (inject && ownsTurn) record = patchBtwTurn(record, record.followUps?.length ?? 0, { injectSent: true });
        if (ownsTurn && running) run.topic = record.id;
        const { session, btwRecords } = get();
        const firstSideQuestion = btwRecords.length === 0;
        const entry = runtimes.get(id);
        if (entry && firstSideQuestion && session?.sessionFile) entry.path = session.sessionFile;
        set((state) => {
          const records = state.btwRecords;
          return {
            btwRecords: records.some((entry) => entry.id === record.id)
              ? records.map((entry) => entry.id === record.id ? record : entry)
              : [record, ...records],
            ...(ownsTurn && running && state.aside && {
              aside: { ...state.aside, recordId: record.id, turn: record.followUps?.length ?? 0 },
            }),
            ...(running ? { btwRunningId: record.id }
              : state.btwRunningId === record.id ? { btwRunningId: undefined } : {}),
          };
        });
        if (ownsTurn && !running && run.topic === record.id) {
          void finishAside(run, latest.status === "error" || (latest.status === "complete" && Boolean(frame.inject)), set, get);
        }
        return;
      }
      case "btw_delta": {
        const { recordId, delta } = frame;
        if (typeof recordId !== "string" || recordId !== get().btwRunningId || typeof delta !== "string") return;
        set((state) => ({
          btwRecords: state.btwRecords.map((record) => {
            if (record.id !== recordId) return record;
            if (!record.followUps?.length) return { ...record, answer: record.answer + delta };
            const followUps = record.followUps.slice();
            const latest = followUps.at(-1)!;
            followUps[followUps.length - 1] = { ...latest, answer: latest.answer + delta };
            return { ...record, followUps };
          }),
        }));
        return;
      }
      case "subagent_lifecycle": {
        const payload = frame.payload;
        if (!isRecord(payload) || typeof payload.id !== "string" || typeof payload.agent !== "string"
          || typeof payload.index !== "number") return;
        const status = payload.status === "started" ? "running" : payload.status;
        if (status !== "running" && status !== "completed" && status !== "failed" && status !== "aborted") return;
        ++subagentEventRevision;
        set((state) => ({
          subagentsAvailable: true,
          subagents: { ...state.subagents, [payload.id as string]: {
            ...state.subagents[payload.id as string],
            id: payload.id as string,
            agent: payload.agent as string,
            index: payload.index as number,
            status,
            description: typeof payload.description === "string" ? payload.description : state.subagents[payload.id as string]?.description,
            sessionFile: typeof payload.sessionFile === "string" ? payload.sessionFile : state.subagents[payload.id as string]?.sessionFile,
            parentToolCallId: typeof payload.parentToolCallId === "string" ? payload.parentToolCallId : state.subagents[payload.id as string]?.parentToolCallId,
            lastUpdate: Date.now(),
          } },
        }));
        return;
      }
      case "subagent_progress": {
        const payload = frame.payload;
        const progress = isRecord(payload) && isRecord(payload.progress) ? payload.progress : undefined;
        if (!progress || typeof progress.id !== "string" || typeof progress.agent !== "string") return;
        if (!["pending", "running", "completed", "failed", "aborted"].includes(String(progress.status))) return;
        ++subagentEventRevision;
        const agentProgress = progress as unknown as SubagentProgress;
        set((state) => ({
          subagentsAvailable: true,
          subagents: { ...state.subagents, [agentProgress.id]: {
            ...state.subagents[agentProgress.id],
            id: agentProgress.id,
            agent: agentProgress.agent,
            index: agentProgress.index,
            status: agentProgress.status,
            description: agentProgress.description,
            task: agentProgress.task,
            assignment: agentProgress.assignment,
            parentToolCallId: typeof (payload as Record<string, unknown>).parentToolCallId === "string"
              ? (payload as Record<string, unknown>).parentToolCallId as string : state.subagents[agentProgress.id]?.parentToolCallId,
            lastUpdate: Date.now(),
            progress: agentProgress,
          } },
        }));
        return;
      }
      case "message_start":
      case "message_update": {
        const messageId = String(frame.messageId ?? "");
        const message = frame.message as AgentMessage | undefined;
        if (!messageId || !message) return;
        set((state) => {
          const exists = state.pending.some((entry) => entry.messageId === messageId);
          // Chunks refresh the reply; message boundaries refresh sidebar recency.
          if (frame.type === "message_start" || !exists) runtimeModifiedTimes.set(id, Date.now());
          return {
            pending: exists
              ? state.pending.map((entry) => (entry.messageId === messageId ? { messageId, message } : entry))
              : [...state.pending, { messageId, message }],
            // An idle submission owns the next non-queued, visible user message.
            promptEcho: state.promptEcho && isDirectUserMessage(message) ? undefined : state.promptEcho,
          };
        });
        return;
      }
      case "message_end": {
        const messageId = String(frame.messageId ?? "");
        const message = frame.message as AgentMessage | undefined;
        if (!message) return;
        runtimeModifiedTimes.set(id, Date.now());
        const errorTimestamp = message.role === "assistant" && message.errorMessage ? message.timestamp : undefined;
        if (typeof errorTimestamp === "number") lastErrorTimestamp = errorTimestamp;
        const retry = latestRetryProgress;
        set((state) => {
          const pending = state.pending.filter((entry) => entry.messageId !== messageId);
          const key = messageKey(message);
          const retryProgress = retry && typeof errorTimestamp === "number"
            ? { ...state.retryProgress, [errorTimestamp]: retry }
            : state.retryProgress;
          if (state.messageKeys.has(key)) return { pending, retryProgress };
          const messageKeys = new Set(state.messageKeys);
          messageKeys.add(key);
          return { pending, messages: [...state.messages, message], messageKeys, retryProgress,
            promptEcho: state.promptEcho && isDirectUserMessage(message) ? undefined : state.promptEcho };
        });
        return;
      }
      case "agent_start":
        lastErrorTimestamp = undefined;
        latestRetryProgress = undefined;
        set({ busy: true });
        return;
      case "agent_end": {
        const terminal = frame.isTerminal !== false;
        if (terminal) {
          void endAsides(set, get, "finished");
          set({ busy: false });
        }
        return;
      }
      case "turn_end":
      case "turn_start":
        return;
      case "tool_execution_start":
        upsertToolRun(set, frame, "running");
        return;
      case "tool_execution_update":
        upsertToolRun(set, frame, "running");
        return;
      case "tool_execution_end":
        upsertToolRun(set, frame, frame.isError ? "error" : "success");
        return;
      case "queue_update":
        set({
          queue: {
            steering: Array.isArray(frame.steering) ? (frame.steering as string[]) : [],
            followUp: Array.isArray(frame.followUp) ? (frame.followUp as string[]) : [],
            liveSteered: typeof frame.liveSteered === "number" ? frame.liveSteered : undefined,
          },
        });
        return;
      case "command_output": {
        const text = typeof frame.text === "string" ? frame.text.trim() : "";
        if (!text) return;
        if (titleRequest && /^(Session renamed to |Could not generate a session title\.|Rename failed:|Session name not changed)/.test(text)) {
          const request = titleRequest;
          titleRequest = undefined;
          if (request.canRetry && text.startsWith("Could not generate")) retryTitleFor = get().session?.sessionId;
          if (!request.automatic && !text.startsWith("Session renamed to ")) pushToast(set, "warning", text);
          return;
        }
        // Some runtime versions emit a plain "… failed:" message instead
        // of the conventional "Error:" prefix.
        const isError = /^(?:Error:\s|[^:\r\n]*\bfailed:\s)/i.test(text);
        const message = isError && !/^Error:\s/i.test(text) ? `Error: ${text}` : text;
        pushNotice(set, isError ? "error" : "info", message);
        if (isError) pushToast(set, "error", message);
        else if (commitAdmission) pushToast(set, "warning", text);
        return;
      }
      case "notice": {
        const level = (frame.level as string) ?? "info";
        const raw = String(frame.message ?? "").replace(/\s+/g, " ").trim();
        if (!raw) return;
        const message = raw.length > 280 ? `${raw.slice(0, 280)}…` : raw;
        pushNotice(set, level === "error" ? "error" : level === "warning" ? "warning" : "info", message);
        if (level === "warning" || level === "error") {
          pushToast(set, level as Toast["kind"], raw.length > 800 ? `${raw.slice(0, 800)}…` : raw);
        }
        return;
      }
      case "prompt_result": {
        const result = frame as unknown as PromptResultFrame;
        if (result.id?.startsWith("ompd-title-")) {
          if (result.status !== "completed" && result.id === titleRequest?.id) {
            if (!titleRequest.automatic) pushToast(set, "error", result.error?.message ?? "Could not generate a title.");
            titleRequest = undefined;
          }
          return;
        }
        if (titleCandidate && result.id === titleCandidate.promptId) {
          if (result.agentInvoked && result.status === "completed") titleCandidate.completed = true;
          else titleCandidate = undefined;
        }
        // Internal extension commands must not change user prompt state or trigger refreshes.
        if (result.id?.startsWith(historyPromptPrefix)) {
          const reply = remoteHistoryReplies.get(result.id.slice(historyPromptPrefix.length));
          reply?.reject(new Error(result.error?.message ?? "The SSH agent did not return session history."));
          return;
        }
        if (result.id?.startsWith("ompd-workspace-") || result.id?.startsWith("ompd-plan-review-")) return;
        if (result.status === "error") {
          pushToast(set, "error", result.error?.message ?? "The prompt failed.");
        } else if (result.status === "aborted") {
          pushNotice(set, "info", "Run aborted.");
        }
        if (result.error?.message) pushNotice(set, "error", result.error.message);
        const echo = get().promptEcho;
        if (result.sessionSettled || (echo && echo.id === result.id)) {
          set({ ...(result.sessionSettled && { busy: false }),
            ...(echo && echo.id === result.id && { promptEcho: undefined }) });
        }
        if (!result.agentInvoked) {
          void get().refreshAll();
          void get().loadSessions();
        } else if (result.sessionSettled && titleCandidate?.completed) {
          void refreshSettledSession();
        }
        return;
      }
      case "session_info_update":
        if (frame.sessionId !== get().session?.sessionId || typeof frame.title !== "string") return;
        void get().refreshState();
        void get().loadSessions();
        return;
      case "session_settled":
        set({ busy: false });
        void refreshSettledSession();
        void get().loadSessions();
        return;
      case "config_update":
        void get().refreshAll();
        return;
      case "model_changed":
      case "thinking_level_changed":
        void get().refreshState();
        return;
      case "goal_updated": {
        const goalState = frame.state as GoalModeState | undefined;
        if (!goalState && frame.goal) {
          void get().refreshState();
          return;
        }
        set((state) => state.session
          ? { session: { ...state.session, goal: goalState ?? null } }
          : {});
        return;
      }
      case "available_commands_update": {
        const commands = frame.commands as AvailableCommand[] | undefined;
        if (commands) set({ commands });
        return;
      }
      case "auto_compaction_start":
      case "manual_compaction_start":
        pushNotice(set, "progress", "Compacting conversation…");
        set({ busy: true });
        return;
      case "auto_compaction_end":
      case "manual_compaction_end": {
        const frameError = typeof frame.errorMessage === "string" ? frame.errorMessage : undefined;
        if (frameError) pushToast(set, "warning", frameError);
        pushNotice(set, "info", "Compaction finished.");
        void get().refreshAll();
        return;
      }
      case "auto_retry_start": {
        const attempt = typeof frame.attempt === "number" ? frame.attempt : undefined;
        const maxAttempts = typeof frame.maxAttempts === "number" ? frame.maxAttempts : undefined;
        if (attempt !== undefined && maxAttempts !== undefined && attempt > 0 && maxAttempts > 0) {
          latestRetryProgress = { attempt, maxAttempts };
          if (lastErrorTimestamp !== undefined) {
            const timestamp = lastErrorTimestamp;
            const retryProgress = latestRetryProgress;
            set((state) => ({ retryProgress: { ...state.retryProgress, [timestamp]: retryProgress } }));
          }
        }
        pushNotice(set, "progress", `Retrying request (attempt ${frame.attempt ?? "?"} of ${frame.maxAttempts ?? "?"})…`);
        return;
      }
      case "auto_retry_end":
        latestRetryProgress = undefined;
        if (frame.success === false && typeof frame.finalError === "string") {
          pushToast(set, "error", frame.finalError);
        }
        return;
      case "extension_ui_request":
        handleExtensionRequest(frame as unknown as ExtensionUIRequest, set, get);
        return;
      case "extension_error":
        pushToast(set, "warning", `${frame.extensionPath ?? "Extension"}: ${frame.error ?? "failed"}`);
        return;
      case "rpc_frame_error":
        pushToast(set, "warning", String(frame.error ?? "A frame exceeded the transport limit."));
        return;
      default:
        return;
    }
  },

  handleEvent: (event) => {
    switch (event.type) {
      case "frame":
        get().applyFrame(event.frame);
        return;
      case "ready":
        set({ protocolVersion: event.ready.protocolVersion });
        return;
      case "disconnected":
        catalogSubscription?.();
        subscribedCatalogKey = undefined;
        set({ ...resetBtw(), status: "stopped", hydrating: false, promptEcho: undefined, localExecution: undefined, subagents: {}, subagentMessages: {}, subagentsAvailable: undefined, busy: false, branching: false, treeLoading: false, error: event.reason, modelsLoading: false, rolesLoading: false });
        return;
      case "protocol":
        appendDiagnostic(set, `${event.event.kind}: ${event.event.message}`);
        if (event.event.kind === "protocol_error") pushToast(set, "warning", event.event.message);
        return;
      case "stderr":
        appendDiagnostic(set, event.line);
        return;
      case "process":
        if (event.event.kind === "error") {
          catalogSubscription?.();
          subscribedCatalogKey = undefined;
          set({ status: "error", hydrating: false, promptEcho: undefined, localExecution: undefined, subagents: {}, subagentMessages: {}, subagentsAvailable: undefined, error: event.event.message, busy: false, branching: false, treeLoading: false, modelsLoading: false, rolesLoading: false });
        }
        return;
    }
  },
}));

/* ---------------------------------------------------------------- helpers */

type SetState = (partial: Partial<AppState> | ((state: AppState) => Partial<AppState>)) => void;

async function changeRemoteModel(command: RpcCommand): Promise<boolean> {
  const ticket = connectTicket;
  try {
    await omp.send(command);
    if (ticket !== connectTicket) return false;
    await runtime.getState().refreshState();
    return ticket === connectTicket;
  } catch (error) {
    if (ticket === connectTicket) pushToast(runtime.setState, "error", describeError(error));
    return false;
  }
}

async function openBtwHistory(set: SetState, get: () => AppState) {
  const { btwLoading, btwRecords } = get();
  if (btwLoading) {
    set({ btwView: "history" });
    return;
  }
  const revision = btwRevision;
  set({ btwView: "history", btwLoading: true, btwHistoryError: undefined });
  try {
    const { data } = await omp.send<{ records: BtwRecord[] }>({ type: "get_btw_history" });
    if (revision !== btwRevision) return;
    if (!data) throw new Error("omp did not return /btw history.");
    set((state) => {
      const records = new Map(data.records.map((record) => [record.id, record]));
      const before = new Map(btwRecords.map((record) => [record.id, record]));
      // A live record or delta received during the request supersedes the snapshot.
      for (const record of state.btwRecords) {
        if (before.get(record.id) !== record) records.set(record.id, record);
      }
      const merged = [...records.values()].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
      return { btwRecords: merged };
    });
  } catch (error) {
    if (revision === btwRevision) set({ btwHistoryError: describeError(error) });
  } finally {
    if (revision === btwRevision) set({ btwLoading: false });
  }
}

async function syncSessionWorkspace(
  set: SetState,
  current: () => boolean,
  saveExecution = false,
) {
  try {
    await omp.send({
      type: "prompt",
      id: `ompd-workspace-${++workspaceQuerySeq}`,
      message: saveExecution ? "/ompd-workspace save-execution" : "/ompd-workspace",
    });
  } catch (error) {
    if (current()) {
      pushToast(set, "warning", `${saveExecution ? "Could not save the command result" : "Workspace refresh failed"}: ${describeError(error)}`);
    }
  }
}
async function navigateConversation(
  set: SetState,
  get: () => AppState,
  entryId: string,
  draft?: { text: string; images: ImageContent[] },
): Promise<boolean> {
  while (applyingDefaults) await applyingDefaults;
  const state = get();
  if (state.status !== "ready" || state.busy || state.branching || state.treeLoading || state.localExecution
    || state.session?.hasPendingAsyncWork || state.queue.steering.length || state.queue.followUp.length) return false;
  const generation = omp.generation;
  const revision = ++conversationRevision;
  const current = () => generation === omp.generation && revision === conversationRevision && get().status === "ready";
  let moved = false;
  set({ branching: true });
  try {
    const response = await omp.send<NavigateTreeResult>({ type: "navigate_tree", entryId, summarize: false });
    if (!current()) return false;
    if (!response.data) throw new Error("The runtime did not return a tree navigation result.");
    if (response.data.cancelled || response.data.aborted) {
      pushToast(set, "warning", "Conversation branch change was cancelled.");
      return false;
    }
    moved = true;
    set({ stats: undefined, pending: [], toolRuns: {}, subagents: {}, subagentMessages: {}, notices: [], dialogs: [], statusMarks: {}, widgets: {}, messageBranches: [] });
    if (draft) {
      // Submit only after the runtime has moved to the edited message's parent.
      // Do not use prompt(): ordinary submissions stay locked during this transition.
      set({ busy: true });
      const result = await omp.send<{ agentInvoked?: boolean }>({
        type: "prompt",
        message: draft.text.trim(),
        ...(draft.images.length ? { images: draft.images } : {}),
      });
      if (!current()) return false;
      if (result.data?.agentInvoked === false) set({ busy: false });
    } else if (response.data.editorText !== undefined) {
      // omp rewinds a user-only leaf into a draft rather than selecting it.
      // Preserve that behavior when a branch was aborted before any reply.
      const nodes = [...(state.sessionTree?.tree ?? [])];
      let images: ImageContent[] = [];
      while (nodes.length) {
        const node = nodes.pop()!;
        if (node.entry.id === entryId) {
          images = imageBlocks(node.entry.message?.content);
          break;
        }
        nodes.push(...node.children);
      }
      set((value) => ({ draftText: response.data!.editorText ?? "", draftImages: images, editorToken: value.editorToken + 1 }));
    }
    await get().refreshAll();
    return current();
  } catch (error) {
    if (current()) {
      set({ busy: false });
      if (moved && draft) {
        set((value) => ({ draftText: draft.text, draftImages: draft.images, editorToken: value.editorToken + 1 }));
      }
      pushToast(set, "error", `Conversation branch failed: ${describeError(error)}`);
      if (moved) await get().refreshAll();
    }
    return false;
  } finally {
    if (current()) set({ branching: false });
  }
}

function pushToast(set: SetState, kind: Toast["kind"], message: string, title?: string) {
  const toast: Toast = { id: ++toastSeq, kind, message, title };
  set((state) => ({ notifications: [...state.notifications.slice(-6), toast] }));
  window.setTimeout(() => {
    set((state) => ({ notifications: state.notifications.filter((entry) => entry.id !== toast.id) }));
  }, kind === "error" ? 12_000 : 6000);
}

function pushNotice(set: SetState, kind: NoticeItem["kind"], message: string) {
  const notice: NoticeItem = { id: ++noticeSeq, kind, message, at: Date.now() };
  set((state) => ({ notices: [...state.notices.slice(-80), notice] }));
}

function appendDiagnostic(set: SetState, line: string) {
  set((state) => ({ diagnostics: [...state.diagnostics.slice(-200), line] }));
}

function upsertToolRun(
  set: SetState,
  frame: RpcFrame,
  status: ToolRun["status"],
) {
  const toolCallId = String(frame.toolCallId ?? "");
  const toolName = String(frame.toolName ?? "");
  if (!toolCallId) return;
  const previous = useAppStore.getState().toolRuns[toolCallId];
  const now = Date.now();
  const result = "result" in frame ? frame.result : "partialResult" in frame ? frame.partialResult : undefined;
  const output = extractToolOutput(result) ?? previous?.output;
  const run: ToolRun = {
    toolCallId,
    toolName,
    args: isRecord(frame.args) ? frame.args : previous?.args,
    status,
    startedAt: previous?.startedAt ?? now,
    updatedAt: now,
    output,
    images: isRecord(result) && Array.isArray(result.content) ? imageBlocks(result.content) : previous?.images,
    details: extractToolDetails(result) ?? previous?.details,
  };
  set((state) => ({ toolRuns: { ...state.toolRuns, [toolCallId]: run } }));
}

function extractToolOutput(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  if (!("content" in result)) return undefined;
  const content = result.content;
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map((block) => (block && typeof block === "object" && "text" in block && typeof block.text === "string" ? block.text : ""))
    .join("");
  return text || undefined;
}

function extractToolDetails(result: unknown): unknown {
  if (!result || typeof result !== "object" || !("details" in result)) return undefined;
  return result.details;
}

function handleExtensionRequest(request: ExtensionUIRequest, set: SetState, get: () => AppState) {
  switch (request.method) {
    case "notify": {
      const kind = request.notifyType === "error" ? "error" : request.notifyType === "warning" ? "warning" : "info";
      pushToast(set, kind, request.message);
      return;
    }
    case "setStatus": {
      if (request.statusKey.startsWith("ompd:session-history:")) {
        const reply = remoteHistoryReplies.get(request.statusKey.slice("ompd:session-history:".length));
        if (request.statusText) reply?.resolve(request.statusText);
        return;
      }
      if (request.statusKey === "ompd:steering-target") {
        set({ steeringTarget: request.statusText === "aside" ? "aside" : "steer" });
        return;
      }
      if (request.statusKey === "ompd:python") {
        pythonInterpreter = request.statusText;
        return;
      }
      if (request.statusKey === "ompd:plan-review-ready") {
        const state = get();
        if (state.status !== "ready" || !state.session || request.statusText !== state.session.sessionId) return;
        const generation = omp.generation;
        const revision = conversationRevision;
        void omp.send({ type: "prompt", id: `ompd-plan-review-${++planReviewSequence}`, message: "/plan-review" }).catch((error) => {
          if (generation === omp.generation && revision === conversationRevision) {
            pushToast(set, "warning", `Could not open plan review: ${describeError(error)}`);
          }
        });
        return;
      }
      if (request.statusKey === "ompd:plan-session") {
        const path = request.statusText;
        if (!path || get().status !== "ready" || !get().statusMarks["ompd:plan-applying"]) return;
        const entry = runtimes.get(id);
        if (entry) entry.path = path;
        ++conversationRevision;
        titleCandidate = titleRequest = retryTitleFor = undefined;
        subagentRefresh = undefined;
        subagentMessageRequests.clear();
        runtimeModifiedTimes.set(id, Date.now());
        set((state) => ({
          ...resetBtw(),
          ...withMessageKeys([]),
          session: undefined, sessionTree: undefined, stats: undefined, messageBranches: [], treeLoading: false,
          pending: [], promptEcho: undefined, toolRuns: {}, subagents: {}, subagentMessages: {}, subagentsAvailable: undefined,
          queue: { steering: [], followUp: [] }, dialogs: [], notices: [], widgets: {},
          statusMarks: { "ompd:plan-applying": state.statusMarks["ompd:plan-applying"] },
        }));
        setTitle("omp-d — Oh My Pi");
        void get().refreshAll();
        void get().loadSessions();
        return;
      }
      if (request.statusKey === "ompd:workspace") {
        const cwd = request.statusText;
        if (!cwd || cwd === get().cwd) return;
        runtimeModifiedTimes.set(id, Date.now());
        if (!remote && activeRuntime === runtime) localStorage.setItem(LAST_CWD_KEY, cwd);
        set({
          cwd,
          gitStatus: undefined,
          gitStatusError: undefined,
          ...(!remote && catalogSnapshot(catalogCacheKey(cwd, get().preferences))),
        });
        void get().loadSessions();
        void get().fetchModels();
        void get().refreshGitStatus();
        return;
      }
      if (get().statusMarks[request.statusKey] === request.statusText) return;
      set((state) => {
        const statusMarks = { ...state.statusMarks };
        if (request.statusText) statusMarks[request.statusKey] = request.statusText;
        else delete statusMarks[request.statusKey];
        return { statusMarks };
      });
      return;
    }
    case "setWidget": {
      set((state) => {
        const widgets = { ...state.widgets };
        if (request.widgetLines?.length) widgets[request.widgetKey] = request.widgetLines;
        else delete widgets[request.widgetKey];
        return { widgets };
      });
      return;
    }
    case "setTitle":
      setTitle(`${request.title} — omp-d`);
      return;
    case "set_editor_text":
      get().setEditorText(request.text);
      return;
    case "open_url":
      // The agent runs on the SSH host; web links still open in the local
      // browser, matching how remote chat links behave. Other schemes may
      // address host-only handlers, so they stay ignored.
      if (remote && !/^https?:\/\//i.test(request.url)) return;
      void openUrl(request.url).catch((error) => pushToast(set, "warning", `Could not open link: ${describeError(error)}`));
      return;
    case "cancel":
      set((state) => ({ dialogs: state.dialogs.filter((dialog) => dialog.id !== request.targetId) }));
      return;
    case "select":
    case "confirm":
    case "input":
    case "editor":
    case "ask":
    case "form":
      set((state) => ({ dialogs: [...state.dialogs, request] }));
      return;
    default:
      return;
  }
}

function setTitle(title: string) {
  if (activeRuntime === runtime) document.title = title;
}

omp.on((event) => runtime.getState().handleEvent(event));
runtime.subscribe((state, previous) => {
  if (remoteHistoryReplies.size && (state.status !== "ready" || state.cwd !== previous.cwd)) cancelRemoteHistory();
  if (remote && previous.cwd && state.cwd !== previous.cwd) {
    for (const message of previous.messages) {
      if (message.role === "assistant" && !remoteMessageDirectories.has(message)) remoteMessageDirectories.set(message, previous.cwd);
    }
  }
  void syncModelDefaults();
});
runtimeReclaimers.set(runtime, () => {
  const state = runtime.getState();
  return state.status === "ready" && !state.hydrating && !state.branching && !state.busy && !state.submitting
    && !state.switching && state.startInfo?.generation !== undefined && state.startInfo.generation === omp.generation && omp.ready !== undefined
    && !state.localExecution && !state.dialogs.length && !state.pending.length
    && !state.draftText && !state.draftImages.length && !state.droppedImagesPending
    && !state.queue.steering.length && !state.queue.followUp.length && !state.queue.liveSteered
    && !state.session?.isStreaming && !state.session?.isCompacting && !state.session?.hasPendingAsyncWork
    && !state.session?.queuedMessageCount
    && !state.aside && !state.asideRun && !state.btwRecords.length && !state.btwStarting && !state.btwRunningId
    && !state.btwLoading && !state.treeLoading && !state.notices.length && !state.notifications.length
    && !Object.keys(state.statusMarks).length && !Object.keys(state.widgets).length
    && refreshing === undefined && applyingDefaults === undefined && titleRequest === undefined
    && subagentRefresh === undefined && commitAdmission === undefined;
});
runtimeDisposers.set(runtime, async () => {
  ++connectTicket;
  cancelRemoteHistory();
  catalogSubscription?.();
  subscribedCatalogKey = undefined;
  await omp.dispose();
  runtimeModifiedTimes.delete(id);
});
return runtime;
}

export type RuntimeStore = UseBoundStore<StoreApi<AppState>>;
const runtimes = new Map<number, { store: RuntimeStore; path?: string }>();
let runtimeSequence = 0;
let activeRuntime = createRuntimeStore(++runtimeSequence);
runtimes.set(runtimeSequence, { store: activeRuntime });

type SpareRuntime = { store: RuntimeStore; key: string; ready: boolean; connecting?: Promise<void> };
let spareRuntime: SpareRuntime | undefined;
let spareCleanup: Promise<void> = Promise.resolve();
let failedSpareKey: string | undefined;

function startupKey(cwd: string, preferences: Preferences, remote?: RemoteHost): string {
  if (remote) return JSON.stringify(["ssh", remote.destination, remote.binary, cwd]);
  return JSON.stringify([sessionPathKey(cwd), preferences.binary.trim() || "omp",
    splitExtraArgs(preferences.extraArgs), preferences.model.trim(), preferences.modelDefaults]);
}

function discardSpare() {
  const spare = spareRuntime;
  spareRuntime = undefined;
  if (!spare) return;
  failedSpareKey = undefined;
  const stopping = runtimeDisposers.get(spare.store)!();
  spareCleanup = Promise.all([spareCleanup, stopping]).then(() => {}, () => {});
}

function prewarmRuntime(cwd: string, preferences: Preferences, remote?: RemoteHost) {
  const key = startupKey(cwd, preferences, remote);
  if (spareRuntime?.key === key) {
    const state = spareRuntime.store.getState();
    if (!spareRuntime.ready || (state.status === "ready" && !hasSessionActivity(state) && !state.dialogs.length)) return;
  }
  if (failedSpareKey === key) return;
  discardSpare();
  const store = createRuntimeStore(++runtimeSequence, undefined, remote);
  store.setState({ preferences });
  const spare: SpareRuntime = { store, key, ready: false };
  spareRuntime = spare;
  // Never delay a submission; retirement completes before another child starts.
  void spareCleanup.then(async () => {
    if (spareRuntime !== spare) return;
    spare.connecting = store.getState().connect(cwd);
    await spare.connecting;
    if (spareRuntime !== spare) return;
    const state = store.getState();
    if (state.status !== "ready" || (remote && state.cwd !== cwd) || hasSessionActivity(state) || state.dialogs.length) {
      discardSpare();
      failedSpareKey = key;
      return;
    }
    spare.ready = true;
  }).catch(() => {
    if (spareRuntime !== spare) return;
    discardSpare();
    failedSpareKey = key;
  });
}

if (import.meta.hot) import.meta.hot.dispose(discardSpare);

// React subscribes to a stable facade. Async actions retain their originating
// store/client, so completion in a hidden session never mutates the selected one.
export const useAppStore = create<AppState>()(() => activeRuntime.getState());

configureSessionNavigation({
  newSession: async (cwd) => {
    const state = activeRuntime.getState();
    if (state.remote) await openRuntime(cwd);
    else await state.newSession(cwd);
  },
  switchSession: async (path, cwd) => {
    const state = activeRuntime.getState();
    if (!state.remote) return state.switchSession(path, cwd);
    const existing = findRuntimeBySession(path);
    if (existing) selectRuntime(existing.store.getState().activeRuntimeId);
    else await openRuntime(cwd, path);
  },
  selectOpenSession: (cwd, path) => {
    const existing = path ? findRuntimeBySession(path)
      : [...runtimes.values()].find(({ store }) => !store.getState().remote && sessionPathKey(store.getState().cwd) === sessionPathKey(cwd));
    if (!existing) return false;
    selectRuntime(existing.store.getState().activeRuntimeId);
    return true;
  },
});
useSessionNavigation.subscribe(({ repositoryCwd, sessionListing, sessionsLoading }) => {
  if (repositoryCwd) localStorage.setItem(LAST_PROJECT_KEY, repositoryCwd);
  if (!activeRuntime.getState().remote) useAppStore.setState({ sessionListing, sessionsLoading });
});

/** A runtime exists as soon as omp starts; conversation is what makes it a session. */
function hasSessionActivity(state: AppState): boolean {
  return Boolean(state.messages.length || state.pending.length || state.busy || state.localExecution
    || state.btwRecords.length || state.session?.messageCount || state.session?.hasPendingAsyncWork
    || state.session?.queuedMessageCount || state.session?.sessionName
    || state.session?.sessionTitle || state.session?.goal
    || state.statusMarks["ompd:plan"] === "active" || state.statusMarks["ompd:plan"] === "paused");
}

function publishActiveRuntime(active: AppState, openSessions = useAppStore.getState().openSessions) {
  const navigation = useSessionNavigation.getState();
  useAppStore.setState({ ...active, openSessions,
    sessionListing: active.remote ? undefined : navigation.sessionListing,
    sessionsLoading: !active.remote && navigation.sessionsLoading }, true);
}

function displayTitle(state: AppState) {
  const title = sessionTitle(state.session, "");
  if (title) return title;
  const first = state.messages.find((message) => message.role === "user" && !message.synthetic)
    ?? state.pending.find(({ message }) => message.role === "user" && !message.synthetic)?.message
    ?? state.promptEcho?.message;
  return (first && firstLine(stripPrivateUse(messagePlainText(first)), 64)) || "Untitled session";
}

function publishRuntimes() {
  const { sessionListing } = useSessionNavigation.getState();
  const openSessions = [...runtimes].filter(([, { store, path }]) =>
    path || hasSessionActivity(store.getState())).map(([id, { store, path }]): OpenSession => {
    const state = store.getState();
    const sessionPath = state.session?.sessionFile ?? path;
    const pathKey = state.remote ? undefined : sessionPathKey(sessionPath);
    return {
      id,
      sessionId: state.session?.sessionId,
      path: sessionPath,
      cwd: state.cwd,
      remote: state.remote,
      title: displayTitle(state),
      modifiedMs: Math.max(runtimeModifiedTimes.get(id) ?? 0, state.remote ? 0 :
        sessionListing?.sessions.find((session) => sessionPathKey(session.path) === pathKey)?.modifiedMs ?? 0),
      busy: state.busy || Boolean(state.localExecution || state.session?.hasPendingAsyncWork),
      dialogs: state.dialogs.length,
      status: state.status,
    };
  });
  const active = activeRuntime.getState();
  const title = openSessions.find((entry) => entry.id === active.activeRuntimeId)?.title;
  const windowTitle = title ? `${title} — omp-d` : "omp-d — Oh My Pi";
  if (document.title !== windowTitle) document.title = windowTitle;
  publishActiveRuntime(active, openSessions);
  persistActiveRuntime(active);
}

function persistActiveRuntime(active: AppState) {
  if (active.cwd) {
    const key = startupKey(active.cwd, active.preferences, active.remote);
    if (spareRuntime && spareRuntime.key !== key) discardSpare();
    if (failedSpareKey && failedSpareKey !== key) failedSpareKey = undefined;
    if (active.status === "ready" && hasSessionActivity(active)
      && (!active.remote || (!active.hydrating && !findEmptyRuntime(active.cwd, active.remote)))) {
      prewarmRuntime(active.cwd, active.preferences, active.remote);
    }
  }
  if (active.remote) {
    if (active.cwd && active.status === "ready" && !active.hydrating) {
      const path = hasSessionActivity(active) ? active.session?.sessionFile : undefined;
      localStorage.setItem(LAST_REMOTE_KEY, JSON.stringify({ cwd: active.cwd, remote: active.remote, path }));
      const ref = { cwd: active.cwd, remote: active.remote };
      useWorkspaceRegistry.getState().ensure(ref);
      useWorkspaceRegistry.getState().rememberSession(ref, path);
    }
    return;
  }
  if (active.cwd) {
    localStorage.removeItem(LAST_REMOTE_KEY);
    const path = (hasSessionActivity(active) ? active.session?.sessionFile : undefined)
      ?? runtimes.get(active.activeRuntimeId)?.path;
    rememberActiveSession(active.cwd, path);
    localStorage.setItem(LAST_CWD_KEY, active.cwd);
    const project = useSessionNavigation.getState().repositoryCwd;
    if (project) localStorage.setItem(LAST_PROJECT_KEY, project);
    if (path) localStorage.setItem(LAST_SESSION_KEY, path);
    else localStorage.removeItem(LAST_SESSION_KEY);
  }
}

function subscribeRuntime(runtime: RuntimeStore) {
  const id = runtime.getState().activeRuntimeId;
  const entry = runtimes.get(id)!;
  let path = entry.path;
  let modified = runtimeModifiedTimes.get(id);
  runtime.subscribe((state, previous) => {
    const active = hasSessionActivity(state);
    const activityChanged = active !== hasSessionActivity(previous);
    // A spare or reused composer may have started long before its first submission.
    if (activityChanged && active && !entry.path) runtimeModifiedTimes.set(id, Date.now());
    const nextModified = runtimeModifiedTimes.get(id);
    const summaryChanged = state.cwd !== previous.cwd || state.session !== previous.session
      || state.status !== previous.status || state.busy !== previous.busy
      || (state.remote && state.hydrating !== previous.hydrating)
      || Boolean(state.localExecution) !== Boolean(previous.localExecution)
      || state.dialogs.length !== previous.dialogs.length || path !== entry.path || nextModified !== modified
      || activityChanged;
    path = entry.path;
    modified = nextModified;
    // Background content stays in its own store until selected. Only summary
    // changes need to rebuild the sidebar and persist the selected runtime.
    if (summaryChanged || (runtime === activeRuntime && state.preferences !== previous.preferences)) {
      publishRuntimes();
    } else if (runtime === activeRuntime) {
      publishActiveRuntime(state);
    }
  });
}

subscribeRuntime(activeRuntime);

function selectRuntime(id: number, added = false, placement: "replace" | "beside" = "replace") {
  const entry = runtimes.get(id);
  if (!entry) return;
  const previous = activeRuntime.getState();
  const stage = useStageStore.getState();
  if (placement === "beside") {
    if (!stage.showBeside(previous.activeRuntimeId, id)) stage.replaceActive(previous.activeRuntimeId, id);
  } else {
    stage.replaceActive(previous.activeRuntimeId, id);
  }
  activeRuntime = entry.store;
  const state = entry.store.getState();
  if (previous.remote && state.remote && !added) {
    if (state === previous) return;
    // Switching among open SSH sessions changes selection, not sidebar summaries.
    document.title = `${displayTitle(state)} — omp-d`;
    publishActiveRuntime(state);
    persistActiveRuntime(state);
  } else {
    publishRuntimes();
  }
  const navigation = useSessionNavigation.getState();
  if (state.status === "ready" && !navigation.switchingProject && !navigation.switchingWorktree && !navigation.sessionsLoading) void state.loadSessions();
}

function findWorkspaceRuntime(remote: RemoteHost, cwd: string) {
  const record = workspaceRecord({ cwd, remote });
  const candidates = [...runtimes.values()].filter(({ store }) => {
    const state = store.getState();
    return sameHost(state.remote, remote) && state.cwd === cwd
      && (state.status === "starting" || state.status === "ready" || state.status === "idle");
  });
  if (record?.lastSession) {
    const exact = candidates.find(({ store }) => store.getState().session?.sessionFile === record.lastSession);
    if (exact) return exact;
  }
  const active = candidates.find(({ store }) => hasSessionActivity(store.getState()));
  if (active) return active;
  return record?.lastSession ? undefined : candidates.find(({ store }) => !hasSessionActivity(store.getState()));
}

function findRuntimeBySession(path: string, remote?: RemoteHost) {
  const pathKey = remote ? path : sessionPathKey(path);
  for (const entry of runtimes.values()) {
    const state = entry.store.getState();
    if (!sameHost(state.remote, remote)) continue;
    const savedPath = state.session?.sessionFile ?? entry.path;
    if (remote ? savedPath === pathKey || state.session?.sessionId === pathKey
      : sessionPathKey(savedPath) === pathKey) return entry;
  }
}

function readLastRemote(): { remote: RemoteHost; cwd: string; path?: string } | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_REMOTE_KEY) ?? "null");
    if (typeof saved?.remote?.destination === "string" && typeof saved.cwd === "string") {
      return {
        remote: { destination: saved.remote.destination, binary: typeof saved.remote.binary === "string" ? saved.remote.binary : undefined },
        cwd: saved.cwd,
        path: typeof saved.path === "string" ? saved.path : undefined,
      };
    }
  } catch { /* An invalid saved target must not prevent local startup. */ }
}

function reclaimableRuntime(cwd: string, preferences: Preferences) {
  const key = startupKey(cwd, preferences);
  const activeId = activeRuntime.getState().activeRuntimeId;
  const panes = useStageStore.getState().panes;
  let activeCandidate: { id: number; store: RuntimeStore } | undefined;
  for (const [id, entry] of runtimes) {
    if (spareRuntime?.store === entry.store || panes.includes(id)) continue;
    const state = entry.store.getState();
    if (state.remote || !state.cwd || startupKey(state.cwd, state.preferences) !== key) continue;
    if (!runtimeReclaimers.get(entry.store)?.()) continue;
    if (id !== activeId) return { id, store: entry.store };
    activeCandidate ??= { id, store: entry.store };
  }
  return activeCandidate;
}

function findEmptyRuntime(cwd: string, remote?: RemoteHost) {
  for (const entry of runtimes.values()) {
    const state = entry.store.getState();
    if (!entry.path && (state.status === "starting" || state.status === "ready")
      && sameHost(state.remote, remote)
      && (remote ? state.cwd === cwd : sessionPathKey(state.cwd) === sessionPathKey(cwd))
      && !state.btwStarting && !hasSessionActivity(state)) return entry;
  }
}

async function openRuntime(cwd: string, path?: string, draft?: Pick<AppState, "draftText" | "draftImages">, remote?: RemoteHost, placement: "replace" | "beside" = "replace") {
  if (!path && placement === "replace") {
    // An untouched composer is reused instead of spawning a second untracked runtime.
    const empty = findEmptyRuntime(cwd, remote);
    if (empty) {
      if (draft) empty.store.setState(draft);
      selectRuntime(empty.store.getState().activeRuntimeId);
      return empty.store;
    }
  }
  if (placement === "replace" && !remote && !path && !activeRuntime.getState().remote && !activeRuntime.getState().cwd && activeRuntime.getState().status === "idle") {
    const store = activeRuntime;
    if (draft) store.setState(draft);
    await store.getState().connect(cwd);
    return store;
  }
  const preferences = activeRuntime.getState().preferences;
  // A clean idle local client can load another session in place via switch_session.
  // Sessions with live work, unsent drafts, dialogs, queues or extension state are
  // never reclaimed, so leaving them keeps background execution intact.
  if (placement === "replace" && path && !remote && !draft) {
    const reusable = reclaimableRuntime(cwd, preferences);
    if (reusable) {
      runtimes.get(reusable.id)!.path = path;
      runtimeModifiedTimes.set(reusable.id, 0);
      reusable.store.setState({ preferences });
      const restoring = reusable.store.getState().connect(cwd, undefined, path, recallTranscript(path));
      if (activeRuntime !== reusable.store) selectRuntime(reusable.id, true);
      await restoring;
      if (activeRuntime === reusable.store && reusable.store.getState().status === "ready") prewarmRuntime(cwd, preferences);
      return reusable.store;
    }
  }
  // Adopt an SSH handshake already in flight rather than starting a competing connection.
  const candidate = spareRuntime?.store.getState();
  const spare = candidate && spareRuntime && spareRuntime.key === startupKey(cwd, preferences, remote)
    && (!remote || candidate.cwd === cwd) && !hasSessionActivity(candidate) && !candidate.dialogs.length
    && (spareRuntime.ready
      ? candidate.status === "ready" && (!path || !remote)
      : !path && Boolean(remote) && spareRuntime.connecting
        && (candidate.status === "starting" || candidate.status === "ready"))
    ? spareRuntime : undefined;
  if (spare) spareRuntime = undefined;
  const id = spare?.store.getState().activeRuntimeId ?? ++runtimeSequence;
  const store = spare?.store ?? createRuntimeStore(id, path, remote);
  store.setState({ preferences, ...draft });
  runtimes.set(id, { store, path });
  if (remote) store.setState({ cwd });
  subscribeRuntime(store);
  if (spare && path) {
    const restoring = store.getState().connect(cwd, undefined, path, !remote ? recallTranscript(path) : undefined);
    selectRuntime(id, true, placement);
    await restoring;
  } else {
    selectRuntime(id, true, placement);
    if (!spare) await store.getState().connect(cwd);
    else if (!spare.ready) await spare.connecting;
  }
  if (!remote && activeRuntime === store && store.getState().status === "ready") prewarmRuntime(cwd, preferences);
  return store;
}


export function runtimeStore(id: number): RuntimeStore | undefined {
  return runtimes.get(id)?.store;
}

export function runtimeTitle(state: AppState): string {
  return displayTitle(state);
}

const FULL_STAGE_NOTICE = `Split view holds up to ${MAX_STAGE_PANES} panes. Close one before opening another.`;

export function openRuntimeBeside(id: number): boolean {
  const entry = runtimes.get(id);
  if (!entry) return false;
  const panes = useStageStore.getState().panes;
  if (!panes.includes(id) && !stageCanAdd(panes)) {
    activeRuntime.getState().notify("info", FULL_STAGE_NOTICE);
    return false;
  }
  if (id === activeRuntime.getState().activeRuntimeId && panes.length === 0) return false;
  selectRuntime(id, false, "beside");
  return true;
}

export function closeStagePane(id: number) {
  const panes = useStageStore.getState().panes;
  if (!panes.includes(id)) return;
  const index = panes.indexOf(id);
  const remaining = panes.filter((pane) => pane !== id);
  useStageStore.getState().drop(id);
  if (activeRuntime.getState().activeRuntimeId !== id) return;
  const next = remaining[Math.min(index, remaining.length - 1)];
  if (next !== undefined) selectRuntime(next);
}

export interface StageSessionTarget {
  path?: string;
  cwd?: string;
  remote?: RemoteHost;
}

export async function openSessionBeside(target: StageSessionTarget): Promise<void> {
  const existing = target.path ? findRuntimeBySession(target.path, target.remote) : undefined;
  if (existing) {
    openRuntimeBeside(existing.store.getState().activeRuntimeId);
    return;
  }
  if (!stageCanAdd(useStageStore.getState().panes)) {
    activeRuntime.getState().notify("info", FULL_STAGE_NOTICE);
    return;
  }
  const current = activeRuntime.getState();
  const cwd = target.cwd ?? (sameHost(current.remote, target.remote) ? current.cwd : undefined);
  if (!cwd) return;
  await openRuntime(cwd, target.path, undefined, target.remote, "beside");
}

export async function openWorkspaceBeside(ref: WorkspaceRef): Promise<void> {
  const record = workspaceRecord(ref);
  const path = record?.lastSession;
  if (path) {
    const existing = findRuntimeBySession(path, ref.remote);
    const id = existing?.store.getState().activeRuntimeId;
    if (id !== undefined && id !== activeRuntime.getState().activeRuntimeId) {
      openRuntimeBeside(id);
      return;
    }
    if (!existing) {
      await openSessionBeside({ cwd: ref.cwd, remote: ref.remote, path });
      return;
    }
  }
  await openSessionBeside({ cwd: ref.cwd, remote: ref.remote });
}

/* --------------------------------------------------------------- utilities */

export function sessionTitle(session: RpcSessionState | undefined, fallback = "Untitled session"): string {
  if (!session) return fallback;
  const title = stripPrivateUse(session.sessionName || session.sessionTitle || "");
  if (title) return title;
  return fallback;
}

export function activeTodos(phases: TodoPhase[] | undefined): { total: number; open: number; inProgress: number; completed: number } {
  const tasks = (phases ?? []).flatMap((phase) => phase.tasks ?? []);
  return {
    total: tasks.length,
    open: tasks.filter((task) => task.status === "pending").length,
    inProgress: tasks.filter((task) => task.status === "in_progress").length,
    completed: tasks.filter((task) => task.status === "completed").length,
  };
}
