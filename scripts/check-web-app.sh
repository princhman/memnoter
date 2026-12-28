#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

./scripts/build-web-core.sh

scratch=$(mktemp -d)
(
  cd apps/sync
  exec ./node_modules/.bin/wrangler dev --local --ip 127.0.0.1 --port 0 --inspector-port 0 \
    --persist-to "$scratch/state" --show-interactive-dev-session=false \
    --var AUTH_SECRET:local-web-app-test --var DEV_RETURN_CODE:1
) >"$scratch/wrangler.log" 2>&1 &
worker_pid=$!

cleanup() {
  local status=$?
  kill "$worker_pid" 2>/dev/null || true
  wait "$worker_pid" 2>/dev/null || true
  if [ "$status" -ne 0 ]; then
    cat "$scratch/wrangler.log" >&2
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Wrangler chooses a free loopback port so this can run beside a dev session.
for ((attempt = 0; attempt < 60; attempt++)); do
  sync_origin=$(sed -nE 's/.*Ready on (http:\/\/127\.0\.0\.1:[0-9]+).*/\1/p' "$scratch/wrangler.log" | head -n 1)
  if [ -n "$sync_origin" ]; then break; fi
  if ! kill -0 "$worker_pid" 2>/dev/null; then break; fi
  sleep 0.5
done
if [ -z "$sync_origin" ]; then
  echo "The local sync Worker did not start." >&2
  exit 1
fi

VITE_SYNC_SERVER="$sync_origin" pnpm --filter memnoter-shared-ui build:web
MEMNOTER_TEST_SYNC_SERVER="$sync_origin" \
  pnpm --filter memnoter-shared-ui exec node --test tests/web-app.built.mjs
