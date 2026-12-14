#!/usr/bin/env bash
# Release an urgent sync fix: scripts/release-sync.sh <commit>
# Only the user runs this script. Agents never run it.
set -euo pipefail
target=${1:?usage: scripts/release-sync.sh <commit>}

git fetch --prune origin
commit=$(git rev-parse --verify --end-of-options "$target^{commit}")
if ! git rev-list --first-parent refs/remotes/origin/main | grep -Fx "$commit" >/dev/null; then
  echo "$commit must be on the first-parent history of origin/main." >&2
  exit 1
fi

range=$commit
if current=$(git rev-parse --verify --quiet refs/remotes/origin/sync-release); then
  if [[ "$current" == "$commit" ]]; then
    echo "sync-release already points to $commit. If the build failed, retry it from the Cloudflare dashboard." >&2
    exit 1
  fi
  if ! git merge-base --is-ancestor "$current" "$commit"; then
    echo "sync-release could not advance to $commit. Its update must be a fast-forward." >&2
    exit 1
  fi
  range="$current..$commit"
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
