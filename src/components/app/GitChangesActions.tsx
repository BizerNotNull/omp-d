import { useEffect, useId, useState, type ReactElement } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { Ellipsis, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { invoke } from "@/lib/diagnostics";
import type { ChangedFile } from "@/lib/omp/inspector-data";

type RepositoryAction = "pull" | "fetch" | "push" | "commit" | "agentCommit" | "checkout" | "clone";
type FileAction = "stage" | "discard" | "stash" | "ignore";

export type GitActionRequest = { kind: RepositoryAction } | { kind: FileAction; file: ChangedFile };

type GitUpstream = { remote: string; branch: string; destination: string };
type GitOperationOptions = { branches: string[]; upstream?: GitUpstream; cloneSource?: string };

export type GitOperation =
  | { kind: "stage" | "ignore"; path: string }
  | { kind: "discard"; path: string; untracked: boolean; source?: string }
  | { kind: "stash"; path: string; message?: string; source?: string }
  | { kind: "pull" | "fetch" | "commit" }
  | { kind: "push"; upstream: GitUpstream }
  | { kind: "checkout"; branch: string }
  | { kind: "clone"; source: string; destination: string };

const repositoryActions: ReadonlyArray<readonly [RepositoryAction, string]> = [
  ["pull", "Pull"],
  ["push", "Push"],
  ["clone", "Clone…"],
  ["checkout", "Checkout to…"],
  ["fetch", "Fetch"],
];

export function GitRepositoryActions({ disabled, pending, agentCommitDisabled, onAction }: {
  disabled: boolean;
  pending?: boolean;
  agentCommitDisabled: boolean;
  onAction: (request: GitActionRequest) => void;
}) {
  return <>
    {pending && <span role="status" className="sr-only">Git operation in progress</span>}
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-xs" className="text-muted-foreground" />}
        aria-label="Git actions" aria-busy={pending} disabled={disabled} title="Git actions"
      >
        {pending ? <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> : <Ellipsis aria-hidden className="size-3.5" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max">
        {repositoryActions.map(([kind, label]) => <DropdownMenuItem key={kind} disabled={disabled} onClick={() => onAction({ kind })}>{label}</DropdownMenuItem>)}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={disabled} onClick={() => onAction({ kind: "commit" })}>Generate repository commit…</DropdownMenuItem>
        <DropdownMenuItem disabled={disabled || agentCommitDisabled} onClick={() => onAction({ kind: "agentCommit" })}>Commit this agent’s changes…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </>;
}

function canDiscardOrStash(file: ChangedFile) {
  if (file.status === "conflicted") return false;
  // Destructive operations must confirm both paths of a rename.
  return file.status !== "renamed" || Boolean(file.source);
}

export function GitFileActions({ file, disabled, onAction, children }: {
  file: ChangedFile;
  disabled?: boolean;
  onAction: (request: GitActionRequest) => void;
  children: ReactElement;
}) {
  const canRemove = canDiscardOrStash(file);
  return <ContextMenu.Root disabled={disabled}>
    <ContextMenu.Trigger
      render={children}
      aria-haspopup={disabled ? undefined : "menu"}
      aria-keyshortcuts={disabled ? undefined : "ContextMenu Shift+F10"}
      onContextMenu={disabled ? (event) => event.preventDefault() : undefined}
      onKeyDown={(event) => {
        if (disabled || event.defaultPrevented || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
        event.preventDefault();
        if (event.repeat) return;
        const { left, bottom } = event.currentTarget.getBoundingClientRect();
        // Route keyboard activation through Base UI's pointer-positioned trigger.
        event.currentTarget.dispatchEvent(new MouseEvent("contextmenu", {
          bubbles: true, cancelable: true, button: 2, clientX: left, clientY: bottom,
        }));
      }}
    />
    <ContextMenu.Portal>
      <ContextMenu.Positioner className="z-50 outline-none">
        <ContextMenu.Popup aria-label="File actions" className="max-h-(--available-height) min-w-40 overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none">
          <DropdownMenuItem variant="destructive" disabled={disabled || !canRemove} onClick={() => onAction({ kind: "discard", file })}>Discard Changes…</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled} onClick={() => onAction({ kind: "stage", file })}>Stage Changes</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled || !canRemove} onClick={() => onAction({ kind: "stash", file })}>Stash Changes…</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled || file.status !== "untracked"} onClick={() => onAction({ kind: "ignore", file })}>Add to .gitignore</DropdownMenuItem>
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>
  </ContextMenu.Root>;
}

const actionCopy: Record<GitActionRequest["kind"], { title: string; confirm: string; description?: string }> = {
  agentCommit: { title: "Commit this agent’s changes", confirm: "Commit agent changes", description: "Run /commit for edits from this agent and its subagents." },
  checkout: { title: "Check out a branch", confirm: "Check out" },
  clone: { title: "Clone repository", confirm: "Clone" },
  commit: { title: "Generate repository commit", confirm: "Generate commit", description: "omp uses staged changes, or stages everything if the index is clean. It may update changelogs and send diffs to the configured commit model. This does not push." },
  discard: { title: "Discard changes", confirm: "Discard changes" },
  fetch: { title: "Fetch changes", confirm: "Fetch" },
  ignore: { title: "Add to .gitignore", confirm: "Add to .gitignore" },
  pull: { title: "Pull changes", confirm: "Pull", description: "Update the current branch from its upstream only if it can fast-forward." },
  push: { title: "Push commits", confirm: "Push", description: "Publish commits from the current branch to its configured upstream." },
  stage: { title: "Stage changes", confirm: "Stage" },
  stash: { title: "Stash changes", confirm: "Stash changes", description: "Save this file’s changes in a stash and remove them from the worktree." },
};

const windowsAbsolutePath = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$))/i;

function GitLocation({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="font-mono text-xs whitespace-pre-wrap wrap-anywhere" dir="auto">{value}</dd>
  </div>;
}

export function GitActionDialog({ cwd, request, onClose, onSubmit }: {
  cwd: string;
  request: GitActionRequest;
  onClose: () => void;
  onSubmit: (operation: GitOperation | { kind: "agentCommit" }) => void;
}) {
  const id = useId();
  const [branch, setBranch] = useState("");
  const [sourceDraft, setSourceDraft] = useState<string>();
  const [destination, setDestination] = useState("");
  const [message, setMessage] = useState("");
  const [optionsResult, setOptionsResult] = useState<{ cwd: string; options?: GitOperationOptions; error?: string }>();
  const needsOptions = request.kind === "checkout" || request.kind === "push" || request.kind === "clone";

  useEffect(() => {
    if (!needsOptions) return;
    let active = true;
    void invoke<GitOperationOptions>("get_git_operation_options", { cwd }).then(
      (options) => { if (active) setOptionsResult({ cwd, options }); },
      (error: unknown) => { if (active) setOptionsResult({ cwd, error: String(error) }); },
    );
    return () => { active = false; };
  }, [cwd, needsOptions]);

  const result = optionsResult?.cwd === cwd ? optionsResult : undefined;
  const options = result?.options;
  const source = sourceDraft ?? options?.cloneSource ?? "";
  const destinationIsAbsolute = windowsAbsolutePath.test(cwd) ? windowsAbsolutePath.test(destination) : destination.startsWith("/");
  const invalidDestination = destination.length > 0 && !destinationIsAbsolute;
  const { title, confirm, description } = actionCopy[request.kind];
  const file = "file" in request ? request.file : undefined;
  const renameSource = file?.status === "renamed" ? file.source : undefined;
  const consequence = request.kind !== "discard" ? description
    : request.file.status === "untracked" ? "Permanently delete this untracked file."
    : renameSource ? "Restore the original path and contents from the last commit. This permanently discards staged and unstaged changes to the rename."
    : "Restore the file and index to the last commit. Staged and unstaged changes will be lost; files not in that commit will be deleted.";

  let operation: GitOperation | { kind: "agentCommit" } | undefined;
  switch (request.kind) {
    case "agentCommit": case "pull": case "fetch": case "commit":
      operation = { kind: request.kind };
      break;
    case "stage":
      operation = { kind: request.kind, path: request.file.path };
      break;
    case "ignore":
      if (request.file.status === "untracked") operation = { kind: request.kind, path: request.file.path };
      break;
    case "discard":
      if (canDiscardOrStash(request.file)) operation = { kind: "discard", path: request.file.path, source: renameSource, untracked: request.file.status === "untracked" };
      break;
    case "stash":
      if (canDiscardOrStash(request.file)) operation = { kind: "stash", path: request.file.path, source: renameSource, message: message || undefined };
      break;
    case "push":
      if (options?.upstream) operation = { kind: request.kind, upstream: options.upstream };
      break;
    case "checkout":
      if (branch && options?.branches.includes(branch)) operation = { kind: request.kind, branch };
      break;
    case "clone":
      if (source.trim() && destinationIsAbsolute) operation = { kind: request.kind, source, destination };
      break;
  }

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
      <form className="grid min-w-0 gap-4" onSubmit={(event) => {
        event.preventDefault();
        if (operation) onSubmit(operation);
      }}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {consequence && <DialogDescription>{consequence}</DialogDescription>}
        </DialogHeader>
        <dl className="grid gap-2">
          <GitLocation label="Worktree" value={cwd} />
          {file && <GitLocation label="File" value={file.path} />}
          {renameSource && <GitLocation label="Original path" value={renameSource} />}
          {request.kind === "push" && options?.upstream && <>
            <GitLocation label="Remote" value={options.upstream.remote} />
            <GitLocation label="Branch" value={options.upstream.branch} />
            <GitLocation label="Push destination" value={options.upstream.destination} />
          </>}
        </dl>
        {needsOptions && !result && <p role="status" className="text-xs text-muted-foreground">Loading Git options…</p>}
        {needsOptions && result?.error && <p role="alert" className="text-sm wrap-anywhere text-destructive">{result.error}</p>}
        {request.kind === "push" && options && !options.upstream && <p role="status" className="text-xs text-muted-foreground">No single push destination is available for the current branch.</p>}
        {request.kind === "checkout" && (options?.branches.length ?
          <div className="grid gap-2">
            <Label htmlFor={`${id}-branch`}>Branch</Label>
            <select id={`${id}-branch`} className="h-8 min-w-0 rounded-lg border border-input bg-popover px-2.5 text-sm focus-visible:outline-ring" value={branch} onChange={(event) => setBranch(event.target.value)} required>
              <option value="" disabled>Select a branch</option>
              {options.branches.map((ref) => <option key={ref} value={ref}>{ref.startsWith("refs/remotes/") ? `${ref.slice("refs/remotes/".length)} (remote)` : ref.replace(/^refs\/heads\//, "")}</option>)}
            </select>
          </div> : options && <p role="status" className="text-xs text-muted-foreground">No branches available.</p>)}
        {request.kind === "clone" && <>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-source`}>Source</Label>
            <Input id={`${id}-source`} placeholder="Repository URL or path" value={source} onChange={(event) => setSourceDraft(event.target.value)} autoComplete="off" spellCheck={false} required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-destination`}>Destination (absolute path)</Label>
            <Input id={`${id}-destination`} value={destination} onChange={(event) => setDestination(event.target.value)} autoComplete="off" spellCheck={false} required
              aria-invalid={invalidDestination} aria-describedby={invalidDestination ? `${id}-destination-error` : undefined} />
            {invalidDestination && <p id={`${id}-destination-error`} className="text-xs text-destructive">Enter a full path to the destination folder.</p>}
          </div>
        </>}
        {request.kind === "stash" && <div className="grid gap-2">
          <Label htmlFor={`${id}-message`}>Stash message (optional)</Label>
          <Input id={`${id}-message`} value={message} onChange={(event) => setMessage(event.target.value)} />
        </div>}
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
          <Button type="submit" variant={request.kind === "discard" ? "destructive" : "default"} disabled={!operation}>{confirm}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
