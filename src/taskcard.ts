//! 任务卡片窗页面：**纯执行层**——业务判定全在 pet 窗的状态机
//! （taskcard-state.ts，回归钉在那层）。本页消费 pet 下发的
//! `task-card-update` 决策，负责三件事：
//! ① 渲染（textContent 注入，零 innerHTML——项目红线）
//! ② 自测内容高度 → setSize + 回报 `task-card-height`（pet 拿去锚定）
//! ③ 窗的 show/hide 与入场/退场动画（.enter / .leaving）
//!
//! × 只发回执（`task-card-dismissed`），**不自行 hide**——状态单向：
//! pet 收到回执重新裁决，下发 visible false 后本页才退场。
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
const ENTER_MS = 220; // 略大于 css card-in 200ms，动画结束摘 .enter
const LEAVE_MS = 150; // 与 taskcard.css .leaving 的 transition 同步

const cardEl = document.getElementById("task-card") as HTMLElement;
const projectEl = document.getElementById("card-project") as HTMLElement;
const activityEl = document.getElementById("card-activity") as HTMLElement;
const closeBtn = document.getElementById("card-close") as HTMLButtonElement;

const win = getCurrentWindow();

// 当前卡片承载的会话（× 回执要带回给 pet 按闩消音）
let currentSid: string | null = null;
// 页面侧可见性镜像（驱动 show/enter 与 leaving→hide 分支）
let shown = false;
let leaveTimer: number | null = null;

// 高度回报：pet 拿去算锚定位置（positionNearPet 需要卡片当前高度）
function reportHeight(): void {
  const h = Math.ceil(cardEl.getBoundingClientRect().height);
  win
    .setSize(new LogicalSize(CARD_WIDTH, h))
    .catch((err: unknown) => console.error("taskcard setSize failed:", err));
  emit("task-card-height", { height: h }).catch(
    (err: unknown) => console.error("task-card-height emit failed:", err),
  );
}

function render(p: TaskCardUpdatePayload): void {
  currentSid = p.sid;
  cardEl.classList.toggle("done", p.mode === "done");
  // textContent 注入（红线）；project null → 空串（pet 侧 visible false 时不走这）
  projectEl.textContent = p.project ?? "";
  if (p.activity !== null) {
    activityEl.textContent = p.activity;
    activityEl.style.display = "";
  } else {
    activityEl.textContent = "";
    activityEl.style.display = "none"; // 无活动不渲染空行
  }

  if (p.visible) {
    if (leaveTimer !== null) {
      window.clearTimeout(leaveTimer); // 退场中途翻回：撤掉 pending hide
      leaveTimer = null;
    }
    cardEl.classList.remove("leaving");
    const firstShow = !shown;
    shown = true;
    cardEl.hidden = false;
    if (firstShow) {
      // 先量高 setSize 再 show：避免旧尺寸闪帧（隐藏态量高不可靠——
      // hidden 元素 rect 为 0，故先 unhide 量，随后立即 show）
      requestAnimationFrame(() => {
        const h = Math.ceil(cardEl.getBoundingClientRect().height);
        win
          .setSize(new LogicalSize(CARD_WIDTH, h))
          .then(() => win.show())
          .then(() => {
            cardEl.classList.add("enter");
            window.setTimeout(() => cardEl.classList.remove("enter"), ENTER_MS);
            emit("task-card-height", { height: h }).catch(() => {});
          })
          .catch((err: unknown) => console.error("taskcard show failed:", err));
      });
    }
  } else if (shown) {
    shown = false;
    cardEl.classList.add("leaving");
    leaveTimer = window.setTimeout(() => {
      leaveTimer = null;
      cardEl.classList.remove("leaving");
      cardEl.hidden = true;
      win.hide().catch((err: unknown) => console.error("taskcard hide failed:", err));
    }, LEAVE_MS);
  }
  // 内容尺寸变化的常规回报（首显路径已在上面量过，这里统一兜一次）
  requestAnimationFrame(() => {
    if (shown) reportHeight();
  });
}

void listen<TaskCardUpdatePayload>("task-card-update", (e) => {
  render(e.payload);
});

closeBtn.addEventListener("click", () => {
  emit("task-card-dismissed", { sid: currentSid }).catch(
    (err: unknown) => console.error("task-card-dismissed emit failed:", err),
  );
});
