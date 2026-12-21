# CLAUDE.md

给在本仓库工作的 agent。只写结论，细节跟着链接走。

## 这个仓库

cc-pets：Tauri 2 写的 macOS 桌面助手。一个形象常驻桌面，反映本机 Claude Code 会话的状态；点一下它，和自己 spawn 的会话流式对话。

- 用户看 [README.md](README.md)；开发者看 [docs/DEV.md](docs/DEV.md)（测试回归、构建与发布、人工验收、已知限制）；架构与坑清单在 [docs/DESIGN.md](docs/DESIGN.md)
- 硬约束在 [spec.md](spec.md)，每条带 ID；与实现冲突时以它为准，改约束先改它
- 前端：TypeScript + Vite，无框架，页面是根目录的几个 `.html`；后端：Rust，在 `src-tauri/`
- 形象包在 `pets/<id>/`（内置两只，编译进二进制），用户目录是 `~/.cc-pets/pets/`；格式、校验与制作规矩以 [docs/ART.md](docs/ART.md) 为准。`scripts/` 下的两个 Python 脚本是一次性的（迁移旧图、造测试形象），不用重跑
- 工具链：Node 24（`.nvmrc`）、Rust ≥ 1.85、Xcode 命令行工具
- 改完跑 `npm run build && npm test`；动了 Rust 再跑 `npm run test:rust`
- `.superpowers/`、`build/`、`regress-artifacts/` 是本地产物，已 gitignore

## CI

两条工作流都在 `.github/workflows/`，跑在 GitHub 托管的 `macos-15`（arm64）runner 上，公开仓库免费。

| 工作流 | 触发 | 做什么 |
|---|---|---|
| `CI` | 推 main、提 PR | `npm ci` → shellcheck → `npm run build` → `npm test` → `cargo test` |
| `Release` | 推 `v*` tag；手动触发 | `build` 作业：版本一致性 D7 → `scripts/build-release.sh` → 启动冒烟 D5 → 上传产物。`release` 作业只在 tag 触发时接着跑：取产物、检出 main、跑 `scripts/publish-release.sh`。手动触发时可以带演练（`-f rehearse_release=true`），`release` 作业按产物版本号建草稿、传资产、删草稿，只走到传资产 |

- CI 里会删掉 `src-tauri/.cargo/config.toml`：那是国内镜像配置，runner 在境外，走官方源。本机别删
- 产物是 `cc-pets_<版本>_aarch64.dmg` 与 `SHA256SUMS`；artifact 名 `cc-pets-<版本>`，保留 14 天
- 发布逻辑全在 `scripts/publish-release.sh` 里并有钉；工作流只触发、取产物、调脚本。改发布行为改脚本并改钉，不往工作流里加 shell

查结果（本机装了 `gh` 并已登录；没装就看仓库的 Actions 页）：

```bash
gh run list --limit 5
gh run watch <运行号> --exit-status
gh run view <运行号> --log-failed                   # 只看失败步骤的日志
gh run download <运行号> --name cc-pets-<版本> --dir <目录>
gh workflow run release.yml --ref main             # 只演练出包，不发布
gh workflow run release.yml --ref main -f rehearse_release=true   # 连发布作业一起演练（草稿，不公开）
```

实测踩过的坑（2026-12）：

- 工作流文件写错（例：工作流级 `env` 里用了 `runner` 上下文）→ 整条工作流起不来，只留一条没有作业的失败记录，CI 查不到自己。推送前跑 actionlint
- runner 上 `hdiutil` 偶发 `Resource temporarily unavailable`（verify、attach）与 `Resource busy`（刚挂上就卸载）→ `scripts/lib/hdiutil.sh` 只对这两类报错做有界重试（每次重试在标准错误上留一行痕），别的报错立刻失败
- `hdiutil create` 退出 0 之后，镜像偶尔还挂在系统里（没有装载任何卷），之后对它的校验一直报 temporarily unavailable → 重试之前先卸掉这种残留；夹具打完镜像要等系统放掉（`settle_image`）。有卷装载着的挂载不碰
- 吞掉卸载失败 → 留下一个挂着的镜像，后面的用例连锁失败。卸不掉必须报出来
- 吞掉工具的 stderr → 失败日志只剩一句「校验不通过」，无从查起。失败信息要带上工具的原话
- 刚杀掉子进程就写它的 stdin → `EPIPE` 没人接 → 测试全过、整轮仍红。写入端也要监听错误
- 系统 bash 是 3.2（本机与 runner 都是）：变量后面紧跟中文或全角标点要写 `${var}`；`set -u` 下空数组会报错
- shellcheck：`file | grep -q` 在 pipefail 下有竞态；被 source 的库要 `-x -P SCRIPTDIR` 才跟得进去
- `run:` 默认的外壳是 `bash -e`，不带 pipefail → `check-versions.sh | sed` 里前者的失败被盖住，D7 的 tag 前提形同虚设。两条工作流都写了 `defaults.run.shell: bash`
- `actions/checkout` 进到一个没有 `.git` 的目录时，会先删光里面的东西 → 先下载产物再 checkout，产物就没了。产物放 `$RUNNER_TEMP`
- `A && B` 里 A 失败不触发 `-e` → `test -f x && test -f y` 当闸门是漏的。拆成两行
- 用到的 action 大版本：`actions/checkout@v7`、`setup-node@v7`、`upload-artifact@v7`、`download-artifact@v8`

## 发版

1. 改版本号：`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`（`Cargo.lock` 由下一次 cargo 命令更新），提交
2. 推 main，等 `CI` 绿
3. 手动触发 `Release`（带 `-f rehearse_release=true` 演练发布作业），下载产物
4. 装机，过 `docs/DEV.md` 的人工验收清单
5. 在同一个提交上打 annotated tag（说明就是 Release 说明）并推送 → 自动发布、更新配方
6. `git pull`：配方那个提交来自 CI 机器人

tag 必须等于 `v` + 版本号，否则 D7 让 `build` 作业直接红。细则见 `docs/DEV.md`「发版流程」。

## 脚本与自检

| 脚本 | 做什么 |
|---|---|
| `scripts/build-release.sh <输出目录>` | 唯一的出包入口：构建 → 打 dmg → 自检 → 写 `SHA256SUMS` |
| `scripts/verify-bundle.sh <dmg> <版本> [--sums <文件>]` | 产物自检 D1–D4 |
| `scripts/smoke-launch.sh <cc-pets.app \| 产物.dmg>` | 启动冒烟 D5，只在干净机器上有意义 |
| `scripts/check-versions.sh [<仓库根>] [<tag>]` | 版本一致性 D7，首行输出 `version <版本>` |
| `scripts/update-cask.sh <版本> <sha256> [<输出文件>]` | 生成 brew 配方 D6 |
| `scripts/publish-release.sh [--rehearse] <tag \| next> <产物目录>` | 发布 D8：产物齐备才动手，草稿 → 传资产 → 公开 → 配方提交回 main，重跑安全。`--rehearse` 走到传资产就删草稿 |
| `scripts/install-app.sh <cc-pets.app> <目标目录>` | 替换式安装：先拷到旁边，核对无误才换上 |
| `scripts/install.sh [--yes] [--no-install] [--check]` | 一键构建，不改任何用户级文件 |
| `scripts/check-node-version.sh <版本>` | Node 版本判定，`install.sh` 用它 |
| `scripts/lib/hdiutil.sh` | hdiutil 的瞬时故障处理，被自检与冒烟两个脚本 source |

退出码统一：0 通过；1 失败或检查未过；2 用法错误或前提不成立。前提不成立不是通过。

自检的钉在 `src/regress/distribution.regress.test.ts`，单跑：`npx vitest run src/regress/distribution.regress.test.ts`。约束的 ID 与各自的反例见 `spec.md` §2。改脚本的判定逻辑要同步改钉，先红后绿；工作流外壳也有几枚钉（`workflows` 组）。

## 本仓库的规矩

- 零公司字符串：公司名、内部工具名、内部邮箱、内部域名都算。文件内容、提交说明、身份元数据（作者、提交者、tagger 的邮箱）三层都要扫。扫描用的关键词清单不写在本文件里——写进来本身就是泄漏。清单在 Sora 的会话记忆 `cc-pets-push-hygiene` 里，拿不到就先问，别猜
- 提交身份用仓库级 `git config` 配好的邮箱
- 用户可见文案写「助手」，不写「猫」「宠物」
- 只在被要求时提交、推送、打 tag
- 页面不拼 HTML 字符串（零 innerHTML）
- Node API 只写在 `src/regress/*.mjs`，测试文件只调用它们
- 验证取命令的原始退出码，不经管道转述（`npm test | tail` 会掩盖失败）
- 不改用户级文件：shell 启动文件、`~/.gitconfig`、用户级 cargo 与 npm 配置
