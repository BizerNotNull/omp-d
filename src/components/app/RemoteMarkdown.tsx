import { memo, useMemo, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Image as ImageIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { remoteReference, type FileTarget } from "@/lib/remote-reference";
import { remoteDirectory } from "./remote-path";

const remarkPlugins = [remarkGfm];

/**
 * Renders an untrusted remote Markdown file without loading remote images,
 * following external links, or injecting raw HTML. Relative links open a
 * remote file in the viewer instead of navigating the webview.
 */
export const RemoteMarkdown = memo(function RemoteMarkdown({ text, basePath, onOpen, className }: {
  text: string;
  basePath: string;
  onOpen: (target: FileTarget) => void;
  className?: string;
}) {
  const components = useMemo<Components>(() => {
    const directory = remoteDirectory(basePath);
    function Anchor({ href, children, title }: ComponentPropsWithoutRef<"a">) {
      const target = href ? remoteReference(href, directory, true) : undefined;
      if (!target) {
        return <span title={href ? `Not opened: ${href}` : title} className="underline decoration-dotted underline-offset-2 text-muted-foreground">{children}</span>;
      }
      return <button type="button" title={title ?? (target.line === undefined ? target.path : `${target.path}:${target.line}`)} onClick={() => onOpen(target)} className="cursor-pointer border-0 bg-transparent p-0 text-left text-inherit underline underline-offset-2 hover:text-foreground">{children}</button>;
    }
    function Image({ alt, title }: ComponentPropsWithoutRef<"img">) {
      return <span title={title ?? "Remote images are not loaded"} className="my-2 inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 align-middle text-xs text-muted-foreground">
        <ImageIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{alt || "Image"}</span>
      </span>;
    }
    return { a: Anchor, img: Image };
  }, [basePath, onOpen]);

  return <div className={cn("chat-markdown max-w-none", className)}>
    <ReactMarkdown remarkPlugins={remarkPlugins} skipHtml components={components}>{text}</ReactMarkdown>
  </div>;
});
