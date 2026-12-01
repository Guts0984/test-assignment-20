#!/usr/bin/env bash
# `pnpm chaos [--seed N] [--duration S] [--clients N]`: runs against its own isolated stack (test profile, own ports),
# brought up and removed by scripts/e2e.sh. With --base URL it runs against that stack instead (give --project too).
set -euo pipefail
cd "$(dirname "$0")/.."
if printf '%s\n' "$@" | grep -qx -- '--base'; then exec pnpm exec tsx scripts/chaos/main.ts "$@"; fi
exec scripts/e2e.sh pnpm exec tsx scripts/chaos/main.ts --project docs-e2e "$@"
