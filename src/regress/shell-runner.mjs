// 分发脚本回归钉的驱动：起命令、取回退出码与输出，外加几个测试要用的
// 文件操作。类型见 shell-runner.d.mts。
//
// 仓库没有 @types/node，Node 相关代码只放在 .mjs 里（同 swift-runner.mjs）。
//
// run 不因退出码非零而 reject——退出码正是被钉的对象。只有起不来命令或
// 超时才 reject，消息以 BLOCKED: 开头（spec.md §1.6 规则 1：前提不成立
// 不是通过，也不是产品失败）。

import { spawn } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)); // <repo>/src/regress
const REPO = join(HERE, "..", "..");
const DEFAULT_TIMEOUT_MS = 60_000;

export function pathJoin(...parts) {
  return join(...parts);
}

/** 仓库根目录（run 与 runScript 的默认工作目录） */
export function repoRoot() {
  return REPO;
}

export function isDarwin() {
  return process.platform === "darwin";
}

export function shellPath() {
  return process.env.PATH ?? "";
}

export function mktmp(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function removeDir(path) {
  rmSync(path, { recursive: true, force: true });
}

export function readFile(path) {
  return readFileSync(path, "utf8");
}

export function writeFile(path, contents) {
  writeFileSync(path, contents);
}

/** 读文件的字节（新数组，不是 Node 的 Buffer 视图） */
export function readBytes(path) {
  return new Uint8Array(readFileSync(path));
}

/** 递归列出目录下扩展名在名单里的文件，返回绝对路径，顺序不保证 */
export function listFiles(path, extensions) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (extensions.some((ext) => name.endsWith(ext))) out.push(full);
    }
  };
  walk(path);
  return out;
}

// 把 offset 处的字节与 0xff 异或：造一个「内容坏了一个字节」的文件。
export function flipByte(path, offset) {
  const fd = openSync(path, "r+");
  try {
    const byte = Buffer.alloc(1);
    readSync(fd, byte, 0, 1, offset);
    byte[0] ^= 0xff;
    writeSync(fd, byte, 0, 1, offset);
  } finally {
    closeSync(fd);
  }
}

export function run(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, {
        cwd: opts.cwd ?? REPO,
        env: { ...process.env, ...(opts.env ?? {}) },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      reject(new Error(`BLOCKED: 无法启动 ${bin}：${err.message}`));
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    const limit = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const settle = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      settle(() => reject(new Error(`BLOCKED: ${bin} 超过 ${limit / 1000} 秒未结束，已终止`)));
    }, limit);

    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", (err) => {
      settle(() => reject(new Error(`BLOCKED: 无法启动 ${bin}：${err.message}`)));
    });
    child.on("close", (code, signal) => {
      // 被信号杀死时 code 是 null：按惯例折成 128 + 信号号，调用方只比较数字
      settle(() => resolve({ code: code ?? 128 + (signal ?? 0), stdout, stderr }));
    });
  });
}

// 跑仓库里的脚本：<repo>/scripts/<name>，工作目录是仓库根
export function runScript(name, args, opts = {}) {
  return run("bash", [join(REPO, "scripts", name), ...args], opts);
}

// 后台起一个常驻进程（钉里的「已有实例在运行」）。stop() 发 SIGTERM，
// 3 秒后还没退出再发 SIGKILL，等它真的退出才 resolve。
export function startProcess(bin, args) {
  const child = spawn(bin, args, { cwd: REPO, stdio: "ignore" });
  child.on("error", () => {});
  const exited = new Promise((res) => child.once("exit", () => res()));
  return {
    pid: child.pid,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      const killer = setTimeout(() => child.kill("SIGKILL"), 3_000);
      await exited;
      clearTimeout(killer);
    },
  };
}
