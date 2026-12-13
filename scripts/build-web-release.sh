#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v rustup >/dev/null; then
  curl --fail --silent --show-error --location --retry 3 https://sh.rustup.rs \
    | sh -s -- -y --profile minimal --default-toolchain stable --no-modify-path
  export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
fi
if ! rustup target list --installed | grep -qx wasm32-wasip1; then
  rustup target add wasm32-wasip1
fi

source scripts/ci/wasi-sdk.env
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
curl --fail --silent --show-error --location --retry 3 --output "$scratch/$WASI_SDK_ARCHIVE" \
  "https://github.com/WebAssembly/wasi-sdk/releases/download/$WASI_SDK_RELEASE/$WASI_SDK_ARCHIVE"
printf '%s  %s\n' "$WASI_SDK_SHA256" "$scratch/$WASI_SDK_ARCHIVE" | sha256sum --check
tar -xzf "$scratch/$WASI_SDK_ARCHIVE" -C "$scratch" --strip-components=1

WASI_SDK_PATH="$scratch" ./scripts/build-web-core.sh
pnpm --filter memnoter-shared-ui build:web
