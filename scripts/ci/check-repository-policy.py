#!/usr/bin/env python3
"""Validate repository-owned contracts without network access."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys


BRANCH = re.compile(r'(?:main|(?P<issue>(?:pri|mem)-[1-9]\d*)-[a-z0-9]+(?:-[a-z0-9]+)*|'
                    r'(?:fix|feat|chore|docs)/[a-z0-9]+(?:-[a-z0-9]+)*|'
                    r'batch/\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*|'
                    r'release/v\d+\.\d+\.\d+|dependabot/[A-Za-z0-9_./-]+)')
CONTRACT = 'apps/sync/test/fixtures/protocol.json'


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


def compatibility(current, released):
    problems = []
    for field in ('version', 'oldestVersion'):
        if type(current.get(field)) is not int:
            return [f'Protocol {field} must be an integer']
    # The PDF ownership capability is versioned separately so the existing
    # client can still connect at the baseline version during the rollout.
    current_max = current.get('ownershipMovesVersion', current['version'])
    released_max = released.get('ownershipMovesVersion', released['version'])
    if type(current_max) is not int or current_max < current['version']:
        return ['Protocol ownershipMovesVersion must be an integer at or above version']
    if (current['oldestVersion'] != released['oldestVersion']
            or not current['oldestVersion'] <= released['version'] <= current['version']
            or current_max < released_max):
        problems.append('Keep the released protocol floor and support the latest released client')
    # These values are independently read from the released tag, not a second
    # copy of the proposed fixture. Existing clients send their old wire values.
    for field in ('protocol', 'authPrefix', 'PING', 'PONG', 'closePolicy', 'closeSignedOut', 'fileAadPrefix'):
        if current.get(field) != released.get(field):
            problems.append(f'Released wire field {field} changed')
    for field in ('format', 'length'):
        if current.get('blobRef', {}).get(field) != released['blobRef'][field]:
            problems.append(f'Released blob-reference {field} changed')
    for field in ('doc', 'text'):
        if current.get('keyCheck', {}).get(field) != released['keyCheck'][field]:
            problems.append(f'Released key-check {field} changed')
    for field in ('clientFrames', 'serverFrames'):
        if not set(released[field]) <= set(current.get(field, [])):
            problems.append(f'Released {field} removed')
    for name, path in released['paths'].items():
        if current.get('paths', {}).get(name) != path:
            problems.append(f'Released endpoint {name} changed or removed')
    for name, value in released.items():
        if name.startswith('MAX_') and current.get(name, 0) < value:
            problems.append(f'Released request limit {name} reduced')
    wire = ('protocol', 'authPrefix', 'clientFrames', 'serverFrames', 'paths', 'fileAadPrefix')
    changed = any(current.get(k) != released.get(k) for k in wire)
    changed |= any(current.get('blobRef', {}).get(k) != released['blobRef'][k] for k in ('format', 'length'))
    changed |= any(current.get(k) != released.get(k) for k in set(current) | set(released) if k.startswith('MAX_'))
    if changed and current_max <= released_max:
        problems.append('A wire-contract change must increment version')
    return problems


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--branch', default='')
    parser.add_argument('--released-ref')
    parser.add_argument('--head', default='HEAD')
    args = parser.parse_args()
    found = []
    if args.branch:
        branch = BRANCH.fullmatch(args.branch)
        if not branch:
            found.append('Branch must use pri-N-slug, mem-N-slug, fix/feat/chore/docs/slug, batch/YYYY-MM-DD-slug or release/vX.Y.Z')
        elif issue := branch.group('issue'):
            issue = issue.upper()
            message = git('show', '-s', '--format=%B', args.head)
            if not re.search(rf'\b(?:Fixes|Refs) {issue}\b(?!-)', message):
                found.append(f'Issue-branch commits must preserve Fixes or Refs {issue}')
    files = git('ls-files', '-z').split('\0')
    for file in files:
        if Path(file).name.lower() in ('plan.md', 'plans.md'):
            found.append(f'{file}: local agent plans must not be tracked')
    tags = git('tag', '--merged', 'HEAD', '--sort=-version:refname').splitlines()
    ref = args.released_ref or next((tag for tag in tags if re.fullmatch(r'v\d+\.\d+\.\d+', tag)), None)
    if not ref:
        found.append('No released version tag available; fetch tags to check released-client compatibility')
    else:
        current = json.loads(Path(CONTRACT).read_text())
        released = json.loads(git('show', f'{ref}:{CONTRACT}'))
        found += compatibility(current, released)
    for problem in found:
        print(problem, file=sys.stderr)
    return bool(found)


if __name__ == '__main__':
    sys.exit(main())
