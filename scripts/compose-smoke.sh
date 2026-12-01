#!/usr/bin/env bash
# Smoke test of the running compose stack, through nginx only (the way a browser reaches it).
# usage: scripts/compose-smoke.sh [base-url]   exit 0 = healthy
set -euo pipefail
base="${1:-http://localhost:${HTTP_PORT:-8080}}"
mailpit="${MAILPIT_API_URL:-http://localhost:${MAILPIT_UI_PORT:-8025}}"

code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
expect() { [ "$2" = "$3" ] || { echo "FAIL $1: got $2, wanted $3"; exit 1; }; echo "ok   $1"; }

expect "web serves the login page" "$(code "$base/login")" 200
expect "swagger is reachable" "$(code "$base/docs")" 200
expect "unauthenticated api call is refused" "$(code "$base/api/me")" 401
expect "websocket endpoint answers" "$(code "$base/socket.io/?EIO=4&transport=polling")" 400

email="smoke-$(date +%s%N)@example.test"
expect "registration answers the same for everyone" "$(code -X POST "$base/api/auth/register" -H 'content-type: application/json' -d "{\"email\":\"$email\",\"password\":\"correct-horse-battery\",\"name\":\"Smoke\"}")" 202
verify=""
for _ in $(seq 1 60); do
  id=$(curl -s "$mailpit/api/v1/search?query=to:$email" | sed -n 's/.*"ID":"\([^"]*\)".*/\1/p' | head -1)
  [ -z "$id" ] || verify=$(curl -s "$mailpit/api/v1/message/$id" | sed -n 's/.*verify-email?token=\([A-Za-z0-9_-]*\).*/\1/p' | head -1)
  [ -z "$verify" ] || break
  sleep 0.5
done
[ -n "$verify" ] || { echo "FAIL no verification mail for $email"; exit 1; }
token=$(curl -s -X POST "$base/api/auth/verify-email" -H 'content-type: application/json' -d "{\"token\":\"$verify\",\"password\":\"correct-horse-battery\"}" | sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p')
[ -n "$token" ] || { echo "FAIL the mailed link did not sign in"; exit 1; }
echo "ok   registered and confirmed by mail, through nginx"
team=$(curl -s -X POST "$base/api/teams" -H "authorization: Bearer $token" -H 'content-type: application/json' -d '{"name":"Smoke team"}' | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
page=$(curl -s -X POST "$base/api/teams/$team/pages" -H "authorization: Bearer $token" -H 'content-type: application/json' -d '{"title":"Smoke page"}' | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
expect "a page can be created and read back" "$(code "$base/api/pages/$page" -H "authorization: Bearer $token")" 200

# A forged X-Forwarded-For must not choose the address the limits are counted under (REST and the socket handshake).
project="${COMPOSE_PROJECT:-docs}"
forged="203.0.113.77"
curl -s -o /dev/null -X POST "$base/api/auth/login" -H "X-Forwarded-For: $forged" -H 'content-type: application/json' -d '{"email":"nobody@example.test","password":"wrong-password"}'
docker compose -p "$project" exec -T -w /repo/apps/web web node --input-type=module -e "
import { io } from 'socket.io-client';
const s = io('http://nginx', { transports: ['websocket'], reconnection: false, timeout: 4000, extraHeaders: { 'x-forwarded-for': '$forged' }, auth: { token: 'x' } });
s.on('connect_error', () => process.exit(0));
setTimeout(() => process.exit(0), 5000);
"
keys() { docker compose -p "$project" exec -T redis redis-cli --scan --pattern "$1"; }
[ -n "$(keys '*rl:login*')" ] || { echo "FAIL limiter keys not found (project $project)"; exit 1; }
[ -z "$(keys "*$forged*")" ] || { echo "FAIL a forged X-Forwarded-For reached the api"; exit 1; }
echo "ok   a forged X-Forwarded-For is ignored"

# Oversized bodies are refused by nginx or the api, never a 5xx.
head -c 1500000 /dev/zero > /tmp/smoke-big.bin
expect "a 1.5 MB JSON body is refused" "$(code -X POST "$base/api/teams" -H "authorization: Bearer $token" -H 'content-type: application/json' --data-binary @/tmp/smoke-big.bin)" 413
curl -s -X POST "$base/api/teams" -H "authorization: Bearer $token" -H 'content-type: application/json' --data-binary @/tmp/smoke-big.bin | grep -q '"code":"PAYLOAD_TOO_LARGE"' || { echo "FAIL 413 body is not the shared error shape"; exit 1; }
echo "ok   the refusal uses the shared error body"
rm -f /tmp/smoke-big.bin
long=$(head -c 20000 /dev/zero | tr '\0' a)
curl -s "$base/api/search?q=$long" | grep -q '"code":"MALFORMED_BODY"' || { echo "FAIL an over-long URL is not answered with the shared error body"; exit 1; }
echo "ok   nginx's own errors use the shared error body"
echo "compose smoke test passed"
