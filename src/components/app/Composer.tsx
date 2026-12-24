import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { DragDropEvent } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Brain, ChevronDown, Cpu, ImagePlus, Square, X } from "lucide-react";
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
import { PromptText } from "./PromptText";
import { PromptEditor, type PromptEditorHandle } from "./PromptEditor";
import { cn } from "@/lib/utils";
import { routesToAside, useAppStore } from "@/lib/omp/store";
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
  { name: "settings", description: "Configure Oh My Pi and desktop preferences", source: "builtin" },
  { name: "usage", description: "Show provider plan usage", source: "builtin" },
  { name: "new", description: "Start a new session", source: "builtin" },
  { name: "resume", description: "Find a project session", input: { hint: "[session id or search]" }, source: "builtin" },
  { name: "restart", description: "Restart the current agent and resume its session", source: "builtin" },
  { name: "btw", description: "Ask a side question or open side question history", input: { hint: "[question]" }, source: "builtin" },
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

export function Composer({ onOpenModels, onOpenSettings, onOpenUsage, onResume, active }: {
  onOpenModels: () => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
  onResume: (query: string) => void;
  active: boolean;
}) {
  const draft = useAppStore((state) => state.draftText);
  const setDraft = useAppStore((state) => state.setDraftText);
  const images = useAppStore((state) => state.draftImages);
  const setImages = useAppStore((state) => state.setDraftImages);
  const submitting = useAppStore((state) => state.submitting);
  const localExecution = useAppStore((state) => state.localExecution);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const readingDroppedImages = useAppStore((state) => state.droppedImagesPending) > 0;
  const readDroppedImages = useAppStore((state) => state.readDroppedImages);
  const dropTargetRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<PromptEditorHandle>(null);
  const suggestionsRef = useRef<HTMLDivElement | null>(null);
  const lastEditorToken = useRef(0);

  const busy = useAppStore((state) => state.busy);
  const useAside = useAppStore(routesToAside);
  const applyingPlan = useAppStore((state) => Boolean(state.statusMarks["ompd:plan-applying"]));
  const branching = useAppStore((state) => state.branching);
  const status = useAppStore((state) => state.status);
  const remote = useAppStore((state) => state.remote);
  const connectionError = useAppStore((state) => state.error);
  const connectionDetails = useAppStore((state) => remote && (status === "error" || status === "stopped") ? state.diagnostics : undefined);
  const commands = useAppStore((state) => state.commands);
  const queue = useAppStore((state) => state.queue);
  const editorToken = useAppStore((state) => state.editorToken);
  const prompt = useAppStore((state) => state.prompt);
  const abort = useAppStore((state) => state.abort);
  const removeQueued = useAppStore((state) => state.removeQueued);
  const restart = useAppStore((state) => state.restart);
  const newSession = useAppStore((state) => state.newSession);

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

  useEffect(() => {
    if (active && (status === "ready" || status === "starting")) editorRef.current?.focus();
  }, [active, status]);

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
  const btwCommand = /^\/btw(?:\s|$)/.test(draft.trimStart());

  function submit(behavior?: "followUp") {
    if (disabled) return;
    const text = draft.trim();
    if (!text && !images.length) return;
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
    editorRef.current?.focus();
    void prompt(behavior);
  }

  function chooseCommand(command: AvailableCommand) {
    if (command.name === "model" || command.name === "models" || command.name === "settings" || command.name === "usage") {
      setDraft("");
      if (command.name === "settings") onOpenSettings();
      else if (command.name === "usage") onOpenUsage();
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
      void abort();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit(event.altKey ? "followUp" : undefined);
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
          <div className="mb-2 flex flex-wrap gap-1.5">
            {queue.steering.map((message, index) => (
              <QueueChip
                key={`steer-${index}-${message}`}
                label="steering"
                message={message}
                live={index < (queue.liveSteered ?? 0)}
                disabled={branching}
                onRemove={() => void removeQueued(message, "steering")}
              />
            ))}
            {queue.followUp.map((message, index) => (
              <QueueChip
                key={`follow-${index}-${message}`}
                label="queued"
                message={message}
                disabled={branching}
                onRemove={() => void removeQueued(message, "followUp")}
              />
            ))}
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
              placeholder={useAside ? "Ask an aside — Alt+Enter queues a follow-up" : busy ? "Steer the agent — Enter sends now, Alt+Enter queues a follow-up" : "Ask Oh My Pi anything, or type / for commands"}
              className="max-h-52 min-h-11 px-3.5 pt-3 pb-1 text-[13.5px]"
            />
            <div className="flex flex-wrap items-center gap-1.5 px-2 pb-2 @max-[10rem]:px-0.5">
              <span className="min-w-0 flex-1 truncate pl-1.5 text-[10px] text-muted-foreground/70 @max-[18rem]:basis-full">
                {canDrop && draggingFiles ? (remote ? "Drop to attach images" : "Drop to reference files or attach images") : readingDroppedImages ? "Loading dropped images…" : status === "starting" ? "Starting omp… You can write while it loads." : localExecution ? "Running command…" : execution ? execution.kind === "python" ? "Python" : "Shell" : busy ? "agent is working" : draft.startsWith("/") ? "slash command" : "Enter to send · Shift+Enter newline"}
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
                      onClick={() => void abort()}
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
                    {execution ? "Run" : btwCommand ? draft.trim() === "/btw" ? "History" : "Ask" : useAside ? "Aside" : busy ? "Steer" : "Send"}
                  </SendButton>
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
  const model = useAppStore((state) => modelLabel(state.session?.model));
  const level = useAppStore((state) => state.session?.thinkingLevel ?? "off");
  const levels = useAppStore((state) => state.thinkingLevels);
  const setThinkingLevel = useAppStore((state) => state.setThinkingLevel);
  const thinkingLabel = useAppStore((state) => state.remote ? "Thinking level" : "Global thinking level");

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

function QueueChip({
  label,
  message,
  live,
  onRemove,
  disabled,
}: {
  label: string;
  message: string;
  live?: boolean;
  disabled: boolean;
  onRemove: () => void;
}) {
  return (
    <div className="flex max-w-full items-center gap-1.5 rounded-full border bg-muted/40 py-1 pr-1 pl-2.5 text-[10px]">
      <span className="uppercase tracking-wide text-muted-foreground/80">{label}</span>
      {live && <span className="text-amber-500">live</span>}
      <span className="max-w-64 truncate text-foreground/80"><PromptText text={message} /></span>
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label="Remove queued message"
        className="flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}
