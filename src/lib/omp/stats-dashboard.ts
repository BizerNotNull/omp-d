export const STATS_DASHBOARD_USAGE = "Usage: /stats [--port <port>] [--host <host>]";
export const defaultStatsDashboardArgs = { port: 3847, host: "127.0.0.1" };
export const STATS_ZOOM_STORAGE_KEY = "ompd:statsZoom";
export const STATS_ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;
export function readStatsZoom(): number {
  try {
    const zoom = Number(localStorage.getItem(STATS_ZOOM_STORAGE_KEY));
    return (STATS_ZOOM_LEVELS as readonly number[]).includes(zoom) ? zoom : 1;
  } catch {
    return 1;
  }
}
export function writeStatsZoom(zoom: number): void {
  try {
    localStorage.setItem(STATS_ZOOM_STORAGE_KEY, String(zoom));
  } catch {
    // Zoom persistence is optional when storage is unavailable.
  }
}
export function stepStatsZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) {
    return STATS_ZOOM_LEVELS.find((level) => level > current) ?? STATS_ZOOM_LEVELS[STATS_ZOOM_LEVELS.length - 1];
  }
  for (let index = STATS_ZOOM_LEVELS.length - 1; index >= 0; index--) {
    if (STATS_ZOOM_LEVELS[index] < current) return STATS_ZOOM_LEVELS[index];
  }
  return STATS_ZOOM_LEVELS[0];
}

export interface StatsDashboardArgs {
  port: number;
  host: string;
}

function parsePort(value: string | undefined): number | string {
  if (!value) return `Missing port. ${STATS_DASHBOARD_USAGE}`;
  if (!/^\d+$/.test(value)) return `Invalid port: ${value}`;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) return `Invalid port: ${value}`;
  return port;
}

export function parseStatsDashboardArgs(input: string): StatsDashboardArgs | { error: string } {
  const tokens = input.split(/\s+/).filter(Boolean);
  let port = defaultStatsDashboardArgs.port;
  let host = defaultStatsDashboardArgs.host;

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "--port" || token === "-p") {
      const parsed = parsePort(tokens[++index]);
      if (typeof parsed === "string") return { error: parsed };
      port = parsed;
      continue;
    }
    if (token.startsWith("--port=")) {
      const parsed = parsePort(token.slice("--port=".length));
      if (typeof parsed === "string") return { error: parsed };
      port = parsed;
      continue;
    }
    if (token === "--host") {
      const value = tokens[++index];
      if (!value) return { error: `Missing host. ${STATS_DASHBOARD_USAGE}` };
      host = value;
      continue;
    }
    if (token.startsWith("--host=")) {
      const value = token.slice("--host=".length);
      if (!value) return { error: `Missing host. ${STATS_DASHBOARD_USAGE}` };
      host = value;
      continue;
    }
    return { error: `Unknown option: ${token}. ${STATS_DASHBOARD_USAGE}` };
  }

  return { port, host };
}