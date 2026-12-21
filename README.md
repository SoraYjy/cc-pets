# cc-pets

Claude Code 桌面小助手：一个卡通形象常驻桌面（默认是一只小猫，可换形象，Codex 的形象包直接可用），实时反映本机 Claude Code 会话状态——干活时切 working 动画，跑完弹系统通知带结果摘要；点一下它，直接和自己 spawn 的 Claude Code 会话流式对话。

当前支持 **macOS 13+ · Apple Silicon**（开发与实测平台）。dmg 与 Homebrew 产物只有 Apple Silicon；Intel 暂不提供成品包，可自行编译（一键构建脚本未在 Intel 上实测）。

## 功能

- **状态联动**：本机任何 Claude Code 会话忙起来，助手切 working 动画；空闲恢复静止待机（偶尔眨眼或摆尾）；回合以接口报错或被中断结束时播失败动作
- **完成通知**：任务跑完播完成动画 + 系统通知（项目名 · 用时 · 结果摘要）；点通知 60 秒内自动弹出气泡显示摘要
- **任务浮窗**：助手干活时头顶浮现白色卡片，实时显示正在执行的操作；多任务堆叠成摞，每张可单独关闭，一键收起为绿色计数圆徽、再点展开；完成时自动致意并淡出
- **气泡对话**：点击助手，它挥一下手并呼出聊天气泡，流式回复逐字上屏；收起气泡会话不断（进程保活，重开接着聊），完全退出应用才结束会话
- **多会话面板**：右键助手列出本机全部运行中的 Claude Code 会话（项目 / 会话名 / 状态 / 相对活跃时间 / 最近一次工具调用），busy 绿点呼吸、idle 灰点
- **外观自定义**：菜单栏 cc-pets → 设置…（⌘,）——三套气泡主题（贴纸 / 漫画 / 极简）、透明度、多套形象（内置两只；把 Codex 形象包放进 `~/.cc-pets/pets/` 就能用自己的，格式见 [docs/ART.md](docs/ART.md)）、形象大小（0.5–1.5 实时缩放），即时生效、持久化
- **气泡历史**：应用生命周期内持久——关窗重开不丢，重启应用后清空

## 下载安装

三种装法，任选其一：前两种直接装成品，第三种在本机从源码构建。

- **下载 dmg**：到 [Releases](https://github.com/SoraYjy/cc-pets/releases/latest) 下载 `cc-pets_<版本>_aarch64.dmg`，打开后把 cc-pets 拖进「应用程序」。首次打开若提示无法验证（个人开发者，未做公证）：**系统设置 → 隐私与安全性 → 仍要打开**，信任一次后不再提示
- **Homebrew**：

  ```bash
  brew tap SoraYjy/cc-pets https://github.com/SoraYjy/cc-pets
  brew install --cask cc-pets
  ```

  升级用 `brew update && brew upgrade --cask cc-pets`
- **源码一键构建**（开发者、想改代码）：克隆仓库后运行 `./scripts/install.sh`，缺什么它会告诉你，细节见 [docs/DEV.md](docs/DEV.md)

**使用前提**：本机已安装并运行过 Claude Code（存在其数据目录）；封装变体用户需已登录对应托管入口。

## 开发运行

想改代码或参与开发：需要 Xcode 命令行工具、Node 24（见 `.nvmrc`）、Rust ≥ 1.85（含 cargo）。或者直接跑 `./scripts/install.sh`，它会引导装齐。

```bash
npm install
npm run tauri dev     # 开发运行
npm run tauri build   # 打包 → src-tauri/target/release/bundle/macos/cc-pets.app
```

要发布用的包，跑 `scripts/build-release.sh <输出目录>`：出 dmg 与校验和，并过一遍产物自检（`docs/DEV.md`「构建与发布」）。

**装自己打的包**：把 `cc-pets.app` 拖进「应用程序」。首次打开的信任步骤同上。

基本操作：

- **点助手**：呼出聊天气泡，输入文字回车发送；Esc、点 × 或点击窗外任意位置收起
- **右键助手**：多会话面板
- **菜单栏 cc-pets**：设置…（⌘,）、退出——macOS 菜单栏仅在本应用激活时可见，先点一下助手再点菜单
- **拖动助手**：摆放到桌面任意位置，顶部可贴到菜单栏下缘

设置存于 `~/.cc-pets/settings.json`（外观类也可在设置窗口改），调试日志在 `~/Library/Logs/cc-pets/debug.log`。

## 接入其它封装版 Claude Code（可选）

如果你的 Claude Code 是封装变体（自有数据目录、经自有托管入口启动，数据格式与原生同构），**设置窗口 → 「封装版数据目录 / 聊天启动命令」两栏**填入即可（目录改动重启应用生效，启动命令下次打开聊天生效）；也可手编 `~/.cc-pets/settings.json` 加同样的两个可选字段。都不配即为原生 Claude Code：

```json
{
  "claudeDataDir": "/path/to/variant/cc",
  "claudeChatLauncher": "your-launcher --your-flag"
}
```

- **`claudeDataDir`**：变体的数据目录（支持 `~` 前缀）。配置后监控（状态联动 / 会话面板 / 完成通知）走该目录；不配用原生 `~/.claude`。要求数据格式与原生同构
- **`claudeChatLauncher`**：聊天气泡的启动命令（程序名 + 空格分隔参数）。程序名按 PATH → `~/.local/bin` → `~/.claude/local` → `/opt/homebrew/bin` → `/usr/local/bin` 顺序查找，命中即以绝对路径启动（从 /Applications 双击启动的 app 只有系统默认 PATH，用户级安装目录靠兜底覆盖）；也可直接写绝对路径。找不到时气泡里会显示「聊天启动失败」及原因

未配置 launcher 时聊天用原生 `claude`，按同样的目录顺序查找。

## 数据与隐私

- cc-pets 只**在本地**读取 Claude Code 数据目录（sessions/projects/transcript 的文件尾部），用途仅限：状态联动、会话面板、完成通知与活动展示
- 聊天经本机的 `claude`（或你配置的启动器）进程进行，与你在终端使用 Claude Code 同级
- 所有持久化都在本机：设置在 `~/.cc-pets/settings.json`、日志在 `~/Library/Logs/cc-pets/debug.log`
- 应用自身不发起任何网络请求——无遥测、无埋点、无自动更新检查

## 文档

- [docs/DEV.md](docs/DEV.md) —— 开发与验收：测试回归网、人工验收清单、故障排查、已知限制
- [docs/ART.md](docs/ART.md) —— 形象格式、导入与制作规范
