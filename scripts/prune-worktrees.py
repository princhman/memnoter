#!/usr/bin/env python3
"""Remove only idle, clean, unlocked worktrees whose commits are on origin/main."""
import argparse
from pathlib import Path
import subprocess
import sys
import time


def git(*args, cwd=None):
    return subprocess.check_output(['git', *args], cwd=cwd, stderr=subprocess.DEVNULL).decode().strip()


def busy_directories():
    result = subprocess.run(['lsof', '-d', 'cwd', '-Fn'], capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError('Cannot inspect running processes; refusing to remove worktrees')
    return [Path(line[1:]).resolve() for line in result.stdout.splitlines() if line.startswith('n')]


def in_tree(path, root):
    return path == root or root in path.parents


def reason_to_keep(path, primary, locked, busy):
    if path == primary:
        return 'primary checkout'
    if locked:
        return 'locked worktree'
    if any(in_tree(directory, path) for directory in busy):
        return 'a process is running inside it'
    if git('status', '--porcelain', '--untracked-files=all', cwd=path):
        return 'uncommitted changes'
    head = git('rev-parse', 'HEAD', cwd=path)
    merged = subprocess.run(['git', 'merge-base', '--is-ancestor', head, 'origin/main'],
                            cwd=path, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if merged.returncode:
        return 'commits not merged into origin/main'
    gitdir = Path(git('rev-parse', '--absolute-git-dir', cwd=path))
    touched = [candidate.stat().st_mtime for candidate in (gitdir / 'HEAD', gitdir / 'logs/HEAD') if candidate.exists()]
    if touched and max(touched) > time.time() - 3600:
        return 'checked out or committed within the last hour'
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    raw = subprocess.check_output(['git', 'worktree', 'list', '--porcelain', '-z']).decode()
    records, record = [], {}
    for item in raw.split('\0'):
        if not item:
            if record:
                records.append(record)
                record = {}
        else:
            key, _, value = item.partition(' ')
            record[key] = value
    if record:
        records.append(record)
    primary = Path(records[0]['worktree']).resolve()
    busy = busy_directories()
    removed = 0
    for record in records:
        path = Path(record['worktree']).resolve()
        if not path.exists():
            print(f'keep     {path} (missing directory; metadata left intact)')
            continue
        reason = reason_to_keep(path, primary, 'locked' in record, busy)
        if reason:
            print(f'keep     {path} ({reason})')
            continue
        if not args.apply:
            print(f'removable {path}')
            continue
        # Recheck process state immediately before removal. Never use --force:
        # Git must reject a concurrent edit even after our clean-tree check.
        reason = reason_to_keep(path, primary, 'locked' in record, busy_directories())
        if reason:
            print(f'keep     {path} ({reason})')
            continue
        subprocess.run(['git', 'worktree', 'remove', str(path)], check=True)
        removed += 1
        print(f'removed  {path}')
    print(f'{removed} removed')


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
