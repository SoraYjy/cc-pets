#!/usr/bin/env bash
# 把打好的 cc-pets.app 装进目标目录，替换而不是合并。scripts/install.sh 的最后一步。
#
# 用法：install-app.sh <cc-pets.app> <目标目录>
# 退出：0 已装好（标准输出末行 installed <路径>）；1 没装上，原来装的那份原封不动；
# 2 用法错误或前提不成立（标准输出末行 BLOCKED: 原因）。
#
# 直接往已有的 cc-pets.app 里拷是「合并」：旧版本里有、新版本里没有的文件会留下；
# 目标里有写不了的文件时拷到一半失败，留下一个新旧混杂的包。这里先拷到旁边，
# 核对无误才换上去：换的过程只是两次改名，没有中间态。

set -euo pipefail

usage() {
  echo "用法：$0 <cc-pets.app> <目标目录>" >&2
  exit 2
}
blocked() {
  echo "BLOCKED: $1"
  exit 2
}

[ "$#" -eq 2 ] || usage
src="$1"
target="$2"
[ -d "$src" ] || blocked "找不到 $src"
[ -n "$target" ] || usage
mkdir -p "$target"

stage="$target/.cc-pets.app.new"
old="$target/.cc-pets.app.old"
# 上一次失败可能留下这两个名字
rm -rf "$stage" "$old"

# 拷贝失败，或拷完对不上，都算没拷全：这一步的承诺是「要么整个换新，要么不换」
if ! ditto "$src" "$stage" || ! diff -r "$src" "$stage" >/dev/null 2>&1; then
  rm -rf "$stage"
  echo "没拷全：${src} → ${target}，装着的那份没有动" >&2
  exit 1
fi

[ ! -d "$target/cc-pets.app" ] || mv "$target/cc-pets.app" "$old"
mv "$stage" "$target/cc-pets.app"
rm -rf "$old"
echo "installed $target/cc-pets.app"
