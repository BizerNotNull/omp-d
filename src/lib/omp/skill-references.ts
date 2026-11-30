import type { AgentMessage } from "./types";

// Slash invocations use omp's whitespace-delimited grammar, including namespaced aliases.
const skillReferencePattern = /(?<!\S)\/skill:([^\s/]+(?:\/[^\s/]+)?)(?=\s|$)|(?<![\p{L}\p{N}_:/\\.-])skill:\/\/([\p{L}\p{N}\p{M}_~%-]+(?:[./][\p{L}\p{N}\p{M}_~%-]+)*)(?::\d+(?:[-+]\d+)?)?/gu;

export interface SkillReferenceRange {
  from: number;
  to: number;
  nameFrom: number;
  nameTo: number;
}

export function skillReferenceRanges(text: string): SkillReferenceRange[] {
  if (!text.includes("skill:")) return [];
  return Array.from(text.matchAll(skillReferencePattern), (match) => {
    const nameFrom = match.index + (match[1] === undefined ? "skill://".length : "/skill:".length);
    return {
      from: match.index,
      to: match.index + match[0].length,
      nameFrom,
      nameTo: nameFrom + (match[1] ?? match[2]).length,
    };
  });
}

/** The runtime stores the expanded instructions separately from the user's invocation. */
export function skillPromptText(message: AgentMessage): string | undefined {
  if (message.role !== "custom" || message.customType !== "skill-prompt" || message.display === false
    || message.attribution !== "user" || !message.details || typeof message.details !== "object") return undefined;
  const { __queueChipText, prompt, name, args } = message.details as Record<string, unknown>;
  for (const original of [__queueChipText, prompt]) {
    if (typeof original === "string" && original.trim()) return original.trim();
  }
  if (typeof name !== "string" || !name.trim()) return undefined;
  return `/skill:${name.trim()}${typeof args === "string" && args.trim() ? ` ${args.trim()}` : ""}`;
}
