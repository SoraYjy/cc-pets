#!/usr/bin/env bash
# 唯一的「怎么出一个发布包」。CI（release.yml）与本机（install.sh）都调它，
# 两边出的是同一种包、过同一套自检。
#
# 用法：build-release.sh <输出目录>
# 退出：0 成功；1 失败（stderr 说明原因）；2 用法错误。
# 成功时标准输出末四行：
#   version <版本>
#   sha256 <校验和>
#   dmg <路径>
#   sums <路径>
# 输出目录里是 cc-pets_<版本>_<架构段>.dmg 与 SHA256SUMS。
#
# 为什么要分两步打包：Tauri 的 dmg 默认靠 Finder 跑 AppleScript 排图标，
# 慢而且会超时。打包器在 CI=true 时会跳过这一步（--skip-jenkins），
# 产物只是少了自定义图标位置。本机也带 CI=true，和 CI 的命令完全一样。

set -euo pipefail

usage() {
  echo "用法：$0 <输出目录>" >&2
  exit 2
}

fail() {
  echo "打包失败：$1" >&2
  exit 1
}

[ "$#" -eq 1 ] || usage
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo"

# ---- 版本（D7：四处不一致在这里就停）----
version_out="$(scripts/check-versions.sh)" || {
  echo "$version_out" >&2
  fail "版本号不一致（D7）"
}
version="$(printf '%s\n' "$version_out" | sed -n 's/^version //p')"

# ---- 架构段：Tauri 给产物起名用的就是它 ----
case "$(uname -m)" in
  arm64) arch="aarch64" ;;
  x86_64) arch="x64" ;;
  *) fail "不支持的架构：$(uname -m)" ;;
esac

# ---- 构建与打包 ----
npm run tauri build -- --bundles app
CI=true npm run tauri -- bundle --bundles dmg

dmg="$repo/src-tauri/target/release/bundle/dmg/cc-pets_${version}_${arch}.dmg"
[ -f "$dmg" ] || fail "没有产出 $dmg"

# ---- 收集产物并自检（D1–D4）----
out_dir="$1"
mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd)"
name="cc-pets_${version}_${arch}.dmg"
cp "$dmg" "$out_dir/$name"
(
  cd "$out_dir"
  shasum -a 256 "$name" >SHA256SUMS
)
scripts/verify-bundle.sh "$out_dir/$name" "$version" --sums "$out_dir/SHA256SUMS"

echo "version $version"
echo "sha256 $(awk 'NR==1{print $1}' "$out_dir/SHA256SUMS")"
echo "dmg $out_dir/$name"
echo "sums $out_dir/SHA256SUMS"
