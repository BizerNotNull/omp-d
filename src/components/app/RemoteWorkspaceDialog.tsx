import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppStore } from "@/lib/omp/store";

export function RemoteWorkspaceDialog({ onClose }: { onClose: () => void }) {
  const remote = useAppStore((state) => state.remote);
  const cwd = useAppStore((state) => state.cwd);
  const openRemote = useAppStore((state) => state.openRemote);
  const id = useId();

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-md">
      <form className="grid gap-4" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const destination = String(data.get("destination")).trim();
        const binary = String(data.get("binary")).trim();
        if (!destination) return;
        onClose();
        void openRemote({ destination, binary: binary || undefined }, String(data.get("cwd")));
      }}>
        <DialogHeader>
          <DialogTitle>Connect over SSH</DialogTitle>
          <DialogDescription>Use a trusted SSH host with key-based sign-in and Oh My Pi installed.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-host`}>SSH host</Label>
          <Input id={`${id}-host`} name="destination" defaultValue={remote?.destination} placeholder="user@host or SSH alias" autoComplete="off" spellCheck={false} required autoFocus />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-cwd`}>Remote workspace</Label>
          <Input id={`${id}-cwd`} name="cwd" defaultValue={remote ? cwd : undefined} placeholder="/home/user/project" pattern="/.*" autoComplete="off" spellCheck={false} required />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-binary`}>Remote omp executable (optional)</Label>
          <Input id={`${id}-binary`} name="binary" defaultValue={remote?.binary} placeholder="omp" autoComplete="off" spellCheck={false} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit">Connect</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
