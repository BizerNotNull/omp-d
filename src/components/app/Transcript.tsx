import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Archive, ArrowUpRight, Braces, Brain, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Lightbulb, LoaderCircle, Pencil, Scissors, Sparkles, SquareTerminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PromptText } from "./PromptText";
import { PromptEditor, type PromptEditorHandle } from "./PromptEditor";
import type { MessageBranch } from "@/lib/omp/branches";
import { hasVisibleAssistantContent, indexRepeatedErrors, repeatedError, type ErrorRepetition } from "@/lib/omp/transcript";
import { skillPromptText } from "@/lib/omp/skill-references";
import type { AgentMessage, AssistantMessage, ThinkingContent, ToolCallContent, ToolResultMessage } from "@/lib/omp/types";
import { pythonSourceFromShellCommand, type LocalExecution } from "@/lib/omp/local-execution";
import type { ToolRun } from "@/lib/omp/store";
import { useRuntimeStore } from "@/lib/omp/runtime-context";
import {
  contentText,
  firstLine,
  formatCost,
  formatTokens,
  imageBlocks,
  isUserVisible,
  messagePlainText,
  stripAnsi,
  toolCalls,
} from "@/lib/omp/format";
import { cn } from "@/lib/utils";
import { Markdown } from "./Markdown";
import { remoteMessageDirectories } from "@/lib/remote-preview";
import { ToolCard } from "./ToolCard";
import { ContentImage } from "./ContentImage";
import welcomeTips from "./tips.json";

function isToolResult(message: AgentMessage): message is ToolResultMessage {
  return message.role === "toolResult";
}

function isAssistant(message: AgentMessage): message is AssistantMessage {
  return message.role === "assistant";
}

export function Transcript(props: {
  messages: AgentMessage[];
  pending: Array<{ messageId: string; message: AgentMessage }>;
  viewport: RefObject<HTMLDivElement | null>;
  onPrepend: (element: HTMLDivElement) => void;
}) {
  const sessionId = useRuntimeStore((state) => state.session?.sessionId);
  return <SessionTranscript key={sessionId ?? "no-session"} {...props} />;
}

const emptyToolIndex = {
  results: new Map<string, ToolResultMessage>(),
  callIds: new Set<string>(),
};

function indexTools(messages: AgentMessage[], base = emptyToolIndex) {
  let { results, callIds } = base;
  for (const message of messages) {
    if (isToolResult(message) && results.get(message.toolCallId) !== message) {
      if (results === base.results) results = new Map(results);
      results.set(message.toolCallId, message);
    } else if (isAssistant(message)) {
      for (const { id } of toolCalls(message.content)) {
        if (callIds.has(id)) continue;
        if (callIds === base.callIds) callIds = new Set(callIds);
        callIds.add(id);
      }
    }
  }
  return results === base.results && callIds === base.callIds ? base : { results, callIds };
}

const HISTORY_PAGE_SIZE = 16;
// Mounted-history window: prune back to KEEP rows once MAX are mounted while
// the conversation is followed at the bottom, so a fully loaded history does
// not keep every message (and its React elements) alive.
const MAX_MOUNTED_MESSAGES = 80;
const KEEP_MOUNTED_MESSAGES = 40;
const EXPAND_SCROLL_TOP = 240;

function isVisibleRow(message: AgentMessage, callIds: Set<string>) {
  return isUserVisible(message) && !(isToolResult(message) && callIds.has(message.toolCallId));
}

function tailStart(messages: AgentMessage[], keep: number, callIds: Set<string>) {
  let start = messages.length;
  let visible = 0;
  while (start > 0 && visible < keep) {
    if (isVisibleRow(messages[--start], callIds)) ++visible;
  }
  return start;
}

function visibleBetween(messages: AgentMessage[], from: number, to: number, callIds: Set<string>) {
  let count = 0;
  for (let index = from; index < to; index++) {
    if (isVisibleRow(messages[index], callIds)) ++count;
  }
  return count;
}

function previousHistoryStart(messages: AgentMessage[], end: number, callIds: Set<string>) {
  let start = end;
  let remaining = HISTORY_PAGE_SIZE;
  while (start > 0 && remaining > 0) {
    const message = messages[--start];
    if (isVisibleRow(message, callIds)) {
      --remaining;
      const error = repeatedError(message);
      if (error) {
        while (start > 0 && repeatedError(messages[start - 1]) === error) --start;
      }
    }
  }
  return start;
}

export function SessionTranscript({
  messages,
  pending,
  viewport,
  onPrepend,
}: {
  messages: AgentMessage[];
  pending: Array<{ messageId: string; message: AgentMessage }>;
  viewport: RefObject<HTMLDivElement | null>;
  onPrepend: (element: HTMLDivElement) => void;
}) {
  const promptEcho = useRuntimeStore((state) => state.promptEcho);
  const toolRuns = useRuntimeStore((state) => state.toolRuns);
  const retryProgress = useRuntimeStore((state) => state.retryProgress);
  const messageBranches = useRuntimeStore((state) => state.messageBranches);
  const busy = useRuntimeStore((state) => state.busy);
  const localExecution = useRuntimeStore((state) => state.localExecution);
  const branching = useRuntimeStore((state) => state.branching);
  const treeLoading = useRuntimeStore((state) => state.treeLoading);
  const status = useRuntimeStore((state) => state.status);
  const pendingAsyncWork = useRuntimeStore((state) => state.session?.hasPendingAsyncWork);
  const queue = useRuntimeStore((state) => state.queue);
  const controlsDisabled = busy || branching || treeLoading || status !== "ready" || Boolean(pendingAsyncWork || localExecution)
    || queue.steering.length > 0 || queue.followUp.length > 0;
  const historyToolsCache = useRef<{ messages: AgentMessage[]; tools: typeof emptyToolIndex }>({
    messages: [], tools: emptyToolIndex,
  });
  const historyTools = useMemo(() => {
    const cached = historyToolsCache.current;
    const extendsCache = messages.length >= cached.messages.length
      && cached.messages.every((message, index) => messages[index] === message);
    const next = indexTools(messages, extendsCache ? cached.tools : emptyToolIndex);
    historyToolsCache.current = { messages, tools: next };
    return next;
  }, [messages]);
  const [windowStart, setWindowStart] = useState(() => {
    const index = previousHistoryStart(messages, messages.length, historyTools.callIds);
    return { index, message: messages[index] };
  });
  // The mounted window starts at or after the logical one so long histories can
  // stay loaded without keeping every row's elements and DOM alive.
  const [renderedStart, setRenderedStart] = useState(windowStart);
  let start = windowStart.index;
  // Appends keep the same start. Rehydrating or replacing a branch gets a fresh tail.
  if (messages[start] !== windowStart.message) {
    start = previousHistoryStart(messages, messages.length, historyTools.callIds);
    setWindowStart({ index: start, message: messages[start] });
  }
  let first = renderedStart.index;
  if (first < start || first > messages.length || messages[first] !== renderedStart.message) {
    first = start;
    setRenderedStart({ index: start, message: messages[start] });
  }
  const earlierButton = useRef<HTMLButtonElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const prependAnchor = useRef<{ row: Element; top: number } | null>(null);
  const expanding = useRef(false);
  const loadEarlier = useCallback(() => {
    if (start === 0 || prependAnchor.current) return;
    const scroller = viewport.current;
    if (!scroller) return;
    // A prepend can advance scrollTop before the user's upward scroll event arrives.
    onPrepend(scroller);
    const row = earlierButton.current?.nextElementSibling;
    if (row) prependAnchor.current = { row, top: row.getBoundingClientRect().top };
    const index = previousHistoryStart(messages, start, historyTools.callIds);
    setWindowStart({ index, message: messages[index] });
    // Pages loaded while the reader follows the bottom stay pruned; only a
    // reader at the top needs the newly loaded page mounted right away.
    if (scroller.scrollTop <= EXPAND_SCROLL_TOP) setRenderedStart({ index, message: messages[index] });
  }, [messages, start, historyTools.callIds, viewport, onPrepend]);

  // Rows pruned below the window come back one page at a time; the existing
  // prepend anchor keeps the row under the pointer in place.
  const expandEarlier = useCallback(() => {
    const scroller = viewport.current;
    if (!scroller || expanding.current || scroller.scrollTop > EXPAND_SCROLL_TOP) return;
    if (renderedStart.index <= start) return;
    const index = Math.max(previousHistoryStart(messages, renderedStart.index, historyTools.callIds), start);
    if (index >= renderedStart.index) return;
    const anchor = transcriptRef.current?.firstElementChild;
    if (anchor) prependAnchor.current = { row: anchor, top: anchor.getBoundingClientRect().top };
    expanding.current = true;
    onPrepend(scroller);
    setRenderedStart({ index, message: messages[index] });
    requestAnimationFrame(() => { expanding.current = false; });
  }, [messages, start, renderedStart.index, historyTools.callIds, viewport, onPrepend]);

  // A followed conversation keeps only the tail mounted. The follow scroll is
  // what moves scrollTop, so prune from that scroll event, never from the
  // pre-scroll distance of the commit that grew the transcript.
  const pruneFollowing = useCallback(() => {
    const scroller = viewport.current;
    if (!scroller) return;
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight >= 96) return;
    const pruneTo = tailStart(messages, KEEP_MOUNTED_MESSAGES, historyTools.callIds);
    if (pruneTo <= renderedStart.index) return;
    if (visibleBetween(messages, renderedStart.index, pruneTo, historyTools.callIds) < MAX_MOUNTED_MESSAGES - KEEP_MOUNTED_MESSAGES) return;
    setRenderedStart({ index: pruneTo, message: messages[pruneTo] });
  }, [messages, renderedStart.index, historyTools.callIds, viewport]);

  // The button sits directly above the mounted rows, so while pruned rows
  // remain it must restore those first; only then does it load from disk.
  const cueEarlier = useCallback(() => {
    const scroller = viewport.current;
    if (scroller && renderedStart.index > start && scroller.scrollTop <= EXPAND_SCROLL_TOP) {
      expandEarlier();
      return;
    }
    loadEarlier();
  }, [expandEarlier, loadEarlier, renderedStart.index, start, viewport]);

  useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    prependAnchor.current = null;
    const scroller = viewport.current;
    if (scroller && anchor?.row.isConnected) {
      scroller.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
    }
  }, [start, first, viewport]);

  useEffect(() => {
    const scroller = viewport.current;
    if (!scroller) return;
    const onScroll = () => { pruneFollowing(); expandEarlier(); };
    // At the very top scrollTop cannot change, so the wheel itself must expand.
    const onWheel = (event: WheelEvent) => { if (event.deltaY < 0) expandEarlier(); };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", onWheel);
    };
  }, [expandEarlier, pruneFollowing, viewport]);

  useEffect(() => {
    const button = earlierButton.current;
    const root = viewport.current;
    if (!button || !root) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) cueEarlier();
    }, { root });
    observer.observe(button);
    return () => observer.disconnect();
  }, [cueEarlier, viewport]);

  // Text-only stream updates leave the settled tool index and rows unchanged.
  const { results, callIds } = useMemo(() => indexTools(pending.map(({ message }) => message), historyTools), [pending, historyTools]);
  const waitingForMessage = busy
    && !pending.some((entry) => isAssistant(entry.message))
    && !Object.values(toolRuns).some((run) => run.status === "running");
  // Only a pending error can extend a settled retry group. Keep the index
  // (and therefore the memoized history rows) stable during normal streaming.
  const errorTail = pending.some(({ message }) => repeatedError(message)) ? pending : null;
  const repeatedErrors = useMemo(() => {
    const visible = messages.slice(first);
    if (errorTail) for (const { message } of errorTail) visible.push(message);
    return indexRepeatedErrors(visible, retryProgress);
  }, [messages, errorTail, first, retryProgress]);

  const renderMessage = useCallback((message: AgentMessage, index: number, streaming: boolean) => {
    const repetition = repeatedErrors.get(message);
    if (repetition && repetition.position > 1) return null;
    const branch = streaming ? undefined : messageBranches[index];
    const key = branch?.entryId ?? `${index}:${message.role}:${typeof message.timestamp === "number" ? message.timestamp : ""}`;
    if (message.role === "user" || message.role === "developer") {
      if (!isUserVisible(message)) return null;
      return <UserBubble key={key} message={message} branch={branch} disabled={controlsDisabled} />;
    }
    const invocation = skillPromptText(message);
    if (invocation) return <UserBubble key={key} message={message} text={invocation} disabled={controlsDisabled} />;
    if (isAssistant(message)) {
      return (
        <AssistantBlock key={key} message={message} results={results} toolRuns={toolRuns} streaming={streaming} repetition={repetition} />
      );
    }
    if (isToolResult(message)) {
      if (callIds.has(message.toolCallId)) return null;
      return (
        <div key={key} className="min-w-0">
          <ToolCard result={message} run={toolRuns[message.toolCallId]} />
        </div>
      );
    }
    if (message.role === "bashExecution" || message.role === "pythonExecution") {
      const command = typeof message.command === "string" ? message.command : "";
      const pythonSource = pythonSourceFromShellCommand(command);
      return <ExecutionCard key={key}
        kind={message.role === "pythonExecution" || pythonSource !== undefined ? "python" : "shell"}
        source={pythonSource ?? (typeof message.code === "string" ? message.code : command)}
        excludeFromContext={message.excludeFromContext === true}
        output={typeof message.output === "string" ? message.output : messagePlainText(message)}
        cancelled={message.cancelled === true}
        exitCode={typeof message.exitCode === "number" ? message.exitCode : undefined}
        truncated={message.truncated === true}
      />;
    }
    return <SystemNote key={key} message={message} />;
  }, [messageBranches, controlsDisabled, results, callIds, toolRuns, repeatedErrors]);

  const history = useMemo(() => {
    const rows = [];
    for (let index = first; index < messages.length; index++) {
      rows.push(renderMessage(messages[index], index, false));
    }
    return rows;
  }, [messages, first, renderMessage]);
  // Keep one flat keyed list so settling a reply preserves its component state.
  const items = promptEcho || pending.length ? history.slice() : history;
  if (promptEcho) {
    items.push(<UserBubble key={promptEcho.id} message={promptEcho.message} disabled />);
  }
  for (let index = 0; index < pending.length; index++) {
    items.push(renderMessage(pending[index].message, messages.length + index, true));
  }

  return (
    <div ref={transcriptRef} className="flex flex-col gap-2">
      {start > 0 && (
        <Button ref={earlierButton} type="button" variant="ghost" size="sm"
          className="self-center text-muted-foreground [overflow-anchor:none]" onClick={cueEarlier}>
          Load earlier messages
        </Button>
      )}
      {items}
      {localExecution && <ExecutionCard {...localExecution} running />}
      {waitingForMessage && <InferenceSpinner />}
    </div>
  );
}

function InferenceSpinner() {
  return (
    <div role="status" className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
      <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
      Thinking…
    </div>
  );
}

function BranchControls({ branch, disabled }: { branch: MessageBranch; disabled: boolean }) {
  const switchBranch = useRuntimeStore((state) => state.switchBranch);
  if (branch.alternatives.length < 2) return null;
  return (
    <div className="flex items-center gap-1 text-xs text-muted-foreground">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={disabled || branch.index <= 0}
        aria-label="Previous message branch"
        title="Previous message branch"
        onClick={() => void switchBranch(branch.alternatives[branch.index - 1].leafId)}
      >
        <ChevronLeft className="size-3.5" />
      </Button>
      <span aria-label={`Branch ${branch.index + 1} of ${branch.alternatives.length}`} className="tabular-nums">
        {branch.index + 1}/{branch.alternatives.length}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={disabled || branch.index >= branch.alternatives.length - 1}
        aria-label="Next message branch"
        title="Next message branch"
        onClick={() => void switchBranch(branch.alternatives[branch.index + 1].leafId)}
      >
        <ChevronRight className="size-3.5" />
      </Button>
    </div>
  );
}

const UserBubble = memo(function UserBubble({ message, text = messagePlainText(message), branch, disabled }: {
  message: AgentMessage;
  text?: string;
  branch?: MessageBranch;
  disabled: boolean;
}) {
  const images = imageBlocks(message.content);
  const agentAttributed = message.attribution === "agent";
  const editable = Boolean(branch) && message.role === "user" && !message.synthetic && !agentAttributed;
  const canSwitchBranch = Boolean(branch && branch.alternatives.length > 1);
  const forkMessage = useRuntimeStore((state) => state.forkMessage);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const [saving, setSaving] = useState(false);
  const editorRef = useRef<PromptEditorHandle>(null);

  useEffect(() => {
    if (editing) editorRef.current?.focus();
  }, [editing]);

  async function save() {
    if (!branch || disabled || saving) return;
    setSaving(true);
    try {
      if (await forkMessage(branch.entryId, draft)) setEditing(false);
    } finally {
      setSaving(false);
    }
  }
  return (
    <article
      aria-label={agentAttributed ? "Agent message" : "User message"}
      className={cn("ml-auto flex min-w-0 max-w-full flex-col items-end gap-1 py-1 sm:max-w-[min(82%,48rem)]", editing ? "w-96" : "w-fit")}
    >
      {agentAttributed && <span className="text-[10px] font-medium text-muted-foreground">Agent</span>}
      {images.length > 0 && (
        <div className="flex max-w-full flex-wrap justify-end gap-2">
          {images.map((image, index) => (
            <ContentImage key={index} image={image} alt="attachment" />
          ))}
        </div>
      )}
      {editing ? (
        <div className="flex w-full min-w-0 flex-col gap-2">
          <PromptEditor
            aria-label="Edit user message"
            ref={editorRef}
            value={draft}
            onChange={setDraft}
            disabled={disabled || saving}
            className="min-h-20 resize-y rounded-lg border border-input px-2.5 py-2 text-[13.5px]"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={disabled || saving || !draft.trim()} onClick={() => void save()}>
              Save &amp; fork
            </Button>
          </div>
        </div>
      ) : text ? (
        <div className="max-w-full rounded-xl rounded-tr-sm bg-secondary px-3 py-2 text-[13.5px] leading-relaxed text-secondary-foreground">
          <div className="wrap-anywhere whitespace-pre-wrap"><PromptText text={text} /></div>
        </div>
      ) : null}
      {((editable && !editing) || canSwitchBranch) && (
        <div className="flex items-center gap-1">
          {editable && !editing && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={disabled || saving}
              aria-label="Edit message and fork"
              title="Edit message and fork"
              className="text-muted-foreground"
              onClick={() => {
                setDraft(text);
                setEditing(true);
              }}
            >
              <Pencil className="size-3.5" />
            </Button>
          )}
          {branch && <BranchControls branch={branch} disabled={disabled || saving} />}
        </div>
      )}
    </article>
  );
});

const AssistantBlock = memo(function AssistantBlock({
  message,
  results,
  toolRuns,
  streaming,
  repetition,
}: {
  message: AssistantMessage;
  results: Map<string, ToolResultMessage>;
  toolRuns: Record<string, ToolRun>;
  streaming: boolean;
  repetition?: ErrorRepetition;
}) {
  const cwd = useRuntimeStore((state) => remoteMessageDirectories.get(message) ?? state.cwd);
  const blocks = Array.isArray(message.content) ? message.content : [];
  const hasVisible = hasVisibleAssistantContent(message);
  const hasText = blocks.some(
    (block) => block.type === "text" && "text" in block && typeof block.text === "string" && block.text.trim(),
  );
  const usage = message.usage;
  const showMetadata = (message.model || usage) && (hasText || blocks.some(
    (block) => block.type === "thinking" && "thinking" in block && String(block.thinking ?? "").trim(),
  ));
  const canCopy = !streaming && hasText;
  const error = typeof message.errorMessage === "string" ? message.errorMessage : undefined;

  if (!hasVisible && !error && !streaming) return null;

  return (
    <article aria-label="Assistant response" className={cn("min-w-0 py-1.5", streaming && "anim-in")}>
      {!hasVisible && !error && streaming && <InferenceSpinner />}

      {blocks.map((block, index) => {
        if (block.type === "text") {
          const text = "text" in block && typeof block.text === "string" ? block.text : "";
          if (!text) return null;
          return <Markdown key={index} text={text} className="transcript-markdown" streaming={streaming} cwd={cwd} />;
        }
        if (block.type === "thinking") {
          const thinking = block as ThinkingContent;
          return <ThinkingBlock key={index} block={thinking} />;
        }
        if (block.type === "toolCall") {
          const call = block as ToolCallContent;
          return <ToolCard key={call.id ?? index} call={call} result={results.get(call.id)} run={toolRuns[call.id]} />;
        }
        const [image] = imageBlocks([block]);
        if (image) {
          return (
            <ContentImage key={index} image={image} alt="assistant output" />
          );
        }
        return null;
      })}

      {error && (
        <div className="mt-2 flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          {repetition?.retry && (
            <span
              aria-label={`Retry attempt ${repetition.retry.attempt} of ${repetition.retry.maxAttempts}`}
              className="shrink-0 tabular-nums opacity-70"
            >
              {repetition.retry.attempt}/{repetition.retry.maxAttempts}
            </span>
          )}
        </div>
      )}

      {(showMetadata || canCopy) && (
        <footer className="mt-1.5 flex items-center justify-end gap-2">
          {showMetadata && (
            <div className="mr-auto flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-muted-foreground">
              <span>{message.model ?? "assistant"}</span>
              {!streaming && typeof message.duration === "number" && (
                <span>· {(message.duration / 1000).toFixed(1)}s</span>
              )}
              {!streaming && usage && <span>· {formatTokens(usage.totalTokens)} tok</span>}
              {!streaming && usage?.cost?.total !== undefined && usage.cost.total > 0 && (
                <span>· {formatCost(usage.cost.total)}</span>
              )}
            </div>
          )}
          {canCopy && <CopyResponseButton content={blocks} />}
        </footer>
      )}
    </article>
  );
});

function CopyResponseButton({ content }: { content: AssistantMessage["content"] }) {
  const [result, setResult] = useState<"copied" | "failed">();

  useEffect(() => {
    if (result !== "copied") return;
    const timer = window.setTimeout(() => setResult(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(contentText(content));
      setResult("copied");
    } catch {
      setResult("failed");
    }
  }

  return (
    <div className="flex items-center gap-1">
      <span role="status" className={result === "failed" ? "text-xs text-destructive" : "sr-only"}>
        {result === "copied" ? "Copied" : result === "failed" ? "Could not copy response" : ""}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Copy raw response"
        title="Copy raw response"
        className="text-muted-foreground"
        onClick={() => void copy()}
      >
        {result === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </Button>
    </div>
  );
}

function ThinkingBlock({ block }: { block: ThinkingContent }) {
  const [open, setOpen] = useState(false);
  const text = block.thinking ?? "";
  if (!text.trim()) return null;
  return (
    <div className="my-1.5 rounded-lg border border-border/60 bg-muted/25">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] text-muted-foreground hover:text-foreground"
      >
        <Brain className="size-3.5" />
        <span className="italic">{block.narration ? "Narration" : "Thinking"}</span>
        <span className="text-muted-foreground/50">{formatTokens(text.length / 4)} tk</span>
        <ChevronDown className={cn("ml-auto size-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="border-t px-3 py-2 text-[12px] italic leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
          {text}
        </div>
      )}
    </div>
  );
}

function ExecutionCard({ kind, source, excludeFromContext, output, running, cancelled, exitCode, truncated }: LocalExecution & {
  output?: string;
  running?: boolean;
  cancelled?: boolean;
  exitCode?: number;
  truncated?: boolean;
}) {
  return (
    <div className={cn("exec-card relative my-1 min-w-0 overflow-hidden rounded-lg border bg-muted/30", kind === "python" ? "exec-python" : "exec-shell", running && "exec-running")}>
      {running && <div aria-hidden="true" className="exec-progress" />}
      <div className="flex flex-wrap items-center gap-x-2 border-b px-3 py-1.5 text-[11px] text-muted-foreground">
        {kind === "python"
          ? <Braces aria-hidden="true" className="exec-card-icon size-3.5" />
          : <SquareTerminal aria-hidden="true" className="exec-card-icon size-3.5" />}
        <span className="font-medium text-foreground/80">{kind === "python" ? "Python" : "Shell"}</span>
        {excludeFromContext && <span className="exec-tag">Outside model context</span>}
        <span className={cn("ml-auto", !cancelled && exitCode !== undefined && exitCode !== 0 && "text-destructive")}>
          {running ? "Running…" : cancelled ? "Cancelled" : exitCode === undefined ? null : `Exit ${exitCode}`}
        </span>
      </div>
      <pre className="max-h-32 overflow-auto p-2.5 font-mono text-[11px] break-words whitespace-pre-wrap">{source}</pre>
      {output && <pre className="max-h-72 overflow-auto border-t p-2.5 font-mono text-[11px] break-words whitespace-pre-wrap">{stripAnsi(output)}</pre>}
      {truncated && <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">Output truncated</div>}
    </div>
  );
}

function SystemNote({ message }: { message: AgentMessage }) {
  const role = message.role;
  if (role === "custom" && message.display === false) return null;
  const text = contentText(message.content) || messagePlainText(message);
  const images = imageBlocks(message.content);
  const customType = typeof message.customType === "string" ? message.customType : undefined;
  const label = role === "compactionSummary" ? "Context compacted" : role === "branchSummary" ? "Branch summary" : customType ?? role;
  if (!text && images.length === 0 && role !== "compactionSummary") return null;
  if (role === "compactionSummary" || role === "branchSummary") {
    return (
      <div className="my-3 flex items-center gap-2 text-[11px] text-muted-foreground">
        <div className="h-px flex-1 bg-border/60" />
        {role === "compactionSummary" ? <Scissors className="size-3" /> : <Archive className="size-3" />}
        <span>{label}</span>
        <div className="h-px flex-1 bg-border/60" />
      </div>
    );
  }
  if (role === "custom") {
    return (
      <div className="my-1 min-w-0">
        <div className="rounded-lg border border-dashed bg-card/40 px-3 py-2">
          <div className="mb-1 flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
            <Sparkles className="size-3" /> {firstLine(label, 40)}
          </div>
          {text && <div className="text-xs break-words whitespace-pre-wrap text-foreground/80">{text}</div>}
          {images.map((image, index) => <ContentImage key={index} image={image} alt="message image" />)}
        </div>
      </div>
    );
  }
  return null;
}

export function TranscriptEmpty() {
  const [tipIndex, setTipIndex] = useState(() => Math.floor(Math.random() * welcomeTips.length));
  return (
    <section aria-label="New conversation" className="flex min-h-[50vh] flex-col items-center justify-center px-2 py-10 sm:px-6">
      <div className="w-full max-w-md">
        <div className="mb-8 flex items-center justify-center gap-3">
          <span aria-hidden="true" className="font-serif text-5xl leading-none">π</span>
          <h2 className="text-xl font-medium tracking-tight">Oh My Pi</h2>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Suggestion label="Explore repo" text="Explain this repository and its architecture" />
          <Suggestion label="Fix a bug" text="Find a bug and fix it, then run the tests" />
          <Suggestion label="Review changes" text="Review my uncommitted changes" />
        </div>
        <div className="mt-10 border-t pt-4">
          <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
            <Lightbulb aria-hidden="true" className="size-3.5" />
            <span className="font-medium">Tip</span>
            <div className="ml-auto flex gap-1">
              <Button variant="ghost" size="icon-sm" aria-label="Previous tip" onClick={() => setTipIndex((index) => (index + welcomeTips.length - 1) % welcomeTips.length)}>
                <ChevronLeft aria-hidden="true" className="size-3.5" />
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label="Next tip" onClick={() => setTipIndex((index) => (index + 1) % welcomeTips.length)}>
                <ChevronRight aria-hidden="true" className="size-3.5" />
              </Button>
            </div>
          </div>
          <div aria-live="polite" aria-atomic="true">
            <Markdown
              className="min-h-12 text-sm leading-6 text-muted-foreground"
              text={welcomeTips[tipIndex].replace(/^\[NO-TERN\] /, "").replace(/\{(?:key|tap):([^}]+)\}/g, "`$1`")}
            />
          </div>
        </div>
      </div>
    </section>
  );
}

function Suggestion({ label, text }: { label: string; text: string }) {
  const setEditorText = useRuntimeStore((state) => state.setEditorText);
  return (
    <button
      type="button"
      onClick={() => setEditorText(text)}
      className="group flex items-center gap-2 rounded-full border px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span>{label}</span>
      <ArrowUpRight aria-hidden="true" className="size-3" />
    </button>
  );
}
