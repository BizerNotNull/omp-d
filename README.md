# omp-d

> This is a vibe coding project.

A desktop GUI for [Oh My Pi](https://github.com/can1357/oh-my-pi)

This app is designed to remain independent of the OMP process.It’s just that the current memory usage and performance aren’t quite good enough yet.

## Features

- One of the ultimate goals is to support all TUI slash commands. For now, I’ve implemented support for the ones I use most frequently.
- I have a multi-session implementation that I personally think is quite good, but it’s not very well-suited for development that spans multiple project directories.
- Added special support for bar charts and Mermaid diagrams returned by the agent.
- `/models`, `/btw`, `/settings`, `/usage`, and `/wt` have desktop integrations.
- While the agent works, Enter follows omp's `steeringTarget` (`steer` by default; set `aside` to ask a side question). The send menu also exposes Steer now, Queue follow-up, Ask aside, Ask side question, and Stop & send. Alt+Enter or Ctrl+Enter queues a follow-up, and a second Enter within 0.4 s steers an armed aside directly.
- Use `=>` or `/queue` to queue one or more messages for after the turn yields; sequential number, letter, or Roman-numeral lists split into separate follow-ups. Queued chips can send a follow-up immediately, edit it back into the composer, or remove it; Alt+Up edits the last queued message. Stop restores queued messages and unfinished asides to the draft, and empty Enter with queued input stops the turn and continues with the queue.
- `/btw` or `?` asks a side question without steering the main session. Requests flagged for action in a mid-run aside go to the agent in your original words; completed side answers with a proposed steer offer Send to agent. Alt+S folds the latest aside.
- Use `/plan` or `/plan <prompt>` to enter planning mode. The agent can inspect the workspace and propose a plan. Edit the proposal and explicitly approve it to execute, or reopen it with `/plan-review`. With a draft present, exiting planning mode asks for confirmation.
- `/plan` uses the Oh My Pi `modelRoles.plan` assignment when configured. The review offers available execution roles in `cycleOrder` and can start a fresh session, compact the current session, or keep its context. Enable `plan.autosave` to save the approved Markdown under `.omp/plans/` or the directory set by `plan.autosaveDir`.
- Use `/new` for a separate session, `/resume [session ID or search]` to find an existing session, and `/restart` to restart the current agent.

## Requirements

- An `omp` installation on `PATH` (or an absolute binary path configured in Settings).
- [Bun](https://bun.sh) 1.4+ for the frontend and Tauri CLI.
- Rust 1.85+ with a C++ build toolchain for Tauri. On Windows: MSVC 2022 and WebView2.
- Linux/macOS need the usual [Tauri prerequisites](https://tauri.app/start/prerequisites/); this repository is developed and tested on Windows.

## Run it

Download an installer from the repository's **Releases** page, or run from source:

```bash
bun install
bun tauri dev
```

The first launch opens a folder picker. That directory becomes the agent's `--cwd` and its own session bucket. For development, `OMPD_CWD=/path/to/project` skips the picker on first launch.

`bun tauri dev` disables the Tauri and Vite file watchers. When `/wt <branch>`
rewrites the source checkout, the desktop window and its agent stay running;
the app updates workspace data in place. Restart the development app after
source changes. Use `bunx tauri dev` to opt into both watchers, or `bun run dev`
for frontend-only hot reload.

### Remote workspaces

Choose **Connect over SSH** on the welcome screen or from the project selector.
Enter `user@host` or an SSH config alias and the workspace's absolute path on
the remote machine, or browse the host's folders for it. For a custom port or jump host, use an alias in `~/.ssh/config`.
If `omp` is not on the remote account's non-interactive `PATH`, enter its
absolute executable path.

The desktop needs `ssh` on `PATH`. The remote host needs a POSIX-compatible
login shell and an installed, configured `omp`. Verify the host key and set up
non-interactive key authentication with `ssh` first; the app does not accept
unknown host keys or prompt for passwords. It starts a separate remote `omp`
process for each session and uses its remote credentials and configuration.
Use **Models → Roles & fallbacks** to assign models to roles and edit fallback
chains. Global edits apply to the remote account, not your local configuration.

Local and SSH sessions can run at the same time. Remote session files stay on
the host. Search saved sessions in the workspace sidebar, or use
`/resume <session ID or absolute path>` to open one directly. The workspace
selector groups local folders and SSH hosts in one searchable, pinnable list;
**Quick switch** (`Ctrl+K`) searches workspaces, open sessions on every
machine, and cached sessions. Returning to a workspace restores its last
session and reuses a live runtime instead of reconnecting, and the sidebar
lists open sessions from other workspaces with their activity. On Unix hosts,
SSH channels for the same destination share a private OpenSSH control
connection; Windows uses independent connections. Reconnect starts a new
process and restores the saved conversation, not a
running turn or an existing TUI. **SSH terminal** opens a separate remote shell
in the workspace, and the Inspector shows Git changes read from the host. Both
use the same trusted SSH host. Git changes cannot be staged or committed over
SSH; use the SSH terminal. Click a path in a reply, such as `src/main.ts:42:8`,
or use **Remote files** in the title bar to browse the SSH host. Files open
read-only in tabs. Right-click a path to download it or add it to the draft.
Links like `sandbox:/tmp/report.json` open `/tmp/report.json` on the current
SSH host. Files stored only in a provider's separate sandbox are not accessible.
To change a text file, choose **Edit** and save explicitly. If the remote
version changed, review it before saving again.
Settings reads and writes the host's global omp configuration.
Provider sign-in and local file opening stay unavailable for an SSH workspace.

## Build

```bash
bun run build              # typecheck + frontend production build
bun tauri build --no-bundle # release binary without installers
bun tauri build            # installers (MSI/NSIS on Windows)
```

The bundled app expects `omp` on `PATH` unless **Desktop & runtime** in Settings specifies a different binary.

Open Settings from the toolbar, `Ctrl+,` (`Cmd+,` on macOS), or `/settings`.
The **Oh My Pi** section reads every option exposed by `omp config list --json`,
including options outside the TUI's usual tabs; for an SSH workspace that
command and its writes run on the host. Save writes to native global
`config.yml`; Reset removes that global override without changing project
configuration. Reload discards unsaved drafts. Restart the agent after saving
to apply changes to the running session. Terminal appearance options configure
the TUI, not the desktop renderer. Launcher `--config` overlays cannot be edited
or included in queries through the native config CLI; the page warns when used.

**Third-party models** edits the local agent's `models.yml` (or an existing
`models.yaml`). Search by provider, model ID or display name. **Bulk add**
accepts model IDs separated by commas or whitespace and skips duplicates.
Select several models under one provider to edit token limits, reasoning and
input together. Select one for pricing, thinking, headers and compatibility.
Use **Add override** for an existing model ID or wildcard such as `gpt-*`.
Prefer an environment variable name:
literal keys are stored in plain text. Existing keys stay hidden. Saving
preserves advanced fields but reformats YAML and removes comments. Restart
the local agent to apply changes.

**Local system prompt** edits `~/.omp/agent/APPEND_SYSTEM.md` (or
`$PI_CODING_AGENT_DIR/APPEND_SYSTEM.md`). Save, then restart the local agent
to use the updated instructions. This does not change SSH hosts.
The **Desktop & runtime** section has binary, model, extra arguments, theme and
process diagnostics.

### Release workflow

Pull requests into `main` and pushes to `main` run the tests and build installers.
Download those builds from the workflow run's **Artifacts** section.

| Platform | Installers |
| --- | --- |
| Linux x64 (built on Ubuntu 24.04) | `.deb`, `.AppImage` |
| macOS (Apple Silicon and Intel) | Universal `.dmg` |
| Windows x64 | `.msi`, `-setup.exe` |

To release, update the versions in `package.json`, `src-tauri/tauri.conf.json`,
and `src-tauri/Cargo.toml`, including the Cargo lockfile. After the change lands
on `main`, push a matching tag (`v0.1.0`, for example). Once every check and
installer build passes, CI attaches the installers to a draft GitHub release.
Review the draft and publish it from **Releases**.

The macOS app is ad-hoc signed and not notarized. Windows installers are
unsigned. macOS or Windows may warn when opening them. Install `omp` separately.

## Embedded terminal

Click **Terminal** in the status bar or press `Ctrl+backtick` (`Cmd+backtick`
on macOS). The first shell starts only when opened, in the active workspace.
Windows uses `COMSPEC` (normally `cmd.exe`); Linux/macOS use `SHELL`, falling
back to `/bin/sh`.

Use **+** for independent shells and **×** to terminate a shell and its children.
The down arrow hides the panel without stopping commands or clearing scrollback.
Changing workspace or closing the app terminates its terminals; changing chat
sessions does not. Exited tabs retain their output and exit code.

Drag the top edge to resize. With that separator focused, use Up/Down
(`Shift` for larger steps), Home or End. The maximize button fills the central
workspace; restore returns to the previous height. Normal terminal input,
including `Ctrl+C`, goes directly to the shell. Terminals run with your account's
permissions, independently of the agent, and require the desktop app.

## Diagnostics

Desktop diagnostics belong to `~/.omp/ompd/dev/` for debug builds and
`~/.omp/ompd/release/` for release builds, independently of workspace and omp's
session storage. `logs/` contains background-written JSONL; `profiles/` contains
opt-in Rust profiling captures. Each launch has its own run ID.

Set `OMPD_LOG` to a tracing filter (default `info`) before starting the app.
Set `OMPD_PROFILE=1` to enable Puffin capture, then close the app normally to
finish the capture. Open the resulting `.puffin` file with `puffin_viewer`.
Use a release build when comparing performance; debug/HMR measurements are
separate. Forced termination can lose buffered logs and unfinished captures.

Instrumentation lives at startup, the shared frontend IPC bridge, native command
dispatch and agent transport. Ordinary features use the shared bridge without
adding diagnostics calls. IPC timing includes native execution and transport;
Puffin's `ipc_dispatch` scope measures synchronous dispatch only, not completion
of asynchronous commands. Rust scopes never span `.await`. Puffin does not
measure React rendering or code inside the omp child.

IPC successes are sampled once per operation per second, with a global limit
of 20 successful reports and 10 error reports per second, and at most eight
reports in flight. These records are diagnostic samples, not complete metrics
for percentile or failure-rate calculations.

Logs rotate at 8 MiB per file and retain 24 files per environment; the background
queue holds 4096 events and drops excess traffic under load. Only application
logging targets are persisted. Profiling keeps the newest 120 frames at a
100 ms collection interval, within a 32 MiB frame-data budget, and retains eight
capture/partial files. Export is capped at 64 MiB per capture; this is a recent
activity window, not a recording of the entire application lifetime.

Persistent events contain operation metadata and timings, not command arguments,
responses, prompt text, raw child stderr or frontend exception messages/stacks.
The existing in-memory process diagnostics remain available in Settings.
Treat captures and logs as local diagnostic data; inspect them before sharing.

## Architecture

```
React UI  ──invoke / omp:// events──▶  Rust supervisor  ──stdin/stdout JSONL──▶  omp --mode rpc-ui
```

- `src-tauri/src/rpc_frame.rs` validates protocol-v2 chunk sequences and reassembles large frames.
- `src-tauri/src/agent.rs` owns the child process, request stdin, stderr diagnostics, generation tagging, start/stop serialization, and an exit monitor that polls the direct child because tool subprocesses can keep stdout pipes open.
- `src-tauri/src/sessions.rs` discovers the main checkout and linked worktrees, maps each directory to Oh My Pi's session bucket, and reads bounded metadata for the grouped recent-session list.
- `src/lib/omp/client.ts` handles ready/process lifecycle, request correlation, and v2 negotiation.
- `src/lib/omp/store.ts` projects RPC events into chat messages, streaming snapshots, tool runs, queues, dialogs, notices and session state.
- `src/components/app/*` is the UI; `src/components/ui/*` is the shadcn Base UI set.

See [docs/architecture.md](docs/architecture.md) for the lifecycle and failure handling details.

## Transport

RPC, not ACP: `omp --mode rpc-ui` exposes the session, model, queue, TODO, extension-UI and tool-event surface this UI needs, while ACP is shaped for editor clients. The full protocol schema lives in the installed package at `src/modes/rpc/rpc-types.ts`; the subset used here is mirrored in `src/lib/omp/types.ts`.

Protocol v1 is the baseline. The client negotiates v2 after `ready`, letting frames larger than 1 MiB arrive as validated `rpc_chunk` segments (up to 64 MiB reassembled).

## Limitations

- TUI-only commands including `/vibe` and `/collab` still need desktop handlers.
- Live subagent status and child transcripts require `set_subagent_subscription`, `get_subagents` and `get_subagent_messages`. Older runtimes retain clearly marked task snapshots. No `/btw` side questions, voice or dictation.
- No host-tool or host-URI registration.
- RPC mode has no approval request, so the UI does not show approve/deny prompts; it inherits the launch policy of the `omp` child.
- One agent process per window. Session switching aborts an in-flight turn, as the RPC command does.
- Use **Insert file path** in the composer to add an absolute or workspace-relative path at the cursor. It inserts prompt text without reading or attaching the file. Paste images to attach them.
- The transcript is loaded in one `get_messages` response; extremely long sessions can take a moment to hydrate.
- Tree navigation requires an omp version with `get_entries` and `navigate_tree`. Branch metadata loads separately and does not disable typing, sending or stopping the agent. As in omp's tree UI, selecting a branch that ended on an unanswered user message restores that prompt to the composer.

## Tests

```bash
cargo test --manifest-path src-tauri/Cargo.toml
bun test tests/branches.test.ts tests/store-sessions.test.ts
bun run build
```

The Rust tests cover chunk reassembly, malformed sequences, session bucket encoding and title-slot parsing. UI behavior was exercised against a live local `omp` instance: streaming, tool calls, steering/follow-up queues, abort, ask dialogs, model listing, session switching, rename, settings restart and crash recovery.

## License

Apache-2.0. See [LICENSE](LICENSE).
