#!/usr/bin/env bash
# Brings up an isolated stack (own project, own ports, Postgres on tmpfs), runs a command against it, always tears it down.
# usage: scripts/e2e.sh [command...]   default: the Playwright suite. E2E_PROJECT names the compose project.
set -euo pipefail
cd "$(dirname "$0")/.."
export E2E_PROJECT="${E2E_PROJECT:-docs-e2e}" COMPOSE_PROJECT="${E2E_PROJECT:-docs-e2e}" NEXT_PUBLIC_TEST_HOOKS=1
export HTTP_PORT=8090 POSTGRES_PORT=5442 REDIS_PORT=6389 REDIS_CHAOS_PORT=6390 MINIO_PORT=9010 MINIO_CONSOLE_PORT=9011 SMTP_PORT=1035 MAILPIT_UI_PORT=8035
export E2E_BASE="http://localhost:$HTTP_PORT" MAILPIT_API_URL="http://localhost:$MAILPIT_UI_PORT"
export DATABASE_URL="postgres://app:app-local-password@localhost:$POSTGRES_PORT/app"
compose() { docker compose -f docker-compose.yml -f docker-compose.test.yml -p "$E2E_PROJECT" "$@"; }
trap 'compose down -v --remove-orphans >/dev/null 2>&1' EXIT
compose up --build -d --wait --wait-timeout 900
if [ "$#" -eq 0 ]; then set -- pnpm --filter @docs/web exec playwright test; fi
status=0
"$@" || status=$?
[ "$status" -eq 0 ] || { mkdir -p test-results; compose logs --no-color --tail 300 > test-results/compose.log 2>&1; }
exit "$status"
