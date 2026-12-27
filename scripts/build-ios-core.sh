#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
build_root=$(pwd -P)
if [ "${MEMNOTER_NATIVE_BUILD_LEASE:-}" != "$build_root" ]; then
  export MEMNOTER_NATIVE_BUILD_LEASE="$build_root"
  exec python3 scripts/with-build-slot.py --resource "native-build:$build_root" -- bash "$0" "$@"
fi
# The default remains the release core. Bank development needs Rust's existing
# debug_assertions gate as well as a Debug Swift app; never enable it in release.
profile=release
cargo_profile=(--release)
case "${1:-}" in
  "") ;;
  --debug) profile=debug; cargo_profile=() ;;
  *) echo "usage: $0 [--debug]" >&2; exit 2 ;;
esac
if [ "$#" -gt 1 ]; then echo "usage: $0 [--debug]" >&2; exit 2; fi
export CARGO_BUILD_JOBS=4
export IPHONEOS_DEPLOYMENT_TARGET=17.0
inputs=$(python3 scripts/ios-build-inputs.py hash core)
package="$PWD/apps/ios/MemnoterCore"
generated="$PWD/target/ios-bindings"
for target in aarch64-apple-ios aarch64-apple-ios-sim; do
  cargo build --locked -p memnoter-ffi --lib ${cargo_profile[@]+"${cargo_profile[@]}"} --target "$target"
done
cargo build --locked -p memnoter-ffi --lib
mkdir -p "$generated" "$package/Sources/MemnoterCore"
cargo run --locked -p memnoter-ffi --bin memnoter-bindgen -- generate --library target/debug/libmemnoter_ffi.dylib --language swift --out-dir "$generated"
cp "$generated/memnoter_ffi.swift" "$package/Sources/MemnoterCore/"
cp "$generated/memnoter_ffiFFI.modulemap" "$generated/module.modulemap"
rm -rf "$package/MemnoterFFI.xcframework"
xcodebuild -create-xcframework \
  -library "target/aarch64-apple-ios/$profile/libmemnoter_ffi.a" -headers "$generated" \
  -library "target/aarch64-apple-ios-sim/$profile/libmemnoter_ffi.a" -headers "$generated" \
  -output "$package/MemnoterFFI.xcframework"
printf '%s\n' "$profile" > "$package/MemnoterFFI.xcframework/memnoter-build-profile"
python3 scripts/ios-build-inputs.py stamp core "$inputs"
