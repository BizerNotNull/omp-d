import { useEffect, useId, useState } from "react";
import { ArrowUp, Folder, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { invoke } from "@/lib/diagnostics";
import { useAppStore } from "@/lib/omp/store";

interface Listing {
  path: string;
  dirs: string[];
  truncated: boolean;
}

export function RemoteWorkspaceDialog({ onClose }: { onClose: () => void }) {
  const remote = useAppStore((state) => state.remote);
  const current = useAppStore((state) => state.cwd);
  const openRemote = useAppStore((state) => state.openRemote);
  const [destination, setDestination] = useState(remote?.destination ?? "");
  const [cwd, setCwd] = useState(remote ? current ?? "" : "");
  const [binary, setBinary] = useState(remote?.binary ?? "");
  const [browsing, setBrowsing] = useState(false);
  const [browsePath, setBrowsePath] = useState(() => current?.startsWith("/") ? current : "/");
  const [listing, setListing] = useState<Listing>();
  const [browseError, setBrowseError] = useState<string>();
  const id = useId();
  const host = destination.trim();

  useEffect(() => {
    if (!browsing || !host || !browsePath.startsWith("/")) return;
    let cancelled = false;
    setListing(undefined);
    setBrowseError(undefined);
    void invoke<{ dirs: string[]; truncated: boolean }>("remote_directories", { destination: host, path: browsePath }).then(
      (result) => { if (!cancelled) setListing({ path: browsePath, ...result }); },
      (error: unknown) => { if (!cancelled) setBrowseError(error instanceof Error ? error.message : String(error)); },
    );
    return () => { cancelled = true; };
  }, [browsing, host, browsePath]);

  const shown = listing?.path === browsePath ? listing : undefined;

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-md">
      <form className="grid gap-4" onSubmit={(event) => {
        event.preventDefault();
        if (!host || !cwd.startsWith("/")) return;
        onClose();
        void openRemote({ destination: host, binary: binary.trim() || undefined }, cwd);
      }}>
        <DialogHeader>
          <DialogTitle>Connect over SSH</DialogTitle>
          <DialogDescription>Use a trusted SSH host with key-based sign-in and Oh My Pi installed.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-host`}>SSH host</Label>
          <Input id={`${id}-host`} name="destination" value={destination} onChange={(event) => setDestination(event.target.value)} placeholder="user@host or SSH alias" autoComplete="off" spellCheck={false} required autoFocus />
        </div>
        <div className="grid gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={`${id}-cwd`}>Remote workspace</Label>
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" aria-expanded={browsing}
              disabled={!host}
              onClick={() => {
                setBrowsing((open) => !open);
                setBrowsePath(cwd.startsWith("/") ? cwd : "/");
              }}>
              {browsing ? "Hide folders" : "Browse…"}
            </Button>
          </div>
          <Input id={`${id}-cwd`} name="cwd" value={cwd} onChange={(event) => setCwd(event.target.value)} placeholder="/home/user/project" pattern="/.*" autoComplete="off" spellCheck={false} required />
          {browsing && <div className="rounded-md border">
            <div className="flex items-center gap-1.5 border-b px-1.5 py-1">
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Parent folder" title="Parent folder" disabled={browsePath === "/"} onClick={() => setBrowsePath(browsePath.replace(/\/[^/]+$/, "") || "/")}>
                <ArrowUp aria-hidden="true" className="size-3.5" />
              </Button>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={browsePath}>{browsePath}</span>
            </div>
            <div className="max-h-48 overflow-y-auto overscroll-contain p-1">
              {browseError ? <p role="alert" className="p-2 text-xs text-destructive">{browseError}</p>
                : !shown ? <p role="status" className="flex items-center gap-2 p-2 text-xs text-muted-foreground"><LoaderCircle aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />Loading folders…</p>
                : shown.dirs.length ? shown.dirs.map((name) => <button key={name} type="button" onClick={() => setBrowsePath(browsePath === "/" ? `/${name}` : `${browsePath}/${name}`)} className="flex w-full min-w-0 items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
                    <Folder aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{name}</span>
                  </button>)
                : <p className="p-2 text-xs text-muted-foreground">No subfolders.</p>}
              {shown?.truncated && <p className="px-2 py-1 text-[10px] text-muted-foreground">Showing the first 2,000 folders.</p>}
            </div>
            <div className="flex justify-end border-t p-1.5">
              <Button type="button" size="sm" className="h-7 text-xs" onClick={() => { setCwd(browsePath); setBrowsing(false); }}>Use this folder</Button>
            </div>
          </div>}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-binary`}>Remote omp executable (optional)</Label>
          <Input id={`${id}-binary`} name="binary" value={binary} onChange={(event) => setBinary(event.target.value)} placeholder="omp" autoComplete="off" spellCheck={false} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!host || !cwd.startsWith("/")}>Connect</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
