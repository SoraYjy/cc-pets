#!/usr/bin/env bash
# 发布产物的自检（spec.md §2 分发约束，D1–D4）。
#
# 用法：verify-bundle.sh <dmg> <版本> [--sums <SHA256SUMS>]
# 退出：0 全部通过；1 有失败（标准输出末行 FAILED D<n>: 原因）；2 用法错误。
# 通过时每个 ID 一行「D<n> ok」。build-release.sh 出包后调它，CI 与本机
# 用同一把尺子。
#
# 签名口径：产物 bundle 不签名，可执行文件带的是 Apple Silicon 链接器自动
# 加的 ad-hoc 签名。D2 钉的就是这个级别——codesign -dv 读得到 adhoc 签名。
# 不用 --verify --deep --strict：那要求 bundle 已签名、资源已封装，对现产物
# 必然失败，查的也不是我们保证的东西。
#
# 架构取自 dmg 文件名：以 _x64.dmg 结尾期望 x86_64，否则期望 arm64。
# 只有 arm64 需要链接器签名，x86_64 不查。

set -euo pipefail

usage() {
  echo "用法：$0 <dmg> <版本> [--sums <SHA256SUMS>]" >&2
  exit 2
}

# 失败：末行必须是 FAILED D<n>: 原因，调用方与回归钉都认这一行
fail() {
  echo "FAILED $1: $2"
  exit 1
}

dmg=""
version=""
sums=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --sums)
      [ "$#" -ge 2 ] || usage
      sums="$2"
      shift 2
      ;;
    -*)
      usage
      ;;
    *)
      if [ -z "$dmg" ]; then
        dmg="$1"
      elif [ -z "$version" ]; then
        version="$1"
      else
        usage
      fi
      shift
      ;;
  esac
done
[ -n "$dmg" ] && [ -n "$version" ] || usage

# ---- D1：镜像完整 ----
[ -f "$dmg" ] || fail D1 "找不到文件：$dmg"
# 失败时把 hdiutil 的原话带上：runner 上见过原因不明的偶发失败，吞掉报错就无从查起
verify_err="$(hdiutil verify "$dmg" 2>&1 >/dev/null)" || fail D1 \
  "镜像校验不通过（hdiutil verify）：$(printf '%s' "$verify_err" | tr '\n' ' ')｜当时已挂载镜像 $(hdiutil info | grep -c '^image-path' || true) 个"
echo "D1 ok: 镜像完整"

# ---- 挂载：之后任何一步失败都要保证卸载 ----
mount_point="$(mktemp -d)"
unmount() {
  hdiutil detach "$mount_point" -quiet >/dev/null 2>&1 ||
    hdiutil detach "$mount_point" -quiet -force >/dev/null 2>&1 || true
  rmdir "$mount_point" >/dev/null 2>&1 || true
}
attach_err="$(hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$mount_point" 2>&1 >/dev/null)" ||
  fail D1 "镜像挂载失败：$(printf '%s' "$attach_err" | tr '\n' ' ')"
trap unmount EXIT

# ---- D2：包内容 ----
app_count="$(find "$mount_point" -mindepth 1 -maxdepth 1 -name '*.app' | wc -l | tr -d ' ')"
if [ "$app_count" != "1" ] || [ ! -d "$mount_point/cc-pets.app" ]; then
  # 报错里只列用户看得见的东西，不列 .fseventsd 之类的隐藏项
  visible="$(find "$mount_point" -mindepth 1 -maxdepth 1 -not -name '.*' -exec basename {} \; | sort | tr '\n' ' ')"
  fail D2 "挂载后应恰好有一个 cc-pets.app，实际：${visible}"
fi
app="$mount_point/cc-pets.app"
exe="$app/Contents/MacOS/cc-pets"
case "$dmg" in
  *_x64.dmg) arch="x86_64" ;;
  *) arch="arm64" ;;
esac
[ -f "$exe" ] || fail D2 "找不到主执行文件：Contents/MacOS/cc-pets"
# 先取输出再匹配，不接管道：pipefail 下 `file | grep -q` 有竞态——grep 一命中
# 就退出，file 可能吃到 SIGPIPE，明明匹配上也判成失败
file_out="$(file -b "$exe")"
case "$file_out" in
  *"Mach-O 64-bit executable $arch"*) ;;
  *) fail D2 "主执行文件不是 ${arch} Mach-O：${file_out}" ;;
esac
note=""
if [ "$arch" = "arm64" ]; then
  codesign_out="$(mktemp)"
  # 不用管道接 grep -q：grep 一命中就退出会让 codesign 吃到 SIGPIPE，
  # pipefail 下明明匹配上也判成失败
  if ! codesign -dv "$app" >"$codesign_out" 2>&1; then
    rm -f "$codesign_out"
    fail D2 "codesign -dv 读不到签名（Apple Silicon 上没有它，应用起不来）"
  fi
  if ! grep -q "Signature=adhoc" "$codesign_out"; then
    rm -f "$codesign_out"
    fail D2 "签名不是 ad-hoc：$(grep '^Signature=' "$codesign_out" || echo '<无>')"
  fi
  rm -f "$codesign_out"
  note="，链接器 ad-hoc 签名"
fi
echo "D2 ok: cc-pets.app，${arch} Mach-O${note}"

# ---- D3：身份与版本 ----
plist="$app/Contents/Info.plist"
[ -f "$plist" ] || fail D3 "找不到 Info.plist"
read_plist() {
  /usr/libexec/PlistBuddy -c "Print :$1" "$plist" 2>/dev/null || true
}
identifier="$(read_plist CFBundleIdentifier)"
[ "$identifier" = "com.sora.cc-pets" ] ||
  fail D3 "CFBundleIdentifier 是 ${identifier:-<空>}，应为 com.sora.cc-pets"
actual="$(read_plist CFBundleShortVersionString)"
[ "$actual" = "$version" ] || fail D3 "版本不符：期望 ${version}，实际 ${actual:-<空>}"
min_system="$(read_plist LSMinimumSystemVersion)"
[ "$min_system" = "13.0" ] || fail D3 "LSMinimumSystemVersion 是 ${min_system:-<空>}，应为 13.0"
echo "D3 ok: ${identifier} ${actual}，最低 macOS ${min_system}"

# ---- 卸载 ----
trap - EXIT
unmount

# ---- D4：校验和文件（给了 --sums 才查）----
if [ -n "$sums" ]; then
  [ -f "$sums" ] || fail D4 "找不到校验和文件：$sums"
  lines="$(grep -c '' "$sums" || true)"
  [ "$lines" = "1" ] || fail D4 "校验和文件应恰好一行，实际 ${lines} 行"
  expected="$(awk 'NR==1{print $1}' "$sums")"
  listed="$(awk 'NR==1{print $2}' "$sums")"
  computed="$(shasum -a 256 "$dmg" | awk '{print $1}')"
  base="$(basename "$dmg")"
  [ "$expected" = "$computed" ] ||
    fail D4 "校验和不符：文件里是 ${expected}，现算是 ${computed}"
  [ "$listed" = "$base" ] || fail D4 "校验和文件里的文件名是 ${listed}，应为 ${base}"
  echo "D4 ok: 校验和一致"
fi
