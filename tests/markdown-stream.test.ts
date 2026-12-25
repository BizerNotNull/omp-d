import { expect, test } from "bun:test";
import { streamParts } from "../src/components/app/Markdown";

test("splits streamed prose blocks without losing characters", () => {
  const text = "# Title\n\nFirst paragraph.\n\n- one\n- two\n\n```ts\nconst x = 1;\n\nconsole.log(x);\n```\n\nTail.";
  const parts = streamParts(text);
  expect(parts.join("")).toBe(text);
  expect(parts.length).toBe(5);
  expect(parts[0]).toBe("# Title\n\n");
  expect(parts[2]).toBe("- one\n- two\n\n");
  expect(parts[3]).toContain("const x = 1;\n\nconsole.log(x);");
  expect(parts[4]).toBe("Tail.");
});

test("keeps fences, indented code, loose lists and reference-like text intact", () => {
  const unclosed = "Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;";
  const parts = streamParts(unclosed);
  expect(parts.join("")).toBe(unclosed);
  expect(parts).toEqual(["Intro.\n\n", "```ts\nconst a = 1;\n\nconst b = 2;"]);

  const indented = "    line one\n\n    line two";
  expect(streamParts(indented)).toEqual([indented]);

  const looseList = "- one\n\n- two";
  expect(streamParts(looseList)).toEqual([looseList]);

  const reference = "[ref]: https://example.com\n\nSee [ref].";
  expect(streamParts(reference)).toEqual([reference]);

  const html = "Example <span>html</span>\n\nNext.";
  expect(streamParts(html)).toEqual([html]);

  const unicode = "First.\n\u2028\nSecond.";
  expect(streamParts(unicode)).toEqual([unicode]);
});

test("splits list to paragraph and paragraph to list boundaries", () => {
  const lists = "Lead paragraph.\n\n1. First\n2. Second\n\nAfter the list.";
  const parts = streamParts(lists);
  expect(parts.join("")).toBe(lists);
  expect(parts).toEqual(["Lead paragraph.\n\n", "1. First\n2. Second\n\n", "After the list."]);
});