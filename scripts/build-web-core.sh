#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

: "${WASI_SDK_PATH:?Set WASI_SDK_PATH to a WASI SDK installation (https://github.com/WebAssembly/wasi-sdk/releases)}"
export CC_wasm32_wasip1="$WASI_SDK_PATH/bin/clang"
export AR_wasm32_wasip1="$WASI_SDK_PATH/bin/llvm-ar"
export CARGO_BUILD_JOBS=4
# The Worker exclusively owns the OPFS volume. SQLite uses its WASI Unix VFS
# without cross-process locks and keeps temporary SQLite files in memory.
export LIBSQLITE3_FLAGS="${LIBSQLITE3_FLAGS:+$LIBSQLITE3_FLAGS }SQLITE_TEMP_STORE=3 SQLITE_DEFAULT_UNIX_VFS=\"unix-none\""
cargo build --locked --release -p memnoter-wasm --target wasm32-wasip1

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
archive=$(npm pack --ignore-scripts --silent --pack-destination "$scratch" @bjorn3/browser_wasi_shim@0.4.2)
tar -xf "$scratch/$archive" -C "$scratch"

output=apps/shared-ui/src/lib/web-core/pkg
mkdir -p "$output/wasi"
cp "$scratch"/package/dist/*.js "$scratch"/package/LICENSE-* "$output/wasi/"
cp crates/memnoter-wasm/web/* "$output/"
"$WASI_SDK_PATH/bin/llvm-strip" --strip-all -o "$output/memnoter_wasm_bg.wasm" \
    "${CARGO_TARGET_DIR:-target}/wasm32-wasip1/release/memnoter_wasm.wasm"
