import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, CircleAlert, Columns2, FolderOpen, FolderPlus, LoaderCircle, Monitor, Pin, Server } from "lucide-react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { openWorkspaceBeside, useAppStore } from "@/lib/omp/store";
import { sessionPathKey, useSessionNavigation } from "@/lib/omp/navigation";
import { MAX_STAGE_PANES, useStageStore } from "@/lib/omp/stage";
import { cn } from "@/lib/utils";
import {
  matchesWorkspace, machineLabel, useWorkspaceRegistry, workspaceFolder, workspaceKey,
  workspaceMachineGroups, type WorkspaceRecord, type WorkspaceRef,
} from "@/lib/omp/workspaces";
import { worktreeName } from "./WorktreeSelector";
import { pickerDetailClass, pickerRowClass } from "./picker-styles";

export function ProjectSelector({ onOpenRemote }: { onOpenRemote: () => void }) {
  const cwd = useAppStore((state) => state.cwd);
  const remote = useAppStore((state) => state.remote);
  const openRemote = useAppStore((state) => state.openRemote);
  const openSessions = useAppStore((state) => state.openSessions);
  const openProject = useAppStore((state) => state.openProjectDialog);
  const repositoryCwd = useSessionNavigation((state) => state.repositoryCwd);
  const sessionListing = useSessionNavigation((state) => state.sessionListing);
  const switching = useSessionNavigation((state) => state.switchingProject);
  const switchingWorktree = useSessionNavigation((state) => state.switchingWorktree);
  const hydrating = useAppStore((state) => state.hydrating);
  const sessionSwitching = useAppStore((state) => state.switching);
  const selectProject = useSessionNavigation((state) => state.selectProject);
  const panes = useStageStore((state) => state.panes);
  const records = useWorkspaceRegistry((state) => state.records);
  const togglePin = useWorkspaceRegistry((state) => state.togglePin);
  const current = repositoryCwd ?? (remote ? "" : cwd ?? "");
  const currentRef = useMemo<WorkspaceRef | undefined>(() => current
    ? (remote ? { cwd: current, remote } : { cwd: current }) : undefined, [current, remote]);
  const currentKey = currentRef ? workspaceKey(currentRef) : "";
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();

  const allRecords = useMemo(() => {
    if (!currentRef || records.some((record) => record.key === currentKey)) return records;
    const synthetic: WorkspaceRecord = {
      key: currentKey, cwd: current, ...(currentRef.remote ? { remote: currentRef.remote } : {}),
      at: 0, pinned: false,
    };
    return [synthetic, ...records];
  }, [records, currentRef, current, currentKey]);

  const activeDirectoryKeys = useMemo(() => new Set([current, ...(sessionListing?.directories.map((item) => item.cwd) ?? [])]
    .map((path) => sessionPathKey(path)).filter(Boolean)), [current, sessionListing?.directories]);

  const activity = useMemo(() => {
    const counts = new Map<string, { busy: number; dialogs: number }>();
    const knownKeys = new Set(allRecords.map((record) => record.key));
    for (const session of openSessions) {
      if (!session.cwd) continue;
      let key = session.remote
        ? workspaceKey({ cwd: session.cwd, remote: session.remote })
        : workspaceKey({ cwd: session.cwd });
      if (!session.remote && !knownKeys.has(key) && currentRef && !currentRef.remote
        && activeDirectoryKeys.has(sessionPathKey(session.cwd))) {
        key = currentKey;
      }
      const currentCounts = counts.get(key) ?? { busy: 0, dialogs: 0 };
      currentCounts.busy += session.busy ? 1 : 0;
      currentCounts.dialogs += session.dialogs > 0 ? 1 : 0;
      counts.set(key, currentCounts);
    }
    return counts;
  }, [openSessions, allRecords, currentRef, activeDirectoryKeys, currentKey]);

  const pinned = useMemo(() => allRecords
    .filter((record) => record.pinned && matchesWorkspace(record, query))
    .sort((a, b) => b.at - a.at || a.cwd.localeCompare(b.cwd)), [allRecords, query]);
  const groups = useMemo(() => workspaceMachineGroups(allRecords
    .filter((record) => !record.pinned && matchesWorkspace(record, query))), [allRecords, query]);
  const options = useMemo(() => [
    ...pinned.map((record) => ({ record, group: "Pinned" })),
    ...groups.flatMap((group) => group.records.map((record) => ({ record, group: group.label }))),
  ], [pinned, groups]);

  useEffect(() => { setIndex((value) => Math.min(value, Math.max(0, options.length - 1))); }, [options.length]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-project-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const choose = (record: WorkspaceRecord) => {
    setOpen(false);
    const ref: WorkspaceRef = { cwd: record.cwd, ...(record.remote ? { remote: record.remote } : {}) };
    if (currentKey && workspaceKey(ref) === currentKey) return;
    if (record.remote) void openRemote(record.remote, record.cwd, record.lastSession);
    else void selectProject(record.cwd);
  };

  const renderRow = (record: WorkspaceRecord, optionIndex: number, detail: string) => {
    const selected = record.key === currentKey;
    const counts = activity.get(record.key);
    return <div key={record.key} className="group flex min-w-0 items-center gap-0.5 rounded-md pr-1 hover:bg-sidebar-accent/50" data-project-index={optionIndex}>
      <button type="button" role="option" id={`${id}-${optionIndex}`} aria-selected={selected} title={record.remote ? `${record.remote.destination}:${record.cwd}` : record.cwd} onMouseMove={() => setIndex(optionIndex)} onClick={() => choose(record)} className={cn(pickerRowClass, "min-w-0 flex-1 py-2", index === optionIndex && "bg-muted")}>
        {record.remote ? <Server aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          : <FolderOpen aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{workspaceFolder(record.cwd)}</span>
          <span className={cn("mt-0.5 block", pickerDetailClass)}>{detail}</span>
        </span>
        {counts && counts.busy > 0 && <LoaderCircle aria-label="Agent running" className="size-3 shrink-0 animate-spin text-emerald-500 motion-reduce:animate-none" />}
        {counts && counts.dialogs > 0 && <CircleAlert aria-label="Needs input" className="size-3 shrink-0 text-amber-500" />}
        {selected && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
      </button>
      <button type="button" disabled={panes.length >= MAX_STAGE_PANES || Boolean(switching || switchingWorktree || hydrating || sessionSwitching)}
        aria-label={`Open workspace ${workspaceFolder(record.cwd)} beside`}
        title={panes.length >= MAX_STAGE_PANES ? "Close a pane before opening another" : "Open beside (split view)"}
        onClick={() => { setOpen(false); void openWorkspaceBeside(record.remote ? { cwd: record.cwd, remote: record.remote } : { cwd: record.cwd }); }}
        className="shrink-0 rounded p-1.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
        <Columns2 aria-hidden="true" className="size-3" />
      </button>
      <button type="button" aria-label={`${record.pinned ? "Unpin" : "Pin"} workspace ${workspaceFolder(record.cwd)}`} aria-pressed={record.pinned}
        title={record.pinned ? "Unpin workspace" : "Pin workspace"}
        onClick={() => togglePin(record.remote ? { cwd: record.cwd, remote: record.remote } : { cwd: record.cwd })}
        className={cn("shrink-0 rounded p-1.5 text-muted-foreground hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring", record.pinned || "opacity-0 group-hover:opacity-100")}>
        <Pin aria-hidden="true" className={cn("size-3", record.pinned && "fill-current")} />
      </button>
    </div>;
  };

  return <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) { setQuery(""); setIndex(0); } }}>
    <PopoverTrigger disabled={Boolean(switching || switchingWorktree || hydrating || sessionSwitching)} render={<button type="button" aria-label="Switch workspace" title={switching ?? (remote ? `${remote.destination}:${current}` : current || "Choose a workspace")} className="group flex w-full min-w-0 items-center gap-2.5 rounded-lg border border-sidebar-border bg-sidebar-accent/30 p-2.5 text-left hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60" />}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-sidebar-border bg-sidebar">{switching ? <LoaderCircle aria-label="Switching workspace" className="size-4 animate-spin motion-reduce:animate-none" /> : remote ? <Server aria-hidden="true" className="size-4 text-muted-foreground" /> : <FolderOpen aria-hidden="true" className="size-4 text-muted-foreground" />}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{switching ? worktreeName(switching) : remote ? `${remote.destination} · ${worktreeName(current)}` : current ? worktreeName(current) : "Choose a workspace"}</span>
      <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
    </PopoverTrigger>
    <PopoverContent align="start" className="w-80 max-w-[calc(100vw-24px)] gap-2">
      <PopoverTitle className="px-1 text-xs">Switch workspace</PopoverTitle>
      <SearchInput autoFocus role="combobox" aria-label="Search workspaces" aria-expanded="true" aria-controls={`${id}-workspaces`} aria-autocomplete="list" aria-activedescendant={options[index] ? `${id}-${index}` : undefined} placeholder="Find a machine, folder, or path…" value={query} onChange={(event) => { setQuery(event.target.value); setIndex(0); }} onKeyDown={(event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setIndex((value) => Math.max(0, Math.min(options.length - 1, value + (event.key === "ArrowDown" ? 1 : -1))));
        } else if (event.key === "Enter" && options[index]) {
          event.preventDefault();
          choose(options[index].record);
        }
      }} />
      <div ref={listRef} id={`${id}-workspaces`} role="listbox" aria-label="Workspaces" className="max-h-72 overflow-y-auto overscroll-contain">
        {pinned.length > 0 && <div>
          <div className="px-2 pt-1 pb-1 text-[10px] text-muted-foreground">Pinned</div>
          {pinned.map((record) => renderRow(record, options.findIndex((option) => option.record.key === record.key),
            `${machineLabel(record.remote)} · ${record.cwd}`))}
        </div>}
        {groups.map((group) => <div key={group.key}>
          <div className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-[10px] text-muted-foreground">
            {group.local ? <Monitor aria-hidden="true" className="size-3" /> : <Server aria-hidden="true" className="size-3" />}
            <span className="truncate">{group.label}</span>
          </div>
          {group.records.map((record) => renderRow(record, options.findIndex((option) => option.record.key === record.key), record.cwd))}
        </div>)}
        {options.length === 0 && <p className="px-2 py-5 text-center text-xs text-muted-foreground">No matching workspaces.</p>}
      </div>
      <div className="border-t">
        <button type="button" className="flex w-full items-center gap-2 px-2 pt-2.5 pb-1 text-left text-xs hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { setOpen(false); void openProject(); }}><FolderPlus aria-hidden="true" className="size-4" />Open project folder…</button>
        <button type="button" className="flex w-full items-center gap-2 px-2 py-1 pb-2 text-left text-xs hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { setOpen(false); onOpenRemote(); }}><Server aria-hidden="true" className="size-4" />Connect over SSH…</button>
      </div>
    </PopoverContent>
  </Popover>;
}