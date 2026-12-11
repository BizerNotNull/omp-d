# Changelog

## Unreleased

### Added
- Connect to Oh My Pi workspaces over SSH while keeping local sessions running
- Browse and search saved sessions from the active SSH workspace without opening a separate terminal.
- Open an interactive SSH terminal from a remote workspace, with its own tabs and scrollback.
- Inspect Git status, changed files, and diffs from a remote workspace without copying it locally.
- Open file links in remote output as read-only previews of the file on the SSH host.
- Read and edit the SSH host's global omp settings from Settings.
- Reopen recent SSH workspaces from the project selector.
- Browse remote folders when choosing an SSH workspace.

### Changed
- Keep long conversations lightweight: only the tail of the transcript stays mounted while you follow along, and earlier messages return as you scroll up.