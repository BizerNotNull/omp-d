import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import csharp from "highlight.js/lib/languages/csharp";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import less from "highlight.js/lib/languages/less";
import lua from "highlight.js/lib/languages/lua";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import perl from "highlight.js/lib/languages/perl";
import php from "highlight.js/lib/languages/php";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scss from "highlight.js/lib/languages/scss";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

const languages: Record<string, Parameters<typeof hljs.registerLanguage>[1]> = {
  bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json, kotlin, less, lua, makefile, markdown, perl, php, python, r, ruby, rust, scss, sql, swift, typescript, xml, yaml,
};
for (const [name, language] of Object.entries(languages)) hljs.registerLanguage(name, language);

/** Highlighted text is split into per-line tokens; no markup string reaches the DOM. */
export type CodeToken = { text: string; className?: string };

const MAX_HIGHLIGHT_CHARACTERS = 300_000;
const MAX_HIGHLIGHT_LINE = 5000;

const byExtension = new Map<string, string>([
  ["js", "javascript"], ["mjs", "javascript"], ["cjs", "javascript"], ["jsx", "javascript"],
  ["ts", "typescript"], ["tsx", "typescript"], ["mts", "typescript"], ["cts", "typescript"],
  ["py", "python"], ["pyi", "python"], ["pyw", "python"],
  ["rs", "rust"],
  ["json", "json"], ["jsonc", "json"], ["webmanifest", "json"],
  ["sh", "bash"], ["bash", "bash"], ["zsh", "bash"], ["fish", "bash"], ["env", "bash"],
  ["css", "css"], ["scss", "scss"], ["sass", "scss"], ["less", "less"],
  ["html", "xml"], ["htm", "xml"], ["xml", "xml"], ["svg", "xml"], ["vue", "xml"], ["svelte", "xml"],
  ["md", "markdown"], ["markdown", "markdown"], ["mdx", "markdown"],
  ["yml", "yaml"], ["yaml", "yaml"],
  ["go", "go"],
  ["java", "java"],
  ["c", "c"], ["h", "c"],
  ["cc", "cpp"], ["cpp", "cpp"], ["cxx", "cpp"], ["hpp", "cpp"], ["hxx", "cpp"],
  ["cs", "csharp"],
  ["sql", "sql"],
  ["diff", "diff"], ["patch", "diff"],
  ["ini", "ini"], ["cfg", "ini"], ["conf", "ini"], ["toml", "ini"], ["properties", "ini"],
  ["rb", "ruby"],
  ["php", "php"],
  ["swift", "swift"],
  ["kt", "kotlin"], ["kts", "kotlin"],
  ["lua", "lua"],
  ["pl", "perl"], ["pm", "perl"],
  ["r", "r"],
  ["mk", "makefile"],
]);

const byName = new Map<string, string>([
  ["dockerfile", "dockerfile"],
  ["makefile", "makefile"],
  ["gnumakefile", "makefile"],
  ["gemfile", "ruby"],
  ["rakefile", "ruby"],
  [".bashrc", "bash"],
  [".zshrc", "bash"],
  [".profile", "bash"],
  [".gitignore", "bash"],
  [".npmrc", "ini"],
  [".editorconfig", "ini"],
]);

export function languageFor(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const named = byName.get(name);
  if (named) return named;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  return byExtension.get(name.slice(dot + 1));
}

export function codeLines(text: string, language?: string): CodeToken[][] {
  const plain = plainLines(text);
  if (!language || text.length > MAX_HIGHLIGHT_CHARACTERS || plain.some((line) => line.length > MAX_HIGHLIGHT_LINE)) return plain;
  try {
    const { value } = hljs.highlight(text, { language, ignoreIllegals: true });
    const parsed = parseHighlighted(value);
    const expected = text.split("\n");
    if (parsed.length !== expected.length) return plain;
    for (let index = 0; index < expected.length; index++) {
      if (parsed[index].map((token) => token.text).join("") !== expected[index]) return plain;
    }
    return parsed;
  } catch {
    return plain;
  }
}

function plainLines(text: string): CodeToken[][] {
  return text.split("\n").map((line) => line ? [{ text: line }] : []);
}

const entity = /&(amp|lt|gt|quot|#x27|#39);/g;
const decoded: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#x27;": "'", "&#39;": "'" };
const openSpan = /<span class="([^"]*)">|<\/span>/g;
const highlightSuffix = /^(?:function_|class_|language_|type_|variable_|title|params|string|number|literal|regexp|subst|built_in|symbol|attr|attribute|selector|tag|name|meta|keyword|comment|doctag|template-tag|template-variable|punctuation|operator|property|section|quote|bullet|code|emphasis|strong|link|char|formula|addition|deletion)$/;
function isHighlightClass(name: string): boolean {
  return /^hljs-[a-z0-9_-]+$/.test(name) || highlightSuffix.test(name);
}

function decodeEntities(text: string): string {
  return text.replace(entity, (match) => decoded[match] ?? match);
}

/** Parses highlight.js's escaped span markup into validated class names and text. */
function parseHighlighted(html: string): CodeToken[][] {
  const segments: CodeToken[] = [];
  const stack: string[] = [];
  let offset = 0;
  openSpan.lastIndex = 0;
  for (let match = openSpan.exec(html); match; match = openSpan.exec(html)) {
    if (match.index > offset) {
      segments.push({ text: decodeEntities(html.slice(offset, match.index)), className: stack.length ? stack.join(" ") : undefined });
    }
    if (match[1] === undefined) {
      stack.pop();
    } else {
      const names = match[1].split(/\s+/).filter(Boolean);
      if (!names.every(isHighlightClass)) throw new Error("Unexpected highlight markup");
      const classes = names;
      stack.push(classes.join(" "));
    }
    offset = match.index + match[0].length;
  }
  if (offset < html.length) segments.push({ text: decodeEntities(html.slice(offset)), className: stack.length ? stack.join(" ") : undefined });
  if (stack.length !== 0) throw new Error("Unbalanced highlight markup");

  const lines: CodeToken[][] = [[]];
  for (const segment of segments) {
    const parts = segment.text.split("\n");
    for (let index = 0; index < parts.length; index++) {
      if (index > 0) lines.push([]);
      if (parts[index]) lines[lines.length - 1].push({ text: parts[index], className: segment.className });
    }
  }
  return lines;
}
