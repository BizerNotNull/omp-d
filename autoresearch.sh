#!/usr/bin/env bash
# Renderer-memory benchmark for omp-d.
#
# Builds the production bundle of tests/render-memory.html (the real ChatView and
# store with a fixed 400-turn synthetic session), fully expands the mounted
# history, and reports the post-GC JS heap and DOM counters from headless
# Chromium (the same build family as the app's WebView2).
set -euo pipefail
cd -- "$(dirname -- "$0")"
exec bun scripts/benchmark-ui.mjs --memory
