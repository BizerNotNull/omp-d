import type { OpenSession } from "./store";
import type { RemoteHost, SessionSummary } from "./types";
import { machineLabel, sessionPathKey, workspaceFolder, workspaceKey, type WorkspaceRecord, type WorkspaceRef } from "./workspaces";

export interface QuickWorkspace {
  key: string;
  label: string;
  detail: string;
  machine: string;
  pinned: boolean;
  current: boolean;
  ref: WorkspaceRef;
  lastSession?: string;
  busy: number;
  dialogs: number;
}

export interface QuickSession {
  key: string;
  label: string;
  detail: string;
  machine: string;
  cwd: string;
  remote?: RemoteHost;
  path?: string;
  runtimeId?: number;
  busy: boolean;
  dialogs: boolean;
  current: boolean;
  modifiedMs: number;
}

export interface QuickSwitchSource {
  records: WorkspaceRecord[];
  current?: WorkspaceRef;
  activeRuntimeId?: number;
  openSessions: OpenSession[];
  currentSessions: SessionSummary[];
  cached: Array<{ ref: WorkspaceRef; sessions: SessionSummary[] }>;
}

export interface QuickSwitchResult {
  workspaces: QuickWorkspace[];
  sessions: QuickSession[];
}

const SESSION_LIMIT = 100;

function matches(query: string, ...values: Array<string | undefined>): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = values.filter(Boolean).join(" ").toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function buildQuickSwitch(source: QuickSwitchSource, query: string): QuickSwitchResult {
  const currentKey = source.current ? workspaceKey(source.current) : "";
  const records = [...source.records];
  if (source.current && !records.some((record) => record.key === currentKey)) {
    records.unshift({
      key: currentKey, cwd: source.current.cwd,
      ...(source.current.remote ? { remote: source.current.remote } : {}),
      at: 0, pinned: false,
    });
  }
  const activity = new Map<string, { busy: number; dialogs: number }>();
  for (const session of source.openSessions) {
    if (!session.cwd) continue;
    const key = session.remote
      ? workspaceKey({ cwd: session.cwd, remote: session.remote })
      : workspaceKey({ cwd: session.cwd });
    const counts = activity.get(key) ?? { busy: 0, dialogs: 0 };
    counts.busy += session.busy ? 1 : 0;
    counts.dialogs += session.dialogs > 0 ? 1 : 0;
    activity.set(key, counts);
  }
  const workspaces = records
    .map((record): QuickWorkspace => {
      const machine = machineLabel(record.remote);
      const counts = activity.get(record.key);
      return {
        key: record.key,
        label: workspaceFolder(record.cwd),
        detail: record.remote ? `${record.remote.destination}:${record.cwd}` : record.cwd,
        machine,
        pinned: record.pinned,
        current: record.key === currentKey,
        ref: record.remote ? { cwd: record.cwd, remote: record.remote } : { cwd: record.cwd },
        ...(record.lastSession ? { lastSession: record.lastSession } : {}),
        busy: counts?.busy ?? 0,
        dialogs: counts?.dialogs ?? 0,
      };
    })
    .filter((entry) => matches(query, entry.label, entry.detail, entry.machine))
    .sort((a, b) => Number(b.current) - Number(a.current) || Number(b.pinned) - Number(a.pinned) || a.machine.localeCompare(b.machine) || a.label.localeCompare(b.label));

  const sessions: QuickSession[] = [];
  const seen = new Set<string>();
  const openPathKeys = new Set<string>();
  for (const session of source.openSessions) {
    if (!session.cwd) continue;
    const host = session.remote?.destination;
    const machine = machineLabel(session.remote);
    if (session.path) {
      const pathKey = `${host ?? ""}\u0000${session.remote ? session.path : sessionPathKey(session.path)}`;
      openPathKeys.add(pathKey);
    }
    seen.add(`open:${session.id}`);
    sessions.push({
      key: `open:${session.id}`,
      label: session.title || "Untitled session",
      detail: `${machine} · ${session.cwd}`,
      machine, cwd: session.cwd, ...(session.remote ? { remote: session.remote } : {}),
      ...(session.path ? { path: session.path } : {}),
      runtimeId: session.id,
      busy: session.busy,
      dialogs: session.dialogs > 0,
      current: session.id === source.activeRuntimeId,
      modifiedMs: session.modifiedMs,
    });
  }
  const addSaved = (ref: WorkspaceRef, items: SessionSummary[]) => {
    const refKey = workspaceKey(ref);
    const machine = machineLabel(ref.remote);
    for (const item of items) {
      const host = ref.remote?.destination;
      const pathKey = `${host ?? ""}\u0000${ref.remote ? item.path : sessionPathKey(item.path)}`;
      if (openPathKeys.has(pathKey) || seen.has(`${refKey}\u0000${item.path}`)) continue;
      seen.add(`${refKey}\u0000${item.path}`);
      sessions.push({
        key: `${refKey}\u0000${item.path}`,
        label: item.title || item.preview || "Untitled session",
        detail: `${machine} · ${item.cwd || ref.cwd}`,
        machine,
        cwd: item.cwd || ref.cwd,
        ...(ref.remote ? { remote: ref.remote } : {}),
        path: item.path,
        busy: false,
        dialogs: false,
        current: false,
        modifiedMs: item.modifiedMs,
      });
    }
  };
  if (source.current) addSaved(source.current, source.currentSessions);
  for (const entry of source.cached) addSaved(entry.ref, entry.sessions);
  const filtered = sessions
    .filter((entry) => matches(query, entry.label, entry.detail, entry.machine, entry.path))
    .sort((a, b) => Number(b.current) - Number(a.current)
      || Number(b.dialogs) - Number(a.dialogs) || Number(b.busy) - Number(a.busy)
      || b.modifiedMs - a.modifiedMs || a.label.localeCompare(b.label))
    .slice(0, SESSION_LIMIT);

  return { workspaces, sessions: filtered };
}