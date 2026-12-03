//! 任务卡片窗页面：**纯执行层**——业务判定全在 pet 窗的状态机
//! （taskcard-state.ts，回归钉在那层）。本页消费 pet 下发的
//! `task-card-update` 决策，负责：
//! ① 牌堆堆叠渲染（textContent 注入，零 innerHTML——项目红线）；新卡播
//!    入场动画、旧卡就地更新不重播（keyed 重建：2s tick 全量下发不闪）
//! ② 收起/展开（Codex 同款）：底部圆钮点一下整叠收起为「活跃数」淡绿
//!    徽标，再点展开。收起态机：内容过渡 250ms（高度→0 滑向圆钮），
//!    窗口收缩在过渡收尾后进行（透明窗，视觉无跳）；展开则先扩窗再放卡
//! ③ 自测内容高度 → setSize + 回报 `task-card-height`（pet 拿去锚定）
//! ④ 每张卡的 × 与圆钮经事件回执：`task-card-dismissed`（带 sid）、
//!    `task-card-toggle`（pet 翻转裁决），**不自行 hide**——状态单向
//!
//! 终审 C1 红线：本窗以 visible:false 创建，隐藏态 WebKit 挂起
//! requestAnimationFrame（探针实证 5s rafFired=0）——show/setSize 链
//! **绝不经过 rAF**，全部同步量高。× 点亮同理不靠 mousemove（focusable:
//! false 窗收不到）：光标位置轮询点亮 .hot。
//!
//! wire shape 与 pet 窗各自声明副本（沿 chat-event 先例）。

import { invoke } from "@tauri-apps/api/core";
import { cursorPosition, getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { emit, listen } from "@tauri-apps/api/event";

// pet → card（与 main.ts 的声明副本逐字一致）
interface TaskCardEntryPayload {
  sid: string;
  mode: "running" | "done";
  project: string | null;
  activity: string | null;
}

interface TaskCardUpdatePayload {
  visible: boolean;
  entries: TaskCardEntryPayload[];
  collapsed: boolean;
  /** 牌堆展示高度上限（逻辑 px；null = 无上限）。放不下的旧卡不渲染，
   * 圆钮活跃数仍报全量——Codex 同款：徽标计数 >= 可见卡数。 */
  maxDeckHeight: number | null;
}

const CARD_WIDTH = 300;
const LEAVE_MS = 150; // 与 taskcard.css .leaving 的 transition 同步
const DECK_STEP_PX = 8; // 牌堆深度阶梯：下层卡多沉 8px
const DECK_INSET_PX = 7; // 牌堆两侧内收：下层卡左右各缩 7px——露出的边带圆角，不是切片
const COLLAPSE_ANIM_MS = 260; // 略大于 css 高度过渡 250ms，动画收尾再缩窗
const HOT_POLL_MS = 120; // 光标轮询周期（× 与圆钮点亮）
const TOGGLE_GAP_PX = 10; // 与 taskcard.css #task-toggle margin-top 同步
const TOGGLE_SIZE_PX = 30; // 与 taskcard.css #task-toggle 尺寸同步

const wrapEl = document.getElementById("task-wrap") as HTMLElement;
const stackEl = document.getElementById("task-stack") as HTMLElement;
const toggleBtn = document.getElementById("task-toggle") as HTMLButtonElement;
const countEl = document.getElementById("task-count") as HTMLElement;

// debug.log 时间线（Sora 反馈轮：收起链路三处埋点——点圆钮没反应时先看
// 这三行断在哪一段：click → pet 翻转 → render 收起 → 缩窗完成）
function logLine(text: string): void {
  void invoke("append_debug", { line: text }).catch(() => {});
}

const win = getCurrentWindow();

// 页面侧镜像：可见性 / 收起态 / 当前活跃数（收起时圆钮实时刷新）
let shown = false;
let pageCollapsed = false;
let activeCount = 0;
let leaveTimer: number | null = null;
let shrinkTimer: number | null = null; // 收起动画收尾后的缩窗定时器
// keyed 重建：sid → 卡元素（旧卡就地更新，避免 2s tick 全量重播动画）
const cardEls = new Map<string, HTMLElement>();

function applyEntry(el: HTMLElement, e: TaskCardEntryPayload): void {
  el.classList.toggle("done", e.mode === "done");
  const projectEl = el.querySelector(".card-project") as HTMLElement;
  const activityEl = el.querySelector(".card-activity") as HTMLElement;
  projectEl.textContent = e.project ?? "";
  if (e.activity !== null) {
    activityEl.textContent = e.activity;
    activityEl.style.display = "";
  } else {
    activityEl.textContent = "";
    activityEl.style.display = "none"; // 无活动不渲染空行（不空白卡）
  }
}

function buildEntry(e: TaskCardEntryPayload): HTMLElement {
  const el = document.createElement("div");
  el.className = "task-card";
  el.dataset.sid = e.sid;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.title = "关闭";
  closeBtn.className = "card-close";
  closeBtn.textContent = "×";

  const projectEl = document.createElement("div");
  projectEl.className = "card-project";

  const activityEl = document.createElement("div");
  activityEl.className = "card-activity";

  el.append(closeBtn, projectEl, activityEl);
  applyEntry(el, e);
  return el;
}

// 布局盒中心（offset 链累加，不含 transform——scale 高亮不会造成中心漂移）
function pageCenter(el: HTMLElement): { cx: number; cy: number; w: number; h: number } {
  let x = 0;
  let y = 0;
  let node: HTMLElement | null = el;
  while (node) {
    x += node.offsetLeft;
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return {
    cx: x + el.offsetWidth / 2,
    cy: y + el.offsetHeight / 2,
    w: el.offsetWidth,
    h: el.offsetHeight,
  };
}

// 光标热区轮询：focusable:false 的窗收不到 mousemove，CSS :hover 不工作
// （实测点按才触发）——光标位置轮询点亮 .hot，视觉与 hover 一致且不牺牲
// 「卡片永不抢焦点」。仅可见时轮询。
let hotTimer: number | null = null;

function startHotPoll(): void {
  if (hotTimer !== null) return;
  hotTimer = window.setInterval(() => void updateHot(), HOT_POLL_MS);
}

function stopHotPoll(): void {
  if (hotTimer !== null) {
    window.clearInterval(hotTimer);
    hotTimer = null;
  }
  for (const el of cardEls.values()) {
    el.querySelector(".card-close")?.classList.remove("hot");
  }
  toggleBtn.classList.remove("hot");
}

async function updateHot(): Promise<void> {
  if (!shown) return;
  const [cur, pos, sf] = await Promise.all([
    cursorPosition().catch(() => null),
    win.outerPosition().catch(() => null),
    win.scaleFactor().catch(() => 1),
  ]);
  if (!cur || !pos) return;
  const scale = sf || 1;
  // 光标物理 px → 页面 CSS px（窗口原点基准；decorations:false 无标题栏）
  const cx = (cur.x - pos.x) / scale;
  const cy = (cur.y - pos.y) / scale;
  const mark = (btn: HTMLElement): void => {
    const { cx: bx, cy: by, w, h } = pageCenter(btn);
    const hot =
      Math.abs(cx - bx) <= w / 2 + 4 && Math.abs(cy - by) <= h / 2 + 4;
    btn.classList.toggle("hot", hot);
  };
  for (const el of cardEls.values()) {
    const btn = el.querySelector(".card-close") as HTMLElement | null;
    if (btn) mark(btn);
  }
  mark(toggleBtn);
}

function render(p: TaskCardUpdatePayload): void {
  if (!p.visible) {
    if (!shown) return;
    shown = false;
    stopHotPoll();
    if (shrinkTimer !== null) {
      window.clearTimeout(shrinkTimer);
      shrinkTimer = null;
    }
    if (leaveTimer !== null) {
      window.clearTimeout(leaveTimer);
      leaveTimer = null;
    }
    // 内容保持原样淡出（终审 M3：先抹空再淡出 = 一枚变矮的空白卡）
    wrapEl.classList.add("leaving");
    leaveTimer = window.setTimeout(() => {
      leaveTimer = null;
      wrapEl.classList.remove("leaving");
      wrapEl.hidden = true;
      win.hide().catch((err: unknown) => console.error("taskcard hide failed:", err));
    }, LEAVE_MS);
    return;
  }

  // 收起态先行落账：圆钮样式与活跃数始终即时刷新（收起时 tick 到达也更新）
  const wasCollapsed = pageCollapsed;
  pageCollapsed = p.collapsed;
  if (pageCollapsed !== wasCollapsed) {
    logLine(`[taskcard] render collapsed ${wasCollapsed}→${pageCollapsed} entries=${p.entries.length}`);
  }
  activeCount = p.entries.filter((e) => e.mode === "running").length;
  toggleBtn.classList.toggle("collapsed", pageCollapsed);
  countEl.textContent = String(activeCount);
  countEl.hidden = !pageCollapsed;

  // keyed 重建 + 牌堆布局。收起分两段：过渡段卡片留在 DOM 播 card-sink
  // （下滑 18px + 淡出，方向朝圆钮），shrinkTimer 到点统一「摘卡 + 缩窗」
  // ——摘出渲染树的节点物理不可能上屏（CSS 裁剪在遮挡态实证不可靠，Sora
  // 反馈轮）。展开（含收起→展开的重挂）照常挂载并播入场动画；
  // maxDeckHeight 有值时只挂载放得下的最新几张（圆钮活跃数照报全量）。
  const seen = new Set<string>();
  const frag = document.createDocumentFragment();
  const cap = p.maxDeckHeight;
  const pending: Array<{ el: HTMLElement; entry: TaskCardEntryPayload }> = [];
  const collapseStarting = pageCollapsed && !wasCollapsed;
  const remount = !pageCollapsed && wasCollapsed; // 收起→展开：重挂播入场
  let kept = 0;
  let maxKeptCardH = 0;
  if (!pageCollapsed || collapseStarting) {
    for (const entry of p.entries) {
      seen.add(entry.sid);
      let el = cardEls.get(entry.sid);
      const isNew = el === undefined;
      let node: HTMLElement;
      if (el === undefined) {
        el = buildEntry(entry);
        cardEls.set(entry.sid, el);
      } else {
        applyEntry(el, entry);
      }
      node = el;
      if (isNew || remount) {
        node.classList.add("fresh");
        node.addEventListener(
          "animationend",
          () => node.classList.remove("fresh"),
          { once: true },
        );
      }
      pending.push({ el, entry });
    }
    // 挂临时容器量高（未挂载元素 offsetHeight 为 0——终审 C1 同源约束；
    // 宽度对齐牌堆内容盒 268 = 300 − wrap 左右 margin 16×2）
    const measureHost = document.createElement("div");
    measureHost.style.cssText =
      "position:absolute;left:-9999px;top:0;width:268px;visibility:hidden;";
    for (const { el } of pending) measureHost.appendChild(el);
    stackEl.appendChild(measureHost);
    let usedH = 0;
    for (const { el } of pending) {
      const step = kept > 0 ? DECK_STEP_PX : 0;
      if (cap !== null && usedH + el.offsetHeight + step > cap) {
        continue; // 放不下：本卡及其后的旧卡全部不展示
      }
      usedH += el.offsetHeight + step;
      const depth = kept;
      el.style.zIndex = String(p.entries.length - depth);
      el.style.top = `${depth * DECK_STEP_PX}px`;
      el.style.left = `${depth * DECK_INSET_PX}px`;
      el.style.right = `${depth * DECK_INSET_PX}px`;
      frag.appendChild(el);
      maxKeptCardH = Math.max(maxKeptCardH, el.offsetHeight);
      kept += 1;
    }
    measureHost.remove();
    for (const [sid, el] of cardEls) {
      if (!seen.has(sid)) {
        el.remove();
        cardEls.delete(sid);
      }
    }
    stackEl.replaceChildren(frag);
    if (collapseStarting) stackEl.classList.add("collapsing");
  } else {
    stackEl.replaceChildren(); // 收起稳态：堆内零节点，物理不可能上屏
  }
  if (!pageCollapsed) stackEl.classList.remove("collapsing");

  if (leaveTimer !== null) {
    window.clearTimeout(leaveTimer);
    leaveTimer = null;
    wrapEl.classList.remove("leaving");
  }
  const wasHidden = !shown;
  shown = true;
  wrapEl.hidden = false;
  if (wasHidden) wrapEl.classList.add("enter");

  // 牌堆高度：收起稳态 0（堆内无卡）；过渡段维持原高（让 card-sink 有
  // 演出空间）；展开态 = 最深卡底缘（绝对定位子元素不撑父容器，须显式）。
  // 各卡内收不改变底缘计算——top 已含阶梯，高度按实际盒量。
  let deckBottom = 0;
  for (const el of cardEls.values()) {
    if (!el.isConnected) continue;
    const bottom = (parseFloat(el.style.top) || 0) + el.offsetHeight;
    deckBottom = Math.max(deckBottom, bottom);
  }
  const deckH = kept > 0 ? deckBottom : 0;
  stackEl.style.height = pageCollapsed && !collapseStarting ? "0px" : `${deckH}px`;

  // 窗口高度（透明窗：只对可见内容负责；macOS setSize 保持底边不动 +
  // body 底端对齐 → 圆钮的屏幕位置在收起/展开全程不动）
  const margins = getComputedStyle(wrapEl);
  const wrapMarginV =
    parseFloat(margins.marginTop) + parseFloat(margins.marginBottom);
  const fullH = Math.ceil(
    deckH + TOGGLE_GAP_PX + TOGGLE_SIZE_PX + wrapMarginV,
  );
  const collapsedH = Math.ceil(
    TOGGLE_GAP_PX + TOGGLE_SIZE_PX + wrapMarginV,
  );
  const setSizeTo = (h: number): void => {
    win
      .setSize(new LogicalSize(CARD_WIDTH, h))
      .then(() => win.show())
      .then(() => {
        emit("task-card-height", { height: h }).catch(() => {});
        if (wasHidden) wrapEl.classList.remove("enter"); // 触发入场过渡
      })
      .catch((err: unknown) => console.error("taskcard setSize failed:", err));
  };

  if (pageCollapsed && !wasCollapsed && wasHidden === false) {
    // 刚收起：card-sink 过渡 250ms，收尾统一「摘卡 + 缩窗」
    if (shrinkTimer === null) {
      shrinkTimer = window.setTimeout(() => {
        shrinkTimer = null;
        stackEl.classList.remove("collapsing");
        stackEl.replaceChildren(); // 摘卡（收起稳态：堆内零节点）
        setSizeTo(collapsedH);
      }, COLLAPSE_ANIM_MS);
    }
  } else if (pageCollapsed) {
    logLine(`[taskcard] collapsed render (already) entries=${p.entries.length}`);
    // 已是收起态（含隐藏后复现）：直接按收起尺寸
    if (shrinkTimer !== null) {
      window.clearTimeout(shrinkTimer);
      shrinkTimer = null;
    }
    setSizeTo(collapsedH);
    logLine(
      `[taskcard] dump: win=${window.innerWidth}x${window.innerHeight} ` +
        `stack=${stackEl.offsetHeight} stackChildren=${stackEl.querySelectorAll(".task-card").length} ` +
        `wrap=${Math.round(wrapEl.getBoundingClientRect().height)} collapsed=${pageCollapsed}`,
    );
  } else {
    // 展开态（含刚展开）：立刻扩窗，卡片在扩好的窗内过渡展开
    if (shrinkTimer !== null) {
      window.clearTimeout(shrinkTimer);
      shrinkTimer = null;
    }
    setSizeTo(fullH);
  }
  startHotPoll();
  void updateHot(); // 光标已在热区上时立刻点亮，不等首个轮询周期
  logLine(
    `[taskcard] geom: win=${window.innerWidth}x${window.innerHeight} ` +
      `stack=${stackEl.offsetHeight}/${stackEl.style.height} kept=${kept}/${p.entries.length} ` +
      `toggle=${toggleBtn.getBoundingClientRect().top.toFixed(0)} collapsed=${pageCollapsed} shown=${shown}`,
  );
}

void listen<TaskCardUpdatePayload>("task-card-update", (e) => {
  render(e.payload);
});

// × 事件委托：每张卡各自可关，回执带 sid（pet 按闩集合消音该卡本回合）
stackEl.addEventListener("click", (ev) => {
  const target = ev.target as HTMLElement | null;
  const btn = target?.closest(".card-close");
  if (btn === null || btn === undefined) return;
  const sid = (btn.closest(".task-card") as HTMLElement | null)?.dataset.sid ?? null;
  emit("task-card-dismissed", { sid }).catch(
    (err: unknown) => console.error("task-card-dismissed emit failed:", err),
  );
});

// 圆钮：只发翻转回执，收起态归 pet 裁决（状态单向）
toggleBtn.addEventListener("click", () => {
  logLine("[taskcard] toggle clicked");
  emit("task-card-toggle", {}).catch(
    (err: unknown) => console.error("task-card-toggle emit failed:", err),
  );
});
