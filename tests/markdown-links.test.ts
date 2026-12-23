import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "../src/components/app/Markdown";
import { RemoteFilesContext } from "../src/components/app/RemoteFileLink";
import { RemoteMarkdown } from "../src/components/app/RemoteMarkdown";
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

test("remote Markdown previews cannot fetch embeds or navigate the desktop", () => {
  const html = renderToStaticMarkup(createElement(RemoteMarkdown, {
    basePath: "/work/docs/file.md",
    text: "[source](../main.ts) [external](https://example.test/) ![tracking](https://example.test/pixel) <script>bad()</script>",
    onOpen: () => { throw new Error("Opened a link without a click"); },
  }));
  expect(html).toContain('title="/work/main.ts"');
  expect(html).not.toMatch(/<img|<script|href=|src=/);
});

test("a bold sandbox download opens only through the SSH file panel", () => {
  const path = "/tmp/tmp.QmkyzfjNtc/gemini-3.8-flash-vertex.json";
  const text = `**[下载 gemini-3.8-flash-vertex.json](sandbox:${path})**`;
  const unexpected = () => { throw new Error("File action during render"); };
  const message = createElement(Markdown, { text, cwd: "/work" });
  const html = renderToStaticMarkup(createElement(RemoteFilesContext.Provider, {
    value: { destination: "alpha", cwd: "/work", open: unexpected, add: unexpected, error: unexpected },
  }, message));
  expect(html).toContain(`title="alpha: ${path}"`);
  expect(html).toContain("下载 gemini-3.8-flash-vertex.json");
  expect(html).not.toContain("href=");
  expect(renderToStaticMarkup(message)).not.toMatch(/Ctrl \+ click|sandbox:|role="link"/);
});

test("SSH links resolve against the message directory without local navigation or eager reads", () => {
  const unexpected = () => { throw new Error("File action during render"); };
  const render = (destination: string) => renderToStaticMarkup(createElement(RemoteFilesContext.Provider, {
    value: { destination, cwd: "/new", open: unexpected, add: unexpected, error: unexpected },
  }, createElement(Markdown, {
    cwd: "/original",
    text: "日志：/var/log/app.log，查看 `src/main.ts:42:8` 和 [配置](./config.json#L2)。\n\n[web](https://example.test/x) [invalid](file://server/share) [drive](C:/tmp/x.txt)\n\n```sh\ncat /tmp/not-a-link\n```",
  })));
  for (const host of ["alpha", "beta"]) {
    const html = render(host);
    for (const path of ["/var/log/app.log", "/original/src/main.ts", "/original/config.json"]) {
      expect(html).toContain(`title="${host}: ${path}"`);
    }
    expect(html.match(/href="[^"]*"/g)).toEqual(['href="https://example.test/x"']);
    expect(html).not.toContain("Ctrl + click");
    expect(html).not.toContain(`${host}: /tmp/not-a-link`);
  }
});
