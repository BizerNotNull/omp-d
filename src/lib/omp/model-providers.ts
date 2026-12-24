interface ConfigFields {
  options: Record<string, unknown>;
  headers: { original: string | null; name: string; value?: string }[];
}

export interface ModelDraft extends ConfigFields {
  original: number | null;
  copyFrom?: number;
  id: string;
  name: string | null;
  contextWindow: number | null;
  maxTokens: number | null;
  reasoning: boolean | null;
  input: string[] | null;
}

export interface ProviderDraft extends ConfigFields {
  original: string | null;
  id: string;
  baseUrl: string | null;
  api: string | null;
  auth: string | null;
  hasKey: boolean;
  apiKey?: string;
  models: ModelDraft[];
  overrides: ModelDraft[];
}

export interface ModelFile {
  path: string;
  revision: string;
  providers: ProviderDraft[];
}

export type ModelGroup = "models" | "overrides";

export function newProvider(): ProviderDraft {
  return { original: null, id: "", baseUrl: null, api: "openai-completions", auth: null, hasKey: false,
    models: [], overrides: [], options: {}, headers: [] };
}

export function newModel(id = ""): ModelDraft {
  return { original: null, id, name: null, contextWindow: null, maxTokens: null, reasoning: null,
    input: null, options: {}, headers: [] };
}

export function parseModelIds(text: string, models: ModelDraft[]) {
  const known = new Set(models.map((m) => m.id.trim()));
  const ids: string[] = [];
  let duplicates = 0;
  for (const id of text.split(/[\s,]+/)) {
    if (!id) continue;
    if (known.has(id)) duplicates++;
    else {
      known.add(id);
      ids.push(id);
    }
  }
  return { ids, duplicates };
}

export function duplicateModel(model: ModelDraft, models: ModelDraft[]): ModelDraft {
  const used = new Set(models.map((m) => m.id.trim()));
  const base = `${model.id.trim()}-copy`;
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return { ...model, id, original: null, copyFrom: model.original ?? model.copyFrom };
}

export function serializeProviders(providers: ProviderDraft[]) {
  const clean = (m: ModelDraft) => ({ ...m, id: m.id.trim(), name: m.name?.trim() || null });
  return providers.map((p) => ({ ...p, id: p.id.trim(), baseUrl: p.baseUrl?.trim() || null,
    apiKey: p.apiKey?.trim() || undefined, models: p.models.map(clean), overrides: p.overrides.map(clean) }));
}
