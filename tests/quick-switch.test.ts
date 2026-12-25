import { expect, test } from "bun:test";
import { buildQuickSwitch } from "../src/lib/omp/quick-switch";
import { workspaceKey } from "../src/lib/omp/workspaces";

const localRecord = { key: workspaceKey({ cwd: "D:/repo" }), cwd: "D:/repo", at: 3, pinned: true, lastSession: "D:/sessions/a.jsonl" };
const remoteRecord = { key: workspaceKey({ cwd: "/srv/app", remote: { destination: "build" } }), cwd: "/srv/app", remote: { destination: "build" }, at: 2, pinned: false, lastSession: "/sessions/remote.jsonl" };
const openSessions = [
  {
    id: 1, sessionId: "a", path: "D:/sessions/a.jsonl", cwd: "D:/repo", title: "Fix deploy pipeline",
    busy: true, modifiedMs: 50, dialogs: 0, status: "ready" as const,
  },
  {
    id: 2, sessionId: "r", path: "/sessions/remote.jsonl", cwd: "/srv/app", remote: { destination: "build" },
    title: "Remote migration", busy: false, modifiedMs: 60, dialogs: 1, status: "ready" as const,
  },
];
const savedSessions = [
  { path: "D:/sessions/a.jsonl", sessionId: "a", cwd: "D:/repo", title: "Duplicate open", modifiedMs: 90, size: 1 },
  { path: "D:/sessions/b.jsonl", sessionId: "b", cwd: "D:/repo", title: "Saved local", modifiedMs: 40, size: 1 },
];
const cached = [
  {
    ref: { cwd: "/srv/app", remote: { destination: "build" } },
    sessions: [
      { path: "/sessions/remote.jsonl", sessionId: "r", cwd: "/srv/app", title: "Duplicate remote", modifiedMs: 70, size: 1 },
      { path: "/sessions/other.jsonl", sessionId: "o", cwd: "/srv/app", title: "Cached remote", modifiedMs: 30, size: 1 },
    ],
  },
];

test("quick switch lists pinned and current workspaces with saved sessions", () => {
  const result = buildQuickSwitch({
    records: [remoteRecord, localRecord],
    current: { cwd: "D:/repo" },
    activeRuntimeId: 1,
    openSessions,
    currentSessions: savedSessions,
    cached,
  }, "");
  expect(result.workspaces.map((entry) => entry.key)).toEqual([localRecord.key, remoteRecord.key]);
  expect(result.workspaces[0]).toMatchObject({ label: "repo", pinned: true, current: true, busy: 1, lastSession: "D:/sessions/a.jsonl" });
  expect(result.workspaces[1]).toMatchObject({ machine: "build", current: false, dialogs: 1, lastSession: "/sessions/remote.jsonl" });
  expect(result.sessions.map((entry) => entry.label)).toEqual([
    "Fix deploy pipeline", "Remote migration", "Saved local", "Cached remote",
  ]);
  expect(result.sessions[0]).toMatchObject({ runtimeId: 1, current: true, busy: true });
  expect(result.sessions.find((entry) => entry.label === "Duplicate open")).toBeUndefined();
  expect(result.sessions.find((entry) => entry.label === "Duplicate remote")).toBeUndefined();
});

test("quick switch filters by machine, folder, title, and remote path", () => {
  const source = {
    records: [remoteRecord, localRecord],
    current: { cwd: "D:/repo" },
    openSessions,
    currentSessions: savedSessions,
    cached,
  };
  expect(buildQuickSwitch(source, "build").workspaces.map((entry) => entry.ref.cwd)).toEqual(["/srv/app"]);
  expect(buildQuickSwitch(source, "build").sessions.map((entry) => entry.label)).toEqual(["Remote migration", "Cached remote"]);
  expect(buildQuickSwitch(source, "pipeline").sessions.map((entry) => entry.label)).toEqual(["Fix deploy pipeline"]);
  expect(buildQuickSwitch(source, "other.jsonl").sessions.map((entry) => entry.label)).toEqual(["Cached remote"]);
  expect(buildQuickSwitch(source, "missing").sessions).toEqual([]);
});