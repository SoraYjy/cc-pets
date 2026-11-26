//! 任务浮窗显示状态机（纯函数，零 DOM/IPC——vitest 回归钉所在层）。
//!
//! pet 窗在每个 sessions-snapshot tick / turn-complete / ×关闭回执时调用
//! [`decideTaskCard`]，把决策经 `task-card-update` 事件下发给卡片窗（窗的
//! show/hide/setSize/动画归卡片窗页面执行，pet 只裁决）。判定顺序：
//!
//! ⓪ 气泡让位——running 与 done 一律隐藏（无模式例外）；
//! ① 「✓ 完成」翻转在保持期内（now < expiresAt）压过一切 busy；但 × 闩
//!    命中（dismissedSid === completion.sid）时静音——终审裁决（I2）：规
//!    格反目标「× 后必须安静到下回合」覆盖完成致意。闩的清除在 pet 窗的
//!    turn-complete 处理里（同 sid 回合结束即清，下回合恢复）；
//! ② 最近活跃的 busy 行（updatedAtMs 最大者）→ running 卡，× 闩命中则
//!    本回合安静；
//! ③ 其余隐藏。
//!
//! × 闩的生命周期：sid 键控，**清除只发生在 pet 窗 turn-complete 处理**
//! （被 × 会话的回合结束 → 清闩，本回合致意静音、下回合恢复）。不在
//! tick 里按「离开 busy」清——首尾相接的回合快照里 sid 从不离开 busy，
//! tick 清会把「下回合回来」变「下回合静音」（终审 Minor 2 即此坑）。

import { projectOf } from "./format";

/** 完成翻转的保持时长（epoch ms 差值口径）。 */
export const DONE_HOLD_MS = 4000;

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
  /** 全量会话行，乱序传入；busy 过滤在本函数内（字面量才钉得住）。 */
  rows: TaskCardSession[];
  /** × 闩（本回合被关掉的 sid），无则 null。 */
  dismissedSid: string | null;
  /** 聊天气泡可见 → 卡片让位。 */
  bubbleVisible: boolean;
  completion: ActiveCompletion | null;
  /** epoch ms（调用方注入，保持纯函数可测）。 */
  now: number;
}

export interface TaskCardDecision {
  visible: boolean;
  mode: "running" | "done";
  sid: string | null;
  project: string | null;
  activity: string | null;
}

export function decideTaskCard(inputs: TaskCardInputs): TaskCardDecision {
  const { rows, dismissedSid, bubbleVisible, completion, now } = inputs;

  const hidden: TaskCardDecision = {
    visible: false,
    mode: "running",
    sid: null,
    project: null,
    activity: null,
  };

  // ⓪ 气泡让位（无模式例外）
  if (bubbleVisible) return hidden;

  // ① 完成翻转保持期内最高优先；被 × 会话的致意一并静音（规格反目标）
  if (
    completion !== null &&
    now < completion.expiresAt &&
    dismissedSid !== completion.sid
  ) {
    return {
      visible: true,
      mode: "done",
      sid: completion.sid,
      project: completion.project,
      activity: null,
    };
  }

  // ② 最近活跃的 busy 行 → running 卡（× 闩命中则本回合安静）
  let target: TaskCardSession | null = null;
  for (const r of rows) {
    if (r.status !== "busy") continue;
    if (target === null || r.updatedAtMs > target.updatedAtMs) target = r;
  }
  if (target !== null && dismissedSid !== target.sessionId) {
    return {
      visible: true,
      mode: "running",
      sid: target.sessionId,
      project: projectOf(target.cwd),
      activity: target.activity,
    };
  }

  // ③ 其余隐藏
  return hidden;
}
