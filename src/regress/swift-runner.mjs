// 回归夹具的驱动：启动 scripts/regress/page_runner.swift，把行式 JSON 协议
// 包成 Promise 接口。类型见 swift-runner.d.mts。
//
// 仓库没有 @types/node，所以 Node 相关代码只放在这一个文件里（.mjs 不经
// tsc 检查）；测试代码只依赖手写的类型声明，不新增依赖。
//
// 超时与异常退出一律以「BLOCKED: …」开头的 Error 拒绝（spec.md §1.6 规则 1：
// 阻塞不得计为通过），并附最近的执行器事件时间戳——探针期间观测过一次
// 144 秒的页面加载停顿，原因未明，留证据给下次。

import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)); // <repo>/src/regress
const START_TIMEOUT_MS = 90_000;
// 按指令类型设超时。eval / snapshot 正常是毫秒级；load 要等 WebKit 起进程与
// 页面加载，给得宽。超时一律判阻塞——不是产品行为的问题。
const REQUEST_TIMEOUT_MS = { load: 60_000, snapshot: 15_000, quit: 3_000, eval: 8_000 };
const EVENT_RING = 12;

export function regressRoot() {
  return join(HERE, "..", "..");
}

export function startPageRunner() {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn("swift", [join(regressRoot(), "scripts", "regress", "page_runner.swift")], {
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      reject(new Error(`BLOCKED: 无法启动 swift 工具链：${err.message}`));
      return;
    }

    const pending = new Map();
    const listeners = new Set();
    const events = [];
    let nextId = 1;
    let buf = "";
    let stderr = "";
    let settled = false;
    let stalled = null; // 首次停摆或退出的 BLOCKED 错误；置位后熔断
    let exited = false; // 子进程已退出（含被信号杀死——那时 exitCode 仍是 null）
    let loadChain = Promise.resolve(); // load 串行化：新导航会取消在途的旧导航

    const eventTrail = () =>
      events.length ? `\n最近事件：${events.slice(-EVENT_RING).map((e) => JSON.stringify(e)).join(" | ")}` : "";
    const failAll = (err) => {
      for (const { reject: rej, timer } of pending.values()) {
        clearTimeout(timer);
        rej(err);
      }
      pending.clear();
    };

    child.stderr.on("data", (d) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    child.on("error", (err) => {
      const blocked = new Error(
        err.code === "ENOENT"
          ? "BLOCKED: 找不到 swift 工具链（回归夹具 L2 需要 Xcode Command Line Tools）"
          : `BLOCKED: 执行器启动失败：${err.message}`,
      );
      if (!settled) reject(blocked);
      settled = true;
      failAll(blocked);
    });
    child.on("exit", (code, signal) => {
      exited = true;
      const how = signal ? `signal ${signal}` : `code ${code}`;
      const blocked = new Error(
        `BLOCKED: 执行器已退出（${how}）${stderr ? `\nstderr：${stderr.trim().slice(-1500)}` : ""}${eventTrail()}`,
      );
      if (!settled) reject(blocked);
      settled = true;
      // 置位熔断：之后的请求立即以「已退出」失败，而不是各自空等到超时、
      // 再被报成「停摆」——原因必须是真的那个（评审实证）。
      if (!stalled) stalled = blocked;
      failAll(blocked);
      for (const l of listeners) l({ ev: "exit", code, signal });
    });
    // stdin 的 error 必须有人接。执行器刚死、退出事件还没送到时，在途的写入会以
    // EPIPE 失败；没人接就是未捕获异常——测试全过，整轮照样判失败（首次 CI
    // 实证）。管道断掉说明对面已经不在了，收编成同一个阻塞原因。
    child.stdin.on("error", (err) => {
      const blocked = new Error(
        `BLOCKED: 执行器已退出（stdin 写入失败：${err.message}）${eventTrail()}`,
      );
      // 退出事件先到时保留它给出的原因（带真实的退出码或信号）
      if (!stalled) stalled = blocked;
      failAll(stalled);
    });
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        onMessage(msg);
      }
    });

    function onMessage(msg) {
      if (msg.ev === "ready") {
        if (settled) return;
        settled = true;
        resolve(api);
        return;
      }
      if (msg.ev !== undefined) {
        events.push(msg);
        if (events.length > EVENT_RING * 4) events.splice(0, EVENT_RING * 2);
        for (const l of listeners) l(msg);
        return;
      }
      const slot = pending.get(msg.id);
      if (!slot) return;
      pending.delete(msg.id);
      clearTimeout(slot.timer);
      if (msg.ok) slot.resolve(msg.value);
      else slot.reject(new Error(`执行器指令失败：${msg.error ?? "unknown"}`));
    }

    function send(cmd) {
      return new Promise((res, rej) => {
        // 熔断：一条请求停摆后，执行器已不可信——后续请求立即以同一个阻塞
        // 原因失败，不再各自空等（否则整轮会被吊死好几分钟）。
        if (stalled) {
          rej(stalled);
          return;
        }
        const id = nextId++;
        const limit = REQUEST_TIMEOUT_MS[cmd.cmd] ?? REQUEST_TIMEOUT_MS.eval;
        const timer = setTimeout(() => {
          pending.delete(id);
          stalled = new Error(
            `BLOCKED: 执行器停摆（${cmd.cmd} 超过 ${limit / 1000} 秒未响应，后续请求不再发出）${eventTrail()}`,
          );
          failAll(stalled);
          rej(stalled);
        }, limit);
        pending.set(id, { resolve: res, reject: rej, timer });
        child.stdin.write(`${JSON.stringify({ id, ...cmd })}\n`);
      });
    }

    const api = {
      load(url, opts = {}) {
        // 串行：新导航会取消在途的旧导航。前一个 load 没落定就发下一个，
        // 两个请求的应答会对不上号（评审实证）。
        const request = loadChain.then(() =>
          send({
          cmd: "load",
          url,
          stub: opts.stub ?? "",
            label: opts.label ?? "page",
            w: opts.width ?? 300,
            h: opts.height ?? 140,
          }),
        );
        loadChain = request.then(
          () => undefined,
          () => undefined,
        );
        return request;
      },
      eval(body) {
        return send({ cmd: "eval", js: body });
      },
      async snapshot(path) {
        // 执行器不做 mkdir：目录不存在时写 PNG 会失败，这里先保证目录在
        mkdirSync(dirname(path), { recursive: true });
        return send({ cmd: "snapshot", path });
      },
      // 仅供测试：模拟执行器被系统杀死（内存吃紧时的 jetsam、解释器崩溃）
      kill() {
        child.kill("SIGKILL");
      },
      // 仅供测试：模拟「管道先断、退出事件后到」——执行器刚死时在途的 stdin
      // 写入以 EPIPE 失败。这个时序本机碰不到，runner 上碰到了。
      breakPipe() {
        const err = new Error("write EPIPE");
        err.code = "EPIPE";
        err.errno = -32;
        err.syscall = "write";
        child.stdin.emit("error", err);
      },
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      close() {
        return new Promise((res) => {
          // 信号致死时 exitCode 仍是 null，只能靠自己的 exited 标记
          if (exited || child.exitCode !== null) {
            res();
            return;
          }
          const killer = setTimeout(() => child.kill("SIGKILL"), 3000);
          child.once("exit", () => {
            clearTimeout(killer);
            res();
          });
          // stdin 关闭 → 执行器读到 EOF 自行退出，不必等 quit 的往返
          child.stdin.end();
        });
      },
    };

    setTimeout(() => {
      if (settled) return;
      settled = true;
      const blocked = new Error(`BLOCKED: 执行器 ${START_TIMEOUT_MS / 1000} 秒内未就绪${eventTrail()}`);
      reject(blocked);
      failAll(blocked);
      child.kill("SIGKILL");
    }, START_TIMEOUT_MS);
  });
}
