import { afterAll, beforeAll, expect, it } from "vitest";

import { startPageRunner, type PageRunner } from "./swift-runner.mjs";
import { TAURI_STUB } from "./tauri-stub";
import {
  RegressBlockedError,
  artifactPath,
  settle,
  startVite,
  waitFor,
  waitReady,
  type ViteHandle,
} from "./fixture";

// 执行器冒烟（回归机制第 1 步 Task 3）：证明「真 WebKit + 桩 Tauri 桥 +
// 屏幕外窗口」这条链路能驱动真实页面。只验链路，不变量断言在
// taskcard.regress.test.ts（Task 4）。
let vite: ViteHandle;
let runner: PageRunner;

beforeAll(async () => {
  vite = await startVite();
  runner = await startPageRunner();
}, 120_000);

afterAll(async () => {
  await runner?.close();
  await vite?.close();
});

it("drives the real taskcard page in an off-screen WebKit", async () => {
  const info = await runner.load(`${vite.url}taskcard.html`, {
    width: 300,
    height: 140,
    label: "taskcard",
    stub: TAURI_STUB,
  });
  await waitReady(runner, { listens: 2 });

  // 前提（spec 1.6 规则 3）：页面必须被 WebKit 判为可见，否则动画与定时器
  // 不可信——判阻塞而不是通过。
  const visibility = await runner.eval<string>("return document.visibilityState");
  if (visibility !== "visible") {
    throw new RegressBlockedError(`页面不可见（visibilityState=${visibility}），几何与动画断言不可信`);
  }

  const entries = [
    { sid: "s1", mode: "running", project: "cc-pets", activity: "Bash: npm test" },
    { sid: "s2", mode: "running", project: "wzguides", activity: "Edit: main.go" },
  ];
  await runner.eval(
    `window.__regress.fire('task-card-update', ${JSON.stringify({
      visible: true,
      entries,
      collapsed: false,
      maxDeckHeight: null,
    })}); return "fired"`,
  );
  // 事件可能落空（就绪竞态）：等到页面确实响应为止，而不是睡固定时长
  await waitFor(runner, "return document.querySelectorAll('.task-card').length === 2");

  expect(await runner.eval<number>("return document.querySelectorAll('.task-card').length")).toBe(2);
  expect(await runner.eval<string[]>("return window.__regress.unexpected")).toEqual([]);

  // 截图前等稳态：入场动画的中途帧会误导人（半透明、位移中）
  await settle(runner);

  // 视口必须跟着页面的 set_size 请求走。这条链路曾经静默失效（桩按错误的
  // 字段名取宽高，取到 undefined），而本冒烟测试照样通过——它断言的截图
  // 尺寸恰好等于初始加载尺寸。所以单独钉住：执行器照不照办，看得见。
  const viewport = await runner.eval<{ requested: number[]; actual: number[] }>(
    "return { requested: window.__regress.lastSize, actual: [window.innerWidth, window.innerHeight] }",
  );
  expect(viewport.requested?.[0], "页面没有发起 set_size").toBe(300);
  expect(viewport.requested?.[1], "页面请求的高度必须为正").toBeGreaterThan(0);
  expect(viewport.actual, "执行器没有按 set_size 改视口").toEqual(viewport.requested);

  const shot = await runner.snapshot(artifactPath("smoke.png"));
  // 自截图按窗口 backing scale 出图：像素宽 = 逻辑宽 × scaleFactor
  expect(shot.px[0]).toBe(Math.round(viewport.actual[0] * info.scaleFactor));
  expect(shot.px[1]).toBe(Math.round(viewport.actual[1] * info.scaleFactor));
}, 60_000);

// 停摆必须表现为「阻塞」而不是把整轮吊死（spec.md §1.6 规则 1）。实机在高
// 负载下见过一次：vitest 30 秒判超时后，测试里的请求仍挂了四分多钟。这里用
// 「把页面 JS 线程卡住 30 秒的求值」模拟停摆——不依赖机器当时忙不忙。
// 必须是本文件最后一枚：它会让执行器熔断。
it("a stalled page reports BLOCKED and later requests fail fast", async () => {
  const started = Date.now();
  await expect(
    runner.eval("var t = Date.now(); while (Date.now() - t < 30000) {} return 1"),
  ).rejects.toThrow(/^BLOCKED: 执行器停摆/);
  const firstMs = Date.now() - started;
  expect(firstMs, "停摆应在十几秒内被判出").toBeLessThan(20_000);

  // 熔断：之后的请求立即以同一个阻塞原因失败，不再各自空等
  const again = Date.now();
  await expect(runner.eval("return 1")).rejects.toThrow(/^BLOCKED: 执行器停摆/);
  expect(Date.now() - again, "熔断后的请求应立即失败").toBeLessThan(1_000);
}, 60_000);
