import type { RemoteHost, SessionCursor, SessionSummary } from "./types";

export interface RemoteHistoryPage {
  sessions: SessionSummary[];
  nextCursor?: SessionCursor;
}

const LIMIT = 12;
const pages = new Map<string, RemoteHistoryPage>();

export function remoteHistoryKey(remote: RemoteHost | undefined, cwd: string | undefined, query: string): string {
  if (!remote || !cwd) return "";
  return JSON.stringify([remote.destination, remote.binary ?? "", cwd, query.trim()]);
}

export function cachedRemoteHistory(remote: RemoteHost | undefined, cwd: string | undefined, query: string): RemoteHistoryPage | undefined {
  const key = remoteHistoryKey(remote, cwd, query);
  const page = key ? pages.get(key) : undefined;
  if (!key || !page) return undefined;
  pages.delete(key);
  pages.set(key, page);
  return page;
}

export function rememberRemoteHistory(remote: RemoteHost | undefined, cwd: string | undefined, query: string, page: RemoteHistoryPage): void {
  const key = remoteHistoryKey(remote, cwd, query);
  if (!key) return;
  pages.delete(key);
  pages.set(key, { sessions: page.sessions.slice(), ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) });
  while (pages.size > LIMIT) {
    const oldest = pages.keys().next().value;
    if (oldest === undefined) break;
    pages.delete(oldest);
  }
}

export function clearRemoteHistoryCache(): void {
  pages.clear();
}