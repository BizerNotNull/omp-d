import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { invoke } from "@/lib/diagnostics";

interface PromptFile {
  path: string;
  content: string | null;
}

interface Props {
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
}

export function SystemPromptSettings({ busy, setBusy, onDirtyChange }: Props) {
  const [file, setFile] = useState<PromptFile>();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);
  const original = file?.content ?? "";
  const dirty = draft !== original;

  useEffect(() => {
    let active = true;
    invoke<PromptFile>("read_system_prompt").then((result) => {
      if (!active) return;
      setFile(result);
      setDraft(result.content ?? "");
    }, (reason) => {
      if (active) setError(String(reason));
    });
    return () => { active = false; };
  }, [reload]);

  async function save() {
    if (!file || !dirty || busy) return;
    setBusy(true);
    setError("");
    onDirtyChange(true);
    try {
      await invoke("write_system_prompt", { expected: file.content, content: draft });
      setFile({ ...file, content: draft });
      onDirtyChange(false);
      setSaved(true);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <section id="settings-prompt" aria-labelledby="settings-section-title" className="flex min-h-0 flex-1 flex-col text-xs">
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-3">
      <label htmlFor="append-system" className="font-medium">Additional system prompt</label>
      <code className="text-muted-foreground [overflow-wrap:anywhere]">{file?.path ?? "APPEND_SYSTEM.md"}</code>
      {file && <textarea id="append-system" spellCheck={false} disabled={busy} value={draft}
        className="min-h-32 w-full flex-1 resize-none rounded-md border bg-background p-3 font-mono leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onChange={(event) => {
          const text = event.target.value;
          const next = original.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text;
          setDraft(next);
          setSaved(false);
          onDirtyChange(next !== original);
        }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void save();
          }
        }} />}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <p role="status" className="text-muted-foreground">{!file ? (error ? "" : "Loading…") : saved ? "Saved. Restart the local agent to apply changes." : file.content === null ? "Save to create APPEND_SYSTEM.md for all local projects." : "Applies to all local projects after agent restart."}</p>
    </div>
    <footer className="flex shrink-0 justify-end gap-2 border-t bg-card px-3 py-2">
      <Button variant="ghost" size="sm" disabled={busy || (!file && !error)} onClick={() => {
        setFile(undefined);
        setError("");
        setSaved(false);
        onDirtyChange(false);
        setReload((value) => value + 1);
      }}>{dirty ? "Discard & reload" : "Reload"}</Button>
      <Button size="sm" disabled={!file || !dirty || busy} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button>
    </footer>
  </section>;
}
