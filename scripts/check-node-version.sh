#!/usr/bin/env bash
# Node 版本是否满足前端构建的要求（vite 8 的 engines：^20.19.0 || >=22.12.0）。
#
# 用法：check-node-version.sh <版本号>（`node -v` 的输出，带不带前导 v 都行）
# 退出：0 可用；1 不可用；2 格式非法或没有参数。
# install.sh 与回归钉（distribution.regress.test.ts）都调它，规则只在这里写一次。

set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "用法：$0 <版本号>，例如 24.15.0" >&2
  exit 2
fi

version="${1#v}"

# 三段数字，后面只允许跟以 - 开头的预发布后缀（如 24.0.0-nightly.1）；
# 第四段数字（22.12.0.1）不算版本号。
version_re='^([0-9]+)\.([0-9]+)\.([0-9]+)(-[._0-9A-Za-z]+)?$'
if ! [[ "$version" =~ $version_re ]]; then
  echo "版本号格式非法：${1}（应为主.次.修订，例如 24.15.0）" >&2
  exit 2
fi

# 去掉前导零再比较：带前导零的数在算术里会被当成八进制
major=$((10#${BASH_REMATCH[1]}))
minor=$((10#${BASH_REMATCH[2]}))

if { [ "$major" -eq 20 ] && [ "$minor" -ge 19 ]; } ||
  { [ "$major" -eq 22 ] && [ "$minor" -ge 12 ]; } ||
  [ "$major" -gt 22 ]; then
  echo "node ${1}: 可用"
  exit 0
fi

echo "node ${1}: 不可用（需要 ^20.19.0 || >=22.12.0）"
exit 1
