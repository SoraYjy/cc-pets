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

import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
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

function render(p: TaskCardUpdatePayload): void {
  if (!p.visible) {
    if (!shown) return;
    shown = false;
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

  // keyed 重建：新卡播入场动画（.fresh，animationend 摘除），旧卡就地
  // 更新文本不重播动画；顺序 = entries 顺序（最新的在最上），乱序时
  // appendChild 归位——旧卡无 animation 属性，DOM 移动不会重播。
  const seen = new Set<string>();
  const frag = document.createDocumentFragment();
  for (const entry of p.entries) {
    seen.add(entry.sid);
    let el = cardEls.get(entry.sid);
    if (el === undefined) {
      // 新卡：播入场动画（.fresh，animationend 摘除——旧卡移动不会重播）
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
