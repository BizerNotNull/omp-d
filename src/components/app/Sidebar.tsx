import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { CircleAlert, Columns2, LoaderCircle, MessageSquarePlus, Pencil, Pin } from "lucide-react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { cn } from "@/lib/utils";
import { openRuntimeBeside, openSessionBeside, useAppStore } from "@/lib/omp/store";
import { sessionPathKey, useSessionNavigation } from "@/lib/omp/navigation";
import { MAX_STAGE_PANES, useStageStore } from "@/lib/omp/stage";
import { normalizePinKey, pinKeyFor, rememberWorkspaceSessions, sameHost } from "@/lib/omp/workspaces";
import { stripPrivateUse } from "@/lib/omp/format";
import { WorktreeSelector } from "./WorktreeSelector";
import { ResizablePanel, type CollapseState } from "./ResizablePanel";
import { ProjectSelector } from "./ProjectSelector";
import { useRemoteSessionHistory } from "./useRemoteSessionHistory";

const ROW_HEIGHT = 36;

export function Sidebar({ searchRef, onOpenRemote, collapse }: { searchRef: Ref<HTMLInputElement>; onOpenRemote: () => void; collapse: CollapseState }) {
  const cwd = useAppStore((state) => state.cwd);
  const remote = useAppStore((state) => state.remote);
  const status = useAppStore((state) => state.status);
  const hydrating = useAppStore((state) => state.hydrating);
  const switching = useAppStore((state) => state.switching);
  const branching = useAppStore((state) => state.branching);
  const session = useAppStore((state) => state.session);
  const activeRuntimeId = useAppStore((state) => state.activeRuntimeId);
  const newSession = useAppStore((state) => state.newSession);
  const switchSession = useAppStore((state) => state.switchSession);
  const renameSession = useAppStore((state) => state.renameSession);
  const regenerateTitle = useAppStore((state) => state.regenerateTitle);
  const selectRuntime = useAppStore((state) => state.selectRuntime);
  const openSessions = useAppStore((state) => state.openSessions);
  const scope = useSessionNavigation((state) => state.worktreeScope);
  const projectQuery = useSessionNavigation((state) => state.query);
  const remoteHistory = useRemoteSessionHistory(remote, cwd, status === "ready" && !hydrating);
  const query = remote ? remoteHistory.query : projectQuery;
  const listing = useAppStore((state) => state.sessionListing);
  const localLoading = useAppStore((state) => state.sessionsLoading);
  const replacingSessions = useSessionNavigation((state) => state.replacingSessions);
  const localLoadingMore = useSessionNavigation((state) => state.loadingMore);
  const localError = useSessionNavigation((state) => state.error);
  const loading = remote ? remoteHistory.loading : localLoading;
  const loadingMore = remote ? remoteHistory.page?.loadingMore : localLoadingMore;
  const error = remote ? remoteHistory.page?.error : localError;
  const remotePage = remoteHistory.page;
  const hasMore = remote ? Boolean(remotePage?.nextCursor) : Boolean(listing?.nextCursor);
  const pins = useSessionNavigation((state) => state.pinnedSessions);
  const setQuery = useSessionNavigation((state) => state.setQuery);
  const selectWorktree = useSessionNavigation((state) => state.selectWorktree);
  const togglePin = useSessionNavigation((state) => state.toggleSessionPin);
  const loadMore = useSessionNavigation((state) => state.loadMore);
  const refresh = useSessionNavigation((state) => state.refresh);
  const rememberScroll = useSessionNavigation((state) => state.rememberScroll);
  const repositoryCwd = useSessionNavigation((state) => state.repositoryCwd);
  const switchingProject = useSessionNavigation((state) => state.switchingProject);
  const switchingWorktree = useSessionNavigation((state) => state.switchingWorktree);
  const switchingWorkspace = Boolean(switchingProject || switchingWorktree);
  const replacing = !remote && (Boolean(switchingProject && !switchingWorktree) || replacingSessions);
  const conversationPending = switchingWorkspace || hydrating || switching || branching;
  const panes = useStageStore((state) => state.panes);
  const stageFull = panes.length >= MAX_STAGE_PANES;
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoration = useRef({ key: "", top: 0, pending: true });
  const emptyComposer = useRef<number | undefined>(undefined);
  const [viewport, setViewport] = useState({ top: 0, height: 600 });
  const [renameDraft, setRenameDraft] = useState<{ runtimeId: number; value: string }>();
  const activeRename = renameDraft?.runtimeId === activeRuntimeId ? renameDraft : undefined;
  const project = (remote ? cwd : repositoryCwd ?? cwd) ?? "";
  // Keep the saved scroll position from the former Recent view.
  const scrollKey = remote ? JSON.stringify([remoteHistory.scope, query]) : JSON.stringify([sessionPathKey(project), "recent", scope, query]);
  const pinnedKeys = useMemo(() => new Set(pins.map(normalizePinKey)), [pins]);
  const rows = useMemo(() => {
    if (replacing) return [];
    if (remote) {
      const open = new Map(openSessions.filter((entry) =>
        entry.remote?.destination === remote.destination && entry.remote.binary === remote.binary && entry.cwd
      ).map((entry) => [entry.path ?? `runtime:${entry.id}`, entry]));
      const result = (remotePage?.sessions ?? []).map((item) => {
        const runtime = open.get(item.path);
        open.delete(item.path);
        return {
          key: item.path, path: item.path, cwd: item.cwd, runtime,
          title: runtime && runtime.title !== "Untitled session" ? runtime.title : stripPrivateUse(item.title || item.preview || "Untitled session"),
          modifiedMs: Math.max(item.modifiedMs, runtime?.modifiedMs ?? 0),
        };
      });
      const needle = query.trim().toLowerCase();
      for (const [key, runtime] of open) {
        if (!runtime.cwd || runtime.cwd !== cwd || (needle && !`${runtime.title} ${runtime.sessionId ?? ""}`.toLowerCase().includes(needle))) continue;
        result.push({ key, path: runtime.path ?? "", cwd: runtime.cwd, title: runtime.title, modifiedMs: runtime.modifiedMs, runtime });
      }
      return result.sort((a, b) => b.modifiedMs - a.modifiedMs || a.key.localeCompare(b.key));
    }
    const directories = listing?.directories ?? [];
    const directoryKeys = new Set(directories.map((item) => sessionPathKey(item.cwd)));
    const saved = new Map((listing?.sessions ?? []).map((item) => [sessionPathKey(item.path), item]));
    const result = [...saved.values()].map((item) => ({
      key: sessionPathKey(item.path), path: item.path, cwd: item.cwd,
      title: stripPrivateUse(item.title || item.preview || "Untitled session"),
      modifiedMs: item.modifiedMs,
      runtime: openSessions.find((entry) => !entry.remote && sessionPathKey(entry.path) === sessionPathKey(item.path)),
    }));
    for (const runtime of openSessions) {
      if (!runtime.cwd || runtime.remote) continue;
      if (!directoryKeys.has(sessionPathKey(runtime.cwd)) && sessionPathKey(runtime.cwd) !== sessionPathKey(cwd)) continue;
      const existing = result.find((item) => item.runtime?.id === runtime.id);
      if (existing) {
        existing.title = runtime.title === "Untitled session" ? existing.title : runtime.title;
        existing.modifiedMs = Math.max(existing.modifiedMs, runtime.modifiedMs);
      } else {
        result.push({ key: runtime.path ? sessionPathKey(runtime.path) : `runtime:${runtime.id}`, path: runtime.path ?? "", cwd: runtime.cwd, title: runtime.title, modifiedMs: runtime.modifiedMs, runtime });
      }
    }
    return result.filter((item) => {
      if (!query && scope !== "all" && sessionPathKey(item.cwd) !== sessionPathKey(scope)) return false;
      if (query && !saved.has(sessionPathKey(item.path))) {
        const directory = directories.find((entry) => sessionPathKey(entry.cwd) === sessionPathKey(item.cwd));
        if (!`${item.title} ${item.cwd} ${directory?.branch ?? ""}`.toLowerCase().includes(query.toLowerCase())) return false;
      }
      return true;
    }).sort((a, b) => b.modifiedMs - a.modifiedMs || a.key.localeCompare(b.key));
  }, [replacing, listing, openSessions, cwd, scope, query, remote, remotePage]);

  const otherSessions = useMemo(() => {
    const directoryKeys = new Set((listing?.directories ?? []).map((item) => sessionPathKey(item.cwd)));
    directoryKeys.add(sessionPathKey(cwd));
    directoryKeys.add(sessionPathKey(project));
    return openSessions.filter((entry) => {
      if (!entry.cwd) return false;
      if (entry.remote) return !(remote && sameHost(entry.remote, remote) && entry.cwd === cwd);
      if (remote) return true;
      return !directoryKeys.has(sessionPathKey(entry.cwd));
    }).sort((a, b) => Number(b.dialogs > 0) - Number(a.dialogs > 0)
      || Number(b.busy) - Number(a.busy) || b.modifiedMs - a.modifiedMs || a.id - b.id);
  }, [openSessions, listing?.directories, cwd, project, remote]);

  useEffect(() => {
    if (!remote && !query && scope === "all" && listing) rememberWorkspaceSessions({ cwd: listing.repositoryCwd }, listing.sessions);
  }, [remote, query, scope, listing]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (restoration.current.key !== scrollKey || replacing) {
      restoration.current = { key: scrollKey, top: useSessionNavigation.getState().scrollPositionByScope[scrollKey] ?? 0, pending: true };
    }
    if (replacing) return;
    const wasEmpty = emptyComposer.current === activeRuntimeId;
    const visible = openSessions.some((entry) => entry.id === activeRuntimeId);
    emptyComposer.current = visible ? undefined : activeRuntimeId;
    if (wasEmpty && visible && rows[0]?.runtime?.id === activeRuntimeId && !query) {
      restoration.current = { key: scrollKey, top: 0, pending: false };
      element.scrollTop = 0;
      setViewport({ top: 0, height: element.clientHeight });
      return;
    }
    const restore = restoration.current;
    if (!restore.pending) return;
    element.scrollTop = restore.top;
    setViewport({ top: element.scrollTop, height: element.clientHeight });
    const reached = restore.top <= element.scrollHeight - element.clientHeight;
    const hasMore = remote ? Boolean(remotePage?.nextCursor) : Boolean(listing?.nextCursor);
    if ((!loading && (remote || listing)) && (reached || !hasMore)) restore.pending = false;
  }, [scrollKey, rows, loading, replacing, listing, remote, activeRuntimeId, openSessions, query, remotePage?.nextCursor]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewport({ top: element.scrollTop, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!replacing && !loading && !error && listing?.nextCursor && viewport.top + viewport.height >= rows.length * ROW_HEIGHT - ROW_HEIGHT * 5) void loadMore();
  }, [replacing, loading, error, listing?.nextCursor, viewport, rows.length, loadMore]);

  const start = Math.max(0, Math.floor(viewport.top / ROW_HEIGHT) - 4);
  const end = Math.min(rows.length, Math.ceil((viewport.top + viewport.height) / ROW_HEIGHT) + 4);
  const listLabel = remote ? "SSH sessions" : query ? "Search results" : "Recent sessions";

  return (
    <ResizablePanel panel="sessions" collapse={collapse} label="Project and session navigation" className="relative flex min-w-0 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
      <div className="shrink-0 space-y-3 border-b border-sidebar-border px-3 pt-4 pb-3">
        <ProjectSelector onOpenRemote={onOpenRemote} />
        <p className="truncate px-1 text-[10px] text-muted-foreground" title={switchingProject ?? project}>{switchingProject ?? (project || "Open a folder to get started")}</p>
        {!remote && <div className="space-y-1.5">
          <WorktreeSelector value={scope} onSelect={(value) => void selectWorktree(value)} />
          {query && scope !== "all" && <p className="px-1 text-[10px] text-muted-foreground">Searching all project Worktrees</p>}
        </div>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 px-3 pt-3 pb-2">
        <SearchInput ref={searchRef} className="flex-1" aria-label={remote ? "Search SSH sessions" : "Search project sessions"} placeholder={remote ? "Search SSH sessions…" : "Search project sessions…"} value={query}
          maxLength={remote ? 200 : undefined}
          onChange={(event) => remote ? remoteHistory.setQuery(event.target.value) : setQuery(event.target.value)}
          clear={query ? { label: "Clear session search", onClick: () => remote ? remoteHistory.setQuery("") : setQuery("") } : undefined} />
        <Button type="button" variant="ghost" size="icon" aria-label="New Session" title="New Session" disabled={!cwd || conversationPending} onClick={() => void newSession()}><MessageSquarePlus aria-hidden="true" strokeWidth={1.5} /></Button>
      </div>
      {otherSessions.length > 0 && <div className="shrink-0 border-t border-sidebar-border/70 px-2 py-1.5">
        <div className="px-1 pb-1 text-[10px] text-muted-foreground">Other workspaces</div>
        <div className="max-h-32 space-y-0.5 overflow-y-auto overscroll-contain">
          {otherSessions.map((entry) => {
            const inPane = panes.includes(entry.id);
            const splitDisabled = conversationPending || (stageFull && !inPane);
            return <div key={entry.id} className="group flex min-w-0 items-center gap-0.5 rounded-md pr-1 hover:bg-sidebar-accent/60">
              <button type="button" disabled={conversationPending} title={`${entry.title}\n${entry.remote ? `${entry.remote.destination}:` : ""}${entry.cwd}`} onClick={() => selectRuntime(entry.id)}
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
                {entry.dialogs > 0 ? <CircleAlert aria-label="Needs input" className="size-3 shrink-0 text-amber-500" />
                  : entry.busy ? <LoaderCircle aria-label="Agent running" className="size-3 shrink-0 animate-spin text-emerald-500 motion-reduce:animate-none" />
                  : <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[11px]">{entry.title}</span>
                  <span className="block truncate text-[10px] text-muted-foreground">{entry.remote?.destination ?? "Local"} · {entry.cwd}</span>
                </span>
              </button>
              <button type="button" disabled={splitDisabled} aria-label={`Open ${entry.title} beside`}
                title={splitDisabled ? "Close a pane before opening another" : "Open beside (split view)"}
                onClick={() => openRuntimeBeside(entry.id)}
                className={cn("shrink-0 rounded p-1.5 text-muted-foreground hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50", inPane ? "text-foreground" : "opacity-0 group-hover:opacity-100")}>
                <Columns2 aria-hidden="true" className="size-3" />
              </button>
            </div>;
          })}
        </div>
      </div>}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 [overflow-anchor:none]" onScroll={(event) => {
        const element = event.currentTarget;
        setViewport({ top: element.scrollTop, height: element.clientHeight });
        if (!replacing && !restoration.current.pending) rememberScroll(scrollKey, element.scrollTop);
      }} onWheel={() => { if (!replacing) restoration.current.pending = false; }}>
        <div role="list" aria-label={listLabel} style={{ height: rows.length * ROW_HEIGHT, position: "relative" }}>
          {rows.slice(start, end).map((item, offset) => {
            const current = item.runtime ? item.runtime.id === activeRuntimeId
              : remote ? item.path === session?.sessionFile : sessionPathKey(item.path) === sessionPathKey(session?.sessionFile);
            const pinKey = item.path ? pinKeyFor(remote, item.path) : "";
            const pinned = Boolean(pinKey && pinnedKeys.has(pinKey));
            const inPane = Boolean(item.runtime && panes.includes(item.runtime.id));
            const splitDisabled = conversationPending || (stageFull && !inPane);
            const openBeside = () => {
              if (item.runtime) openRuntimeBeside(item.runtime.id);
              else if (item.path) void openSessionBeside({ path: item.path, cwd: item.cwd, ...(remote ? { remote } : {}) });
            };
            return <div role="listitem" key={item.key} style={{ position: "absolute", top: (start + offset) * ROW_HEIGHT, height: ROW_HEIGHT, left: 0, right: 0 }} className="pb-1">
              <ContextMenu.Root>
              <ContextMenu.Trigger className={cn("group flex h-full min-w-0 items-center rounded-lg", current ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60")}>
                <button type="button" disabled={conversationPending} aria-current={current ? "page" : undefined} className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title={`${item.title}\n${remote ? `${remote.destination}:` : ""}${item.cwd}`} onClick={(event) => {
                  // A refresh can move a different row under the pointer between clicks.
                  if (event.detail > 1 || current) return;
                  if (item.runtime) selectRuntime(item.runtime.id);
                  else void switchSession(item.path, item.cwd);
                }}>
                  {item.runtime?.dialogs ? (
                    <CircleAlert aria-label="Needs input" className="size-3 shrink-0 text-amber-500" />
                  ) : item.runtime?.busy ? (
                    <LoaderCircle aria-label="Agent running" className="size-3 shrink-0 animate-spin text-emerald-500 motion-reduce:animate-none" />
                  ) : (
                    <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", current ? "bg-emerald-500" : "bg-muted-foreground/40")} />
                  )}
                  <span className={cn("min-w-0 truncate text-[12px]", current && "font-medium")}>{item.title}</span>
                </button>
                {current && !conversationPending && status === "ready" && (
                  <button type="button" aria-label={`Rename session: ${item.title}`} title="Rename session"
                    onClick={() => setRenameDraft({ runtimeId: activeRuntimeId, value: session?.sessionName ?? session?.sessionTitle ?? "" })}
                    className="mr-1 shrink-0 rounded p-1.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring">
                    <Pencil aria-hidden="true" className="size-3" />
                  </button>
                )}
                {!current && <button type="button" disabled={splitDisabled} aria-label={`Open ${item.title} beside`}
                  title={splitDisabled ? "Close a pane before opening another" : "Open beside (split view)"} onClick={openBeside}
                  className={cn("mr-0.5 shrink-0 rounded p-1.5 text-muted-foreground hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50", inPane ? "text-foreground" : "opacity-0 group-hover:opacity-100")}>
                  <Columns2 aria-hidden="true" className="size-3" />
                </button>}
                {item.path && <button type="button" aria-label={`${pinned ? "Unpin" : "Pin"} session ${item.title}`} aria-pressed={pinned} onClick={() => togglePin(pinKey)} className={cn("mr-1.5 shrink-0 rounded p-1.5 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring", !pinned && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}><Pin aria-hidden="true" className={cn("size-3", pinned && "fill-current")} /></button>}
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Positioner className="z-50 outline-none">
                  <ContextMenu.Popup aria-label="Session actions" className="min-w-40 rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none">
                    <DropdownMenuItem disabled={current || splitDisabled || (!item.runtime && !item.path)} onClick={openBeside}>
                      Open beside
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={conversationPending || item.runtime?.busy || (item.runtime && item.runtime.status !== "ready")}
                      onClick={() => void regenerateTitle(item.runtime?.id, item.path, item.cwd)}>
                      Regenerate title
                    </DropdownMenuItem>
                  </ContextMenu.Popup>
                </ContextMenu.Positioner>
              </ContextMenu.Portal>
              </ContextMenu.Root>
            </div>;
          })}
        </div>
        {!rows.length && !replacing && !loading && !loadingMore && !error && <p className="px-2 py-8 text-center text-[11px] text-muted-foreground">{query ? "No matching sessions." : "No sessions yet."}</p>}
        {!replacing && error && <div role="alert" className="p-2 text-[11px] text-destructive">{error}<button type="button" className="mt-2 block underline" onClick={() => remote ? remoteHistory.refresh() : void refresh()}>Retry loading sessions</button></div>}
        {(replacing || loadingMore || (remote && loading)) && <p role="status" className="flex items-center justify-center gap-2 p-3 text-[11px] text-muted-foreground"><LoaderCircle aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />{loadingMore ? "Loading older sessions…" : "Loading sessions…"}</p>}
        {!replacing && !loadingMore && !error && hasMore && <button type="button" disabled={loading} onClick={() => void (remote ? remoteHistory.loadMore() : loadMore())} className="w-full p-3 text-[10px] text-muted-foreground hover:text-foreground">Load older sessions</button>}
      </div>
      <div className="shrink-0 border-t border-sidebar-border px-3 py-2.5 text-[10px] text-muted-foreground"><span className={cn("mr-2 inline-block size-1.5 rounded-full", status === "ready" ? "bg-emerald-500" : status === "error" ? "bg-destructive" : "bg-muted-foreground")} />{status === "ready" ? "connected" : status === "starting" ? "starting omp" : status === "error" ? "connection error" : "disconnected"}</div>
      <Dialog open={Boolean(activeRename)} onOpenChange={(open) => { if (!open) setRenameDraft(undefined); }}>
        <DialogContent className="sm:max-w-md">
          <form className="grid gap-4" onSubmit={(event) => {
            event.preventDefault();
            if (!activeRename || !activeRename.value.trim()) return;
            void renameSession(activeRename.value);
            setRenameDraft(undefined);
          }}>
            <DialogHeader>
              <DialogTitle>Rename session</DialogTitle>
            </DialogHeader>
            <Input aria-label="Session title" placeholder="Session title" autoFocus
              value={activeRename?.value ?? ""}
              onChange={(event) => activeRename && setRenameDraft({ ...activeRename, value: event.target.value })} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenameDraft(undefined)}>Cancel</Button>
              <Button type="submit" disabled={!activeRename?.value.trim()}>Save</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </ResizablePanel>
  );
}
