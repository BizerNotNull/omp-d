import { Fragment, createContext, memo, useCallback, useContext, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps, type Options } from "react-markdown";
import { defaultHandlers } from "mdast-util-to-hast";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import rehypeHighlight from "rehype-highlight";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@/lib/diagnostics";
import { markdownFilePath } from "@/lib/markdown-file-path";
import { remarkRemoteReferences, remoteReference, type FileTarget } from "@/lib/remote-reference";
import { cn } from "@/lib/utils";
import { SvgFigure } from "./SvgFigure";
import { MermaidFigure } from "./MermaidFigure";
import { NumericTableChart } from "./NumericTableChart";
import { RemoteFileLink, RemoteFilesContext, type RemoteFiles } from "./RemoteFileLink";

const localLinkPaths = new WeakMap<NonNullable<ExtraProps["node"]>, string>();
const remoteTargets = new WeakMap<NonNullable<ExtraProps["node"]>, FileTarget>();

type MarkdownNode = { type: string; value?: string; tagName?: string; children?: MarkdownNode[] };

// The synchronous transformer owns a reusable syntax grammar registry.
const highlight = rehypeHighlight();
const rehypePlugins = [() => highlight];
const remarkPlugins = [remarkGfm, remarkBreaks];
const remotePlugins = [...remarkPlugins, remarkRemoteReferences];
const StreamingSource = createContext<string | undefined>(undefined);
const ParsedMarkdown = memo(ReactMarkdown);

// Only split at unambiguous top-level block starts and blank-line boundaries.
// Reference definitions, raw HTML, lists across blank lines, indented blocks
// and nested fences can change the interpretation across a boundary.
export function streamParts(text: string) {
  if (!/\n[ \t]*\n/.test(text) || /[\r\u2028\u2029]/.test(text)) return [text];
  const parts: string[] = [];
  let start = 0;
  let fence = "";
  let blank = false;
  let previousIsList = false;
  for (const match of text.matchAll(/^.*$/gm)) {
    const line = match[0];
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (close?.startsWith(fence)) {
        fence = "";
        previousIsList = false;
      }
      continue;
    }
    if (!line.trim()) {
      blank = true;
      continue;
    }
    if (/[<\[]/.test(line)) return [text];
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (marker[0] === "`" && line.slice(marker.length).includes("`")) return [text];
      fence = marker;
    } else if (/```|~~~/.test(line)) return [text];
    const heading = /^#{1,6}[ \t]/.test(line);
    const list = /^ {0,3}(?:[-+*]|\d+[.)])[ \t]+/.test(line);
    const safeStart = !/^(?: {4}|\t)/.test(line)
      && !/^ {0,3}>/.test(line)
      && !/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line)
      && (!list || !previousIsList);
    if (match.index > start && blank && (heading || marker || safeStart)) {
      const part = text.slice(start, match.index);
      if (part.trim()) {
        parts.push(part);
        start = match.index;
      }
    }
    blank = false;
    previousIsList = list;
  }
  parts.push(text.slice(start));
  return parts;
}

const remarkRehypeOptions: Options["remarkRehypeOptions"] = {
  handlers: {
    code(state, node) {
      if (node.type !== "code") return undefined;
      const fence = defaultHandlers.code(state, node);
      // Plain code fences don't need ReactMarkdown to retain their HAST subtree.
      const [code] = fence.children;
      const classes = String(code?.type === "element" ? code.properties.className ?? "" : "").toLowerCase().split(/[ ,]+/);
      if (classes.includes("language-svg")) fence.tagName = "omp-svg-fence";
      else if (classes.includes("language-mermaid")) fence.tagName = "omp-mermaid-fence";
      return fence;
    },
  },
};

function nodeText(node: MarkdownNode): string {
  return node.value ?? node.children?.map(nodeText).join("") ?? "";
}

function tableRows(node: MarkdownNode): string[][] {
  const rows: string[][] = [];
  function visit(current: MarkdownNode) {
    if (current.tagName === "tr") rows.push((current.children ?? []).filter((cell) => cell.tagName === "td" || cell.tagName === "th").map(nodeText));
    else current.children?.forEach(visit);
  }
  visit(node);
  return rows;
}

function Link({ href, children, node, title, ...props }: ComponentPropsWithoutRef<"a"> & ExtraProps) {
  const files = useContext(RemoteFilesContext);
  const [failed, setFailed] = useState(false);
  const target = node && remoteTargets.get(node);
  if (target && files) {
    return <RemoteFileLink files={files} target={target}>
      <a {...props} role="link" tabIndex={0}
        title={`${files.destination}: ${target.path}${title ? `\n${title}` : ""}`}
        onClick={(event) => { event.preventDefault(); files.open(target); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); files.open(target); } }}
        className="cursor-pointer underline underline-offset-2 hover:text-foreground">{children}</a>
    </RemoteFileLink>;
  }
  const localPath = !files && node && localLinkPaths.get(node);
  if (localPath) {
    const shortcut = "Ctrl + click to open";
    return (
      <a
        {...props}
        role="link"
        tabIndex={0}
        title={title ? `${title}\n${shortcut}` : shortcut}
        onClick={(event) => {
          if (!event.ctrlKey) return;
          event.preventDefault();
          setFailed(false);
          void invoke("open_local_file", { path: localPath }).catch(() => setFailed(true));
        }}
        className={cn("cursor-pointer underline underline-offset-2 hover:text-foreground", failed && "text-destructive")}
      >
        {children}
      </a>
    );
  }
  return (
    <a
      {...props}
      href={href || undefined}
      title={title}
      onClick={(event) => {
        event.preventDefault();
        if (!href) return;
        void openUrl(href).catch(() => setFailed(true));
      }}
      className={cn("underline underline-offset-2 hover:text-foreground", failed && "text-destructive")}
    >
      {children}
    </a>
  );
}

function CodeFigure({ node }: ExtraProps) {
  const text = useContext(StreamingSource);
  const code = node?.children.find((child) => child.type === "element" && child.tagName === "code");
  if (!code) return null;
  let partial = false;
  if (text !== undefined) {
    const raw = text.slice(node?.position?.start.offset ?? 0, node?.position?.end.offset);
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
    partial = !marker || !new RegExp(`\\n {0,3}${marker[0]}{${marker.length},}[ \\t]*$`).test(raw.trimEnd());
  }
  const Figure = node?.tagName === "omp-svg-fence" ? SvgFigure : MermaidFigure;
  return <Figure source={nodeText(code).replace(/\n$/, "")} streaming={partial} />;
}

const components: Components & Record<"omp-svg-fence" | "omp-mermaid-fence", typeof CodeFigure> = {
  a: Link,
  "omp-svg-fence": CodeFigure,
  "omp-mermaid-fence": CodeFigure,
  table: function Table({ node, children, ...props }) {
    const streaming = useContext(StreamingSource) !== undefined;
    const [headers = [], ...rows] = node && !streaming ? tableRows(node) : [];
    return (
      <>
        <div className="my-3 overflow-x-auto rounded-lg border">
          <table {...props}>{children}</table>
        </div>
        {!streaming && <NumericTableChart headers={headers} rows={rows} />}
      </>
    );
  },
};

type UrlTransform = NonNullable<Options["urlTransform"]>;

// Only tables and diagram fences read StreamingSource. Other parts render
// identically whether or not the message is still streaming, so settlement
// can keep their memoized trees instead of reparsing the whole response.
function streamSensitive(part: string) {
  return part.includes("|")
    || /(?:^|\n)[ \t]*(?:`{3,}|~{3,})[ \t]*(?:svg|mermaid)(?:[ \t]|$)/im.test(part);
}

const MarkdownPart = memo(function MarkdownPart({ part, streaming, files, urlTransform }: {
  part: string;
  streaming: boolean;
  files: RemoteFiles | undefined;
  urlTransform: UrlTransform;
}) {
  return (
    <StreamingSource value={streaming ? part : undefined}>
      <ParsedMarkdown
        remarkPlugins={files ? remotePlugins : remarkPlugins}
        rehypePlugins={rehypePlugins}
        remarkRehypeOptions={remarkRehypeOptions}
        components={components}
        urlTransform={urlTransform}
      >
        {part}
      </ParsedMarkdown>
    </StreamingSource>
  );
}, (previous, next) => previous.part === next.part
  && previous.files === next.files
  && previous.urlTransform === next.urlTransform
  && (!streamSensitive(previous.part) || previous.streaming === next.streaming));

export const Markdown = memo(function Markdown({ text, className, streaming = false, cwd = "" }: { text: string; className?: string; streaming?: boolean; cwd?: string }) {
  const files = useContext(RemoteFilesContext);
  const streamed = useRef(false);
  const retainParts = streaming || streamed.current;
  useLayoutEffect(() => {
    streamed.current = streaming;
  }, [streaming]);
  const urlTransform = useCallback<NonNullable<Options["urlTransform"]>>((url, key, node) => {
    if (key === "href" && node.tagName === "a") {
      if (files) {
        const target = remoteReference(url, cwd || files.cwd, true);
        if (target) remoteTargets.set(node, target);
        return /^(?:https?:\/\/|mailto:)/i.test(url) ? defaultUrlTransform(url) : undefined;
      }
      const path = markdownFilePath(url, cwd);
      if (path) {
        // Keep native destinations out of the anchor's browser navigation.
        localLinkPaths.set(node, path);
        return undefined;
      }
    }
    return defaultUrlTransform(url);
  }, [cwd, files]);
  return (
    <div className={cn("chat-markdown", className)}>
      {(retainParts ? streamParts(text) : [text]).map((part, index) => (
        <Fragment key={index}>
          {index > 0 && "\n"}
          <MarkdownPart part={part} streaming={streaming} files={files} urlTransform={urlTransform} />
        </Fragment>
      ))}
    </div>
  );
});
