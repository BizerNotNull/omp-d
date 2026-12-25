export interface LocalExecution {
  kind: "shell" | "python";
  source: string;
  excludeFromContext: boolean;
}

const executionPrefixPattern = /^(!!?|\$\$?(?=[ \t\r\n]))/;
const shellPromptCommand = /^(?:\.{0,2}\/|~\/|(?:cd|sudo|git|bun|npm|pnpm|yarn|node|python\d*|cargo|go|make|docker|kubectl)(?:\s|$))/;
const shellPromptOperator = /(?:^|\s)(?:&&|\|\||\||2>&1|[<>]{1,2})(?:\s|$)/;
const ompStatusLine = /^\s*in:\s+\d+\s+out:\s+\d+(?:\s+cache\s+\S+)?\s+t:\s+\S+\s+tok\/s:\s+\S+/m;

export function parseLocalExecution(text: string): LocalExecution | undefined {
  const input = text.trimStart();
  const prefix = executionPrefixPattern.exec(input)?.[0];
  if (!prefix) return;
  const source = input.slice(prefix.length).trim();
  if (!source) return;
  const kind = prefix[0] === "!" ? "shell" : "python";
  const excludeFromContext = prefix.length === 2;
  if (kind === "python" && !excludeFromContext) {
    // The TUI treats pasted `$ git …` prompts and terminal transcripts as text.
    const newline = source.indexOf("\n");
    const firstLine = newline < 0 ? source : source.slice(0, newline);
    if (shellPromptCommand.test(firstLine) || shellPromptOperator.test(firstLine) || ompStatusLine.test(source)) return;
  }
  return { kind, source, excludeFromContext };
}

export interface LocalExecutionPrefix {
  from: number;
  to: number;
  kind: LocalExecution["kind"];
  excludeFromContext: boolean;
}

export function localExecutionPrefix(text: string): LocalExecutionPrefix | undefined {
  if (!parseLocalExecution(text)) return undefined;
  const from = text.length - text.trimStart().length;
  const prefix = executionPrefixPattern.exec(text.slice(from))?.[0];
  if (!prefix) return undefined;
  return { from, to: from + prefix.length, kind: prefix[0] === "!" ? "shell" : "python", excludeFromContext: prefix.length === 2 };
}

const PYTHON_MARKER = "# ompd:python\n";
const SHELL_QUOTE_ESCAPE = `'"'"'`;

function quoteShellArg(value: string): string {
  return `'${value.replaceAll("'", SHELL_QUOTE_ESCAPE)}'`;
}

// Python scripts use the same RPC as shell commands, so omp owns cancellation,
// output limits, session history, and model-context exclusion for both.
export function pythonShellCommand(interpreter: string, source: string): string {
  return `${PYTHON_MARKER}${quoteShellArg(interpreter)} -X utf8 -u -c ${quoteShellArg(source)}`;
}

export function pythonSourceFromShellCommand(command: string): string | undefined {
  if (!command.startsWith(PYTHON_MARKER)) return;
  const source = /^'(?:[^']|'"'"')*' -X utf8 -u -c '([\s\S]*)'$/.exec(command.slice(PYTHON_MARKER.length))?.[1];
  return source?.replaceAll(SHELL_QUOTE_ESCAPE, "'");
}
