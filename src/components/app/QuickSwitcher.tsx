import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, CircleAlert, FolderOpen, LoaderCircle, MessageSquare, Search, Server } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { openRuntimeBeside, openSessionBeside, openWorkspaceBeside, useAppStore } from "@/lib/omp/store";
import { useSessionNavigation } from "@/lib/omp/navigation";
import { cachedWorkspaceSessions, useWorkspaceRegistry, type WorkspaceRef } from "@/lib/omp/workspaces";
import { buildQuickSwitch, type QuickSession, type QuickWorkspace } from "@/lib/omp/quick-switch";
import { pickerDetailClass } from "./picker-styles";

type QuickOption =
  | { kind: "workspace"; item: QuickWorkspace }
  | { kind: "session"; item: QuickSession };

export function QuickSwitcher({ open, onClose, mode }: { open: boolean; onClose: () => void; mode: "switch" | "beside" }) {
  const records = useWorkspaceRegistry((state) => state.records);
  const openSessions = useAppStore((state) => state.openSessions);
  const activeRuntimeId = useAppStore((state) => state.activeRuntimeId);
  const cwd = useAppStore((state) => state.cwd);
  const remote = useAppStore((state) => state.remote);
  const repositoryCwd = useSessionNavigation((state) => state.repositoryCwd);
  const listingSessions = useSessionNavigation((state) => state.sessionListing?.sessions);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();

  const current = useMemo<WorkspaceRef | undefined>(() => remote && cwd
    ? { cwd, remote }
    : cwd || repositoryCwd ? { cwd: (repositoryCwd ?? cwd)! } : undefined, [remote, cwd, repositoryCwd]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
  }, [open]);

  const result = useMemo(() => {
    if (!open) return { workspaces: [], sessions: [] };
    const cached = records
      .map((record) => ({ ref: record.remote ? { cwd: record.cwd, remote: record.remote } : { cwd: record.cwd }, sessions: cachedWorkspaceSessions(record) }))
      .filter((entry) => entry.sessions.length > 0);
    return buildQuickSwitch({
      records,
      ...(current ? { current } : {}),
      activeRuntimeId,
      openSessions,
      currentSessions: !remote && repositoryCwd && current ? listingSessions ?? [] : [],
      cached,
    }, query);
  }, [open, records, current, activeRuntimeId, openSessions, listingSessions, repositoryCwd, remote, query]);

  const options = useMemo<QuickOption[]>(() => [
    ...result.workspaces.map((item) => ({ kind: "workspace" as const, item })),
    ...result.sessions.map((item) => ({ kind: "session" as const, item })),
  ], [result]);

  useEffect(() => {
    setIndex((value) => Math.min(value, Math.max(0, options.length - 1)));
  }, [options.length]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-quick-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index, open]);

  const activate = (option: QuickOption | undefined, beside = mode === "beside") => {
    if (!option) return;
    onClose();
    if (option.kind === "workspace") {
      const target = option.item;
      if (beside) {
        void openWorkspaceBeside(target.ref);
        return;
      }
      if (target.ref.remote) void useAppStore.getState().openRemote(target.ref.remote, target.ref.cwd, target.lastSession);
      else void useSessionNavigation.getState().selectProject(target.ref.cwd);
      return;
    }
    const target = option.item;
    if (beside) {
      if (target.runtimeId !== undefined) openRuntimeBeside(target.runtimeId);
      else if (target.path) void openSessionBeside({ path: target.path, cwd: target.cwd, ...(target.remote ? { remote: target.remote } : {}) });
      return;
    }
    const app = useAppStore.getState();
    if (target.runtimeId !== undefined) {
      app.selectRuntime(target.runtimeId);
      return;
    }
    if (target.remote) void app.openRemote(target.remote, target.cwd, target.path);
    else if (target.path) void app.switchSession(target.path, target.cwd);
  };

  const renderRow = (option: QuickOption, optionIndex: number) => {
    const key = option.kind === "workspace" ? `workspace:${option.item.key}` : `session:${option.item.key}`;
    const active = index === optionIndex;
    if (option.kind === "workspace") {
      const item = option.item;
      return <button key={key} type="button" role="option" id={`${id}-${optionIndex}`} data-quick-index={optionIndex} aria-selected={active} onMouseMove={() => setIndex(optionIndex)} onClick={() => activate(option)} className={cn("flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", active && "bg-muted")}>
        {item.ref.remote ? <Server aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> : <FolderOpen aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{item.label}</span>
          <span className={cn("mt-0.5 block", pickerDetailClass)}>{item.detail}</span>
        </span>
        {item.busy > 0 && <LoaderCircle aria-label="Agent running" className="size-3 shrink-0 animate-spin text-emerald-500 motion-reduce:animate-none" />}
        {item.dialogs > 0 && <CircleAlert aria-label="Needs input" className="size-3 shrink-0 text-amber-500" />}
        {item.current && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
      </button>;
    }
    const item = option.item;
    return <button key={key} type="button" role="option" id={`${id}-${optionIndex}`} data-quick-index={optionIndex} aria-selected={active} onMouseMove={() => setIndex(optionIndex)} onClick={() => activate(option)} className={cn("flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", active && "bg-muted")}>
      {item.busy ? <LoaderCircle aria-label="Agent running" className="size-3.5 shrink-0 animate-spin text-emerald-500 motion-reduce:animate-none" />
        : item.dialogs ? <CircleAlert aria-label="Needs input" className="size-3.5 shrink-0 text-amber-500" />
        : <MessageSquare aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{item.label}</span>
        <span className={cn("mt-0.5 block", pickerDetailClass)}>{item.detail}</span>
      </span>
      {item.current && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
    </button>;
  };

  let workspaceIndex = 0;
  let sessionIndex = 0;
  return <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <DialogContent showCloseButton={false} aria-label={mode === "beside" ? "Open beside" : "Quick switch"} className="top-[12%] w-full max-w-[calc(100%-2rem)] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl">
      <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input autoFocus role="combobox" aria-label="Search workspaces and sessions" aria-expanded="true" aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={options[index] ? `${id}-${index}` : undefined}
          value={query} onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setIndex((value) => Math.max(0, Math.min(options.length - 1, value + (event.key === "ArrowDown" ? 1 : -1))));
            } else if (event.key === "Enter") {
              event.preventDefault();
              activate(options[index], mode === "beside" || event.altKey);
            }
          }}
          placeholder={mode === "beside" ? "Open beside: pick a workspace or session…" : "Jump to a workspace or session…"} className="h-11 rounded-none border-0 bg-transparent pr-4 pl-10 text-sm shadow-none focus-visible:ring-0" />
      </div>
      <div ref={listRef} id={`${id}-list`} role="listbox" aria-label="Workspaces and sessions" className="max-h-[60vh] overflow-y-auto overscroll-contain border-t p-1.5">
        {result.workspaces.length > 0 && <>
          <div className="px-2 pt-1.5 pb-1 text-[10px] text-muted-foreground">Workspaces</div>
          {result.workspaces.map((item) => renderRow({ kind: "workspace", item }, workspaceIndex++))}
        </>}
        {result.sessions.length > 0 && <>
          <div className="px-2 pt-2 pb-1 text-[10px] text-muted-foreground">Sessions</div>
          {result.sessions.map((item) => renderRow({ kind: "session", item }, result.workspaces.length + sessionIndex++))}
        </>}
        {!options.length && <p className="px-2 py-8 text-center text-xs text-muted-foreground">No matching workspaces or sessions.</p>}
      </div>
      <div className="flex items-center gap-3 border-t px-3 py-2 text-[10px] text-muted-foreground">
        <span><kbd className="font-sans">↵</kbd> {mode === "beside" ? "open beside" : "open"}</span>
        {mode === "switch" && <span><kbd className="font-sans">Alt+↵</kbd> open beside</span>}
      </div>
    </DialogContent>
  </Dialog>;
}