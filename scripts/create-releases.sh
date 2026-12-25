#!/usr/bin/env bash
# 为所有尚未创建 GitHub Release 的 v* tag 创建 Release：
#   - notes 来自 CHANGELOG.md（scripts/release-notes.py）
#   - 附件：Open VSX 上已发布的同版本 vsix（未发布到市场的 tag 则只有 notes）
# 需要 GH_TOKEN（Actions 中为 secrets.GITHUB_TOKEN，permissions: contents: write）。
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v gh >/dev/null 2>&1; then
  echo "gh CLI not found" >&2
  exit 1
fi

git fetch --tags --force >/dev/null 2>&1 || true
latest="$(git tag -l 'v*' | sort -V | tail -n 1)"
echo "latest tag: $latest"

for tag in $(git tag -l 'v*' | sort -V); do
  ver="${tag#v}"
  if gh release view "$tag" >/dev/null 2>&1; then
    echo "skip $tag (release already exists)"
    continue
  fi

  notes="$(mktemp)"
  python3 scripts/release-notes.py "$ver" > "$notes"

  vsix="code-insight-${ver}.vsix"
  url="https://open-vsx.org/api/cinsight/code-insight/${ver}/file/cinsight.code-insight-${ver}.vsix"
  args=(--title "Code Insight ${ver}" --notes-file "$notes")
  if [ "$tag" = "$latest" ]; then
    args+=(--latest)
  fi

  if curl -fsSL --retry 3 --max-time 120 "$url" -o "$vsix" && [ -s "$vsix" ]; then
    echo "creating $tag with asset $vsix"
    gh release create "$tag" "$vsix" "${args[@]}"
    rm -f "$vsix"
  else
    echo "no Open VSX vsix for $tag; creating notes-only release"
    rm -f "$vsix"
    gh release create "$tag" "${args[@]}"
  fi
  rm -f "$notes"
done
echo "done"
