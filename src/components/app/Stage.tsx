import { memo, useEffect, useMemo, useRef } from "react";
import { CircleAlert, FolderOpen, LoaderCircle, Server, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { closeStagePane, runtimeStore, runtimeTitle, useAppStore } from "@/lib/omp/store";
import { PaneActiveContext, RuntimeStoreContext, useRuntimeStore } from "@/lib/omp/runtime-context";
import { useStageStore } from "@/lib/omp/stage";
import type { StatsDashboardArgs } from "@/lib/omp/stats-dashboard";
import { machineLabel, workspaceFolder } from "@/lib/omp/workspaces";
import { RemoteFilesContext, type RemoteFiles } from "./RemoteFileLink";
import { ChatView } from "./ChatView";
import { Composer } from "./Composer";

interface StageProps {
  workspacePending: boolean;
  interactive: boolean;
  remoteFilesFor: (runtime: number, destination: string | undefined, cwd: string | undefined) => RemoteFiles | undefined;
  onOpenModels: () => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
  onOpenStats: (args: StatsDashboardArgs) => void;
  onResume: (query: string) => void;
}

export const Stage = memo(function Stage({ workspacePending, interactive, remoteFilesFor, onOpenModels, onOpenSettings, onOpenUsage, onOpenStats, onResume }: StageProps) {
  const activeRuntimeId = useAppStore((state) => state.activeRuntimeId);
  const panes = useStageStore((state) => state.panes);
  const visible = panes.length ? panes : [activeRuntimeId];
  const split = visible.length > 1;
  return (
    <div className={cn("flex min-h-0 min-w-0 flex-1 flex-row", split ? "overflow-x-auto overflow-y-hidden" : "overflow-hidden")}>
      {visible.map((runtimeId, index) => (
        <StagePane key={runtimeId} runtimeId={runtimeId} first={index === 0}
          paneActive={runtimeId === activeRuntimeId} split={split}
          pending={runtimeId === activeRuntimeId && workspacePending}
          interactive={interactive} remoteFilesFor={remoteFilesFor}
          onOpenModels={onOpenModels} onOpenSettings={onOpenSettings} onOpenUsage={onOpenUsage} onOpenStats={onOpenStats} onResume={onResume} />
      ))}
    </div>
  );
});

interface StagePaneProps {
  runtimeId: number;
  paneActive: boolean;
  split: boolean;
  first: boolean;
  pending: boolean;
  interactive: boolean;
  remoteFilesFor: StageProps["remoteFilesFor"];
  onOpenModels: () => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
  onOpenStats: (args: StatsDashboardArgs) => void;
  onResume: (query: string) => void;
}

const StagePane = memo(function StagePane({ runtimeId, ...props }: StagePaneProps) {
  const store = runtimeStore(runtimeId);
  if (!store) return null;
  return <RuntimeStoreContext value={store}>
    <PaneActiveContext value={props.paneActive}>
      <StagePaneContent runtimeId={runtimeId} {...props} />
    </PaneActiveContext>
  </RuntimeStoreContext>;
});

function StagePaneContent({ runtimeId, paneActive, split, first, pending, interactive, remoteFilesFor, onOpenModels, onOpenSettings, onOpenUsage, onOpenStats, onResume }: StagePaneProps) {
  const cwd = useRuntimeStore((state) => state.cwd);
  const remote = useRuntimeStore((state) => state.remote);
  const title = useRuntimeStore(runtimeTitle);
  const busy = useRuntimeStore((state) => state.busy || Boolean(state.localExecution || state.session?.hasPendingAsyncWork));
  const dialogs = useRuntimeStore((state) => state.dialogs);
  const status = useRuntimeStore((state) => state.status);
  const hydrating = useRuntimeStore((state) => state.hydrating);
  const switching = useRuntimeStore((state) => state.switching);
  const branching = useRuntimeStore((state) => state.branching);
  const loading = pending || hydrating || branching;
  const paneRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!paneActive || !split) return;
    const pane = paneRef.current;
    const stage = pane?.parentElement;
    if (!pane || !stage) return;
    const keepVisible = () => {
      const paneRect = pane.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      if (paneRect.left < stageRect.left) stage.scrollLeft -= stageRect.left - paneRect.left;
      else if (paneRect.right > stageRect.right) stage.scrollLeft += paneRect.right - stageRect.right;
    };
    keepVisible();
    const observer = new ResizeObserver(keepVisible);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [paneActive, split]);
  const remoteFiles = useMemo(
    () => remoteFilesFor(runtimeId, remote?.destination, cwd),
    [remoteFilesFor, runtimeId, remote?.destination, cwd],
  );
  const workspaceName = workspaceFolder(cwd ?? "") || "Workspace";
  const stateClass = status === "ready" ? "bg-emerald-500"
    : status === "starting" ? "animate-pulse bg-amber-500"
      : status === "error" || status === "stopped" ? "bg-destructive" : "bg-muted-foreground/50";

  function activate() {
    if (!paneActive) useAppStore.getState().selectRuntime(runtimeId);
  }

  return <section ref={paneRef} aria-label={`${workspaceName}: ${title}`} data-pane-runtime={runtimeId}
    data-pane-active={paneActive ? "true" : undefined}
    onPointerDownCapture={(event) => {
      if (!paneActive && !(event.target instanceof Element && event.target.closest("[data-pane-close]"))) activate();
    }}
    onFocusCapture={(event) => {
      if (!paneActive && !(event.target instanceof Element && event.target.closest("[data-pane-close]"))) activate();
    }}
    className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background", split && "min-w-[15rem]", split && !first && "border-l")}>
    {split && <header className={cn("flex h-9 shrink-0 items-center gap-1 border-b px-3 text-xs", paneActive ? "bg-sidebar text-foreground" : "bg-sidebar/60 text-muted-foreground")}>
      <button type="button" onClick={activate} title={`${machineLabel(remote)} · ${cwd ?? ""}\n${title}`}
        aria-label={`Focus pane: ${workspaceName} — ${title}`}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {dialogs.length > 0 ? <CircleAlert aria-label="Needs input" className="size-3 shrink-0 text-amber-500" />
          : busy ? <LoaderCircle aria-label="Agent running" className="size-3 shrink-0 animate-spin text-emerald-500 motion-reduce:animate-none" />
            : <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", stateClass)} />}
        {remote ? <Server aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" /> : <FolderOpen aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
        <span className="max-w-[45%] shrink-0 truncate font-medium">{workspaceName}</span>
        {remote && <span className="hidden max-w-[30%] shrink-0 truncate text-[10px] text-muted-foreground sm:inline">{remote.destination}</span>}
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{title}</span>
      </button>
      <Button type="button" variant="ghost" size="icon-xs" data-pane-close aria-label={`Close pane: ${workspaceName} — ${title}`}
        title="Close pane (session keeps running)" className="shrink-0 rounded text-muted-foreground hover:text-foreground"
        onClick={() => closeStagePane(runtimeId)}>
        <X aria-hidden="true" className="size-3.5" />
      </Button>
    </header>}
    <RemoteFilesContext value={remoteFiles}>
      {loading && <div role="status" className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
        {branching ? "Loading conversation branch…" : "Loading conversation…"}
      </div>}
      <div className={cn("@container flex min-h-0 flex-1 flex-col overflow-hidden", loading && "hidden")}>
        <ChatView />
        <Composer focused={paneActive} active={paneActive && interactive && !loading && !switching}
          onOpenModels={onOpenModels} onOpenSettings={onOpenSettings} onOpenUsage={onOpenUsage} onOpenStats={onOpenStats} onResume={onResume} />
      </div>
    </RemoteFilesContext>
    {split && paneActive && <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 ring-1 ring-inset ring-ring/40" />}
  </section>;
}