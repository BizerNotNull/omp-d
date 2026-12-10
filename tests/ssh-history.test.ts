import { expect, test } from "bun:test";
import workspaceExtension from "../src-tauri/src/workspace-extension.mjs";
import type { RemoteSessionPage } from "../src/lib/omp/types";

const modified = new Date("2026-01-01T01:00:00Z");
function session(id: string, title?: string, messageCount = 1) {
  return { id, path: `/sessions/${id}.jsonl`, cwd: "/work", firstMessage: "Build output", title, messageCount, modified, size: 309 };
}

function historyCommand() {
  const entries = [session("Build"), session("build"), session("empty", undefined, 0), session("titled", "上次发布", 0),
    ...Array.from({ length: 52 }, (_, index) => session(`run-${String(index).padStart(2, "0")}`))];
  const commands = new Map();
  workspaceExtension({
    on() {}, registerTool() {}, registerCommand(name: string, spec: unknown) { commands.set(name, spec); },
    typebox: { Type: { Object() {}, String() {} } },
    pi: { SessionManager: { list: async (cwd: string, directory: string) => {
      if (cwd !== "/work" || directory !== "/sessions") throw new Error("Unexpected session bucket");
      return entries;
    } } },
  });
  return async (query: string, cursor?: RemoteSessionPage["nextCursor"]): Promise<RemoteSessionPage> => {
    const replies = new Map<string, string>();
    await commands.get("ompd-workspace").handler(`history 7 ${encodeURIComponent(JSON.stringify({ query, cursor }))}`, {
      cwd: "/work", sessionManager: { getSessionDir: () => "/sessions" },
      ui: { setStatus: (key: string, text: string) => replies.set(key, text) },
    });
    return JSON.parse(replies.get("ompd:session-history:7")!);
  };
}

test("SSH history paginates tied timestamps without merging case-sensitive paths", async () => {
  const list = historyCommand();
  const first = await list("");
  const second = await list("", first.nextCursor);
  const ids = [...first.sessions, ...second.sessions].map((entry) => entry.sessionId);
  expect(first.sessions).toHaveLength(50);
  expect(second.nextCursor).toBeUndefined();
  expect(ids).toEqual(["Build", "build", ...Array.from({ length: 52 }, (_, i) => `run-${String(i).padStart(2, "0")}`), "titled"]);
  expect(first.sessions[0]).toMatchObject({ path: "/sessions/Build.jsonl", preview: "Build output", modifiedMs: modified.getTime() });
});

test("SSH history searches Unicode titles before slicing pages and ignores untitled empties", async () => {
  const list = historyCommand();
  const result = await list(" 发布 ");
  expect(result.sessions.map((entry) => entry.sessionId)).toEqual(["titled"]);
  expect((await list("empty")).sessions).toEqual([]);
});
