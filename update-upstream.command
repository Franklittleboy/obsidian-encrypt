#!/bin/bash
# Double-click on macOS, or run ./update-upstream.command from a terminal.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
fail() { echo "更新停止。$*" >&2; exit 1; }

check_personal() {
  [[ "$(git branch --show-current)" == personal ]] || fail "请先切换到 personal 分支。"
  [[ -z "$(git status --porcelain)" ]] || fail "工作区有未提交的改动，请先保存或提交。"
}
check_personal
base=$(git rev-parse HEAD)
if command -v npm >/dev/null && command -v node >/dev/null; then
  npm_cmd=(npm)
else
  # This Mac also has a standalone Node runtime and a Corepack-cached npm.
  export PATH="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:$PATH"
  npm_cli="$HOME/.cache/node/corepack/v1/npm/11.6.2/bin/npm-cli.js"
  [[ -f "$npm_cli" ]] && command -v node >/dev/null || fail "请安装 Node.js 24 和 npm。"
  npm_cmd=(node "$npm_cli")
fi
tag=$(gh release view --repo meld-cp/obsidian-encrypt --json tagName --jq .tagName) ||
  fail "无法查询上游正式版，请检查网络及 gh auth status。"
[[ "$tag" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "无法识别上游版本 ${tag}。"
echo "上游正式版 ${tag}，正在检查合并和构建。"
git fetch --no-tags upstream "refs/tags/$tag:refs/tags/$tag" || fail "无法获取上游标签，请检查网络、upstream 和本地同名标签。"

# Keep dependency installs, unverified merges and build outputs out of the live checkout.
if [[ "$(uname)" == Darwin ]]; then export TMPDIR=/private/tmp; fi
work=$(mktemp -d "${TMPDIR:-/tmp}/meld-upgrade.XXXXXXXX")
git worktree add --detach "$work" "$base"
trap 'git worktree remove "$work" || echo "请检查临时工作树 $work"' EXIT
if ! git -C "$work" merge --no-edit --no-ff "$tag"; then
  git -C "$work" merge --abort 2>/dev/null || true
  fail "合并失败，请检查上方冲突信息。personal 未变。"
fi
(
  cd "$work"
  "${npm_cmd[@]}" ci --prefer-offline --ignore-scripts --no-audit --no-fund
  "${npm_cmd[@]}" run lint
  if [[ "$(uname)" == Linux ]]; then
    "${npm_cmd[@]}" test
  else
    # Upstream's smoke harness explicitly requires Linux.
    "${npm_cmd[@]}" test -- --exclude tests/smoke-harness.test.mjs
  fi
  "${npm_cmd[@]}" run build
  # Package separately so installing an update never replaces the store plugin.
  cd "dist/meld-encrypt-${tag#v}"
  mv meld-encrypt meld-encrypt-personal
  node --input-type=module <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
const path = 'meld-encrypt-personal/manifest.json';
const manifest = JSON.parse(readFileSync(path, 'utf8'));
if (manifest.id !== 'meld-encrypt') throw new Error('Unexpected upstream plugin ID');
manifest.id = 'meld-encrypt-personal';
manifest.name = 'Meld Encrypt (Personal)';
manifest.description = 'Personal build with auto-lock and optional Touch ID or Windows Hello for whole encrypted notes. Disable Meld Encrypt before enabling this plugin.';
writeFileSync(path, JSON.stringify(manifest, null, '\t') + '\n');
NODE
  zip -q ../personal.zip meld-encrypt-personal/{main.js,styles.css,manifest.json}
)
candidate=$(git -C "$work" rev-parse HEAD)
archive="$work/dist/personal.zip"
unzip -tq "$archive"
check_personal
[[ "$(git rev-parse HEAD)" == "$base" ]] || fail "构建期间分支已变化，请重试。"
mkdir -p dist
package="dist/meld-encrypt-personal-${tag#v}-side-by-side-${candidate:0:8}.zip"
cp -n "$archive" "$package"
git merge --ff-only "$candidate"
echo "验证通过。安装包位于 $PWD/$package"
echo "未自动安装或推送。旧版安装包保留在 dist 目录中。"
