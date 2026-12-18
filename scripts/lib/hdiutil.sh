# shellcheck shell=bash
# hdiutil 的瞬时故障处理。verify-bundle.sh 与 smoke-launch.sh 通过 source 共用。
#
# CI 的 runner 上实测（2026-12-19，三次运行里两次）：hdiutil 偶发报
# 「Resource temporarily unavailable」（verify、attach）和「Resource busy」（刚挂上就
# 卸载）。那是磁盘映像服务的瞬时争用，不是镜像坏了。只对这两类报错退避重试，
# 别的报错一律立刻返回失败。
#
#   hdiutil_retry hdiutil <子命令> …   退出码同 hdiutil；失败原因在 $hdiutil_err
#   mounted_images                     当前已挂载镜像的路径，空格分隔
#
# 退避 = 第几次 × HDIUTIL_RETRY_BASE 秒（默认 1；回归钉把它调短）。

retry_base="${HDIUTIL_RETRY_BASE:-1}"
hdiutil_err=""

hdiutil_retry() {
  local attempt=0 err_file
  err_file="$(mktemp)"
  hdiutil_err=""
  while :; do
    attempt=$((attempt + 1))
    if "$@" >/dev/null 2>"$err_file"; then
      rm -f "$err_file"
      return 0
    fi
    hdiutil_err="$(tr '\n' ' ' <"$err_file")"
    case "$hdiutil_err" in
      *"Resource temporarily unavailable"* | *"Resource busy"*) ;;
      *)
        rm -f "$err_file"
        return 1
        ;;
    esac
    if [ "$attempt" -ge 6 ]; then
      rm -f "$err_file"
      return 1
    fi
    # 留痕：通过的运行也要看得出这里等过
    echo "hdiutil 暂时不可用（${hdiutil_err}），第 ${attempt} 次失败，稍后重试" >&2
    sleep "$(awk -v n="$attempt" -v base="$retry_base" 'BEGIN { print n * base }')"
  done
}

mounted_images() {
  hdiutil info 2>/dev/null | awk -F': ' '/^image-path/ { print $2 }' | tr '\n' ' '
}

# 挂载一个 dmg，挂载点放进全局变量 mount_point。失败返回 1，原因在 hdiutil_err。
mount_dmg() {
  mount_point="$(mktemp -d)"
  if hdiutil_retry hdiutil attach "$1" -nobrowse -readonly -mountpoint "$mount_point" -quiet; then
    return 0
  fi
  rmdir "$mount_point" >/dev/null 2>&1 || true
  return 1
}

# 卸载 mount_dmg 挂上的镜像。刚挂上就卸载会撞上 Resource busy：等它。
# 实在卸不掉就明说，不悄悄留下一个挂着的镜像。
unmount_dmg() {
  if ! hdiutil_retry hdiutil detach "$mount_point" -quiet; then
    hdiutil detach "$mount_point" -quiet -force >/dev/null 2>&1 ||
      echo "警告：镜像没能卸载，仍挂在 ${mount_point}（${hdiutil_err}）" >&2
  fi
  rmdir "$mount_point" >/dev/null 2>&1 || true
}
