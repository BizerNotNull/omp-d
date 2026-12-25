import { useContext, useLayoutEffect, useRef, useState } from "react";
import { PaneActiveContext, RuntimeStoreContext } from "./runtime-context";
import { useAppStore, type AppState, type RuntimeStore } from "./store";

export type PendingEntry = AppState["pending"];

export const ACTIVE_FLUSH_INTERVAL_MS = 32;
export const BACKGROUND_FLUSH_INTERVAL_MS = 120;

export interface PanePendingTask {
  active: boolean;
  queued: boolean;
  lastFlush: number;
  flush: () => void;
}

export interface PendingFrameScheduler {
  request: (task: PanePendingTask) => void;
  cancel: (task: PanePendingTask) => void;
}

/** Runs at most one pane flush per animation frame; the focused pane has priority. */
export function createPendingFrameScheduler(
  requestFrame: (callback: (time: number) => void) => number,
  cancelFrame: (frame: number) => void,
  activeInterval = ACTIVE_FLUSH_INTERVAL_MS,
  backgroundInterval = BACKGROUND_FLUSH_INTERVAL_MS,
): PendingFrameScheduler {
  const tasks = new Set<PanePendingTask>();
  let frame: number | undefined;

  function hasPending() {
    for (const task of tasks) {
      if (task.queued) return true;
    }
    return false;
  }

  function schedule() {
    if (frame !== undefined || !hasPending()) return;
    frame = requestFrame(tick);
  }

  function tick(time: number) {
    frame = undefined;
    let activeTask: PanePendingTask | undefined;
    let backgroundTask: PanePendingTask | undefined;
    for (const task of tasks) {
      if (!task.queued) continue;
      if (task.active) {
        if (time - task.lastFlush >= activeInterval) {
          activeTask = task;
          break;
        }
      } else if (time - task.lastFlush >= backgroundInterval
        && (!backgroundTask || task.lastFlush < backgroundTask.lastFlush)) {
        backgroundTask = task;
      }
    }
    const due = activeTask ?? backgroundTask;
    if (due) {
      due.queued = false;
      due.lastFlush = time;
      due.flush();
    }
    schedule();
  }

  return {
    request(task) {
      task.queued = true;
      tasks.add(task);
      schedule();
    },
    cancel(task) {
      task.queued = false;
      tasks.delete(task);
      if (!hasPending() && frame !== undefined) {
        cancelFrame(frame);
        frame = undefined;
      }
    },
  };
}

const sharedScheduler = createPendingFrameScheduler(
  (callback) => typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(callback)
    : window.setTimeout(() => callback(performance.now()), 16),
  (frame) => {
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
    else window.clearTimeout(frame);
  },
);

/** Text-only pending updates keep the pending ids, roles, and block types. */
export function pendingStructure(pending: PendingEntry): string {
  const parts = [String(pending.length)];
  for (const { messageId, message } of pending) {
    parts.push(messageId, message.role);
    let content: unknown;
    if ("content" in message) content = message.content;
    if (typeof content === "string") {
      parts.push("string");
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== "object") {
          parts.push("?");
          continue;
        }
        const type = "type" in block && typeof block.type === "string" ? block.type : "?";
        const id = "id" in block && typeof block.id === "string" ? block.id : "";
        if (type === "text" || type === "thinking") parts.push(type);
        else parts.push(`${type}:${id}`);
      }
    }
    if (message.role === "assistant" && message.errorMessage) parts.push("error");
  }
  return parts.join("|");
}

export type TranscriptSnapshot = Pick<AppState, "messages" | "pending">;

export function isStreamSettlement(next: TranscriptSnapshot, shown: TranscriptSnapshot): boolean {
  return shown.pending.length > 0 && next.pending.length === 0
    && next.messages.length === shown.messages.length + 1;
}

interface ShownTranscript extends TranscriptSnapshot {
  structure: string;
}

/**
 * Coalesces streaming pending updates per pane while keeping messages and
 * pending atomic in one snapshot. Structural changes flush immediately; the
 * focused pane updates text at most every ~32 ms and background panes share at
 * most one flush per frame at every ~120 ms. Background settlement swaps to
 * the final message on its turn so concurrent replies do not stack frames.
 * The store still records every intermediate frame synchronously.
 */
export function usePacedTranscript(): TranscriptSnapshot {
  const store = useContext(RuntimeStoreContext);
  const active = useContext(PaneActiveContext);
  const source: RuntimeStore = store ?? useAppStore;
  const [snapshot, setSnapshot] = useState<TranscriptSnapshot>(() => {
    const state = source.getState();
    return { messages: state.messages, pending: state.pending };
  });
  const shownRef = useRef<ShownTranscript | null>(null);
  if (!shownRef.current) {
    shownRef.current = { ...snapshot, structure: pendingStructure(snapshot.pending) };
  }

  useLayoutEffect(() => {
    let disposed = false;
    const shown = shownRef.current!;
    let task: PanePendingTask;
    const apply = (state: AppState, pendingOnly = false) => {
      const messages = pendingOnly ? shown.messages : state.messages;
      const pending = state.pending;
      if (messages === shown.messages && pending === shown.pending) return;
      shown.messages = messages;
      shown.pending = pending;
      shown.structure = pendingStructure(pending);
      setSnapshot({ messages, pending });
    };
    const flush = () => {
      if (disposed) return;
      const state = source.getState();
      if (state.messages !== shown.messages) {
        sharedScheduler.cancel(task);
        apply(state);
        return;
      }
      if (state.pending === shown.pending) return;
      apply(state, true);
    };
    task = { active, queued: false, lastFlush: -Infinity, flush };
    const sync = (state: AppState, fromStore: boolean) => {
      if (disposed) return;
      if (state.messages !== shown.messages) {
        if (fromStore && !active && isStreamSettlement(state, shown)) {
          // Pending already shows the complete text; swap in the settled row
          // on this background pane's next turn instead of stacking frames.
          task.lastFlush = -Infinity;
          sharedScheduler.request(task);
          return;
        }
        sharedScheduler.cancel(task);
        apply(state);
        return;
      }
      if (state.pending === shown.pending) return;
      if (pendingStructure(state.pending) !== shown.structure) {
        sharedScheduler.cancel(task);
        apply(state, true);
        return;
      }
      if (!fromStore && active) {
        sharedScheduler.cancel(task);
        apply(state, true);
        return;
      }
      sharedScheduler.request(task);
    };
    const initial = source.getState();
    if (initial.messages !== shown.messages || pendingStructure(initial.pending) !== shown.structure) {
      if (!active && isStreamSettlement(initial, shown)) {
        task.lastFlush = -Infinity;
        sharedScheduler.request(task);
      } else {
        apply(initial);
      }
    } else if (initial.pending !== shown.pending) {
      if (active) apply(initial, true);
      else sharedScheduler.request(task);
    }
    const unsubscribe = source.subscribe((state) => sync(state, true));
    return () => {
      disposed = true;
      sharedScheduler.cancel(task);
      unsubscribe();
    };
  }, [source, active]);

  return snapshot;
}