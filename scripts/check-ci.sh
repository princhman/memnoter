#!/bin/bash
# Runs what .github/workflows/ci.yml runs, so a PR is green before it is pushed.
#
#   pnpm check:ci           all jobs, plus the iOS build on macOS
#   pnpm check:ci --quick   skip the iOS build
#
# CI has no iOS job. With iOS changes, run this on the Mac and the iOS
# simulator tests (apps/ios/README.md, Tests) before pushing.
#
# Keep this in step with ci.yml when jobs change.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${MEMNOTER_BUILD_SLOT_ACTIVE:-}" != 1 ]; then
  exec python3 scripts/with-build-slot.py -- bash "$0" "$@"
fi

quick=false
for arg in "$@"; do
  case "$arg" in
    --quick) quick=true ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-4}
failed=()
run() {
  local name=$1; shift
  step "$name"
  if ! "$@"; then failed+=("$name"); fi
}

# Jobs: frontend, web, rust
run "repository and build contracts" python3 -m unittest discover -s scripts/tests -p 'test_*.py'
run "generated native artifacts" python3 scripts/ios-build-inputs.py check-generated
run "agent safety hooks" python3 scripts/agent-hooks/test_hooks.py
run "script lifecycle contracts" python3 scripts/with-build-slot.py --resource worker:8787 -- node --test scripts/tests/*.test.mjs
run "build" pnpm build
run "marketing editor freshness" node scripts/check-marketing-demo.mjs
run "lint" pnpm lint
run "browser extension typecheck" pnpm --filter memnoter-browser-extension typecheck
run "browser extension tests" pnpm --filter memnoter-browser-extension test
run "browser extension build" pnpm --filter memnoter-browser-extension build
run "fetch locked Rust sources for browser tests" cargo fetch --locked
run "shared-ui tests" pnpm --filter memnoter-shared-ui test:ci
run "cargo test" cargo test --workspace
run "cargo clippy" cargo clippy --workspace --all-targets -- -D warnings

# Job: sync-server (ubuntu-latest)
run "sync typecheck" pnpm --filter memnoter-sync typecheck
run "sync tests" pnpm --filter memnoter-sync test

# iOS build: local only, not in CI
if [ "$quick" = true ]; then
  step "iOS: skipped (--quick)"
elif [ "$(uname)" != Darwin ]; then
  step "iOS: skipped (needs macOS, and CI does not build iOS)"
else
  run "iPad and iPhone tests" ./scripts/check-ios.sh
fi

echo
if [ ${#failed[@]} -eq 0 ]; then
  echo "check:ci passed"
else
  printf 'check:ci FAILED: %s\n' "${failed[*]}"
  exit 1
fi
