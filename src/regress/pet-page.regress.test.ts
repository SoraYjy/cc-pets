import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { startPageRunner, type PageRunner } from "./swift-runner.mjs";
import { petPageStub } from "./tauri-stub";
import { RegressBlockedError, startVite, waitFor, type ViteHandle } from "./fixture";

// 助手主页面的 L2 回归用例（2026-12 形象格式对齐 Codex Pets）：真实页面 +
// 真 WebKit + 桩 Tauri 桥。断言的是每个动作画在精灵图的哪一行上——
// 待机、干活、完成、挥手、失败各对应一行，行号是 spec.md §1.3 的 K3。
//
// 这里的行号都是按比例 1 量的（见 petRow）：测试形象与内置形象的比例都是 1。
// 每个用例自己加载页面（选中的形象随用例变），所以不用固定的 beforeEach。
//
// 防空转：发完事件先等页面确实画到那一行（waitRow），再往下走。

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

afterEach(async () => {
  // 只吞「页面已不可用」的求值错误；页面调了桩白名单之外的命令必须红出来
  let unexpected: string[];
  try {
    unexpected = await runner.eval<string[]>("return window.__regress.unexpected");
  } catch {
    return;
  }
  expect(unexpected, "页面调用了桩没有应答的 Tauri 命令").toEqual([]);
});

/** 精灵格的高：背景位置每换一行挪这么多像素（比例 1） */
const ROW_PX = 208;
/** 比这条命令的等待上限略长，让「阻塞」先于裸的超时出现 */
const PAGE_TIMEOUT_MS = 90_000;

/** 页面此刻把精灵画在第几行；比例 1 时它就是行号 */
const ROW_BODY = `
  var p = document.getElementById("pet");
  var y = parseFloat(p.style.backgroundPosition.split(" ")[1]);
  var row = Math.round(-y / ${ROW_PX});`;

/** 加载助手页，等形象挂上（背景图是 blob: 地址或 /pet/ 下的文件），再确认窗口可见 */
async function loadPetPage(petId: string): Promise<void> {
  await runner.load(`${vite.url}index.html`, {
    width: 288,
    height: 312,
    label: "pet",
    stub: petPageStub(petId),
  });
  await waitFor(
    runner,
    `var p = document.getElementById("pet");
     if (!p) return false;
     var bg = p.style.backgroundImage;
     return bg.indexOf("blob:") !== -1 || bg.indexOf("/pet/") !== -1;`,
    { timeoutMs: 10_000 },
  );
  // 前提（spec 1.6 规则 3）：窗口被判遮挡时 WebKit 把动画时间线冻在 0，
  // rAF 不走、帧不换，行号断言不可信——判阻塞
  const visibility = await runner.eval<string>("return document.visibilityState");
  if (visibility !== "visible") {
    throw new RegressBlockedError(
      `页面不可见（visibilityState=${visibility}），行号断言不可信`,
    );
  }
}

function petRow(): Promise<number> {
  return runner.eval<number>(`${ROW_BODY}\nreturn row;`);
}

/** 等页面把精灵画到第 row 行：每 30ms 量一次，2 秒内没到就抛错 */
function waitRow(row: number): Promise<unknown> {
  return waitFor(runner, `${ROW_BODY}\nreturn row === ${row};`, { timeoutMs: 2_000 });
}

/** 按真实事件的形状回调页面已注册的监听 */
function fire(event: string, payload: unknown): Promise<unknown> {
  return runner.eval(
    `window.__regress.fire(${JSON.stringify(event)}, ${JSON.stringify(payload)});`,
  );
}

const TURN_DONE = {
  sessionId: "s1",
  cwd: "/tmp/p",
  summary: "ok",
  name: "t",
  durationMs: 1000,
  failed: null,
};

describe("pet page: each action on its row", () => {
  it("idle sits on row 0, working on row 1, a finished turn on row 2", async () => {
    await loadPetPage("default");
    await waitRow(0);
    await fire("session-status", { working: true });
    await waitRow(1);
    await fire("turn-complete", TURN_DONE);
    await waitRow(2);
    expect(await petRow()).toBe(2);
  }, PAGE_TIMEOUT_MS);
});
