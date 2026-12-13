//! 任务浮窗显示状态机（纯函数，零 DOM/IPC——vitest 回归钉所在层）。
//!
//! pet 窗在每个 sessions-snapshot tick / turn-complete / ×关闭回执时调用
//! [`decideTaskCard`]，把决策经 `task-card-update` 事件下发给卡片窗（窗的
//! show/hide/setSize/动画归卡片窗页面执行，pet 只裁决）。
//!
//! **堆叠语义（Sora 指定，2026-11-27）**：全部 busy 会话各出一张卡，按
//! updatedAtMs 降序——后来的在上面；每张可单独 × 关闭。完成翻转（保持期
//! 内）是最新发生的事，占堆叠顶位。判定顺序：
//!
//! ⓪ 气泡让位——整叠隐藏（无模式例外）；
//! ① 「✓ 完成」翻转在保持期内（now < expiresAt）占顶；× 闩命中（该 sid
//!    在 dismissSids 里）时静音——终审裁决：规格反目标「× 后必须安静到
//!    下回合」覆盖完成致意。闩清除在 pet 窗 turn-complete 处理（按 sid）；
//! ② 全部 busy 行按最近活跃降序出 running 卡，被 × 的 sid 不出；
//! ③ 其余隐藏（entries 空）。
//!
//! × 闩的生命周期：sid 集合键控，**清除只发生在 pet 窗 turn-complete 处
//! 理**（该会话回合结束 → 清除，下回合恢复）。不在 tick 里按「离开
//! busy」清——首尾相接的回合快照里 sid 从不离开 busy，会把下回合也静音。

import { projectOf } from "./format";

/** 完成翻转的保持时长（epoch ms 差值口径）。 */
export const DONE_HOLD_MS = 4000;
export const CARD_WIDTH = 300;
export const CARD_INITIAL_HEIGHT = 120;

export interface TaskCardWindowOptions {
  url: string;
  x?: number;
  y?: number;
  width: number;
  height: number;
  decorations: boolean;
  transparent: boolean;
  shadow: boolean;
  alwaysOnTop: boolean;
  skipTaskbar: boolean;
  resizable: boolean;
  visibleOnAllWorkspaces: boolean;
  acceptFirstMouse: boolean;
  visible: boolean;
  focusable: boolean;
}

/** 任务卡窗构造选项（纯函数，与 main.ts ensureTaskCardWindow 共用，供回归钉直测）。 */
export function taskCardWindowOptions(
  x?: number,
  y?: number,
): TaskCardWindowOptions {
  return {
    url: "taskcard.html",
    x,
    y,
    width: CARD_WIDTH,
    height: CARD_INITIAL_HEIGHT,
    decorations: false,
    transparent: true,
    // 透明窗装分散元素 + 动态 setSize + 窗内圆钮偏移：Tauri/tao 默认
    // shadow=true 会让 macOS WindowServer 缓存原生投影，导致展开后重阴影、
    // 收起态贴边移位时旧圆形阴影留在原地不动。
    shadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    visibleOnAllWorkspaces: true,
    acceptFirstMouse: true,
    visible: false,
    // 终审 I1（探针实证）：默认 show 会 makeKey——卡片弹出处会抢掉多会话
    // 面板焦点（light-dismiss 收面板）、打断进行中的拖拽。卡片永不 key：
    // focusable:false（macOS → nonactivating panel，点击 × 照常收）
    focusable: false,
  };
}

/** 会话行的结构化最小类型——main.ts 的 SessionRow 结构兼容，直接传即可。 */
export interface TaskCardSession {
  sessionId: string;
  /** 注册表 status 原样值（"busy" / "idle" / "shell"…）。注意不是
   * session-status 事件的 "working" 布尔字段名（终审 C2）。 */
  status: string;
  cwd: string;
  updatedAtMs: number;
  activity: string | null;
}

/** 完成翻转状态（pet 侧 turn-complete 时挂上，到点由判定自然失效）。 */
export interface ActiveCompletion {
  sid: string;
  project: string;
  expiresAt: number; // epoch ms
}

export interface TaskCardInputs {
  /** 全量会话行，乱序传入；busy 过滤 + 排序在本函数内（字面量才钉得住）。 */
  rows: TaskCardSession[];
  /** × 闩集合（本回合被关掉的 sid 们），空即无。 */
  dismissedSids: string[];
  /** 聊天气泡可见 → 整叠让位。 */
  bubbleVisible: boolean;
  completion: ActiveCompletion | null;
  /** epoch ms（调用方注入，保持纯函数可测）。 */
  now: number;
}

/** 堆叠里的一张卡。entries[0] 渲染在最上（最新）。 */
export interface TaskCardEntry {
  sid: string;
  mode: "running" | "done";
  project: string | null;
  activity: string | null;
}

export interface TaskCardDecision {
  visible: boolean;
  entries: TaskCardEntry[];
}

export function decideTaskCard(inputs: TaskCardInputs): TaskCardDecision {
  const { rows, dismissedSids, bubbleVisible, completion, now } = inputs;

  // ⓪ 气泡让位（无模式例外）
  if (bubbleVisible) return { visible: false, entries: [] };

  const entries: TaskCardEntry[] = [];

  // ① 完成翻转保持期内占顶；被 × 会话的致意一并静音（规格反目标）
  if (
    completion !== null &&
    now < completion.expiresAt &&
    !dismissedSids.includes(completion.sid)
  ) {
    entries.push({
      sid: completion.sid,
      mode: "done",
      project: completion.project,
      activity: null,
    });
  }

  // ② busy 行按最近活跃降序出卡（后来的在上面），被 × 的 sid 不出
  const busy = rows
    .filter((r) => r.status === "busy" && !dismissedSids.includes(r.sessionId))
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  for (const t of busy) {
    entries.push({
      sid: t.sessionId,
      mode: "running",
      project: projectOf(t.cwd),
      activity: t.activity,
    });
  }

  return { visible: entries.length > 0, entries };
}
