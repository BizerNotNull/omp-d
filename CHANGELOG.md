# Changelog

## Unreleased

### Added
- Added split-view sessions with independent runtime and draft state per pane
- Added an in-app usage dashboard through `/stats`, including host and port options and persisted zoom controls
- Added composer controls for in-flight delivery modes, queue editing and promotion, interrupt-and-send, and stop-and-continue

### Changed
- Coalesced transcript updates per pane and staggered background settlement to support concurrent replies within the frame budget
- Applied omp steering defaults and restored queued messages and unfinished asides when stopping a turn