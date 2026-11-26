//! 任务卡片窗页面：**纯执行层**——业务判定全在 pet 窗的状态机
//! （taskcard-state.ts，回归钉在那层）。本页消费 pet 下发的
//! `task-card-update` 决策，负责三件事：
//! ① 渲染（textContent 注入，零 innerHTML——项目红线）
//! ② 自测内容高度 → setSize + 回报 `task-card-height`（pet 拿去锚定）
//! ③ 窗的 show/hide 与入场/退场过渡（.enter / .leaving）
//!
//! × 只发回执（`task-card-dismissed`），**不自行 hide**——状态单向：
//! pet 收到回执重新裁决，下发 visible false 后本页才退场。
//!
//! 终审 C1 红线：本窗以 visible:false 创建，隐藏态 WebKit 挂起
//! requestAnimationFrame（探针实证 5s rafFired=0）——show/setSize 链
//! **绝不经过 rAF**，全部走「unhide → 同步量高 → setSize → show」。
//!
//! wire shape 与 pet 窗各自声明副本（沿 chat-event 先例）。

import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { emit, listen } from "@tauri-apps/api/event";

// pet → card（与 main.ts 的声明副本逐字一致）
interface TaskCardUpdatePayload {
  visible: boolean;
  mode: "running" | "done";
  sid: string | null;
  project: string | null;
  activity: string | null;
}

const CARD_WIDTH = 300;
const LEAVE_MS = 150; // 与 taskcard.css .leaving 的 transition 同步

const cardEl = document.getElementById("task-card") as HTMLElement;
const projectEl = document.getElementById("card-project") as HTMLElement;
const activityEl = document.getElementById("card-activity") as HTMLElement;
const closeBtn = document.getElementById("card-close") as HTMLButtonElement;

const win = getCurrentWindow();

// 当前卡片承载的会话（× 回执要带回给 pet）
let currentSid: string | null = null;
// 页面侧可见性镜像（驱动 show/enter 与 leaving→hide 分支）
let shown = false;
let leaveTimer: number | null = null;

function render(p: TaskCardUpdatePayload): void {
  if (!p.visible) {
    if (!shown) return;
    shown = false;
    if (leaveTimer !== null) {
      window.clearTimeout(leaveTimer);
      leaveTimer = null;
    }
    // 内容保持原样淡出（终审 M3：先抹空再淡出 = 一枚变矮的空白卡）
    cardEl.classList.add("leaving");
    leaveTimer = window.setTimeout(() => {
      leaveTimer = null;
      cardEl.classList.remove("leaving");
      cardEl.hidden = true;
      win.hide().catch((err: unknown) => console.error("taskcard hide failed:", err));
    }, LEAVE_MS);
    return;
  }

  currentSid = p.sid;
  cardEl.classList.toggle("done", p.mode === "done");
  // textContent 注入（红线）；project null → 空串
  projectEl.textContent = p.project ?? "";
  if (p.activity !== null) {
    activityEl.textContent = p.activity;
    activityEl.style.display = "";
  } else {
    activityEl.textContent = "";
    activityEl.style.display = "none"; // 无活动不渲染空行（不空白卡）
  }

  if (leaveTimer !== null) {
    // 退场中途翻回：撤掉 pending hide 与淡出样式
    window.clearTimeout(leaveTimer);
    leaveTimer = null;
    cardEl.classList.remove("leaving");
  }
  const wasHidden = !shown;
  shown = true;
  cardEl.hidden = false;
  // 入场：先挂 .enter（opacity 0 / translateY 8px 的过渡起点）再 show，
  // 揭幕后摘类触发过渡——满透明度态永不暴露（终审 M4）
  if (wasHidden) cardEl.classList.add("enter");

  // 同步量高：getBoundingClientRect 强制同步重排，unhide 后即可量。
  // 口径 = margin-box（css 留了 16px 阴影呼吸位，漏掉会被窗沿裁掉——终审 M5）
  const rect = cardEl.getBoundingClientRect();
  const margins = getComputedStyle(cardEl);
  const h = Math.ceil(
    rect.height + parseFloat(margins.marginTop) + parseFloat(margins.marginBottom),
  );
  win
    .setSize(new LogicalSize(CARD_WIDTH, h))
    .then(() => win.show())
    .then(() => {
      emit("task-card-height", { height: h }).catch(() => {});
      if (wasHidden) cardEl.classList.remove("enter"); // 触发入场过渡
    })
    .catch((err: unknown) => console.error("taskcard show failed:", err));
}

void listen<TaskCardUpdatePayload>("task-card-update", (e) => {
  render(e.payload);
});

closeBtn.addEventListener("click", () => {
  emit("task-card-dismissed", { sid: currentSid }).catch(
    (err: unknown) => console.error("task-card-dismissed emit failed:", err),
  );
});
