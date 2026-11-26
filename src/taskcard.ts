//! 任务卡片窗页面：**纯执行层**——业务判定全在 pet 窗的状态机
//! （taskcard-state.ts，回归钉在那层）。本页消费 pet 下发的
//! `task-card-update` 决策，负责四件事：
//! ① 堆叠渲染（textContent 注入，零 innerHTML——项目红线）；多任务
//!    各一张卡、entries[0] 在最上（最新），新卡播入场动画、旧卡就地
//!    更新不重播（keyed 重建：2s tick 全量下发也不闪）
//! ② 自测内容高度 → setSize + 回报 `task-card-height`（pet 拿去锚定）
//! ③ 窗的 show/hide 与入场/退场过渡（.enter / .leaving）
//! ④ 每张卡的 × 经事件委托回执 `task-card-dismissed`，**不自行 hide**
//!    ——状态单向：pet 收到回执重新裁决，下发 visible false 后本页才退场
//!
//! 终审 C1 红线：本窗以 visible:false 创建，隐藏态 WebKit 挂起
//! requestAnimationFrame（探针实证 5s rafFired=0）——show/setSize 链
//! **绝不经过 rAF**，全部走「unhide → 同步量高 → setSize → show」。
//!
//! wire shape 与 pet 窗各自声明副本（沿 chat-event 先例）。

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
}

const CARD_WIDTH = 300;
const LEAVE_MS = 150; // 与 taskcard.css .leaving 的 transition 同步
const DECK_STEP_PX = 16; // 牌堆深度阶梯：下层卡比上层多沉 16px——底边条清晰可见，一摞卡片的感觉（Sora 指定：不完全遮挡）
const HOT_POLL_MS = 120; // 光标轮询周期（× 点亮用，见下）

const stackEl = document.getElementById("task-stack") as HTMLElement;

const win = getCurrentWindow();

// 页面侧可见性镜像（驱动 show/enter 与 leaving→hide 分支）
let shown = false;
let leaveTimer: number | null = null;
// keyed 重建：sid → 卡元素（旧卡就地更新，避免 2s tick 全量重播动画）
const cardEls = new Map<string, HTMLElement>();

function applyEntry(el: HTMLElement, e: TaskCardEntryPayload): void {
  el.classList.toggle("done", e.mode === "done");
  const projectEl = el.querySelector(".card-project") as HTMLElement;
  const activityEl = el.querySelector(".card-activity") as HTMLElement;
  // textContent 注入（红线）；project null → 空串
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

// 布局盒中心（offset 链累加，**不含 transform**——.hot 的 scale 不会造成
// 中心漂移振荡）
function pageCenter(el: HTMLElement): { cx: number; cy: number; w: number; h: number } {
  let x = 0;
  let y = 0;
  let node: HTMLElement | null = el;
  while (node) {
    x += node.offsetLeft;
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return { cx: x + el.offsetWidth / 2, cy: y + el.offsetHeight / 2, w: el.offsetWidth, h: el.offsetHeight };
}

// × 点亮轮询：focusable:false 的窗收不到 mousemove，CSS :hover 在本窗不
// 工作（实测点按才触发）——改由光标位置轮询点亮 .hot，视觉与 hover 一致
// 且不牺牲「卡片永不抢焦点」。仅在可见时轮询；定时器在隐藏窗也照跑
// （终审探针：interval 照跑、rAF 挂起），shown 门禁兜住。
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
  for (const el of cardEls.values()) {
    const btn = el.querySelector(".card-close") as HTMLElement | null;
    if (!btn) continue;
    const { cx: bx, cy: by, w, h } = pageCenter(btn);
    const hot =
      Math.abs(cx - bx) <= w / 2 + 4 && Math.abs(cy - by) <= h / 2 + 4;
    btn.classList.toggle("hot", hot);
  }
}

function render(p: TaskCardUpdatePayload): void {
  if (!p.visible) {
    if (!shown) return;
    shown = false;
    stopHotPoll();
    if (leaveTimer !== null) {
      window.clearTimeout(leaveTimer);
      leaveTimer = null;
    }
    // 内容保持原样淡出（终审 M3：先抹空再淡出 = 一枚变矮的空白卡）
    stackEl.classList.add("leaving");
    leaveTimer = window.setTimeout(() => {
      leaveTimer = null;
      stackEl.classList.remove("leaving");
      stackEl.hidden = true;
      win.hide().catch((err: unknown) => console.error("taskcard hide failed:", err));
    }, LEAVE_MS);
    return;
  }

  // keyed 重建 + 牌堆布局：entries[0]（最新）z 最高、贴顶层；越深越沉
  // DECK_STEP_PX（底缘露 5px/层作层数提示）。新卡播入场动画（.fresh，
  // animationend 摘除），旧卡就地更新不重播（无 animation 属性，DOM
  // 移动/样式写入都不触发重播）。
  const seen = new Set<string>();
  const frag = document.createDocumentFragment();
  const n = p.entries.length;
  for (const [i, entry] of p.entries.entries()) {
    seen.add(entry.sid);
    let el = cardEls.get(entry.sid);
    if (el === undefined) {
      el = buildEntry(entry);
      cardEls.set(entry.sid, el);
      el.classList.add("fresh");
      const node = el;
      node.addEventListener(
        "animationend",
        () => node.classList.remove("fresh"),
        { once: true },
      );
    } else {
      applyEntry(el, entry);
    }
    el.style.zIndex = String(n - i);
    el.style.top = `${i * DECK_STEP_PX}px`;
    frag.appendChild(el);
  }
  for (const [sid, el] of cardEls) {
    if (!seen.has(sid)) {
      el.remove();
      cardEls.delete(sid);
    }
  }
  stackEl.replaceChildren(frag);

  if (leaveTimer !== null) {
    // 退场中途翻回：撤掉 pending hide 与淡出样式
    window.clearTimeout(leaveTimer);
    leaveTimer = null;
    stackEl.classList.remove("leaving");
  }
  const wasHidden = !shown;
  shown = true;
  stackEl.hidden = false;
  // 牌堆容器高度 = 最高卡 + 深度阶梯（绝对定位子元素不撑父容器，须显式）
  let maxCardH = 0;
  for (const sid of seen) {
    const el = cardEls.get(sid);
    if (el) maxCardH = Math.max(maxCardH, el.offsetHeight);
  }
  stackEl.style.height = `${maxCardH + (n - 1) * DECK_STEP_PX}px`;
  // 入场：先挂 .enter（opacity 0 / translateY 8px 的过渡起点）再 show，
  // 揭幕后摘类触发过渡——满透明度态永不暴露（终审 M4）
  if (wasHidden) stackEl.classList.add("enter");

  // 同步量高：getBoundingClientRect 强制同步重排，unhide 后即可量。
  // 口径 = margin-box（css 留了 16px 阴影呼吸位，漏掉会被窗沿裁掉——终审 M5）
  const rect = stackEl.getBoundingClientRect();
  const margins = getComputedStyle(stackEl);
  const h = Math.ceil(
    rect.height + parseFloat(margins.marginTop) + parseFloat(margins.marginBottom),
  );
  win
    .setSize(new LogicalSize(CARD_WIDTH, h))
    .then(() => win.show())
    .then(() => {
      emit("task-card-height", { height: h }).catch(() => {});
      if (wasHidden) stackEl.classList.remove("enter"); // 触发入场过渡
    })
    .catch((err: unknown) => console.error("taskcard show failed:", err));
  startHotPoll();
  void updateHot(); // 光标已在 × 上时立刻点亮，不等首个轮询周期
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
