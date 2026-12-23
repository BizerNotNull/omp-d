import type { Root } from "mdast";

/** A resolved remote file target. `path` is absolute, or starts with `~/` for the remote home. */
export type FileTarget = { path: string; line?: number; column?: number };

type Reference = FileTarget & { fileUrl?: boolean };

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] };

const scheme = /^[a-z][a-z\d+.-]*:/i;
const networkPath = /^[\\/]{2}/;
const controlCharacter = /[\x00-\x1f\x7f]/;
const linePosition = /^(.*?):(\d+)(?::(\d+))?(?:-(\d+))?$/;
const fragmentPosition = /^L(\d+)(?:C(\d+))?(?:-L?(\d+))?$/i;

// Require a token boundary: never turn the tail of a URL or flag into a file.
const pathToken = /(?<![^\s"'`(<[【（「《：，、])(?:(?:file:\/\/|sandbox:\/)[^\s"'`<>()[\]{}|\\，。、；：！？（）【】「」『』《》…]+|[\p{L}\p{N}\p{M}_.~%\-]*\/[\p{L}\p{N}\p{M}_.~%\-/]+)(?::\d+(?::\d+)?(?:-\d+)?)?(?:#L\d+(?:C\d+)?(?:-L?\d+)?)?(?=$|[\s"'`>()[\]{}.,;，。、；：！？（）【】「」『』《》…])/giu;
const barePathBody = /^[\p{L}\p{N}\p{M}_.~%\-/]+$/u;
const spacedPathBody = /^[\p{L}\p{N}\p{M}_.~%\-/ ]+$/u;
const trailingPunctuation = /[.,;:，。、；：！？…）】」』》〉]+$/;
const leadingPunctuation = /^[（【「『《〈]+/;
const untouchable: Record<string, true> = {
  code: true, html: true, link: true, linkReference: true, definition: true, image: true, imageReference: true,
};

function decodePercent(value: string): string {
  return value.replace(/(?:%[\dA-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

function normalizePath(path: string): string {
  const home = path === "~" || path.startsWith("~/");
  const absolute = !home && path.startsWith("/");
  const segments = (home ? path.slice(1) : path).split("/");
  const out: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop();
      else if (!absolute) out.push("..");
    } else {
      out.push(segment);
    }
  }
  const body = out.join("/");
  if (home) return body ? `~/${body}` : "~";
  return absolute ? `/${body}` : body;
}

function resolvePath(path: string, cwd: string): string | undefined {
  if (path === "~" || path.startsWith("~/") || path.startsWith("/")) return normalizePath(path);
  const base = normalizePath(cwd.trim());
  if (base !== "~" && !base.startsWith("/") && !base.startsWith("~/")) return;
  return normalizePath(`${base.replace(/\/+$/, "")}/${path}`);
}

function parseFileUrl(value: string): string | undefined {
  let rest = value.slice("file://".length);
  if (/^[^/]/.test(rest)) {
    const slash = rest.indexOf("/");
    const host = (slash >= 0 ? rest.slice(0, slash) : rest).toLowerCase();
    if (host !== "localhost") return;
    rest = slash >= 0 ? rest.slice(slash) : "/";
  }
  const path = decodePercent(rest);
  if (!path.startsWith("/") || networkPath.test(path) || controlCharacter.test(path)) return;
  return normalizePath(path);
}

function lineSuffix(value: string): { path: string; line?: number; column?: number } {
  const fragment = value.indexOf("#");
  if (fragment >= 0) {
    const position = fragmentPosition.exec(value.slice(fragment + 1));
    return {
      path: value.slice(0, fragment),
      line: position === null ? undefined : Number(position[1]),
      column: position?.[2] === undefined ? undefined : Number(position?.[2]),
    };
  }
  const match = linePosition.exec(value);
  if (match) {
    return {
      path: match[1],
      line: Number(match[2]),
      column: match[3] === undefined ? undefined : Number(match[3]),
    };
  }
  return { path: value };
}

function looksLikeBarePath(path: string, allowSpaces: boolean): boolean {
  if (path === "~" || path === "/" || !path) return false;
  if (allowSpaces && /^[\p{L}\p{N}_.-]+\.(?:md|txt|log|json|ya?ml|toml|rs|tsx?|jsx?|py|sh|conf|html|css|png|jpe?g|webp)$/iu.test(path)) return true;
  const explicit = path.startsWith("~/") || path.startsWith("/") || /^\.\.?\//.test(path);
  const body = allowSpaces ? spacedPathBody : barePathBody;
  if (!body.test(path) || /\s{2,}/.test(path) || (explicit ? networkPath.test(path) : !/\p{L}/u.test(path))) return false;
  if (explicit) {
    if (path.startsWith("~/") || /^\.\.?\//.test(path)) return path.length > 2;
    return true;
  }
  if (!path.includes("/") || networkPath.test(path)) return false;
  const segments = path.split("/").filter(Boolean);
  if (segments.length < 2) return false;
  const last = segments[segments.length - 1];
  const file = /\.[A-Za-z0-9]{1,12}$/.test(last);
  // `example.test/api/v1` is a URL without a scheme, not a directory.
  if (/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(segments[0])) return false;
  return path.endsWith("/") || file || segments.length >= 3;
}

function parseReference(value: string, href: boolean, allowSpaces = false): Reference | undefined {
  let text = value.trim();
  if (!text || controlCharacter.test(text) || text.includes("\\")) return;
  // Explicit destinations are exact; bare text may have prose punctuation around the path.
  if (!href) text = text.replace(leadingPunctuation, "").replace(trailingPunctuation, "");

  const position = lineSuffix(text);
  if ([position.line, position.column].some((n) => n !== undefined && (!Number.isSafeInteger(n) || n < 1))) return;
  text = position.path;
  if (!text) return;

  const query = text.indexOf("?");
  if (query >= 0) text = text.slice(0, query);
  if (!text) return;

  if (/^file:\/\//i.test(text)) {
    const path = parseFileUrl(text);
    if (!path) return;
    return { path, line: position.line, column: position.column, fileUrl: true };
  }
  // A sandbox link names a path on the active SSH host, never a new authority.
  const sandbox = /^sandbox:(?:\/\/)?(?=\/(?!\/))/i.exec(text);
  if (sandbox) text = text.slice(sandbox[0].length);
  if (scheme.test(text) || networkPath.test(text)) return;

  if (href || sandbox) {
    text = decodePercent(text);
    if (!text || controlCharacter.test(text) || text.includes("\\") || networkPath.test(text) || scheme.test(text)) return;
  } else if (!looksLikeBarePath(text, allowSpaces)) {
    return;
  }

  const path = normalizePath(text);
  return { path, line: position.line, column: position.column };
}

/**
 * Resolves an explicit link destination (`href`) or a whole bare/inline path token.
 * Explicit destinations are percent-decoded; bare paths are literal text.
 */
export function remoteReference(value: string, cwd: string, href = false): FileTarget | undefined {
  const reference = parseReference(value, href);
  if (!reference) return;
  const path = resolvePath(reference.path, cwd);
  if (!path) return;
  const target: FileTarget = { path };
  if (reference.line !== undefined) target.line = reference.line;
  if (reference.column !== undefined) target.column = reference.column;
  return target;
}

function referenceUrl(reference: Reference): string {
  let url = (reference.fileUrl ? "file://" : "") + reference.path.split("/").map(encodeURIComponent).join("/");
  if (reference.line !== undefined) {
    url += `#L${reference.line}${reference.column === undefined ? "" : `C${reference.column}`}`;
  }
  return url;
}

function transformText(child: MdNode, nodes: MdNode[]) {
  const value = child.value ?? "";
  let consumed = 0;
  for (const match of value.matchAll(pathToken)) {
    const start = match.index;
    const raw = match[0];
    const candidate = raw.replace(trailingPunctuation, "");
    const reference = parseReference(candidate, false);
    if (!reference) continue;
    if (start > consumed) nodes.push({ type: "text", value: value.slice(consumed, start) });
    nodes.push({ type: "link", url: referenceUrl(reference), children: [{ type: "text", value: candidate }] });
    consumed = start + candidate.length;
  }
  if (!consumed) nodes.push(child);
  else if (consumed < value.length) nodes.push({ type: "text", value: value.slice(consumed) });
}

function transformChildren(parent: MdNode) {
  const children = parent.children;
  if (!children) return;
  const next: MdNode[] = [];
  for (const child of children) {
    if (child.type === "inlineCode") {
      const reference = parseReference(child.value ?? "", false, true);
      if (reference) {
        next.push({ type: "link", url: referenceUrl(reference), children: [child] });
        continue;
      }
    } else if (child.type === "text" && child.value?.includes("/")) {
      transformText(child, next);
      continue;
    } else if (child.children && !untouchable[child.type]) {
      transformChildren(child);
    }
    next.push(child);
  }
  parent.children = next;
}

/**
 * Turns bare text paths and inline code paths into links whose URL is the encoded path.
 * Formatting around the path is retained; fenced code, existing links and raw HTML are untouched.
 */
export function remarkRemoteReferences() {
  return (tree: Root) => {
    transformChildren(tree as unknown as MdNode);
  };
}