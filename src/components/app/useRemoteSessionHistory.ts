import { useEffect, useRef, useState } from "react";
import { useAppStore } from "@/lib/omp/store";
import type { RemoteHost, RemoteSessionPage } from "@/lib/omp/types";

interface LoadedPage extends RemoteSessionPage {
  requestKey: string;
  error?: string;
  loadingMore?: boolean;
}

function workspaceKey(remote: RemoteHost | undefined, cwd: string | undefined): string {
  return remote && cwd ? JSON.stringify([remote.destination, remote.binary, cwd]) : "";
}

export function useRemoteSessionHistory(remote: RemoteHost | undefined, cwd: string | undefined, ready: boolean) {
  const scope = workspaceKey(remote, cwd);
  const [search, setSearch] = useState({ scope: "", query: "" });
  const query = search.scope === scope ? search.query : "";
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<LoadedPage>();
  const requestKey = JSON.stringify([scope, query, retry]);
  const page = view?.requestKey === requestKey ? view : undefined;
  const epoch = useRef(0);

  useEffect(() => {
    if (!scope || !ready) return;
    const ticket = ++epoch.current;
    const timer = window.setTimeout(async () => {
      const active = useAppStore.getState();
      if (workspaceKey(active.remote, active.cwd) !== scope) return;
      try {
        const result = await active.listRemoteSessions(query);
        if (epoch.current === ticket) setView({ ...result, requestKey });
      } catch (error) {
        if (epoch.current === ticket) setView({ sessions: [], requestKey, error: error instanceof Error ? error.message : String(error) });
      }
    }, query ? 200 : 0);
    return () => { ++epoch.current; window.clearTimeout(timer); };
  }, [scope, ready, requestKey, query]);

  async function loadMore() {
    if (!ready || !page?.nextCursor || page.loadingMore) return;
    const active = useAppStore.getState();
    if (workspaceKey(active.remote, active.cwd) !== scope) return;
    const ticket = ++epoch.current;
    setView({ ...page, loadingMore: true, error: undefined });
    try {
      const result = await active.listRemoteSessions(query, page.nextCursor);
      if (epoch.current !== ticket) return;
      const sessions = new Map(page.sessions.map((item) => [item.path, item]));
      for (const item of result.sessions) sessions.set(item.path, item);
      setView({ ...result, requestKey, sessions: [...sessions.values()] });
    } catch (error) {
      if (epoch.current === ticket) setView({ ...page, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return {
    scope, page, query, loadMore,
    loading: Boolean(scope && ready && !page),
    setQuery: (value: string) => setSearch({ scope, query: value }),
    refresh: () => setRetry((value) => value + 1),
  };
}
