#!/usr/bin/env bash
# usage: scripts/ci-watch.sh <sha>   exit 0 = green, 1 = red, 2 = no run found
set -euo pipefail
sha="$1"; id=""
for _ in $(seq 1 60); do
  id=$(gh run list --commit "$sha" --workflow ci.yml --json databaseId -q '.[0].databaseId' 2>/dev/null || true)
  [ -n "$id" ] && break; sleep 5
done
[ -n "$id" ] || { echo "CI: no run for $sha"; exit 2; }
if gh run watch "$id" --exit-status --interval 20 >/dev/null 2>&1; then
  echo "CI GREEN $sha run=$id"; exit 0
fi
echo "CI RED $sha run=$id"; gh run view "$id" --log-failed | tail -n 300; exit 1
