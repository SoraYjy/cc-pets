#!/usr/bin/env bash
# 版本一致性（spec.md §2 分发约束，D7）。
#
# 用法：check-versions.sh [<仓库根>] [<tag>]
# 退出：0 四处产品版本号一致（给了 tag 时还要等于 v + 版本）；1 不一致
# （标准输出末行 FAILED D7: 原因，点名对不上的文件）；2 用法错误。
# 第一行输出「version <版本>」——build-release.sh 与 release.yml 都从这里取版本。
#
# 四处：package.json、src-tauri/tauri.conf.json、src-tauri/Cargo.toml、
# src-tauri/Cargo.lock 里本包那一项。package-lock.json 的根版本与产品无关，不查。
# 全部用文本解析，不依赖 node 或 cargo。

set -euo pipefail

usage() {
  echo "用法：$0 [<仓库根>] [<tag>]" >&2
  exit 2
}

fail() {
  echo "FAILED D7: $1"
  exit 1
}

[ "$#" -le 2 ] || usage
repo="${1:-}"
[ -n "$repo" ] || repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tag="${2:-}"

pkg_json="$repo/package.json"
conf_json="$repo/src-tauri/tauri.conf.json"
cargo_toml="$repo/src-tauri/Cargo.toml"
cargo_lock="$repo/src-tauri/Cargo.lock"
for f in "$pkg_json" "$conf_json" "$cargo_toml" "$cargo_lock"; do
  [ -f "$f" ] || fail "找不到 $f"
done

# JSON 文件：取第一处 "version": "…"（两份文件里它都是最外层的那个版本号）
json_version() {
  sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$1" | head -n 1
}

v_pkg="$(json_version "$pkg_json")"
[ -n "$v_pkg" ] || fail "package.json 里读不到版本号"
echo "version $v_pkg"

v_conf="$(json_version "$conf_json")"
v_toml="$(sed -n 's/^version *= *"\([^"]*\)".*/\1/p' "$cargo_toml" | head -n 1)"
pkg_name="$(sed -n 's/^name *= *"\([^"]*\)".*/\1/p' "$cargo_toml" | head -n 1)"
[ -n "$pkg_name" ] || fail "src-tauri/Cargo.toml 里读不到包名"
# 锁文件：本包那一项的 name 行之后的第一处 version
v_lock="$(awk -v entry="name = \"$pkg_name\"" '
  $0 == entry { found = 1; next }
  found && /^version = / { gsub(/"/, "", $3); print $3; exit }
' "$cargo_lock")"

check() {
  # $1 = 文件（相对仓库根，写进报错）  $2 = 读到的版本
  if [ -z "$2" ]; then
    fail "$1 里读不到版本号"
  fi
  if [ "$2" != "$v_pkg" ]; then
    # 变量后面紧跟全角标点要加花括号：bash 3.2 会把多字节字符吞进变量名
    fail "${1} 是 ${2}，与 package.json 的 $v_pkg 不一致"
  fi
}
check "src-tauri/tauri.conf.json" "$v_conf"
check "src-tauri/Cargo.toml" "$v_toml"
check "src-tauri/Cargo.lock" "$v_lock"

if [ -n "$tag" ] && [ "$tag" != "v$v_pkg" ]; then
  fail "tag $tag 与版本 $v_pkg 不符"
fi
