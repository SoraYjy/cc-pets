import { describe, expect, it } from "vitest";

import {
  decideTaskCard,
  type ActiveCompletion,
  type TaskCardSession,
} from "./taskcard-state";

// 假行工厂：测试只关心 sessionId / updatedAtMs / activity 三字段
// （结构化最小类型，调用方直接传 main.ts 的 SessionRow）。
function row(sid: string, updatedAtMs: number, activity: string | null): TaskCardSession {
  return { sessionId: sid, updatedAtMs, activity };
}

const COMPLETION: ActiveCompletion = {
  sid: "s1",
  project: "proj-a",
  expiresAt: 2000,
};

describe("decideTaskCard", () => {
  it("test_decide_shows_running_card_on_busy", () => {
    const d = decideTaskCard({
      busyRows: [row("s1", 1000, "Bash: npm test")],
      dismissedSid: null,
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(true);
    expect(d.mode).toBe("running");
    expect(d.sid).toBe("s1");
    expect(d.activity).toBe("Bash: npm test");
  });

  it("test_decide_shows_running_card_when_activity_null", () => {
    const d = decideTaskCard({
      busyRows: [row("s1", 1000, null)],
      dismissedSid: null,
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(true);
    expect(d.activity).toBeNull();
  });

  it("test_decide_picks_most_recent_busy_session", () => {
    const d = decideTaskCard({
      busyRows: [row("s1", 1000, "Bash: old"), row("s2", 2000, "Bash: new")],
      dismissedSid: null,
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.sid).toBe("s2");
    expect(d.activity).toBe("Bash: new");
  });

  it("test_decide_hides_when_bubble_visible", () => {
    const d = decideTaskCard({
      busyRows: [row("s1", 1000, "Bash: npm test")],
      dismissedSid: null,
      bubbleVisible: true,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(false);
  });

  it("test_decide_dismiss_latch_stays_hidden_for_same_sid", () => {
    const hidden = decideTaskCard({
      busyRows: [row("s1", 1000, "Bash: npm test")],
      dismissedSid: "s1",
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(hidden.visible).toBe(false);
    // 闩按 sid 键：另一个会话 busy 不得被误伤
    const other = decideTaskCard({
      busyRows: [row("s2", 1000, "Bash: npm test")],
      dismissedSid: "s1",
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(other.visible).toBe(true);
    expect(other.sid).toBe("s2");
  });

  it("test_decide_latch_clears_when_dismissed_session_leaves_busy", () => {
    const d = decideTaskCard({
      busyRows: [row("s2", 1000, "Bash: npm test")],
      dismissedSid: "s1",
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(true);
    expect(d.clearDismissal).toBe(true);
  });

  it("test_decide_completion_flip_wins_during_hold", () => {
    const d = decideTaskCard({
      busyRows: [],
      dismissedSid: null,
      bubbleVisible: false,
      completion: COMPLETION,
      now: 2000 - 1,
    });
    expect(d.visible).toBe(true);
    expect(d.mode).toBe("done");
    expect(d.project).toBe("proj-a");
    expect(d.sid).toBe("s1");
  });

  it("test_decide_completion_expired_hides", () => {
    const d = decideTaskCard({
      busyRows: [],
      dismissedSid: null,
      bubbleVisible: false,
      completion: COMPLETION,
      now: 2000,
    });
    expect(d.visible).toBe(false);
  });

  it("test_decide_all_empty_hides", () => {
    const d = decideTaskCard({
      busyRows: [],
      dismissedSid: null,
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(false);
  });

  // ---- 设计语义钉（2026-11-26 后台评审补）：以下三条钉住 doc 注释声明
  // 的裁决，防止未来重构悄悄翻转 ----

  it("test_decide_completion_flip_beats_busy_session_during_hold", () => {
    // 「✓ 完成」保持期内压过一切 busy（busy 会话等翻转淡出后再接管）
    const d = decideTaskCard({
      busyRows: [row("s2", 3000, "Bash: next")],
      dismissedSid: null,
      bubbleVisible: false,
      completion: COMPLETION,
      now: 2000 - 1,
    });
    expect(d.visible).toBe(true);
    expect(d.mode).toBe("done");
    expect(d.sid).toBe("s1");
  });

  it("test_decide_completion_flip_yields_to_bubble_too", () => {
    // 气泡让位无模式例外：done 卡同样让（裁决：全局早退）
    const d = decideTaskCard({
      busyRows: [],
      dismissedSid: null,
      bubbleVisible: true,
      completion: COMPLETION,
      now: 2000 - 1,
    });
    expect(d.visible).toBe(false);
  });

  it("test_decide_completion_flip_shows_even_for_dismissed_session", () => {
    // × 闩只消音 running 卡，不吞完成致意——done 是致敬不是 running 复活
    const d = decideTaskCard({
      busyRows: [],
      dismissedSid: "s1",
      bubbleVisible: false,
      completion: COMPLETION,
      now: 2000 - 1,
    });
    expect(d.visible).toBe(true);
    expect(d.mode).toBe("done");
    // 回合已结束（busy 空）→ 闩顺带清除，同会话下回合重新浮现
    expect(d.clearDismissal).toBe(true);
  });
});
