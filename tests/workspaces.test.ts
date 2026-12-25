import { beforeEach, expect, spyOn, test } from "bun:test";

const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
});

const {
  cachedWorkspaceSessions, clearWorkspaceSessionCache, machineLabel, matchesWorkspace, normalizePinKey, pinKeyFor,
  useWorkspaceRegistry, workspaceFolder, workspaceKey, workspaceMachineGroups, rememberWorkspaceSessions,
} = await import("../src/lib/omp/workspaces");

beforeEach(() => {
  storage.clear();
  useWorkspaceRegistry.setState({ records: [] });
  clearWorkspaceSessionCache();
});

test("workspace records deduplicate by machine and folder, keep pins, and persist view state", () => {
  const registry = useWorkspaceRegistry.getState();
  const build = { cwd: "/srv/app", remote: { destination: "build" } };
  registry.touch(build, { lastSession: "/sessions/one.jsonl" });
  registry.touch(build);
  registry.rememberSession(build, "/sessions/one.jsonl");
  expect(useWorkspaceRegistry.getState().records).toHaveLength(1);
  expect(useWorkspaceRegistry.getState().records[0]).toMatchObject({
    key: workspaceKey(build), cwd: "/srv/app", remote: { destination: "build" }, lastSession: "/sessions/one.jsonl", pinned: false,
  });

  registry.togglePin(build);
  registry.setView(build, { query: "deploy", scroll: 240 });
  expect(useWorkspaceRegistry.getState().records[0]).toMatchObject({
    pinned: true, view: { query: "deploy", scroll: 240 },
  });
  const saved = JSON.parse(storage.get("ompd:workspaces")!);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ pinned: true, lastSession: "/sessions/one.jsonl", view: { query: "deploy", scroll: 240 } });

  const local = { cwd: "D:/Repo", remote: undefined };
  registry.touch(local);
  registry.rememberSession({ cwd: "d:/repo/" }, "D:/sessions/local.jsonl");
  expect(useWorkspaceRegistry.getState().records.find((record) => record.key === workspaceKey(local))?.lastSession).toBe("D:/sessions/local.jsonl");
  registry.setView({ cwd: "D:/Repo" }, { query: "" });
  expect(useWorkspaceRegistry.getState().records.find((record) => record.key === workspaceKey(local))?.view).toBeUndefined();
});

test("pinned workspaces survive recent trimming", () => {
  let now = 1000;
  const clock = spyOn(Date, "now").mockImplementation(() => now++);
  try {
    const registry = useWorkspaceRegistry.getState();
    registry.touch({ cwd: "/work/pinned", remote: { destination: "host" } });
    registry.togglePin({ cwd: "/work/pinned", remote: { destination: "host" } });
    for (let index = 0; index < 65; index++) registry.touch({ cwd: `/work/${index}`, remote: { destination: "host" } });
    const records = useWorkspaceRegistry.getState().records;
    expect(records).toHaveLength(61);
    expect(records.some((record) => record.pinned && record.cwd === "/work/pinned")).toBe(true);
    expect(records.some((record) => record.cwd === "/work/0")).toBe(false);
    expect(records.some((record) => record.cwd === "/work/64")).toBe(true);
  } finally {
    clock.mockRestore();
  }
});

test("machine grouping separates local folders and SSH hosts and search matches every token", () => {
  const records = [
    { key: workspaceKey({ cwd: "D:/repo" }), cwd: "D:/repo", at: 5, pinned: false },
    { key: workspaceKey({ cwd: "D:/other" }), cwd: "D:/other", at: 4, pinned: true },
    { key: workspaceKey({ cwd: "/srv/a", remote: { destination: "build" } }), cwd: "/srv/a", remote: { destination: "build" }, at: 3, pinned: false },
    { key: workspaceKey({ cwd: "/srv/b", remote: { destination: "build" } }), cwd: "/srv/b", remote: { destination: "build" }, at: 2, pinned: false },
    { key: workspaceKey({ cwd: "/work", remote: { destination: "gpu-client" } }), cwd: "/work", remote: { destination: "gpu-client" }, at: 1, pinned: false },
  ];
  const groups = workspaceMachineGroups(records);
  expect(groups.map((group) => group.label)).toEqual(["Local", "build", "gpu-client"]);
  expect(groups[0].records.map((record) => record.cwd)).toEqual(["D:/other", "D:/repo"]);
  expect(matchesWorkspace(records[3], "build /srv/b")).toBe(true);
  expect(matchesWorkspace(records[3], "build /srv/a")).toBe(false);
  expect(matchesWorkspace(records[0], "d:/repo")).toBe(true);
  expect(workspaceFolder("D:/code/app")).toBe("app");
  expect(machineLabel({ destination: "ops@host", binary: "/opt/omp" })).toBe("ops@host (/opt/omp)");
  expect(workspaceKey({ cwd: "d:/repo/" })).toBe(workspaceKey({ cwd: "D:/REPO" }));
  expect(pinKeyFor({ destination: "host" }, "/sessions/a.jsonl")).not.toBe(pinKeyFor({ destination: "other" }, "/sessions/a.jsonl"));
  expect(normalizePinKey("D:\\Repo\\session.jsonl")).toBe(normalizePinKey("d:/repo/session.jsonl"));
});

test("workspace session summaries are cached in memory and bounded", () => {
  const ref = { cwd: "/srv/app", remote: { destination: "build" } };
  const sessions = [{ path: "/sessions/a.jsonl", sessionId: "a", cwd: "/srv/app", modifiedMs: 1, size: 1 }];
  rememberWorkspaceSessions(ref, sessions);
  sessions[0].sessionId = "mutated";
  expect(cachedWorkspaceSessions({ cwd: "/srv/app", remote: { destination: "build" } })[0].sessionId).toBe("a");
  expect(cachedWorkspaceSessions({ cwd: "/srv/other", remote: { destination: "build" } })).toEqual([]);
  clearWorkspaceSessionCache();
  expect(cachedWorkspaceSessions(ref)).toEqual([]);
});

test("legacy recent projects and SSH workspaces migrate into the unified registry", async () => {
  storage.clear();
  storage.set("ompd:sessionNavigation", JSON.stringify({ recentProjects: ["D:/one", "D:/two"] }));
  storage.set("ompd:recentRemote", JSON.stringify([
    { cwd: "/srv/ok", remote: { destination: "host" }, at: 123 },
    { cwd: "relative", remote: { destination: "host" }, at: 9 },
    { cwd: "/srv/bad", remote: {}, at: 8 },
  ]));
  // The registry reads storage at module initialization, so migration needs a fresh module instance.
  const fresh = await import("../src/lib/omp/workspaces?legacy-migration-test");
  const records = fresh.useWorkspaceRegistry.getState().records;
  expect(records.map((record: { cwd: string }) => record.cwd).sort()).toEqual(["/srv/ok", "D:/one", "D:/two"]);
  expect(records.find((record: { cwd: string }) => record.cwd === "/srv/ok")).toMatchObject({
    remote: { destination: "host" }, at: 123, pinned: false,
  });
});