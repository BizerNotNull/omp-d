import { beforeEach, expect, test } from "bun:test";
import { cachedRemoteHistory, clearRemoteHistoryCache, rememberRemoteHistory, remoteHistoryKey } from "../src/lib/omp/remote-history";

const host = { destination: "build", binary: "/opt/omp" };

beforeEach(() => clearRemoteHistoryCache());

test("remote history caches per host, binary, workspace, and trimmed query", () => {
  expect(remoteHistoryKey(host, "/srv/app", "  deploy ")).toBe(remoteHistoryKey({ destination: "build", binary: "/opt/omp" }, "/srv/app", "deploy"));
  expect(remoteHistoryKey(host, "/srv/app", "deploy")).not.toBe(remoteHistoryKey(host, "/srv/other", "deploy"));
  expect(remoteHistoryKey(host, "/srv/app", "deploy")).not.toBe(remoteHistoryKey({ destination: "build" }, "/srv/app", "deploy"));
  expect(remoteHistoryKey(undefined, "/srv/app", "")).toBe("");

  const page = { sessions: [{ path: "/sessions/a.jsonl", sessionId: "a", cwd: "/srv/app", modifiedMs: 1, size: 1 }], nextCursor: { path: "/sessions/a.jsonl", modifiedMs: 1 } };
  rememberRemoteHistory(host, "/srv/app", "deploy", page);
  page.sessions.length = 0;
  expect(cachedRemoteHistory(host, "/srv/app", " deploy ")).toMatchObject({
    sessions: [{ path: "/sessions/a.jsonl" }], nextCursor: { path: "/sessions/a.jsonl", modifiedMs: 1 },
  });
  expect(cachedRemoteHistory(host, "/srv/app", "other")).toBeUndefined();
});

test("remote history cache keeps the most recently used twelve pages", () => {
  for (let index = 0; index < 14; index++) {
    rememberRemoteHistory(host, `/srv/${index}`, "", { sessions: [] });
  }
  expect(cachedRemoteHistory(host, "/srv/1", "")).toBeUndefined();
  expect(cachedRemoteHistory(host, "/srv/2", "")).toBeDefined();
  cachedRemoteHistory(host, "/srv/2", "");
  rememberRemoteHistory(host, "/srv/14", "", { sessions: [] });
  expect(cachedRemoteHistory(host, "/srv/3", "")).toBeUndefined();
  expect(cachedRemoteHistory(host, "/srv/2", "")).toBeDefined();
  expect(cachedRemoteHistory(host, "/srv/14", "")).toBeDefined();
});