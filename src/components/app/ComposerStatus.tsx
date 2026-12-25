import { useEffect } from "react";
import { GitBranch, Target } from "lucide-react";
import { useRuntimeStore } from "@/lib/omp/runtime-context";
import { stripAnsi, stripPrivateUse } from "@/lib/omp/format";

export function ComposerGitStatus({ active }: { active: boolean }) {
  const cwd = useRuntimeStore((state) => state.cwd);
  const status = useRuntimeStore((state) => state.status);
  const busy = useRuntimeStore((state) => state.busy);
  const git = useRuntimeStore((state) => state.gitStatus);
  const gitError = useRuntimeStore((state) => state.gitStatusError);
  const refreshGitStatus = useRuntimeStore((state) => state.refreshGitStatus);

  useEffect(() => {
    if (!active || status !== "ready") return;
    void refreshGitStatus();
    const refresh = () => { void refreshGitStatus(); };
    const timer = window.setInterval(refresh, 10_000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [active, status, cwd, busy, refreshGitStatus]);

  const clean = git && !git.staged && !git.unstaged && !git.untracked && !git.conflicted;

  return (
    <div role="group" aria-label="Git status" className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1 text-[10px] text-muted-foreground @max-[30rem]:basis-full" title={gitError ?? cwd}>
      <GitBranch aria-hidden="true" className="size-3 shrink-0" />
      {git ? (
        <>
          <span className="min-w-0 max-w-56 truncate font-mono text-foreground/80" title={git.branch}>{git.branch}</span>
          {clean ? <span>clean</span> : (
            <>
              {git.staged > 0 && <span>{git.staged} staged</span>}
              {git.unstaged > 0 && <span>{git.unstaged} unstaged</span>}
              {git.untracked > 0 && <span>{git.untracked} untracked</span>}
              {git.conflicted > 0 && <span className="text-destructive">{git.conflicted} conflicted</span>}
              <span title="Tracked line changes against HEAD; untracked files and binary contents excluded">
                <span className="text-emerald-500">+{git.additions}</span>{" "}<span className="text-destructive">−{git.deletions}</span>
              </span>
            </>
          )}
        </>
      ) : <span>{gitError ? "Git unavailable" : git === null ? "Not a Git repository" : "Reading Git…"}</span>}
    </div>
  );
}

export function ComposerStatus() {
  const session = useRuntimeStore((state) => state.session);
  const statusMarks = useRuntimeStore((state) => state.statusMarks);
  const goal = session?.goal?.goal;
  const markEntries = Object.entries(statusMarks)
    .map(([key, value]) => [key, key === "ompd:plan"
      ? (value === "paused" ? "Plan paused" : "Plan mode")
      : stripPrivateUse(stripAnsi(value))] as const)
    .filter(([, value]) => value.trim());

  if (!goal && !session?.fastModeEnabled && !session?.slowModeEnabled && markEntries.length === 0) return null;

  return (
    <div aria-label="Session status" className="mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[10px] text-muted-foreground">
      {goal && (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
          <Target aria-hidden="true" className="size-3 shrink-0" />
          <span className="shrink-0 font-mono text-foreground/80">/goal</span>
          <span className="truncate">{session?.goal?.mode === "exiting" ? "exiting" : goal.status}</span>
        </span>
      )}
      {session?.fastModeEnabled && <span>fast{session.fastModeActive === false ? " (inactive)" : ""}</span>}
      {session?.slowModeEnabled && <span>slow</span>}
      {markEntries.map(([key, value]) => <span key={key} className="max-w-full truncate" title={value}>{value}</span>)}
    </div>
  );
}
