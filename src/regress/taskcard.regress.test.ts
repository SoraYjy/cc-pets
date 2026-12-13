import {
  afterEach,
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { startPageRunner, type PageRunner } from "./swift-runner.mjs";
import { TAURI_STUB } from "./tauri-stub";
import {
  RegressBlockedError,
  artifactPath,
  startVite,
  waitFor,
  waitReady,
  type ViteHandle,
} from "./fixture";
import { TASKCARD_COLLECTOR, type TaskcardState } from "./collectors";
import {
  cardCountViolations,
  cardsInsideViewport,
  countVisibilityViolations,
  deckOrderViolations,
  togglePlacementViolations,
  windowHeightViolations,
} from "./invariants";

// 任务卡页的 L2 回归用例（回归机制第 1 步，Task 4）：真实页面 + 真 WebKit +
// 桩 Tauri 桥。断言的是 spec.md §1.3 的 C1–C9 与页面级 W3。
//
// 防空转两条铁律：
//   ① 发完决策先等页面确实响应（节点数变化），再做断言——就绪竞态下事件
//      会落空，不等就会「0 张卡、检查器全绿」。
//   ② 断言与截图前等稳态：尺寸连续数次不变且无进行中的动画。

interface Entry {
  sid: string;
  mode: "running" | "done";
  project: string | null;
  activity: string | null;
}

const running = (i: number): Entry => ({
  sid: `s${i}`,
  mode: "running",
  project: `proj-${i}`,
  activity: "Bash: npm test",
});
const E = (n: number): Entry[] => Array.from({ length: n }, (_, i) => running(i + 1));
const DONE: Entry = { sid: "s9", mode: "done", project: "proj-done", activity: null };

/** 牌堆在窗内的水平投影：窗宽 300 − 两侧外边距 16 */
const DECK_L = 16;
const DECK_R = 284;
/** 圆钮块：间距 10 + 圆钮 24 + 上下外边距 16 + 6 */
const TOGGLE_BLOCK = 56;
/** 稳态转换的期限（C6） */
const SETTLE_MS = 600;

// 页面侧稳态谓词：视口尺寸与上次相同、且没有进行中的动画，连续 3 次成立
const STABLE = `
  var s = window.__regress.stable || (window.__regress.stable = { v: "", n: 0 });
  var v = window.innerWidth + "x" + window.innerHeight;
  if (v !== s.v) { s.v = v; s.n = 0; return false; }
  if (document.getAnimations().length > 0) { s.n = 0; return false; }
  s.n += 1;
  return s.n >= 3;
`;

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

beforeEach(async () => {
  await runner.load(`${vite.url}taskcard.html`, {
    width: 300,
    height: 140,
    label: "taskcard",
    stub: TAURI_STUB,
  });
  await waitReady(runner, { listens: 2 });
  // 前提（spec 1.6 规则 3）：窗口被 WebKit 判为遮挡时动画时间线冻结在 0，
  // 此时的几何与动画断言不可信——判阻塞而不是通过
  const visibility = await runner.eval<string>("return document.visibilityState");
  if (visibility !== "visible") {
    throw new RegressBlockedError(
      `页面不可见（visibilityState=${visibility}），几何与动画断言不可信`,
    );
  }
}, 90_000); // 比驱动的加载超时（60s）长：让「阻塞」先于裸的钩子超时出现

afterEach(async () => {
  // 只吞「页面已不可用」的求值错误（beforeEach 已经报过错）；断言失败必须
  // 照常抛出。曾经把断言也包在 try 里——守卫从不生效，页面调了白名单之外
  // 的命令也全绿（整轮评审的 Critical）。
  let unexpected: string[];
  try {
    unexpected = await runner.eval<string[]>("return window.__regress.unexpected");
  } catch {
    return;
  }
  expect(unexpected, "页面调用了桩白名单之外的 Tauri 命令").toEqual([]);
});

async function update(
  entries: Entry[],
  collapsed: boolean,
  maxDeckHeight: number | null,
): Promise<void> {
  await runner.eval(
    `window.__regress.stable = null;
     window.__regress.fire('task-card-update', ${JSON.stringify({
       visible: true,
       entries,
       collapsed,
       maxDeckHeight,
     })}); return "fired"`,
  );
}

async function anchor(shiftX: number): Promise<void> {
  await runner.eval(
    `window.__regress.fire('task-card-anchor', ${JSON.stringify({ shiftX })}); return "fired"`,
  );
}

// 每次取状态都核对页面可见（spec 1.6 规则 3）：窗口被 WebKit 判为遮挡时
// 动画时间线冻结在 0，几何与动画断言不可信——判阻塞，不判通过。
const collect = async (): Promise<TaskcardState> => {
  const state = await runner.eval<TaskcardState>(TASKCARD_COLLECTOR);
  if (state.visibility !== "visible") {
    throw new RegressBlockedError(
      `页面不可见（visibilityState=${state.visibility}），几何与动画断言不可信`,
    );
  }
  return state;
};

/** 展开到稳态：等到卡数到位，再等尺寸不变且无动画。有高度上限时卡数
 * 取决于各卡实际高度，只能等「至少挂了一张」 */
async function expandTo(entries: Entry[], maxDeckHeight: number | null = null): Promise<TaskcardState> {
  await update(entries, false, maxDeckHeight);
  await waitFor(
    runner,
    maxDeckHeight !== null
      ? "return document.querySelectorAll('.task-card').length > 0"
      : `return document.querySelectorAll('.task-card').length === ${entries.length}`,
    { timeoutMs: SETTLE_MS },
  );
  await waitFor(runner, STABLE, { timeoutMs: SETTLE_MS });
  return collect();
}

/** 收起到稳态。「堆内节点清零」是终点标记（与缩窗同一个定时器回调），但它在
 * 全新页面上恒真——所以还要等「窗口真的缩成了收起高度」，这才证明页面处理
 * 了这份决策（防空转②：事件落空时不能空转通过）。 */
async function collapseTo(entries: Entry[]): Promise<TaskcardState> {
  await update(entries, true, null);
  await waitFor(runner, "return document.getElementById('task-stack').children.length === 0", {
    timeoutMs: SETTLE_MS,
  });
  await waitFor(runner, `return window.innerHeight === ${TOGGLE_BLOCK}`, { timeoutMs: SETTLE_MS });
  await waitFor(runner, STABLE, { timeoutMs: SETTLE_MS });
  return collect();
}

describe("taskcard page (L2, real WebKit)", () => {
  for (const n of [1, 2, 5]) {
    it(`expanded with ${n} running entr${n === 1 ? "y" : "ies"}: C1 C2 C3 C5 C8`, async () => {
      const state = await expandTo(E(n));
      // 防空转①：先确认确实看到了预期数量的卡
      expect(state.cards.length).toBe(n);

      // C1 的文本部分：每张卡显示项目名与活动行。卡数对了、内容错了也要红。
      expect(state.cardTexts).toEqual(
        Array.from({ length: n }, (_, i) => ({ project: `proj-${i + 1}`, activity: "Bash: npm test" })),
      );

      expect(cardCountViolations(state.cards.length, n, Number.POSITIVE_INFINITY)).toEqual([]);
      expect(cardsInsideViewport(state.cards, state.viewport)).toEqual([]);
      expect(deckOrderViolations(state.cards)).toEqual([]);
      expect(countVisibilityViolations(false, state.countDisplay)).toEqual([]);
      expect(windowHeightViolations(false, state.viewport.b, parseFloat(state.stackHeight))).toEqual([]);

      // 最前面一张满宽 268；每深一层两侧各内收 7px、下沉 8px——露出的是带圆角的边
      for (let i = 0; i < state.cards.length; i++) {
        const c = state.cards[i];
        expect(c.r - c.l).toBeCloseTo(268 - 14 * i, 0);
        if (i > 0) {
          expect(c.l).toBeGreaterThan(state.cards[i - 1].l);
          expect(c.t).toBeGreaterThan(state.cards[i - 1].t);
        }
      }
      if (n === 2) await runner.snapshot(artifactPath("taskcard-expanded-2.png"));
    }, 30_000);
  }

  for (const shiftX of [0, 76, -76]) {
    it(`toggle offset ${shiftX}px stays inside the window and under the deck: W3`, async () => {
      await anchor(shiftX);
      const state = await expandTo(E(2));
      // 防空转：偏移确实落到了元素上
      expect(state.toggleStyleLeft).toBe(`${shiftX}px`);
      const centerX = (state.toggle.l + state.toggle.r) / 2;
      expect(centerX).toBeCloseTo(state.viewport.r / 2 + shiftX, 0);
      expect(togglePlacementViolations(state.toggle, state.viewport, DECK_L, DECK_R)).toEqual([]);
      if (shiftX === 76) await runner.snapshot(artifactPath("taskcard-shift-76.png"));
    }, 30_000);
  }

  for (const shiftX of [76, -76]) {
    it(`collapsed toggle offset ${shiftX}px keeps count centered inside the circle: W3`, async () => {
      const state = await collapseTo(E(2));
      expect(state.countText).toBe("2");
      await anchor(shiftX);
      await waitFor(
        runner,
        `return document.getElementById('task-toggle').style.left === '${shiftX}px'`,
        { timeoutMs: SETTLE_MS },
      );
      const after = await collect();
      const centerX = (after.toggle.l + after.toggle.r) / 2;
      expect(centerX).toBeCloseTo(after.viewport.r / 2 + shiftX, 0);
      expect(togglePlacementViolations(after.toggle, after.viewport, DECK_L, DECK_R)).toEqual([]);
      const countRect = await runner.eval<{ l: number; r: number; t: number; b: number }>(
        `var r = document.getElementById('task-count').getBoundingClientRect();
         return { l: r.left, r: r.right, t: r.top, b: r.bottom };`,
      );
      const countCx = (countRect.l + countRect.r) / 2;
      const countCy = (countRect.t + countRect.b) / 2;
      const toggleCy = (after.toggle.t + after.toggle.b) / 2;
      expect(Math.abs(countCx - centerX)).toBeLessThanOrEqual(1);
      expect(Math.abs(countCy - toggleCy)).toBeLessThanOrEqual(1);
    }, 30_000);
  }

  it("collapse clears the deck, shows the count: C4 C8", async () => {
    await expandTo(E(2));
    const state = await collapseTo(E(2));
    expect(state.stackChildren).toBe(0);
    expect(state.cards).toEqual([]);
    expect(state.toggleClasses.split(/\s+/)).toContain("collapsed");
    expect(state.countText).toBe("2");
    expect(countVisibilityViolations(true, state.countDisplay)).toEqual([]);
    expect(windowHeightViolations(true, state.viewport.b, parseFloat(state.stackHeight))).toEqual([]);
    await runner.snapshot(artifactPath("taskcard-collapsed.png"));
  }, 30_000);

  it("expand after collapse restores the deck: C5", async () => {
    await expandTo(E(2));
    await collapseTo(E(2));
    const state = await expandTo(E(2));
    expect(state.cards.length).toBe(2);
    expect(state.toggleClasses.split(/\s+/)).not.toContain("collapsed");
    expect(countVisibilityViolations(false, state.countDisplay)).toEqual([]);
  }, 30_000);

  // 回归钉（Task 7 修复）：页面收到的第一份决策就是收起时，卡片曾被挂进
  // DOM 却永不摘除——收起定时器只在「页面此前已呈现」时才武装。
  it("first reveal already collapsed mounts no cards: C4", async () => {
    const state = await collapseTo(E(2));
    // 防空转：全新页面上「堆内零节点」恒真，必须同时看到页面确实呈现了收起态
    expect(state.wrapHidden).toBe(false);
    expect(state.viewport.b).toBe(TOGGLE_BLOCK);
    expect(state.toggleClasses.split(/\s+/)).toContain("collapsed");
    expect(state.countText).toBe("2");
    expect(state.stackChildren).toBe(0);
    expect(state.cards).toEqual([]);
  }, 30_000);

  // 回归钉（夹具截图发现，Task 7 修复）：收起定时器的回调曾只摘卡、缩窗，
  // 没把牌堆的显式高度归零——圆钮被 64px 高的空堆顶出 56px 的视口，要等
  // 下一次例行更新（≤2s）才回来。结构断言（节点数、类名、计数）对它无感，
  // 只有「圆钮完整在视口内」这条几何不变量抓得到。
  it("toggle stays inside the viewport right after collapsing: W3", async () => {
    await expandTo(E(2));
    const state = await collapseTo(E(2));
    expect(togglePlacementViolations(state.toggle, state.viewport, DECK_L, DECK_R)).toEqual([]);
  }, 30_000);

  // 边界路径：下沉动画的 260ms 窗口内又来一份收起决策 → 走「收起稳态」分支，
  // 立即缩窗。此刻牌堆高度必须已经归零（且不走过渡），否则圆钮从视口下方
  // 滑进来——窗口缩到 56 的瞬间就得在视口内，不能等到稳态才对。
  it("a second collapsed decision during the sink keeps the toggle in view at shrink time", async () => {
    await expandTo(E(2));
    await update(E(2), true, null); // 开始收起：下沉动画播放中
    await new Promise((resolve) => setTimeout(resolve, 60));
    await update(E(2), true, null); // 过渡段内的第二份收起决策：立即缩窗
    await waitFor(runner, "return window.innerHeight === 56", { timeoutMs: SETTLE_MS });
    const state = await collect(); // 不等稳态：缩窗的瞬间就要对
    expect(state.stackChildren).toBe(0);
    expect(togglePlacementViolations(state.toggle, state.viewport, DECK_L, DECK_R)).toEqual([]);
  }, 30_000);

  it("replaying the same decision is idempotent: C7", async () => {
    const entries = E(2);
    await expandTo(entries);
    // 同一次求值里：先记下现有卡片元素，再重放决策，然后逐项比对——render
    // 在事件回调里同步完成，跨两次求值会引入无关的异步
    const result = await runner.eval<{ same: boolean; fresh: number }>(
      `window.__regress.keep = Array.prototype.slice.call(document.querySelectorAll('.task-card'));
       window.__regress.fire('task-card-update', ${JSON.stringify({
         visible: true,
         entries,
         collapsed: false,
         maxDeckHeight: null,
       })});
       var now = Array.prototype.slice.call(document.querySelectorAll('.task-card'));
       return {
         same: now.length === window.__regress.keep.length &&
                now.every(function (el, i) { return el === window.__regress.keep[i]; }),
         fresh: now.filter(function (el) { return el.classList.contains('fresh'); }).length,
       };`,
    );
    expect(result).toEqual({ same: true, fresh: 0 });
    await waitFor(runner, STABLE, { timeoutMs: SETTLE_MS });
    const state = await collect();
    expect(state.cards.length).toBe(2);
  }, 30_000);

  it("deck height cap drops the oldest cards, the count still reports all: C9", async () => {
    const state = await expandTo(E(5), 150);
    expect(state.cards.length).toBeGreaterThan(0);
    expect(state.cards.length).toBeLessThan(5);
    let used = 0;
    state.cards.forEach((c, i) => {
      used += (i > 0 ? 8 : 0) + Math.ceil(c.b - c.t);
    });
    expect(used).toBeLessThanOrEqual(150);
    expect(deckOrderViolations(state.cards)).toEqual([]);

    const collapsed = await collapseTo(E(5));
    expect(collapsed.countText).toBe("5");
  }, 30_000);

  it("× reports its sid and the toggle reports a flip", async () => {
    await expandTo(E(2));
    await runner.eval(
      `Array.prototype.find.call(document.querySelectorAll('.task-card'), function (el) {
         return el.getAttribute('data-sid') === 's2';
       }).querySelector('.card-close').click();
       document.getElementById('task-toggle').click();
       return "clicked";`,
    );
    const emitted = await runner.eval<[string, unknown][]>("return window.__regress.emitted");
    expect(emitted).toContainEqual(["task-card-dismissed", { sid: "s2" }]);
    expect(emitted).toContainEqual(["task-card-toggle", {}]);
  }, 30_000);

  it("a done entry carries the done class and is not counted as running", async () => {
    const state = await expandTo([DONE]);
    expect(state.cards.length).toBe(1);
    expect(state.runningCount).toBe(0);
    // 完成态：显示项目名，没有活动行（不渲染空行）
    expect(state.cardTexts).toEqual([{ project: "proj-done", activity: null }]);
    const cls = await runner.eval<string>(
      "return document.querySelector('.task-card').className",
    );
    expect(cls.split(/\s+/)).toContain("done");
  }, 30_000);

  // C6 的后半句：必要的清理不依赖 rAF。夹具窗口恒可见，rAF 永远会触发，
  // 直接测是测不出来的——把 rAF 换成永不回调（模拟窗口被遮挡时 WebKit 的行为），
  // 收起与展开仍须在期限内到达稳态。
  it("collapse and expand reach steady state without requestAnimationFrame", async () => {
    await expandTo(E(2));
    await runner.eval("window.requestAnimationFrame = function () { return 0; }; return 1");
    const collapsed = await collapseTo(E(2));
    expect(collapsed.stackChildren).toBe(0);
    expect(collapsed.viewport.b).toBe(TOGGLE_BLOCK);
    const expanded = await expandTo(E(2));
    expect(expanded.cards.length).toBe(2);
    expect(expanded.viewport.b).toBeGreaterThan(TOGGLE_BLOCK);
  }, 30_000);

  it("hiding fades out then hides the window", async () => {
    await expandTo(E(1));
    await runner.eval(
      `window.__regress.fire('task-card-update', ${JSON.stringify({
        visible: false,
        entries: [],
        collapsed: false,
        maxDeckHeight: null,
      })}); return "fired"`,
    );
    await waitFor(runner, "return document.getElementById('task-wrap').hidden === true", {
      timeoutMs: 1_500,
    });
    const calls = await runner.eval<string[]>("return window.__regress.calls");
    expect(calls).toContain("plugin:window|hide");
  }, 30_000);

  it("the window background stays transparent: X2", async () => {
    const state = await expandTo(E(1));
    for (const bg of state.backgrounds) {
      // rgba(0, 0, 0, 0) / transparent —— 透明窗不得出现底色
      expect(bg === "transparent" || /,\s*0\)$/.test(bg), `${bg}`).toBe(true);
    }
  }, 30_000);

  it("window height is the toggle block when collapsed", async () => {
    await expandTo(E(3));
    const state = await collapseTo(E(3));
    expect(state.viewport.b).toBe(TOGGLE_BLOCK);
  }, 30_000);
});
