import type { AgentMessage, AssistantMessage } from "./types";

export interface RetryProgress {
  attempt: number;
  maxAttempts: number;
}

export interface ErrorRepetition {
  position: number;
  total: number;
  retry?: RetryProgress;
}

export function hasVisibleAssistantContent(message: AssistantMessage): boolean {
  if (!Array.isArray(message.content)) return false;
  return message.content.some((block) => {
    if (block.type === "text") return "text" in block && Boolean(block.text);
    if (block.type === "thinking") return "thinking" in block && Boolean(block.thinking);
    return block.type === "toolCall" || block.type === "image";
  });
}

export function repeatedError(message: AgentMessage): string | undefined {
  if (message.role !== "assistant" || typeof message.errorMessage !== "string" || !message.errorMessage) return;
  return hasVisibleAssistantContent(message as AssistantMessage) ? undefined : message.errorMessage;
}

function recoveryAttempt(message: AgentMessage): number | undefined {
  if (message.role !== "assistant") return;
  const recovery = message.retryRecovery;
  if (!recovery || typeof recovery !== "object") return;
  const attempt = (recovery as Record<string, unknown>).attempt;
  return typeof attempt === "number" && Number.isInteger(attempt) && attempt > 0 ? attempt : undefined;
}

export function indexRepeatedErrors(
  messages: AgentMessage[],
  retries: Record<number, RetryProgress> = {},
): Map<AgentMessage, ErrorRepetition> {
  const repetitions = new Map<AgentMessage, ErrorRepetition>();
  let start = 0;
  while (start < messages.length) {
    const error = repeatedError(messages[start]);
    if (!error) {
      ++start;
      continue;
    }
    let runEnd = start + 1;
    while (runEnd < messages.length && repeatedError(messages[runEnd]) === error) ++runEnd;

    // Retry progress is live while the runtime retries and persisted in each
    // assistant message once the attempt finishes. A lower attempt starts a new cycle.
    const progress = new Map<AgentMessage, RetryProgress & { cycle: number }>();
    let cycle = 0;
    let lastAttempt: number | undefined;
    let runMaxAttempts = 0;
    for (let index = start; index < runEnd; index++) {
      const message = messages[index];
      const live = typeof message.timestamp === "number" ? retries[message.timestamp] : undefined;
      const attempt = live?.attempt ?? recoveryAttempt(message);
      if (attempt === undefined) continue;
      if (lastAttempt === undefined || attempt <= lastAttempt) ++cycle;
      lastAttempt = attempt;
      runMaxAttempts = Math.max(runMaxAttempts, attempt, live?.maxAttempts ?? 0);
      progress.set(message, { attempt, maxAttempts: live?.maxAttempts ?? attempt, cycle });
    }
    for (const [message, retry] of progress) {
      const live = typeof message.timestamp === "number" ? retries[message.timestamp] : undefined;
      if (!live) retry.maxAttempts = runMaxAttempts;
    }

    let groupStart = start;
    while (groupStart < runEnd) {
      const groupCycle = progress.get(messages[groupStart])?.cycle;
      let groupEnd = groupStart + 1;
      while (groupEnd < runEnd && progress.get(messages[groupEnd])?.cycle === groupCycle) ++groupEnd;
      let retry: RetryProgress | undefined;
      for (let index = groupStart; index < groupEnd; index++) {
        const candidate = progress.get(messages[index]);
        if (candidate) retry = { attempt: candidate.attempt, maxAttempts: candidate.maxAttempts };
      }
      if (groupEnd - groupStart > 1 || retry) {
        for (let index = groupStart; index < groupEnd; index++) {
          repetitions.set(messages[index], { position: index - groupStart + 1, total: groupEnd - groupStart, ...(retry && { retry }) });
        }
      }
      groupStart = groupEnd;
    }
    start = runEnd;
  }
  return repetitions;
}