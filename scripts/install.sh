#!/usr/bin/env bash
# 一键构建：拉下源码后跑这一个脚本，出 .app 与 .dmg，可选装进「应用程序」。
# 面向开发者与尝鲜用户；不想构建的请直接下载 dmg 或用 Homebrew（见 README）。
#
# 用法：install.sh [--yes] [--no-install] [--check]
#   --yes         免确认（缺 Rust 直接装、镜像配置自动改名、构建完直接装入）
#   --no-install  只构建，不拷进「应用程序」
#   --check       只检查并报告，不装任何东西、不改任何文件
# 退出：0 成功（--check：全部具备）；1 有缺项、被取消或构建失败；2 用法错误、不是 macOS。
#
# 检查顺序固定为 Node → 命令行工具 → 网络 → Rust：「缺 Node」那枚回归钉需要一个
# 不依赖本机是否装了命令行工具的失败点。
#
# 不改任何用户级文件：shell 启动文件、~/.gitconfig、用户级 cargo 与 npm 配置都不动。
# rustup 安装带 --no-modify-path，代价是以后要在自己的终端里用 cargo 得自己加
# PATH，脚本结束时会提示一次。rustup 自己的安装目录（~/.cargo、~/.rustup）不算在内。

set -euo pipefail

usage() {
  cat >&2 <<EOF
用法：$0 [--yes] [--no-install] [--check]
  --yes         免确认
  --no-install  只构建，不拷进「应用程序」
  --check       只检查并报告，不装任何东西、不改任何文件
EOF
  exit 2
}

say() {
  echo "$1"
}
ok() {
  echo "[ok] $1"
}
# 缺项：记录下来，最后汇总；$2 是汇总里用的短名
missing_list=""
lack() {
  echo "[缺失] $1"
  missing_list="${missing_list} ${2}"
}
# 向用户要一个确认：没有终端或没答 y 就算取消
confirm() {
  local answer=""
  printf '%s [y/N] ' "$1"
  if ! read -r answer </dev/tty 2>/dev/null; then
    echo
    echo "当前环境没法确认。确认请加 --yes。"
    exit 1
  fi
  case "$answer" in
    y | Y | yes | YES) ;;
    *)
      echo "已取消"
      exit 1
      ;;
  esac
}

assume_yes=0
do_install=1
check_only=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --yes) assume_yes=1 ;;
    --no-install) do_install=0 ;;
    --check) check_only=1 ;;
    -h | --help)
      sed -n '3,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) usage ;;
  esac
  shift
done

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo"

# ---- 1. 系统 ----
[ "$(uname -s)" = "Darwin" ] || {
  echo "这个脚本只支持 macOS" >&2
  exit 2
}
[ "$(uname -m)" = "arm64" ] ||
  echo "提示：这是 Intel Mac，本地构建出的是 x64 包；官方产物只有 Apple Silicon。"

# ---- 2. Node ----
node_version="$(node -v 2>/dev/null || true)"
if [ -z "$node_version" ]; then
  lack "Node：需要 ^20.19.0 || >=22.12.0（推荐 24）。装法：brew install node@24，或用 nvm；装完重开终端再跑" "Node"
elif scripts/check-node-version.sh "$node_version" >/dev/null 2>&1; then
  ok "Node ${node_version}"
else
  lack "Node ${node_version} 不满足 ^20.19.0 || >=22.12.0（推荐 24）。装法：brew install node@24，或用 nvm" "Node"
fi

# ---- 3. Xcode 命令行工具 ----
if xcode-select -p >/dev/null 2>&1; then
  ok "Xcode 命令行工具"
else
  lack "Xcode 命令行工具：执行 xcode-select --install，装完重跑（会弹系统对话框，脚本不代劳）" "Xcode 命令行工具"
fi

# ---- 4. 网络 ----
# curl 一律从 PATH 里找：回归钉靠替换它来造网络环境。
# 每项 8 秒。三种结局各走一条路。
probe() {
  curl -fsI -m 8 -o /dev/null "$1" 2>/dev/null
}
official_ok=0
rsproxy_ok=0
crates_ok=0
probe "https://static.rust-lang.org/dist/channel-rust-stable.toml.sha256" && official_ok=1
probe "https://rsproxy.cn/index/config.json" && rsproxy_ok=1
probe "https://index.crates.io/config.json" && crates_ok=1

cargo_config="$repo/src-tauri/.cargo/config.toml"
rename_cargo_config=0
if [ "$official_ok" = 0 ] && [ "$rsproxy_ok" = 1 ]; then
  # Rust 官方分发不通：本次运行改从 rsproxy 取 rustup 与工具链。只对本次运行生效，不落盘。
  export RUSTUP_DIST_SERVER="https://rsproxy.cn"
  export RUSTUP_UPDATE_ROOT="https://rsproxy.cn/rustup"
  ok "网络：Rust 官方分发不通，本次改用 rsproxy（RUSTUP_DIST_SERVER=https://rsproxy.cn，RUSTUP_UPDATE_ROOT=https://rsproxy.cn/rustup）"
elif [ "$rsproxy_ok" = 0 ] && [ "$crates_ok" = 1 ]; then
  # 仓库里带着的 cargo 配置指向 rsproxy；它不通就走官方源：改名即可，--yes 时自动改
  rename_cargo_config=1
  say "网络：rsproxy 不通。把 ${cargo_config#"$repo"/} 改名就能走官方源${assume_yes:+，本次会自动改名成 config.toml.off}"
elif [ "$official_ok" = 0 ] && [ "$rsproxy_ok" = 0 ]; then
  lack "网络：Rust 官方分发与 rsproxy 都不通，取不到 Rust 工具链和依赖。检查网络或代理后重跑" "网络"
else
  ok "网络：可达"
fi

# ---- 5. Rust（edition 2024 需要 rustc ≥ 1.85）----
cargo_bin=""
if command -v cargo >/dev/null 2>&1; then
  cargo_bin="$(command -v cargo)"
elif [ -x "$HOME/.cargo/bin/cargo" ]; then
  cargo_bin="$HOME/.cargo/bin/cargo"
fi
cargo_dir=""
rust_version=""
if [ -n "$cargo_bin" ]; then
  cargo_dir="${cargo_bin%/*}"
  # 有 cargo 没 rustc（`brew install cargo` 装出来的就是这种组合）按缺 Rust 处理：
  # 不判存在性就取版本，rustc 起不来的 127 会让脚本一个字不提示地退出
  if [ -x "$cargo_dir/rustc" ]; then
    # 命令替换包住整条管道：rustc 的输出经 sed 只留「主.次」版本号
    rust_version="$("$cargo_dir/rustc" --version 2>/dev/null | sed -n 's/^rustc \([0-9]*\.[0-9]*\).*/\1/p')"
  fi
fi
rust_ok=0
if [ -n "$rust_version" ]; then
  rust_major=$((10#${rust_version%%.*}))
  rust_minor=$((10#${rust_version#*.}))
  if [ "$rust_major" -gt 1 ] || { [ "$rust_major" -eq 1 ] && [ "$rust_minor" -ge 85 ]; }; then
    rust_ok=1
  fi
fi

need_rust=0
if [ "$rust_ok" = 1 ]; then
  ok "Rust ${rust_version}"
  # ~/.cargo/bin 常常不在 PATH 里：加进本次运行
  case ":$PATH:" in
    *":$cargo_dir:"*) ;;
    *) PATH="$cargo_dir:$PATH" ;;
  esac
elif [ "$check_only" = 1 ]; then
  lack "Rust：需要 rustc ≥ 1.85。不带 --check 运行本脚本会经你确认后安装 rustup" "Rust"
else
  say "[将安装] Rust：需要 rustc ≥ 1.85，通过 rustup 安装 stable（最小配置，不改 shell 启动文件）"
  need_rust=1
fi

# ---- 6. --check 到此为止 ----
if [ "$check_only" = 1 ]; then
  if [ -n "$missing_list" ]; then
    say "检查未通过，还缺：${missing_list}"
    exit 1
  fi
  say "检查通过，可以构建"
  exit 0
fi

# ---- 7. 修不了的缺项：汇总后停 ----
if [ -n "$missing_list" ]; then
  say "还缺：${missing_list} — 处理后重跑"
  exit 1
fi

# ---- 安装 Rust ----
rustup_installed=0
if [ "$need_rust" = 1 ]; then
  if [ "$assume_yes" != 1 ]; then
    confirm "即将安装 rustup（stable，最小配置）。继续？"
  fi
  triple="$(uname -m)-apple-darwin"
  init_url="${RUSTUP_UPDATE_ROOT:-https://static.rust-lang.org/rustup}/dist/${triple}/rustup-init"
  work="$(mktemp -d)"
  say "下载 $init_url"
  curl -fL -m 900 --retry 3 -o "$work/rustup-init" "$init_url"
  chmod +x "$work/rustup-init"
  "$work/rustup-init" -y --profile minimal --default-toolchain stable --no-modify-path
  rm -rf "$work"
  PATH="$HOME/.cargo/bin:$PATH"
  rustup_installed=1
fi

# ---- 镜像配置改名 ----
if [ "$rename_cargo_config" = 1 ] && [ -f "$cargo_config" ]; then
  if [ "$assume_yes" != 1 ]; then
    confirm "把 ${cargo_config#"$repo"/} 改名为 config.toml.off，改走官方源？"
  fi
  mv "$cargo_config" "$cargo_config.off"
  ok "已改名 ${cargo_config#"$repo"/} → config.toml.off（想恢复就改回来）"
fi

# ---- 依赖 ----
# 已装齐且一致就不动 node_modules：重装会打断正在运行的开发服务。CI 是全新环境，另走 npm ci。
if npm ls --depth=0 >/dev/null 2>&1; then
  ok "npm 依赖已就绪"
else
  say "安装 npm 依赖（npm ci）"
  npm ci
fi

# ---- 构建 ----
version="$(scripts/check-versions.sh | sed -n 's/^version //p')"
scripts/build-release.sh "$repo/build/cc-pets-$version"

# ---- 装入「应用程序」----
if [ "$do_install" = 1 ]; then
  if [ "$assume_yes" != 1 ]; then
    confirm "把 cc-pets.app 装进「应用程序」？"
  fi
  if pgrep -x cc-pets >/dev/null 2>&1; then
    # 单实例：旧的不退出，新的起不来。--yes 时替用户退出，否则请用户自己退
    if [ "$assume_yes" = 1 ]; then
      osascript -e 'tell application "cc-pets" to quit' >/dev/null 2>&1 || pkill -x cc-pets || true
      sleep 1
    else
      say "cc-pets 正在运行。先从菜单栏退出它，再跑一次（或加 --yes 由脚本退出它）"
      exit 1
    fi
  fi
  target="/Applications"
  if [ ! -w "$target" ]; then
    target="$HOME/Applications"
    mkdir -p "$target"
  fi
  scripts/install-app.sh "$repo/src-tauri/target/release/bundle/macos/cc-pets.app" "$target"
  open "$target/cc-pets.app"
  ok "已装入 $target/cc-pets.app 并打开"
fi

if [ "$rustup_installed" = 1 ]; then
  say "提示：以后要在自己的终端里用 cargo，把下面这行加进 ~/.zshrc（脚本没有替你改）："
  say "  export PATH=\"\$HOME/.cargo/bin:\$PATH\""
fi
