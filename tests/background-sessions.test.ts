import { expect, mock, spyOn, test } from "bun:test";

const listeners = new Map<string, Set<(event: { payload: unknown }) => void>>();
const commands: Array<{ generation: number; command: Record<string, unknown> }> = [];
const stopped: number[] = [];
let generation = 0;
let acknowledgePrompt: (() => void) | undefined;
let onCommand: ((entry: { generation: number; command: Record<string, unknown> }) => void) | undefined;
const launches: Array<{ cwd: string; remote?: { destination: string }; extraArgs?: string[] }> = [];
const heldStarts = new Map<string, (owner: number) => Promise<void>>();
let holdHistory: (() => Promise<void>) | undefined;
const remoteOwners = new Map<number, string>();
const emptyOwners = new Set<number>();
let finishImageDrop: ((images: ({ mimeType: string; data: string } | null)[]) => void) | undefined;
const restoredPaths = new Map<number, string>();
const cancelRestores = new Set<string>();
const modelSettings = new Map<number, { model: { provider: string; id: string }; thinkingLevel: string }>();
const storage = new Map<string, string>([["ompd:lastCwd", "D:/project"]]);
Object.assign(globalThis, {
  window: globalThis,
  document: { title: "" },
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
});

function emit(name: string, payload: unknown) {
  for (const callback of listeners.get(name) ?? []) callback({ payload });
}
function frame(owner: number, value: Record<string, unknown>) {
  emit("omp://frame", { generation: owner, frame: value });
}

mock.module("@tauri-apps/api/event", () => ({
  listen: async (name: string, callback: (event: { payload: unknown }) => void) => {
    const callbacks = listeners.get(name) ?? new Set();
    callbacks.add(callback);
    listeners.set(name, callbacks);
    return () => callbacks.delete(callback);
  },
}));
mock.module("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
mock.module("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));
mock.module("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: async (name: string, args: { generation: number; command: { type: string; id: string } & Record<string, unknown>; options: (typeof launches)[number] }) => {
    if (name === "attach_frontend") return 1;
    if (name === "start_agent") {
      const owner = ++generation;
      launches.push(args.options);
      if (args.options.remote) remoteOwners.set(owner, args.options.remote.destination);
      // Exercise ready-before-invoke resolution for simultaneous clients.
      frame(owner, { type: "ready", protocolVersion: 1 });
      modelSettings.set(owner, { model: { provider: "test", id: "original" }, thinkingLevel: "low" });
      const hold = args.options.remote && heldStarts.get(args.options.remote.destination);
      if (hold) await hold(owner);
      return { generation: owner, pid: owner, cwd: args.options.cwd, program: "omp", args: [] };
    }
    if (name === "stop_agent") { stopped.push(args.generation); return; }
    if (name === "list_sessions") return { repositoryCwd: "D:/project", directories: [], sessions: [] };
    if (name === "model_catalog") return [];
    if (name === "model_roles") return {};
    if (name === "read_dropped_images") {
      const { promise, resolve } = Promise.withResolvers<({ mimeType: string; data: string } | null)[]>();
      finishImageDrop = resolve;
      return promise;
    }
    if (name !== "rpc_send") throw new Error(`Unexpected invoke: ${name}`);
    const { generation: owner, command } = args;
    commands.push(args);
    onCommand?.(args);
    const respond = (data?: unknown) => frame(owner, { type: "response", id: command.id, command: command.type, success: true, data });
    switch (command.type) {
      case "prompt":
        if (!command.id.startsWith("ompd-workspace-")) { acknowledgePrompt = () => respond({ agentInvoked: true }); return; }
        if (command.id.startsWith("ompd-workspace-history-")) {
          const [, , ticket, encoded] = String(command.message).split(" ");
          const { query, cursor } = JSON.parse(decodeURIComponent(encoded));
          const destination = remoteOwners.get(owner);
          const hold = holdHistory;
          if (hold || query === "missing") {
            respond();
            if (hold) await hold();
            else {
              frame(owner, { type: "prompt_result", id: command.id, status: "completed", agentInvoked: false });
              return;
            }
          }
          frame(owner, { type: "extension_ui_request", method: "setStatus",
            statusKey: `ompd:session-history:${ticket}`,
            statusText: JSON.stringify(query === "malformed" ? { sessions: [null] } : { sessions: [{
              sessionId: "shared", path: "/sessions/shared.jsonl", cwd: "/work",
              title: `${destination}: ${query}`, size: 100, modifiedMs: cursor?.modifiedMs ?? 1000,
            }] }),
          });
          if (!hold) respond({ agentInvoked: false });
          frame(owner, { type: "prompt_result", id: command.id, status: "completed", agentInvoked: false });
          return;
        }
        break;
      case "switch_session":
        if (cancelRestores.has(remoteOwners.get(owner) ?? "")) {
          respond({ cancelled: true });
          return;
        }
        restoredPaths.set(owner, String(command.sessionPath ?? `/sessions/${command.sessionId}.jsonl`));
        respond({ cancelled: false });
        return;
      case "get_state":
        if (emptyOwners.has(owner)) {
          respond({ sessionId: `session-${owner}`, messageCount: 0, ...modelSettings.get(owner) });
          return;
        }
        respond({ sessionId: `session-${owner}`, sessionFile: restoredPaths.get(owner) ?? (remoteOwners.has(owner) ? `/sessions/${owner}.jsonl` : `D:/sessions/${owner}.jsonl`), sessionName: `Session ${owner}`, isStreaming: owner === 1, messageCount: 1, ...modelSettings.get(owner) });
        return;
      case "get_messages": respond({ messages: emptyOwners.has(owner) ? [] : [{ role: "user", content: "Existing conversation", timestamp: 1 }] }); return;
      case "get_entries": respond({ entries: [], leafId: null }); return;
      case "get_available_models": respond({ models: [{ provider: "remote", id: remoteOwners.get(owner) }] }); return;
      case "get_available_thinking_levels":
        respond({ levels: ["off", "low", "high"] });
        return;
      case "set_model":
        modelSettings.get(owner)!.model = { provider: String(command.provider), id: String(command.modelId) };
        respond(modelSettings.get(owner)!.model);
        return;
      case "set_thinking_level":
        modelSettings.get(owner)!.thinkingLevel = String(command.level);
        respond();
        return;
      case "get_available_commands":
        respond({ commands: restoredPaths.get(owner)?.endsWith("/commit.jsonl")
          ? [{ name: "commit", description: "Commit this agent's changes", source: "builtin" }] : [] });
        return;
      case "extension_ui_response": return;
    }
    respond({});
  },
}));

// Load after installing the transport mocks; a static import runs too early.
const { useAppStore, routesToAside } = await import("../src/lib/omp/store");
const { OmpClient } = await import("../src/lib/omp/client");

test("switching retains background execution, drafts, dialogs and command ownership", async () => {
  await useAppStore.getState().bootstrap();
  const first = useAppStore.getState();
  const firstOwner = first.startInfo!.generation;
  first.setDraftText("Continue working");
  const prompt = first.prompt();
  first.setDraftText("first draft");
  await first.newSession();
  const second = useAppStore.getState();
  const secondOwner = second.startInfo!.generation;
  expect(second.activeRuntimeId).not.toBe(first.activeRuntimeId);
  expect(second.draftText).toBe("");
  second.setDraftText("second draft");
  expect(stopped).not.toContain(firstOwner);
  const message = { role: "assistant", content: [{ type: "text", text: "background output" }], timestamp: 1 };
  frame(firstOwner, { type: "message_start", messageId: "background", message });
  frame(firstOwner, { type: "extension_ui_request", method: "confirm", id: "same-id", title: "First confirmation" });
  frame(secondOwner, { type: "extension_ui_request", method: "confirm", id: "same-id", title: "Second confirmation" });
  expect(useAppStore.getState().pending).toEqual([]);
  expect(useAppStore.getState().dialogs[0].title).toBe("Second confirmation");
  expect(useAppStore.getState().openSessions.find((entry) => entry.id === first.activeRuntimeId)).toMatchObject({ busy: true, dialogs: 1 });
  const selected = useAppStore.getState();
  const updated = { ...message, content: [{ type: "text", text: "background output continued" }] };
  frame(firstOwner, { type: "message_update", messageId: "background", message: updated });
  expect(useAppStore.getState()).toBe(selected);
  await second.switchSession("D:\\sessions\\1.jsonl");
  expect(useAppStore.getState().startInfo?.generation).toBe(firstOwner);
  expect(useAppStore.getState().activeRuntimeId).toBe(first.activeRuntimeId);
  expect(useAppStore.getState().pending[0].message).toEqual(updated);
  const sidebar = useAppStore.getState().openSessions;
  frame(firstOwner, { type: "message_update", messageId: "background", message });
  expect(useAppStore.getState().pending[0].message).toEqual(message);
  expect(useAppStore.getState().openSessions).toBe(sidebar);
  expect(useAppStore.getState().draftText).toBe("first draft");
  expect(useAppStore.getState().dialogs[0].title).toBe("First confirmation");
  await useAppStore.getState().answerDialog("same-id", { confirmed: true });
  expect(commands.at(-1)).toMatchObject({ generation: firstOwner, command: { type: "extension_ui_response", id: "same-id" } });
  useAppStore.getState().selectRuntime(second.activeRuntimeId);
  expect(useAppStore.getState().dialogs[0].title).toBe("Second confirmation");
  expect(useAppStore.getState().draftText).toBe("second draft");
  acknowledgePrompt!();
  await prompt;
  expect(useAppStore.getState().activeRuntimeId).toBe(second.activeRuntimeId);
  await second.disconnect();
  expect(stopped).toContain(secondOwner);
  expect(stopped).not.toContain(firstOwner);
  useAppStore.getState().selectRuntime(first.activeRuntimeId);
  expect(useAppStore.getState().status).toBe("ready");
  expect(useAppStore.getState().busy).toBe(true);
  await useAppStore.getState().disconnect();
});

test.each([
  ["\\\\?\\D:\\sessions\\saved.jsonl", "d:/sessions/saved.jsonl"],
  ["\\\\?\\UNC\\Server\\Share\\saved.jsonl", "//server/share/saved.jsonl"],
])("reopening %s reuses one runtime during and after restore", async (verbatim, listed) => {
  const get = useAppStore.getState;
  const original = get().activeRuntimeId;
  const previous = get().openSessions.length;
  const commandStart = commands.length;

  const restoring = get().switchSession(verbatim, "D:/project");
  const selected = get().activeRuntimeId;
  await Promise.all([restoring, get().switchSession(listed, "D:/project")]);
  expect(get().activeRuntimeId).toBe(selected);
  expect(get().session?.sessionFile).toBe(verbatim);

  get().setDraftText("Keep this draft when reopening");
  get().selectRuntime(original);
  await get().switchSession(listed, "D:/project");
  expect(get().activeRuntimeId).toBe(selected);
  expect(get().draftText).toBe("Keep this draft when reopening");
  expect(get().openSessions).toHaveLength(previous + 1);
  expect(commands.slice(commandStart).filter(({ command }) => command.type === "switch_session"))
    .toHaveLength(1);
  await get().disconnect();
});

test("image drops finish in the originating draft and can be sent without text", async () => {
  const get = useAppStore.getState;
  const original = get().activeRuntimeId;
  await get().switchSession("D:/sessions/drop.jsonl", "D:/project");
  const origin = get();
  const image = { mimeType: "image/png", data: "AQID" };
  const missing = "D:\\test files\\bad`image.png";
  try {
    const loading = origin.readDroppedImages(["D:\\image.png", missing]);
    origin.setDraftText("Existing draft");
    const before = commands.length;
    const blocked = origin.prompt();
    expect(commands).toHaveLength(before);
    await blocked;
    get().selectRuntime(original);
    const otherDraft = get().draftText;
    finishImageDrop!([image, null]);
    await loading;
    expect(get().draftText).toBe(otherDraft);
    expect(get().draftImages).toEqual([]);

    get().selectRuntime(origin.activeRuntimeId);
    expect(get().draftText).toBe("Existing draft ``D:\\test files\\bad`image.png``");
    expect(get().draftImages).toEqual([{ type: "image", ...image }]);
    origin.setDraftText("");
    const sent = origin.prompt();
    expect(commands.at(-1)).toMatchObject({
      generation: origin.startInfo!.generation,
      command: { type: "prompt", message: "", images: [{ type: "image", ...image }] },
    });
    acknowledgePrompt!();
    await sent;
  } finally {
    await origin.disconnect();
  }
});

test("agent commit uses the originating RPC session and leaves its unsent draft intact", async () => {
  const get = useAppStore.getState;
  const other = get();
  await other.switchSession("D:/sessions/commit.jsonl", "D:/project");
  const origin = get();
  origin.setDraftText("Unsent draft");
  origin.setDraftImages([{ type: "image", mimeType: "image/png", data: "AQID" }]);
  try {
    const commit = origin.prompt(undefined, "/commit");
    expect(commands.at(-1)).toMatchObject({
      generation: origin.startInfo!.generation,
      command: { type: "prompt", message: "/commit" },
    });
    expect(commands.at(-1)?.command.images).toBeUndefined();
    get().selectRuntime(other.activeRuntimeId);
    acknowledgePrompt!();
    await commit;
    expect(get().activeRuntimeId).toBe(other.activeRuntimeId);
    get().selectRuntime(origin.activeRuntimeId);
    expect(get().draftText).toBe("Unsent draft");
    expect(get().draftImages).toHaveLength(1);
  } finally {
    await origin.disconnect();
  }
});

test("an unavailable /commit stays in the draft instead of becoming a model prompt", async () => {
  const get = useAppStore.getState;
  await get().switchSession("D:/sessions/no-commit.jsonl", "D:/project");
  const origin = get();
  try {
    origin.setDraftText("/commit local edits");
    const before = commands.length;
    await origin.prompt();
    expect(commands.slice(before).filter(({ command }) => command.type === "prompt")).toEqual([]);
    expect(get().draftText).toBe("/commit local edits");
    expect(get().notifications.at(-1)?.message).toContain("unavailable");
  } finally {
    await origin.disconnect();
  }
});

test("global selections reach idle, settling, new, and restored runtimes without restarting them", async () => {
  const get = useAppStore.getState;
  await get().switchSession("D:/sessions/defaults-first.jsonl", "D:/project");
  const first = get();
  const firstOwner = first.startInfo!.generation;
  frame(firstOwner, { type: "agent_start" });
  await first.newSession();
  const second = get();
  try {
    expect(await second.setModel("test", "chosen")).toBe(true);
    await second.setThinkingLevel("high");
    const expected = { model: { provider: "test", id: "chosen" }, thinkingLevel: "high" };
    expect(get().session).toMatchObject(expected);
    expect(modelSettings.get(firstOwner)).toEqual({ model: { provider: "test", id: "original" }, thinkingLevel: "low" });
    expect(stopped).not.toContain(firstOwner);

    get().selectRuntime(first.activeRuntimeId);
    const { promise: updated, resolve } = Promise.withResolvers<void>();
    const unsubscribe = useAppStore.subscribe(({ session }) => {
      if (session?.model?.id === "chosen" && session.thinkingLevel === "high") {
        unsubscribe();
        resolve();
      }
    });
    frame(firstOwner, { type: "session_settled" });
    await updated;
    expect(get().session).toMatchObject(expected);
    expect(get().startInfo?.generation).toBe(firstOwner);

    await get().newSession();
    expect(get().session).toMatchObject(expected);
    await get().disconnect();
    await get().switchSession("D:/sessions/defaults-restored.jsonl", "D:/project");
    expect(get().session).toMatchObject(expected);
    await get().restart();
    expect(get().session).toMatchObject(expected);
    expect(JSON.parse(storage.get("ompd:prefs")!).modelDefaults).toEqual({ model: expected.model, thinking: "high" });
  } finally {
    await get().disconnect();
    await first.disconnect();
    await second.disconnect();
  }
});

test("SSH hosts isolate identical paths, resume remotely and never inherit local model defaults", async () => {
  const get = useAppStore.getState;
  const local = get();
  const localCwd = storage.get("ompd:lastCwd");
  const prefs = storage.get("ompd:prefs");
  const cwd = "/srv/shared";
  const path = "/sessions/shared.jsonl";
  try {
    await get().openRemote({ destination: "alpha" }, cwd);
    await get().switchSession(path);
    const alpha = get();
    expect(alpha.session?.sessionFile).toBe(path);
    expect(alpha.models).toEqual([{ provider: "remote", id: "alpha" }]);
    expect(alpha.session?.model?.id).toBe("original");
    expect(await alpha.setModel("remote", "alpha")).toBe(true);
    expect(storage.get("ompd:prefs")).toBe(prefs);

    await get().openRemote({ destination: "beta" }, cwd);
    await get().switchSession("shared");
    const beta = get();
    expect(beta.session?.sessionFile).toBe(path);
    expect(beta.activeRuntimeId).not.toBe(alpha.activeRuntimeId);
    expect(launches.at(-1)).toEqual({ cwd, remote: { destination: "beta" } });
    expect(storage.get("ompd:lastCwd")).toBe(localCwd);
    expect(JSON.parse(storage.get("ompd:lastRemote")!)).toEqual({ cwd, remote: { destination: "beta" }, path });

    await beta.restart();
    expect(get().session?.sessionFile).toBe(path);
    expect(get().startInfo?.generation).not.toBe(beta.startInfo?.generation);
    expect(stopped).toContain(beta.startInfo!.generation);
    expect(stopped).not.toContain(alpha.startInfo!.generation);
    get().selectRuntime(alpha.activeRuntimeId);
    expect(get().startInfo?.generation).toBe(alpha.startInfo?.generation);
    expect(get().session?.model?.id).toBe("alpha");
  } finally {
    for (const entry of get().openSessions.filter((session) => session.remote)) {
      get().selectRuntime(entry.id);
      await get().disconnect();
    }
    get().selectRuntime(local.activeRuntimeId);
  }
  expect(get().remote).toBeUndefined();
  expect(storage.get("ompd:lastRemote")).toBeUndefined();
});

for (const inFlight of [false, true]) {
  test(`New Session adopts a ${inFlight ? "starting" : "ready"} SSH runtime without reconnecting`, async () => {
    const get = useAppStore.getState;
    const original = get().activeRuntimeId;
    const destination = `warm-${inFlight}`;
    const entered = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    let first = true;
    heldStarts.set(destination, async (owner) => {
      if (first) { first = false; return; }
      emptyOwners.add(owner);
      entered.resolve(owner);
      await release.promise;
    });
    try {
      await get().openRemote({ destination }, "/work");
      const current = get();
      const spare = await entered.promise;
      if (!inFlight) {
        release.resolve();
        // All mock RPCs resolve in microtasks; drain them before clicking.
        const drained = Promise.withResolvers<void>();
        setImmediate(drained.resolve);
        await drained.promise;
      }
      expect(get().openSessions.filter((entry) => entry.remote?.destination === destination)).toHaveLength(1);
      const opening = current.newSession();
      expect(get().status).toBe(inFlight ? "starting" : "ready");
      release.resolve();
      await opening;
      expect(get().startInfo?.generation).toBe(spare);
      expect(get().messages).toEqual([]);
      expect(get().hydrating).toBe(false);
      get().setDraftText("First message");
      await get().newSession();
      expect(launches.filter((launch) => launch.remote?.destination === destination)).toHaveLength(2);
      const id = get().activeRuntimeId;
      expect(get().openSessions.some((entry) => entry.id === id)).toBe(false);
      const sentAt = Date.now() + 60_000;
      const clock = spyOn(Date, "now").mockReturnValue(sentAt);
      try {
        frame(current.startInfo!.generation, { type: "message_start", messageId: "older",
          message: { role: "assistant", content: "Still running", timestamp: sentAt } });
        clock.mockReturnValue(sentAt + 1);
        const sending = get().prompt();
        expect(get().openSessions.find((entry) => entry.id === id)?.modifiedMs).toBe(sentAt + 1);
        acknowledgePrompt!();
        await sending;
      } finally {
        clock.mockRestore();
      }
      get().selectRuntime(current.activeRuntimeId);
      expect(get().messages[0]?.content).toBe("Existing conversation");
      expect(stopped).not.toContain(current.startInfo!.generation);
    } finally {
      release.resolve();
      heldStarts.delete(destination);
      for (const entry of get().openSessions.filter((session) => session.remote?.destination === destination)) {
        get().selectRuntime(entry.id);
        await get().disconnect();
      }
      get().selectRuntime(original);
    }
  });
}

test("simultaneous SSH starts replay early events only for the returned generation", async () => {
  const alpha = new OmpClient();
  const beta = new OmpClient();
  const events = (client: InstanceType<typeof OmpClient>) => {
    const seen: string[] = [];
    client.on((event) => {
      if (event.type === "stderr") seen.push(event.line);
    });
    return seen;
  };
  const alphaEvents = events(alpha);
  const betaEvents = events(beta);
  const hold = (destination: string) => {
    const entered = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    heldStarts.set(destination, (owner) => {
      entered.resolve(owner);
      return release.promise;
    });
    return { entered, release };
  };
  const first = hold("held-alpha");
  const second = hold("held-beta");
  try {
    const startingAlpha = alpha.start(1, { cwd: "/work", remote: { destination: "held-alpha" } });
    const startingBeta = beta.start(1, { cwd: "/work", remote: { destination: "held-beta" } });
    const [a, b] = await Promise.all([first.entered.promise, second.entered.promise]);
    emit("omp://stderr", { generation: b, line: "beta early" });
    emit("omp://stderr", { generation: a, line: "alpha early" });
    second.release.resolve();
    await startingBeta;
    emit("omp://stderr", { generation: b, line: "beta running" });
    first.release.resolve();
    await startingAlpha;
    await beta.stop();
    emit("omp://stderr", { generation: b, line: "beta stopped" });
    emit("omp://stderr", { generation: a, line: "alpha running" });
    expect(alphaEvents).toEqual(["alpha early", "alpha running"]);
    expect(betaEvents).toEqual(["beta early", "beta running"]);
  } finally {
    first.release.resolve();
    second.release.resolve();
    heldStarts.clear();
    await Promise.all([alpha.dispose(), beta.dispose()]);
  }
});

test("mid-run asides share a topic, isolate steering, and hand unfinished questions to the agent or editor", async () => {
  const get = useAppStore.getState;
  const original = get().activeRuntimeId;
  expect(routesToAside({ ...get(), busy: true, steeringTarget: "aside", draftText: "Check status", draftImages: [] })).toBe(true);
  expect(routesToAside({ ...get(), busy: true, steeringTarget: "aside", draftText: "!echo local", draftImages: [] })).toBe(false);
  expect(routesToAside({ ...get(), busy: true, steeringTarget: "steer", draftText: "Check status", draftImages: [] })).toBe(false);
  await get().openRemote({ destination: "aside-test" }, "/work");
  const runtime = get();
  const owner = runtime.startInfo!.generation;
  const send = (value: Record<string, unknown>) => frame(owner, value);
  const ask = async (text: string) => {
    get().setDraftText(text);
    await get().prompt();
  };
  try {
    send({ type: "extension_ui_request", method: "setStatus", statusKey: "ompd:steering-target", statusText: "aside" });
    send({ type: "agent_start" });
    await ask("进度？");
    expect(commands.at(-1)?.command).toMatchObject({ type: "btw", question: "进度？", inject: true });
    const record = { id: "side", question: "进度？", answer: "", status: "running" };
    send({ type: "btw_record", record });
    send({ type: "btw_delta", recordId: "side", delta: "正在检查" });
    expect(get().btwRecords[0].answer).toBe("正在检查");
    get().toggleAside();
    expect(get().aside?.folded).toBe(true);
    await ask("也跑测试");
    expect(get().aside?.queued).toBe(1);
    const complete = { ...record, answer: "正在检查", status: "complete" };
    send({ type: "btw_record", record: complete });
    expect(commands.at(-1)?.command).toMatchObject({ type: "btw", recordId: "side", question: "也跑测试" });
    const next = { question: "也跑测试", status: "running", answer: "" };
    send({ type: "btw_record", record: { ...complete, followUps: [next] } });
    expect(get().aside).toMatchObject({ turn: 1, folded: false });
    get().selectRuntime(original);
    await get().newSession();
    const result = { type: "btw_record", inject: "rewritten", record: { ...complete, followUps: [{ ...next, status: "complete" }] } };
    send(result);
    send(result);
    expect(commands.filter((entry) => entry.generation === owner && entry.command.type === "steer")
      .map((entry) => entry.command.message)).toEqual(["也跑测试"]);
    expect(get().aside).toBeUndefined();
    get().selectRuntime(runtime.activeRuntimeId);
    if (get().aside?.delivery === "sending") {
      const { promise, resolve } = Promise.withResolvers<void>();
      const unsubscribe = useAppStore.subscribe((state) => {
        if (state.aside?.delivery !== "sending") resolve();
      });
      await promise;
      unsubscribe();
    }
    expect(get().aside?.delivery).toBe("sent");
    send({ type: "agent_end", isTerminal: false });
    await ask("还要多久？");
    send({ type: "btw_record", record: { ...complete, followUps: [{ ...next, question: "还要多久？" }] } });
    get().setDraftText("保留草稿");
    const steered = Promise.withResolvers<void>();
    onCommand = (entry) => {
      if (entry.generation === owner && entry.command.type === "steer" && entry.command.message === "还要多久？") {
        onCommand = undefined;
        steered.resolve();
      }
    };
    send({ type: "agent_end" });
    await steered.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(get().draftText).toBe("保留草稿");
    expect(commands.some((entry) => entry.generation === owner && entry.command.type === "btw_cancel")).toBe(true);
    expect(get().aside?.delivery).toBe("sent");

    send({ type: "agent_start" });
    await ask("停止前的问题");
    send({ type: "btw_record", record: { ...complete, followUps: [{ ...next, question: "停止前的问题" }] } });
    get().setDraftText("再次草稿");
    await get().abort();
    expect(get().draftText).toBe("停止前的问题\n\n再次草稿");
    expect(get().aside?.delivery).toBe("returned");
    expect(commands.some((entry) => entry.generation === owner && entry.command.type === "abort_and_restore_queue")).toBe(true);
  } finally {
    onCommand = undefined;
    await runtime.disconnect();
    get().selectRuntime(original);
  }
});

test("returning to an open SSH workspace reuses its runtime and restores its saved session", async () => {
  const get = useAppStore.getState;
  const original = get().activeRuntimeId;
  const destination = "reuse-workspace";
  try {
    await get().openRemote({ destination }, "/work");
    const first = get();
    await first.switchSession("/sessions/first.jsonl");
    const sessionRuntime = get();
    const sessionOwner = sessionRuntime.startInfo!.generation;
    expect(get().session?.sessionFile).toBe("/sessions/first.jsonl");
    const launchesBefore = launches.length;

    get().selectRuntime(original);
    expect(get().activeRuntimeId).toBe(original);
    await get().openRemote({ destination }, "/work");

    expect(launches).toHaveLength(launchesBefore);
    expect(get().activeRuntimeId).toBe(sessionRuntime.activeRuntimeId);
    expect(get().startInfo?.generation).toBe(sessionOwner);
    expect(get().session?.sessionFile).toBe("/sessions/first.jsonl");
    expect(get().session?.sessionName).toBe(`Session ${sessionOwner}`);
  } finally {
    for (const entry of get().openSessions.filter((session) => session.remote?.destination === destination)) {
      get().selectRuntime(entry.id);
      await get().disconnect();
    }
    get().selectRuntime(original);
  }
});

test("an unavailable saved session falls back to a fresh conversation with a notice", async () => {
  const get = useAppStore.getState;
  const original = get().activeRuntimeId;
  const destination = "stale-session";
  cancelRestores.add(destination);
  try {
    await get().openRemote({ destination }, "/work", "/sessions/missing.jsonl");
    const state = get();
    expect(state.status).toBe("ready");
    expect(state.session?.sessionFile).toBe(`/sessions/${state.startInfo!.generation}.jsonl`);
    expect(state.notices.some((notice) => notice.message.includes("previous session is unavailable"))).toBe(true);
  } finally {
    cancelRestores.delete(destination);
    for (const entry of get().openSessions.filter((session) => session.remote?.destination === destination)) {
      get().selectRuntime(entry.id);
      await get().disconnect();
    }
    get().selectRuntime(original);
  }
});

test("SSH history replies follow their originating runtime when another host is selected", async () => {
  const get = useAppStore.getState;
  const original = get().activeRuntimeId;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await get().openRemote({ destination: "history-alpha" }, "/work");
  const alpha = get();
  holdHistory = () => { entered.resolve(); return release.promise; };
  try {
    const query = "Build + 部署";
    const pending = alpha.listRemoteSessions(query, { path: "/sessions/older.jsonl", modifiedMs: 70 });
    await entered.promise;
    holdHistory = undefined;
    await get().openRemote({ destination: "history-beta" }, "/work");
    const beta = get();
    try {
      expect((await beta.listRemoteSessions(query)).sessions[0]).toMatchObject({ title: `history-beta: ${query}`, modifiedMs: 1000 });
      await expect(beta.listRemoteSessions("malformed")).rejects.toThrow("invalid session history");
      await expect(beta.listRemoteSessions("missing")).rejects.toThrow("did not return session history");
      release.resolve();
      expect((await pending).sessions[0]).toMatchObject({ title: `history-alpha: ${query}`, modifiedMs: 70 });
      expect(get().activeRuntimeId).toBe(beta.activeRuntimeId);
    } finally {
      await beta.disconnect();
    }
  } finally {
    holdHistory = undefined;
    release.resolve();
    get().selectRuntime(alpha.activeRuntimeId);
    await alpha.disconnect();
    get().selectRuntime(original);
  }
});
