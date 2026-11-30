#!/usr/bin/env bash
# Smoke test of the running compose stack, through nginx only (the way a browser reaches it).
# usage: scripts/compose-smoke.sh [base-url]   exit 0 = healthy
set -euo pipefail
base="${1:-http://localhost:${HTTP_PORT:-8080}}"

code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
expect() { [ "$2" = "$3" ] || { echo "FAIL $1: got $2, wanted $3"; exit 1; }; echo "ok   $1"; }

expect "web serves the login page" "$(code "$base/login")" 200
expect "swagger is reachable" "$(code "$base/docs")" 200
expect "unauthenticated api call is refused" "$(code "$base/api/me")" 401
expect "websocket endpoint answers" "$(code "$base/socket.io/?EIO=4&transport=polling")" 400

email="smoke-$(date +%s%N)@example.test"
reg=$(curl -s -X POST "$base/api/auth/register" -H 'content-type: application/json' -d "{\"email\":\"$email\",\"password\":\"correct-horse-battery\",\"name\":\"Smoke\"}")
token=$(printf '%s' "$reg" | sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p')
[ -n "$token" ] || { echo "FAIL register: $reg"; exit 1; }
echo "ok   registered through nginx"
team=$(curl -s -X POST "$base/api/teams" -H "authorization: Bearer $token" -H 'content-type: application/json' -d '{"name":"Smoke team"}' | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
page=$(curl -s -X POST "$base/api/teams/$team/pages" -H "authorization: Bearer $token" -H 'content-type: application/json' -d '{"title":"Smoke page"}' | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
expect "a page can be created and read back" "$(code "$base/api/pages/$page" -H "authorization: Bearer $token")" 200
echo "compose smoke test passed"
