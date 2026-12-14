#!/usr/bin/env bash
# Tag a release with its notes: scripts/tag-release.sh v1.2.3 notes.md
# The tag message becomes the GitHub release notes (release.yml
# refuses a tag without them). The sync-release branch advances to the tagged
# commit to trigger Workers Builds. Run on the merged release commit on main.
set -euo pipefail
tag=${1:?usage: scripts/tag-release.sh v1.2.3 notes.md}
notes=${2:?usage: scripts/tag-release.sh v1.2.3 notes.md}
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Tag must look like v1.2.3" >&2; exit 1; }
[[ -n "$(tr -d '[:space:]' < "$notes")" ]] || { echo "$notes is empty" >&2; exit 1; }
python3 scripts/ci/check-release-notes.py "$notes"
git fetch origin
commit=$(git rev-parse --verify HEAD^{commit})
if ! git rev-list --first-parent refs/remotes/origin/main | grep -Fx "$commit" >/dev/null; then
  echo "HEAD must be on the first-parent history of origin/main before it can be tagged for release." >&2
  exit 1
fi
version=$(git show "$commit:package.json" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).version')
[[ "${tag#v}" == "$version" ]] || { echo "package.json is $version, not ${tag#v}" >&2; exit 1; }
if [[ "$(git rev-parse --verify --quiet refs/remotes/origin/sync-release)" == "$commit" ]]; then
  echo "sync-release already points to $commit. The tag will not trigger a sync build. If the build failed, retry it from the Cloudflare dashboard." >&2
fi
# verbatim: the default cleanup drops Markdown "## Heading" lines as comments.
{ printf 'Memnoter %s\n\n' "$tag"; cat "$notes"; } | git tag -a --cleanup=verbatim "$tag" "$commit" -F -
tag_ref="refs/tags/$tag"
git for-each-ref --format='%(contents:body)' "$tag_ref"
release_refs=(
  "$tag_ref"
  "${tag_ref}^{commit}:refs/heads/sync-release"
)
if ! git push --atomic origin "${release_refs[@]}"; then
  git tag -d "$tag"
  echo "Release push failed. If sync-release is ahead of this commit, tag a commit that contains it." >&2
  exit 1
fi
