#!/usr/bin/env python3
"""Content receipts shared by native build and install entry points."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
FRAMEWORK = ROOT / 'apps/ios/MemnoterCore/MemnoterFFI.xcframework'
RECEIPT = FRAMEWORK / 'memnoter-build-inputs.json'
INPUTS = {
    'core': ('crates/', 'Cargo.toml', 'Cargo.lock', '.cargo/',
             'scripts/build-ios-core.sh', 'scripts/ios-build-inputs.py', 'scripts/with-build-slot.py'),
    'web': ('apps/shared-ui/', 'patches/', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
            'package.json', 'scripts/build-ios-web.sh', 'scripts/generate-bridge-protocol.mjs'),
    'native': ('apps/ios/Sources/', 'apps/ios/Resources/Assets.xcassets/',
               'apps/ios/Resources/PrivacyInfo.xcprivacy', 'apps/ios/project.yml',
               'apps/ios/MemnoterCore/Package.swift', 'apps/apple-shared/',
               'package.json', 'scripts/ios-install.sh', 'scripts/sync-version.mjs'),
}


def digest(paths):
    result = hashlib.sha256()
    for path in sorted(set(paths)):
        result.update(path.relative_to(ROOT).as_posix().encode() + b'\0')
        result.update(path.read_bytes() if path.is_file() else b'<missing>')
        result.update(b'\0')
    return result.hexdigest()


def inputs(kind):
    names = subprocess.check_output(
        ['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], cwd=ROOT
    ).decode().split('\0')
    return digest(ROOT / name for name in names if name and any(
        name.startswith(prefix) if prefix.endswith('/') else name == prefix
        for prefix in INPUTS[kind]))


def artifacts():
    files = list(FRAMEWORK.rglob('*')) + list(
        (ROOT / 'apps/ios/MemnoterCore/Sources').rglob('*'))
    return digest(path for path in files if path.is_file() and path != RECEIPT)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('hash', 'assert', 'stamp', 'check', 'check-generated', 'check-clean'))
    parser.add_argument('kind', choices=INPUTS, nargs='?')
    parser.add_argument('expected', nargs='?')
    args = parser.parse_args()
    if args.operation == 'check-clean':
        dirty = subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=ROOT)
        if dirty and os.environ.get('MEMNOTER_ALLOW_DIRTY_BUILD') != '1':
            raise SystemExit('Native device builds require a clean named commit. Commit your changes, or explicitly allow a dirty build with MEMNOTER_ALLOW_DIRTY_BUILD=1.')
        return
    if args.operation == 'check-generated':
        names = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).decode().split('\0')
        generated = [name for name in names if re.match(
            r'apps/ios/(?:MemnoterCore/(?:Sources/|[^/]+\.xcframework/)|'
            r'[^/]+\.xcodeproj/|build[^/]*/|Resources/Web/|Version\.xcconfig$)', name)]
        if generated:
            raise SystemExit('Generated iOS build products must not be tracked: ' + ', '.join(generated))
        return
    if args.kind is None:
        parser.error('a build input kind is required')
    current = inputs(args.kind)
    if args.operation == 'hash':
        print(current)
    elif args.operation == 'assert':
        if current != args.expected:
            raise SystemExit(f'{args.kind} sources changed during the build; rebuild before installing')
    elif args.kind != 'core':
        parser.error('only core artifacts are reused between installs')
    elif args.operation == 'stamp':
        if current != args.expected:
            raise SystemExit('core sources changed during the build; refusing a stale receipt')
        if not (FRAMEWORK / 'Info.plist').is_file() or not list(
                (ROOT / 'apps/ios/MemnoterCore/Sources').glob('**/*.swift')):
            raise SystemExit('Incomplete iOS core artifacts')
        RECEIPT.write_text(json.dumps({'source': current, 'artifacts': artifacts()}) + '\n')
    else:
        try:
            receipt = json.loads(RECEIPT.read_text())
        except (OSError, ValueError):
            raise SystemExit(1)
        if receipt != {'source': current, 'artifacts': artifacts()}:
            raise SystemExit(1)


if __name__ == '__main__':
    main()
