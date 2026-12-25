import { create } from "zustand";
import type { RemoteHost, SessionSummary } from "./types";

/** Windows paths are case insensitive; Unix paths are not. */
export function sessionPathKey(path: string | undefined): string {
  if (!path) return "";
  let normalized = path.replace(/\\/g, "/");
  // omp can report verbatim Windows paths; native listings use ordinary paths.
  if (normalized.startsWith("//?/")) {
    const unprefixed = normalized.slice(4);
    if (/^[a-z]:\//i.test(unprefixed)) normalized = unprefixed;
    else if (/^unc\//i.test(unprefixed)) normalized = `//${unprefixed.slice(4)}`;
  }
  normalized = normalized.replace(/\/+$/, "") || "/";
  return /^[a-z]:/i.test(normalized) || normalized.startsWith("//") ? normalized.toLowerCase() : normalized;
}

export interface WorkspaceRef {
  cwd: string;
  remote?: RemoteHost;
}

export interface WorkspaceView {
  query?: string;
  scroll?: number;
  worktreeScope?: string;
}

export interface WorkspaceRecord extends WorkspaceRef {
  key: string;
  at: number;
  pinned: boolean;
  lastSession?: string;
  view?: WorkspaceView;
}

export function sameHost(left?: RemoteHost, right?: RemoteHost): boolean {
  return left?.destination === right?.destination && (left?.binary ?? "") === (right?.binary ?? "");
}

export function workspaceKey(ref: WorkspaceRef): string {
  return ref.remote
    ? `ssh:${JSON.stringify([ref.remote.destination, ref.remote.binary ?? "", ref.cwd])}`
    : `local:${sessionPathKey(ref.cwd) || ref.cwd}`;
}

export function workspaceMachineKey(ref: WorkspaceRef): string {
  return ref.remote
    ? `ssh:${JSON.stringify([ref.remote.destination, ref.remote.binary ?? ""])}`
    : "local";
}

export function machineLabel(remote?: RemoteHost): string {
  if (!remote) return "Local";
  return remote.binary ? `${remote.destination} (${remote.binary})` : remote.destination;
}

export function workspaceFolder(cwd: string): string {
  return cwd.replace(/\\/g, "/").split("/").filter(Boolean).pop() || cwd;
}

/** Session pins stay normalized local paths, with an explicit host prefix over SSH. */
export function pinKeyFor(remote: RemoteHost | undefined, path: string): string {
  return remote
    ? `ssh:${JSON.stringify([remote.destination, remote.binary ?? "", path])}`
    : sessionPathKey(path);
}

export function normalizePinKey(key: string): string {
  return key.startsWith("ssh:") ? key : sessionPathKey(key);
}

const STORAGE_KEY = "ompd:workspaces";
const LEGACY_REMOTE_KEY = "ompd:recentRemote";
const LEGACY_NAVIGATION_KEY = "ompd:sessionNavigation";
const LIMIT = 60;

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function validRemote(value: unknown): RemoteHost | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const host = value as Record<string, unknown>;
  if (typeof host.destination !== "string" || !host.destination) return undefined;
  if (host.binary !== undefined && typeof host.binary !== "string") return undefined;
  return { destination: host.destination, binary: host.binary as string | undefined };
}

function validRecord(value: unknown): WorkspaceRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  if (typeof item.cwd !== "string" || !item.cwd) return undefined;
  const remote = item.remote === undefined ? undefined : validRemote(item.remote);
  if (item.remote !== undefined && !remote) return undefined;
  if (remote && !item.cwd.startsWith("/")) return undefined;
  if (typeof item.at !== "number" || !Number.isFinite(item.at)) return undefined;
  const viewValue = item.view && typeof item.view === "object" && !Array.isArray(item.view)
    ? item.view as Record<string, unknown> : undefined;
  const view: WorkspaceView | undefined = viewValue && {
    ...(typeof viewValue.query === "string" ? { query: viewValue.query } : {}),
    ...(typeof viewValue.scroll === "number" && Number.isFinite(viewValue.scroll) ? { scroll: viewValue.scroll } : {}),
    ...(typeof viewValue.worktreeScope === "string" ? { worktreeScope: viewValue.worktreeScope } : {}),
  };
  const ref: WorkspaceRef = remote ? { cwd: item.cwd, remote } : { cwd: item.cwd };
  return {
    key: workspaceKey(ref), cwd: ref.cwd, ...(remote ? { remote } : {}),
    at: item.at, pinned: item.pinned === true,
    ...(typeof item.lastSession === "string" && item.lastSession ? { lastSession: item.lastSession } : {}),
    ...(view && Object.keys(view).length ? { view } : {}),
  };
}

function sorted(records: WorkspaceRecord[]): WorkspaceRecord[] {
  return [...records].sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

function bounded(records: WorkspaceRecord[]): WorkspaceRecord[] {
  const ordered = sorted(records);
  const pinned = ordered.filter((record) => record.pinned);
  const recent = ordered.filter((record) => !record.pinned).slice(0, LIMIT);
  return sorted([...pinned, ...recent]);
}

function migrateLegacy(now: number): WorkspaceRecord[] {
  const records: WorkspaceRecord[] = [];
  const navigation = readJson(LEGACY_NAVIGATION_KEY);
  if (navigation && typeof navigation === "object" && !Array.isArray(navigation)) {
    const projects = (navigation as Record<string, unknown>).recentProjects;
    if (Array.isArray(projects)) {
      projects.forEach((cwd, index) => {
        if (typeof cwd !== "string" || !cwd) return;
        records.push(validRecord({ cwd, at: now - index * 1000, pinned: false })!);
      });
    }
  }
  const remotes = readJson(LEGACY_REMOTE_KEY);
  if (Array.isArray(remotes)) {
    for (const entry of remotes) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry as Record<string, unknown>;
      const record = validRecord({ cwd: item.cwd, remote: item.remote, at: item.at, pinned: false });
      if (record) records.push(record);
    }
  }
  const seen = new Set<string>();
  return bounded(records.filter((record) => {
    if (seen.has(record.key)) return false;
    seen.add(record.key);
    return true;
  }));
}

function loadRecords(): WorkspaceRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return migrateLegacy(Date.now());
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const records: WorkspaceRecord[] = [];
    for (const value of parsed) {
      const record = validRecord(value);
      if (!record || seen.has(record.key)) continue;
      seen.add(record.key);
      records.push(record);
    }
    return bounded(records);
  } catch {
    return [];
  }
}

export interface WorkspaceRegistryState {
  records: WorkspaceRecord[];
  ensure: (ref: WorkspaceRef) => void;
  touch: (ref: WorkspaceRef, patch?: { lastSession?: string; view?: WorkspaceView }) => void;
  rememberSession: (ref: WorkspaceRef, path?: string) => void;
  togglePin: (ref: WorkspaceRef) => void;
  setView: (ref: WorkspaceRef, patch: WorkspaceView) => void;
  remove: (key: string) => void;
}

function mergeView(previous: WorkspaceView | undefined, patch: WorkspaceView): WorkspaceView | undefined {
  const merged: WorkspaceView = { ...previous, ...patch };
  const cleaned: WorkspaceView = {};
  if (typeof merged.query === "string" && merged.query) cleaned.query = merged.query;
  if (typeof merged.scroll === "number" && Number.isFinite(merged.scroll)) cleaned.scroll = merged.scroll;
  if (typeof merged.worktreeScope === "string" && merged.worktreeScope) cleaned.worktreeScope = merged.worktreeScope;
  return Object.keys(cleaned).length ? cleaned : undefined;
}

function createRecord(ref: WorkspaceRef, at: number, patch?: { lastSession?: string; view?: WorkspaceView; pinned?: boolean }): WorkspaceRecord {
  const view = mergeView(undefined, patch?.view ?? {});
  return {
    key: workspaceKey(ref), cwd: ref.cwd, ...(ref.remote ? { remote: ref.remote } : {}),
    at, pinned: patch?.pinned === true,
    ...(patch?.lastSession ? { lastSession: patch.lastSession } : {}),
    ...(view ? { view } : {}),
  };
}

export const useWorkspaceRegistry = create<WorkspaceRegistryState>()((set) => ({
  records: loadRecords(),
  ensure: (ref) => {
    if (!ref.cwd) return;
    const key = workspaceKey(ref);
    set((state) => {
      if (state.records.some((record) => record.key === key)) return state;
      return { records: bounded([createRecord(ref, Date.now()), ...state.records]) };
    });
  },
  touch: (ref, patch) => {
    if (!ref.cwd) return;
    const key = workspaceKey(ref);
    set((state) => {
      const previous = state.records.find((record) => record.key === key);
      const view = patch?.view ? mergeView(previous?.view, patch.view) : previous?.view;
      const record: WorkspaceRecord = previous
        ? {
            ...previous, cwd: ref.cwd, ...(ref.remote ? { remote: ref.remote } : { remote: undefined }),
            at: Date.now(),
            ...(patch?.lastSession ? { lastSession: patch.lastSession } : {}),
            ...(view ? { view } : { view: undefined }),
          }
        : createRecord(ref, Date.now(), patch);
      return { records: bounded([record, ...state.records.filter((item) => item.key !== key)]) };
    });
  },
  rememberSession: (ref, path) => {
    if (!ref.cwd || !path) return;
    const key = workspaceKey(ref);
    set((state) => {
      const previous = state.records.find((record) => record.key === key);
      if (previous?.lastSession === path) return state;
      const record: WorkspaceRecord = previous
        ? { ...previous, lastSession: path }
        : createRecord(ref, Date.now(), { lastSession: path });
      return { records: bounded([record, ...state.records.filter((item) => item.key !== key)]) };
    });
  },
  togglePin: (ref) => {
    if (!ref.cwd) return;
    const key = workspaceKey(ref);
    set((state) => {
      const previous = state.records.find((record) => record.key === key);
      const record: WorkspaceRecord = previous
        ? { ...previous, pinned: !previous.pinned }
        : createRecord(ref, Date.now(), { pinned: true });
      return { records: bounded([record, ...state.records.filter((item) => item.key !== key)]) };
    });
  },
  setView: (ref, patch) => {
    if (!ref.cwd) return;
    const key = workspaceKey(ref);
    set((state) => {
      const previous = state.records.find((record) => record.key === key);
      const view = mergeView(previous?.view, patch);
      if (previous && JSON.stringify(previous.view) === JSON.stringify(view)) return state;
      const record: WorkspaceRecord = previous
        ? { ...previous, view }
        : createRecord(ref, Date.now(), { view });
      return { records: bounded([record, ...state.records.filter((item) => item.key !== key)]) };
    });
  },
  remove: (key) => set((state) => ({ records: state.records.filter((record) => record.key !== key) })),
}));

let serialized = "";
useWorkspaceRegistry.subscribe((state) => {
  const next = JSON.stringify(state.records);
  if (next === serialized) return;
  serialized = next;
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* The switcher still works without storage. */ }
});

export function workspaceRecord(ref: WorkspaceRef | undefined): WorkspaceRecord | undefined {
  if (!ref?.cwd) return undefined;
  const key = workspaceKey(ref);
  return useWorkspaceRegistry.getState().records.find((record) => record.key === key);
}

export interface WorkspaceMachineGroup {
  key: string;
  label: string;
  local: boolean;
  records: WorkspaceRecord[];
}

export function workspaceMachineGroups(records: WorkspaceRecord[]): WorkspaceMachineGroup[] {
  const groups = new Map<string, WorkspaceMachineGroup>();
  for (const record of records) {
    const key = workspaceMachineKey(record);
    let group = groups.get(key);
    if (!group) {
      group = { key, label: machineLabel(record.remote), local: !record.remote, records: [] };
      groups.set(key, group);
    }
    group.records.push(record);
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      records: [...group.records].sort((a, b) =>
        Number(b.pinned) - Number(a.pinned) || b.at - a.at || a.cwd.localeCompare(b.cwd)),
    }))
    .sort((a, b) => Number(b.local) - Number(a.local) || a.label.localeCompare(b.label));
}

export function matchesWorkspace(record: WorkspaceRecord, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = `${machineLabel(record.remote)} ${record.cwd} ${workspaceFolder(record.cwd)} ${record.remote?.binary ?? ""}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

const SESSION_CACHE_LIMIT = 16;
const sessionCache = new Map<string, SessionSummary[]>();

/** In-memory summaries for workspaces loaded in this renderer; used by quick switch. */
export function rememberWorkspaceSessions(ref: WorkspaceRef, sessions: SessionSummary[]): void {
  if (!ref.cwd) return;
  const key = workspaceKey(ref);
  sessionCache.delete(key);
  sessionCache.set(key, sessions.map((session) => ({ ...session })));
  while (sessionCache.size > SESSION_CACHE_LIMIT) {
    const oldest = sessionCache.keys().next().value;
    if (oldest === undefined) break;
    sessionCache.delete(oldest);
  }
}

export function cachedWorkspaceSessions(ref: WorkspaceRef): SessionSummary[] {
  if (!ref.cwd) return [];
  return sessionCache.get(workspaceKey(ref)) ?? [];
}

export function clearWorkspaceSessionCache(): void {
  sessionCache.clear();
}