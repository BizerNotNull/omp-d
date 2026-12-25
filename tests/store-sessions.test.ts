import { beforeEach, expect, mock, test } from "bun:test";
import { localExecutionPrefix, parseLocalExecution, pythonSourceFromShellCommand } from "../src/lib/omp/local-execution";
import type { AgentMessage, ImageContent, RpcCommand, SessionEntries, SessionListing, SessionTree, StartOptions } from "../src/lib/omp/types";

const emptyEntries: SessionEntries = { entries: [], leafId: null };
const defaultSend = async (command: RpcCommand) => command.type === "get_entries" ? { data: emptyEntries } : {};
let send: (command: RpcCommand) => Promise<{ data?: unknown }> = defaultSend;
let start: (options: StartOptions) => Promise<void> = async () => {};
let listSessions: (cwd: string) => SessionListing | Promise<SessionListing>;
let generation = 0;
let supportsBashExcludeFromContext: boolean | undefined;
mock.module("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: async (command: string, args: { cwd: string }) => {
    if (command === "attach_frontend") return 1;
    if (command === "list_sessions") return listSessions(args.cwd);
    if (command === "model_roles") return {};
    if (command === "git_status") return null;
    if (command === "model_catalog") return [];
    throw new Error(`Unexpected invoke: ${command}`);
  },
}));
mock.module("../src/lib/omp/client", () => ({
  RpcFailure: class extends Error {},
  OmpClient: class {
    generation = 0;
    get ready() { return { supportsBashExcludeFromContext }; }
    async start(_owner: number, options: StartOptions) {
      await start(options);
      this.generation = ++generation;
      return { cwd: options.cwd, generation: this.generation, pid: this.generation, program: "omp", args: [] };
    }
    send(command: RpcCommand) { return send(command); }
    on() {}
    async stop() {}
    async dispose() {}
  },
}));
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
});
Object.assign(globalThis, { document: { title: "" }, window: { setTimeout: () => 0, clearTimeout: () => {} } });
// Import after installing transport mocks and globals required at module initialization.
const { useAppStore: store } = await import("../src/lib/omp/store");
const { useSessionNavigation: navigation, clearSessionListingCache } = await import("../src/lib/omp/navigation");
const oldListing: SessionListing = {
  repositoryCwd: "A",
  directories: [{ cwd: "A", isWorktree: false }],
  sessions: [{ path: "A/old.jsonl", sessionId: "old", cwd: "A", title: "Old folder", modifiedMs: 1, size: 1 }],
};
const newListing: SessionListing = {
  repositoryCwd: "B",
  directories: [{ cwd: "B", isWorktree: false }],
  sessions: [{ path: "B/new.jsonl", sessionId: "new", cwd: "B", title: "New folder", modifiedMs: 1, size: 1 }],
};

beforeEach(async () => {
  send = defaultSend;
  start = async () => {};
  supportsBashExcludeFromContext = true;
  listSessions = (cwd) => cwd === "B" ? newListing : oldListing;
  store.getState().selectRuntime(store.getInitialState().activeRuntimeId);
  await store.getState().disconnect();
  navigation.setState({ ...navigation.getInitialState(), repositoryCwd: "A", sessionListing: oldListing }, true);
  clearSessionListingCache();
  for (const toast of store.getState().notifications) store.getState().dismissToast(toast.id);
  store.getState().setDraftText("");
  store.getState().setDraftImages([]);
  await store.getState().connect("A");
  await navigation.getState().refresh();
});

async function titleSession(messageCount = 0, name?: string) {
  const session = { sessionId: "titles", sessionFile: "A/titles.jsonl", messageCount, sessionName: name, isStreaming: false };
  const commands: RpcCommand[] = [];
  const messages: AgentMessage[] = [];
  send = async (command) => {
    commands.push(command);
    if (command.type === "get_state") return { data: { ...session } };
    if (command.type === "get_messages") return { data: { messages } };
    if (command.type === "get_available_commands") return { data: { commands: [{ name: "rename", source: "builtin" }] } };
    if (command.type === "set_session_name") session.sessionName = String(command.name);
    return defaultSend(command);
  };
  await store.getState().refreshAll();
  async function submit(text: string) {
    store.getState().setDraftText(text);
    await store.getState().prompt();
    const id = commands.findLast((command) => command.message === text)?.id;
    expect(id).toBeDefined();
    messages.push({ role: "user", content: text, timestamp: ++session.messageCount });
    return id;
  }
  async function finish(id: string | undefined, status = "completed") {
    store.getState().applyFrame({ type: "prompt_result", id, status, agentInvoked: true, sessionSettled: true });
    store.getState().applyFrame({ type: "session_settled" });
    await store.getState().refreshAll();
  }
  return { session, commands, submit, finish, requests: () => commands.filter((command) => command.message === "/rename") };
}

test("a preview is replaced by the owning session's background title, without saving the prompt", async () => {
  const { session, submit, finish, commands, requests } = await titleSession();
  const id = await submit("Look into this\nThe parser hangs");
  expect(document.title).toBe("Look into this — omp-d");
  expect(commands.some((command) => command.type === "set_session_name")).toBe(false);
  expect(requests()).toHaveLength(0);
  await finish(id);
  expect(requests()).toHaveLength(1);
  session.sessionName = "Diagnose parser hang";
  const before = commands.length;
  store.getState().applyFrame({ type: "session_info_update", sessionId: "other", title: session.sessionName });
  expect(commands).toHaveLength(before);
  expect(document.title).toBe("Look into this — omp-d");
  const updated = Promise.withResolvers<void>();
  const unsubscribe = store.subscribe((state) => {
    if (state.session?.sessionName === session.sessionName) updated.resolve();
  });
  store.getState().applyFrame({ type: "session_info_update", sessionId: session.sessionId, title: session.sessionName });
  await updated.promise;
  unsubscribe();
  expect(document.title).toBe("Diagnose parser hang — omp-d");
  await finish(await submit("Next question"));
  expect(requests()).toHaveLength(1);
});

test("manual names and historical sessions are never automatically replaced", async () => {
  const current = await titleSession();
  const id = await current.submit("Fix the parser");
  await store.getState().renameSession("Keep this name");
  await current.finish(id);
  expect(current.requests()).toHaveLength(0);
  expect(document.title).toBe("Keep this name — omp-d");
  const old = await titleSession(5, "Historical");
  await old.finish(await old.submit("Continue"));
  expect(old.requests()).toHaveLength(0);
  await store.getState().regenerateTitle(store.getState().activeRuntimeId, old.session.sessionFile, "A");
  expect(old.requests()).toHaveLength(1);
});

test("an uninformative first turn can retry once; aborted turns do not trigger titles", async () => {
  const { submit, finish, requests } = await titleSession();
  await finish(await submit("Hi"));
  const unavailable = { type: "command_output", text: "Could not generate a session title. Use /rename <title> to set one." };
  store.getState().applyFrame(unavailable);
  await finish(await submit("Diagnose a parser hang"));
  expect(requests()).toHaveLength(2);
  store.getState().applyFrame(unavailable);
  await finish(await submit("Continue"));
  expect(requests()).toHaveLength(2);
  const aborted = await titleSession();
  await aborted.finish(await aborted.submit("Cancel this"), "aborted");
  expect(aborted.requests()).toHaveLength(0);
});

function holdStartup() {
  const started = Promise.withResolvers<StartOptions>();
  const finish = Promise.withResolvers<void>();
  start = (options) => {
    started.resolve(options);
    return finish.promise;
  };
  return { started: started.promise, ...finish };
}

test("switching clears old sessions during startup and ignores an old folder response", async () => {
  const oldPage = Promise.withResolvers<SessionListing>();
  const newPage = Promise.withResolvers<SessionListing>();
  listSessions = (cwd) => cwd === "B" ? newPage.promise : oldPage.promise;
  const startup = holdStartup();
  const oldLoad = store.getState().loadSessions();
  const connecting = store.getState().connect("B");
  expect(store.getState()).toMatchObject({ cwd: "B", sessionListing: undefined, sessionsLoading: true });
  oldPage.resolve(oldListing);
  await oldLoad;
  expect(store.getState()).toMatchObject({ sessionListing: undefined, sessionsLoading: true });

  expect((await startup.started).cwd).toBe("B");
  newPage.resolve(newListing);
  startup.resolve();
  await connecting;
  await navigation.getState().refresh();
  expect(store.getState()).toMatchObject({ sessionListing: newListing, sessionsLoading: false });
});

test("an obsolete folder failure cannot clear loading or show a warning", async () => {
  const oldPage = Promise.withResolvers<SessionListing>();
  const newPage = Promise.withResolvers<SessionListing>();
  listSessions = (cwd) => cwd === "B" ? newPage.promise : oldPage.promise;
  const startup = holdStartup();
  const oldLoad = store.getState().loadSessions();
  const connecting = store.getState().connect("B");
  oldPage.reject(new Error("Old folder failed"));
  await oldLoad;
  expect(store.getState()).toMatchObject({ sessionListing: undefined, sessionsLoading: true });
  expect(navigation.getState().error).toBeUndefined();
  await startup.started;
  startup.reject(new Error("Agent failed"));
  await connecting;
  expect(store.getState()).toMatchObject({ status: "error", error: "Agent failed" });
  newPage.resolve(newListing);
  await navigation.getState().refresh();
});

test("the latest list request wins even when older requests finish last", async () => {
  const oldPage = Promise.withResolvers<SessionListing>();
  const currentListing = { ...oldListing, sessions: [] };
  listSessions = () => oldPage.promise;
  const older = store.getState().loadSessions();
  listSessions = () => currentListing;
  await store.getState().loadSessions();
  oldPage.resolve(oldListing);
  await older;
  expect(store.getState()).toMatchObject({ sessionListing: currentListing, sessionsLoading: false });
});

test("a current list failure ends loading and reports the failure", async () => {
  listSessions = async () => { throw new Error("Access denied"); };
  await store.getState().loadSessions();
  expect(store.getState().sessionsLoading).toBe(false);
  expect(navigation.getState().error).toBe("Access denied");
});

test("selecting a worktree session starts its workspace before reopening the session", async () => {
  const targetPath = newListing.sessions[0].path;
  const listing: SessionListing = {
    ...oldListing,
    directories: [...oldListing.directories, { cwd: "B", isWorktree: true }],
    sessions: [...oldListing.sessions, ...newListing.sessions],
  };
  listSessions = () => listing;
  navigation.setState({ sessionListing: listing });
  const startup = holdStartup();
  const switches: { cwd: string | undefined; path: unknown }[] = [];
  send = async (command) => {
    if (command.type === "switch_session") switches.push({ cwd: store.getState().cwd, path: command.sessionPath });
    return defaultSend(command);
  };
  const switching = store.getState().switchSession(targetPath);
  expect((await startup.started).cwd).toBe("B");
  expect(switches).toEqual([]);
  startup.resolve();
  await switching;
  expect(switches).toEqual([{ cwd: "B", path: targetPath }]);
  expect(store.getState().sessionListing?.repositoryCwd).toBe("A");
});

test("local command completion reconciles cwd even when the session file is unchanged", async () => {
  const messages: AgentMessage[] = [
    { role: "user", content: [{ type: "text", text: "keep this conversation" }], timestamp: 1 },
  ];
  const session = { sessionFile: "A/old.jsonl", sessionId: "same-session", isStreaming: false };
  const startupGeneration = store.getState().startInfo?.generation;
  let runtimeCwd = "A";
  send = async (command) => {
    if (command.type === "get_state") return { data: session };
    if (command.type === "get_messages") return { data: { messages } };
    if (command.type === "prompt" && command.message === "/ompd-workspace") {
      store.getState().applyFrame({
        type: "extension_ui_request", method: "setStatus",
        statusKey: "ompd:workspace", statusText: runtimeCwd,
      });
      store.getState().applyFrame({
        type: "prompt_result", id: command.id, agentInvoked: false,
        status: "completed", sessionSettled: true,
      });
    }
    return defaultSend(command);
  };
  await store.getState().refreshAll();
  runtimeCwd = "B";
  store.getState().applyFrame({
    type: "prompt_result", id: "user-wt", agentInvoked: false,
    status: "completed", sessionSettled: true,
  });
  await store.getState().refreshAll();
  expect(store.getState().cwd).toBe("B");
  expect(store.getState().session?.sessionId).toBe("same-session");
  expect(store.getState().messages).toEqual(messages);
  expect(store.getState().startInfo?.generation).toBe(startupGeneration);
  await navigation.getState().refresh();
});

test("an internal workspace query completion cannot stop an active agent turn", () => {
  let listRequests = 0;
  listSessions = () => { listRequests++; return oldListing; };
  store.getState().applyFrame({ type: "agent_start" });
  store.getState().applyFrame({
    type: "prompt_result", id: "ompd-workspace-123", agentInvoked: false,
    status: "completed", sessionSettled: true,
  });
  expect(store.getState().busy).toBe(true);
  expect(listRequests).toBe(0);
});

test("slash command errors are visible without changing the current workspace", () => {
  const output = "Worktree creation failed: Branch 'test' already exists; pick another name.";
  const message = `Error: ${output}`;
  store.getState().applyFrame({ type: "command_output", text: output });
  expect(store.getState().notifications).toMatchObject([{ kind: "error", message }]);
  expect(store.getState().notices).toMatchObject([{ kind: "error", message }]);
  expect(store.getState().cwd).toBe("A");
  expect(store.getState().sessionListing).toEqual(oldListing);
});

test("informational command output is retained without an error notification", () => {
  store.getState().applyFrame({ type: "command_output", text: "Moved to worktree B on branch feature." });
  expect(store.getState().notifications).toEqual([]);
  expect(store.getState().notices).toMatchObject([{ kind: "info", message: "Moved to worktree B on branch feature." }]);
});

function forkState(other?: AgentMessage) {
  const image: ImageContent = { type: "image", mimeType: "image/png", data: "attachment" };
  const original: AgentMessage = { role: "user", content: [{ type: "text", text: "original" }, image], timestamp: 1 };
  const answer: AgentMessage = { role: "assistant", content: [{ type: "text", text: "original answer" }], timestamp: 2 };
  const tree: SessionTree = {
    tree: [{
      entry: { type: "message", id: "user", parentId: null, timestamp: "2026-01-01T00:00:01Z", message: original },
      children: [{
        entry: { type: "message", id: "answer", parentId: "user", timestamp: "2026-01-01T00:00:02Z", message: answer },
        children: [],
      }],
    }],
    leafId: "answer",
  };
  if (other) {
    tree.tree.push({
      entry: { type: "message", id: "other", parentId: null, timestamp: "2026-01-01T00:00:03Z", message: other },
      children: [],
    });
    tree.leafId = "other";
  }
  async function hydrate() {
    send = async (command) => {
      if (command.type === "get_entries") return { data: entryResponse(tree) };
      if (command.type === "get_messages") return { data: { messages: other ? [other] : [original, answer] } };
      return defaultSend(command);
    };
    await store.getState().refreshAll();
  }
  return { original, answer, image, tree, hydrate };
}

function entryResponse(tree: SessionTree) {
  return { entries: tree.tree.flatMap((node) => [node.entry, ...node.children.map((child) => child.entry)]), leafId: tree.leafId };
}

test("a cancelled fork preserves the current conversation and never submits the edit", async () => {
  const { original, answer, hydrate } = forkState();
  await hydrate();
  send = async (command) => {
    if (command.type !== "navigate_tree") throw new Error("Cancelled navigation must not submit");
    return { data: { cancelled: true } };
  };
  expect(await store.getState().forkMessage("user", "edited")).toBe(false);
  expect(store.getState()).toMatchObject({ messages: [original, answer], branching: false, busy: false });
  expect(store.getState().notifications).toMatchObject([{ kind: "warning", message: "Conversation branch change was cancelled." }]);
});

test("fork navigation locks submissions and preserves attachments on the new branch", async () => {
  const { image, tree, hydrate } = forkState();
  await hydrate();
  const navigation = Promise.withResolvers<{ data: { cancelled: boolean } }>();
  const edited: AgentMessage = { role: "user", content: [{ type: "text", text: "edited" }, image], timestamp: 3 };
  tree.tree.push({
    entry: { type: "message", id: "edited", parentId: null, timestamp: "2026-01-01T00:00:03Z", message: edited },
    children: [],
  });
  let submitted: RpcCommand | undefined;
  send = async (command) => {
    if (command.type === "navigate_tree") return navigation.promise;
    if (command.type === "prompt") {
      submitted = command;
      tree.leafId = "edited";
      return { data: { agentInvoked: false } };
    }
    if (command.type === "get_messages") return { data: { messages: [edited] } };
    if (command.type === "get_entries") return { data: entryResponse(tree) };
    return {};
  };
  const fork = store.getState().forkMessage("user", "edited");
  expect(store.getState().branching).toBe(true);
  store.getState().setDraftText("unrelated");
  await store.getState().prompt();
  expect(await store.getState().switchBranch("answer")).toBe(false);
  expect(submitted).toBeUndefined();
  navigation.resolve({ data: { cancelled: false } });
  expect(await fork).toBe(true);
  expect(submitted).toMatchObject({ type: "prompt", message: "edited", images: [image] });
  expect(store.getState()).toMatchObject({ branching: false, messages: [edited] });
  expect(store.getState().messageBranches[0]).toMatchObject({ entryId: "edited", index: 1 });
});

test("failed fork submission restores an editable draft with its attachments", async () => {
  const { tree, image, hydrate } = forkState();
  await hydrate();
  send = async (command) => {
    if (command.type === "navigate_tree") return { data: { cancelled: false } };
    if (command.type === "prompt") throw new Error("Provider unavailable");
    if (command.type === "get_messages") return { data: { messages: [] } };
    if (command.type === "get_entries") return { data: entryResponse({ ...tree, leafId: null }) };
    return {};
  };
  expect(await store.getState().forkMessage("user", "retry this")).toBe(false);
  expect(store.getState()).toMatchObject({
    branching: false, busy: false, messages: [], draftText: "retry this", draftImages: [image],
  });
  expect(store.getState().notifications).toMatchObject([{ kind: "error", message: "Conversation branch failed: Provider unavailable" }]);
});

test("branch switching restores a saved tail without submitting another prompt", async () => {
  const other: AgentMessage = { role: "user", content: "other", timestamp: 3 };
  const { tree, original, answer, hydrate } = forkState(other);
  await hydrate();
  tree.leafId = "answer";
  send = async (command) => {
    if (command.type === "prompt") throw new Error("Switching must not regenerate");
    if (command.type === "navigate_tree") return { data: { cancelled: false } };
    if (command.type === "get_messages") return { data: { messages: [original, answer] } };
    if (command.type === "get_entries") return { data: entryResponse(tree) };
    return {};
  };
  expect(await store.getState().switchBranch("answer")).toBe(true);
  expect(store.getState()).toMatchObject({ messages: [original, answer], branching: false });
  expect(store.getState().messageBranches[0]?.entryId).toBe("user");
});

test("delayed branch metadata never blocks transcript hydration or ordinary prompts", async () => {
  const { tree, original, answer } = forkState();
  let submitted: RpcCommand | undefined;
  const entries = Promise.withResolvers<{ data: SessionEntries }>();
  send = async (command) => {
    if (command.type === "get_entries") return entries.promise;
    if (command.type === "get_messages") return { data: { messages: [original, answer] } };
    if (command.type === "get_state") return { data: { sessionName: "Regression", isStreaming: false } };
    if (command.type === "prompt" && command.message !== "/ompd-workspace") submitted = command;
    return {};
  };
  const hydration = store.getState().refreshAll();
  const branches = store.getState().refreshTree();
  try {
    await hydration;
    expect(store.getState()).toMatchObject({ messages: [original, answer], treeLoading: true });
    store.getState().setDraftText("a normal follow-up");
    await store.getState().prompt();
    expect(submitted).toMatchObject({ type: "prompt", message: "a normal follow-up" });
  } finally {
    entries.resolve({ data: entryResponse(tree) });
    await branches;
  }
  expect(store.getState().treeLoading).toBe(false);
  expect(store.getState().messageBranches[0]?.entryId).toBe("user");
});

test("partial tool images display before message hydration and final content replaces them", () => {
  const image: ImageContent = { type: "image", mimeType: "image/png", data: "AA==" };
  store.getState().applyFrame({
    type: "tool_execution_update", toolCallId: "image-tool", toolName: "read",
    partialResult: { content: [image] },
  });
  expect(store.getState().toolRuns["image-tool"].images).toEqual([image]);
  store.getState().applyFrame({
    type: "tool_execution_end", toolCallId: "image-tool", toolName: "read", isError: false,
    result: { content: [{ type: "text", text: "No final image" }] },
  });
  expect(store.getState().toolRuns["image-tool"].images).toEqual([]);
});

test("only shell and Python command prefixes with a body select local execution", () => {
  expect(parseLocalExecution("  !echo shell")).toEqual({ kind: "shell", source: "echo shell", excludeFromContext: false });
  expect(parseLocalExecution("!! echo shell")).toEqual({ kind: "shell", source: "echo shell", excludeFromContext: true });
  expect(parseLocalExecution("$\nfor i in range(2):\n    print(i)")).toEqual({
    kind: "python", source: "for i in range(2):\n    print(i)", excludeFromContext: false,
  });
  expect(parseLocalExecution("$$ print('你好')")).toEqual({ kind: "python", source: "print('你好')", excludeFromContext: true });
  for (const text of ["$HOME", "$$pid", "$print(1)", "$ git status", "# Heading", "$ ", "$$ ", "!", "!! "]) {
    expect(parseLocalExecution(text)).toBeUndefined();
  }
});

test("local execution prefixes map to the leading marker in the prompt", () => {
  expect(localExecutionPrefix("  !echo shell")).toEqual({ from: 2, to: 3, kind: "shell", excludeFromContext: false });
  expect(localExecutionPrefix("!! echo shell")).toEqual({ from: 0, to: 2, kind: "shell", excludeFromContext: true });
  expect(localExecutionPrefix("\n$ print(1)\n")).toEqual({ from: 1, to: 2, kind: "python", excludeFromContext: false });
  expect(localExecutionPrefix("  $$ print('你好')")).toEqual({ from: 2, to: 4, kind: "python", excludeFromContext: true });
  for (const text of ["$HOME", "$ git status", "# Heading", "!", "$$ ", "echo !hi"]) {
    expect(localExecutionPrefix(text)).toBeUndefined();
  }
});

test.each([
  { draft: "!echo hello", command: "echo hello", private: false, python: false },
  { draft: "!!echo hello", command: "echo hello", private: true, python: false },
  { draft: "$ print('hello')", command: "print('hello')", private: false, python: true },
  { draft: "$$ print(\"你好\", '$HOME')\nprint('next')", command: "print(\"你好\", '$HOME')\nprint('next')", private: true, python: true },
])("runs $draft without a model turn and reads its recorded output", async ({ draft, command, private: excluded, python }) => {
  send = async (rpc) => rpc.type === "get_state"
    ? { data: { sessionId: "local-execution", sessionFile: "A/local-execution.jsonl", isStreaming: false } }
    : defaultSend(rpc);
  await store.getState().refreshState();
  store.getState().applyFrame({
    type: "extension_ui_request", method: "setStatus",
    statusKey: "ompd:python", statusText: "C:/Python's Folder/python.exe",
  });
  const commands: RpcCommand[] = [];
  let persisted: AgentMessage | undefined;
  send = async (rpc) => {
    commands.push(rpc);
    if (rpc.type === "bash") {
      persisted = { role: "bashExecution", command: rpc.command, output: "hello", timestamp: 10, excludeFromContext: rpc.excludeFromContext };
    }
    if (rpc.type === "get_messages") return { data: { messages: [persisted] } };
    return defaultSend(rpc);
  };
  store.getState().setDraftText(draft);
  await store.getState().prompt("followUp");
  expect(commands.filter(({ type }) => type === "prompt").map(({ message }) => message))
    .toEqual(["/ompd-workspace save-execution"]);
  const bash = commands.find(({ type }) => type === "bash");
  expect(bash?.excludeFromContext).toBe(excluded ? true : undefined);
  expect(python ? pythonSourceFromShellCommand(String(bash?.command)) : bash?.command).toBe(command);
  expect(store.getState()).toMatchObject({ messages: [persisted], busy: false, draftText: "", localExecution: undefined });
});

test.each([false, true])("a lone dot resumes without a user message (busy: %s)", async (busy) => {
  const commands: RpcCommand[] = [];
  send = async (rpc) => { commands.push(rpc); return defaultSend(rpc); };
  if (busy) store.getState().applyFrame({ type: "agent_start" });
  store.getState().setDraftText(" .\n");
  await store.getState().prompt();
  expect(commands).toEqual([{ type: "resume" }]);
  expect(store.getState()).toMatchObject({ draftText: "", submitting: false, busy, promptEcho: undefined });
});

test("a rejected resume restores the dot without adding a message", async () => {
  send = async () => { throw new Error("No conversation to continue"); };
  store.getState().setDraftText(".");
  await store.getState().prompt();
  expect(store.getState()).toMatchObject({ draftText: ".", busy: false, submitting: false, promptEcho: undefined });
  expect(store.getState().notifications.at(-1)?.message).toContain("No conversation to continue");
});

test.each(["./src", "...", "."])("sends %s literally with other text or an attachment", async (text) => {
  const commands: RpcCommand[] = [];
  send = async (rpc) => { commands.push(rpc); return defaultSend(rpc); };
  const image: ImageContent = { type: "image", mimeType: "image/png", data: "AA==" };
  if (text === ".") store.getState().setDraftImages([image]);
  store.getState().setDraftText(text);
  await store.getState().prompt();
  expect(commands[0]).toMatchObject({ type: "prompt", message: text });
  if (text === ".") expect(commands[0].images).toEqual([image]);
});

test("a runtime that disables the dot shortcut receives a literal dot", async () => {
  send = async () => ({ data: { sessionId: "literal", isStreaming: false, continueShortcuts: [] } });
  await store.getState().refreshState();
  const commands: RpcCommand[] = [];
  send = async (rpc) => { commands.push(rpc); return defaultSend(rpc); };
  store.getState().setDraftText(".");
  await store.getState().prompt();
  expect(commands[0]).toMatchObject({ type: "prompt", message: "." });
});

test("keeps private commands in the draft when the runtime cannot exclude them", async () => {
  supportsBashExcludeFromContext = undefined;
  const commands: RpcCommand[] = [];
  send = async (rpc) => { commands.push(rpc); return defaultSend(rpc); };
  const draft = "!!echo private";
  store.getState().setDraftText(draft);
  await store.getState().prompt();
  expect(commands).toEqual([]);
  expect(store.getState().draftText).toBe(draft);
  expect(store.getState().notifications.at(-1)?.message).toContain("Update Oh My Pi");
});

test("stopping a local command does not abort the streaming agent or clear its messages", async () => {
  const running = Promise.withResolvers<{ data?: unknown }>();
  const commands: string[] = [];
  send = async (rpc) => {
    commands.push(rpc.type);
    if (rpc.type === "bash") return running.promise;
    return defaultSend(rpc);
  };
  store.getState().applyFrame({ type: "agent_start" });
  const pending = [{ messageId: "turn", message: { role: "assistant", content: "streaming", timestamp: 1 } }];
  store.getState().applyFrame({ type: "message_start", ...pending[0] });
  store.getState().setDraftText("!sleep 2");
  const submission = store.getState().prompt();
  expect(store.getState().localExecution?.source).toBe("sleep 2");
  await store.getState().abort();
  running.resolve({});
  await submission;
  expect(commands).toContain("abort_bash");
  expect(commands).not.toContain("abort");
  expect(commands).not.toContain("get_messages");
  expect(store.getState()).toMatchObject({ busy: true, pending, localExecution: undefined });
});

test("in-flight modes route steer, follow-up, aside and side-question shortcuts", async () => {
  const commands: RpcCommand[] = [];
  send = async (rpc) => { commands.push(rpc); return defaultSend(rpc); };
  store.getState().applyFrame({ type: "agent_start" });
  const submit = async (text: string, mode?: "steer" | "followUp" | "aside") => {
    store.getState().setDraftText(text);
    await store.getState().prompt(mode);
  };
  await submit("do now", "steer");
  expect(commands.at(-1)).toMatchObject({ type: "prompt", message: "do now", streamingBehavior: "steer" });
  await submit("after this", "followUp");
  expect(commands.at(-1)).toMatchObject({ type: "prompt", message: "after this", streamingBehavior: "followUp" });
  await submit("ask aside", "aside");
  expect(commands.at(-1)).toMatchObject({ type: "btw", question: "ask aside", inject: true });
  expect(store.getState().aside?.question).toBe("ask aside");
  await submit("? quick question");
  expect(commands.at(-1)).toMatchObject({ type: "btw", question: "quick question" });
});

test("queue shorthand and /queue split numbered lists into follow-ups", async () => {
  const commands: RpcCommand[] = [];
  send = async (rpc) => { commands.push(rpc); return defaultSend(rpc); };
  store.getState().applyFrame({ type: "agent_start" });
  store.getState().setDraftText("=>\n1. first\n2. second");
  await store.getState().prompt();
  expect(commands.filter((command) => command.type === "prompt").map((command) => ({
    message: command.message, behavior: command.streamingBehavior,
  }))).toEqual([
    { message: "first", behavior: "followUp" },
    { message: "second", behavior: "followUp" },
  ]);
  store.getState().setDraftText("/queue after yield");
  await store.getState().prompt();
  expect(commands.at(-1)).toMatchObject({ type: "prompt", message: "after yield", streamingBehavior: "followUp" });
});

test("queued messages can be edited, promoted, and delivered immediately", async () => {
  const commands: RpcCommand[] = [];
  send = async (rpc) => {
    commands.push(rpc);
    if (rpc.type === "remove_queued_message") return { data: { removed: true } };
    if (rpc.type === "promote_queued_message") return { data: { promoted: true } };
    return defaultSend(rpc);
  };
  store.getState().applyFrame({ type: "agent_start" });
  store.getState().applyFrame({ type: "queue_update", steering: ["now"], followUp: ["later"] });
  await store.getState().editQueued("later", "followUp");
  expect(commands.at(-1)).toMatchObject({ type: "remove_queued_message", message: "later", queue: "followUp" });
  expect(store.getState().draftText).toBe("later");
  await store.getState().promoteQueued("later");
  expect(commands.at(-1)).toMatchObject({ type: "promote_queued_message", message: "later" });
  await store.getState().sendQueuedNow();
  expect(commands.some((command) => command.type === "abort_and_deliver_queue")).toBe(true);
});

test("interrupt and send replaces the running turn and preserves attachments on failure", async () => {
  const commands: RpcCommand[] = [];
  send = async (rpc) => { commands.push(rpc); return defaultSend(rpc); };
  const image: ImageContent = { type: "image", mimeType: "image/png", data: "AA==" };
  store.getState().applyFrame({ type: "agent_start" });
  store.getState().setDraftText("replace it");
  store.getState().setDraftImages([image]);
  await store.getState().interruptAndSend();
  expect(commands.at(-1)).toMatchObject({ type: "abort_and_prompt", message: "replace it", images: [image] });
  expect(store.getState()).toMatchObject({ draftText: "", draftImages: [], submitting: false });
});

test("stop restores queued messages to the draft", async () => {
  const commands: RpcCommand[] = [];
  send = async (rpc) => {
    commands.push(rpc);
    if (rpc.type === "abort_and_restore_queue") {
      return { data: { steering: [{ text: "now" }], followUp: [{ text: "later", images: [{ type: "image", mimeType: "image/png", data: "AA==" }] }] } };
    }
    return defaultSend(rpc);
  };
  store.getState().applyFrame({ type: "agent_start" });
  store.getState().setDraftText("keep me");
  await store.getState().abort();
  expect(commands.find((command) => command.type === "abort_and_restore_queue")).toBeDefined();
  expect(store.getState().draftText).toBe("now\n\nlater\n\nkeep me");
  expect(store.getState().draftImages).toHaveLength(1);
});

test("side answers can steer the main chat once", async () => {
  const commands: RpcCommand[] = [];
  send = async (rpc) => { commands.push(rpc); return defaultSend(rpc); };
  store.getState().applyFrame({
    type: "btw_record", inject: "Check the failing test first",
    record: { id: "side", question: "What next?", answer: "Run the tests.", status: "complete" },
  });
  await store.getState().sendBtwInject("side", 0);
  await store.getState().sendBtwInject("side", 0);
  expect(commands.filter((command) => command.type === "steer").map((command) => command.message))
    .toEqual(["Check the failing test first"]);
  expect(store.getState().btwRecords[0].injectSent).toBe(true);
});

test("auto retry events attach attempt progress to the failing error messages", () => {
  const error = (timestamp: number) => ({ role: "assistant" as const, content: [], errorMessage: "Rate limited", timestamp });
  store.getState().applyFrame({ type: "agent_start" });
  store.getState().applyFrame({ type: "message_end", messageId: "error-1", message: error(1_000) });
  store.getState().applyFrame({ type: "auto_retry_start", attempt: 1, maxAttempts: 3 });
  store.getState().applyFrame({ type: "message_end", messageId: "error-2", message: error(2_000) });
  store.getState().applyFrame({ type: "auto_retry_start", attempt: 2, maxAttempts: 3 });
  store.getState().applyFrame({ type: "auto_retry_end", success: false });
  store.getState().applyFrame({ type: "message_end", messageId: "error-3", message: error(3_000) });
  store.getState().applyFrame({ type: "auto_retry_start", attempt: 1, maxAttempts: 4 });

  expect(store.getState().retryProgress).toEqual({
    1_000: { attempt: 1, maxAttempts: 3 },
    2_000: { attempt: 2, maxAttempts: 3 },
    3_000: { attempt: 1, maxAttempts: 4 },
  });
});
