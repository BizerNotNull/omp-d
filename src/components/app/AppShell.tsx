import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Columns2, FolderOpen, LoaderCircle } from "lucide-react";
import { RemoteFilesContext } from "./RemoteFileLink";
import { useRemoteFiles } from "./RemoteFilesPanel";
import { invoke } from "@/lib/diagnostics";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Sidebar } from "./Sidebar";
import { Button } from "@/components/ui/button";
import { WindowTitleBar } from "./WindowTitleBar";
import { cn } from "@/lib/utils";
import { Stage } from "./Stage";
import { RightPanel } from "./RightPanel";
import { GitActionDialog, type GitActionRequest, type GitOperation } from "./GitChangesActions";
import { PlanUsagePopover } from "./PlanUsagePopover";
import { StatusBar } from "./StatusBar";
import { Welcome } from "./Welcome";
import { Toasts } from "./Toasts";
import { ModelPicker } from "./ModelPicker";
import { ProviderLogin } from "./ProviderLogin";
import { SettingsPage } from "./SettingsPage";
import { StatsPage } from "./StatsPage";
import { RemoteWorkspaceDialog } from "./RemoteWorkspaceDialog";
import { QuickSwitcher } from "./QuickSwitcher";
import { catalogCacheKey, invalidateCatalog, splitExtraArgs } from "@/lib/omp/model-catalog";
import { usePlanUsage } from "@/lib/omp/plan-usage";
import { canCommitSession, useAppStore } from "@/lib/omp/store";
import { sessionPathKey, useSessionNavigation } from "@/lib/omp/navigation";
import { MAX_STAGE_PANES, useStageStore } from "@/lib/omp/stage";
import { defaultStatsDashboardArgs, type StatsDashboardArgs } from "@/lib/omp/stats-dashboard";
import { stripAnsi } from "@/lib/omp/format";
import { InspectorDetail } from "./InspectorDetail";
import { useInspectorData, type InspectorSelection } from "@/lib/omp/inspector-data";
import type { TerminalTarget } from "@/lib/terminal/session";

const TerminalPanel = lazy(() => import("./TerminalPanel").then((module) => ({ default: module.TerminalPanel })));
type TerminalKind = "local" | "ssh";

function LayoutToggle({ side, label, open, onClick }: {
  side: "left" | "bottom" | "right";
  label: string;
  open: boolean;
  onClick: () => void;
}) {
  const transform = side === "right" ? "rotate(180 10 10)" : side === "bottom" ? "rotate(-90 10 10)" : undefined;
  return <Button variant="ghost" size="icon-sm" className="size-7 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
    onClick={onClick} aria-label={label} aria-pressed={open} title={label}>
    <svg aria-hidden="true" viewBox="0 0 20 20" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="2" y="2" width="16" height="16" rx="2.5" />
      <g transform={transform}>
        <path d="M8 2v16" />
        {open && <rect x="2" y="2" width="6" height="16" rx="1.5" stroke="none" fill="currentColor" />}
      </g>
    </svg>
  </Button>;
}

interface PendingGitAction {
  cwd: string;
  workspace: string;
  runtime: number;
  generation?: number;
  session?: string;
  request: GitActionRequest;
}

export function AppShell() {
  const bootstrap = useAppStore((state) => state.bootstrap);
  const cwd = useAppStore((state) => state.cwd);
  const remote = useAppStore((state) => state.remote);
  const activeRuntimeId = useAppStore((state) => state.activeRuntimeId);
  const hydrating = useAppStore((state) => state.hydrating);
  const branching = useAppStore((state) => state.branching);
  const switchingProject = useSessionNavigation((state) => state.switchingProject);
  const switchingWorktree = useSessionNavigation((state) => state.switchingWorktree);
  const workspaceKey = sessionPathKey(cwd);
  const workspacePending = switchingWorktree ? sessionPathKey(switchingWorktree) !== workspaceKey : Boolean(switchingProject);
  const inspectorCwd = remote ? cwd : switchingWorktree ?? (switchingProject ? undefined : cwd);
  const conversationLoading = workspacePending || hydrating || branching;
  const theme = useAppStore((state) => state.preferences.theme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsArgs, setStatsArgs] = useState<StatsDashboardArgs>(defaultStatsDashboardArgs);
  const pageOpen = settingsOpen || statsOpen;
  const [remoteDialog, setRemoteDialog] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherMode, setSwitcherMode] = useState<"switch" | "beside">("switch");
  const stagePanes = useStageStore((state) => state.panes);
  const sessionSearchRef = useRef<HTMLInputElement>(null);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [loginProvider, setLoginProvider] = useState<string>();
  const preferences = useAppStore((state) => state.preferences);
  const [panelOpen, setPanelOpen] = useState(true);
  const [sessionsCollapsed, setSessionsCollapsed] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [authRevision, setAuthRevision] = useState(0);
  const usage = usePlanUsage(inspectorCwd, preferences.binary, preferences.extraArgs, authRevision, usageOpen);
  const [terminals, setTerminals] = useState<Partial<Record<TerminalKind, TerminalTarget & { open: boolean }>>>({});
  const destination = remote?.destination;
  const files = useRemoteFiles(activeRuntimeId, destination, cwd);
  const terminalKind: TerminalKind = remote ? "ssh" : "local";
  const activeTerminal = terminals[terminalKind];
  const terminalMatches = activeTerminal?.cwd === cwd && activeTerminal?.destination === destination;
  const terminalVisible = terminalMatches && Boolean(activeTerminal?.open);
  const [gitRevision, setGitRevision] = useState(0);
  const [gitPending, setGitPending] = useState(false);
  const gitRunning = useRef(false);
  const [gitAction, setGitAction] = useState<PendingGitAction>();
  const inspector = useInspectorData(inspectorCwd, workspacePending, gitRevision, remote);
  const inspectorWorkspace = sessionPathKey(inspectorCwd);
  const canAgentCommit = useAppStore(canCommitSession);
  const gitDisabled = Boolean(remote) || gitPending || workspacePending || !inspector.gitRoot;
  const action = gitAction?.workspace === inspectorWorkspace && gitAction?.runtime === activeRuntimeId ? gitAction : undefined;
  const [inspection, setInspection] = useState<{ runtime: number; workspace: string; session?: string; selection: InspectorSelection }>();
  let selection: InspectorSelection | undefined;
  if (inspectorCwd && inspection?.workspace === inspectorWorkspace) {
    const kind = inspection.selection.kind;
    if (kind === "diff" || kind === "changes" ||
      (inspection.runtime === activeRuntimeId && !inspector.sessionLoading && inspection.session === inspector.session?.sessionId
        && (kind !== "agent" || !inspector.transcriptLoading))) {
      selection = inspection.selection;
    }
  }
  function inspect(value: InspectorSelection) {
    setInspection({ runtime: activeRuntimeId, workspace: inspectorWorkspace, session: inspector.session?.sessionId, selection: value });
    if (window.innerWidth < 1024) setPanelOpen(false);
  }

  function requestGitAction(request: GitActionRequest) {
    if (gitDisabled || gitRunning.current || !inspector.gitRoot) return;
    const app = useAppStore.getState();
    const target: PendingGitAction = {
      cwd: inspector.gitRoot, workspace: inspectorWorkspace, runtime: app.activeRuntimeId,
      generation: app.startInfo?.generation, request,
      session: app.session?.sessionId,
    };
    if (request.kind === "stage" || request.kind === "ignore") {
      void runGitAction(target, { kind: request.kind, path: request.file.path });
    } else if (request.kind === "fetch") {
      void runGitAction(target, { kind: "fetch" });
    } else {
      setGitAction(target);
    }
  }

  async function runGitAction(target: PendingGitAction, operation: GitOperation | { kind: "agentCommit" }) {
    const app = useAppStore.getState();
    if (gitRunning.current || sessionPathKey(app.cwd) !== target.workspace || app.activeRuntimeId !== target.runtime) return;
    setGitAction(undefined);
    if (operation.kind === "agentCommit") {
      if (app.startInfo?.generation !== target.generation || app.session?.sessionId !== target.session) {
        app.notify("warning", "The session changed. Open the Git menu to run /commit again.");
        return;
      }
      setInspection(undefined);
      if (window.innerWidth < 1024) setPanelOpen(false);
      await app.prompt(undefined, "/commit");
      return;
    }
    gitRunning.current = true;
    setGitPending(true);
    try {
      let profile: string | undefined;
      if (operation.kind === "commit") {
        const args = splitExtraArgs(app.preferences.extraArgs);
        for (let index = 0; index < args.length && args[index] !== "--"; index++) {
          const flag = args[index];
          if (flag === "--profile") profile = args[++index];
          else if (flag.startsWith("--profile=")) profile = flag.slice("--profile=".length);
        }
      }
      const result = await invoke<string>("run_git_operation", {
        cwd: target.cwd, operation, binary: app.preferences.binary.trim() || "omp", profile,
      });
      app.notify("success", stripAnsi(result).trim().slice(0, 800));
    } catch (error) {
      app.notify("error", stripAnsi(error instanceof Error ? error.message : String(error)).trim().slice(0, 800), "Git operation failed");
    } finally {
      gitRunning.current = false;
      setGitPending(false);
      setGitRevision((revision) => revision + 1);
      const current = useAppStore.getState();
      if (sessionPathKey(current.cwd) === target.workspace) void current.refreshGitStatus();
    }
  }

  const toggleTerminal = useCallback(() => {
    if (!cwd || conversationLoading) return;
    setTerminals((current) => {
      const target = current[terminalKind];
      const same = target?.cwd === cwd && target.destination === destination;
      return { ...current, [terminalKind]: { cwd, destination, open: !same || !target.open } };
    });
  }, [cwd, destination, terminalKind, conversationLoading]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.classList.toggle("light", theme === "light");
  }, [theme]);

  const openSettings = useCallback(() => {
    setUsageOpen(false);
    setSettingsOpen(true);
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!statsOpen && (event.metaKey || event.ctrlKey) && event.key === ",") {
        event.preventDefault();
        openSettings();
      } else if (!pageOpen && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !event.altKey && !event.isComposing) {
        event.preventDefault();
        setSwitcherMode("switch");
        setSwitcherOpen((value) => !value);
      } else if (!pageOpen && (event.ctrlKey || event.metaKey) && event.code === "Backquote" && !event.altKey) {
        event.preventDefault();
        toggleTerminal();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleTerminal, openSettings, statsOpen, pageOpen]);

  function closePanel() {
    setUsageOpen(false);
    setPanelOpen(false);
  }

  const openUsage = useCallback(() => {
    if (useAppStore.getState().remote) {
      useAppStore.getState().notify("info", "Provider usage is unavailable over SSH.");
      return;
    }
    setPanelOpen(true);
    setInspectorCollapsed(false);
    setUsageOpen(true);
    void usage.refresh(true);
  }, [usage.refresh]);

  const openModels = useCallback(() => {
    setUsageOpen(false);
    setModelsOpen(true);
  }, []);

  const openStats = useCallback((args: StatsDashboardArgs) => {
    if (useAppStore.getState().remote) {
      useAppStore.getState().notify("info", "Stats dashboard is unavailable over SSH.");
      return;
    }
    setUsageOpen(false);
    setStatsArgs(args);
    setStatsOpen(true);
  }, []);

  const focusSessionSearch = useCallback(() => {
    setSessionsCollapsed(false);
    requestAnimationFrame(() => sessionSearchRef.current?.focus());
  }, []);

  const resumeSession = useCallback((query: string) => {
    const app = useAppStore.getState();
    if (app.remote) {
      if (query) void app.switchSession(query);
      else focusSessionSearch();
      return;
    }
    const path = sessionPathKey(query);
    const open = query && app.openSessions.find((session) =>
      !session.remote && (session.sessionId === query || sessionPathKey(session.path) === path));
    if (open) {
      app.selectRuntime(open.id);
      return;
    }
    const navigation = useSessionNavigation.getState();
    const match = query && navigation.sessionListing?.sessions.find((session) =>
      session.sessionId === query || sessionPathKey(session.path) === path);
    if (match) {
      void app.switchSession(match.path, match.cwd);
      return;
    }
    navigation.setQuery(query);
    focusSessionSearch();
  }, [focusSessionSearch]);

  function completeLogin() {
    setLoginProvider(undefined);
    setAuthRevision((revision) => revision + 1);
    if (cwd) invalidateCatalog(catalogCacheKey(cwd, preferences));
    void useAppStore.getState().fetchModels();
  }

  return (
    <TooltipProvider>
      {settingsOpen && <SettingsPage onClose={() => setSettingsOpen(false)} />}
      {statsOpen && <StatsPage port={statsArgs.port} host={statsArgs.host} onClose={() => setStatsOpen(false)} />}
      <div className={pageOpen ? "hidden" : "flex h-full w-full flex-col bg-background text-foreground"}>
        {!pageOpen && <WindowTitleBar
          onOpenSettings={openSettings}
          actions={cwd && !modelsOpen && !conversationLoading && (
            <>
            <Button variant="ghost" size="icon-sm" className="size-7 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
              onClick={() => { setSwitcherMode("switch"); setSwitcherOpen(true); }} aria-label="Quick switch" aria-keyshortcuts="Control+K Meta+K" title="Quick switch (Ctrl+K)">
              <svg aria-hidden="true" viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 5h14M3 10h14M3 15h8" /></svg>
            </Button>
            <Button variant="ghost" size="icon-sm" disabled={stagePanes.length >= MAX_STAGE_PANES}
              className="size-7 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
              onClick={() => { setSwitcherMode("beside"); setSwitcherOpen(true); }}
              aria-label={stagePanes.length ? "Add split pane" : "Open beside in split view"}
              title={stagePanes.length >= MAX_STAGE_PANES ? "Split view is full" : stagePanes.length ? "Add pane (open beside)" : "Open beside (split view)"}>
              <Columns2 aria-hidden="true" className="size-4" />
            </Button>
            {files.context && <Button variant="ghost" size="icon-sm" className={cn("size-7 shrink-0 rounded-md text-muted-foreground", files.open && !files.collapsed && "bg-muted text-foreground")}
              onClick={files.toggle} aria-label="Remote files" aria-pressed={files.open && !files.collapsed} title="Remote files">
              <FolderOpen aria-hidden="true" className="size-4" />
            </Button>}
            <div role="group" aria-label="Layout" className="flex items-center">
              <LayoutToggle side="left" label="Toggle left sidebar" open={!sessionsCollapsed}
                onClick={() => setSessionsCollapsed(!sessionsCollapsed)} />
              <LayoutToggle side="bottom" label="Toggle terminal" open={terminalVisible} onClick={toggleTerminal} />
              <LayoutToggle side="right" label="Toggle right sidebar"
                open={files.open ? !files.collapsed : panelOpen && !inspectorCollapsed}
                onClick={() => {
                  if (files.open) files.setCollapsed(!files.collapsed);
                  else if (panelOpen && !inspectorCollapsed) closePanel();
                  else {
                    setInspectorCollapsed(false);
                    setPanelOpen(true);
                  }
                }} />
            </div>
            </>
          )}
        />}
        {!cwd && <Welcome onOpenRemote={() => setRemoteDialog(true)} />}
        {cwd && <div className="relative flex min-h-0 flex-1">
          {!modelsOpen && <Sidebar collapse={[sessionsCollapsed, setSessionsCollapsed]} searchRef={sessionSearchRef} onOpenRemote={() => setRemoteDialog(true)} />}
          <main className="relative flex min-w-0 flex-1 flex-col">
            {modelsOpen && <div className={loginProvider ? "hidden" : "flex min-h-0 flex-1 flex-col"}><ModelPicker active={!pageOpen && !loginProvider} onClose={() => setModelsOpen(false)} onLoginRequest={setLoginProvider} /></div>}
            {modelsOpen && loginProvider && !remote && <ProviderLogin key={`${cwd}:${loginProvider}`} provider={loginProvider} options={{ cwd, binary: preferences.binary.trim() || "omp", extraArgs: splitExtraArgs(preferences.extraArgs) }} onBack={() => setLoginProvider(undefined)} onSuccess={completeLogin} />}
            {!modelsOpen && selection && <InspectorDetail selection={selection} data={inspector} onSelect={inspect} onClose={() => setInspection(undefined)} gitDisabled={gitDisabled} onGitAction={requestGitAction} />}
            <div className={cn("@container min-h-0 flex-1 flex-col overflow-hidden", modelsOpen || selection ? "hidden" : "flex")}>
              <RemoteFilesContext value={files.context}>
                <Stage workspacePending={workspacePending} interactive={!modelsOpen && !pageOpen && !selection}
                  remoteFilesFor={files.contextFor} onOpenModels={openModels} onOpenSettings={openSettings}
                  onOpenUsage={openUsage} onOpenStats={openStats} onResume={resumeSession} />
              </RemoteFilesContext>
            </div>
            {(["local", "ssh"] as const).map((kind) => {
              const target = terminals[kind];
              const selected = kind === terminalKind;
              if (!target || (selected && !terminalMatches)) return null;
              const visible = selected && terminalVisible && !pageOpen && !modelsOpen && !conversationLoading;
              return <Suspense key={JSON.stringify([kind, target.destination, target.cwd])} fallback={visible ? <div role="status" className="flex items-center gap-2 border-t p-3 text-xs text-muted-foreground"><LoaderCircle aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />Loading terminal…</div> : null}>
                <TerminalPanel target={target} open={visible} onHide={() => setTerminals((current) =>
                  current[kind] === target ? { ...current, [kind]: { ...target, open: false } } : current)} />
              </Suspense>;
            })}
          </main>
          {files.render(!modelsOpen && !conversationLoading && !pageOpen)}
          {panelOpen && !modelsOpen && !files.open && (
            <RightPanel collapse={[inspectorCollapsed, setInspectorCollapsed]} data={inspector} onInspect={inspect} onClose={closePanel}
              gitDisabled={gitDisabled} gitPending={gitPending} agentCommitDisabled={!canAgentCommit} onGitAction={requestGitAction}
              planUsage={!remote && inspectorCwd && <PlanUsagePopover usage={usage} provider={inspector.session?.model?.provider} open={usageOpen} onOpenChange={setUsageOpen} />} />
          )}
        </div>}
        {cwd && <StatusBar terminalOpen={terminalVisible} onToggleTerminal={toggleTerminal} />}
      </div>
      {action && !pageOpen && !modelsOpen && !workspacePending && <GitActionDialog
        cwd={action.cwd} request={action.request} onClose={() => setGitAction(undefined)}
        onSubmit={(operation) => { void runGitAction(action, operation); }} />}
      {remoteDialog && <RemoteWorkspaceDialog onClose={() => setRemoteDialog(false)} />}
      <QuickSwitcher open={switcherOpen && !pageOpen} mode={switcherMode} onClose={() => setSwitcherOpen(false)} />
      <Toasts />
    </TooltipProvider>
  );
}
