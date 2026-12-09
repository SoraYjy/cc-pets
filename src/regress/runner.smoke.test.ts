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

  const shot = await runner.snapshot(artifactPath("smoke.png"));
  // 自截图按窗口 backing scale 出图：像素宽 = 逻辑宽 × scaleFactor
  expect(shot.px[0]).toBe(Math.round(300 * info.scaleFactor));
  expect(shot.px[1]).toBe(Math.round(140 * info.scaleFactor));
}, 60_000);
