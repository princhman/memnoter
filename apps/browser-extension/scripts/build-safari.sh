#!/bin/bash
# Builds the Safari extension as apps/desktop/safari/Memnoter Safari.appex,
# signed, ready for Tauri to copy into Memnoter.app/Contents/PlugIns. Tauri runs
# it before bundling on macOS (tauri.macos.conf.json); it also runs by hand.
#
# Signs with APPLE_SIGNING_IDENTITY, else ad hoc (Safari then needs "Allow
# unsigned extensions"). Tauri signs the app but not what is inside PlugIns, so
# the signature made here is the one that ships.
#
# MEMNOTER_APP_IDENTIFIER overrides the app's identifier, to match a test build
# made with `tauri build --config '{"identifier": ...}'`.
set -euo pipefail
cd "$(dirname "$0")/.."

[ "$(uname)" = Darwin ] || { echo "The Safari extension builds on macOS only" >&2; exit 1; }

node scripts/build.mjs --safari

config=../desktop/tauri.conf.json
read_config() { node -p "require('./$config').$1"; }
identifier=${MEMNOTER_APP_IDENTIFIER:-$(read_config identifier)}
version=$(read_config version)

appex="../desktop/safari/Memnoter Safari.appex"
rm -rf "$appex"
mkdir -p "$appex/Contents/MacOS" "$appex/Contents/Resources"
cp -R dist-safari/. "$appex/Contents/Resources/"
sed -e "s/APP_IDENTIFIER/$identifier/" -e "s/APP_VERSION/$version/g" safari/Info.plist > "$appex/Contents/Info.plist"

work=$(mktemp -d)
keychain=
previous=()
cleanup() {
  if [ -n "$keychain" ]; then
    if [ ${#previous[@]} -gt 0 ]; then security list-keychains -d user -s "${previous[@]}"; fi
    security delete-keychain "$keychain" 2>/dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

case "${TAURI_ENV_ARCH:-$(uname -m)}" in
  aarch64 | arm64) archs="arm64" ;;
  x86_64) archs="x86_64" ;;
  universal) archs="arm64 x86_64" ;;
  *) echo "Unsupported Mac architecture: ${TAURI_ENV_ARCH:-$(uname -m)}" >&2; exit 1 ;;
esac
slices=()
for arch in $archs; do
  xcrun swiftc -parse-as-library -application-extension -swift-version 6 -O \
    -target "$arch-apple-macos14.0" -module-name MemnoterSafari \
    -Xlinker -e -Xlinker _NSExtensionMain \
    safari/Handler.swift -o "$work/$arch"
  slices+=("$work/$arch")
done
lipo -create "${slices[@]}" -output "$appex/Contents/MacOS/Memnoter Safari"

identity=${APPLE_SIGNING_IDENTITY:--}
sign=(--force --sign "$identity" --entitlements safari/appex.entitlements)
if [ "$identity" != - ]; then
  # Notarization asks for both.
  sign+=(--options runtime --timestamp)
  # On a release runner the certificate is only in the environment: Tauri
  # imports it later, after this has run.
  if [ -n "${APPLE_CERTIFICATE:-}" ] && ! security find-identity -p codesigning | grep -qF "$identity"; then
    keychain="$work/signing.keychain-db"
    password=$(uuidgen)
    printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$work/certificate.p12"
    security create-keychain -p "$password" "$keychain"
    security unlock-keychain -p "$password" "$keychain"
    security import "$work/certificate.p12" -k "$keychain" -P "${APPLE_CERTIFICATE_PASSWORD:-}" -T /usr/bin/codesign >/dev/null
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
    while IFS= read -r line; do
      line=${line#*\"}
      previous+=("${line%\"*}")
    done < <(security list-keychains -d user)
    security list-keychains -d user -s "$keychain" ${previous[@]+"${previous[@]}"}
    sign+=(--keychain "$keychain")
  fi
fi
codesign "${sign[@]}" "$appex"
codesign --verify --strict "$appex"
echo "Built $(cd "$appex" && pwd) (signed: $identity)"
