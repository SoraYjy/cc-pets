# shellcheck shell=bash
# hdiutil 的瞬时故障处理。verify-bundle.sh 与 smoke-launch.sh 通过 source 共用。
#
# CI 的 runner 上实测（2026-12-19 起，约三分之一的运行）：hdiutil 偶发报
# 「Resource temporarily unavailable」（verify、attach）和「Resource busy」（刚挂上就
# 卸载）。那是磁盘映像服务的瞬时争用，不是镜像坏了。只对这两类报错退避重试，
# 别的报错一律立刻返回失败。
#
# 2026-12-20 又见一种：hdiutil create 退出 0，镜像却还挂在系统里（没有装载任何卷），
# 之后的 verify 连试六次都是 temporarily unavailable。所以调用方把镜像路径放进
# stale_image，每次重试之前先把这种残留卸掉；刚打完镜像的一侧调 settle_image 等它放掉。
# 有卷装载着的挂载是别人正在用的，不算残留，不碰。
#
#   hdiutil_retry hdiutil <子命令> …   退出码同 hdiutil；失败原因在 $hdiutil_err
#   mounted_images                     当前已挂载镜像的路径，空格分隔
#   image_state <镜像>                 该镜像名下的设备，每行「<设备> <free|mounted>」
#   detach_image <镜像>                卸掉该镜像，不管卷有没有装载（只对自己的镜像用）
#   release_stale_image <镜像>         只卸残留：挂着却没装载任何卷
#   settle_image <镜像> [秒]           等系统放掉镜像，是残留就替它卸；超时返回 1
#
# 退避 = 第几次 × HDIUTIL_RETRY_BASE 秒（默认 1；回归钉把它调短）。

retry_base="${HDIUTIL_RETRY_BASE:-1}"
hdiutil_err=""
# 调用方按需设成自己正在处理的镜像；空的话重试时不做任何清理
stale_image=""
# mount_dmg 挂上的镜像路径，unmount_dmg 收尾时等它放掉
mounted_image=""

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
    if [ -n "$stale_image" ]; then
      release_stale_image "$stale_image"
    fi
    sleep "$(awk -v n="$attempt" -v base="$retry_base" 'BEGIN { print n * base }')"
  done
}

mounted_images() {
  hdiutil info 2>/dev/null | awk -F': ' '/^image-path/ { print $2 }' | tr '\n' ' '
}

# 一个镜像名下的设备，每行「<设备> <free|mounted>」。路径的两种写法（/var 与 /private/var）都认
image_state() {
  local given="$1" real
  real="$(cd "$(dirname "$given")" 2>/dev/null && pwd -P)/$(basename "$given")"
  hdiutil info 2>/dev/null | awk -F'\t' -v a="$given" -v b="$real" '
    /^================================================/ { on = 0; next }
    /^image-path/ || /^image-alias/ {
      p = substr($0, index($0, ": ") + 2)
      on = (p == a || p == b)
      next
    }
    on && $1 ~ /^\/dev\// { print $1, ($3 == "" ? "free" : "mounted") }'
}

# 卸掉一个镜像。不管它的卷是不是装载着，所以只对确认属于自己的镜像用（夹具收尾）
detach_image() {
  local dev state
  while read -r dev state; do
    # 整盘设备名以数字结尾；带 s 的是分区，卸整盘时一并收走
    case "$dev" in
      */disk[0-9]) hdiutil detach "$dev" >/dev/null 2>&1 || true ;;
    esac
  done < <(image_state "$1")
}

# 残留：挂着却没有装载任何卷。有卷装载着的是别人正用着的挂载，不动
release_stale_image() {
  local dev state held=0
  while read -r dev state; do
    [ "$state" = mounted ] && return 0
    held=1
  done < <(image_state "$1")
  [ "$held" = 1 ] || return 0
  echo "镜像还挂在系统里却没有装载任何卷，先卸掉：$1" >&2
  detach_image "$1"
}

# 等系统把镜像放掉；挂着而没装载卷的，替它卸。超时（默认 10 秒）返回 1
settle_image() {
  local waited=0 limit="${2:-10}" said=0
  while [ -n "$(image_state "$1")" ]; do
    # 第一回说明在做什么，之后的尝试不出声
    if [ "$said" = 1 ]; then
      release_stale_image "$1" 2>/dev/null
    else
      said=1
      release_stale_image "$1"
    fi
    # 每 0.1 秒看一眼：本机实测 detach 返回后零点几秒系统就把镜像收走，等久了整套钉都慢
    sleep 0.1
    waited=$((waited + 1))
    [ "$waited" -lt $((limit * 10)) ] || return 1
  done
  return 0
}

# 挂载一个 dmg，挂载点放进全局变量 mount_point。失败返回 1，原因在 hdiutil_err。
mount_dmg() {
  mount_point="$(mktemp -d)"
  mounted_image="$1"
  if hdiutil_retry hdiutil attach "$1" -nobrowse -readonly -mountpoint "$mount_point" -quiet; then
    return 0
  fi
  rmdir "$mount_point" >/dev/null 2>&1 || true
  return 1
}

# 卸载 mount_dmg 挂上的镜像。刚挂上就卸载会撞上 Resource busy：等它。
# 实在卸不掉就明说，不悄悄留下一个挂着的镜像。
unmount_dmg() {
  hdiutil_retry hdiutil detach "$mount_point" -quiet ||
    hdiutil detach "$mount_point" -quiet -force >/dev/null 2>&1 ||
    echo "警告：镜像没能卸载：${hdiutil_err}" >&2
  rmdir "$mount_point" >/dev/null 2>&1 || true
  # 等系统把设备收走：紧接着的下一次 hdiutil 调用才不会撞上还没收完的这一回
  if [ -n "${mounted_image:-}" ] && ! settle_image "$mounted_image" 5; then
    echo "警告：卸载之后系统还没把这个镜像收走：${mounted_image}" >&2
  fi
}
