#!/usr/bin/env bash
# 发布（spec.md §2 分发约束，D8）：把已经过 D1–D5 的产物发成 Release，再把 brew 配方提交回 main。
# 只有 CI 的 release 作业调用。每一步都钉在 src/regress/distribution.regress.test.ts 里
# （假的 gh、本地的 git 远端）；作业外壳用 --rehearse 在 runner 上走一遍。
#
# 用法：publish-release.sh [--rehearse] <tag | next> <产物目录>
#   在 main 的检出里运行：tag 要在本地，origin 指向要发布的仓库。
# 环境：GH_TOKEN    gh 的登录令牌（CI 里给的是 GITHUB_TOKEN）
# 退出：0 已发布（演练：已走通）；1 失败（标准输出末行 FAILED D<n>: 原因）；
# 2 用法错误或前提不成立（标准输出末行 BLOCKED: 原因）。
#
# 中途失败后重跑是安全的，靠三条规矩：
#   - 产物不齐不动手：缺 dmg 或 SHA256SUMS 就在调用 gh 之前退出，不留一个空的 Release。
#   - 资产传完才公开：先建草稿，资产上传成功后再发布。失败时外面看不到没传完的版本。
#   - 重跑不重复建：Release 已存在就只覆盖上传资产；配方内容没变就不提交。
#
# --rehearse：走一遍发布作业而不发布。tag 写 next：按产物里的版本号定 tag 名，建一个草稿、
# 传两个资产，然后把草稿删掉。不公开、不提交配方，半路失败也不留草稿。tag 不需要已经存在，
# 所以版本号改好之后、tag 推上去之前演练得了——那正是要用它的时候。这个 tag 已经有 Release 时
# 拒绝演练：覆盖上传会动到已公开的资产。

set -euo pipefail

usage() {
  echo "用法：$0 [--rehearse] <tag | next> <产物目录>，tag 形如 v2.2.0" >&2
  exit 2
}
blocked() {
  echo "BLOCKED: $1"
  exit 2
}
fail() {
  echo "FAILED $1: $2"
  exit 1
}

rehearse=0
if [ "${1:-}" = "--rehearse" ]; then
  rehearse=1
  shift
fi
[ "$#" -eq 2 ] || usage
tag="$1"
dir="$2"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# gh 在这条路径上不该向人提问
export GH_PROMPT_DISABLED=1

# ---- 前提 ----
if [ "$tag" = next ]; then
  # 演练专用：tag 名按产物里的版本号定
  [ "$rehearse" = 1 ] || usage
  for dmg in "$dir"/cc-pets_*_aarch64.dmg; do
    [ -f "$dmg" ] || fail D8 "产物目录里没有 dmg：$dir"
    tag="v${dmg##*/cc-pets_}"
    tag="${tag%_aarch64.dmg}"
  done
fi
version="${tag#v}"
case "$tag" in
  v[0-9]*) ;;
  *) usage ;;
esac
# 版本号的格式与 update-cask.sh 一致：格式不对就发不出配方，不能等 Release 发出去了才发现
version_re='^[0-9]+\.[0-9]+\.[0-9]+([-._0-9A-Za-z]*)$'
[[ "$version" =~ $version_re ]] || usage
[ -n "${GH_TOKEN:-}" ] || blocked "GH_TOKEN 没有设置，gh 认不了证"
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || blocked "不在 git 检出里，没法提交配方"
tag_is_here=0
if git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null 2>&1; then
  tag_is_here=1
elif [ "$rehearse" != 1 ]; then
  blocked "本地没有 tag ${tag}（检出时要带上 tag）"
fi

# ---- D8：产物齐备才动手 ----
dmg="$dir/cc-pets_${version}_aarch64.dmg"
sums="$dir/SHA256SUMS"
[ -f "$dmg" ] || fail D8 "缺产物：$dmg"
[ -f "$sums" ] || fail D8 "缺产物：$sums"

# ---- D4：发布前再核一次校验和。配方里的 sha256 必须是这份 dmg 的 ----
sha="$(shasum -a 256 "$dmg" | awk '{print $1}')"
listed="$(awk 'NR==1{print $1}' "$sums")"
[ "$sha" = "$listed" ] || fail D4 "校验和不符：文件里是 ${listed}，现算是 ${sha}"
echo "D4 ok: 校验和与镜像一致"

# ---- Release 说明：annotated tag 的说明；没有可用的说明就退回提交列表 ----
notes="$(mktemp)"
# 演练建出来的草稿，半路失败也不能留在仓库里
created=0
cleanup() {
  rm -f "$notes"
  if [ "$rehearse" = 1 ] && [ "$created" = 1 ]; then
    gh release delete "$tag" --yes >/dev/null 2>&1 ||
      echo "警告：演练用的草稿没能删掉，请到 Releases 页手动删：${tag}" >&2
  fi
}
trap cleanup EXIT
if [ "$tag_is_here" = 1 ] && [ "$(git cat-file -t "$tag")" = "tag" ]; then
  # 末尾的空行去掉：tag 的说明自带一个换行，git 列 tag 时再补一个
  git tag -l --format='%(contents)' "$tag" |
    awk 'NF { last = NR } { line[NR] = $0 } END { for (i = 1; i <= last; i++) print line[i] }' >"$notes"
fi
if ! grep -q '[^[:space:]]' "$notes"; then
  if [ "$tag_is_here" = 1 ]; then
    prev="$(git describe --tags --abbrev=0 "${tag}^" 2>/dev/null || true)"
    git log --oneline ${prev:+$prev..}"$tag" >"$notes"
  else
    # tag 还没打（演练）：上一个 tag 之后，到当前检出为止
    prev="$(git describe --tags --abbrev=0 2>/dev/null || true)"
    git log --oneline ${prev:+$prev..}HEAD >"$notes"
  fi
fi

exists=0
if gh release view "$tag" >/dev/null 2>&1; then
  exists=1
fi

# ---- 演练：建草稿 → 传资产 → 删草稿 ----
if [ "$rehearse" = 1 ]; then
  [ "$exists" = 0 ] || fail D8 "演练不动已有的 Release：${tag} 已经有一个"
  # 草稿不要求 tag 已经存在：tag 要等真发布时才打
  gh release create "$tag" --draft --title "cc-pets ${version}（演练）" --notes-file "$notes" ||
    fail D8 "建 Release 失败：${tag}"
  created=1
  gh release upload "$tag" "$dmg" "$sums" --clobber || fail D8 "演练时资产上传失败：${tag}"
  gh release delete "$tag" --yes || fail D8 "演练用的草稿没能删掉：${tag}，请到 Releases 页手动删"
  created=0
  echo "D8 ok: 演练通过——${tag} 的草稿建过、两个资产都传上去了、草稿已删；没有公开，没有提交配方"
  exit 0
fi

# ---- 建（或复用）草稿 → 传资产 → 公开 ----
if [ "$exists" = 0 ]; then
  gh release create "$tag" --verify-tag --draft --title "cc-pets ${version}" --notes-file "$notes" ||
    fail D8 "建 Release 失败：${tag}"
fi
gh release upload "$tag" "$dmg" "$sums" --clobber ||
  fail D8 "资产上传失败：${tag}（还没公开过的留在草稿态），重跑会接着传"
gh release edit "$tag" --draft=false || fail D8 "Release 没能公布：${tag}，重跑即可"

# ---- D6：配方按这份产物的 sha256 生成，由 CI 机器人提交回 main ----
# 配方写进当前检出（$PWD），不是脚本所在的目录：提交要落在检出里
"$script_dir/update-cask.sh" "$version" "$sha" "$PWD/Casks/cc-pets.rb"
cask_note="无变化"
if [ -n "$(git status --porcelain -- Casks/cc-pets.rb)" ]; then
  git add Casks/cc-pets.rb || fail D6 "配方没法加入暂存区"
  git -c user.name="github-actions[bot]" \
    -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
    commit -q -m "brew: cc-pets ${version}" || fail D6 "配方提交失败"
  git push origin HEAD:main || fail D6 "配方推送被拒：main 有新提交时重跑本作业即可"
  cask_note="已提交到 main"
fi
echo "D8 ok: cc-pets ${version} 已发布（dmg 与 SHA256SUMS），配方${cask_note}"
