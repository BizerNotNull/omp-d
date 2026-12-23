import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { ChevronDown, Maximize2, Minimize2, Plus, TerminalSquare, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppStore } from "@/lib/omp/store";
import { TerminalSession, terminalError, type TerminalTarget } from "@/lib/terminal/session";
import { cn } from "@/lib/utils";
import "@xterm/xterm/css/xterm.css";

type ShellStatus = { state: "starting" | "running" | "closed" } | { state: "error"; message: string };
type TerminalTab = { id: string; number: number; error?: string };
type TerminalTabs = { tabs: TerminalTab[]; activeId?: string };

export interface TerminalPanelProps {
  target: TerminalTarget;
  open: boolean;
  onHide: () => void;
}

function terminalTheme(dark: boolean) {
  return {
    background: dark ? "#0a0a0a" : "#ffffff",
    foreground: dark ? "#fafafa" : "#262626",
    cursor: dark ? "#fafafa" : "#262626",
    cursorAccent: dark ? "#0a0a0a" : "#ffffff",
    selectionBackground: dark ? "#ffffff38" : "#00000025",
    black: dark ? "#262626" : "#262626",
    red: dark ? "#f87171" : "#b91c1c",
    green: dark ? "#86efac" : "#15803d",
    yellow: dark ? "#fde047" : "#a16207",
    blue: dark ? "#93c5fd" : "#1d4ed8",
    magenta: dark ? "#d8b4fe" : "#7e22ce",
    cyan: dark ? "#67e8f9" : "#0e7490",
    white: dark ? "#d4d4d4" : "#d4d4d4",
    brightBlack: "#737373",
    brightRed: dark ? "#fca5a5" : "#dc2626",
    brightGreen: dark ? "#bbf7d0" : "#16a34a",
    brightYellow: dark ? "#fef08a" : "#ca8a04",
    brightBlue: dark ? "#bfdbfe" : "#2563eb",
    brightMagenta: dark ? "#e9d5ff" : "#9333ea",
    brightCyan: dark ? "#a5f3fc" : "#0891b2",
    brightWhite: dark ? "#fafafa" : "#fafafa",
  };
}

function ShellView({ target, visible, tabId, onStatus }: {
  target: TerminalTarget;
  visible: boolean;
  tabId: string;
  onStatus: (id: string, status: ShellStatus) => void;
}) {
  const theme = useAppStore((state) => state.preferences.theme);
  const hostRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<(() => void) | null>(null);
  const visibleRef = useRef(visible);
  const { cwd, destination } = target;
  visibleRef.current = visible;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let session: TerminalSession | undefined;
    let frame = 0;
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, "Liberation Mono", Menlo, monospace',
      fontSize: 13,
      lineHeight: 1.2,
      scrollback: 10000,
      theme: terminalTheme(useAppStore.getState().preferences.theme === "dark"),
      allowProposedApi: false,
    });
    terminalRef.current = terminal;
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    const fit = () => {
      if (disposed || !visibleRef.current || host.clientWidth === 0 || host.clientHeight === 0) return;
      try {
        fitAddon.fit();
      } catch (error) {
        onStatus(tabId, { state: "error", message: `Could not size terminal: ${terminalError(error)}` });
      }
    };
    fitRef.current = fit;
    try {
      terminal.open(host);
      fit();
      // Leave the application's window shortcut untouched, including on macOS.
      terminal.attachCustomKeyEventHandler((event) => !((event.ctrlKey || event.metaKey) && event.code === "Backquote"));
      const input = terminal.onData((data) => session?.write(data));
      const resize = terminal.onResize(({ cols, rows }) => session?.resize(cols, rows));
      session = new TerminalSession({ cwd, destination }, terminal.cols, terminal.rows, (event) => {
        if (disposed) return;
        if (event.type === "data") {
          terminal.write(new Uint8Array(event.data));
        } else if (event.type === "exit") {
          onStatus(tabId, destination && event.code !== 0
            ? { state: "error", message: `SSH terminal exited with code ${event.code}.` }
            : { state: "closed" });
        } else {
          onStatus(tabId, { state: "error", message: event.message });
          terminal.write(`\r\n[Terminal error: ${event.message.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")}]\r\n`);
        }
      }, () => {
        if (!disposed) onStatus(tabId, { state: "running" });
      });
      onStatus(tabId, { state: "starting" });
      // A create failure is delivered through the same visible error path as native errors.
      const observer = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(fit);
      });
      observer.observe(host);
      if (visibleRef.current) terminal.focus();
      return () => {
        disposed = true;
        cancelAnimationFrame(frame);
        observer.disconnect();
        input.dispose();
        resize.dispose();
        session?.close();
        terminal.dispose();
        terminalRef.current = null;
        fitRef.current = null;
      };
    } catch (error) {
      onStatus(tabId, { state: "error", message: `Could not open terminal: ${terminalError(error)}` });
      session?.close();
      terminal.dispose();
      terminalRef.current = null;
      fitRef.current = null;
      return () => { disposed = true; };
    }
  }, [cwd, destination, tabId, onStatus]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (terminal) terminal.options.theme = terminalTheme(theme === "dark");
  }, [theme]);

  useEffect(() => {
    if (!visible) {
      terminalRef.current?.blur();
      return;
    }
    const frame = requestAnimationFrame(() => {
      fitRef.current?.();
      if (visibleRef.current) terminalRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  return <div ref={hostRef} id={`terminal-view-${tabId}`} role="tabpanel" aria-labelledby={`terminal-tab-${tabId}`} className={cn("absolute inset-0 overflow-hidden", !visible && "hidden")} />;
}

function heightBounds() {
  const max = Math.max(100, window.innerHeight - 320);
  return { min: Math.min(140, max), max };
}

export function TerminalPanel({ target, open, onHide }: TerminalPanelProps) {
  const [{ tabs, activeId }, setTabState] = useState<TerminalTabs>({ tabs: [] });
  const [height, setHeight] = useState(() => Math.min(280, heightBounds().max));
  const [maximized, setMaximized] = useState(false);
  const [bounds, setBounds] = useState(heightBounds);
  const previous = useRef({ open: false, hasTabs: false });
  const nextNumber = useRef(1);
  const dragRef = useRef<{ id: number; y: number; height: number } | null>(null);
  const [previewHeight, setPreviewHeight] = useState<number>();

  const addTab = useCallback(() => {
    const tab = { id: crypto.randomUUID(), number: nextNumber.current++ };
    setTabState((current) => ({ tabs: [...current.tabs, tab], activeId: tab.id }));
  }, []);

  useEffect(() => {
    const hasTabs = tabs.length > 0;
    if (!hasTabs && previous.current.hasTabs) {
      onHide();
    } else if (!hasTabs && open && !previous.current.open) {
      addTab();
    }
    previous.current.open = open;
    previous.current.hasTabs = hasTabs;
  }, [open, tabs.length, onHide, addTab]);

  useEffect(() => {
    const resize = () => {
      const next = heightBounds();
      setBounds(next);
      setHeight((current) => Math.max(next.min, Math.min(next.max, current)));
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  const onStatus = useCallback((id: string, status: ShellStatus) => {
    setTabState((current) => {
      const index = current.tabs.findIndex((tab) => tab.id === id);
      const tab = current.tabs[index];
      if (!tab) return current;
      if (status.state === "closed") {
        return {
          tabs: current.tabs.filter((item) => item.id !== id),
          activeId: current.activeId === id
            ? (current.tabs[index + 1] ?? current.tabs[index - 1])?.id
            : current.activeId,
        };
      }
      const error = status.state === "error" ? status.message : undefined;
      if (tab.error === error) return current;
      return { ...current, tabs: current.tabs.with(index, { ...tab, error }) };
    });
  }, []);

  const setActiveId = (id: string) => {
    setTabState((current) => current.activeId !== id && current.tabs.some((tab) => tab.id === id)
      ? { ...current, activeId: id }
      : current);
  };

  const changeHeight = (next: number) => {
    setMaximized(false);
    setHeight(Math.max(bounds.min, Math.min(bounds.max, next)));
  };
  const displayedHeight = maximized ? bounds.max : previewHeight ?? height;
  const resizeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 50 : 10;
    let next: number;
    if (event.key === "ArrowUp") next = displayedHeight + step;
    else if (event.key === "ArrowDown") next = displayedHeight - step;
    else if (event.key === "Home") next = bounds.min;
    else if (event.key === "End") next = bounds.max;
    else return;
    event.preventDefault();
    changeHeight(next);
  };
  const resizePointer = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag?.id !== event.pointerId) return;
    const next = drag.height + drag.y - event.clientY;
    // Keep the starting height until release so a collapsed terminal can reopen at that size.
    const collapse = next <= bounds.min - 48;
    if (event.type === "pointerup") {
      if (collapse) onHide();
      else changeHeight(next);
    } else {
      setPreviewHeight(collapse ? 0 : Math.max(bounds.min, Math.min(bounds.max, next)));
    }
  };
  const activeError = tabs.find((tab) => tab.id === activeId)?.error;

  return (
    <section aria-label="Terminal panel" className={cn("min-h-0 flex-col border-t bg-background", maximized ? "absolute inset-0 z-20" : "relative shrink-0", open && tabs.length > 0 ? "flex" : "hidden", displayedHeight === 0 && "invisible overflow-hidden border-t-0")} style={maximized ? undefined : { height: displayedHeight }}>
      <div
        role="separator"
        aria-label="Resize terminal panel"
        aria-orientation="horizontal"
        aria-valuemin={0}
        title="Drag to resize or hide terminal"
        aria-valuemax={bounds.max}
        aria-valuenow={displayedHeight}
        aria-valuetext={`${Math.round(displayedHeight)} pixels high`}
        tabIndex={0}
        className={cn("absolute -top-1 z-10 h-2 w-full cursor-row-resize touch-none outline-none hover:bg-primary/20 focus-visible:bg-primary/30", maximized && "hidden")}
        onKeyDown={resizeKey}
        onPointerDown={(event) => {
          if (event.button !== 0 || dragRef.current) return;
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragRef.current = { id: event.pointerId, y: event.clientY, height: displayedHeight };
        }}
        onPointerMove={resizePointer}
        onPointerUp={resizePointer}
        onLostPointerCapture={(event) => {
          if (dragRef.current?.id !== event.pointerId) return;
          dragRef.current = null;
          setPreviewHeight(undefined);
        }}
      />
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-2">
        <TerminalSquare className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="max-w-40 truncate text-xs font-medium" title={target.destination}>{target.destination ?? "Terminal"}</span>
        <div role="tablist" aria-label="Terminal tabs" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const label = `Shell ${tab.number}${tab.error !== undefined ? " · error" : ""}`;
            return (
              <div key={tab.id} className={cn("flex shrink-0 items-center rounded-md text-xs", activeId === tab.id ? "bg-muted text-foreground" : "text-muted-foreground")}>
                <button
                  type="button"
                  role="tab"
                  id={`terminal-tab-${tab.id}`}
                  aria-controls={`terminal-view-${tab.id}`}
                  aria-selected={activeId === tab.id}
                  tabIndex={activeId === tab.id ? 0 : -1}
                  className="rounded-md px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setActiveId(tab.id)}
                  onKeyDown={(event) => {
                    let index = tabs.findIndex((item) => item.id === tab.id);
                    if (event.key === "ArrowRight") index = (index + 1) % tabs.length;
                    else if (event.key === "ArrowLeft") index = (index - 1 + tabs.length) % tabs.length;
                    else if (event.key === "Home") index = 0;
                    else if (event.key === "End") index = tabs.length - 1;
                    else return;
                    event.preventDefault();
                    setActiveId(tabs[index].id);
                    document.getElementById(`terminal-tab-${tabs[index].id}`)?.focus();
                  }}
                >{label}</button>
                <Button variant="ghost" size="icon-xs" aria-label={`Close shell ${tab.number}`} title={`Close shell ${tab.number}`} onClick={() => onStatus(tab.id, { state: "closed" })}><X className="size-3" /></Button>
              </div>
            );
          })}
        </div>
        <Button variant="ghost" size="icon-xs" aria-label="New terminal" title="New terminal" onClick={addTab}><Plus /></Button>
        <Button variant="ghost" size="icon-xs" aria-label={maximized ? "Restore terminal panel" : "Maximize terminal panel"} title={maximized ? "Restore panel" : "Maximize panel"} onClick={() => setMaximized((value) => !value)}>{maximized ? <Minimize2 /> : <Maximize2 />}</Button>
        <Button variant="ghost" size="icon-xs" aria-label="Hide terminal panel" title="Hide terminal (Ctrl+`)" onClick={onHide}><ChevronDown /></Button>
      </div>
      {activeError !== undefined && <div role="alert" className="max-h-20 shrink-0 overflow-auto break-words border-b px-3 py-1.5 text-xs text-destructive">{activeError}</div>}
      <div className="relative m-2 min-h-0 flex-1">
        {tabs.map((tab) => <ShellView key={tab.id} target={target} visible={open && activeId === tab.id} tabId={tab.id} onStatus={onStatus} />)}
      </div>
    </section>
  );
}
