import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "../src/components/app/Markdown";
import { markdownFilePath } from "../src/lib/markdown-file-path";

const windowsCwd = "D:\\project\\worktree";

test("resolves file URL, drive-letter and workspace-relative Markdown targets", () => {
  expect(markdownFilePath("file:///D:/project/a%20b.txt#L2", windowsCwd)).toBe("D:\\project\\a b.txt");
  expect(markdownFilePath("D:%5Cproject%5CREADME.md", windowsCwd)).toBe("D:\\project\\README.md");
  expect(markdownFilePath("src/a%23b.ts#L10-L12", windowsCwd)).toBe("D:\\project\\worktree\\src\\a#b.ts");
  expect(markdownFilePath("file://localhost/tmp/a%20b.txt", "/worktree")).toBe("/tmp/a b.txt");
  expect(markdownFilePath("src/中文.ts", "/worktree")).toBe("/worktree/src/中文.ts");
});

test("does not use native file opening for web URLs, fragments or network paths", () => {
  for (const target of ["https://example.test/file", "#L10", "file://server/share/a.txt", "//server/share/a.txt", "%5C%5Cserver/share/a.txt", "file:////server/share/a.txt", "src/a%00.txt"]) {
    expect(markdownFilePath(target, windowsCwd)).toBeUndefined();
  }
});

test("Markdown exposes local links without navigable hrefs and preserves safe web links", () => {
  const html = renderToStaticMarkup(createElement(Markdown, {
    cwd: windowsCwd,
    text: "[file URL](file:///D:/project/a%20b.txt) [drive path](D:/project/a.txt) [relative](src/a.ts) [web](https://example.test/) [unsafe](javascript:alert%281%29)",
  }));

  for (const label of ["file URL", "drive path", "relative"]) {
    const anchor = html.match(new RegExp(`<a\\b[^>]*>${label}</a>`))?.[0];
    expect(anchor).toContain('title="Ctrl + click to open"');
    expect(anchor).not.toContain("href=");
  }
  expect(html).toContain('href="https://example.test/"');
  expect(html).not.toContain("javascript:");
});
