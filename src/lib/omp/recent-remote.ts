import type { RemoteHost } from "./types";

export interface RecentRemote {
  cwd: string;
  remote: RemoteHost;
  at: number;
}

const KEY = "ompd:recentRemote";
const LIMIT = 5;

function valid(item: unknown): item is RecentRemote {
  if (!item || typeof item !== "object") return false;
  const value = item as Record<string, unknown>;
  const host = value.remote as Record<string, unknown> | undefined;
  return typeof value.cwd === "string" && value.cwd.startsWith("/")
    && typeof value.at === "number" && Number.isFinite(value.at)
    && Boolean(host) && typeof host!.destination === "string" && host!.destination.length > 0
    && (host!.binary === undefined || typeof host!.binary === "string");
}

export function loadRecentRemotes(): RecentRemote[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter(valid).slice(0, LIMIT) : [];
  } catch {
    return [];
  }
}

/** Newest first, one row per host, binary and workspace. */
export function rememberRecentRemote(cwd: string, remote: RemoteHost): void {
  const entry = { cwd, remote: { destination: remote.destination, binary: remote.binary }, at: Date.now() };
  const existing = loadRecentRemotes();
  const same = (item: RecentRemote) => item.cwd === cwd
    && item.remote.destination === remote.destination && item.remote.binary === remote.binary;
  // Summaries publish often; keep the newest row without rewriting storage.
  if (existing[0] && same(existing[0])) return;
  localStorage.setItem(KEY, JSON.stringify([entry, ...existing.filter((item) => !same(item))].slice(0, LIMIT)));
}
