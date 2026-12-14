#!/usr/bin/env bash
# Release an urgent sync fix: scripts/release-sync.sh <commit>
# Only the user runs this script. Agents never run it.
set -euo pipefail
target=${1:?usage: scripts/release-sync.sh <commit>}

git fetch --prune origin
commit=$(git rev-parse --verify --end-of-options "$target^{commit}")
if ! git merge-base --is-ancestor "$commit" refs/remotes/origin/main; then
  echo "$commit must be on origin/main." >&2
  exit 1
fi

range=$commit
if git show-ref --verify --quiet refs/remotes/origin/sync-release; then
  if ! git merge-base --is-ancestor refs/remotes/origin/sync-release "$commit"; then
    echo "sync-release could not advance to $commit. Its update must be a fast-forward." >&2
    exit 1
  fi
  range="refs/remotes/origin/sync-release..$commit"
fi

git --no-pager log --oneline "$range" -- apps/sync
printf 'Advance sync-release to %s? Type y to confirm: ' "$commit" >&2
if ! IFS= read -r confirmation || [[ "$confirmation" != y ]]; then
  echo 'Aborted.' >&2
  exit 1
fi

if ! git push origin "$commit:refs/heads/sync-release"; then
  echo "sync-release could not advance to $commit. Its update must be a fast-forward." >&2
  exit 1
fi
