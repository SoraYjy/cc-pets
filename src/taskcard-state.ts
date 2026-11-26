//! 任务浮窗显示状态机（纯函数，零 DOM/IPC——vitest 回归钉所在层）。
//!
//! pet 窗在每个 sessions-snapshot tick / turn-complete / ×关闭回执时调用
//! [`decideTaskCard`]，把决策经 `task-card-update` 事件下发给卡片窗（窗的
//! show/hide/setSize/动画归卡片窗页面执行，pet 只裁决）。判定顺序：
//! ① 完成翻转在保持期内（now < expiresAt）最高优先——「✓ 完成」卡片压过
//! 一切 busy；② 其后最近活跃的 busy 会话（updatedAtMs 最大者）→ running
//! 卡，但 × 闩命中（dismissedSid === 该会话）则保持隐藏——本回合安静；
//! ③ 其余一律隐藏。
//!
//! × 闩的生命周期：sid 键控。被关会话仍在 busy → 闩有效（不刷屏）；该会
//! 话离开 busy（回合结束）→ clearDismissal 置真，pet 侧清闩——同一会话
//! 下回合 idle→busy 重新浮现，跨回合不静音。

/** 完成翻转的保持时长（epoch ms 差值口径）。 */
export const DONE_HOLD_MS = 4000;

/** 会话行的结构化最小类型——main.ts 的 SessionRow 结构兼容，直接传即可。 */
export interface TaskCardSession {
  sessionId: string;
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
  /** status==="working" 的行，乱序传入（函数内部取最近）。 */
  busyRows: TaskCardSession[];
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
  /** true = 闩应清（被关会话已离开 busy）。 */
  clearDismissal: boolean;
}

export function decideTaskCard(inputs: TaskCardInputs): TaskCardDecision {
  const { busyRows, dismissedSid, bubbleVisible, completion, now } = inputs;

  // clearDismissal 与可见性判定独立：闩住的会话已不在 busy → 无论本次
  // 显示什么，闩都该清（跨回合静音是反目标）。
  const clearDismissal =
    dismissedSid !== null && !busyRows.some((r) => r.sessionId === dismissedSid);

  // ⓪ 气泡让位（design：气泡开着时卡片让位，无模式例外）——running 与
  // done 一律隐藏，clearDismissal 不受影响。
  if (bubbleVisible) {
    return { visible: false, mode: "running", sid: null, project: null, activity: null, clearDismissal };
  }

  // ① 完成翻转保持期内最高优先
  if (completion !== null && now < completion.expiresAt) {
    return {
      visible: true,
      mode: "done",
      sid: completion.sid,
      project: completion.project,
      activity: null,
      clearDismissal,
    };
  }

  // ② 最近活跃的 busy 会话 → running 卡（× 闩命中则本回合安静）
  let target: TaskCardSession | null = null;
  for (const r of busyRows) {
    if (target === null || r.updatedAtMs > target.updatedAtMs) target = r;
  }
  if (target !== null) {
    if (dismissedSid !== null && dismissedSid === target.sessionId) {
      return { visible: false, mode: "running", sid: null, project: null, activity: null, clearDismissal };
    }
    return {
      visible: true,
      mode: "running",
      sid: target.sessionId,
      project: null,
      activity: target.activity,
      clearDismissal,
    };
  }

  // ③ 其余隐藏
  return { visible: false, mode: "running", sid: null, project: null, activity: null, clearDismissal };
}
