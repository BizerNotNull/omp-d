import { expect, test } from "bun:test";
import { loadRecentRemotes, rememberRecentRemote } from "../src/lib/omp/recent-remote";

const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
});


test("recent SSH workspaces stay newest-first, deduplicated and bounded", () => {
  storage.clear();
  for (let index = 0; index < 6; index++) rememberRecentRemote(`/work/${index}`, { destination: "build" });
  rememberRecentRemote("/work/2", { destination: "build" });
  expect(loadRecentRemotes().map((item) => item.cwd)).toEqual(["/work/2", "/work/5", "/work/4", "/work/3", "/work/1"]);
  rememberRecentRemote("/work/2", { destination: "build", binary: "/opt/omp" });
  expect(loadRecentRemotes().map((item) => item.remote.binary)).toEqual(["/opt/omp", undefined, undefined, undefined, undefined]);
});

test("invalid or non-POSIX saved workspaces never reach the chooser", () => {
  storage.set("ompd:recentRemote", JSON.stringify([
    { cwd: "/srv/ok", remote: { destination: "host" }, at: 1 },
    { cwd: "relative", remote: { destination: "host" }, at: 2 },
    { cwd: "/srv/bad", remote: {}, at: 3 },
    { cwd: "/srv/bad", remote: { destination: "host" }, at: "now" },
    null,
  ]));
  expect(loadRecentRemotes()).toEqual([{ cwd: "/srv/ok", remote: { destination: "host" }, at: 1 }]);
  storage.set("ompd:recentRemote", "{");
  expect(loadRecentRemotes()).toEqual([]);
});
