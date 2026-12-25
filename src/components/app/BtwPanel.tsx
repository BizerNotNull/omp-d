import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, LoaderCircle, MessageSquareText, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useRuntimeStore } from "@/lib/omp/runtime-context";
import type { BtwRecord } from "@/lib/omp/types";
import { ContentImage } from "./ContentImage";
import { Markdown } from "./Markdown";

function AsideCard({ active }: { active: boolean }) {
  const aside = useRuntimeStore((state) => state.aside);
  const record = useRuntimeStore((state) => state.aside?.recordId
    ? state.btwRecords.find((entry) => entry.id === state.aside?.recordId) : undefined);
  const cwd = useRuntimeStore((state) => state.cwd);
  const toggle = useRuntimeStore((state) => state.toggleAside);
  const dismiss = useRuntimeStore((state) => state.dismissAside);
  const cancel = useRuntimeStore((state) => state.cancelBtw);
  useEffect(() => {
    if (!active) return;
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || event.code !== "KeyS" || (event.target instanceof Element && event.target.closest(".xterm, [role=dialog]"))) return;
      event.preventDefault();
      toggle();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, toggle]);
  if (!aside) return null;
  const turn = aside.turn ? record?.followUps?.[aside.turn - 1] : record;
  const running = !aside.delivery && (!turn || turn.status === "running");
  const Fold = aside.folded ? ChevronRight : ChevronDown;
  const status = aside.delivery === "sent" ? "Sent to the agent as you wrote it"
    : aside.delivery === "sending" ? "Sending to the agent…"
    : aside.delivery === "returned" ? "Returned to draft"
    : turn?.status === "cancelled" ? "Stopped" : undefined;
  const answer = turn?.answer.replace(/<inject>[\s\S]*?(?:<\/inject>|$)/g, "").trim();
  return (
    <section aria-label="Aside" className="mb-2 min-w-0 border-l-2 border-sky-500 pl-2 text-xs">
      <div className="flex items-center gap-1">
        <button type="button" aria-expanded={!aside.folded} aria-keyshortcuts="Alt+S" onClick={toggle}
          title={aside.folded ? "Expand aside (Alt+S)" : "Collapse aside (Alt+S)"}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm py-1 text-left hover:bg-muted">
          <span className="flex shrink-0 items-center gap-1 font-medium text-sky-600 dark:text-sky-400">
            <MessageSquareText className="size-3.5" />aside
          </span>
          <span className="min-w-0 flex-1 truncate">{aside.folded && aside.question}</span>
          {running && <LoaderCircle className="size-3.5 shrink-0 animate-spin" />}
          {aside.queued > 0 && <span className="shrink-0">{aside.queued} queued</span>}
          {status && <span role="status" className="max-w-[45%] truncate text-muted-foreground" title={status}>{status}</span>}
          <kbd className="hidden shrink-0 text-muted-foreground sm:inline">Alt+S</kbd>
          <Fold className="size-3.5 shrink-0" />
        </button>
        <Button size="icon-xs" variant="ghost" disabled={running ? !turn : aside.delivery === "sending"}
          aria-label={running ? "Stop aside" : "Dismiss aside"} onClick={() => running ? void cancel() : dismiss()}>
          {running ? <Square /> : <X />}
        </Button>
      </div>
      {!aside.folded && (
        <div className="max-h-[30vh] overflow-y-auto wrap-anywhere">
          <p className="whitespace-pre-wrap text-muted-foreground">{aside.question}</p>
          {answer && <Markdown className="btw-markdown" text={answer} streaming={running} cwd={cwd} />}
          {turn?.error && <p role="alert" className="text-destructive">{turn.error}</p>}
        </div>
      )}
    </section>
  );
}

export function BtwPanel({ active }: { active: boolean }) {
  const view = useRuntimeStore((state) => state.btwView);
  const records = useRuntimeStore((state) => state.btwRecords);
  const runningId = useRuntimeStore((state) => state.btwRunningId);
  const starting = useRuntimeStore((state) => state.btwStarting);
  const loading = useRuntimeStore((state) => state.btwLoading);
  const error = useRuntimeStore((state) => state.btwHistoryError);
  const close = useRuntimeStore((state) => state.closeBtw);
  const cancel = useRuntimeStore((state) => state.cancelBtw);
  const branching = useRuntimeStore((state) => state.branching);
  const runtimeId = useRuntimeStore((state) => state.activeRuntimeId);
  const hasAside = useRuntimeStore((state) => Boolean(state.aside));
  if (!view) return hasAside ? <AsideCard active={active} /> : null;

  const record = records[0];
  const history = view === "history";
  const disabled = Boolean(runningId || starting || branching);
  const actionLabel = runningId ? "Stop side question" : "Close side questions";
  return (
    <section aria-label="Side questions" className="mb-2 overflow-hidden rounded-lg border bg-card">
      <header className="flex items-center gap-2 px-2.5 pt-1 pb-0.5">
        <h2 className="min-w-0 flex-1 text-xs font-medium">Side questions <code className="ml-1 font-mono text-[11px] font-normal text-muted-foreground">/btw</code></h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="rounded-md text-muted-foreground"
          aria-label={actionLabel}
          title={actionLabel}
          onClick={runningId ? () => void cancel() : close}
        >
          {runningId ? <Square className="size-3" strokeWidth={1.5} /> : <X className="size-3.5" strokeWidth={1.5} />}
        </Button>
      </header>
      {starting && !runningId && <p role="status" className="px-2.5 py-1.5 text-xs text-muted-foreground">Starting side question…</p>}
      {history && loading && <p role="status" className="px-2.5 py-1.5 text-xs text-muted-foreground">Loading side question history…</p>}
      {history && error && <p role="alert" className="px-2.5 py-1.5 text-xs text-destructive">{error}</p>}
      {record ? (
        history ? (
          <div className="max-h-[min(45vh,28rem)] divide-y overflow-y-auto">
            {records.map((topic) => (
              <article key={`${runtimeId}:${topic.id}`}>
                <BtwTopic record={topic} disabled={disabled} />
              </article>
            ))}
          </div>
        ) : (
          <BtwTopic key={`${runtimeId}:${record.id}`} record={record} disabled={disabled} scroll />
        )
      ) : !starting && (!history || (!loading && !error)) && (
        <p className="px-2.5 pt-1 pb-2.5 text-xs text-muted-foreground">No side questions yet. Type <code>/btw &lt;question&gt;</code> or <code>? &lt;question&gt;</code> in the composer.</p>
      )}
    </section>
  );
}

function BtwTopic({ record, disabled, scroll }: { record: BtwRecord; disabled: boolean; scroll?: boolean }) {
  const ask = useRuntimeStore((state) => state.askBtw);
  const sendInject = useRuntimeStore((state) => state.sendBtwInject);
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const cwd = useRuntimeStore((state) => state.cwd);
  const stickToBottom = useRef(true);
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (node && stickToBottom.current) node.scrollTop = node.scrollHeight;
  }, [record]);

  return (
    <>
      <div ref={scroll ? scrollRef : undefined} className={scroll ? "max-h-[min(30vh,20rem)] space-y-2.5 overflow-y-auto px-2.5 py-1.5" : "space-y-2.5 px-2.5 py-1.5"} onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        stickToBottom.current = scrollHeight - scrollTop - clientHeight < 24;
      }}>
        {[record, ...(record.followUps ?? [])].map((turn, index) => (
          <div key={index} className="space-y-0.5 border-l pl-2">
            <p className="whitespace-pre-wrap wrap-anywhere text-[13px]/5 font-medium">{turn.question}</p>
            {turn.images?.map((image, imageIndex) => <ContentImage key={imageIndex} image={image} alt="Side question attachment" />)}
            {turn.answer && <Markdown className="btw-markdown" text={turn.answer} streaming={turn.status === "running"} cwd={cwd} />}
            {turn.status === "running" && (
              <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground"><LoaderCircle className="size-3 animate-spin" /> Answering…</p>
            )}
            {turn.status === "cancelled" && <p className="text-xs text-muted-foreground">Side question stopped.</p>}
            {turn.status === "interrupted" && <p className="text-xs text-muted-foreground">Side question interrupted.</p>}
            {turn.status === "error" && <p role="alert" className="text-xs text-destructive">{turn.error || "Side question failed."}</p>}
            {turn.status === "complete" && turn.inject && (
              turn.injectSent
                ? <p className="text-xs text-muted-foreground">Sent to agent.</p>
                : (
                  <Button type="button" variant="ghost" size="xs" disabled={disabled}
                    title="Steer the main chat with this advice"
                    onClick={() => void sendInject(record.id, index)}>
                    Send to agent
                  </Button>
                )
            )}
          </div>
        ))}
      </div>
      <form className="mx-2.5 mt-0.5 mb-2 flex items-center gap-1 rounded-md border border-input p-0.5 focus-within:border-ring" onSubmit={async (event) => {
        event.preventDefault();
        if (disabled || !draft.trim()) return;
        stickToBottom.current = true;
        if (await ask(draft, record.id)) setDraft((current) => current === draft ? "" : current);
      }}>
        <Input aria-label="Side question follow-up" placeholder="Ask a follow-up…" value={draft} onChange={(event) => setDraft(event.target.value)} className="h-6 flex-1 border-0 px-1.5 text-xs md:text-xs dark:bg-transparent" />
        <Button type="submit" variant="ghost" size="xs" className="rounded-sm text-muted-foreground" disabled={disabled || !draft.trim()}>Ask</Button>
      </form>
    </>
  );
}
