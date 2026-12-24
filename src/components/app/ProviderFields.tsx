import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parseModelIds, type ModelDraft, type ProviderDraft } from "@/lib/omp/model-providers";
import { ModelOptions, providerApis } from "./ModelOptions";
import { SettingsSelect, SettingsSelectOption } from "./SettingsSelect";

const grid = "grid min-w-0 gap-3 @min-[26rem]/fields:grid-cols-2";
const inputClass = "h-8 min-w-0 bg-background font-mono text-xs md:text-xs";
const apiOptions = { default: "Inherit", ...providerApis };
const boolOptions = { default: "Default", true: "Enabled", false: "Disabled" };
const inputs = { default: "Default", text: "Text", "text,image": "Text and images", "text,audio": "Text and audio", "text,image,audio": "Text, images and audio", image: "Images", audio: "Audio", "image,audio": "Images and audio" };

function Choice({ label, value, options, change, busy }: {
  label: string; value: string; options: Record<string, string>; change: (value: string) => void; busy: boolean;
}) {
  const known = Object.hasOwn(options, value);
  return <div className="min-w-0 space-y-1">
    <span>{label}</span>
    <SettingsSelect aria-label={label} className="w-full" disabled={busy} value={value} label={known ? options[value] : value} onValueChange={change}>
      {Object.entries(options).map(([key, text]) => <SettingsSelectOption key={key} value={key}>{text}</SettingsSelectOption>)}
      {!known && value !== "Mixed" && <SettingsSelectOption value={value}>{value}</SettingsSelectOption>}
    </SettingsSelect>
  </div>;
}

export function ProviderFields({ provider: p, update, busy }: {
  provider: ProviderDraft; update: (patch: Partial<ProviderDraft>) => void; busy: boolean;
}) {
  return <>
    <div className={grid}>
      <label className="min-w-0 space-y-1">Provider ID<Input className={inputClass} autoComplete="off" placeholder="my-gateway" value={p.id} onChange={(e) => update({ id: e.target.value })} /></label>
      <Choice label="API" busy={busy} value={p.api ?? "default"} options={apiOptions} change={(api) => update({ api: api === "default" ? null : api })} />
      <label className="min-w-0 space-y-1 @min-[26rem]/fields:col-span-2">Base URL<Input className={inputClass} placeholder="https://api.example.com/v1" autoComplete="off" spellCheck={false} value={p.baseUrl ?? ""} onChange={(e) => update({ baseUrl: e.target.value })} /></label>
      <Choice label="Authentication" busy={busy} value={p.auth ?? "apiKey"} options={{ apiKey: "API key", none: "None", oauth: "OAuth" }} change={(auth) => update({ auth, apiKey: undefined })} />
      {(!p.auth || p.auth === "apiKey") && <label className="min-w-0 space-y-1">API key or environment variable<Input className={inputClass} type="password" autoComplete="new-password" placeholder={p.hasKey ? "Saved · leave blank to keep" : "MY_API_KEY"} value={p.apiKey ?? ""} onChange={(e) => update({ apiKey: e.target.value })} /></label>}
    </div>
    <ModelOptions scope="provider" options={p.options} headers={p.headers} busy={busy} onOptions={(options) => update({ options })} onHeaders={(headers) => update({ headers })} />
  </>;
}

export function ModelFields({ models, update, busy, override }: {
  models: ModelDraft[]; update: (patch: Partial<ModelDraft>) => void; busy: boolean; override: boolean;
}) {
  const first = models[0];
  const single = models.length === 1;
  function common(get: (model: ModelDraft) => string) {
    const value = get(first);
    return models.every((model) => get(model) === value) ? value : "Mixed";
  }
  return <>
    <div className={grid}>
      {single && <>
        <label className="min-w-0 space-y-1">{override ? "Model ID or pattern" : "Model ID"}<Input className={inputClass} autoComplete="off" value={first.id} placeholder={override ? "gpt-*" : "model-id"} onChange={(e) => update({ id: e.target.value })} /></label>
        <label className="min-w-0 space-y-1">Display name<Input className={inputClass} value={first.name ?? ""} placeholder="Optional" onChange={(e) => update({ name: e.target.value })} /></label>
      </>}
      {(["contextWindow", "maxTokens"] as const).map((key) => {
        const value = common((m) => String(m[key] ?? ""));
        return <label key={key} className="min-w-0 space-y-1">{key === "contextWindow" ? "Context window" : "Max output tokens"}<Input className={inputClass} inputMode="numeric" placeholder={value === "Mixed" ? value : "Default"} value={value === "Mixed" ? "" : value} onChange={(e) => {
          const text = e.target.value;
          if (/^\d*$/.test(text) && Number.isSafeInteger(Number(text))) update({ [key]: text ? Number(text) : null });
        }} /></label>;
      })}
      <Choice label="Reasoning" busy={busy} value={common((m) => String(m.reasoning ?? "default"))} options={boolOptions} change={(v) => update({ reasoning: v === "default" ? null : v === "true" })} />
      <Choice label="Input" busy={busy} value={common((m) => m.input?.join(",") ?? "default")} options={inputs} change={(v) => update({ input: v === "default" ? null : v.split(",") })} />
    </div>
    {single ? <ModelOptions scope="model" override={override} options={first.options} headers={first.headers} busy={busy} onOptions={(options) => update({ options })} onHeaders={(headers) => update({ headers })} /> :
      <ul className="divide-y border-y font-mono text-muted-foreground">{models.map((model, i) => <li key={i} className="py-2 [overflow-wrap:anywhere]">{model.id || "New model"}</li>)}</ul>}
  </>;
}

export function BulkAdd({ models, add, cancel }: { models: ModelDraft[]; add: (ids: string[]) => void; cancel: () => void }) {
  const [text, setText] = useState("");
  const { ids, duplicates } = parseModelIds(text, models);
  return <div className="space-y-2">
    <label className="block space-y-1">Model IDs<textarea autoFocus spellCheck={false} className="block min-h-36 w-full resize-y rounded-md border bg-background p-2 font-mono outline-none focus-visible:ring-2 focus-visible:ring-ring" value={text} placeholder="One per line or comma-separated" onChange={(e) => setText(e.target.value)} /></label>
    <div className="flex flex-wrap items-center justify-end gap-2">
      {!!duplicates && <span role="status" className="mr-auto text-muted-foreground">Skipping {duplicates} duplicate{duplicates === 1 ? "" : "s"}</span>}
      <Button size="sm" variant="ghost" onClick={cancel}>Cancel</Button>
      <Button size="sm" disabled={!ids.length} onClick={() => add(ids)}>Add {ids.length} model{ids.length === 1 ? "" : "s"}</Button>
    </div>
  </div>;
}
