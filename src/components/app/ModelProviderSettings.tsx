import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { invoke } from "@/lib/diagnostics";
import { invalidateCatalog } from "@/lib/omp/model-catalog";
import { useAppStore } from "@/lib/omp/store";
import { SettingsSelect, SettingsSelectOption } from "./SettingsSelect";

interface Model {
  original: number | null;
  id: string;
  name: string | null;
  contextWindow: number | null;
  maxTokens: number | null;
  reasoning: boolean | null;
  input: string[] | null;
}
interface Provider {
  original: string | null;
  id: string;
  baseUrl: string | null;
  api: string | null;
  auth: string | null;
  hasKey: boolean;
  apiKey?: string;
  models: Model[];
}
interface ModelFile {
  path: string;
  revision: string;
  providers: Provider[];
}
interface Props {
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
}

const emptyModel: Model = { original: null, id: "", name: null, contextWindow: null, maxTokens: null, reasoning: null, input: null };
const apis = { default: "Inherit", "openai-completions": "OpenAI Chat Completions", "openai-responses": "OpenAI Responses", "anthropic-messages": "Anthropic Messages", "google-generative-ai": "Google Gemini" };
const grid = "grid min-w-0 gap-3 @min-[30rem]:grid-cols-2";
const inputClass = "h-8 min-w-0 bg-background font-mono text-xs md:text-xs";

function Choice({ label, value, options, change, busy }: {
  label: string; value: string; options: Record<string, string>; change: (value: string) => void; busy: boolean;
}) {
  return <div className="min-w-0 space-y-1">
    <span>{label}</span>
    <SettingsSelect aria-label={label} className="w-full" disabled={busy} value={value} label={options[value] ?? value} onValueChange={change}>
      {Object.entries(options).map(([key, text]) => <SettingsSelectOption key={key} value={key}>{text}</SettingsSelectOption>)}
      {!Object.hasOwn(options, value) && <SettingsSelectOption value={value}>{value}</SettingsSelectOption>}
    </SettingsSelect>
  </div>;
}

export function ModelProviderSettings({ busy, setBusy, onDirtyChange }: Props) {
  const [file, setFile] = useState<ModelFile>();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);
  const restart = useAppStore((s) => s.restart);
  const local = useAppStore((s) => Boolean(s.cwd && !s.remote));
  const current = providers[index];
  const dirty = file && providers !== file.providers;

  useEffect(() => {
    let active = true;
    invoke<ModelFile>("read_model_providers").then((result) => {
      if (!active) return;
      setFile(result);
      setProviders(result.providers);
    }, (reason) => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [reload]);

  function edit(next: Provider[]) {
    setProviders(next);
    setSaved(false);
    setError("");
    onDirtyChange(true);
  }
  function update(patch: Partial<Provider>) {
    edit(providers.map((p, i) => i === index ? { ...p, ...patch } : p));
  }
  function updateModel(position: number, patch: Partial<Model>) {
    update({ models: current.models.map((m, i) => i === position ? { ...m, ...patch } : m) });
  }

  async function save() {
    if (!file || !dirty || busy) return;
    setBusy(true);
    setError("");
    onDirtyChange(true);
    try {
      const result = await invoke<ModelFile>("write_model_providers", {
        expected: file.revision,
        providers: providers.map((p) => ({ ...p, baseUrl: p.baseUrl?.trim() || null,
          apiKey: p.apiKey || undefined, models: p.models.map((m) => ({ ...m, name: m.name?.trim() || null })) })),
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

  return <section id="settings-providers" aria-labelledby="settings-section-title" className="flex min-h-0 flex-1 flex-col text-xs">
    <div className="@container min-h-0 flex-1 overflow-auto p-3">
      <fieldset disabled={busy} className="mx-auto min-w-0 max-w-3xl space-y-4">
        <code className="text-muted-foreground [overflow-wrap:anywhere]">{file?.path ?? "models.yml"}</code>
        {!file && !error && <p>Loading…</p>}
        {file && <div className="flex flex-wrap items-center gap-2 border-b pb-3">
          {current ? <SettingsSelect aria-label="Provider" className="w-auto min-w-32 flex-1" disabled={busy} value={String(index)} label={current.id || "New provider"} onValueChange={(value) => setIndex(Number(value))}>
            {providers.map((p, i) => <SettingsSelectOption key={i} value={String(i)}>{p.id || "New provider"}</SettingsSelectOption>)}
          </SettingsSelect> : <span className="flex-1 text-muted-foreground">No local providers</span>}
          <Button size="sm" variant={current ? "outline" : "default"} onClick={() => {
            setIndex(providers.length);
            edit([...providers, { original: null, id: "", baseUrl: null, api: "openai-completions", auth: null, hasKey: false, models: [emptyModel] }]);
          }}>Add provider</Button>
          {current && <Button variant="ghost" size="icon-sm" aria-label="Remove provider" title="Remove provider" onClick={() => {
            setIndex(Math.max(0, index - 1));
            edit(providers.filter((_, i) => i !== index));
          }}><Trash2 className="size-3.5 text-destructive" /></Button>}
        </div>}
        {current && <>
          <div className={grid}>
            <label className="space-y-1">Provider ID<Input className={inputClass} autoComplete="off" placeholder="my-gateway" value={current.id} onChange={(e) => update({ id: e.target.value })} /></label>
            <Choice label="API" busy={busy} value={current.api ?? "default"} options={apis} change={(api) => update({ api: api === "default" ? null : api })} />
            <label className="space-y-1 @min-[30rem]:col-span-2">Base URL<Input className={inputClass} placeholder="https://api.example.com/v1" autoComplete="off" spellCheck={false} value={current.baseUrl ?? ""} onChange={(e) => update({ baseUrl: e.target.value })} /></label>
            <Choice label="Authentication" busy={busy} value={current.auth ?? "apiKey"} options={{ apiKey: "API key", none: "None", oauth: "OAuth" }} change={(auth) => update({ auth, apiKey: undefined })} />
            {(!current.auth || current.auth === "apiKey") && <label className="space-y-1">API key or environment variable<Input className={inputClass} type="password" autoComplete="new-password" placeholder={current.hasKey ? "Saved · leave blank to keep" : "MY_API_KEY"} value={current.apiKey ?? ""} onChange={(e) => update({ apiKey: e.target.value })} /></label>}
          </div>
          <div className="flex items-center justify-between border-t pt-3">
            <h3 className="font-medium">Models ({current.models.length})</h3>
            <Button size="sm" variant="outline" onClick={() => update({ models: [...current.models, emptyModel] })}>Add model</Button>
          </div>
          {current.models.map((model, i) => <div key={i} className="space-y-3 rounded-lg border bg-card p-3">
            <div className="flex items-center justify-between">
              <h4 className="truncate font-medium">{model.name || model.id || `Model ${i + 1}`}</h4>
              <Button size="icon-sm" variant="ghost" aria-label={`Remove model ${i + 1}`} title="Remove model" onClick={() => update({ models: current.models.filter((_, j) => i !== j) })}><Trash2 className="size-3.5 text-destructive" /></Button>
            </div>
            <div className={grid}>
              <label className="space-y-1">Model ID<Input className={inputClass} autoComplete="off" value={model.id} placeholder="model-id" onChange={(e) => updateModel(i, { id: e.target.value })} /></label>
              <label className="space-y-1">Display name<Input className={inputClass} value={model.name ?? ""} placeholder="Optional" onChange={(e) => updateModel(i, { name: e.target.value })} /></label>
              {(["contextWindow", "maxTokens"] as const).map((key) => <label key={key} className="space-y-1">{key === "contextWindow" ? "Context window" : "Max output tokens"}<Input className={inputClass} inputMode="numeric" placeholder="Default" value={model[key] ?? ""} onChange={(e) => {
                const value = e.target.value;
                if (/^\d*$/.test(value) && Number.isSafeInteger(Number(value))) updateModel(i, { [key]: value ? Number(value) : null });
              }} /></label>)}
              <Choice label="Reasoning" busy={busy} value={String(model.reasoning ?? "default")} options={{ default: "Default", true: "Enabled", false: "Disabled" }} change={(v) => updateModel(i, { reasoning: v === "default" ? null : v === "true" })} />
              <Choice label="Input" busy={busy} value={model.input?.join(",") ?? "default"} options={{ default: "Default", text: "Text", "text,image": "Text and images" }} change={(v) => updateModel(i, { input: v === "default" ? null : v.split(",") })} />
            </div>
          </div>)}
        </>}
      </fieldset>
    </div>
    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-card px-3 py-2">
      {error ? <p role="alert" className="min-w-40 flex-1 text-destructive">{error}</p> : <p role="status" className="min-w-40 flex-1 text-muted-foreground">{saved ? "Saved. Restart the local agent to apply changes." : dirty ? "Saving rewrites YAML without comments. Literal keys are stored in plain text." : "Local agent · all projects"}</p>}
      {saved && local && <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await restart(); setSaved(false); } finally { setBusy(false); }
      }}>Restart agent</Button>}
      <Button variant="ghost" size="sm" disabled={busy || (!file && !error)} onClick={() => {
        setFile(undefined); setProviders([]); setIndex(0); setSaved(false); setError(""); onDirtyChange(false); setReload(reload + 1);
      }}>{dirty ? "Discard & reload" : "Reload"}</Button>
      <Button size="sm" disabled={busy || !dirty} onClick={() => void save()}>Save</Button>
    </footer>
  </section>;
}
