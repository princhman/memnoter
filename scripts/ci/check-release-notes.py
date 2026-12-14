#!/usr/bin/env python3
"""Reject empty release notes and issue references GitHub would mislink."""
from pathlib import Path
import re
import sys


def main():
    body = sys.stdin.read() if sys.argv[1] == '-' else Path(sys.argv[1]).read_text()
    if not body.strip():
        print('Release notes must not be empty', file=sys.stderr)
        return 1
    invalid = re.findall(r'(?<!\w)(?:PRI-\d+|#\d+)\b', body, re.IGNORECASE)
    if invalid:
        print('Use parenthesized issue numbers in release notes, for example (316): '
              + ', '.join(sorted(set(invalid))), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
