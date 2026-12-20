#!/usr/bin/env bash
# 启动冒烟（spec.md §2 分发约束，D5）。
#
# 用法：smoke-launch.sh <cc-pets.app | 产物.dmg>
# 给 dmg 就挂上它、冒烟里面的 cc-pets.app，退出时卸掉。
# 退出：0 通过；1 失败；2 前提不成立（标准输出末行 BLOCKED: 原因）。
# 标准输出里有一行「pid <n>」；末行是「D5 ok …」「FAILED D5: …」或「BLOCKED: …」。
#
# 判定：直接运行 .app 里的主执行文件，进程持续存活 SMOKE_ALIVE_SECONDS 秒
# （默认 10），且日志文件在启动之后新出现一行 app started。应用每次启动先
# 清空日志再写这一行，所以「首行是 app started 且时间不早于本次启动」就是
# 本次启动走完了初始化的证据。
#
# 只在干净机器上有意义（CI 的 runner）：本机若已有实例在运行，单实例机制会让
# 新进程立刻退出——那是前提不成立，判 BLOCKED，不判失败也不算通过。
#
# 环境变量：
#   HOME                   日志在 $HOME/Library/Logs/cc-pets/debug.log（钉用隔离的 HOME）
#   SMOKE_ALIVE_SECONDS    存活时长，默认 10（钉把它调短）

set -euo pipefail

usage() {
  echo "用法：$0 <cc-pets.app | 产物.dmg>" >&2
  exit 2
}
blocked() {
  echo "BLOCKED: $1"
  exit 2
}
fail() {
  echo "FAILED D5: $1"
  exit 1
}

# shellcheck source=lib/hdiutil.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/hdiutil.sh"

[ "$#" -eq 1 ] || usage
app="$1"

# 退出时收尾（含失败分支）：不留一个跑着的进程，不留一个自己挂上的镜像
finished=0
pid=""
mounted_here=0
on_exit() {
  if [ -n "$pid" ] && [ "$finished" != "1" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  if [ "$mounted_here" = "1" ]; then
    unmount_dmg
  fi
}
trap on_exit EXIT

case "$app" in
  *.dmg)
    [ -f "$app" ] || blocked "找不到 $app"
    stale_image="$app"
    mount_dmg "$app" || blocked "镜像挂载失败：${hdiutil_err}"
    mounted_here=1
    app="$mount_point/cc-pets.app"
    ;;
esac
macos_dir="$app/Contents/MacOS"
[ -d "$macos_dir" ] || blocked "找不到 $macos_dir"
[ -n "${HOME:-}" ] || blocked "HOME 没有设置，找不到日志文件"
log="$HOME/Library/Logs/cc-pets/debug.log"
alive_seconds="${SMOKE_ALIVE_SECONDS:-10}"
case "$alive_seconds" in
  '' | *[!0-9]*) blocked "SMOKE_ALIVE_SECONDS 必须是整数：$alive_seconds" ;;
esac

# 主执行文件：优先读 Info.plist 的 CFBundleExecutable，读不到就取 MacOS 下唯一的文件
exe_name=""
if [ -f "$app/Contents/Info.plist" ]; then
  exe_name="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist" 2>/dev/null || true)"
fi
if [ -z "$exe_name" ] || [ ! -f "$macos_dir/$exe_name" ]; then
  count="$(find "$macos_dir" -maxdepth 1 -type f | wc -l | tr -d ' ')"
  [ "$count" = "1" ] || blocked "无法确定主执行文件（$macos_dir 下有 ${count} 个文件）"
  exe_name="$(ls "$macos_dir")"
fi
exe="$macos_dir/$exe_name"
[ -x "$exe" ] || blocked "主执行文件不可执行：$exe"

# 已有同名进程在运行：系统的进程名最多 16 个字符，按前 16 个比
if pgrep -x "${exe_name:0:16}" >/dev/null 2>&1; then
  blocked "已有实例在运行（${exe_name}）"
fi

start_epoch="$(date +%s)"
"$exe" >/dev/null 2>&1 &
pid=$!
echo "pid $pid"

started_re='^\[([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2})(\.[0-9]+)?\] app started$'
deadline=$((start_epoch + 20))
marked_at=""
while :; do
  now="$(date +%s)"
  if ! kill -0 "$pid" 2>/dev/null; then
    finished=1
    wait "$pid" 2>/dev/null || true
    fail "进程在 $((now - start_epoch)) 秒后退出"
  fi
  first=""
  [ -f "$log" ] && first="$(head -n 1 "$log" 2>/dev/null || true)"
  if [[ "$first" =~ $started_re ]]; then
    line_epoch="$(date -j -f '%Y-%m-%d %H:%M:%S' "${BASH_REMATCH[1]}" +%s 2>/dev/null || echo 0)"
    if [ "$line_epoch" -ge "$start_epoch" ]; then
      marked_at="$now"
      break
    fi
  fi
  [ "$now" -lt "$deadline" ] || fail "20 秒内日志没有出现 app started"
  sleep 0.2
done

target=$((start_epoch + alive_seconds))
now="$(date +%s)"
if [ "$now" -lt "$target" ]; then
  sleep $((target - now))
fi
kill -0 "$pid" 2>/dev/null || fail "启动后不满 ${alive_seconds} 秒就退出了"

kill "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
finished=1
echo "D5 ok: 存活 ${alive_seconds} 秒，启动后 $((marked_at - start_epoch)) 秒日志出现 app started"
