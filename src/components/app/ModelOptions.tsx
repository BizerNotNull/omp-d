import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { SettingsSelect, SettingsSelectOption } from "./SettingsSelect";

export const providerApis: Record<string, string> = {
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "openai-codex-responses": "OpenAI Codex Responses",
  "azure-openai-responses": "Azure OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
  "bedrock-converse-stream": "Amazon Bedrock Converse",
  "google-generative-ai": "Google Generative AI",
  "google-vertex": "Google Vertex AI",
  "openrouter-decisions": "OpenRouter Decisions",
  "openai-decisions": "OpenAI Decisions",
  "google-decisions": "Google Decisions",
  "workers-ai-systemone": "Workers AI SystemOne",
  "liquid-systemone": "Liquid SystemOne",
  "nace-systemone": "Nace SystemOne",
  "ollama-systemone": "Ollama SystemOne",
  "subq-systemone": "SubQ SystemOne",
  "stencil-systemone": "Stencil SystemOne",
  "typesafe": "TypeSafe",
};

const modelApis = {
  ...providerApis,
  "openai-images": "OpenAI Images",
  "openrouter-images": "OpenRouter Images",
  "xai-tts": "xAI Text to speech",
  "openai-speech": "OpenAI Text to speech",
  "xiaomi-tts": "Xiaomi Text to speech",
  "openai-embeddings": "OpenAI Embeddings",
  "openrouter-rerank": "OpenRouter Rerank",
  "openrouter-video": "OpenRouter Video",
  "openai-transcriptions": "OpenAI Transcriptions",
  "xai-stt": "xAI Speech to text",
};
const endpointTypes = {
  dynamo: "Dynamo",
  koboldcpp: "KoboldCpp",
  litellm: "LiteLLM",
  "llama.cpp": "llama.cpp",
  "lm-studio": "LM Studio",
  lmdeploy: "LMDeploy",
  localai: "LocalAI",
  "mistral.rs": "mistral.rs",
  "mlx-lm": "MLX-LM",
  ollama: "Ollama",
  openrouter: "OpenRouter",
  sglang: "SGLang",
  tabbyapi: "TabbyAPI",
  "tensorrt-llm": "TensorRT-LLM",
  vllm: "vLLM",
  xinference: "Xinference",
};
const discoveryTypes = {
  ollama: "Ollama",
  "llama.cpp": "llama.cpp",
  "lm-studio": "LM Studio",
  "openai-models-list": "OpenAI models list",
  proxy: "Proxy",
  litellm: "LiteLLM",
  openrouter: "OpenRouter",
  "apple-foundation-models": "Apple Foundation Models",
};
const kinds = {
  chat: "Chat",
  tiny: "Tiny",
  image: "Image generation",
  tts: "Text to speech",
  stt: "Speech to text",
  judge: "Judge",
  embedding: "Embedding",
  rerank: "Rerank",
  video: "Video",
};
const tokenizers = {
  "claude-v3": "Claude v3",
  "claude-v47": "Claude v4.7",
  "claude-v5": "Claude v5",
  "claude-v5-sonnet": "Claude v5 Sonnet",
  qwen3: "Qwen3",
  "deepseek-v3": "DeepSeek V3",
  "kimi-k2": "Kimi K2",
  glm5: "GLM-5",
  qwen2: "Qwen2",
  minimax: "MiniMax",
  llama4: "Llama 4",
  cl100k: "cl100k",
  o200k: "o200k",
  gemma3: "Gemma 3",
  gemma4: "Gemma 4",
  gemini4: "Gemini 4",
};
const thinkingModes = {
  effort: "Effort levels",
  budget: "Token budget",
  "google-level": "Google level",
  "anthropic-adaptive": "Anthropic adaptive",
  "anthropic-budget-effort": "Anthropic budget with effort",
};
const effortLabels: Record<string, string> = {
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  persistent: "Persistent",
};
const efforts = Object.keys(effortLabels);
const standardEfforts = efforts.slice(0, 6);
const standardEffortOptions = Object.fromEntries(standardEfforts.map((effort) => [effort, effortLabels[effort]]));
const sideTurnCaches = { always: "Always", "turn-end": "Turn end", never: "Never" };
const guardrailTraces = { enabled: "Enabled", disabled: "Disabled", enabled_full: "Enabled, full" };
const shapeVariants = [
  "8x8r-bw", "8x8r-sent", "8x8u-bw", "8x8u-sent", "6x6u-bw", "6x6u-sent", "5x8-bw", "5x8-sent",
  "6x12-dim", "8x13-bw", "8on16-bw", "8on22-bw", "11on16-bw", "cjk16-bw", "doc-8on16-bw", "doc-8on16-sent", "doc-8on16-sent-dim",
];
const shapeVariantOptions = Object.fromEntries(shapeVariants.map((variant) => [variant, variant]));
const speechFormats = ["mp3", "wav", "pcm", "opus", "aac", "flac"];
const costFields = [
  { key: "input", label: "Input price" },
  { key: "output", label: "Output price" },
  { key: "cacheRead", label: "Cache read price" },
  { key: "cacheWrite", label: "Cache write price" },
] as const;
const defaultEfforts = ["low", "medium", "high"];

type CompatField =
  | { kind: "flag"; key: string; label: string }
  | { kind: "select"; key: string; label: string; options: Record<string, string> }
  | { kind: "number"; key: string; label: string; integer?: boolean }
  | { kind: "text"; key: string; label: string }
  | { kind: "routing"; key: string; label: string }
  | { kind: "map"; key: string; label: string; levels: string[] };

const compatFields: CompatField[] = [
  { kind: "flag", key: "supportsStore", label: "Supports store" },
  { kind: "flag", key: "supportsDeveloperRole", label: "Supports developer role" },
  { kind: "flag", key: "supportsMultipleSystemMessages", label: "Multiple system messages" },
  { kind: "flag", key: "supportsReasoningEffort", label: "Supports reasoning effort" },
  { kind: "select", key: "maxTokensField", label: "Max tokens field", options: { max_completion_tokens: "max_completion_tokens", max_tokens: "max_tokens" } },
  { kind: "flag", key: "supportsUsageInStreaming", label: "Usage in streaming" },
  { kind: "flag", key: "requiresToolResultName", label: "Tool results need name" },
  { kind: "flag", key: "requiresMistralToolIds", label: "Mistral tool IDs" },
  { kind: "flag", key: "requiresAssistantAfterToolResult", label: "Assistant after tool result" },
  { kind: "flag", key: "requiresThinkingAsText", label: "Thinking as text" },
  { kind: "select", key: "reasoningContentField", label: "Reasoning content field", options: { reasoning_content: "reasoning_content", reasoning: "reasoning", reasoning_text: "reasoning_text" } },
  { kind: "flag", key: "requiresReasoningContentForToolCalls", label: "Reasoning content for tool calls" },
  { kind: "flag", key: "allowsSyntheticReasoningContentForToolCalls", label: "Synthetic reasoning for tool calls" },
  { kind: "flag", key: "requiresAssistantContentForToolCalls", label: "Assistant content for tool calls" },
  { kind: "flag", key: "supportsToolChoice", label: "Supports tool choice" },
  { kind: "flag", key: "supportsForcedToolChoice", label: "Forced tool choice" },
  { kind: "flag", key: "disableReasoningOnForcedToolChoice", label: "No reasoning on forced tool choice" },
  { kind: "flag", key: "disableReasoningOnToolChoice", label: "No reasoning on tool choice" },
  { kind: "flag", key: "disableReasoningWithTools", label: "No reasoning with tools" },
  { kind: "select", key: "thinkingFormat", label: "Thinking format", options: { openai: "OpenAI", openrouter: "OpenRouter", zai: "Z.AI", kimi: "Kimi", qwen: "Qwen", "qwen-chat-template": "Qwen chat template", "chat-template": "Chat template" } },
  { kind: "select", key: "reasoningDisableMode", label: "Reasoning disable mode", options: { omit: "Omit", "lowest-effort": "Lowest effort", "none-effort": "None effort", "openrouter-enabled-false": "OpenRouter enabled: false", "cline-enabled-false": "Cline enabled: false", "venice-disable-thinking": "Venice disable thinking", "zai-thinking-disabled": "Z.AI thinking disabled", "qwen-enable-thinking-false": "Qwen enable_thinking: false", "qwen-template-false": "Qwen template false", "chat-template-thinking-false": "Chat template thinking false" } },
  { kind: "flag", key: "qwenTemplateReasoningEffort", label: "Qwen template reasoning effort" },
  { kind: "map", key: "reasoningEffortMap", label: "Reasoning effort map", levels: standardEfforts },
  { kind: "routing", key: "openRouterRouting", label: "OpenRouter routing" },
  { kind: "routing", key: "vercelGatewayRouting", label: "Vercel gateway routing" },
  { kind: "select", key: "cacheControlFormat", label: "Cache control format", options: { anthropic: "Anthropic" } },
  { kind: "text", key: "promptCacheSessionHeader", label: "Prompt cache session header" },
  { kind: "text", key: "sessionHeader", label: "Session header" },
  { kind: "flag", key: "supportsStrictMode", label: "Supports strict mode" },
  { kind: "select", key: "toolStrictMode", label: "Tool strict mode", options: { all_strict: "All strict", none: "None" } },
  { kind: "number", key: "streamIdleTimeoutMs", label: "Stream idle timeout (ms)" },
  { kind: "select", key: "streamMarkupHealingPattern", label: "Stream markup healing", options: { kimi: "Kimi", dsml: "DSML", qwen: "Qwen", thinking: "Thinking" } },
  { kind: "flag", key: "supportsPromptCacheBreakpoints", label: "Prompt cache breakpoints" },
  { kind: "flag", key: "supportsLongPromptCacheRetention", label: "Long prompt cache retention" },
  { kind: "flag", key: "supportsReasoningParams", label: "Reasoning params" },
  { kind: "flag", key: "supportsReasoningSummary", label: "Reasoning summary" },
  { kind: "flag", key: "encryptedReasoningTrace", label: "Encrypted reasoning trace" },
  { kind: "flag", key: "statefulResponses", label: "Stateful responses" },
  { kind: "flag", key: "alwaysSendMaxTokens", label: "Always send max tokens" },
  { kind: "flag", key: "strictResponsesPairing", label: "Strict responses pairing" },
  { kind: "flag", key: "supportsImageDetailOriginal", label: "Image detail original" },
  { kind: "flag", key: "supportsConfigurationUpdate", label: "Configuration update" },
  { kind: "flag", key: "supportsSteering", label: "Supports steering" },
  { kind: "flag", key: "uncachedInstructions", label: "Uncached instructions" },
  { kind: "flag", key: "stripImageInput", label: "Strip image input" },
  { kind: "flag", key: "neutralizeDeepseekSpecialTokens", label: "Neutralize DeepSeek tokens" },
  { kind: "flag", key: "supportsContextManagement", label: "Context management" },
  { kind: "flag", key: "supportsNoneToolChoice", label: "None tool choice" },
  { kind: "flag", key: "supportsEagerToolInputStreaming", label: "Eager tool input streaming" },
  { kind: "flag", key: "allowAnthropicHeaderOverrides", label: "Allow Anthropic header overrides" },
  { kind: "flag", key: "requiresToolResultId", label: "Tool results need ID" },
  { kind: "flag", key: "replayUnsignedThinking", label: "Replay unsigned thinking" },
  { kind: "flag", key: "bedrockMessagesApi", label: "Bedrock messages API" },
  { kind: "flag", key: "requiresThinkingPresence", label: "Requires thinking presence" },
  { kind: "select", key: "promptCacheMode", label: "Prompt cache mode", options: { none: "None", automatic: "Automatic", explicit: "Explicit" } },
  { kind: "number", key: "promptCacheMinimumTokens", label: "Prompt cache min tokens", integer: true },
  { kind: "number", key: "promptCacheMaximumCheckpoints", label: "Prompt cache max checkpoints", integer: true },
  { kind: "flag", key: "supportsThinkingBindingControls", label: "Thinking binding controls" },
];

const inputClass = "h-7 min-w-0 bg-background font-mono text-[11px] md:text-[11px]";

type Header = { original: string | null; name: string; value?: string };

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function countRecord(value: unknown) {
  return Object.values(record(value)).filter((entry) => entry !== undefined).length;
}

function countKeys(values: Record<string, unknown>, keys: string[]) {
  return keys.filter((key) => values[key] !== undefined).length;
}

function Group({ title, count, open, onOpenChange, busy, children }: {
  title: string; count: number; open: boolean; onOpenChange: (open: boolean) => void; busy: boolean; children: ReactNode;
}) {
  return <Collapsible open={open} onOpenChange={onOpenChange} disabled={busy} className="rounded-lg border bg-card">
    <CollapsibleTrigger className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <ChevronRight aria-hidden="true" className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
      <span className="min-w-0 flex-1 truncate" title={title}>{title}</span>
      {count > 0 && <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground tabular-nums">{count}</span>}
    </CollapsibleTrigger>
    <CollapsibleContent className="min-h-0 space-y-2 border-t px-2 py-2">
      {children}
    </CollapsibleContent>
  </Collapsible>;
}

function TextField({ label, value, onChange, busy, placeholder }: {
  label: string; value: unknown; onChange: (value: string) => void; busy: boolean; placeholder?: string;
}) {
  return <label className="block min-w-0 space-y-1">
    <span className="block truncate text-[11px] text-muted-foreground" title={label}>{label}</span>
    <Input aria-label={label} className={inputClass} autoComplete="off" spellCheck={false} placeholder={placeholder ?? "Default"} disabled={busy}
      value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />
  </label>;
}

function CommaListField({ label, value, onChange, busy }: {
  label: string; value: string; onChange: (value: string) => void; busy: boolean;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft((current) => {
      const parsed = current.split(",").map((entry) => entry.trim()).filter(Boolean).join(", ");
      return parsed === value ? current : value;
    });
  }, [value]);
  return <div className="flex items-center gap-1.5">
    <span className="w-12 shrink-0 text-[11px] text-muted-foreground">{label}</span>
    <Input aria-label={label} className="h-6 min-w-0 flex-1 px-1.5 font-mono text-[11px] md:text-[11px]" autoComplete="off" spellCheck={false}
      placeholder="Comma-separated" disabled={busy} value={draft} onChange={(event) => {
        setDraft(event.target.value);
        onChange(event.target.value.split(",").map((entry) => entry.trim()).filter(Boolean).join(", "));
      }} />
  </div>;
}

function NumberField({ label, value, onChange, busy, integer = false }: {
  label: string; value: unknown; onChange: (value: number | undefined) => void; busy: boolean; integer?: boolean;
}) {
  const number = typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const [draft, setDraft] = useState(number === undefined ? "" : String(number));
  useEffect(() => {
    setDraft((current) => {
      const parsed = current === "" ? undefined : Number(current);
      return parsed === number ? current : number === undefined ? "" : String(number);
    });
  }, [number]);
  return <label className="block min-w-0 space-y-1">
    <span className="block truncate text-[11px] text-muted-foreground" title={label}>{label}</span>
    <Input aria-label={label} className={inputClass} autoComplete="off" inputMode={integer ? "numeric" : "decimal"} placeholder="Default" disabled={busy}
      value={draft} onChange={(event) => {
        const text = event.target.value;
        if (!(integer ? /^\d*$/ : /^\d*\.?\d*$/).test(text)) return;
        setDraft(text);
        const parsed = text === "" ? undefined : Number(text);
        onChange(parsed === undefined || Number.isFinite(parsed) ? parsed : undefined);
      }} />
  </label>;
}

function Choice({ label, value, options, unset, onChange, busy, inline = false }: {
  label: string; value: unknown; options: Record<string, string>; unset: string;
  onChange: (value: string | undefined) => void; busy: boolean; inline?: boolean;
}) {
  const selected = typeof value === "string" ? value : "";
  const known = selected !== "" && Object.hasOwn(options, selected);
  const select = <SettingsSelect aria-label={label} className={inline ? "h-6 w-36 shrink-0 px-1.5 text-[11px]" : "w-full"} disabled={busy}
    value={selected || "unset"} label={known ? options[selected] : selected || unset}
    onValueChange={(next) => onChange(next === "unset" ? undefined : next)}>
    <SettingsSelectOption value="unset">{unset}</SettingsSelectOption>
    {Object.entries(options).map(([key, text]) => <SettingsSelectOption key={key} value={key}>{text}</SettingsSelectOption>)}
    {selected !== "" && !known && <SettingsSelectOption value={selected}>{selected}</SettingsSelectOption>}
  </SettingsSelect>;
  return inline
    ? <div className="flex min-h-6 items-center gap-1.5"><span className="min-w-0 flex-1 truncate text-[11px]" title={label}>{label}</span>{select}</div>
    : <div className="min-w-0 space-y-1"><span className="block truncate text-[11px] text-muted-foreground" title={label}>{label}</span>{select}</div>;
}

function Flag({ label, value, onChange, busy, disabled = false }: {
  label: string; value: unknown; onChange: (value: boolean | undefined) => void; busy: boolean; disabled?: boolean;
}) {
  return <div className="flex min-h-6 items-center gap-1">
    <span className={cn("min-w-0 flex-1 truncate text-[11px]", disabled ? "text-muted-foreground" : undefined)} title={label}>{label}</span>
    {value !== undefined && <Button type="button" size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label={`Remove ${label} override`} title="Remove override" disabled={busy} onClick={() => onChange(undefined)}><X aria-hidden="true" className="size-3" /></Button>}
    <Switch size="sm" aria-label={label} checked={value === true} disabled={busy || disabled} onCheckedChange={(checked) => onChange(checked)} />
  </div>;
}

export function ModelOptions({ scope, options, headers, onOptions, onHeaders, busy, override = false }: {
  scope: "provider" | "model";
  options: Record<string, unknown>;
  headers: Header[];
  onOptions: (next: Record<string, unknown>) => void;
  onHeaders: (next: Header[]) => void;
  busy: boolean;
  override?: boolean;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>((): Record<string, boolean> => scope === "provider" ? { endpoint: true } : { serving: true });
  const [compatSearch, setCompatSearch] = useState("");

  function setOption(key: string, value: unknown) {
    const next = { ...options };
    if (value === undefined) delete next[key];
    else next[key] = value;
    onOptions(next);
  }
  function setNested(parent: string, key: string, value: unknown) {
    const next = { ...record(options[parent]) };
    if (value === undefined) delete next[key];
    else next[key] = value;
    setOption(parent, Object.keys(next).length ? next : undefined);
  }
  function group(id: string, title: string, count: number, children: ReactNode) {
    return <Group key={id} title={title} count={count} busy={busy} open={expanded[id] ?? false}
      onOpenChange={(open) => setExpanded((current) => ({ ...current, [id]: open }))}>{children}</Group>;
  }

  const thinking = record(options.thinking);
  const min = standardEfforts.indexOf(String(thinking.minLevel));
  const max = standardEfforts.indexOf(String(thinking.maxLevel));
  const thinkingEfforts = thinking.efforts || thinking.levels ? stringList(thinking.efforts ?? thinking.levels)
    : min >= 0 && max >= min ? standardEfforts.slice(min, max + 1) : [];
  const speechFormatList = stringList(options.speechFormats);
  const compat = record(options.compat);
  const discovery = record(options.discovery);
  const remoteCompaction = record(options.remoteCompaction);
  const snapcompactShape = record(options.snapcompactShape);
  const cost = record(options.cost);
  const promptCache = record(options.promptCache);
  const search = compatSearch.trim().toLowerCase();
  const visibleCompat = search ? compatFields.filter((field) => {
    const text = field.kind === "map" ? `${field.label} ${field.key} ${field.levels.join(" ")}` : `${field.label} ${field.key}`;
    return text.toLowerCase().includes(search);
  }) : compatFields;

  function chooseDiscoveryType(type: string | undefined) {
    if (!type) return setOption("discovery", undefined);
    const next: Record<string, unknown> = { ...discovery, type };
    if (type !== "openai-models-list") delete next.injectV1;
    if (type !== "openai-models-list" && type !== "lm-studio" && type !== "proxy") delete next.advertisedReasoning;
    setOption("discovery", Object.keys(next).length ? next : undefined);
  }
  function setThinking(patch: Record<string, unknown>) {
    const next = { ...thinking };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    setOption("thinking", Object.keys(next).length ? next : undefined);
  }
  function chooseThinkingMode(mode: string | undefined) {
    if (mode === undefined) {
      setOption("thinking", undefined);
      return;
    }
    setOption("thinking", { ...thinking, mode, efforts: thinkingEfforts.length ? thinkingEfforts : defaultEfforts });
  }
  function toggleEffort(effort: string) {
    const next = thinkingEfforts.includes(effort) ? thinkingEfforts.filter((entry) => entry !== effort) : efforts.filter((entry) => entry === effort || thinkingEfforts.includes(entry));
    if (next.length) setThinking({ efforts: next, minLevel: undefined, maxLevel: undefined, levels: undefined,
      defaultLevel: next.includes(String(thinking.defaultLevel)) ? thinking.defaultLevel : undefined });
  }
  function setCost(key: string, value: number | undefined) {
    const next = { ...cost };
    if (value === undefined) {
      if (override) delete next[key];
      else next[key] = 0;
    } else {
      next[key] = value;
      if (!override) for (const field of costFields) if (typeof next[field.key] !== "number") next[field.key] = 0;
    }
    setOption("cost", Object.keys(next).length ? next : undefined);
  }
  function setPromptCache(key: string, value: number | undefined) {
    const next = { ...promptCache };
    if (value === undefined) delete next[key];
    else next[key] = value;
    setOption("promptCache", Object.keys(next).length ? next : undefined);
  }
  function updateHeader(index: number, patch: Partial<Header>) {
    onHeaders(headers.map((header, position) => position === index ? { ...header, ...patch } : header));
  }
  function toggleFormat(format: string) {
    const current = stringList(options.speechFormats);
    const next = current.includes(format) ? current.filter((entry) => entry !== format) : [...current, format];
    setOption("speechFormats", next.length ? next : undefined);
  }

  const compatRows = !expanded.compat ? null : visibleCompat.length ? visibleCompat.map((field) => {
    if (field.kind === "flag") return <Flag key={field.key} label={field.label} value={compat[field.key]} busy={busy}
      onChange={(value) => setNested("compat", field.key, value)} />;
    if (field.kind === "select") return <Choice key={field.key} inline label={field.label} value={compat[field.key]} options={field.options}
      unset="Default" busy={busy} onChange={(value) => setNested("compat", field.key, value)} />;
    if (field.kind === "number") return <NumberField key={field.key} label={field.label} value={compat[field.key]} integer={field.integer} busy={busy}
      onChange={(value) => setNested("compat", field.key, value)} />;
    if (field.kind === "routing") {
      const routing = record(compat[field.key]);
      return <div key={field.key} className="space-y-0.5 py-0.5">
        <span className="block truncate text-[11px] text-muted-foreground" title={field.label}>{field.label}</span>
        {(["only", "order"] as const).map((part) => <CommaListField key={part} label={part === "only" ? "Only" : "Order"}
          value={stringList(routing[part]).join(", ")} busy={busy} onChange={(text) => {
            const list = text === "" ? [] : text.split(", ").filter(Boolean);
            const next = { ...record(compat[field.key]) };
            if (list.length) next[part] = list;
            else delete next[part];
            setNested("compat", field.key, Object.keys(next).length ? next : undefined);
          }} />)}
      </div>;
    }
    if (field.kind === "map") {
      const map = record(compat[field.key]);
      return <div key={field.key} className="space-y-0.5 py-0.5">
        <span className="block truncate text-[11px] text-muted-foreground" title={field.label}>{field.label}</span>
        {field.levels.map((level) => {
          const entry = map[level];
          return <div key={level} className="flex items-center gap-1.5">
            <span className="w-12 shrink-0 text-[11px] text-muted-foreground">{effortLabels[level]}</span>
            <Input aria-label={`${field.label} ${level}`} className="h-6 min-w-0 flex-1 px-1.5 font-mono text-[11px] md:text-[11px]" autoComplete="off" spellCheck={false}
              placeholder="Default" disabled={busy} value={typeof entry === "string" ? entry : ""} onChange={(event) => {
                const next = { ...record(compat[field.key]) };
                if (event.target.value === "") delete next[level];
                else next[level] = event.target.value;
                setNested("compat", field.key, Object.keys(next).length ? next : undefined);
              }} />
          </div>;
        })}
      </div>;
    }
    return <TextField key={field.key} label={field.label} value={compat[field.key]} busy={busy}
      onChange={(value) => setNested("compat", field.key, value === "" ? undefined : value)} />;
  }) : <p className="py-1 text-[11px] text-muted-foreground">No matches</p>;

  function compatGroup(id: string) {
    return group(id, "Compat", countRecord(compat), <>
      <SearchInput aria-label="Search compat options" placeholder="Search compat options" value={compatSearch} onChange={(event) => setCompatSearch(event.target.value)}
        clear={compatSearch ? { label: "Clear compat search", onClick: () => setCompatSearch("") } : undefined} />
      <div className="max-h-64 space-y-0.5 overflow-y-auto overscroll-contain pr-0.5">{compatRows}</div>
    </>);
  }

  const headerGroup = group("headers", "Headers", headers.length, <>
    {headers.length === 0 && <p className="text-[11px] text-muted-foreground">No custom headers</p>}
    {headers.map((header, index) => <div key={index} className="space-y-1 rounded-md border bg-background/60 p-1.5">
      <div className="flex items-center gap-1">
        <Input aria-label={`Header ${index + 1} name`} className={cn(inputClass, "flex-1")} autoComplete="off" spellCheck={false} placeholder="X-Header" disabled={busy}
          value={header.name} onChange={(event) => updateHeader(index, { name: event.target.value })} />
        <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove header ${header.name || index + 1}`} title="Remove header" disabled={busy}
          onClick={() => onHeaders(headers.filter((_, position) => position !== index))}><Trash2 aria-hidden="true" className="text-destructive" /></Button>
      </div>
      <Input aria-label={`Header ${index + 1} value`} className={inputClass} type="password" autoComplete="new-password" spellCheck={false} disabled={busy}
        placeholder={header.original ? "Saved · leave blank to keep" : "Value"} value={header.value ?? ""}
        onChange={(event) => updateHeader(index, { value: event.target.value === "" ? undefined : event.target.value })} />
    </div>)}
    <Button type="button" size="sm" variant="outline" disabled={busy}
      onClick={() => onHeaders([...headers, { original: null, name: "" }])}><Plus aria-hidden="true" /> Add header</Button>
  </>);

  if (scope === "provider") {
    return <div className="min-w-0 space-y-2">
      {group("endpoint", "Endpoint", countKeys(options, ["type", "transport", "authHeader", "disableStrictTools"]), <>
        <Choice label="Endpoint type" value={options.type} options={endpointTypes} unset="Auto-detect" busy={busy} onChange={(value) => setOption("type", value)} />
        <Choice label="Transport" value={options.transport} options={{ "pi-native": "Pi native" }} unset="SDK default" busy={busy} onChange={(value) => setOption("transport", value)} />
        <Flag label="Auth header" value={options.authHeader} busy={busy} onChange={(value) => setOption("authHeader", value)} />
        <Flag label="Disable strict tools" value={options.disableStrictTools} busy={busy} onChange={(value) => setOption("disableStrictTools", value)} />
      </>)}
      {group("discovery", "Discovery", countRecord(discovery), <>
        <Choice label="Discovery type" value={discovery.type} options={discoveryTypes} unset="None" busy={busy} onChange={chooseDiscoveryType} />
        <NumberField label="Timeout (ms)" value={discovery.timeoutMs} busy={busy || !discovery.type} onChange={(value) => setNested("discovery", "timeoutMs", value)} />
        <Flag label="Inject /v1" value={discovery.injectV1} busy={busy} disabled={discovery.type !== "openai-models-list"}
          onChange={(value) => setNested("discovery", "injectV1", value)} />
        <Flag label="Advertised reasoning" value={discovery.advertisedReasoning} busy={busy}
          disabled={discovery.type !== "openai-models-list" && discovery.type !== "lm-studio" && discovery.type !== "proxy"}
          onChange={(value) => setNested("discovery", "advertisedReasoning", value)} />
      </>)}
      {group("guardrails", "Bedrock guardrails", countKeys(options, ["guardrailIdentifier", "guardrailVersion", "guardrailTrace"]), <>
        <TextField label="Guardrail identifier" value={options.guardrailIdentifier} busy={busy} placeholder="ID or ARN"
          onChange={(value) => setOption("guardrailIdentifier", value === "" ? undefined : value)} />
        <TextField label="Guardrail version" value={options.guardrailVersion} busy={busy} placeholder="DRAFT"
          onChange={(value) => setOption("guardrailVersion", value === "" ? undefined : value)} />
        <Choice label="Guardrail trace" value={options.guardrailTrace} options={guardrailTraces} unset="Default" busy={busy}
          onChange={(value) => setOption("guardrailTrace", value)} />
      </>)}
      {group("remoteCompaction", "Remote compaction", countRecord(remoteCompaction), <>
        <Flag label="Enabled" value={remoteCompaction.enabled} busy={busy} onChange={(value) => setNested("remoteCompaction", "enabled", value)} />
        <Choice label="API" value={remoteCompaction.api} options={providerApis} unset="Default" busy={busy} onChange={(value) => setNested("remoteCompaction", "api", value)} />
        <TextField label="Endpoint" value={remoteCompaction.endpoint} busy={busy} placeholder="https://…" onChange={(value) => setNested("remoteCompaction", "endpoint", value === "" ? undefined : value)} />
        <TextField label="Model" value={remoteCompaction.model} busy={busy} onChange={(value) => setNested("remoteCompaction", "model", value === "" ? undefined : value)} />
        <Flag label="V2 streaming" value={remoteCompaction.v2StreamingEnabled} busy={busy} onChange={(value) => setNested("remoteCompaction", "v2StreamingEnabled", value)} />
        <TextField label="V2 endpoint" value={remoteCompaction.v2Endpoint} busy={busy} placeholder="https://…" onChange={(value) => setNested("remoteCompaction", "v2Endpoint", value === "" ? undefined : value)} />
        <TextField label="Streaming endpoint" value={remoteCompaction.streamingEndpoint} busy={busy} placeholder="https://…" onChange={(value) => setNested("remoteCompaction", "streamingEndpoint", value === "" ? undefined : value)} />
      </>)}
      {compatGroup("compat")}
      {headerGroup}
    </div>;
  }

  return <div className="min-w-0 space-y-2">
    {group("serving", "Serving", countKeys(options, override ? ["api", "kind"] : ["api", "kind", "baseUrl"]), <>
      <Choice label="Model API" value={options.api} options={modelApis} unset="Inherit" busy={busy} onChange={(value) => setOption("api", value)} />
      <Choice label="Kind" value={options.kind} options={kinds} unset="Default (chat)" busy={busy} onChange={(value) => setOption("kind", value)} />
      {!override && <TextField label="Base URL" value={options.baseUrl} busy={busy} placeholder="https://api.example.com/v1"
        onChange={(value) => setOption("baseUrl", value === "" ? undefined : value)} />}
    </>)}
    {group("thinking", "Thinking", countRecord(thinking), <>
      <Choice label="Thinking mode" value={thinking.mode} options={thinkingModes} unset="Unset" busy={busy} onChange={chooseThinkingMode} />
      <div className="min-w-0 space-y-1">
        <span className="block text-[11px] text-muted-foreground">Efforts</span>
        <div className="flex flex-wrap gap-1">
          {efforts.map((effort) => {
            const selected = thinkingEfforts.includes(effort);
            return <Button key={effort} type="button" size="xs" aria-pressed={selected} disabled={busy || thinking.mode === undefined || (selected && thinkingEfforts.length === 1)}
              variant={selected ? "secondary" : "outline"} className="px-1.5" onClick={() => toggleEffort(effort)}>{effortLabels[effort]}</Button>;
          })}
        </div>
      </div>
      <Choice label="Default level" value={thinking.defaultLevel} options={standardEffortOptions}
        unset="Default" busy={busy || !thinking.mode} onChange={(value) => setThinking({ defaultLevel: value })} />
      <Flag label="Supports display" value={thinking.supportsDisplay} busy={busy || !thinking.mode} onChange={(value) => setThinking({ supportsDisplay: value })} />
      <Flag label="Requires effort" value={thinking.requiresEffort} busy={busy || !thinking.mode} onChange={(value) => setThinking({ requiresEffort: value })} />
      {Boolean(thinking.mode) && <details>
        <summary className="cursor-pointer py-1">Effort mapping</summary>
        <div className="grid grid-cols-2 gap-2">{standardEfforts.map((level) => <TextField key={level} label={effortLabels[level]} value={record(thinking.effortMap)[level]} busy={busy} onChange={(value) => {
          const map = { ...record(thinking.effortMap) };
          if (value) map[level] = value;
          else delete map[level];
          setThinking({ effortMap: Object.keys(map).length ? map : undefined });
        }} />)}</div>
      </details>}
    </>)}
    {group("capabilities", "Capabilities", countKeys(options, ["tokenizer", "supportsTools", "imageInputDecoder", "imageCountBudget", "maxContextWindow", "omitMaxOutputTokens", "sideTurnCache", "preferWebsockets"]), <>
      <Choice label="Tokenizer" value={options.tokenizer} options={tokenizers} unset="Auto" busy={busy} onChange={(value) => setOption("tokenizer", value)} />
      <Flag label="Supports tools" value={options.supportsTools} busy={busy} onChange={(value) => setOption("supportsTools", value)} />
      <Choice label="Image decoder" value={options.imageInputDecoder} options={{ stb: "STB" }} unset="Default" busy={busy} onChange={(value) => setOption("imageInputDecoder", value)} />
      <NumberField label="Image count budget" value={options.imageCountBudget} integer busy={busy} onChange={(value) => setOption("imageCountBudget", value)} />
      <NumberField label="Max context window" value={options.maxContextWindow} integer busy={busy} onChange={(value) => setOption("maxContextWindow", value)} />
      <Flag label="Omit max output tokens" value={options.omitMaxOutputTokens} busy={busy} onChange={(value) => setOption("omitMaxOutputTokens", value)} />
      <Choice label="Side turn cache" value={options.sideTurnCache} options={sideTurnCaches} unset="Default" busy={busy} onChange={(value) => setOption("sideTurnCache", value)} />
      <Flag label="Prefer WebSockets" value={options.preferWebsockets} busy={busy} onChange={(value) => setOption("preferWebsockets", value)} />
    </>)}
    {group("pricing", "Pricing", countRecord(cost) + countRecord(promptCache) + (options.premiumMultiplier === undefined ? 0 : 1), <>
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground">USD per million tokens</span>
        {options.cost !== undefined && <Button size="xs" variant="ghost" disabled={busy} onClick={() => setOption("cost", undefined)}>Reset costs</Button>}
      </div>
      <div className="grid grid-cols-2 gap-2">{costFields.map((field) => <NumberField key={field.key} label={field.label} value={cost[field.key]} busy={busy}
        onChange={(value) => setCost(field.key, value)} />)}</div>
      <NumberField label="Premium multiplier" value={options.premiumMultiplier} busy={busy} onChange={(value) => setOption("premiumMultiplier", value)} />
      <NumberField label="Short cache" value={promptCache.short} busy={busy} onChange={(value) => setPromptCache("short", value)} />
      <NumberField label="Long cache" value={promptCache.long} busy={busy} onChange={(value) => setPromptCache("long", value)} />
    </>)}
    {group("speech", "Speech", countKeys(options, ["voice", "speechFormats"]), <>
      <TextField label="Voice" value={options.voice} busy={busy} onChange={(value) => setOption("voice", value === "" ? undefined : value)} />
      <div className="min-w-0 space-y-1">
        <span className="block text-[11px] text-muted-foreground">Formats</span>
        <div className="flex flex-wrap gap-1">
          {speechFormats.map((format) => {
            const selected = speechFormatList.includes(format);
            return <Button key={format} type="button" size="xs" aria-pressed={selected} variant={selected ? "secondary" : "outline"} className="px-1.5"
              disabled={busy} onClick={() => toggleFormat(format)}>{format.toUpperCase()}</Button>;
          })}
        </div>
      </div>
    </>)}
    {compatGroup("compat")}
    {group("compaction", "Compaction", countKeys(options, ["contextPromotionTarget", "compactionModel"]) + countRecord(remoteCompaction), <>
      <TextField label="Context promotion target" value={options.contextPromotionTarget} busy={busy}
        onChange={(value) => setOption("contextPromotionTarget", value === "" ? undefined : value)} />
      <TextField label="Compaction model" value={options.compactionModel} busy={busy}
        onChange={(value) => setOption("compactionModel", value === "" ? undefined : value)} />
      <Flag label="Remote compaction" value={remoteCompaction.enabled} busy={busy} onChange={(value) => setNested("remoteCompaction", "enabled", value)} />
      <Choice label="API" value={remoteCompaction.api} options={providerApis} unset="Default" busy={busy} onChange={(value) => setNested("remoteCompaction", "api", value)} />
      <TextField label="Endpoint" value={remoteCompaction.endpoint} busy={busy} placeholder="https://…" onChange={(value) => setNested("remoteCompaction", "endpoint", value === "" ? undefined : value)} />
      <TextField label="Model" value={remoteCompaction.model} busy={busy} onChange={(value) => setNested("remoteCompaction", "model", value === "" ? undefined : value)} />
      <Flag label="V2 streaming" value={remoteCompaction.v2StreamingEnabled} busy={busy} onChange={(value) => setNested("remoteCompaction", "v2StreamingEnabled", value)} />
      <TextField label="V2 endpoint" value={remoteCompaction.v2Endpoint} busy={busy} placeholder="https://…" onChange={(value) => setNested("remoteCompaction", "v2Endpoint", value === "" ? undefined : value)} />
      <TextField label="Streaming endpoint" value={remoteCompaction.streamingEndpoint} busy={busy} placeholder="https://…" onChange={(value) => setNested("remoteCompaction", "streamingEndpoint", value === "" ? undefined : value)} />
    </>)}
    {group("snapcompact", "Snapcompact", countRecord(snapcompactShape), <>
      <Choice label="Shape variant" value={snapcompactShape.variant} options={shapeVariantOptions} unset="Default" busy={busy}
        onChange={(value) => value ? setNested("snapcompactShape", "variant", value) : setOption("snapcompactShape", undefined)} />
      <NumberField label="Frame size" value={snapcompactShape.frameSize} integer busy={busy || !snapcompactShape.variant}
        onChange={(value) => setNested("snapcompactShape", "frameSize", value)} />
    </>)}
    {headerGroup}
  </div>;
}