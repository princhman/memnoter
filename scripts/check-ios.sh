#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
build_root=$(pwd -P)
if [ "${MEMNOTER_NATIVE_BUILD_LEASE:-}" != "$build_root" ]; then
  export MEMNOTER_NATIVE_BUILD_LEASE="$build_root"
  exec python3 scripts/with-build-slot.py --resource "native-build:$build_root" -- bash "$0" "$@"
fi
python3 scripts/ios-build-inputs.py check-clean

devices=$(xcrun simctl list devices available --json | python3 -c '
import json,os,sys
devices=[d for group in json.load(sys.stdin)["devices"].values() for d in group if d.get("isAvailable",True)]
for kind,key in [("iPad","IOS_TEST_IPAD_DEVICE"),("iPhone","IOS_TEST_PHONE_DEVICE")]:
    candidates=[d for d in devices if d["name"].startswith(kind)]
    requested=os.environ.get(key)
    if requested: candidates=[d for d in candidates if d["udid"]==requested]
    if not candidates: raise SystemExit("No available "+kind+" simulator; install one or set "+key)
    print(sorted(candidates,key=lambda d:(d.get("state")!="Booted",d["name"],d["udid"]))[0]["udid"])
')
ipad=$(sed -n '1p' <<<"$devices")
phone=$(sed -n '2p' <<<"$devices")

./scripts/build-ios-core.sh
./scripts/build-ios-web.sh
(cd apps/ios && xcodegen generate)
./scripts/ensure-sync-vars.sh

python3 scripts/with-build-slot.py --resource "simulator:$ipad" --resource worker:8787 -- node scripts/ios-test-with-worker.mjs xcodebuild test \
  -project apps/ios/Memnoter.xcodeproj -scheme Memnoter \
  -destination "id=$ipad" -derivedDataPath apps/ios/build-check \
  -parallel-testing-enabled NO
python3 scripts/with-build-slot.py --resource "simulator:$phone" --resource worker:8787 -- node scripts/ios-test-with-worker.mjs xcodebuild test \
  -project apps/ios/Memnoter.xcodeproj -scheme Memnoter \
  -destination "id=$phone" -derivedDataPath apps/ios/build-check \
  -parallel-testing-enabled NO \
  -only-testing:MemnoterUITests/PhoneNavigationUITests \
  -only-testing:MemnoterUITests/SectionFocusUITests \
  -only-testing:MemnoterUITests/TitleLayoutUITests
python3 scripts/ios-build-inputs.py check-clean
