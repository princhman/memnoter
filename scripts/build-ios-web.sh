#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
build_root=$(pwd -P)
if [ "${MEMNOTER_NATIVE_BUILD_LEASE:-}" != "$build_root" ]; then
  export MEMNOTER_NATIVE_BUILD_LEASE="$build_root"
  exec python3 scripts/with-build-slot.py --resource "native-build:$build_root" -- bash "$0" "$@"
fi
node scripts/generate-bridge-protocol.mjs
inputs=$(python3 scripts/ios-build-inputs.py hash web)
dist=apps/shared-ui/dist/ios
case "${1:-}" in
  "") bun run --filter memnoter-shared-ui build --mode ios ;;
  --prebuilt) test -f "$dist/editor.html" ;;
  *) echo "Usage: $0 [--prebuilt]" >&2; exit 2 ;;
esac
mkdir -p apps/ios/Resources/Web
rsync -a --delete "$dist/" apps/ios/Resources/Web/
# Settings → About shows this, so a tester can tell which commit is installed.
stamp=$(git rev-parse --short HEAD)
[ -n "$(git status --porcelain --untracked-files=no)" ] && stamp="$stamp-dirty"
printf '%s\n' "$stamp" > apps/ios/Resources/Web/build-stamp.txt
python3 scripts/ios-build-inputs.py assert web "$inputs"
