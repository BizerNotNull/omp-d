import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

const rail = 16;
const snapDistance = 48;

const minimum = { sessions: 220, inspector: 240, files: 360, settings: 152, providers: 144, roles: 192, policy: 256 };
type Panel = keyof typeof minimum;

function defaultWidth(panel: Panel, available: number, wide: boolean) {
  switch (panel) {
    case "sessions": return 280;
    case "inspector": return 272;
    case "files": return wide ? Math.min(650, Math.round(available * 0.46)) : 540;
    case "roles": return wide ? 240 : 208;
    case "policy": return Math.round(available / 3);
    default: return wide ? 176 : 160;
  }
}

function storedWidth(key: string) {
  try {
    const value = Number(localStorage.getItem(key));
    if (Number.isFinite(value) && value > 0) return value;
  } catch { /* Storage can be unavailable. */ }
}

export type CollapseState = [boolean, (collapsed: boolean) => void];

export function ResizablePanel({ panel, label, className, children, hidden = false, collapse }: {
  collapse?: CollapseState;
  panel: Panel;
  hidden?: boolean;
  label: string;
  className: string;
  children: ReactNode;
}) {
  const Tag = panel === "settings" ? "nav" : "aside";
  const right = panel === "files" || panel === "inspector";
  const direction = right ? -1 : 1;
  const key = `ompd:panelWidth:${panel}`;
  const ref = useRef<HTMLElement>(null);
  const drag = useRef<{ id: number; x: number; width: number; next?: number } | null>(null);
  const localCollapse = useState(false);
  const [collapsed, setCollapsed] = collapse ?? localCollapse;
  const [preview, setPreview] = useState<number>();
  const [preferred, setPreferred] = useState(() => storedWidth(key));
  const [size, setSize] = useState({ available: 0, left: 0, viewport: 0 });

  useLayoutEffect(() => {
    if (hidden) return;
    const container = ref.current!.parentElement!;
    const sessions = right ? container.querySelector<HTMLElement>(":scope > [data-panel=sessions]") : null;
    const measure = () => {
      const available = container.clientWidth;
      if (!available) return;
      const left = sessions?.offsetWidth ?? 0;
      const viewport = window.innerWidth;
      setSize((old) => old.available === available && old.left === left && old.viewport === viewport
        ? old : { available, left, viewport });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    if (sessions) observer.observe(sessions);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [right, hidden]);

  const { available, left, viewport } = size;
  const wide = viewport >= 1024;
  const enabled = !hidden && (right || panel === "sessions" || (panel === "policy" ? wide : viewport >= 768));
  // The two right panels are mutually exclusive and overlay the chat below lg.
  const limit = right ? (wide ? available - left - 320 : available)
    : panel === "sessions" ? Math.min(available / 2, available - 320 - (wide ? minimum.files : 0))
    : Math.min(available / 2, available - 384);
  const min = Math.min(available, minimum[panel]);
  const max = Math.max(min, Math.floor(limit));
  const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value)));
  const folded = enabled && (preview === undefined ? collapsed : preview === 0);
  const showRail = folded && !collapse;
  const width = folded ? (showRail ? rail : 0) : clamp(preview ?? preferred ?? defaultWidth(panel, available, wide));
  const Chevron = right ? ChevronLeft : ChevronRight;

  useLayoutEffect(() => {
    drag.current = null;
    setPreview(undefined);
    if (!enabled) setCollapsed(false);
  }, [enabled, setCollapsed]);

  function commit(value?: number) {
    setCollapsed(value === 0);
    // Keep the last committed width, not the minimum crossed during the drag.
    if (value === 0) return;
    setPreferred(value);
    try {
      if (value === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, String(value));
    } catch { /* Keep resizing usable without persistent storage. */ }
  }

  // Keep the separator mounted during the drag so reversing it retains pointer capture.
  const hidePanel = hidden || (folded && !showRail && preview === undefined);
  return <Tag ref={ref} data-panel={panel} aria-label={label}
    className={hidePanel ? "hidden" : folded ? `${className} [&>:not([role=separator])]:hidden` : className}
    style={enabled && available ? { width } : undefined}>
    {children}
    {enabled && !hidePanel && <div role="separator" aria-label={`Resize ${label}`} aria-orientation="vertical"
      aria-valuemin={0} aria-valuemax={max} aria-valuenow={folded ? 0 : width} aria-valuetext={folded ? "Collapsed" : `${width} pixels wide`}
      tabIndex={0} title={folded ? `Expand ${label}` : "Drag to resize or collapse · Double-click to reset"}
      className={`absolute inset-y-0 z-10 cursor-col-resize touch-none select-none outline-none ${folded
        ? "inset-x-0 flex items-center justify-center text-muted-foreground hover:bg-accent focus-visible:bg-accent"
        : `w-2 after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 hover:after:bg-primary/40 focus-visible:after:bg-primary/60 active:after:bg-primary ${right ? "-left-1" : "-right-1"}`}`}
      onDoubleClick={() => commit()}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          if (!event.repeat) setCollapsed(!folded);
          return;
        }
        const step = (event.shiftKey ? 50 : 10) * direction;
        let next: number;
        if (event.key === "ArrowLeft") next = width - step;
        else if (event.key === "ArrowRight") next = width + step;
        else if (event.key === "Home") next = min;
        else if (event.key === "End") next = max;
        else return;
        event.preventDefault();
        if (!folded || next > width) commit(clamp(next));
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.id !== event.pointerId) return;
        const delta = direction * (event.clientX - start.x);
        if (start.next === undefined && Math.abs(delta) < 4) return;
        const raw = start.width + delta;
        // A fresh drag from the rail should not have to cross the entire minimum.
        const threshold = start.width === rail ? rail + snapDistance : min - snapDistance;
        start.next = raw <= threshold ? 0 : clamp(raw);
        setPreview(start.next);
      }}
      onPointerUp={(event) => {
        const start = drag.current;
        if (start?.id !== event.pointerId) return;
        if (start.next !== undefined) commit(start.next);
        else if (folded) setCollapsed(false);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        drag.current = null;
        setPreview(undefined);
      }}>
      {showRail && <Chevron aria-hidden="true" className="pointer-events-none size-3.5" />}
    </div>}
  </Tag>;
}
