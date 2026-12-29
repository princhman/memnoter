#!/bin/bash
# Generate a per-configuration plist. Only opted-in Debug builds get LAN keys.
# ITSAppUsesNonExemptEncryption answers App Store Connect's export question.
# Sync uses standard AES-GCM outside Apple's OS, which needs no documents only
# while the app is not distributed in France. Before enabling France there, get
# Apple's approval, then set this to true with ITSEncryptionExportComplianceCode.
# The document types put Memnoter in the share sheet for files it can import
# (DocumentImport.contentTypes). iOS hands over a copy, so nothing opens in place.
set -euo pipefail
plist="$DERIVED_FILE_DIR/LiveEditor.plist"
mkdir -p "$DERIVED_FILE_DIR"
cat > "$plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>UIBackgroundModes</key><array><string>audio</string></array>
<key>ITSAppUsesNonExemptEncryption</key><false/>
<key>LSSupportsOpeningDocumentsInPlace</key><false/>
<key>CFBundleDocumentTypes</key><array><dict>
<key>CFBundleTypeName</key><string>Document</string>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>LSHandlerRank</key><string>Alternate</string>
<key>LSItemContentTypes</key><array>
<string>com.adobe.pdf</string>
<string>org.openxmlformats.wordprocessingml.document</string>
<string>org.openxmlformats.presentationml.presentation</string>
<string>com.microsoft.word.doc</string>
<string>com.microsoft.powerpoint.ppt</string>
<string>net.daringfireball.markdown</string>
<string>org.tug.tex</string>
<string>public.zip-archive</string>
<string>com.memnoter.memink</string>
</array>
</dict></array>
<key>UTExportedTypeDeclarations</key><array>
<dict><key>UTTypeIdentifier</key><string>com.memnoter.file-row</string><key>UTTypeDescription</key><string>Memnoter files list row</string><key>UTTypeConformsTo</key><array><string>public.data</string></array></dict>
</array>
<key>UTImportedTypeDeclarations</key><array>
<dict><key>UTTypeIdentifier</key><string>net.daringfireball.markdown</string><key>UTTypeDescription</key><string>Markdown</string><key>UTTypeConformsTo</key><array><string>public.plain-text</string></array><key>UTTypeTagSpecification</key><dict><key>public.filename-extension</key><array><string>md</string><string>markdown</string></array></dict></dict>
<dict><key>UTTypeIdentifier</key><string>org.tug.tex</string><key>UTTypeDescription</key><string>TeX source</string><key>UTTypeConformsTo</key><array><string>public.plain-text</string></array><key>UTTypeTagSpecification</key><dict><key>public.filename-extension</key><array><string>tex</string></array></dict></dict>
<dict><key>UTTypeIdentifier</key><string>com.memnoter.memink</string><key>UTTypeDescription</key><string>Memnoter handwriting</string><key>UTTypeConformsTo</key><array><string>public.data</string></array><key>UTTypeTagSpecification</key><dict><key>public.filename-extension</key><array><string>memink</string></array></dict></dict>
</array>
</dict></plist>
PLIST
if [ "$CONFIGURATION" != Debug ] || [ -z "${MEMNOTER_EDITOR_DEV_URL:-}" ]; then exit 0; fi
url=${MEMNOTER_EDITOR_DEV_URL%/}
if [[ ! "$url" =~ ^http://[a-zA-Z0-9.-]+:[0-9]+$ ]]; then
  echo 'error: MEMNOTER_EDITOR_DEV_URL must be http://host:port'; exit 1
fi
/usr/libexec/PlistBuddy -c "Add :MemnoterEditorDevURL string $url" "$plist"
/usr/libexec/PlistBuddy -c 'Add :NSLocalNetworkUsageDescription string Connect to the Mac live editor during development.' "$plist"
/usr/libexec/PlistBuddy -c 'Add :NSAppTransportSecurity dict' "$plist"
/usr/libexec/PlistBuddy -c 'Add :NSAppTransportSecurity:NSAllowsArbitraryLoadsInWebContent bool true' "$plist"
