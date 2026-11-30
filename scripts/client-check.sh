#!/usr/bin/env bash
# Fails if regenerating the API client changes anything: the committed client must match the schema.
set -euo pipefail
dir="apps/web/src/shared/api/generated"
pnpm client:gen >/dev/null
untracked="$(git ls-files --others --exclude-standard -- "$dir")"
if ! git diff --quiet -- "$dir" || [ -n "$untracked" ]; then
  echo "Generated client is out of date. Run 'pnpm client:gen' and commit the result:"
  git --no-pager diff --stat -- "$dir"
  [ -z "$untracked" ] || echo "$untracked"
  exit 1
fi
echo "Generated client matches the API schema."
