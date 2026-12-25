import { expect, test } from "bun:test";
import {
  createPendingFrameScheduler, isStreamSettlement, pendingStructure,
  type PanePendingTask, type PendingEntry, type TranscriptSnapshot,
} from "../src/lib/omp/pending-pacing";
import type { AgentMessage } from "../src/lib/omp/types";

function manualScheduler(activeInterval = 32, backgroundInterval = 120) {
  let nextFrame = 1;
  const frames = new Map<number, (time: number) => void>();
  const scheduler = createPendingFrameScheduler(
    (callback) => {
      const id = nextFrame++;
      frames.set(id, callback);
      return id;
    },
    (id) => { frames.delete(id); },
    activeInterval,
    backgroundInterval,
  );
  const runFrame = (time: number) => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(time);
  };
  return { scheduler, frames, runFrame };
}

function task(active: boolean, log: string[], label: string): PanePendingTask {
  return { active, queued: false, lastFlush: -Infinity, flush: () => log.push(label) };
}

test("scheduler flushes at most one pane per frame, active first and backgrounds round-robin", () => {
  const { scheduler, frames, runFrame } = manualScheduler();
  const log: string[] = [];
  const active = task(true, log, "active");
  const first = task(false, log, "first");
  const second = task(false, log, "second");
  scheduler.request(first);
  scheduler.request(second);
  scheduler.request(active);
  expect(frames.size).toBe(1);

  runFrame(100);
  expect(log).toEqual(["active"]);
  expect(frames.size).toBe(1);

  runFrame(108);
  expect(log).toEqual(["active", "first"]);

  runFrame(116);
  expect(log).toEqual(["active", "first", "second"]);
  expect(frames.size).toBe(0);
});

test("active and background tasks wait for their intervals and active wins a contested frame", () => {
  const { scheduler, runFrame } = manualScheduler();
  const log: string[] = [];
  const active = task(true, log, "active");
  const background = task(false, log, "background");
  scheduler.request(active);
  runFrame(100);
  expect(log).toEqual(["active"]);

  scheduler.request(active);
  scheduler.request(background);
  runFrame(120);
  expect(log).toEqual(["active", "background"]);
  // Active was not due at 120; it flushes on the next frame once 32 ms elapsed.
  runFrame(133);
  expect(log).toEqual(["active", "background", "active"]);

  // Both are ready in the same frame: the active pane runs, the background waits.
  scheduler.request(active);
  scheduler.request(background);
  runFrame(200);
  scheduler.request(active);
  scheduler.request(background);
  runFrame(240);
  expect(log.slice(-2)).toEqual(["active", "active"]);
  runFrame(248);
  expect(log.at(-1)).toBe("background");
});

test("cancelling the last queued task stops the pending frame", () => {
  const { scheduler, frames } = manualScheduler();
  const log: string[] = [];
  const active = task(true, log, "active");
  scheduler.request(active);
  expect(frames.size).toBe(1);
  scheduler.cancel(active);
  expect(frames.size).toBe(0);
});

test("pendingStructure changes only when pending shape or blocks change", () => {
  const text = (value: string): PendingEntry => [{
    messageId: "message",
    message: { role: "assistant", content: [{ type: "text", text: value }], timestamp: 1 },
  }];
  const base = pendingStructure(text("a"));
  expect(pendingStructure(text("longer streaming text"))).toBe(base);
  expect(pendingStructure(text("with [link]"))).toBe(base);

  const tool: PendingEntry = [{
    messageId: "message",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "running" },
        { type: "toolCall", id: "call-1", name: "bash", arguments: {} },
      ],
      timestamp: 1,
    },
  }];
  expect(pendingStructure(tool)).not.toBe(base);
  const sameTool: PendingEntry = [{
    messageId: "message",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "still running" },
        { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "bun test" } },
      ],
      timestamp: 1,
    },
  }];
  expect(pendingStructure(sameTool)).toBe(pendingStructure(tool));
  expect(pendingStructure([])).not.toBe(base);
});

test("stream settlement requires pending to become one appended message", () => {
  const pending: PendingEntry = [{
    messageId: "turn",
    message: { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 1 },
  }];
  const messages: AgentMessage[] = [{ role: "user", content: "hello", timestamp: 0 }];
  const shown: TranscriptSnapshot = { messages, pending };
  expect(isStreamSettlement({ messages: [...messages, pending[0].message], pending: [] }, shown)).toBe(true);
  expect(isStreamSettlement({ messages, pending: [] }, shown)).toBe(false);
  expect(isStreamSettlement({ messages: [...messages, pending[0].message], pending }, shown)).toBe(false);
  expect(isStreamSettlement({ messages: [...messages, pending[0].message, pending[0].message], pending: [] }, shown)).toBe(false);
});