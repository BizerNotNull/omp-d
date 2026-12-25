# Changelog

## Unreleased

### Added
- Added a machine-grouped, pinnable workspace selector and Ctrl+K quick switch for workspaces and sessions across machines
- Added cached remote session history, cross-workspace open-session visibility, and restoration of the last session with live runtime reuse
- Enabled Unix SSH channels to share private OpenSSH control connections while keeping Windows connections independent

### Changed
- Switching sessions now reuses an idle local runtime and shows cached transcripts for recently visited sessions instead of always starting a new client