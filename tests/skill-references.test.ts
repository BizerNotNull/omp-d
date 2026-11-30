import { describe, expect, test } from "bun:test";
import { undo } from "prosemirror-history";
import { promptEditorState, promptTextBetween } from "../src/lib/omp/prompt-editor";
import { skillPromptText, skillReferenceRanges } from "../src/lib/omp/skill-references";

const references = (text: string) => skillReferenceRanges(text).map(({ from, to, nameFrom, nameTo }) => [
  text.slice(from, to), text.slice(nameFrom, nameTo),
]);

describe("skill references", () => {
  test("keeps namespace, URI path and selector together without absorbing adjacent prose", () => {
    expect(references("😀 用 /skill:插件/pdf~2 和 (skill://插件/pdf~2/SKILL.md:2-5)。"))
      .toEqual([["/skill:插件/pdf~2", "插件/pdf~2"], ["skill://插件/pdf~2/SKILL.md:2-5", "插件/pdf~2/SKILL.md"]]);
    expect(references("prefix/skill:pdf /skill: /skill:namespace/pdf/path https://host/skill://pdf skill://"))
      .toEqual([]);
  });

  test("replacing a selected reference is atomic and undo restores the raw draft", () => {
    const original = "a /skill:pdf and skill://notes z\n\n";
    let state = promptEditorState(original);
    const start = 3;
    expect(promptTextBetween(state.doc, start, start + 1)).toBe("/skill:pdf");
    state = state.apply(state.tr.insertText("read", start, start + 1));
    expect(promptTextBetween(state.doc)).toBe("a read and skill://notes z\n\n");
    expect(undo(state, (transaction) => { state = state.apply(transaction); })).toBe(true);
    expect(promptTextBetween(state.doc)).toBe(original);
  });

  test("typing a reference a character at a time keeps the trailing caret and raw text", () => {
    let state = promptEditorState("😀 ");
    for (const char of "/skill:plugin/pdf~2") state = state.apply(state.tr.insertText(char));
    expect(promptTextBetween(state.doc)).toBe("😀 /skill:plugin/pdf~2");
    const { from } = state.selection;
    expect(promptTextBetween(state.doc, from - 1, from)).toBe("/skill:plugin/pdf~2");
    state = state.apply(state.tr.insertText(" next"));
    expect(promptTextBetween(state.doc)).toBe("😀 /skill:plugin/pdf~2 next");
  });

  test("history shows the typed invocation instead of the expanded instructions", () => {
    const message = {
      role: "custom", customType: "skill-prompt", attribution: "user", content: "Expanded SKILL.md",
      details: { name: "pdf", args: "read this", __queueChipText: "read /skill:pdf this" },
    };
    expect(skillPromptText(message)).toBe("read /skill:pdf this");
    expect(skillPromptText({ ...message, details: { name: "pdf", args: "read this" } })).toBe("/skill:pdf read this");
    expect(skillPromptText({ ...message, display: false })).toBeUndefined();
    expect(skillPromptText({ ...message, attribution: "agent" })).toBeUndefined();
  });
});
