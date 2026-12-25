import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { RpcCommand, SessionListing, StartOptions } from "../src/lib/omp/types";

const storage = new Map<string, string>();
const switches: Array<{ generation: number; sessionPath: string }> = [];
const sessionFiles = new Map<number, string>();
let generation = 0;

const listingFor = (cwd: string): SessionListing => ({
  repositoryCwd: cwd,
  directories: [{ cwd, isWorktree: false }],
  sessions: cwd === "D:/beta" ? [
    { path: "D:/beta/saved.jsonl", sessionId: "saved", cwd: "D:/beta", title: "Saved beta", modifiedMs: 10, size: 10 },
    { path: "D:/beta/last.jsonl", sessionId: "last", cwd: "D:/beta", title: "Last beta", modifiedMs: 9, size: 10 },
  ] : [],
});

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  },
});
Object.assign(globalThis, { document: { title: "" }, window: { setTimeout: () => 0, clearTimeout: () => {} } });

mock.module("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: async (command: string, args?: { cwd?: string }) => {
    if (command === "attach_frontend") return 1;
    if (command === "list_sessions") return listingFor(String(args?.cwd ?? "D:/alpha"));
    if (command === "model_roles") return {};
    if (command === "git_status") return null;
    if (command === "model_catalog") return [];
    if (command === "read_dropped_images") return [];
    throw new Error(`Unexpected invoke: ${command}`);
  },
}));
mock.module("../src/lib/omp/client", () => ({
  RpcFailure: class extends Error {},
  OmpClient: class {
    generation = 0;
    get ready() { return {}; }
    async start(_owner: number, options: StartOptions) {
      this.generation = ++generation;
      return { cwd: options.cwd, generation: this.generation, pid: this.generation, program: "omp", args: [] };
    }
    async send(command: RpcCommand) {
      const gen = this.generation;
      const input = command as RpcCommand & { sessionPath?: string; sessionId?: string; provider?: string; modelId?: string };
      switch (command.type) {
        case "get_state":
          return { data: {
            sessionId: `session-${gen}`,
            sessionFile: sessionFiles.get(gen) ?? `D:/sessions/runtime-${gen}.jsonl`,
            isStreaming: false,
            messageCount: 0,
          } };
        case "get_messages": return { data: { messages: [] } };
        case "get_entries": return { data: { entries: [], leafId: null } };
        case "get_available_commands": return { data: { commands: [] } };
        case "get_available_models": return { data: { models: [] } };
        case "get_available_thinking_levels": return { data: { levels: [] } };
        case "switch_session": {
          const path = String(input.sessionPath ?? input.sessionId);
          sessionFiles.set(gen, path);
          switches.push({ generation: gen, sessionPath: path });
          return { data: { cancelled: false } };
        }
        case "set_model": return { data: { provider: input.provider, id: input.modelId } };
        default: return {};
      }
    }
    on() {}
    async stop() {}
    async dispose() {}
  },
}));

// Load after installing transport mocks and globals required at module initialization.
const {
  closeStagePane, openRuntimeBeside, openSessionBeside, openWorkspaceBeside, runtimeStore, useAppStore,
} = await import("../src/lib/omp/store");
const { useStageStore } = await import("../src/lib/omp/stage");
const { useSessionNavigation, clearSessionListingCache } = await import("../src/lib/omp/navigation");
const { useWorkspaceRegistry } = await import("../src/lib/omp/workspaces");

const touched = new Set<number>();
const app = () => useAppStore.getState();
const stage = () => useStageStore.getState();

beforeEach(async () => {
  touched.clear();
  switches.length = 0;
  sessionFiles.clear();
  storage.clear();
  useWorkspaceRegistry.setState({ records: [] });
  useStageStore.getState().reset();
  clearSessionListingCache();
  useSessionNavigation.setState({ ...useSessionNavigation.getInitialState(), repositoryCwd: "D:/alpha" }, true);
  app().selectRuntime(useAppStore.getInitialState().activeRuntimeId);
  await app().disconnect();
  await app().connect("D:/alpha");
  await useSessionNavigation.getState().refresh();
  touched.add(app().activeRuntimeId);
});

afterEach(async () => {
  const ids = new Set<number>([...touched, app().activeRuntimeId, ...stage().panes]);
  for (const session of app().openSessions) ids.add(session.id);
  useStageStore.getState().reset();
  for (const id of ids) await runtimeStore(id)?.getState().disconnect();
  touched.clear();
});

test("split panes keep workspace sessions alive, replace only the focused slot, and close back to single mode", async () => {
  const firstId = app().activeRuntimeId;
  const firstGen = app().startInfo?.generation;
  const firstSession = app().session?.sessionFile;

  await openSessionBeside({ cwd: "D:/beta" });
  expect(stage().panes).toHaveLength(2);
  const secondId = stage().panes[1];
  touched.add(secondId);
  expect(secondId).not.toBe(firstId);
  expect(app().activeRuntimeId).toBe(secondId);
  expect(app().cwd).toBe("D:/beta");
  const secondStore = runtimeStore(secondId)!;
  expect(secondStore.getState().status).toBe("ready");
  expect(secondStore.getState().startInfo?.generation).not.toBe(firstGen);
  secondStore.getState().setDraftText("beta draft");

  // Focusing an existing pane preserves both panes and their own drafts.
  app().selectRuntime(firstId);
  expect(stage().panes).toEqual([firstId, secondId]);
  expect(app().draftText).toBe("");
  app().selectRuntime(secondId);
  expect(stage().panes).toEqual([firstId, secondId]);
  expect(app().draftText).toBe("beta draft");

  // A saved session opens in a third pane with its own runtime.
  await openSessionBeside({ path: "D:/beta/saved.jsonl", cwd: "D:/beta" });
  expect(stage().panes).toHaveLength(3);
  const thirdId = stage().panes[2];
  touched.add(thirdId);
  expect(app().activeRuntimeId).toBe(thirdId);
  expect(app().session?.sessionFile).toBe("D:/beta/saved.jsonl");
  expect(switches).toContainEqual({ generation: app().startInfo!.generation, sessionPath: "D:/beta/saved.jsonl" });

  // The stage refuses a fourth pane without creating a runtime.
  await openSessionBeside({ cwd: "D:/gamma" });
  expect(stage().panes).toEqual([firstId, secondId, thirdId]);
  expect(app().notifications.at(-1)?.message).toContain("Split view holds up to 3 panes");

  // Opening an already-visible session focuses its pane instead of duplicating it.
  expect(openRuntimeBeside(thirdId)).toBe(true);
  await openSessionBeside({ path: "D:/beta/saved.jsonl", cwd: "D:/beta" });
  expect(stage().panes).toEqual([firstId, secondId, thirdId]);

  // Switching session in the focused pane replaces only that slot and never reclaims visible runtimes.
  app().selectRuntime(secondId);
  await app().switchSession("D:/beta/other.jsonl", "D:/beta");
  const fourthId = app().activeRuntimeId;
  touched.add(fourthId);
  expect(fourthId).not.toBe(secondId);
  expect(stage().panes).toEqual([firstId, fourthId, thirdId]);
  expect(switches).toContainEqual({ generation: app().startInfo!.generation, sessionPath: "D:/beta/other.jsonl" });
  expect(secondStore.getState().status).toBe("ready");

  // Closing the focused pane selects a neighbor; closing to one pane restores single mode.
  closeStagePane(fourthId);
  expect(stage().panes).toEqual([firstId, thirdId]);
  expect(app().activeRuntimeId).toBe(thirdId);
  closeStagePane(thirdId);
  expect(stage().panes).toEqual([]);
  expect(app().activeRuntimeId).toBe(firstId);
  expect(app().session?.sessionFile).toBe(firstSession);
});

test("switching a session never reclaims an idle runtime shown in a companion pane", async () => {
  const firstId = app().activeRuntimeId;
  await openSessionBeside({ cwd: "D:/delta" });
  const secondId = stage().panes[1];
  touched.add(secondId);
  const secondGen = runtimeStore(secondId)!.getState().startInfo!.generation;
  expect(app().activeRuntimeId).toBe(secondId);

  await app().switchSession("D:/delta/saved.jsonl", "D:/delta");
  const thirdId = app().activeRuntimeId;
  touched.add(thirdId);
  expect(thirdId).not.toBe(secondId);
  expect(stage().panes).toEqual([firstId, thirdId]);
  expect(switches.filter((entry) => entry.generation === secondGen)).toEqual([]);
  expect(switches).toContainEqual({ generation: app().startInfo!.generation, sessionPath: "D:/delta/saved.jsonl" });
  expect(runtimeStore(secondId)?.getState().status).toBe("ready");
  expect(runtimeStore(secondId)?.getState().session?.sessionFile).toBe(`D:/sessions/runtime-${secondGen}.jsonl`);
});

test("workspace beside opens the remembered session or a fresh session when it is already focused", async () => {
  const firstId = app().activeRuntimeId;
  useWorkspaceRegistry.getState().touch({ cwd: "D:/epsilon" }, { lastSession: "D:/epsilon/last.jsonl" });

  await openWorkspaceBeside({ cwd: "D:/epsilon" });
  expect(stage().panes).toHaveLength(2);
  const secondId = stage().panes[1];
  touched.add(secondId);
  expect(app().activeRuntimeId).toBe(secondId);
  expect(app().session?.sessionFile).toBe("D:/epsilon/last.jsonl");

  // The remembered session is already focused, so another beside request starts a fresh session there.
  await openWorkspaceBeside({ cwd: "D:/epsilon" });
  expect(stage().panes).toHaveLength(3);
  const thirdId = stage().panes[2];
  touched.add(thirdId);
  expect(app().activeRuntimeId).toBe(thirdId);
  expect(app().session?.sessionFile).not.toBe("D:/epsilon/last.jsonl");

  // A full stage rejects another workspace pane.
  await openWorkspaceBeside({ cwd: "D:/zeta" });
  expect(stage().panes).toEqual([firstId, secondId, thirdId]);
});