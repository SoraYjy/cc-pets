//! Claude Code 运行形态（数据目录 + 聊天 CLI）：原生 Claude Code（数据目录
//! `~/.claude`，裸 `claude` 启动）之外，还支持**封装变体**——另一种把
//! Claude Code 包了一层（自有数据目录、自有托管启动入口）的发行形态。两
//! 侧数据格式同构（watcher 解析层零改动），差异只在目录与启动链路——本
//! 模块把这两处差异收敛成注入点，形态由 settings.json 的两个可选字段配置：
//!
//! - `claudeDataDir`：变体的数据目录（监控走它）
//! - `claudeChatLauncher`：聊天启动命令（含空格分隔参数；聊天经它启动，
//!   工作目录固定 `~/.cc-pets`——部分托管入口不允许 `$HOME` 作工作目录）
//!
//! 二者相互独立：只配目录则仅监控走变体、聊天仍原生；未配置即原生。
//!
//! 纯逻辑（[`build_command`]，自 chat.rs 迁入）不触碰进程与 IO，全部单测；
//! 探测/解析函数的 IO 面收窄到临时目录 fixture 上测；env 相关测试经
//! [`tests::with_path`] / [`tests::with_home_and_path`] 串行化，进程级全局
//! 变量无并行竞态。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use serde_json::Value;

// ===== 数据目录 =====

/// 解析监控用的 Claude Code 数据目录：配置了 `claudeDataDir` 用之（支持
/// `~` 前缀 = home），否则原生 `~/.claude`。
pub fn claude_data_dir(home: &Path, configured: Option<&str>) -> PathBuf {
    match configured {
        Some(dir) => expand_tilde(home, dir),
        None => home.join(".claude"),
    }
}

/// `~` 前缀展开为 home；其余原样（绝对路径直用）。
fn expand_tilde(home: &Path, p: &str) -> PathBuf {
    match p.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None => PathBuf::from(p),
    }
}

// ===== 聊天 CLI 解析 =====

/// 聊天 CLI 形态：原生 / 变体差异在此一处收敛，[`build_command`] 与
/// spawn 方共用。
#[derive(Debug, Clone, PartialEq)]
pub struct ChatCli {
    /// 可执行程序（原生 = "claude" 探到即绝对路径、探不到维持裸名；变体 =
    /// 配置的启动器首个空白分隔段经 [`find_program_in`] 探测出的**绝对路
    /// 径**，探不到原地报 Err——GUI 短 PATH 下裸名 execvp 搜不到）。
    pub program: String,
    /// 启动器前缀参数（配置串中除程序名外的空格分隔段；原生为空）。
    pub prefix_args: Vec<String>,
    /// 子进程工作目录：原生 = $HOME（现状不变）；变体 = `~/.cc-pets`
    /// （部分托管入口不允许 `$HOME` 作工作目录）。目录创建归 spawn 调用方，
    /// 本结构只描述形态、不做 IO。
    pub workdir: PathBuf,
}

/// 程序探测主体：给定候选目录，返回可直接 spawn 的绝对路径。含 `/` 的
/// 程序（绝对路径、./x）直查本身、原样返回（GUI 下天然无 PATH 依赖）；
/// 否则逐目录查 `<dir>/<program>` 是否普通文件，命中返回**绝对路径**——
/// 子进程 execvp 仍按父进程 PATH 搜裸名，只探不换路会在 GUI 下探到了也
/// 起不来。逐目录只 `is_file()` 不校验执行位（macOS 惯例）。目录列表与
/// env 解耦（生产经 [`candidate_dirs`] 注入；单测注入受控目录，把「探不
/// 到」钉成机器无关的确定性用例）。
fn find_program_in(dirs: &[PathBuf], program: &str) -> Option<PathBuf> {
    if program.contains('/') {
        let p = Path::new(program);
        return p.is_file().then_some(p.to_path_buf());
    }
    dirs.iter()
        .map(|dir| dir.join(program))
        .find(|p| p.is_file())
}

/// 生产候选目录：PATH 各目录在前（保持 shell 口径），其后用户级兜底
/// `~/.local/bin`、`~/.claude/local`（旧版 Claude Code 官方安装位）、
/// `/opt/homebrew/bin`、`/usr/local/bin`——GUI（launchd/Finder 双击）拉
/// 起的 app 只拿到系统默认 PATH（/usr/bin:/bin:/usr/sbin:/sbin），不含
/// 用户级 bin，相对程序名必须靠兜底目录才探得到。PATH 缺失视为空（兜底
/// 目录仍生效）。
fn candidate_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".claude/local"));
    }
    dirs.push(PathBuf::from("/opt/homebrew/bin"));
    dirs.push(PathBuf::from("/usr/local/bin"));
    dirs
}

/// 解析聊天 CLI 形态。配置了 `claudeChatLauncher` → 变体形态：程序名取配
/// 置串首个空白分隔段（经 [`find_program_in`] 探测——PATH + 用户级兜底
/// 目录，GUI 短 PATH 下也能探到；都探不到原地报 Err，不静默回退裸
/// `claude`，变体经自有托管/鉴权体系启动，回退只会把失败藏得更深；调用
/// 方落日志后失败返回。探到的**绝对路径**直写 program），其余空白分隔段
/// 为前缀参数，workdir=`~/.cc-pets`；未配置 → 原生形态 "claude"、无前缀、
/// workdir=$HOME：同样探到即用绝对路径（GUI 短 PATH 下与变体同一堵墙）；
/// 探不到维持裸名，保持「spawn 时才报找不到」的历史语义（机器上没装
/// claude 不归 resolve 报）。纯判定不做目录 IO（workdir 创建归
/// spawn_internal，resolve 保持可测的纯函数语义）。
pub fn resolve_chat_cli(
    home: &Path,
    launcher: Option<&str>,
) -> Result<ChatCli, String> {
    resolve_chat_cli_in(&candidate_dirs(), home, launcher)
}

/// 注入候选目录的解析主体（生产走 [`candidate_dirs`]；单测注入空/受控目
/// 录，让「探不到」不依赖真机装没装 claude）。
fn resolve_chat_cli_in(
    dirs: &[PathBuf],
    home: &Path,
    launcher: Option<&str>,
) -> Result<ChatCli, String> {
    let Some(launcher) = launcher else {
        let program = find_program_in(dirs, "claude")
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| "claude".to_string());
        return Ok(ChatCli {
            program,
            prefix_args: Vec::new(),
            workdir: home.to_path_buf(),
        });
    };
    let mut parts = launcher.split_whitespace();
    let Some(program) = parts.next() else {
        return Err("claude chat launcher is empty".to_string());
    };
    let program_path = find_program_in(dirs, program).ok_or_else(|| {
        format!(
            "variant chat cli '{program}' not found (searched PATH, \
             ~/.local/bin, ~/.claude/local, /opt/homebrew/bin, \
             /usr/local/bin; check install or configure an absolute path)"
        )
    })?;
    Ok(ChatCli {
        program: program_path.to_string_lossy().into_owned(),
        prefix_args: parts.map(|s| s.to_string()).collect(),
        workdir: home.join(".cc-pets"),
    })
}

// ===== 命令构造（chat.rs 迁入）=====

/// 构造聊天 CLI 命令：prefix_args（变体启动器前缀）→ stream-json 参数组
/// （args 顺序即协议，与迁移前逐参一致），env 剥离嵌套检测，unix 下子进程
/// 独立进程组（`process_group(0)`：pgid = 子 pid，后续组杀 killpg 的前提；
/// cfg(unix) 门保证非 unix 平台 cargo check 通过），三向管道，工作目录 =
/// cli.workdir。
pub fn build_command(cli: &ChatCli) -> Command {
    let mut cmd = Command::new(&cli.program);
    cmd.args(&cli.prefix_args);
    cmd.args([
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--permission-prompt-tool",
        "stdio",
        "--replay-user-messages",
        "--verbose",
        "--permission-mode",
        "acceptEdits",
    ]);
    // 嵌套检测剥离：widget 里 spawn 的 claude 不许被当成嵌套会话拒启。
    // （若实测仍拒启，候选还有 CLAUDE_CODE_ENTRYPOINT，先不加。）
    cmd.env_remove("CLAUDECODE");
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd.current_dir(&cli.workdir);
    cmd.stdin(Stdio::piped());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd
}

// ===== 注册表反查 =====

/// 在注册表目录按 sessionId 反查引擎 pid：遍历 `<pid>.json`，宽松解析——
/// JSON 里 `sessionId` 或 `session_id` 等于目标值即命中，返回文件名解析出
/// 的 pid。杂字段容忍（变体注册表多 startedAt/version/slug 等）、非法
/// JSON / 文件名非数字 / 值非字符串 / 读失败一律跳过；目录不存在或无人
/// 命中 → None。变体注册表记的是引擎子进程 pid（非包装进程），这正是补
/// 登想要的值；原生环境引擎 pid == spawn pid，命中重复插入幂等无害。
/// 消费点在 chat.rs 的 `backfill_engine_pid_once`（Init 事件补登线程）。
pub fn scan_registry_for_session(sessions_dir: &Path, session_id: &str) -> Option<u32> {
    for entry in std::fs::read_dir(sessions_dir).ok()?.flatten() {
        let name = entry.file_name();
        let Some(pid) = name
            .to_str()
            .and_then(|n| n.strip_suffix(".json"))
            .and_then(|stem| stem.parse::<u32>().ok())
        else {
            continue;
        };
        let Ok(content) = std::fs::read_to_string(entry.path()) else {
            continue;
        };
        let Ok(v) = serde_json::from_str::<Value>(&content) else {
            continue;
        };
        let hit = ["sessionId", "session_id"]
            .into_iter()
            .any(|key| v.get(key).and_then(Value::as_str) == Some(session_id));
        if hit {
            return Some(pid);
        }
    }
    None
}

// ===== 测试 =====

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::{OsStr, OsString};
    use std::sync::Mutex;
    use tempfile::tempdir;

    /// PATH 是进程级全局（edition 2024 起 set_var 为 unsafe）。crate 内
    /// 唯一 env 读写点就是本模块，凡动 PATH 的测试统一经 [`with_path`]
    /// / [`with_path_unset`] 抢这把锁串行执行，锁区内无并发读方，竞态封死。
    static PATH_LOCK: Mutex<()> = Mutex::new(());

    /// PATH 还原 drop guard：无论正常返回还是 `f()` panic 都还原 PATH——
    /// 原顺序还原写法在 panic 时被跳过，「防连坐」恰好变成连坐。
    struct PathGuard(Option<OsString>);

    impl Drop for PathGuard {
        fn drop(&mut self) {
            match self.0.take() {
                Some(p) => unsafe { std::env::set_var("PATH", p) },
                None => unsafe { std::env::remove_var("PATH") },
            }
        }
    }

    /// 串行区执行 `f`：抢 PATH_LOCK → 存旧 PATH → 设新值 → 跑断言 →
    /// 还旧值（Drop guard，panic 路径也还原）。毒化锁直接 into_inner
    /// 继续（单测失败不应连坐后续测试）。
    fn with_path<R>(path: &OsStr, f: impl FnOnce() -> R) -> R {
        let _lock = PATH_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _guard = PathGuard(std::env::var_os("PATH"));
        // SAFETY：全 crate 唯一 env 写点，且在 PATH_LOCK 串行区内执行；
        // 还原交 PathGuard::drop（声明顺序保证先还原 PATH 再放锁）。
        unsafe { std::env::set_var("PATH", path) };
        f()
    }

    /// HOME + PATH 双写串行区：兜底目录测试要指认 home（真 HOME 不可预
    /// 置，真 ~/.local/bin 内容因机器而异）。与 [`with_path`] 同抢
    /// PATH_LOCK（凡动 env 的测试共用一把锁，不会并行交错），guard 还原
    /// 顺序：先 PATH 后 HOME 再放锁。
    fn with_home_and_path<R>(home: &Path, path: &OsStr, f: impl FnOnce() -> R) -> R {
        let _lock = PATH_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _guard = HomePathGuard(std::env::var_os("HOME"), std::env::var_os("PATH"));
        // SAFETY：全 crate 唯一 env 写点，且在 PATH_LOCK 串行区内执行；
        // 还原交 HomePathGuard::drop。
        unsafe {
            std::env::set_var("HOME", home);
            std::env::set_var("PATH", path);
        }
        f()
    }

    /// HOME + PATH 还原 drop guard（drop 逆声明序：先 PATH 后 HOME，
    /// panic 路径也还原）。
    struct HomePathGuard(Option<OsString>, Option<OsString>);

    impl Drop for HomePathGuard {
        fn drop(&mut self) {
            match self.1.take() {
                Some(p) => unsafe { std::env::set_var("PATH", p) },
                None => unsafe { std::env::remove_var("PATH") },
            }
            match self.0.take() {
                Some(h) => unsafe { std::env::set_var("HOME", h) },
                None => unsafe { std::env::remove_var("HOME") },
            }
        }
    }

    /// PATH 未设（remove_var）的串行区：与 [`with_path`] 同锁同还原，
    /// 覆盖 `var_os("PATH") == None` 分支的测试。
    fn with_path_unset<R>(f: impl FnOnce() -> R) -> R {
        let _lock = PATH_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _guard = PathGuard(std::env::var_os("PATH"));
        // SAFETY：全 crate 唯一 env 写点，且在 PATH_LOCK 串行区内执行。
        unsafe { std::env::remove_var("PATH") };
        f()
    }

    // ---- 数据目录 ----

    #[test]
    fn test_data_dir_configured_used_verbatim() {
        let home = tempdir().unwrap();
        let configured = home.path().join("variants").join("mycc");
        assert_eq!(
            claude_data_dir(home.path(), Some(configured.to_str().unwrap())),
            configured
        );
    }

    #[test]
    fn test_data_dir_configured_tilde_expands_to_home() {
        let home = tempdir().unwrap();
        assert_eq!(
            claude_data_dir(home.path(), Some("~/my-cc")),
            home.path().join("my-cc")
        );
    }

    #[test]
    fn test_data_dir_unconfigured_falls_back_native() {
        let home = tempdir().unwrap();
        assert_eq!(claude_data_dir(home.path(), None), home.path().join(".claude"));
    }

    // ---- 程序探测 ----

    #[test]
    fn test_find_program_matches_file_not_dir() {
        let d1 = tempdir().unwrap();
        let d2 = tempdir().unwrap();
        let d3 = tempdir().unwrap();
        std::fs::create_dir_all(d1.path().join("mycc-launcher")).unwrap(); // 目录不算数
        std::fs::write(d3.path().join("mycc-launcher"), b"#!/bin/sh\n").unwrap();
        let joined = std::env::join_paths([d1.path(), d2.path(), d3.path()]).unwrap();
        with_path(&joined, || {
            assert_eq!(
                find_program_in(&candidate_dirs(), "mycc-launcher"),
                Some(d3.path().join("mycc-launcher")),
                "file entry in PATH must match, absolute path returned"
            );
            assert_eq!(find_program_in(&candidate_dirs(), "nope"), None, "missing entry must not match");
        });
    }

    #[test]
    fn test_find_program_absent() {
        let empty = tempdir().unwrap();
        with_path(empty.path().as_os_str(), || {
            assert_eq!(find_program_in(&candidate_dirs(), "mycc-launcher"), None);
        });
    }

    #[test]
    fn test_find_program_unset() {
        // PATH 未设（var_os 为 None）：兜底目录仍在但探不到测试程序名，不 panic。
        // 程序名用项目假名（不用 "claude"）——真机 /opt/homebrew/bin 可能有真 claude。
        with_path_unset(|| {
            assert_eq!(find_program_in(&candidate_dirs(), "mycc-launcher"), None, "unset PATH must not match");
        });
    }

    #[test]
    fn test_find_program_home_local_bin_fallback() {
        // GUI 短 PATH 场景：launchd 只给 /usr/bin:/bin:/usr/sbin:/sbin，
        // ~/.local/bin 里的启动器必须靠兜底目录探到（返回绝对路径）。
        let home = tempdir().unwrap();
        let bin = home.path().join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("mycc-launcher"), b"#!/bin/sh\n").unwrap();
        let empty = tempdir().unwrap();
        with_home_and_path(home.path(), empty.path().as_os_str(), || {
            assert_eq!(
                find_program_in(&candidate_dirs(), "mycc-launcher"),
                Some(bin.join("mycc-launcher")),
                "home .local/bin fallback must hit under short GUI PATH"
            );
        });
    }

    // ---- CLI 解析 ----

    #[test]
    fn test_resolve_launcher_configured_splits_program_and_args() {
        let home = tempdir().unwrap();
        let bin = tempdir().unwrap();
        std::fs::write(bin.path().join("mycc-launcher"), b"#!/bin/sh\n").unwrap();
        with_path(bin.path().as_os_str(), || {
            let cli = resolve_chat_cli(home.path(), Some("mycc-launcher --skip-update"))
                .expect("launcher present in PATH");
            // 命中 PATH 也返回绝对路径：GUI 启动下父进程 PATH 只有系统默认
            // 四目录，裸名交给 execvp 会探到了却起不来
            assert_eq!(
                cli.program,
                bin.path().join("mycc-launcher").to_string_lossy(),
                "program must resolve to absolute path"
            );
            assert_eq!(cli.prefix_args, vec!["--skip-update".to_string()]);
            assert_eq!(cli.workdir, home.path().join(".cc-pets"));
            // resolve 不做目录 IO：workdir 由 spawn_internal 落，此处必须未创建
            assert!(
                !home.path().join(".cc-pets").exists(),
                "resolve_chat_cli must not create the workdir"
            );
        });
    }

    #[test]
    fn test_resolve_launcher_missing_is_err() {
        // 注入空候选目录：探不到是确定性事实，不依赖真机装没装
        let home = tempdir().unwrap();
        let err =
            resolve_chat_cli_in(&[], home.path(), Some("mycc-launcher")).unwrap_err();
        assert!(err.contains("mycc-launcher"), "err must name the cli: {err}");
        assert!(err.contains("PATH"), "err must point at PATH: {err}");
    }

    #[test]
    fn test_resolve_launcher_in_home_local_bin_resolves_absolute() {
        // 反馈必改项的验收钉：GUI（launchd）短 PATH 下，配置相对启动器名
        // 必须经 ~/.local/bin 等用户级兜底目录探到，并以绝对路径交 spawn。
        let home = tempdir().unwrap();
        let bin = home.path().join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("mycc-launcher"), b"#!/bin/sh\n").unwrap();
        let empty = tempdir().unwrap();
        with_home_and_path(home.path(), empty.path().as_os_str(), || {
            let cli =
                resolve_chat_cli(home.path(), Some("mycc-launcher --skip-update"))
                    .expect("launcher found via ~/.local/bin fallback");
            assert_eq!(
                cli.program,
                bin.join("mycc-launcher").to_string_lossy(),
                "fallback hit must yield absolute path (GUI spawn relies on it)"
            );
            assert_eq!(cli.prefix_args, vec!["--skip-update".to_string()]);
            assert_eq!(cli.workdir, home.path().join(".cc-pets"));
        });
    }

    #[test]
    fn test_resolve_launcher_absolute_path_used_verbatim() {
        // 配置绝对路径：直查本身存在即可，不经 PATH/兜底目录，原样透传
        // （GUI 下天然无 PATH 依赖）。
        let home = tempdir().unwrap();
        let bin = tempdir().unwrap();
        let abs = bin.path().join("mycc-launcher");
        std::fs::write(&abs, b"#!/bin/sh\n").unwrap();
        let cli = resolve_chat_cli(
            home.path(),
            Some(&format!("{} --skip-update", abs.to_string_lossy())),
        )
        .expect("absolute launcher path found directly");
        assert_eq!(cli.program, abs.to_string_lossy());
        assert_eq!(cli.prefix_args, vec!["--skip-update".to_string()]);
    }

    #[test]
    fn test_resolve_launcher_whitespace_only_is_err() {
        let home = tempdir().unwrap();
        assert!(resolve_chat_cli(home.path(), Some("   ")).is_err());
    }

    #[test]
    fn test_resolve_native_not_installed_keeps_bare_name() {
        // 未配置 → 原生；探不到 claude（注入空候选目录，机器无关）→ 维持
        // 裸名，「spawn 时才报找不到」的历史语义不变
        let home = tempdir().unwrap();
        let cli =
            resolve_chat_cli_in(&[], home.path(), None).expect("native resolve is infallible");
        assert_eq!(cli.program, "claude");
        assert_eq!(cli.prefix_args, Vec::<String>::new());
        assert_eq!(cli.workdir, home.path());
    }

    #[test]
    fn test_resolve_native_found_resolves_absolute() {
        // 原生 claude 探到（用户级兜底目录）→ 绝对路径：GUI 短 PATH 下裸名
        // execvp 搜不到，与变体同一堵墙。
        let home = tempdir().unwrap();
        let bin = home.path().join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("claude"), b"#!/bin/sh\n").unwrap();
        let empty = tempdir().unwrap();
        with_home_and_path(home.path(), empty.path().as_os_str(), || {
            let cli = resolve_chat_cli(home.path(), None).expect("native resolve is infallible");
            assert_eq!(
                cli.program,
                bin.join("claude").to_string_lossy(),
                "native claude found via fallback must resolve to absolute path"
            );
            assert_eq!(cli.workdir, home.path());
        });
    }

    // ---- 命令构造（chat.rs 迁入的测试随函数迁来）----

    #[test]
    fn test_build_command_native_form_protocol_unchanged() {
        let workdir = tempdir().unwrap();
        let cli = ChatCli {
            program: "claude".to_string(),
            prefix_args: Vec::new(),
            workdir: workdir.path().to_path_buf(),
        };
        let cmd = build_command(&cli);
        // 注：stable std 无 Command::get_env（单键 getter 未稳定），
        // 用 get_envs() 验证显式 remove 项 ("CLAUDECODE", None)。
        let removed = cmd
            .get_envs()
            .any(|(k, v)| k == "CLAUDECODE" && v.is_none());
        assert!(removed, "CLAUDECODE must be env_remove'd");
        assert_eq!(cmd.get_program().to_string_lossy(), "claude");
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            vec![
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
                "--permission-prompt-tool",
                "stdio",
                "--replay-user-messages",
                "--verbose",
                "--permission-mode",
                "acceptEdits",
            ]
        );
        assert_eq!(cmd.get_current_dir(), Some(workdir.path()));
    }

    #[test]
    fn test_build_command_variant_prefixes_protocol_args() {
        let workdir = tempdir().unwrap();
        let cli = ChatCli {
            program: "mycc-launcher".to_string(),
            prefix_args: vec!["--skip-update".to_string()],
            workdir: workdir.path().to_path_buf(),
        };
        let cmd = build_command(&cli);
        assert_eq!(cmd.get_program().to_string_lossy(), "mycc-launcher");
        let removed = cmd
            .get_envs()
            .any(|(k, v)| k == "CLAUDECODE" && v.is_none());
        assert!(removed, "CLAUDECODE must be env_remove'd in variant form too");
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            vec![
                "--skip-update", // 变体启动器前缀在最前，协议参数原序其后
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
                "--permission-prompt-tool",
                "stdio",
                "--replay-user-messages",
                "--verbose",
                "--permission-mode",
                "acceptEdits",
            ]
        );
        assert_eq!(cmd.get_current_dir(), Some(workdir.path()));
    }

    // ---- 注册表反查 ----

    #[test]
    fn test_scan_registry_hit_camel_with_junk_fields() {
        let dir = tempdir().unwrap();
        let sessions = dir.path().join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        std::fs::write(
            sessions.join("4242.json"),
            r#"{"sessionId":"s-abc","status":"working","startedAt":"2026-11-21","version":9,"slug":"x"}"#,
        )
        .unwrap();
        assert_eq!(scan_registry_for_session(&sessions, "s-abc"), Some(4242));
    }

    #[test]
    fn test_scan_registry_hit_snake_case_key() {
        let dir = tempdir().unwrap();
        let sessions = dir.path().join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        std::fs::write(sessions.join("77.json"), r#"{"session_id":"s-x"}"#).unwrap();
        assert_eq!(scan_registry_for_session(&sessions, "s-x"), Some(77));
    }

    #[test]
    fn test_scan_registry_miss_and_lenient_skips() {
        let dir = tempdir().unwrap();
        let sessions = dir.path().join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        std::fs::write(sessions.join("1.json"), r#"{"sessionId":"s-other"}"#).unwrap();
        std::fs::write(sessions.join("dead.json"), "{{{ not json").unwrap(); // 非法 JSON → 跳过
        std::fs::write(sessions.join("9.json"), r#"{"sessionId":42}"#).unwrap(); // 值非字符串 → 跳过
        std::fs::write(
            sessions.join("engine.json"),
            r#"{"sessionId":"s-target"}"#,
        )
        .unwrap(); // 文件名非数字 → 跳过（否则此处会误命中）
        std::fs::write(sessions.join("notes.txt"), "junk").unwrap(); // 非 .json → 跳过
        assert_eq!(scan_registry_for_session(&sessions, "s-target"), None);
    }

    #[test]
    fn test_scan_registry_missing_dir_is_none() {
        let dir = tempdir().unwrap();
        assert_eq!(
            scan_registry_for_session(&dir.path().join("nope"), "s-1"),
            None
        );
    }
}
