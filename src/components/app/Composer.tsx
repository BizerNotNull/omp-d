import { useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { DragDropEvent } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Braces, Brain, ChevronDown, ChevronsRight, Cpu, ImagePlus, Pencil, Send, Square, SquareTerminal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { modelLabel } from "@/lib/omp/format";
import { formatPathReferences } from "@/lib/omp/file-reference";
import { parseLocalExecution } from "@/lib/omp/local-execution";
import { parseBtwShortcut, parseQueueInput } from "@/lib/omp/queue-input";
import { defaultStatsDashboardArgs, parseStatsDashboardArgs, type StatsDashboardArgs } from "@/lib/omp/stats-dashboard";
import { PromptText } from "./PromptText";
import { PromptEditor, type PromptEditorHandle } from "./PromptEditor";
import { cn } from "@/lib/utils";
import { canAskAside, routesToAside, useAppStore, type PromptMode } from "@/lib/omp/store";
import { RuntimeStoreContext, useRuntimeStore } from "@/lib/omp/runtime-context";
import type { AvailableCommand, ImageContent } from "@/lib/omp/types";
import { ComposerGitStatus, ComposerStatus } from "./ComposerStatus";
import { AgentRequestCard } from "./AgentRequestCard";
import { BtwPanel } from "./BtwPanel";
import { SendButton } from "./SendButton";

function readImage(file: File): Promise<ImageContent | undefined> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      const comma = dataUrl.indexOf(",");
      if (comma < 0) {
        resolve(undefined);
        return;
      }
      const mimeType = dataUrl.slice(5, dataUrl.indexOf(";")) || file.type || "image/png";
      resolve({ type: "image", mimeType, data: dataUrl.slice(comma + 1) });
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

const localCommands: AvailableCommand[] = [
  { name: "model", description: "Choose a model for this session", source: "builtin" },
  { name: "models", description: "Browse providers, roles, and models", source: "builtin" },
  { name: "stats", description: "Launch the local stats dashboard", input: { hint: "[--port <port>] [--host <host>]" }, source: "builtin" },
  { name: "settings", description: "Configure Oh My Pi and desktop preferences", source: "builtin" },
  { name: "usage", description: "Show provider plan usage", source: "builtin" },
  { name: "new", description: "Start a new session", source: "builtin" },
  { name: "resume", description: "Find a project session", input: { hint: "[session id or search]" }, source: "builtin" },
  { name: "restart", description: "Restart the current agent and resume its session", source: "builtin" },
  { name: "btw", description: "Ask a side question or open side question history", input: { hint: "[question]" }, source: "builtin" },
  { name: "queue", description: "Queue messages for after the agent yields", input: { hint: "<message>" }, source: "builtin" },
  {
    name: "goal", description: "Show the current goal or set an objective", source: "builtin",
    subcommands: [
      { name: "set", description: "Start a goal", usage: "<objective>" },
      { name: "show", description: "Show current goal details" },
      { name: "pause", description: "Pause the current goal" },
      { name: "resume", description: "Resume a paused goal" },
      { name: "drop", description: "Drop the current goal" },
    ],
  },
];

export function Composer({ onOpenModels, onOpenSettings, onOpenUsage, onOpenStats, onResume, active, focused = active }: {
  onOpenModels: () => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
  onOpenStats: (args: StatsDashboardArgs) => void;
  onResume: (query: string) => void;
  active: boolean;
  focused?: boolean;
}) {
  const draft = useRuntimeStore((state) => state.draftText);
  const runtimeStore = useContext(RuntimeStoreContext) ?? useAppStore;
  const setDraft = useRuntimeStore((state) => state.setDraftText);
  const images = useRuntimeStore((state) => state.draftImages);
  const setImages = useRuntimeStore((state) => state.setDraftImages);
  const submitting = useRuntimeStore((state) => state.submitting);
  const localExecution = useRuntimeStore((state) => state.localExecution);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const readingDroppedImages = useRuntimeStore((state) => state.droppedImagesPending) > 0;
  const readDroppedImages = useRuntimeStore((state) => state.readDroppedImages);
  const dropTargetRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<PromptEditorHandle>(null);
  const suggestionsRef = useRef<HTMLDivElement | null>(null);
  const lastEditorToken = useRef(0);

  const busy = useRuntimeStore((state) => state.busy);
  const useAside = useRuntimeStore(routesToAside);
  const canAside = useRuntimeStore(canAskAside);
  const steeringTarget = useRuntimeStore((state) => state.steeringTarget);
  const btwBusy = useRuntimeStore((state) => state.btwStarting || Boolean(state.btwRunningId));
  const applyingPlan = useRuntimeStore((state) => Boolean(state.statusMarks["ompd:plan-applying"]));
  const branching = useRuntimeStore((state) => state.branching);
  const status = useRuntimeStore((state) => state.status);
  const remote = useRuntimeStore((state) => state.remote);
  const connectionError = useRuntimeStore((state) => state.error);
  const connectionDetails = useRuntimeStore((state) => remote && (status === "error" || status === "stopped") ? state.diagnostics : undefined);
  const commands = useRuntimeStore((state) => state.commands);
  const queue = useRuntimeStore((state) => state.queue);
  const editorToken = useRuntimeStore((state) => state.editorToken);
  const prompt = useRuntimeStore((state) => state.prompt);
  const abort = useRuntimeStore((state) => state.abort);
  const interruptAndSend = useRuntimeStore((state) => state.interruptAndSend);
  const sendQueuedNow = useRuntimeStore((state) => state.sendQueuedNow);
  const removeQueued = useRuntimeStore((state) => state.removeQueued);
  const promoteQueued = useRuntimeStore((state) => state.promoteQueued);
  const editQueued = useRuntimeStore((state) => state.editQueued);
  const askBtw = useRuntimeStore((state) => state.askBtw);
  const restart = useRuntimeStore((state) => state.restart);
  const newSession = useRuntimeStore((state) => state.newSession);
  const notify = useRuntimeStore((state) => state.notify);
  const [pendingAside, setPendingAside] = useState<string>();
  const asidePending = useRef<{ text: string; at: number; timer: number } | undefined>(undefined);

  useEffect(() => () => {
    const pending = asidePending.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    asidePending.current = undefined;
    const live = runtimeStore.getState();
    live.setDraftText([pending.text, live.draftText].filter(Boolean).join("\n\n"));
  }, [runtimeStore]);

  const canDrop = active && !branching && (status === "ready" || status === "starting");
  const onNativeDrop = useEffectEvent((event: DragDropEvent) => {
    if (!canDrop || event.type === "leave") {
      setDraggingFiles(false);
      return;
    }
    const scale = window.devicePixelRatio;
    const hit = document.elementFromPoint(event.position.x / scale, event.position.y / scale);
    const overComposer = Boolean(hit && dropTargetRef.current?.contains(hit));
    setDraggingFiles(overComposer && event.type !== "drop");
    if (!overComposer || event.type !== "drop" || !event.paths.length) return;

    const paths: string[] = [];
    const imagePaths: string[] = [];
    for (const path of event.paths) {
      if (/\.(?:png|jpe?g|gif|webp)$/i.test(path)) imagePaths.push(path);
      else if (!remote) paths.push(path);
    }
    insertFilePaths(paths);
    editorRef.current?.focus();
    if (imagePaths.length) void readDroppedImages(imagePaths);
  });

  useEffect(() => {
    if (!canDrop || !isTauri()) return;
    let disposed = false;
    const subscription = getCurrentWindow().onDragDropEvent(({ payload }) => {
      if (!disposed) onNativeDrop(payload);
    }).catch(() => undefined);
    return () => {
      disposed = true;
      void subscription.then((unlisten) => unlisten?.());
      setDraggingFiles(false);
    };
  }, [canDrop]);

  const mounted = useRef(false);
  const wasActive = useRef(active);
  const wasFocused = useRef(Boolean(focused));
  const previousStatus = useRef(status);
  useEffect(() => {
    const first = !mounted.current;
    const statusChanged = previousStatus.current !== status;
    const enabled = active && !wasActive.current;
    const continuedFocus = Boolean(focused) && wasFocused.current;
    mounted.current = true;
    wasActive.current = active;
    wasFocused.current = Boolean(focused);
    previousStatus.current = status;
    if (!active || !(status === "ready" || status === "starting")) return;
    // Focusing another pane must not pull selection out of its transcript.
    if (first || statusChanged || (enabled && continuedFocus)) editorRef.current?.focus();
  }, [active, focused, status]);

  useEffect(() => {
    if (editorToken !== lastEditorToken.current) {
      lastEditorToken.current = editorToken;
      if (active) editorRef.current?.focus();
    }
  }, [editorToken, active]);

  const commandQuery = /^\/(\S*?)(?:[ \t]+([^\s]*))?$/.exec(draft);
  const nameQuery = commandQuery?.[1].toLowerCase();
  const subcommandQuery = commandQuery?.[2]?.toLowerCase();
  const suggestions = useMemo(() => {
    if (nameQuery === undefined) return [];
    const matches: AvailableCommand[] = [];
    const seen = new Set<string>();
    for (const command of [...localCommands, ...commands]) {
      for (const name of [command.name, ...(command.aliases ?? [])]) {
        if (seen.has(name) || name === "ompd-workspace" || name === "guided-goal") continue;
        seen.add(name);
        if (subcommandQuery === undefined) {
          if (name.toLowerCase().startsWith(nameQuery)) matches.push(name === command.name ? command : { ...command, name });
        } else if (name.toLowerCase() === nameQuery) {
          for (const subcommand of command.subcommands ?? []) {
            if (!subcommand.name.toLowerCase().startsWith(subcommandQuery)) continue;
            matches.push({
              name: `${name} ${subcommand.name}`,
              source: command.source,
              description: subcommand.description,
              input: subcommand.usage ? { hint: subcommand.usage } : undefined,
            });
          }
        }
      }
    }
    return matches;
  }, [commands, nameQuery, subcommandQuery]);

  useEffect(() => setSuggestionIndex(0), [nameQuery, subcommandQuery]);

  useEffect(() => {
    suggestionsRef.current?.children[suggestionIndex]?.scrollIntoView({ block: "nearest" });
  }, [suggestionIndex, suggestions]);

  const disabled = status !== "ready" || submitting || branching || readingDroppedImages || applyingPlan || Boolean(localExecution);
  const execution = parseLocalExecution(draft);
  const executionClass = execution ? execution.kind === "python" ? "exec-python" : "exec-shell" : undefined;
  const runningClass = localExecution ? localExecution.kind === "python" ? "exec-python" : "exec-shell" : undefined;
  const btwCommand = /^\/btw(?:\s|$)/.test(draft.trimStart());
  const sideQuestionDraft = btwCommand || parseBtwShortcut(draft) !== undefined;
  const queueDraft = parseQueueInput(draft) !== undefined;
  const asidePrimary = busy && steeringTarget === "aside" && !images.length && !sideQuestionDraft
    && !queueDraft && !execution && !draft.trim().startsWith("/");

  function steerPendingAside(): boolean {
    const pending = asidePending.current;
    if (!pending || Date.now() - pending.at >= 500) return false;
    window.clearTimeout(pending.timer);
    asidePending.current = undefined;
    setPendingAside(undefined);
    void prompt("steer", pending.text);
    return true;
  }

  function armAside(text: string) {
    const timer = window.setTimeout(() => {
      const pending = asidePending.current;
      if (!pending || pending.timer !== timer) return;
      asidePending.current = undefined;
      setPendingAside(undefined);
      void prompt("aside", text);
    }, 400);
    asidePending.current = { text, at: Date.now(), timer };
    setPendingAside(text);
  }

  function stop() {
    const pending = asidePending.current;
    if (pending) {
      window.clearTimeout(pending.timer);
      asidePending.current = undefined;
      setPendingAside(undefined);
      const live = runtimeStore.getState();
      live.setDraftText([pending.text, live.draftText].filter(Boolean).join("\n\n"));
    }
    void abort();
  }

  async function submitSideQuestion() {
    if (disabled) return;
    const text = draft.trim();
    if (!text || images.length) return;
    setDraft("");
    editorRef.current?.focus();
    if (!await askBtw(text)) {
      const live = runtimeStore.getState();
      if (!live.draftText) live.setDraftText(text);
    }
  }

  function submit(mode?: PromptMode) {
    if (disabled) return;
    const text = draft.trim();
    if (!text && !images.length) {
      if (!mode) {
        if (steerPendingAside()) return;
        if (busy && (queue.steering.length > 0 || queue.followUp.length > 0)) void sendQueuedNow();
      }
      return;
    }
    if (text === "/model" || text === "/models") {
      setDraft("");
      onOpenModels();
      return;
    }
    if (text === "/settings") {
      setDraft("");
      onOpenSettings();
      return;
    }
    if (text === "/usage") {
      setDraft("");
      onOpenUsage();
      return;
    }
    const statsCommand = /^\/stats(?:\s+([\s\S]*))?$/.exec(text);
    if (statsCommand) {
      const parsed = parseStatsDashboardArgs(statsCommand[1] ?? "");
      if ("error" in parsed) {
        notify("warning", parsed.error, "Stats");
        return;
      }
      setDraft("");
      onOpenStats(parsed);
      return;
    }
    if (text === "/new") {
      setDraft("");
      void newSession();
      return;
    }
    const sessionSearch = /^\/resume(?:[\s:]+([\s\S]+))?$/.exec(text);
    if (sessionSearch) {
      setDraft("");
      onResume(sessionSearch[1]?.trim() ?? "");
      return;
    }
    if (!mode && busy && useAside && !images.length) {
      const previous = asidePending.current;
      if (previous) {
        window.clearTimeout(previous.timer);
        asidePending.current = undefined;
        setPendingAside(undefined);
        void prompt("aside", previous.text);
      }
      armAside(text);
      setDraft("");
      editorRef.current?.focus();
      return;
    }
    editorRef.current?.focus();
    void prompt(mode);
  }

  function chooseCommand(command: AvailableCommand) {
    if (command.name === "model" || command.name === "models" || command.name === "settings" || command.name === "usage" || command.name === "stats") {
      setDraft("");
      if (command.name === "settings") onOpenSettings();
      else if (command.name === "usage") onOpenUsage();
      else if (command.name === "stats") onOpenStats(defaultStatsDashboardArgs);
      else onOpenModels();
      return;
    }
    setDraft(`/${command.name} `);
    editorRef.current?.focus();
  }

  function insertFilePaths(paths: string[]) {
    if (!paths.length) return;
    const references = formatPathReferences(paths);
    editorRef.current?.replaceSelection((before, after) => (
      `${/\S$/.test(before) ? " " : ""}${references}${/^\S/.test(after) ? " " : ""}`
    ));
  }

  function onPaste(event: ClipboardEvent) {
    const files = Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (files.length === 0) return;
    event.preventDefault();
    void Promise.all(files.map(readImage)).then((results) => {
      setImages((current) => [...current, ...results.filter((image): image is ImageContent => Boolean(image))]);
    });
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.isComposing || branching) return;
    if (event.altKey && event.key === "ArrowUp" && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const current = runtimeStore.getState().queue;
      const live = current.liveSteered ?? 0;
      const fromSteering = current.steering.length > live;
      const message = fromSteering ? current.steering.at(-1) : current.followUp.at(-1);
      if (message) {
        event.preventDefault();
        void editQueued(message, fromSteering ? "steering" : "followUp");
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.altKey && `/${suggestions[suggestionIndex]?.name}` === draft.trim()) {
      event.preventDefault();
      submit();
      return;
    }
    if (suggestions.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSuggestionIndex((index) => (index + 1) % suggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSuggestionIndex((index) => (index - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.altKey)) {
        event.preventDefault();
        const command = suggestions[suggestionIndex];
        if (command) chooseCommand(command);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDraft("");
        return;
      }
    }
    if (event.key === "Escape" && (busy || localExecution)) {
      event.preventDefault();
      stop();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit(event.altKey || event.ctrlKey || event.metaKey ? "followUp" : undefined);
    }
  }

  if (status !== "ready" && status !== "starting") {
    return (
      <div className="border-t bg-background/90 py-3 backdrop-blur">
        <div className="conversation-lane flex items-start justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
          <div role={status === "error" ? "alert" : undefined} className="min-w-0 wrap-break-word text-muted-foreground">
            {status === "error" ? connectionError ?? "The agent failed to start."
              : status === "stopped" ? (remote ? connectionError ?? "The SSH agent is not running." : "The agent process is not running.")
                : "Open a project to start a session."}
            {!!connectionDetails?.length && <pre className="mt-2 max-h-24 overflow-auto whitespace-pre-wrap text-xs">
              {connectionDetails.filter((line) => !line.startsWith("startup_")).slice(-4).join("\n")}
            </pre>}
          </div>
          {(status === "stopped" || status === "error") && (
            <Button size="sm" onClick={() => void restart()}>
              {remote ? "Reconnect" : "Restart agent"}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="z-10 bg-background pt-2 pb-3">
      <div className="conversation-lane">
        {(queue.steering.length > 0 || queue.followUp.length > 0) && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {queue.steering.map((message, index) => (
              <QueueChip
                key={`steer-${index}-${message}`}
                label="steering"
                message={message}
                live={index < (queue.liveSteered ?? 0)}
                disabled={branching}
                onEdit={() => void editQueued(message, "steering")}
                onRemove={() => void removeQueued(message, "steering")}
              />
            ))}
            {queue.followUp.map((message, index) => (
              <QueueChip
                key={`follow-${index}-${message}`}
                label="after yield"
                message={message}
                disabled={branching}
                onPromote={() => void promoteQueued(message)}
                onEdit={() => void editQueued(message, "followUp")}
                onRemove={() => void removeQueued(message, "followUp")}
              />
            ))}
            {busy && (
              <button
                type="button"
                disabled={branching || submitting}
                title="Stop the current turn and continue with queued messages"
                onClick={() => void sendQueuedNow()}
                className="flex items-center gap-1 rounded-full border border-dashed px-2 py-1 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                <ChevronsRight aria-hidden="true" className="size-3" />
                Stop &amp; send queued
              </button>
            )}
          </div>
        )}

        {images.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {images.map((image, index) => (
              <div key={index} className="group relative">
                <img
                  src={`data:${image.mimeType};base64,${image.data}`}
                  alt="attachment"
                  className="h-16 w-16 rounded-lg border object-cover"
                />
                <button
                  type="button"
                  className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                  onClick={() => setImages((current) => current.filter((_, i) => i !== index))}
                  aria-label="Remove attachment"
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        <AgentRequestCard />
        <BtwPanel active={active} />

        <div className="relative">
          {suggestions.length > 0 && (
            <div className="anim-in absolute bottom-full mb-2 w-full overflow-hidden rounded-xl border bg-popover shadow-xl">
              <div className="border-b px-3 py-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                Slash commands
              </div>
              <div ref={suggestionsRef} className="max-h-64 overflow-y-auto p-1">
                {suggestions.map((command, index) => (
                  <button
                    key={command.name}
                    type="button"
                    disabled={disabled}
                    onMouseEnter={() => setSuggestionIndex(index)}
                    onClick={() => chooseCommand(command)}
                    className={cn(
                      "flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-xs",
                      index === suggestionIndex ? "bg-muted text-foreground" : "text-muted-foreground",
                    )}
                  >
                    <span className="font-mono text-foreground/90">/{command.name}</span>
                    {command.input?.hint && <span className="font-mono text-[10px] text-muted-foreground/70">{command.input.hint}</span>}
                    <span className="truncate">{command.description}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div
            ref={dropTargetRef}
            className={cn(
              "@container rounded-2xl border border-border/80 bg-card shadow-[0_8px_30px_-12px_rgba(0,0,0,0.45)] focus-within:border-ring/60 focus-within:ring-3 focus-within:ring-ring/10",
              canDrop && draggingFiles && "border-ring ring-3 ring-ring/20",
              execution && ["exec-mode", executionClass, execution.excludeFromContext && "exec-private"],
            )}
          >
            <PromptEditor
              ref={editorRef}
              aria-label="Prompt"
              disabled={branching}
              value={draft}
              onChange={setDraft}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              placeholder={asidePrimary ? "Ask an aside — Enter again steers now · Alt+Enter queues a follow-up" : busy ? "Steer the agent — Enter inserts now · Alt+Enter queues a follow-up" : "Ask Oh My Pi anything, or type / for commands"}
              className="max-h-52 min-h-11 px-3.5 pt-3 pb-1 text-[13.5px]"
            />
            <div className="flex flex-wrap items-center gap-1.5 px-2 pb-2 @max-[10rem]:px-0.5">
              <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate pl-1.5 text-[10px] text-muted-foreground/70 @max-[18rem]:basis-full">
                {canDrop && draggingFiles ? (remote ? "Drop to attach images" : "Drop to reference files or attach images")
                  : readingDroppedImages ? "Loading dropped images…"
                  : status === "starting" ? "Starting omp… You can write while it loads."
                  : localExecution ? (
                    <span className={cn("exec-badge", runningClass)}>
                      <span className="status-dot exec-pulse" aria-hidden="true" />
                      Running {localExecution.kind === "python" ? "Python" : "shell"}…
                    </span>
                  )
                  : execution ? (
                    <span
                      className={cn("exec-badge", executionClass)}
                      title={execution.excludeFromContext
                        ? "Runs without a model turn and outside model context"
                        : "Runs without a model turn; output is added to model context"}
                    >
                      {execution.kind === "python"
                        ? <Braces aria-hidden="true" className="size-3" />
                        : <SquareTerminal aria-hidden="true" className="size-3" />}
                      <span>{execution.kind === "python" ? "Python" : "Shell"}</span>
                      <span className="exec-badge-note">{execution.excludeFromContext ? "outside context" : "no model turn"}</span>
                    </span>
                  )
                  : pendingAside ? "Enter again to steer directly"
                  : busy ? "agent is working"
                  : draft.startsWith("/") ? "slash command"
                  : "Enter to send · Shift+Enter newline"}
              </span>
              <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5">
                {images.length > 0 && (
                  <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                    <ImagePlus className="size-3" /> {images.length}
                  </span>
                )}
                <ComposerGitStatus active={active} />
                <ComposerModelControls onOpenModels={onOpenModels} />
                <div className="flex shrink-0 items-center gap-1.5">
                  {(busy || localExecution) && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={stop}
                      disabled={branching}
                      aria-label={localExecution ? "Stop command" : "Stop the agent"}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <Square className="size-3.5 fill-current" />
                    </Button>
                  )}
                  <SendButton
                    disabled={disabled || (!draft.trim() && images.length === 0)}
                    onClick={() => submit()}
                    pending={submitting || Boolean(localExecution) || status === "starting"}
                  >
                    {execution ? "Run" : sideQuestionDraft ? draft.trim() === "/btw" ? "History" : "Ask" : queueDraft ? "Queue" : busy ? asidePrimary ? "Aside" : "Steer" : "Send"}
                  </SendButton>
                  {busy && !localExecution && (
                    <DropdownMenu>
                      <DropdownMenuTrigger render={
                        <Button variant="outline" size="icon-sm" disabled={branching} aria-label="Choose how to send" title="Choose how to send" />
                      }>
                        <ChevronDown aria-hidden="true" className="size-3.5" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent side="top" align="end" className="w-64">
                        <DropdownMenuGroup>
                          <DropdownMenuLabel>While the agent works</DropdownMenuLabel>
                          <DropdownMenuItem disabled={disabled || (!draft.trim() && !images.length)} onClick={() => submit("steer")} className="items-start py-1.5">
                            <span className="flex min-w-0 flex-col">
                              <span className="text-xs">Steer now</span>
                              <span className="text-[10px] text-muted-foreground">Insert into the current turn</span>
                            </span>
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={disabled || (!draft.trim() && !images.length)} onClick={() => submit("followUp")} className="items-start py-1.5">
                            <span className="flex min-w-0 flex-col">
                              <span className="text-xs">Queue follow-up</span>
                              <span className="text-[10px] text-muted-foreground">Run after this turn ends</span>
                            </span>
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={disabled || !canAside} onClick={() => submit("aside")} className="items-start py-1.5">
                            <span className="flex min-w-0 flex-col">
                              <span className="text-xs">Ask aside</span>
                              <span className="text-[10px] text-muted-foreground">Answer in a side conversation</span>
                            </span>
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={disabled || !draft.trim() || images.length > 0 || btwBusy} onClick={() => void submitSideQuestion()} className="items-start py-1.5">
                            <span className="flex min-w-0 flex-col">
                              <span className="text-xs">Ask side question</span>
                              <span className="text-[10px] text-muted-foreground">Open a /btw conversation</span>
                            </span>
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={disabled || (!draft.trim() && !images.length) || draft.trim().startsWith("/") || Boolean(execution)}
                            onClick={() => void interruptAndSend()}
                            className="items-start py-1.5"
                          >
                            <span className="flex min-w-0 flex-col">
                              <span className="text-xs">Stop &amp; send</span>
                              <span className="text-[10px] text-muted-foreground">Interrupt the current turn, then send</span>
                            </span>
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
        <ComposerStatus />
      </div>
    </div>
  );
}

const modelControlClass = "min-w-0 gap-1 rounded-md text-xs text-muted-foreground @max-[22rem]:w-7 @max-[22rem]:px-0";

function ComposerModelControls({ onOpenModels }: { onOpenModels: () => void }) {
  const model = useRuntimeStore((state) => modelLabel(state.session?.model));
  const level = useRuntimeStore((state) => state.session?.thinkingLevel ?? "off");
  const levels = useRuntimeStore((state) => state.thinkingLevels);
  const setThinkingLevel = useRuntimeStore((state) => state.setThinkingLevel);
  const thinkingLabel = useRuntimeStore((state) => state.remote ? "Thinking level" : "Global thinking level");

  return (
    <>
      <Button type="button" variant="ghost" size="sm" className={modelControlClass}
        onClick={onOpenModels} aria-label={`Choose model: ${model}`} title={`Choose model: ${model}`}>
        <Cpu aria-hidden="true" className="size-3.5 @min-[22rem]:hidden" />
        <span className="max-w-32 truncate @max-[22rem]:hidden">{model}</span>
        <ChevronDown aria-hidden="true" className="size-3 @max-[22rem]:hidden" />
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger render={
          <Button variant="ghost" size="sm" className={modelControlClass} aria-label={`${thinkingLabel}: ${level}`} title={`${thinkingLabel}: ${level}`} />
        }>
          <Brain aria-hidden="true" className="size-3.5 @min-[22rem]:hidden" />
          <span className="capitalize @max-[22rem]:hidden">{level}</span>
          <ChevronDown aria-hidden="true" className="size-3 @max-[22rem]:hidden" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="w-44">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{thinkingLabel}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {levels.length ? (
              <DropdownMenuRadioGroup value={level} onValueChange={(value) => void setThinkingLevel(value)}>
                {levels.map((value) => <DropdownMenuRadioItem key={value} value={value} className="capitalize">{value}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            ) : <DropdownMenuItem disabled>No levels</DropdownMenuItem>}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

const queueChipActionClass = "flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground disabled:pointer-events-none disabled:opacity-50";

function QueueChip({
  label,
  message,
  live,
  onRemove,
  onPromote,
  onEdit,
  disabled,
}: {
  label: string;
  message: string;
  live?: boolean;
  disabled: boolean;
  onRemove: () => void;
  onPromote?: () => void;
  onEdit?: () => void;
}) {
  return (
    <div className="flex max-w-full items-center gap-1.5 rounded-full border bg-muted/40 py-1 pr-1 pl-2.5 text-[10px]">
      <span className="uppercase tracking-wide text-muted-foreground/80">{label}</span>
      {live && <span className="text-amber-500">live</span>}
      <span className="max-w-64 truncate text-foreground/80"><PromptText text={message} /></span>
      {!live && onPromote && (
        <button type="button" onClick={onPromote} disabled={disabled} aria-label="Send queued message now" title="Send now (steer)" className={queueChipActionClass}>
          <Send className="size-3" />
        </button>
      )}
      {!live && onEdit && (
        <button type="button" onClick={onEdit} disabled={disabled} aria-label="Edit queued message" title="Edit queued message" className={queueChipActionClass}>
          <Pencil className="size-3" />
        </button>
      )}
      {!live && (
        <button type="button" onClick={onRemove} disabled={disabled} aria-label="Remove queued message" title="Remove queued message" className={queueChipActionClass}>
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}
