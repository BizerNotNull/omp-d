import { useEffect, useRef, useState } from "react";
import { useAppStore } from "@/lib/omp/store";
import type { RemoteHost, RemoteSessionPage } from "@/lib/omp/types";
import { cachedRemoteHistory, rememberRemoteHistory } from "@/lib/omp/remote-history";
import { rememberWorkspaceSessions, useWorkspaceRegistry, workspaceKey } from "@/lib/omp/workspaces";

interface LoadedPage extends RemoteSessionPage {
  requestKey: string;
  error?: string;
  loadingMore?: boolean;
}

function scopeKey(remote: RemoteHost | undefined, cwd: string | undefined): string {
  return remote && cwd ? workspaceKey({ cwd, remote }) : "";
}

export function useRemoteSessionHistory(remote: RemoteHost | undefined, cwd: string | undefined, ready: boolean) {
  const scope = scopeKey(remote, cwd);
  const storedQuery = useWorkspaceRegistry((state) => state.records.find((record) => record.key === scope)?.view?.query ?? "");
  const [search, setSearch] = useState({ scope: "", query: "" });
  const query = search.scope === scope ? search.query : storedQuery;
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<LoadedPage>();
  const requestKey = JSON.stringify([scope, query, retry]);
  const cached = scope ? cachedRemoteHistory(remote, cwd, query) : undefined;
  const page = view?.requestKey === requestKey ? view
    : cached ? { ...cached, requestKey } : undefined;
  const epoch = useRef(0);

  useEffect(() => {
    if (!scope || !ready) return;
    const ticket = ++epoch.current;
    const timer = window.setTimeout(async () => {
      const active = useAppStore.getState();
      if (scopeKey(active.remote, active.cwd) !== scope) return;
      try {
        const result = await active.listRemoteSessions(query);
        if (epoch.current !== ticket) return;
        rememberRemoteHistory(remote, cwd, query, result);
        if (remote && cwd) rememberWorkspaceSessions({ cwd, remote }, result.sessions);
        setView({ ...result, requestKey });
      } catch (error) {
        if (epoch.current !== ticket) return;
        const fallback = cachedRemoteHistory(remote, cwd, query);
        setView({ ...(fallback ?? { sessions: [] }), requestKey, error: error instanceof Error ? error.message : String(error) });
      }
    }, query ? 200 : 0);
    return () => { ++epoch.current; window.clearTimeout(timer); };
  }, [scope, ready, requestKey, query]);

  async function loadMore() {
    if (!ready || !page?.nextCursor || page.loadingMore) return;
    const active = useAppStore.getState();
    if (scopeKey(active.remote, active.cwd) !== scope) return;
    const ticket = ++epoch.current;
    setView({ ...page, loadingMore: true, error: undefined });
    try {
      const result = await active.listRemoteSessions(query, page.nextCursor);
      if (epoch.current !== ticket) return;
      const sessions = new Map(page.sessions.map((item) => [item.path, item]));
      for (const item of result.sessions) sessions.set(item.path, item);
      const merged = { sessions: [...sessions.values()], ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}) };
      rememberRemoteHistory(remote, cwd, query, merged);
      if (remote && cwd) rememberWorkspaceSessions({ cwd, remote }, merged.sessions);
      setView({ ...merged, requestKey });
    } catch (error) {
      if (epoch.current === ticket) setView({ ...page, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return {
    scope, page, query, loadMore,
    loading: Boolean(scope && ready && !page),
    setQuery: (value: string) => {
      setSearch({ scope, query: value });
      if (remote && cwd) useWorkspaceRegistry.getState().setView({ cwd, remote }, { query: value });
    },
    refresh: () => setRetry((value) => value + 1),
  };
}