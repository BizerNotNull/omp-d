const QUEUE_PREFIXES = ["->", "=>"] as const;

export interface ParsedQueueInput {
  body: string;
  messages: string[];
  source: "shorthand" | "command";
}

/** The side question after a single leading `?`; `??` keeps its literal meaning. */
export function parseBtwShortcut(text: string): string | undefined {
  const trimmed = text.trimStart();
  if (trimmed[0] !== "?" || trimmed[1] === "?") return undefined;
  const question = trimmed.slice(1).trim();
  return question || undefined;
}

/** Parse `=> message`, `-> message`, or `/queue message` as one or more yield-queued messages. */
export function parseQueueInput(text: string): ParsedQueueInput | undefined {
  const trimmed = text.trim();
  const prefix = QUEUE_PREFIXES.find((candidate) => trimmed.startsWith(candidate));
  if (prefix) {
    const body = trimmed.slice(prefix.length).trim();
    return { body, messages: splitQueuedMessages(body), source: "shorthand" };
  }
  const command = /^\/queue(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!command) return undefined;
  const body = (command[1] ?? "").trim();
  return { body, messages: splitQueuedMessages(body), source: "command" };
}

interface ListItem {
  indent: string;
  marker: string;
  punctuation: string;
  content: string[];
}

const LIST_MARKER = /^([\t ]*)(\d+|[A-Za-z]+)([.)])(?=[\t ]|$)/;

function parseListItem(line: string): ListItem | undefined {
  const match = LIST_MARKER.exec(line);
  if (!match) return undefined;
  const [, indent, marker, punctuation] = match;
  return { indent: indent!, marker: marker!, punctuation: punctuation!, content: [line.slice(match[0].length).trimStart()] };
}

function decodeDecimal(marker: string): number | undefined {
  if (!/^\d+$/.test(marker)) return undefined;
  const value = Number(marker);
  return Number.isSafeInteger(value) ? value : undefined;
}

function decodeAlpha(marker: string): number | undefined {
  if (!/^[A-Za-z]+$/.test(marker)) return undefined;
  let value = 0;
  for (const character of marker.toUpperCase()) {
    value = value * 26 + character.charCodeAt(0) - 64;
    if (!Number.isSafeInteger(value)) return undefined;
  }
  return value;
}

function decodeRoman(marker: string): number | undefined {
  if (!/^(?=[MDCLXVI])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/i.test(marker)) return undefined;
  const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  const upper = marker.toUpperCase();
  let value = 0;
  for (let index = 0; index < upper.length; index++) {
    const current = values[upper[index]!]!;
    const next = values[upper[index + 1] ?? ""] ?? 0;
    value += current < next ? -current : current;
  }
  return value;
}

function sequential(markers: readonly string[], decode: (marker: string) => number | undefined): boolean {
  let previous = decode(markers[0] ?? "");
  if (previous === undefined) return false;
  for (let index = 1; index < markers.length; index++) {
    const current = decode(markers[index] ?? "");
    if (current === undefined || current !== previous + 1) return false;
    previous = current;
  }
  return true;
}

function parseEnumeratedList(source: string): ListItem[] | undefined {
  const lines = source.split(/\r?\n/);
  const first = parseListItem(lines[0] ?? "");
  if (!first) return undefined;
  const items: ListItem[] = [first];
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index]!;
    const item = parseListItem(line);
    if (item?.indent === first.indent) {
      if (item.punctuation !== first.punctuation) return undefined;
      items.push(item);
    } else {
      items.at(-1)!.content.push(line);
    }
  }
  if (items.length < 2) return undefined;
  const markers = items.map((item) => item.marker);
  const numeric = markers.every((marker) => /^\d+$/.test(marker)) && sequential(markers, decodeDecimal);
  const sameCase = markers.every((marker) => marker === marker.toUpperCase())
    || markers.every((marker) => marker === marker.toLowerCase());
  const alphabetic = sameCase && (sequential(markers, decodeRoman) || sequential(markers, decodeAlpha));
  if (!numeric && !alphabetic) return undefined;
  return items;
}

/** Split a sequential numeric, Roman-numeral, or alphabetic list into individual queue entries. */
export function splitQueuedMessages(text: string): string[] {
  const source = text.trim();
  if (!source) return [];
  const items = parseEnumeratedList(source);
  if (!items) return [source];
  const messages = items.map((item) => item.content.join("\n").trim());
  return messages.every(Boolean) ? messages : [source];
}