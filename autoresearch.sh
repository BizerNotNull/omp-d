#!/usr/bin/env bash
# Measure renderer task time during streamed replies and history scrolling.
# The production ChatView fixture runs offline in a fresh browser profile.
set -euo pipefail
cd -- "$(dirname -- "$0")"
exec bun scripts/benchmark-ui.mjs
