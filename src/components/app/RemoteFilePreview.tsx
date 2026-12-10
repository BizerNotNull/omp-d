import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { invoke } from "@/lib/diagnostics";

/** Read-only preview of a file that lives on the active SSH host. */
export function RemoteFilePreview({ destination, path, onClose }: { destination: string; path: string; onClose: () => void }) {
  const [result, setResult] = useState<{ text?: string; error?: string }>();
  useEffect(() => {
    let cancelled = false;
    void invoke<string>("read_remote_file", { destination, path }).then(
      (text) => { if (!cancelled) setResult({ text }); },
      (error: unknown) => { if (!cancelled) setResult({ error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { cancelled = true; };
  }, [destination, path]);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle className="truncate font-mono text-sm">{path}</DialogTitle>
        <DialogDescription className="truncate">{destination} · read-only preview</DialogDescription>
      </DialogHeader>
      {!result ? <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><LoaderCircle aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />Loading remote file…</p>
        : result.error ? <p role="alert" className="text-sm text-destructive">{result.error}</p>
        : <pre className="max-h-[60vh] overflow-auto rounded-md border bg-muted/30 p-3 font-mono text-xs leading-5 whitespace-pre">{result.text}</pre>}
    </DialogContent>
  </Dialog>;
}
