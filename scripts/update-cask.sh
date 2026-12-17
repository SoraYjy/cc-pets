#!/usr/bin/env bash
# 生成 Homebrew 配方（spec.md §2 分发约束，D6）。
#
# 用法：update-cask.sh <版本> <sha256> [<输出文件>]
# 输出文件缺省为 <仓库根>/Casks/cc-pets.rb，父目录不存在就建。
# 退出：0 已写入；2 版本号或校验和格式非法、参数个数不对。
#
# 整文件重写，同样的输入得到逐字节相同的结果——发布作业每次都跑它，
# 没有变化就不会产生提交。主仓库自己当 tap（brew tap 带地址）。
#
# 不去掉隔离属性：首次打开走「仍要打开」，与 dmg 安装一致。

set -euo pipefail

usage() {
  echo "用法：$0 <版本> <sha256> [<输出文件>]" >&2
  exit 2
}

[ "$#" -ge 2 ] && [ "$#" -le 3 ] || usage
version="$1"
sha="$2"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="${3:-$repo/Casks/cc-pets.rb}"

version_re='^[0-9]+\.[0-9]+\.[0-9]+([-._0-9A-Za-z]*)$'
sha_re='^[0-9a-f]{64}$'
# 提示里变量后面紧跟中文或全角标点时必须加花括号：macOS 自带的 bash 3.2
# 会把多字节字符的第一个字节吞进变量名，在 set -u 下报「unbound variable」。
if ! [[ "$version" =~ $version_re ]]; then
  echo "版本号格式非法：${version}（应为主.次.修订，例如 2.2.0）" >&2
  exit 2
fi
if ! [[ "$sha" =~ $sha_re ]]; then
  echo "sha256 必须是 64 位小写十六进制：$sha" >&2
  exit 2
fi

mkdir -p "$(dirname "$out")"
cat >"$out" <<EOF
# 由 scripts/update-cask.sh 生成，不要手改：每次发布由 CI 重写。
cask "cc-pets" do
  version "$version"
  sha256 "$sha"

  url "https://github.com/SoraYjy/cc-pets/releases/download/v#{version}/cc-pets_#{version}_aarch64.dmg"
  name "cc-pets"
  desc "Desktop assistant for local Claude Code sessions"
  homepage "https://github.com/SoraYjy/cc-pets"

  depends_on arch: :arm64

  app "cc-pets.app"

  livecheck do
    url :url
    regex(%r{cc-pets[._-]v?(\\d+(?:\\.\\d+)+)[._-]aarch64\\.dmg}i)
  end
end
EOF
