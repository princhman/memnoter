#!/bin/bash
# Run the desktop dev build against a fresh copy of the user's real notes, so a
# branch can never migrate or rewrite the database that /Applications/Memnoter.app
# uses. (On 2026-11-09 a build from main moved main.db to schema 7 and the
# installed 0.1.3 app then refused to start.)
#
#   bun run dev:copy                 copy real data, then `tauri dev` on the copy
#   bun run dev:copy --keep          reuse the previous copy instead of refreshing it
#   bun run dev:copy --empty         start with disposable test data, without reading real notes
#   bun run dev:copy --no-launch     only make the copy and print its path
#   MEMNOTER_COPY_DIR=/fresh/path bun run dev:copy --offline-from /path/to/current/dev-copy
#
# --offline-from takes a private snapshot of an existing development vault and
# permanently disables sync in the snapshot. Reopen with --keep and the same
# MEMNOTER_COPY_DIR. Regular copies use a separate credential store.
# MEMNOTER_DATA_DIR only works in debug builds; release builds always use the
# real data dir.
set -euo pipefail
cd "$(dirname "$0")/.."

real="$HOME/Library/Application Support/com.vladyslavnalyvaiko.memnoter"
legacy="$HOME/Library/Application Support/com.vladyslavnalyvaiko.notes"
copy="${MEMNOTER_COPY_DIR:-$HOME/Library/Application Support/memnoter-dev-copy}"
offline_marker=.memnoter-offline-preview
offline_from=
keep=false
launch=true
empty=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --keep) keep=true ;;
    --empty) empty=true ;;
    --no-launch) launch=false ;;
    --offline-from)
      if [ "$#" -lt 2 ] || [ -z "$2" ] || [ -n "$offline_from" ]; then
        echo "Specify one source directory after --offline-from" >&2; exit 2
      fi
      offline_from="$2"
      shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

# Resolve aliases before any destructive refresh, including paths that would
# contain the production vault or live inside it.
python3 - "$real" "$legacy" "$copy" "$offline_from" <<'PYSAFE'
from pathlib import Path
import sys

def contains(parent, child):
    if parent == child or parent in child.parents:
        return True
    return parent.exists() and any(path.exists() and parent.samefile(path) for path in (child, *child.parents))

def overlaps(first, second):
    return contains(first, second) or contains(second, first)

real, legacy, copy = (Path(value).resolve() for value in sys.argv[1:4])
source = Path(sys.argv[4]).resolve(strict=True) if sys.argv[4] else None
for production in (real, legacy):
    if overlaps(copy, production):
        raise SystemExit("The development copy must be separate from the production vault")
    if source is not None:
        source_db = source / "main.db"
        production_db = production / "main.db"
        if overlaps(source, production) or (
            source_db.is_file() and production_db.is_file() and source_db.samefile(production_db)
        ):
            raise SystemExit("The offline source must be separate from the production vault")
if source is not None and overlaps(copy, source):
    raise SystemExit("The offline preview must be separate from its source vault")
PYSAFE

if [ -n "$offline_from" ] || [ -e "$copy/$offline_marker" ] || [ -L "$copy/$offline_marker" ]; then
  if [ "$empty" = true ] || [ "${MEMNOTER_QUESTION_BANK_DEV:-}" = 1 ]; then
    echo "Offline previews use their own vault and marker" >&2; exit 2
  fi
  if [ -n "$offline_from" ] && { [ -z "${MEMNOTER_COPY_DIR:-}" ] || [ "$keep" = true ]; }; then
    echo "Choose a fresh MEMNOTER_COPY_DIR for --offline-from; use --keep only to reopen it" >&2; exit 2
  fi
  copy=$(python3 - "$copy" "$offline_from" "$offline_marker" "$keep" <<'PYOFFLINE'
from contextlib import closing
from pathlib import Path
import os
import shutil
import sqlite3
import subprocess
import sys

copy_arg, source_arg, marker_name, keep = sys.argv[1:]
copy_path = Path(copy_arg)
copy = copy_path.resolve()
marker = copy / marker_name
if not source_arg:
    if keep != "true":
        raise SystemExit("Use --keep to reopen an offline preview")
    if marker.is_symlink() or not marker.is_file() or marker.read_text().rstrip("\r\n") != str(copy):
        raise SystemExit("The offline preview marker must match its canonical directory")
    if not (copy / "main.db").is_file() or (copy / "main.db").is_symlink():
        raise SystemExit("The offline preview database is missing or points outside the copy")
    print(copy)
    sys.exit(0)

source = Path(source_arg).resolve(strict=True)
source_db = source / "main.db"
if not source_db.is_file() or any((source / name).is_symlink() for name in ("main.db", "main.db-wal", "main.db-shm")):
    raise SystemExit("Choose a development source with its own SQLite database")
if copy_path.is_symlink() or copy.exists():
    raise SystemExit("Choose a fresh MEMNOTER_COPY_DIR for --offline-from")

copy.parent.mkdir(parents=True, exist_ok=True)
copy.mkdir(mode=0o700)
try:
    with closing(sqlite3.connect(source_db.as_uri() + "?mode=ro", uri=True)) as original:
        with closing(sqlite3.connect(copy / "main.db")) as snapshot:
            original.backup(snapshot)
            with snapshot:
                snapshot.execute("create table if not exists sync_state (key TEXT PRIMARY KEY, value)")
                snapshot.execute("insert or ignore into sync_state (key, value) values ('offline_preview', 1)")
    for name in ("files", "documents"):
        directory = source / name
        if directory.is_symlink():
            raise ValueError(f"Attachment directory is a symlink: {name}")
        if directory.exists():
            if not directory.is_dir():
                raise ValueError(f"Expected an attachment directory: {name}")
            # Clone on APFS and fall back to a full copy. Preserve symlinks
            # during the copy so they can be rejected without following them.
            target = copy / name
            cloned = subprocess.run(["cp", "-RcP", directory, target], stderr=subprocess.DEVNULL)
            if cloned.returncode:
                if target.exists():
                    shutil.rmtree(target)
                shutil.copytree(directory, target, symlinks=True)
            for root, dirs, files in os.walk(target):
                for entry in dirs + files:
                    path = Path(root, entry)
                    if path.is_symlink() or not (path.is_dir() or path.is_file()):
                        raise ValueError(f"Unsupported attachment entry: {path.relative_to(copy)}")
    marker.write_text(f"{copy}\n")
except BaseException:
    shutil.rmtree(copy)
    raise
print(copy)
PYOFFLINE
  )
  echo "Offline preview: $copy (sync permanently disabled)"
  [ "$launch" = true ] || exit 0
  MEMNOTER_DATA_DIR="$copy" exec bun run tauri dev
fi

if [ "${MEMNOTER_QUESTION_BANK_DEV:-}" = 1 ] && [ "$empty" != true ] && [ ! -f "$copy/.question-bank-development" ]; then
  echo "Question banks require a fresh --empty development vault" >&2; exit 1
fi
if [ "$empty" = true ]; then
  if [ -e "$copy" ]; then echo "Choose a fresh directory for --empty" >&2; exit 1; fi
  mkdir -p "$copy"
elif [ "$keep" = false ] || [ ! -f "$copy/main.db" ]; then
  if [ ! -f "$real/main.db" ]; then
    echo "No real data at $real; starting with an empty copy." >&2
    rm -rf "$copy" && mkdir -p "$copy"
  else
    rm -rf "$copy" && mkdir -p "$copy"
    # sqlite3 .backup takes a consistent snapshot even while the real app is
    # open and writing (main.db-wal included).
    sqlite3 "$real/main.db" ".backup '$copy/main.db'"
    for dir in files documents; do
      # -c clones on APFS, so this is instant and takes no extra space.
      [ -d "$real/$dir" ] && cp -Rc "$real/$dir" "$copy/$dir" 2>/dev/null || cp -R "$real/$dir" "$copy/$dir" 2>/dev/null || true
    done
  fi
fi

if [ "${MEMNOTER_QUESTION_BANK_DEV:-}" = 1 ]; then
  if [ "$empty" != true ] && [ ! -f "$copy/.question-bank-development" ]; then
    echo "Question banks require a fresh --empty development vault" >&2; exit 1
  fi
  (cd "$copy" && pwd -P) > "$copy/.question-bank-development"
fi

version=$(sqlite3 "$copy/main.db" "PRAGMA user_version" 2>/dev/null || echo "?")
echo "Dev data: $copy (schema $version)"
[ "$launch" = true ] || exit 0
MEMNOTER_DATA_DIR="$copy" exec bun run tauri dev
