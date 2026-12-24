import { useEffect, useState } from "react";
import { ArrowLeft, Copy, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { invoke } from "@/lib/diagnostics";
import { invalidateCatalog } from "@/lib/omp/model-catalog";
import { duplicateModel, newModel, newProvider, serializeProviders, type ModelDraft, type ModelFile, type ModelGroup, type ProviderDraft } from "@/lib/omp/model-providers";
import { useAppStore } from "@/lib/omp/store";
import { cn } from "@/lib/utils";
import { ProviderNavigator, type Selection } from "./ProviderNavigator";
import { BulkAdd, ModelFields, ProviderFields } from "./ProviderFields";

interface Props {
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
}

function providerSelection(provider: number): Selection {
  return { provider, group: "models", rows: [] };
}

export function ModelProviderSettings({ busy, setBusy, onDirtyChange }: Props) {
  const [file, setFile] = useState<ModelFile>();
  const [providers, setProviders] = useState<ProviderDraft[]>([]);
  const [selection, setSelection] = useState(() => providerSelection(0));
  const [showEditor, setShowEditor] = useState(false);
  const [query, setQuery] = useState("");
  const [action, setAction] = useState<"bulk" | "remove">();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);
  const restart = useAppStore((s) => s.restart);
  const local = useAppStore((s) => Boolean(s.cwd && !s.remote));
  const { provider: index, group, rows } = selection;
  const current = providers[index];
  const selected = rows.map((i) => current[group][i]);
  const dirty = file && providers !== file.providers;
  const override = group === "overrides";
  const kind = override ? "override" : "model";
  const title = !selected.length ? current?.id || "New provider" : selected.length > 1 ? `${selected.length} ${kind}s selected` : selected[0].id || `New ${kind}`;

  useEffect(() => {
    let active = true;
    invoke<ModelFile>("read_model_providers").then((result) => {
      if (!active) return;
      setFile(result);
      setProviders(result.providers);
    }, (reason) => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [reload]);

  function select(target: Selection, open = true) {
    setSelection(target);
    setShowEditor(open);
    setAction(undefined);
  }

  function edit(next: ProviderDraft[]) {
    setProviders(next);
    setSaved(false);
    setError("");
    setAction(undefined);
    onDirtyChange(true);
  }

  function update(patch: Partial<ProviderDraft>, position = index) {
    const next = providers.slice();
    next[position] = { ...next[position], ...patch };
    edit(next);
  }

  function updateSelected(patch: Partial<ModelDraft>) {
    const models = current[group].slice();
    for (const i of rows) models[i] = { ...models[i], ...patch };
    update({ [group]: models });
  }

  function append(provider: number, target: ModelGroup, items: ModelDraft[]) {
    const list = providers[provider][target];
    update({ [target]: [...list, ...items] }, provider);
    setQuery("");
    select({ provider, group: target, rows: items.map((_, i) => list.length + i) });
  }

  function remove() {
    if (rows.length) {
      const removed = new Set(rows);
      update({ [group]: current[group].filter((_, i) => !removed.has(i)) });
      select(providerSelection(index));
    } else {
      edit(providers.filter((_, i) => i !== index));
      select(providerSelection(Math.max(0, index - 1)), false);
    }
  }

  async function save() {
    if (!file || !dirty || busy || action) return;
    setBusy(true);
    setError("");
    onDirtyChange(true);
    try {
      const result = await invoke<ModelFile>("write_model_providers", {
        expected: file.revision, providers: serializeProviders(providers),
      });
      invalidateCatalog();
      setFile(result);
      setProviders(result.providers);
      setSaved(true);
      onDirtyChange(false);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <section id="settings-providers" aria-labelledby="settings-section-title" className="@container flex min-h-0 flex-1 flex-col text-xs">
    {!file && !error && <p className="p-3">Loading…</p>}
    <fieldset disabled={busy} className="flex min-h-0 min-w-0 flex-1">
      {file && <ProviderNavigator providers={providers} selection={selection} showEditor={showEditor} query={query} setQuery={setQuery} select={select}
        addProvider={() => {
          edit([...providers, newProvider()]);
          setQuery("");
          select(providerSelection(providers.length));
        }} addModel={(provider, target) => append(provider, target, [newModel()])} />}
      {current && <div className={cn("min-h-0 min-w-0 flex-1 flex-col @min-[44rem]:flex", showEditor ? "flex" : "hidden")}>
        <header className="flex min-w-0 shrink-0 items-center gap-1 border-b bg-card px-3 py-2">
          <Button size="icon-sm" variant="ghost" className="@min-[44rem]:hidden" aria-label="Back to providers" onClick={() => { setShowEditor(false); setAction(undefined); }}><ArrowLeft /></Button>
          <div className="min-w-0 flex-1">
            {!!rows.length && <button className="block max-w-full truncate text-[11px] text-muted-foreground hover:underline" onClick={() => select(providerSelection(index))}>{current.id || "New provider"}</button>}
            <h3 className="truncate font-medium" title={title}>{title}</h3>
          </div>
          {rows.length === 1 && <Button variant="ghost" size="icon-sm" title={`Duplicate ${kind}`} aria-label={`Duplicate ${kind}`} onClick={() => append(index, group, [duplicateModel(selected[0], current[group])])}><Copy /></Button>}
          <Button variant="ghost" size="icon-sm" aria-label="Remove selection" title="Remove selection" onClick={() => setAction("remove")}><Trash2 className="text-destructive" /></Button>
        </header>
        <div key={`${index}:${group}:${rows.length === 1 ? rows[0] : rows.length ? "bulk" : "provider"}:${action ?? "edit"}`} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="@container/fields mx-auto min-w-0 max-w-4xl space-y-4 p-3">
            {action === "remove" ? <div role="alert" className="flex flex-wrap items-center gap-2">
              <span className="min-w-36 flex-1 [overflow-wrap:anywhere]">{rows.length ? `Remove ${title}?` : `Remove ${title}, including ${current.models.length} models and ${current.overrides.length} overrides?`}</span>
              <Button size="sm" variant="outline" onClick={() => setAction(undefined)}>Cancel</Button>
              <Button size="sm" variant="destructive" onClick={remove}>Remove</Button>
            </div> : action === "bulk" ? <BulkAdd models={current.models} cancel={() => setAction(undefined)} add={(ids) => append(index, "models", ids.map(newModel))} /> : <>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="sm" variant="outline" onClick={() => append(index, "models", [newModel()])}>Add model</Button>
                <Button size="sm" variant="outline" onClick={() => setAction("bulk")}>Bulk add</Button>
                <Button size="sm" variant="ghost" onClick={() => append(index, "overrides", [newModel()])}>Add override</Button>
              </div>
              {rows.length ? <ModelFields models={selected} update={updateSelected} busy={busy} override={override} /> : <ProviderFields provider={current} update={update} busy={busy} />}
            </>}
          </div>
        </div>
      </div>}
    </fieldset>
    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-card px-3 py-2">
      {error ? <p role="alert" className="min-w-36 flex-1 text-destructive [overflow-wrap:anywhere]">{error}</p> : <p role="status" className="min-w-36 flex-1 truncate text-muted-foreground" title={file?.path}>
        {saved ? "Saved. Restart the local agent to apply changes." : dirty ? <span className="whitespace-normal">Saving removes YAML comments. Literal keys are stored in plain text.</span> : file?.path ?? "models.yml"}
      </p>}
      {saved && local && <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await restart(); setSaved(false); } finally { setBusy(false); }
      }}>Restart agent</Button>}
      <Button variant="ghost" size="sm" disabled={busy || (!file && !error)} onClick={() => {
        setFile(undefined); setProviders([]); setQuery(""); select(providerSelection(0), false);
        setSaved(false); setError(""); onDirtyChange(false); setReload(reload + 1);
      }}>{dirty ? "Discard & reload" : "Reload"}</Button>
      <Button size="sm" disabled={busy || !dirty || !!action} onClick={() => void save()}>Save</Button>
    </footer>
  </section>;
}
