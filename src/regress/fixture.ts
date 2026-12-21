// L2 页面夹具的公共设施（回归机制第 1 步，Task 3）。
//
// 两种「不通过」要分清（spec.md §1.6 规则 1）：
//   • 失败：产品行为不符合不变量。例如状态转换在 600ms 内没到稳态（C6）。
//   • 阻塞（RegressBlockedError，消息以 BLOCKED 开头）：前提不成立，结论
//     无从谈起——执行器起不来、页面不可见、页面服务起不来。阻塞不算通过。
// vitest 没有第三态，阻塞表现为带 BLOCKED 标记的失败。

import { createServer } from "vite";

import { petsServerPlugin } from "./pets-server.mjs";
import { regressRoot, type PageRunner } from "./swift-runner.mjs";

export class RegressBlockedError extends Error {
  constructor(message: string) {
    super(`BLOCKED: ${message}`);
    this.name = "RegressBlockedError";
  }
}

export interface ViteHandle {
  /** 形如 http://127.0.0.1:54321/ （带结尾斜杠） */
  url: string;
  close(): Promise<void>;
}

// 夹具自带的页面服务：临时端口、仅本机、关闭热更新。与工作树源码始终
// 同步，不要求开着 dev server，也不要求先构建。形象目录挂在
// /__regress_pets/（pets-server.mjs），给桩的 list_pets / read_pet_sheet 用。
export async function startVite(): Promise<ViteHandle> {
  let server: Awaited<ReturnType<typeof createServer>>;
  try {
    server = await createServer({
      plugins: [petsServerPlugin()],
      logLevel: "silent",
      server: { port: 0, strictPort: false, host: "127.0.0.1", hmr: false },
    });
    await server.listen();
  } catch (err) {
    throw new RegressBlockedError(`页面服务启动失败：${(err as Error).message}`);
  }
  const url = server.resolvedUrls?.local[0];
  if (!url) {
    await server.close();
    throw new RegressBlockedError("页面服务启动后没有给出地址");
  }
  return { url, close: () => server.close() };
}

export interface WaitForOptions {
  /** 默认 2000ms */
  timeoutMs?: number;
  /** 默认 30ms */
  intervalMs?: number;
}

// 等条件，不睡固定时长（spec.md §1.6 规则 2）：反复执行函数体直到返回值为
// truthy。超时是**失败**而不是阻塞——「状态在期限内没到稳态」本身就是
// 产品行为不符合预期的证据。
export async function waitFor<T>(
  runner: PageRunner,
  body: string,
  opts: WaitForOptions = {},
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 2_000;
  const intervalMs = opts.intervalMs ?? 30;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await runner.eval<T>(body);
    if (value) return value;
    if (Date.now() >= deadline) {
      throw new Error(`等待条件超时（${timeoutMs}ms）：${body.slice(0, 200)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// 页面就绪：文档加载完成，且页面已注册预期数量的监听。
//
// 不能用执行器的导航完成信号代替——实测它可能先于模块脚本执行到达，
// 此时发出的事件会落空。
// 就绪是前提：等不到不是「产品行为不符」，是「无从验证」——判阻塞。
export async function waitReady(
  runner: PageRunner,
  opts: { listens: number; timeoutMs?: number },
): Promise<void> {
  try {
    await waitFor(
      runner,
      `return document.readyState === "complete" && !!window.__regress &&
        window.__regress.calls.filter(function (c) { return c.slice(-7) === "|listen"; }).length >= ${opts.listens}`,
      { timeoutMs: opts.timeoutMs ?? 10_000 },
    );
  } catch (err) {
    throw new RegressBlockedError(`页面未就绪（${(err as Error).message}）`);
  }
}

// 稳态：页面上没有进行中的动画与过渡
export function settle(runner: PageRunner, timeoutMs = 600): Promise<unknown> {
  return waitFor(runner, "return document.getAnimations().length === 0", { timeoutMs });
}

/** 截图产物路径：<repo>/regress-artifacts/<name>（目录已加入 .gitignore） */
export function artifactPath(name: string): string {
  return `${regressRoot()}/regress-artifacts/${name}`;
}
