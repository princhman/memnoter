#!/usr/bin/env python3
"""Bound shared-machine build entry points and optional exclusive resources."""
import argparse
from contextlib import ExitStack
import errno
import hashlib
import os
from pathlib import Path
import signal
import subprocess
import sys
import time


def try_lock(path):
    handle = path.open('a+b')
    try:
        if os.name == 'nt':
            import msvcrt
            if not path.stat().st_size:
                handle.write(b'\0')
                handle.flush()
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return handle
    except OSError as error:
        handle.close()
        if error.errno not in (errno.EACCES, errno.EAGAIN):
            raise
        return None


def take(paths, stack):
    while True:
        for path in paths:
            handle = try_lock(path)
            if handle is not None:
                stack.callback(handle.close)
                return
        time.sleep(0.05)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--resource', action='append', default=[])
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command:
        parser.error('a command is required')
    directory = Path(os.environ.get('MEMNOTER_BUILD_SLOTS_DIR', Path.home() / '.cache/memnoter/build-slots'))
    directory.mkdir(parents=True, exist_ok=True)
    child = None
    def forward(signum, _):
        if child is None:
            raise SystemExit(128 + signum)
        if child.poll() is not None:
            return
        if os.name == 'nt':
            child.terminate()
        else:
            try:
                os.killpg(child.pid, signum)
            except ProcessLookupError:
                pass
    for event in (signal.SIGINT, signal.SIGTERM):
        signal.signal(event, forward)
    with ExitStack() as stack:
        if os.environ.get('MEMNOTER_BUILD_SLOT_ACTIVE') != '1':
            # A slot is held by the parent until the complete nested workflow exits.
            take([directory / f'global-{index}' for index in range(3)], stack)
        for resource in sorted(set(args.resource)):
            name = hashlib.sha256(resource.encode()).hexdigest()
            take([directory / f'resource-{name}'], stack)
        child = subprocess.Popen(command, env={**os.environ, 'MEMNOTER_BUILD_SLOT_ACTIVE': '1'},
                                 start_new_session=os.name != 'nt')
        status = child.wait()
        return 128 - status if status < 0 else status


if __name__ == '__main__':
    sys.exit(main())
