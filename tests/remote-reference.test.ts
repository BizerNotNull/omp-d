import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { remoteReference, remarkRemoteReferences } from "../src/lib/remote-reference";

const cwd = "/home/me/project";

test("resolves explicit remote links, fragments and percent encoding", () => {
  expect(remoteReference("file:///home/me/a%20b.txt#L2", cwd, true)).toEqual({ path: "/home/me/a b.txt", line: 2 });
  expect(remoteReference("src/a%23b.ts#L10-L12", cwd, true)).toEqual({ path: "/home/me/project/src/a#b.ts", line: 10 });
  expect(remoteReference("src/a.ts#L7C9", cwd, true)).toEqual({ path: "/home/me/project/src/a.ts", line: 7, column: 9 });
  expect(remoteReference("file://localhost/tmp/a%20b.txt", cwd, true)).toEqual({ path: "/tmp/a b.txt" });
  expect(remoteReference("~/notes/a.md", cwd, true)).toEqual({ path: "~/notes/a.md" });
  expect(remoteReference("/etc/nginx/nginx.conf:12:3", cwd, true)).toEqual({ path: "/etc/nginx/nginx.conf", line: 12, column: 3 });
  expect(remoteReference("src/%E4%B8%AD%E6%96%87.ts", cwd, true)).toEqual({ path: "/home/me/project/src/中文.ts" });
  expect(remoteReference("file:///home/me/a%25b.txt#L3C5", cwd, true)).toEqual({ path: "/home/me/a%b.txt", line: 3, column: 5 });
  expect(remoteReference("src/a.ts#section", cwd, true)).toEqual({ path: "/home/me/project/src/a.ts" });
});

test("sandbox links resolve only absolute paths on the current SSH host", () => {
  for (const path of ["/tmp/report.json", "/mnt/data/result.xlsx", "/tmp/output.zip"]) {
    for (const prefix of ["sandbox:", "sandbox://"]) {
      expect(remoteReference(prefix + path, cwd, true)).toEqual({ path });
    }
  }
  expect(remoteReference("sandbox:/tmp/a%20b.ts#L7C9", cwd, true)).toEqual({ path: "/tmp/a b.ts", line: 7, column: 9 });
  expect(urls(render("下载：sandbox:/tmp/report.json，`sandbox:///tmp/a%20b.ts`"))).toEqual(["/tmp/report.json", "/tmp/a%20b.ts"]);
  for (const url of ["sandbox:relative", "sandbox://host/tmp/x", "sandbox:////host/x", "sandbox:/%2Fhost/x", "sandbox:/tmp/%00", "sandbox:/tmp/%5Cx"]) {
    expect(remoteReference(url, cwd, true)).toBeUndefined();
    expect(urls(render(url))).toEqual([]);
  }
});

test("rejects URLs, schemes, network paths and control characters", () => {
  for (const target of [
    "https://example.test/a/b",
    "mailto:someone@example.test",
    "javascript:alert(1)",
    "ssh://host/srv/a",
    "#L10",
    "//server/share/a.ts",
    "file://server/share/a.ts",
    "file:relative/a.ts",
    "src/a%00b.ts",
    "src/a\u0007b.ts",
  ]) {
    expect(remoteReference(target, cwd, true)).toBeUndefined();
  }
});

test("recognizes bare and inline paths with line, column and directory forms", () => {
  expect(remoteReference("src/main.ts:42:8", cwd)).toEqual({ path: "/home/me/project/src/main.ts", line: 42, column: 8 });
  expect(remoteReference("./src/main.ts", cwd)).toEqual({ path: "/home/me/project/src/main.ts" });
  expect(remoteReference("../shared/a.ts", cwd)).toEqual({ path: "/home/me/shared/a.ts" });
  expect(remoteReference("~/x/y.ts", cwd)).toEqual({ path: "~/x/y.ts" });
  expect(remoteReference("/etc/nginx", cwd)).toEqual({ path: "/etc/nginx" });
  expect(remoteReference("src/lib/omp/", cwd)).toEqual({ path: "/home/me/project/src/lib/omp" });
  expect(remoteReference("file:///home/me/a%20b.ts", cwd)).toEqual({ path: "/home/me/a b.ts" });
  expect(remoteReference("src/my file.ts", cwd)).toBeUndefined();
  expect(remoteReference("src/a%b.ts", cwd)).toEqual({ path: "/home/me/project/src/a%b.ts" });
  expect(remoteReference("src/中文.ts", cwd)).toEqual({ path: "/home/me/project/src/中文.ts" });
  expect(remoteReference("src/a.ts，", cwd)).toEqual({ path: "/home/me/project/src/a.ts" });
  expect(remoteReference("src/a.ts。", cwd)).toEqual({ path: "/home/me/project/src/a.ts" });
  expect(remoteReference("/var/2024/01", cwd)).toEqual({ path: "/var/2024/01" });
  expect(remoteReference("../", cwd)).toEqual({ path: "/home/me" });
});

test("does not treat prose, flags, schemes or ambiguous segments as paths", () => {
  for (const target of [
    "README.md",
    "e.g.",
    "and/or",
    "1.2/3.4",
    "-n",
    "--follow",
    "src/main.ts -n",
    "https://example.test/src/a.ts",
    "//server/share/a.ts",
    "foo/bar",
    "example.test/api/v1",
    "docs.example.test/api/v1/",
    "~/",
    "./",
    "file://server/share/a.ts",
  ]) {
    expect(remoteReference(target, cwd)).toBeUndefined();
  }
});

test("requiring a cwd rejects relative bare paths", () => {
  expect(remoteReference("src/a.ts", "")).toBeUndefined();
  expect(remoteReference("/var/log/a.txt", "")).toEqual({ path: "/var/log/a.txt" });
  expect(remoteReference("~/a.txt", "relative")).toEqual({ path: "~/a.txt" });
  expect(remoteReference("src/a.ts", "~")).toEqual({ path: "~/src/a.ts" });
});

function render(text: string): string {
  return renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins: [remarkRemoteReferences],
    urlTransform: (url: string) => url,
    components: {
      a: ({ href, children }: { href?: string; children?: unknown }) => createElement("a", { "data-url": href }, children as never),
    },
  } as never, text));
}

function urls(html: string): string[] {
  return Array.from(html.matchAll(/data-url="([^"]*)"/g), (match) => match[1]);
}

test("links bare text paths and inline code paths with encoded URLs", () => {
  const html = render("See src/lib/main.ts:42:8, `components/App.tsx`, `src/main.ts:42` and file:///home/me/a%20b.ts.");

  expect(urls(html)).toEqual([
    "src/lib/main.ts#L42C8",
    "components/App.tsx",
    "src/main.ts#L42",
    "file:///home/me/a%20b.ts",
  ]);
  expect(html).toContain("<code>components/App.tsx</code>");
  expect(html).toContain("<code>src/main.ts:42</code>");
  expect(html).toContain("</a>.</p>");
});

test("keeps surrounding punctuation and formatting intact", () => {
  const html = render("见 **src/a.ts**，详情（src/b.ts），以及 src/c.ts。");

  expect(urls(html)).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
  expect(html).toContain("<strong><a data-url=\"src/a.ts\">src/a.ts</a></strong>");
  expect(html).toContain("</strong>，详情（<a");
  expect(html).toContain("），以及 <a");
  expect(html).toContain("</a>。</p>");
});

test("links inline code paths that contain spaces or unicode names", () => {
  const html = render("`src/my file.ts` and `src/中文.ts` and `bun test` and `npm run dev`");

  expect(urls(html)).toEqual(["src/my%20file.ts", "src/%E4%B8%AD%E6%96%87.ts"]);
  expect(html).toContain("<code>src/my file.ts</code>");
  expect(html).toContain("<code>src/中文.ts</code>");
  expect(html).toContain("<code>bun test</code>");
  expect(html).toContain("<code>npm run dev</code>");
});

test("keeps Unicode filenames whole and skips fragments inside options and web URLs", () => {
  expect(urls(render("查看：/work/中文.ts，`README.md` --out=/work/a.ts https://host/a/b.ts"))).toEqual([
    "/work/%E4%B8%AD%E6%96%87.ts", "README.md",
  ]);
  expect(remoteReference("/work/test:0", cwd)).toBeUndefined();
});

test("does not swallow Chinese prose after a file URL", () => {
  const html = render("file:///home/me/a.ts，然后继续。");

  expect(urls(html)).toEqual(["file:///home/me/a.ts"]);
  expect(html).toContain("</a>，然后继续。");
});

test("encodes literal percent signs and line suffixes for explicit resolution", () => {
  const html = render("`src/a%b.ts:3`");
  expect(urls(html)).toEqual(["src/a%25b.ts#L3"]);
  expect(remoteReference("src/a%25b.ts#L3", cwd, true)).toEqual({ path: "/home/me/project/src/a%b.ts", line: 3 });
});

test("leaves URLs, network paths, flags, fenced code and existing links alone", () => {
  const text = [
    "https://example.test/a/b and //server/share/x and -n src/ok.ts.",
    "",
    "```",
    "src/ignored.ts",
    "```",
    "",
    "[label](src/linked.ts) and `bun test` and README.md",
  ].join("\n");
  const html = render(text);

  expect(urls(html)).toEqual(["src/ok.ts", "src/linked.ts"]);
  expect(html).toContain('data-url="src/linked.ts">label</a>');
  expect(html).not.toContain("src/ignored.ts</a>");
  expect(html).toContain("<code>bun test</code>");
  expect(html).not.toContain(">README.md</a>");
  expect(html).not.toContain("example.test</a>");
  expect(html).not.toContain("share/x</a>");
  expect(html).not.toContain(">-n</a>");
});