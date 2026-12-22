import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDownToLine,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  Copy,
  Download,
  Eye,
  File as FileIcon,
  FileCode2,
  Folder,
  FolderUp,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { cn } from "@/lib/utils";
import { invoke } from "@/lib/diagnostics";
import type { Preview } from "@/lib/remote-preview";
import type { FileTarget } from "@/lib/remote-reference";
import { codeLines, languageFor, type CodeToken } from "./remote-file-highlight";
import { remoteBreadcrumbs, remoteDirectory, remoteJoin } from "./remote-path";
import { RemoteMarkdown } from "./RemoteMarkdown";

type ReadRequest = { offset: number | null; tail: boolean; line: number | null };
type LoadedFile = { destination: string; path: string; preview: Preview };
type EditorState = { destination: string; path: string; file: string; text: string; base: string; version: string; saving: boolean; error?: string };
type Notice = { kind: "info" | "error"; text: string };

const markdownPath = /\.(?:md|markdown|mdx)$/i;
const ROW_HEIGHT = 18;
const OVERSCAN = 30;

/** Full tab body for one remote file: reads pages, previews, edits, and navigates. */
export function RemoteFileView({ destination, target, active, onOpen, onAdd, onDirty }: {
  destination: string;
  target: FileTarget;
  active: boolean;
  onOpen: (target: FileTarget) => void;
  onAdd: (text: string) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const path = target.path;
  const [content, setContent] = useState<LoadedFile>();
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [tail, setTail] = useState(false);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [selection, setSelection] = useState("");
  const [editorState, setEditorState] = useState<EditorState>();
  const [mode, setMode] = useState<"rendered" | "source">(target.line === undefined ? "rendered" : "source");
  const [directoryFilter, setDirectoryFilter] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);

  const requestSeq = useRef(0);
  const inFlight = useRef<string | undefined>(undefined);
  const attemptedLine = useRef<string | undefined>(undefined);
  const noticeTimer = useRef<number | undefined>(undefined);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const revealedTarget = useRef<string | undefined>(undefined);
  const revealedMatch = useRef<string | undefined>(undefined);
  const lastOffset = useRef<number | undefined>(undefined);
  const onDirtyRef = useRef(onDirty);
  const pathRef = useRef(path);
  const destinationRef = useRef(destination);
  onDirtyRef.current = onDirty;
  pathRef.current = path;
  destinationRef.current = destination;

  const loaded = content?.path === path && content.destination === destination ? content.preview : undefined;
  const editor = editorState?.path === path && editorState.destination === destination ? editorState : undefined;
  const editing = editor !== undefined;
  const text = loaded?.kind === "text" ? loaded.text : undefined;
  const rendered = loaded !== undefined && text !== undefined && !editing && mode === "rendered" && markdownPath.test(loaded.path);
  const canEdit = loaded?.kind === "text" && loaded.text !== undefined && loaded.version !== undefined;
  const dirty = editor !== undefined && editor.text !== editor.base;

  const showNotice = useCallback((kind: Notice["kind"], value: string) => {
    window.clearTimeout(noticeTimer.current);
    setNotice({ kind, text: value });
    noticeTimer.current = window.setTimeout(() => setNotice(undefined), kind === "error" ? 7000 : 3500);
  }, []);

  const read = useCallback((request: ReadRequest) => {
    const requestPath = pathRef.current;
    const requestDestination = destinationRef.current;
    const key = `${requestDestination}\u0000${requestPath}\u0000${request.offset}\u0000${request.tail}\u0000${request.line}`;
    if (inFlight.current === key) return;
    inFlight.current = key;
    const id = ++requestSeq.current;
    setRequesting(true);
    setError(undefined);
    invoke<Preview>("read_remote_file", {
      destination: requestDestination,
      path: requestPath,
      offset: request.offset,
      tail: request.tail,
      line: request.line,
    }).then(
      (preview) => {
        if (inFlight.current === key) inFlight.current = undefined;
        if (id !== requestSeq.current || pathRef.current !== requestPath) return;
        setContent({ destination: requestDestination, path: requestPath, preview });
        setRequesting(false);
        setSelection("");
      },
      (reason: unknown) => {
        if (inFlight.current === key) inFlight.current = undefined;
        if (id !== requestSeq.current || pathRef.current !== requestPath) return;
        setRequesting(false);
        setError(describeError(reason, "Could not read the remote file."));
      },
    );
  }, []);

  // Reset per-file state only when the component is reused for another target.
  const previousTarget = useRef(`${destination}\u0000${path}`);
  useEffect(() => {
    const key = `${destination}\u0000${path}`;
    if (previousTarget.current === key) return;
    previousTarget.current = key;
    requestSeq.current++;
    inFlight.current = undefined;
    attemptedLine.current = undefined;
    setContent(undefined);
    setEditorState(undefined);
    setRequesting(false);
    setError(undefined);
    setNotice(undefined);
    setSelection("");
    setQuery("");
    setMatchIndex(0);
    setTail(false);
    setMode("rendered");
    setDirectoryFilter("");
    setConfirmDiscard(false);
  }, [destination, path]);

  useEffect(() => {
    if (!active || (content?.path === path && content.destination === destination)) return;
    if (target.line !== undefined) attemptedLine.current = `${destination}\u0000${path}\u0000${target.line}`;
    read({ offset: null, tail: false, line: target.line ?? null });
  }, [active, content, destination, path, read, target.line]);

  useEffect(() => {
    if (target.line !== undefined && loaded?.kind === "text" && markdownPath.test(loaded.path)) setMode("source");
  }, [target.line, loaded?.path, loaded?.kind]);

  useEffect(() => {
    if (!active || !loaded || editor || target.line === undefined) return;
    if (loaded.kind !== "text" || loaded.text === undefined) return;
    const lastLine = loaded.firstLine + loaded.text.split("\n").length - 1;
    if (target.line >= loaded.firstLine && target.line <= lastLine) return;
    const key = `${destination}\u0000${path}\u0000${target.line}`;
    if (attemptedLine.current === key) return;
    attemptedLine.current = key;
    setTail(false);
    read({ offset: null, tail: false, line: target.line });
  }, [active, loaded, editor, destination, path, target.line, read]);

  const directoryEntries = useMemo(() => loaded?.kind === "directory" ? loaded.entries ?? [] : [], [loaded]);
  const entries = useMemo(() => {
    const filter = directoryFilter.trim().toLocaleLowerCase();
    const sorted = [...directoryEntries].sort((left, right) => {
      const leftDirectory = left.endsWith("/");
      const rightDirectory = right.endsWith("/");
      if (leftDirectory !== rightDirectory) return leftDirectory ? -1 : 1;
      return left.localeCompare(right, undefined, { sensitivity: "base", numeric: true });
    });
    return filter ? sorted.filter((name) => name.toLocaleLowerCase().includes(filter)) : sorted;
  }, [directoryEntries, directoryFilter]);
  const crumbs = useMemo(() => loaded?.kind === "directory" ? remoteBreadcrumbs(loaded.path) : [], [loaded]);

  const loadedPath = loaded?.path;
  const language = useMemo(() => loadedPath ? languageFor(loadedPath) : undefined, [loadedPath]);
  const lines = useMemo(() => text === undefined ? [] : text.split("\n"), [text]);
  const gutterDigits = Math.max(3, String((loaded?.firstLine ?? 1) + Math.max(0, lines.length - 1)).length);
  const tokens = useMemo(() => text === undefined ? [] : codeLines(text, language), [text, language]);
  const matchInfo = useMemo(() => {
    const starts = findMatchStarts(lines, query);
    const offsets: number[] = [];
    const ends: number[] = [];
    let total = 0;
    for (const line of starts) {
      offsets.push(total);
      total += line.length;
      ends.push(total);
    }
    return { starts, offsets, ends, total };
  }, [lines, query]);
  const matchCount = matchInfo.total;
  const activeMatch = matchCount ? Math.min(matchIndex, matchCount - 1) : 0;

  useEffect(() => {
    setMatchIndex(0);
  }, [query, loadedPath, loaded?.offset]);
  useEffect(() => {
    if (matchCount === 0 ? matchIndex !== 0 : matchIndex >= matchCount) setMatchIndex(0);
  }, [matchCount, matchIndex]);
  useEffect(() => {
    if (!active || rendered || !query || matchCount === 0) return;
    const key = `${loadedPath}\u0000${loaded?.offset ?? 0}\u0000${query}\u0000${activeMatch}`;
    if (revealedMatch.current === key) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const mark = scroller.querySelector<HTMLElement>(`[data-match="${activeMatch}"]`);
    if (mark) {
      reveal(scroller, mark);
      revealHorizontal(scroller, mark);
      revealedMatch.current = key;
      return;
    }
    let lineIndex = -1;
    for (let index = 0; index < matchInfo.ends.length; index++) {
      if (activeMatch < matchInfo.ends[index]) {
        lineIndex = index;
        break;
      }
    }
    if (lineIndex < 0) {
      revealedMatch.current = key;
      return;
    }
    scroller.scrollTop = Math.max(0, lineIndex * ROW_HEIGHT - Math.floor(scroller.clientHeight / 3));
    setScrollTop(scroller.scrollTop);
  }, [active, rendered, query, matchCount, activeMatch, loadedPath, loaded?.offset, matchInfo, scrollTop]);

  useEffect(() => {
    if (!active || editing || rendered || !loaded || target.line === undefined) return;
    if (loaded.kind !== "text" || loaded.text === undefined) return;
    const key = `${destination}\u0000${path}\u0000${target.line}\u0000${target.column ?? ""}`;
    if (revealedTarget.current === key) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const index = target.line - loaded.firstLine;
    if (index < 0 || index >= lines.length) {
      revealedTarget.current = key;
      return;
    }
    const top = index * ROW_HEIGHT;
    if (top < scroller.scrollTop + 8 || top + ROW_HEIGHT > scroller.scrollTop + scroller.clientHeight - 8) {
      scroller.scrollTop = Math.max(0, top - Math.floor(scroller.clientHeight / 3));
      setScrollTop(scroller.scrollTop);
    }
    const row = scroller.querySelector<HTMLElement>(`[data-line="${target.line}"]`);
    if (!row) return;
    reveal(scroller, row);
    if (target.column !== undefined) {
      const caret = scroller.querySelector<HTMLElement>("[data-caret]");
      if (!caret) return;
      revealHorizontal(scroller, caret);
    }
    revealedTarget.current = key;
  }, [active, editing, rendered, loaded, target.line, target.column, lines.length, scrollTop, destination, path]);

  useEffect(() => {
    if (rendered || editing) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const measure = () => {
      setViewportHeight(scroller.clientHeight);
      setScrollTop(scroller.scrollTop);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [rendered, editing, active, loadedPath, mode]);

  useEffect(() => {
    setScrollTop(0);
    revealedTarget.current = undefined;
    revealedMatch.current = undefined;
    lastOffset.current = undefined;
    const scroller = scrollRef.current;
    if (scroller) scroller.scrollTop = 0;
  }, [loadedPath]);

  useEffect(() => {
    if (lastOffset.current === loaded?.offset) return;
    lastOffset.current = loaded?.offset;
    const scroller = scrollRef.current;
    if (scroller) scroller.scrollTop = 0;
    setScrollTop(0);
  }, [loaded?.offset]);

  useEffect(() => {
    if (editing || rendered) return;
    const scroller = scrollRef.current;
    if (scroller) scroller.scrollTop = 0;
    setScrollTop(0);
    revealedTarget.current = undefined;
    revealedMatch.current = undefined;
  }, [editing, rendered]);

  useEffect(() => {
    onDirtyRef.current(dirty);
  }, [dirty]);
  useEffect(() => () => {
    onDirtyRef.current(false);
    window.clearTimeout(noticeTimer.current);
  }, []);

  const captureSelection = useCallback(() => {
    const textarea = editorRef.current;
    if (textarea) {
      setSelection(textarea.selectionStart === textarea.selectionEnd ? "" : textarea.value.slice(textarea.selectionStart, textarea.selectionEnd));
      return;
    }
    const scroller = scrollRef.current;
    const selected = window.getSelection();
    if (!scroller || !selected || selected.isCollapsed || selected.rangeCount === 0) {
      setSelection("");
      return;
    }
    const range = selected.getRangeAt(0);
    if (!scroller.contains(range.commonAncestorContainer)) {
      setSelection("");
      return;
    }
    setSelection(selected.toString());
  }, []);

  function refresh() {
    if (editor) return;
    if (tail) {
      read({ offset: null, tail: true, line: null });
      return;
    }
    read({ offset: loaded && loaded.offset > 0 ? loaded.offset : null, tail: false, line: loaded ? null : target.line ?? null });
  }

  function toggleTail() {
    const next = !tail;
    setTail(next);
    read({ offset: null, tail: next, line: null });
  }

  function nextPage() {
    if (!loaded?.truncated) return;
    read({ offset: loaded.next, tail: false, line: null });
  }

  function firstPage() {
    read({ offset: null, tail: false, line: null });
  }

  async function copy() {
    const value = selection || (editor ? editor.text : text !== undefined ? text : loaded?.path ?? path);
    if (value === undefined) return;
    try {
      await navigator.clipboard.writeText(value);
      showNotice("info", selection ? "Copied the selection." : text !== undefined || editor ? "Copied the file." : "Copied the path.");
    } catch {
      showNotice("error", "Could not copy to the clipboard.");
    }
  }

  async function download() {
    if (!loaded || loaded.kind === "directory") return;
    try {
      const saved = await invoke<boolean>("download_remote_file", { destination, path: loaded.path });
      if (saved) showNotice("info", "Saved a copy.");
    } catch (reason) {
      showNotice("error", describeError(reason, "Could not save a copy."));
    }
  }

  function addSelection() {
    if (!selection) return;
    onAdd(selection);
  }

  function startEditing() {
    if (!loaded || loaded.kind !== "text" || loaded.text === undefined || loaded.version === undefined) return;
    setTail(false);
    setEditorState({ destination, path, file: loaded.path, text: loaded.text, base: loaded.text, version: loaded.version, saving: false });
    setSelection("");
  }

  function updateDraft(value: string) {
    setEditorState((current) => current ? { ...current, text: value, error: undefined } : current);
  }

  function cancelEditing() {
    if (!editor) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    setEditorState(undefined);
    setSelection("");
  }

  function discardEdits() {
    setEditorState(undefined);
    setConfirmDiscard(false);
    setSelection("");
  }

  async function saveEdits() {
    if (!editor || editor.saving) return;
    const current = editor;
    setConfirmDiscard(false);
    setEditorState((state) => state ? { ...state, saving: true, error: undefined } : state);
    try {
      await invoke<void>("save_remote_file", { destination, path: current.file, version: current.version, text: current.text });
      setEditorState((state) => state?.path === current.path && state.destination === current.destination ? undefined : state);
      setSelection("");
      showNotice("info", "Saved.");
      read({ offset: loaded && loaded.offset > 0 ? loaded.offset : null, tail: false, line: null });
    } catch (reason) {
      setEditorState((state) => state?.path === current.path && state.destination === current.destination ? { ...state, saving: false, error: `Could not save: ${describeError(reason, "the remote file changed.")}` } : state);
    }
  }

  function openEntry(name: string, directory: boolean) {
    if (!loaded) return;
    onOpen({ path: remoteJoin(loaded.path, directory ? name.replace(/\/+$/, "") : name) });
  }

  function moveMatch(delta: number) {
    if (!matchCount) return;
    setMatchIndex((current) => (current + delta + matchCount) % matchCount);
  }

  const up = loaded?.kind === "directory" && loaded.path !== "/" && loaded.path !== "~" ? remoteDirectory(loaded.path) : undefined;
  const heading = editor
    ? dirty ? "Editing · unsaved changes" : "Editing"
    : loaded === undefined
      ? requesting ? "Loading remote file…" : "Remote file"
      : loaded.kind === "directory"
        ? `${directoryEntries.length} entries${loaded.truncated ? " · more" : ""}${directoryFilter ? ` · ${entries.length} shown` : ""}`
        : loaded.kind === "text"
          ? `${(text ?? "").length === 0 ? "Empty file" : `Lines ${loaded.firstLine}–${loaded.firstLine + Math.max(0, lines.length - 1)}`} · ${formatSize(loaded.size)}${loaded.truncated ? " · more" : ""}${tail ? " · end" : ""}`
          : loaded.kind === "image"
            ? `${formatSize(loaded.size)} · image`
            : `Binary · ${formatSize(loaded.size)}`;

  const visibleStart = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil((viewportHeight || 600) / ROW_HEIGHT) + OVERSCAN * 2;
  const visibleEnd = Math.min(lines.length, visibleStart + visibleCount);

  return <section aria-label={`Remote file ${path}`} className={cn("min-h-0 w-full min-w-[360px] max-w-[650px] flex-1 flex-col overflow-hidden bg-background", active ? "flex" : "hidden")}>
    <div className="flex h-9 shrink-0 items-center gap-0.5 border-b px-1.5" onMouseDown={(event) => event.preventDefault()}>
      <Button variant="ghost" size="icon-xs" title="Refresh" aria-label="Refresh" disabled={requesting || editor !== undefined} onClick={refresh}>
        <RefreshCw aria-hidden="true" className="size-3.5" />
      </Button>
      <Button variant="ghost" size="icon-xs" title="Save a copy" aria-label="Save a copy" disabled={!loaded || loaded.kind === "directory"} onClick={download}>
        <Download aria-hidden="true" className="size-3.5" />
      </Button>
      <Button variant="ghost" size="icon-xs" title={selection ? "Copy selection" : text !== undefined || editor ? "Copy file" : "Copy path"} aria-label={selection ? "Copy selection" : text !== undefined || editor ? "Copy file" : "Copy path"} onClick={copy}>
        <Copy aria-hidden="true" className="size-3.5" />
      </Button>
      <Button variant="ghost" size="icon-xs" title="Add selection to draft" aria-label="Add selection to draft" disabled={!selection} onClick={addSelection}>
        <Plus aria-hidden="true" className="size-3.5" />
      </Button>
      {editor ? <>
        <Button variant="ghost" size="icon-xs" title="Save changes" aria-label="Save changes" disabled={editor.saving} onClick={() => void saveEdits()}>
          <Save aria-hidden="true" className="size-3.5" />
        </Button>
        <Button variant="ghost" size="icon-xs" title="Discard changes" aria-label="Discard changes" disabled={editor.saving} onClick={cancelEditing}>
          <X aria-hidden="true" className="size-3.5" />
        </Button>
      </> : canEdit ? <Button variant="ghost" size="icon-xs" title="Edit file" aria-label="Edit file" onClick={startEditing}>
        <Pencil aria-hidden="true" className="size-3.5" />
      </Button> : null}
      <span className="flex-1" />
      {loaded?.kind === "text" && editor === undefined && markdownPath.test(loaded.path) && <Button variant="ghost" size="icon-xs" title={mode === "rendered" ? "Show source" : "Show rendered Markdown"} aria-label={mode === "rendered" ? "Show source" : "Show rendered Markdown"} onClick={() => setMode((current) => current === "rendered" ? "source" : "rendered")}>
        {mode === "rendered" ? <FileCode2 aria-hidden="true" className="size-3.5" /> : <Eye aria-hidden="true" className="size-3.5" />}
      </Button>}
      {loaded?.kind === "text" && editor === undefined && <Button variant="ghost" size="icon-xs" title={tail ? "Stop showing the end" : "Show the end"} aria-label={tail ? "Stop showing the end" : "Show the end"} aria-pressed={tail} className={cn(tail && "bg-muted text-foreground")} onClick={toggleTail}>
        <ArrowDownToLine aria-hidden="true" className="size-3.5" />
      </Button>}
      {loaded?.kind === "text" && editor === undefined && !tail && loaded.offset > 0 && <Button variant="ghost" size="icon-xs" title="First page" aria-label="First page" onClick={firstPage}>
        <ChevronsLeft aria-hidden="true" className="size-3.5" />
      </Button>}
      {loaded?.kind === "text" && editor === undefined && !tail && loaded.firstLine > 1 && <Button variant="ghost" size="icon-xs" title="Previous page" aria-label="Previous page" onClick={() => read({ offset: null, tail: false, line: Math.max(1, loaded.firstLine - Math.max(1, lines.length)) })}>
        <ChevronLeft aria-hidden="true" className="size-3.5" />
      </Button>}
      {loaded?.kind === "text" && editor === undefined && !tail && loaded.truncated && <Button variant="ghost" size="icon-xs" title="Next page" aria-label="Next page" onClick={nextPage}>
        <ChevronRight aria-hidden="true" className="size-3.5" />
      </Button>}
    </div>

    {text !== undefined && editor === undefined && !rendered && <div className="flex shrink-0 items-center gap-1 border-b px-1.5 py-1">
      <SearchInput value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); moveMatch(event.shiftKey ? -1 : 1); } }} placeholder="Find in file" aria-label="Find in file" className="min-w-0 flex-1" clear={query ? { label: "Clear search", onClick: () => setQuery("") } : undefined} />
      <span className="w-14 shrink-0 text-right font-mono text-[10px] tabular-nums text-muted-foreground">{matchCount ? `${activeMatch + 1}/${matchCount}` : query ? "0/0" : ""}</span>
      <Button variant="ghost" size="icon-xs" title="Previous match" aria-label="Previous match" disabled={!matchCount} onClick={() => moveMatch(-1)}>
        <ChevronLeft aria-hidden="true" className="size-3.5" />
      </Button>
      <Button variant="ghost" size="icon-xs" title="Next match" aria-label="Next match" disabled={!matchCount} onClick={() => moveMatch(1)}>
        <ChevronRight aria-hidden="true" className="size-3.5" />
      </Button>
    </div>}

    {editor && <div className="shrink-0 border-b px-2 py-1.5">
      <div className="text-[10px] text-muted-foreground">
        {dirty ? "Unsaved changes" : "No changes"}{editor.saving ? " · Saving…" : ""}
      </div>
      {editor.error && <p role="alert" className="mt-1 rounded bg-destructive/10 px-2 py-1 text-xs break-words text-destructive">{editor.error}</p>}
      {confirmDiscard && <div role="alert" className="mt-1 flex items-center gap-2 rounded bg-muted px-2 py-1 text-xs">
        <span className="min-w-0 flex-1 truncate">Discard unsaved changes?</span>
        <Button variant="ghost" size="xs" onClick={() => setConfirmDiscard(false)}>Keep</Button>
        <Button variant="destructive" size="xs" onClick={discardEdits}>Discard</Button>
      </div>}
    </div>}

    {error && <div role="alert" className="flex shrink-0 items-start gap-2 border-b bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
      <span className="min-w-0 flex-1 break-words">{error}</span>
      <Button variant="ghost" size="xs" onClick={refresh}>Retry</Button>
    </div>}

    {loaded === undefined ? <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
      {!error && <p role="status" className="flex items-center gap-2"><LoaderCircle aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />Loading remote file…</p>}
    </div>
      : editor ? <textarea
        ref={editorRef}
        value={editor.text}
        onChange={(event) => updateDraft(event.target.value)}
        onSelect={captureSelection}
        onKeyUp={captureSelection}
        onMouseUp={captureSelection}
        spellCheck={false}
        aria-label={`Edit ${editor.file}`}
        className="min-h-0 w-full flex-1 resize-none overflow-auto rounded-none border-0 bg-[#0d1117] p-3 font-mono text-[11.5px] leading-[1.55] text-[#e6edf3] outline-none"
      />
        : loaded.kind === "directory" ? <DirectoryView
          entries={entries}
          total={directoryEntries.length}
          filter={directoryFilter}
          onFilter={setDirectoryFilter}
          crumbs={crumbs}
          up={up}
          onOpen={onOpen}
          onEntry={openEntry}
        />
          : loaded.kind === "image" ? loaded.image ? <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/20 p-3">
            <img src={loaded.image} alt={loaded.path} draggable={false} className="max-h-full max-w-full rounded border object-contain" />
          </div> : <p role="status" className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-muted-foreground">No image data was returned.</p>
            : loaded.kind === "binary" ? <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
              <FileIcon aria-hidden="true" className="size-6" />
              <p>Binary file · {formatSize(loaded.size)}</p>
              <p className="max-w-full truncate font-mono text-[10px]" title={loaded.path}>{loaded.path}</p>
              <Button variant="outline" size="sm" onClick={() => void download()}>
                <Download aria-hidden="true" className="size-3.5" />Save a copy
              </Button>
            </div>
              : rendered && text !== undefined ? <div className="min-h-0 flex-1 overflow-auto" onMouseUp={captureSelection} onKeyUp={captureSelection}>
                <RemoteMarkdown text={text} basePath={loaded.path} onOpen={onOpen} className="px-4 py-3" />
              </div>
                : text === undefined ? <p role="status" className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-muted-foreground">No text was returned.</p>
                  : <div ref={scrollRef} tabIndex={-1} className="min-h-0 flex-1 overflow-auto bg-[#0d1117] font-mono text-[11.5px] leading-[1.55] text-[#e6edf3]" onMouseUp={captureSelection} onKeyUp={captureSelection} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
                    <div className="min-w-max py-2">
                      <div aria-hidden="true" style={{ height: visibleStart * ROW_HEIGHT }} />
                      {lines.slice(visibleStart, visibleEnd).map((line, offset) => {
                        const index = visibleStart + offset;
                        const number = loaded.firstLine + index;
                        const tokensForLine = tokens[index] ?? (line ? [{ text: line }] : []);
                        const starts = matchInfo.starts[index] ?? [];
                        const targetLine = target.line === number;
                        return <div key={number} data-line={number} style={{ height: ROW_HEIGHT, lineHeight: `${ROW_HEIGHT}px` }} className={cn("flex", targetLine && "bg-amber-300/10")}>
                          <span aria-hidden="true" style={{ width: `calc(${gutterDigits}ch + 1rem)` }} className={cn("sticky left-0 z-10 shrink-0 border-r border-white/10 bg-[#0d1117] px-2 text-right text-[10px] tabular-nums select-none", targetLine ? "text-amber-300/80" : "text-white/35")}>{number}</span>
                          <span className="min-w-0 whitespace-pre px-3">
                            <LineContent
                              line={line}
                              tokens={tokensForLine}
                              starts={starts}
                              queryLength={query.length}
                              firstMatch={matchInfo.offsets[index] ?? 0}
                              activeMatch={activeMatch}
                              caret={targetLine && target.column !== undefined ? target.column - 1 : undefined}
                            />
                          </span>
                        </div>;
                      })}
                      <div aria-hidden="true" style={{ height: (lines.length - visibleEnd) * ROW_HEIGHT }} />
                    </div>
                  </div>}

    <footer className="flex h-6 shrink-0 items-center gap-1.5 border-t px-2 text-[10px] text-muted-foreground">
      {requesting && <LoaderCircle aria-hidden="true" className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />}
      <span role={notice ? "status" : undefined} className={cn("min-w-0 flex-1 truncate", notice?.kind === "error" && "text-destructive")}>{notice?.text ?? heading}</span>
      {loaded && loaded.kind === "text" && <span className="shrink-0 font-mono tabular-nums">{tail ? "tail" : loaded.offset > 0 ? "page" : "head"}</span>}
    </footer>
  </section>;
}

function LineContent({ line, tokens, starts, queryLength, firstMatch, activeMatch, caret }: {
  line: string;
  tokens: CodeToken[];
  starts: number[];
  queryLength: number;
  firstMatch: number;
  activeMatch: number;
  caret?: number;
}): ReactNode {
  const length = line.length;
  const bounds = new Set<number>([0, length]);
  let end = 0;
  for (const token of tokens) {
    end += token.text.length;
    bounds.add(end);
  }
  for (const start of starts) {
    bounds.add(Math.max(0, Math.min(length, start)));
    bounds.add(Math.max(0, Math.min(length, start + Math.max(1, queryLength))));
  }
  if (caret !== undefined) bounds.add(Math.max(0, Math.min(length, caret)));
  const points = [...bounds].sort((left, right) => left - right);
  const nodes: ReactNode[] = [];
  let tokenIndex = 0;
  let tokenStart = 0;
  let matchCursor = 0;
  let piece = 0;
  const span = Math.max(1, queryLength);
  for (let index = 0; index < points.length; index++) {
    const at = points[index];
    if (caret !== undefined && at === caret) {
      nodes.push(<span key={`caret-${at}`} aria-hidden="true" className="inline-block h-[1.15em] w-[2px] translate-y-[0.15em] bg-amber-400 align-middle" />);
    }
    const next = points[index + 1];
    if (next === undefined || next <= at) continue;
    while (tokenIndex < tokens.length && tokenStart + tokens[tokenIndex].text.length <= at) {
      tokenStart += tokens[tokenIndex].text.length;
      tokenIndex++;
    }
    const token = tokens[tokenIndex];
    while (matchCursor < starts.length && starts[matchCursor] + span <= at) matchCursor++;
    const match = matchCursor < starts.length && starts[matchCursor] <= at ? matchCursor : -1;
    const value = line.slice(at, next);
    if (!value) continue;
    const code = <span key={`code-${piece}`} className={token?.className}>{value}</span>;
    const ordinal = firstMatch + match;
    nodes.push(match >= 0
      ? <mark key={`mark-${piece}`} data-match={ordinal} className={cn("rounded-[2px] bg-yellow-300/40 text-inherit", ordinal === activeMatch && "bg-orange-400/80 text-[#0d1117]")}>{code}</mark>
      : code);
    piece++;
  }
  return nodes;
}

function DirectoryView({ entries, total, filter, onFilter, crumbs, up, onOpen, onEntry }: {
  entries: string[];
  total: number;
  filter: string;
  onFilter: (value: string) => void;
  crumbs: { name: string; path: string }[];
  up: string | undefined;
  onOpen: (target: FileTarget) => void;
  onEntry: (name: string, directory: boolean) => void;
}) {
  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b px-1.5 py-1">
      {up && <Button variant="ghost" size="icon-xs" title="Parent directory" aria-label="Parent directory" onClick={() => onOpen({ path: up })}>
        <FolderUp aria-hidden="true" className="size-3.5" />
      </Button>}
      {crumbs.map((crumb, index) => index === crumbs.length - 1
        ? <span key={crumb.path} aria-current="page" className="max-w-[12rem] shrink-0 truncate px-1 font-mono text-[10px] text-foreground">{crumb.name}</span>
        : <span key={crumb.path} className="flex shrink-0 items-center">
          <button type="button" title={crumb.path} onClick={() => onOpen({ path: crumb.path })} className="max-w-[8rem] truncate rounded px-1 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">{crumb.name}</button>
          <ChevronRight aria-hidden="true" className="size-3 shrink-0 text-muted-foreground/60" />
        </span>)}
    </div>
    <div className="flex shrink-0 items-center gap-2 border-b px-1.5 py-1">
      <SearchInput value={filter} onChange={(event) => onFilter(event.target.value)} placeholder="Filter entries" aria-label="Filter entries" className="min-w-0 flex-1" clear={filter ? { label: "Clear filter", onClick: () => onFilter("") } : undefined} />
      <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">{filter ? `${entries.length}/${total}` : total}</span>
    </div>
    <div className="min-h-0 flex-1 overflow-auto py-1">
      {entries.length === 0 ? <p role="status" className="px-3 py-4 text-xs text-muted-foreground">{filter ? "No matching entries." : "This directory is empty."}</p>
        : entries.map((name) => {
          const directory = name.endsWith("/");
          return <button key={name} type="button" title={name} onClick={() => onEntry(name, directory)} className="flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
            {directory ? <Folder aria-hidden="true" className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" /> : <FileIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
            <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{name}</span>
          </button>;
        })}
    </div>
  </div>;
}

function findMatchStarts(lines: string[], query: string): number[][] {
  if (!query) return lines.map(() => []);
  const needle = query.toLocaleLowerCase();
  return lines.map((line) => {
    const haystack = line.toLocaleLowerCase();
    const found: number[] = [];
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const at = haystack.indexOf(needle, from);
      if (at < 0) break;
      found.push(at);
      from = at + Math.max(1, needle.length);
    }
    return found;
  });
}

function reveal(scroller: HTMLElement, element: HTMLElement): void {
  const view = scroller.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  if (box.top >= view.top && box.bottom <= view.bottom) return;
  scroller.scrollTop += box.top - view.top - Math.max(0, (view.height - box.height) / 2);
}

function revealHorizontal(scroller: HTMLElement, element: HTMLElement): void {
  const view = scroller.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  if (box.left >= view.left + 72 && box.right <= view.right - 8) return;
  scroller.scrollLeft = Math.max(0, scroller.scrollLeft + box.left - view.left - 96);
}

function describeError(reason: unknown, fallback: string): string {
  const value = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
  return value.trim() || fallback;
}

function formatSize(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "unknown size";
  if (size < 1024) return `${size} B`;
  let value = size;
  for (const unit of ["KB", "MB", "GB", "TB"]) {
    value /= 1024;
    if (value < 1024) return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${unit}`;
  }
  return `${Math.round(value)} PB`;
}
