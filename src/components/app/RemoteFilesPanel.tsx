import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { FolderOpen, X } from "lucide-react";
import type { FileTarget } from "@/lib/remote-reference";
import { runtimeStore, useAppStore } from "@/lib/omp/store";
import type { RemoteFiles } from "./RemoteFileLink";
import { ResizablePanel } from "./ResizablePanel";

const RemoteFileView = lazy(() => import("./RemoteFileView").then(({ RemoteFileView }) => ({ default: RemoteFileView })));

type Tab = { runtime: number; destination: string; target: FileTarget; dirty?: boolean; selected: boolean; hidden?: boolean };

function scrollTabIntoView(node: HTMLButtonElement | null) {
  node?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function useRemoteFiles(runtime: number, destination: string | undefined, cwd: string | undefined) {
  const sessions = useAppStore((state) => state.openSessions);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [discard, setDiscard] = useState<FileTarget>();
  useEffect(() => {
    setTabs((current) => {
      const alive = (tab: Tab) => tab.runtime === runtime || sessions.some((session) => session.id === tab.runtime);
      return current.every(alive) ? current : current.filter(alive);
    });
  }, [sessions, runtime]);

  const contextFor = useCallback((owner: number, ownerDestination: string | undefined, ownerCwd: string | undefined): RemoteFiles | undefined => {
    if (!ownerDestination || !ownerCwd) return;
    const ownerState = () => runtimeStore(owner)?.getState();
    return {
      destination: ownerDestination, cwd: ownerCwd,
      open(target) {
        const state = ownerState();
        if (!state) return;
        if (useAppStore.getState().activeRuntimeId !== owner) state.selectRuntime(owner);
        setDiscard(undefined);
        setCollapsed(false);
        setTabs((current) => {
          let found = false;
          const next = current.map((tab) => {
            if (tab.runtime !== owner || tab.destination !== ownerDestination) return tab;
            if (tab.target.path !== target.path) return tab.selected ? { ...tab, selected: false } : tab;
            found = true;
            return { ...tab, target, selected: true, hidden: false };
          });
          if (!found) next.push({ runtime: owner, destination: ownerDestination, target, selected: true });
          return next;
        });
      },
      add(text) {
        const state = ownerState();
        if (!state) return;
        state.setDraftText(state.draftText ? `${state.draftText}\n${text}` : text);
        state.notify("success", "Added to draft");
      },
      error(error) { ownerState()?.notify("error", String(error)); },
    };
  }, []);
  const files = useMemo(() => contextFor(runtime, destination, cwd), [contextFor, runtime, destination, cwd]);
  const visible = tabs.filter((tab) => tab.runtime === runtime && tab.destination === destination);
  const selected = visible.find((tab) => tab.selected) ?? visible.at(-1);
  const open = Boolean(files && selected && !selected.hidden);
  function close(target: FileTarget) {
    setTabs((current) => current.filter((tab) => tab.target !== target));
    setDiscard(undefined);
  }
  const dirty = useCallback((target: FileTarget, value: boolean) => {
    setTabs((current) => {
      if (!current.some((tab) => tab.target === target && Boolean(tab.dirty) !== value)) return current;
      return current.map((tab) => tab.target === target ? { ...tab, dirty: value } : tab);
    });
  }, []);
  function toggle() {
    setCollapsed(false);
    if (open && collapsed) return;
    if (!selected && files) files.open({ path: files.cwd });
    else setTabs((current) => current.map((tab) => tab === selected ? { ...tab, hidden: !tab.hidden } : tab));
  }
  function render(enabled: boolean) {
    if (!tabs.length) return null;
    const shown = enabled && open;
    return <ResizablePanel panel="files" label="Remote files" hidden={!shown} collapse={[collapsed, setCollapsed]} className="flex min-w-0 shrink-0 flex-col border-l bg-background lg:relative max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-20">
      {shown && files && selected && <>
        <header className="flex h-11 shrink-0 items-center gap-1 border-b px-2 text-xs">
          <button type="button" aria-label="Browse workspace" title="Browse workspace" className="rounded p-1.5 hover:bg-muted" onClick={() => files.open({ path: files.cwd })}><FolderOpen className="size-4" /></button>
          <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
            {visible.map(({ target, dirty }) => <div key={target.path} className={`flex shrink-0 items-center rounded ${target === selected.target ? "bg-muted" : "text-muted-foreground"}`}>
              <button type="button" aria-pressed={target === selected.target} ref={target === selected.target ? scrollTabIntoView : undefined} title={target.path} className="max-w-36 truncate py-1.5 pl-2" onClick={() => files.open(target)}>{dirty && "• "}{target.path.split("/").filter(Boolean).at(-1) ?? "/"}</button>
              <button type="button" aria-label={`Close ${target.path}`} className="rounded p-1 hover:bg-background" onClick={() => dirty ? setDiscard(target) : close(target)}><X className="size-3" /></button>
            </div>)}
          </div>
          <button type="button" aria-label="Hide remote files" title="Hide remote files" className="rounded p-1.5 hover:bg-muted" onClick={toggle}><X className="size-4" /></button>
        </header>
        <div className="flex shrink-0 gap-2 border-b px-3 py-2 text-xs"><span className="max-w-[40%] truncate font-medium" title={destination}>{destination}</span><span className="min-w-0 truncate font-mono text-muted-foreground" title={selected.target.path}>{selected.target.path}</span></div>
        {discard && visible.some((tab) => tab.target === discard && tab.dirty) && <div role="alert" className="flex items-center gap-3 border-b p-2 text-xs"><span className="min-w-0 flex-1 truncate">Discard edits to {discard.path}?</span><button onClick={() => setDiscard(undefined)}>Cancel</button><button className="text-destructive" onClick={() => close(discard)}>Discard</button></div>}
      </>}
      {tabs.map((tab) => {
        const active = shown && tab === selected;
        return <div key={JSON.stringify([tab.runtime, tab.destination, tab.target.path])} className={active ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <Suspense fallback={<span role="status" className="p-3 text-xs">Loading…</span>}>
            <RemoteFileView destination={tab.destination} target={tab.target} active={active}
              onOpen={(target) => { if (active) files?.open(target); }} onAdd={(text) => { if (active) files?.add(text); }} onDirty={(value) => dirty(tab.target, value)} />
          </Suspense>
        </div>;
      })}
    </ResizablePanel>;
  }
  return { context: files, contextFor, open, collapsed, setCollapsed, toggle, render };
}
