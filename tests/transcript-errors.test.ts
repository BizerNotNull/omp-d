import { expect, mock, test } from "bun:test";
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { indexRepeatedErrors, repeatedError, type RetryProgress } from "../src/lib/omp/transcript";
import type { AgentMessage, AssistantMessage } from "../src/lib/omp/types";

function errorMessage(errorMessage: string, timestamp: number): AssistantMessage {
  return { role: "assistant", content: [], errorMessage, timestamp };
}

const storeState = {
  session: { sessionId: "error-fixture" },
  cwd: "D:\\workspace",
  promptEcho: undefined,
  toolRuns: {},
  retryProgress: {} as Record<number, RetryProgress>,
  messageBranches: [],
  busy: false,
  localExecution: undefined,
  branching: false,
  treeLoading: false,
  status: "ready",
  queue: { steering: [], followUp: [] },
};
mock.module("@/lib/omp/runtime-context", () => ({
  useRuntimeStore: (selector: (state: typeof storeState) => unknown) => selector(storeState),
}));
Object.assign(globalThis, { document: { title: "", documentElement: { style: {} } } });
// The store mock must be installed before the component module loads.
const { SessionTranscript } = await import("../src/components/app/Transcript");

test("indexes consecutive identical errors as one group", () => {
  const messages = [errorMessage("Usage limit reached", 1), errorMessage("Usage limit reached", 2), errorMessage("Usage limit reached", 3)];
  const groups = indexRepeatedErrors(messages);

  expect(groups.size).toBe(3);
  expect(groups.get(messages[0])).toEqual({ position: 1, total: 3 });
  expect(groups.get(messages[1])).toEqual({ position: 2, total: 3 });
  expect(groups.get(messages[2])).toEqual({ position: 3, total: 3 });
});

test("does not group different, separated or content-bearing errors", () => {
  const withText: AssistantMessage = {
    ...errorMessage("Usage limit reached", 5),
    content: [{ type: "text", text: "Partial response" }],
  };
  const messages: AgentMessage[] = [
    errorMessage("Usage limit reached", 1),
    errorMessage("Usage limit reached", 2),
    errorMessage("Rate limited", 3),
    errorMessage("Usage limit reached", 4),
    withText,
    errorMessage("Usage limit reached", 6),
  ];
  const groups = indexRepeatedErrors(messages);

  expect(groups.get(messages[0])).toEqual({ position: 1, total: 2 });
  expect(groups.get(messages[1])).toEqual({ position: 2, total: 2 });
  expect(groups.has(messages[2])).toBe(false);
  expect(groups.has(messages[3])).toBe(false);
  expect(groups.has(messages[4])).toBe(false);
  expect(groups.has(messages[5])).toBe(false);
  expect(repeatedError(withText)).toBeUndefined();
});

test("retry cycles expose the latest attempt and max attempts", () => {
  const messages = Array.from({ length: 11 }, (_, index) => errorMessage("Usage limit reached", index + 1));
  const retries: Record<number, RetryProgress> = {};
  for (let attempt = 1; attempt <= 10; attempt++) retries[attempt] = { attempt, maxAttempts: 10 };
  retries[11] = { attempt: 1, maxAttempts: 10 };

  const groups = indexRepeatedErrors(messages, retries);

  expect(groups.get(messages[0])).toEqual({ position: 1, total: 10, retry: { attempt: 10, maxAttempts: 10 } });
  expect(groups.get(messages[9])).toEqual({ position: 10, total: 10, retry: { attempt: 10, maxAttempts: 10 } });
  expect(groups.get(messages[10])).toEqual({ position: 1, total: 1, retry: { attempt: 1, maxAttempts: 10 } });
});

test("persisted retry recovery attempts supply progress after live events are gone", () => {
  const messages: AssistantMessage[] = [];
  for (let index = 0; index < 11; index++) {
    const attempt = index === 10 ? 1 : index + 1;
    messages.push({ ...errorMessage("Usage limit reached", index + 1), retryRecovery: { kind: "auto-retry", attempt } });
  }
  const groups = indexRepeatedErrors(messages);

  expect(groups.get(messages[0])).toEqual({ position: 1, total: 10, retry: { attempt: 10, maxAttempts: 10 } });
  expect(groups.get(messages[10])).toEqual({ position: 1, total: 1, retry: { attempt: 1, maxAttempts: 10 } });
});

test("renders persisted retry cycles with attempt out of max attempts", () => {
  const messages: AssistantMessage[] = [];
  for (let index = 0; index < 11; index++) {
    const attempt = index === 10 ? 1 : index + 1;
    messages.push({ ...errorMessage("Usage limit reached", index + 1), retryRecovery: { kind: "auto-retry", attempt } });
  }
  storeState.retryProgress = {};
  const html = renderToStaticMarkup(createElement(SessionTranscript, {
    messages,
    pending: [],
    viewport: createRef<HTMLDivElement>(),
    onPrepend: () => {},
  }));

  expect(html.split("Usage limit reached")).toHaveLength(3);
  expect(html.split("border-destructive/40")).toHaveLength(3);
  expect(html).toContain("10/10");
  expect(html).toContain("1/10");
  expect(html).not.toContain("1/11");
});
