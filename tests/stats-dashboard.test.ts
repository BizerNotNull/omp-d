import { expect, test } from "bun:test";
import {
  STATS_ZOOM_STORAGE_KEY,
  defaultStatsDashboardArgs,
  parseStatsDashboardArgs,
  readStatsZoom,
  stepStatsZoom,
  writeStatsZoom,
} from "../src/lib/omp/stats-dashboard";

const zoomStorage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => zoomStorage.get(key) ?? null,
    setItem: (key: string, value: string) => zoomStorage.set(key, value),
  },
});

test("stats dashboard defaults and explicit options match the omp command", () => {
  expect(defaultStatsDashboardArgs).toEqual({ port: 3847, host: "127.0.0.1" });
  expect(parseStatsDashboardArgs("")).toEqual({ port: 3847, host: "127.0.0.1" });
  expect(parseStatsDashboardArgs("--port 8080 --host 0.0.0.0")).toEqual({ port: 8080, host: "0.0.0.0" });
  expect(parseStatsDashboardArgs("-p 0 --host=localhost")).toEqual({ port: 0, host: "localhost" });
  expect(parseStatsDashboardArgs("--port=65535")).toEqual({ port: 65535, host: "127.0.0.1" });
});

test("stats dashboard rejects malformed ports and unknown options with usage", () => {
  expect(parseStatsDashboardArgs("--port")).toEqual({ error: "Missing port. Usage: /stats [--port <port>] [--host <host>]" });
  expect(parseStatsDashboardArgs("--port abc")).toEqual({ error: "Invalid port: abc" });
  expect(parseStatsDashboardArgs("--port 65536")).toEqual({ error: "Invalid port: 65536" });
  expect(parseStatsDashboardArgs("--port -1")).toEqual({ error: "Invalid port: -1" });
  expect(parseStatsDashboardArgs("--host")).toEqual({ error: "Missing host. Usage: /stats [--port <port>] [--host <host>]" });
  expect(parseStatsDashboardArgs("--host=")).toEqual({ error: "Missing host. Usage: /stats [--port <port>] [--host <host>]" });
  expect(parseStatsDashboardArgs("--port 4000 extra")).toEqual({
    error: "Unknown option: extra. Usage: /stats [--port <port>] [--host <host>]",
  });
});

test("stats zoom steps through browser-like levels and persists", () => {
  expect(stepStatsZoom(1, 1)).toBe(1.1);
  expect(stepStatsZoom(1, -1)).toBe(0.9);
  expect(stepStatsZoom(2, 1)).toBe(2);
  expect(stepStatsZoom(0.5, -1)).toBe(0.5);
  zoomStorage.clear();
  expect(readStatsZoom()).toBe(1);
  writeStatsZoom(0.8);
  expect(zoomStorage.get(STATS_ZOOM_STORAGE_KEY)).toBe("0.8");
  expect(readStatsZoom()).toBe(0.8);
  zoomStorage.set(STATS_ZOOM_STORAGE_KEY, "0.85");
  expect(readStatsZoom()).toBe(1);
});