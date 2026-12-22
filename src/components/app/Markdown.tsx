import { createContext, memo, useCallback, useContext, useState, type ComponentPropsWithoutRef } from "react";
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
import { RemoteFileLink, RemoteFilesContext } from "./RemoteFileLink";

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

// Only split at unambiguous top-level block starts. Reference definitions,
// raw HTML and nested fences can change the interpretation across a boundary.
function streamParts(text: string) {
  if (!/\n\n(?:#{1,6}[ \t]|`{3}|~{3})/.test(text) || /[\r\u2028\u2029]/.test(text)) return [text];
  const parts: string[] = [];
  let start = 0;
  let fence = "";
  for (const match of text.matchAll(/^.*$/gm)) {
    const line = match[0];
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (close?.startsWith(fence)) fence = "";
      continue;
    }
    if (/[<\[]/.test(line)) return [text];
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (marker[0] === "`" && line.slice(marker.length).includes("`")) return [text];
      fence = marker;
    } else if (/```|~~~/.test(line)) return [text];
    if ((marker || /^#{1,6}[ \t]/.test(line)) && match.index > start && text.startsWith("\n\n", match.index - 2)) {
      const part = text.slice(start, match.index);
      if (!parts.length && !part.trim()) continue;
      parts.push(part);
      start = match.index;
    }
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

export const Markdown = memo(function Markdown({ text, className, streaming = false, cwd = "" }: { text: string; className?: string; streaming?: boolean; cwd?: string }) {
  const files = useContext(RemoteFilesContext);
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
      {(streaming ? streamParts(text) : [text]).map((part, index) => (
        <StreamingSource key={index} value={streaming ? part : undefined}>
          {index > 0 && "\n"}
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
      ))}
    </div>
  );
});
