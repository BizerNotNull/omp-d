import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowLeft, ExternalLink, LoaderCircle, Minus, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { invoke } from "@/lib/diagnostics";
import { splitExtraArgs } from "@/lib/omp/model-catalog";
import { STATS_ZOOM_LEVELS, readStatsZoom, stepStatsZoom, writeStatsZoom } from "@/lib/omp/stats-dashboard";
import { useAppStore } from "@/lib/omp/store";
import { WindowTitleBar } from "./WindowTitleBar";

interface StatsServerInfo {
  url: string;
  pid: number;
}

type StatsPageState =
  | { kind: "starting" }
  | { kind: "ready"; url: string }
  | { kind: "error"; message: string };

export function StatsPage({ port, host, onClose }: { port: number; host: string; onClose: () => void }) {
  const cwd = useAppStore((state) => state.cwd);
  const binary = useAppStore((state) => state.preferences.binary);
  const extraArgs = useAppStore((state) => state.preferences.extraArgs);
  const [pageState, setPageState] = useState<StatsPageState>({ kind: "starting" });
  const [attempt, setAttempt] = useState(0);
  const [reload, setReload] = useState(0);
  const [zoom, setZoom] = useState(readStatsZoom);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  useEffect(() => {
    writeStatsZoom(zoom);
  }, [zoom]);

  useEffect(() => {
    function onFrameMessage(event: MessageEvent) {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data: unknown = event.data;
      if (!data || typeof data !== "object") return;
      const { type, action } = data as { type?: unknown; action?: unknown };
      if (type !== "ompd-stats-zoom") return;
      if (action === "in") setZoom((current) => stepStatsZoom(current, 1));
      else if (action === "out") setZoom((current) => stepStatsZoom(current, -1));
      else if (action === "reset") setZoom(1);
    }
    window.addEventListener("message", onFrameMessage);
    return () => window.removeEventListener("message", onFrameMessage);
  }, []);

  useEffect(() => {
    if (!cwd) {
      setPageState({ kind: "error", message: "Open a workspace before viewing stats." });
      return;
    }
    let cancelled = false;
    setPageState({ kind: "starting" });
    void invoke<StatsServerInfo>("start_stats_server", {
      options: { cwd, binary: binary.trim() || "omp", extraArgs: splitExtraArgs(extraArgs) },
      port,
      host,
    }).then(
      (info) => {
        if (!cancelled) setPageState({ kind: "ready", url: info.url });
      },
      (cause) => {
        if (!cancelled) setPageState({ kind: "error", message: cause instanceof Error ? cause.message : String(cause) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [cwd, binary, extraArgs, port, host, attempt]);

  return (
    <main aria-labelledby="stats-title" className="flex h-full w-full flex-col bg-background text-foreground" onKeyDown={(event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.nativeEvent.isComposing) {
        if (event.key === "+" || event.key === "=") {
          event.preventDefault();
          setZoom((current) => stepStatsZoom(current, 1));
          return;
        }
        if (event.key === "-" || event.key === "_") {
          event.preventDefault();
          setZoom((current) => stepStatsZoom(current, -1));
          return;
        }
        if (event.key === "0") {
          event.preventDefault();
          setZoom(1);
          return;
        }
      }
      if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && event.currentTarget.contains(event.target as Node)) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }}>
      <WindowTitleBar />
      <header className="flex h-10 shrink-0 items-center gap-2 border-b bg-card px-2">
        <Button variant="ghost" size="icon-sm" aria-label="Back from stats" title="Back from stats (Esc)" onClick={onClose}>
          <ArrowLeft aria-hidden="true" className="size-4" />
        </Button>
        <h1 id="stats-title" ref={headingRef} tabIndex={-1} className="truncate text-xs font-medium outline-none">Stats</h1>
        {pageState.kind === "ready" && (
          <div className="ml-auto flex items-center gap-0.5">
            <div role="group" aria-label="Stats zoom" className="mr-1 flex items-center gap-0.5">
              <Button variant="ghost" size="icon-sm" aria-label="Zoom out stats dashboard" title="Zoom out (Ctrl+-)"
                disabled={zoom <= STATS_ZOOM_LEVELS[0]}
                onClick={() => setZoom((current) => stepStatsZoom(current, -1))}>
                <Minus aria-hidden="true" className="size-3.5" />
              </Button>
              <Button variant="ghost" size="sm" className="h-7 min-w-12 px-1.5 font-mono text-[11px] tabular-nums text-muted-foreground"
                aria-label={`Reset stats zoom to 100% (currently ${Math.round(zoom * 100)}%)`} title="Reset zoom (Ctrl+0)"
                onClick={() => setZoom(1)}>
                {Math.round(zoom * 100)}%
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label="Zoom in stats dashboard" title="Zoom in (Ctrl++)"
                disabled={zoom >= STATS_ZOOM_LEVELS[STATS_ZOOM_LEVELS.length - 1]}
                onClick={() => setZoom((current) => stepStatsZoom(current, 1))}>
                <Plus aria-hidden="true" className="size-3.5" />
              </Button>
            </div>
            <Button variant="ghost" size="icon-sm" aria-label="Reload stats dashboard" title="Reload"
              onClick={() => setReload((value) => value + 1)}>
              <RefreshCw aria-hidden="true" className="size-3.5" />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="Open stats dashboard in browser" title={pageState.url}
              onClick={() => void openUrl(pageState.url).catch(() => undefined)}>
              <ExternalLink aria-hidden="true" className="size-3.5" />
            </Button>
          </div>
        )}
      </header>
      {pageState.kind === "starting" && (
        <div role="status" className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />
          Starting stats dashboard…
        </div>
      )}
      {pageState.kind === "error" && (
        <div role="alert" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="max-w-md wrap-anywhere text-sm text-muted-foreground">{pageState.message}</p>
          <Button variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>Retry</Button>
        </div>
      )}
      {pageState.kind === "ready" && (
        <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
          <iframe ref={frameRef} key={`${pageState.url}:${reload}`} src={pageState.url} title="Stats dashboard" allow="clipboard-write"
            style={{ width: `${100 / zoom}%`, height: `${100 / zoom}%`, transform: `scale(${zoom})`, transformOrigin: "top left" }}
            className="absolute top-0 left-0 border-0 bg-background" />
        </div>
      )}
    </main>
  );
}