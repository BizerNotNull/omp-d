import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import type { ModelGroup, ProviderDraft } from "@/lib/omp/model-providers";
import { cn } from "@/lib/utils";
import { pickerRowClass } from "./picker-styles";

export interface Selection {
  provider: number;
  group: ModelGroup;
  rows: number[];
}

interface Props {
  providers: ProviderDraft[];
  selection: Selection;
  select: (target: Selection, open: boolean) => void;
  addProvider: () => void;
  addModel: (provider: number, group: ModelGroup) => void;
  query: string;
  setQuery: (text: string) => void;
  showEditor: boolean;
}

export function ProviderNavigator({ providers, selection, select, addProvider, addModel, query, setQuery, showEditor }: Props) {
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const tree = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    tree.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selection, showEditor]);
  const needle = query.trim().toLowerCase();
  const activeRows = new Set(selection.rows);
  const list = providers.map((provider, index) => {
    const active = selection.provider === index;
    const match = provider.id.toLowerCase().includes(needle);
    const groups = (["models", "overrides"] as const).map((group) => {
      const items = provider[group];
      const visible = items.flatMap((m, i) => match || m.id.toLowerCase().includes(needle) || m.name?.toLowerCase().includes(needle) ? [i] : []);
      if (!visible.length && (!match || group === "overrides")) return null;
      const selected = active && selection.group === group;
      const all = selected && visible.every((i) => activeRows.has(i));
      const label = group === "models" ? "Models" : "Overrides";
      return <div key={group} className="pl-3">
        <div className="flex items-center gap-2 py-1 pl-2 pr-1 text-[11px] text-muted-foreground">
          {!!visible.length && <input type="checkbox" aria-label={`Select visible ${label.toLowerCase()} in ${provider.id}`} checked={all}
            onChange={() => select({ provider: index, group, rows: all ? [] : visible }, false)} />}
          <span className="flex-1">{label} · {visible.length}</span>
          <Button variant="ghost" size="icon-xs" aria-label={`Add ${group === "models" ? "model" : "override"} to ${provider.id}`} title={`Add ${group === "models" ? "model" : "override"}`} onClick={() => addModel(index, group)}><Plus /></Button>
        </div>
        {visible.map((i) => {
          const item = items[i];
          const checked = selected && activeRows.has(i);
          const title = item.id || (group === "models" ? "New model" : "New override");
          return <div key={i} className={cn("flex min-w-0 items-center rounded-md pl-2", checked ? "bg-sidebar-accent text-sidebar-accent-foreground" : "hover:bg-sidebar-accent/60")}>
            <input type="checkbox" aria-label={`Select ${title}`} checked={checked} onChange={() => {
              const rows = !selected ? [i] : checked ? selection.rows.filter((row) => row !== i) : [...selection.rows, i];
              select({ provider: index, group, rows }, false);
            }} />
            <button type="button" className={cn(pickerRowClass, "flex-1 py-1.5")} title={title} aria-current={checked ? "true" : undefined}
              onClick={() => select({ provider: index, group, rows: [i] }, true)}>
              <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{title}</span>
              {item.contextWindow != null && <span className="text-[10px] tabular-nums text-muted-foreground">{item.contextWindow.toLocaleString()}</span>}
            </button>
          </div>;
        })}
      </div>;
    });
    if (!match && !groups.some(Boolean)) return null;
    const open = !!needle || !collapsed.has(index);
    return <div key={index} className="border-b px-1.5 py-1.5 last:border-b-0">
      <div className={cn("flex min-w-0 items-center rounded-md", active && !activeRows.size ? "bg-sidebar-accent text-sidebar-accent-foreground" : "hover:bg-sidebar-accent/60")}>
        <Button variant="ghost" size="icon-xs" aria-label={`${open ? "Collapse" : "Expand"} ${provider.id}`} aria-expanded={open} disabled={!!needle}
          onClick={() => {
            const next = new Set(collapsed);
            if (open) next.add(index); else next.delete(index);
            setCollapsed(next);
          }}>{open ? <ChevronDown /> : <ChevronRight />}</Button>
        <button type="button" className={cn(pickerRowClass, "flex-1 py-1.5 pl-1 font-medium")} title={provider.id} aria-current={active && !activeRows.size ? "true" : undefined}
          onClick={() => {
            if (!open) { const next = new Set(collapsed); next.delete(index); setCollapsed(next); }
            select({ provider: index, group: "models", rows: [] }, true);
          }}>
          <span className="flex-1 truncate">{provider.id || "New provider"}</span>
          <span className="text-[11px] tabular-nums text-muted-foreground">{provider.models.length + provider.overrides.length}</span>
        </button>
      </div>
      {open && groups}
    </div>;
  });

  return <nav aria-label="Providers and models" className={cn("min-h-0 min-w-0 flex-col bg-sidebar/30 @min-[44rem]:flex @min-[44rem]:w-60 @min-[44rem]:flex-none @min-[44rem]:border-r", showEditor ? "hidden" : "flex flex-1")}>
    <div className="space-y-2 border-b p-2">
      <div className="flex items-center justify-between gap-1"><h3 className="pl-1 font-medium">Providers · {providers.length}</h3>
        <Button variant={providers.length ? "outline" : "default"} size="sm" onClick={addProvider}>Add provider</Button>
      </div>
      {!!providers.length && <SearchInput aria-label="Search providers and models" placeholder="Search providers and models" value={query} onChange={(e) => setQuery(e.target.value)} clear={query ? { label: "Clear search", onClick: () => setQuery("") } : undefined} />}
    </div>
    <div ref={tree} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">{list.some(Boolean) ? list : <p className="p-3 text-muted-foreground">{providers.length ? "No matches" : "No local providers"}</p>}</div>
    {!!selection.rows.length && <Button className="m-2 @min-[44rem]:hidden" onClick={() => select(selection, true)}>Edit selected ({selection.rows.length})</Button>}
  </nav>;
}
