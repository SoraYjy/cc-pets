import { describe, expect, it } from "vitest";

import {
  decideTaskCard,
  type ActiveCompletion,
  type TaskCardSession,
} from "./taskcard-state";

// 假行工厂：TaskCardSession = 注册表行的结构化最小类型（status/cwd 进函
// 数——busy 过滤与 projectOf 都在纯函数内，字面量才钉得住）。
function row(
  sid: string,
  updatedAtMs: number,
  activity: string | null,
  status = "busy",
  cwd = "/tmp/proj-a",
): TaskCardSession {
  return { sessionId: sid, status, cwd, updatedAtMs, activity };
}

const COMPLETION: ActiveCompletion = {
  sid: "s1",
  project: "proj-a",
  expiresAt: 2000,
};

describe("decideTaskCard", () => {
  it("test_decide_shows_running_card_on_busy", () => {
    const d = decideTaskCard({
      rows: [row("s1", 1000, "Bash: npm test")],
      dismissedSid: null,
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(true);
    expect(d.mode).toBe("running");
    expect(d.sid).toBe("s1");
    expect(d.activity).toBe("Bash: npm test");
    // C4 修复钉：running 卡必须带项目名（cwd 末段），activity null 时
    // 「只显示项目名」才有内容
    expect(d.project).toBe("proj-a");
  });

  it("test_decide_shows_running_card_when_activity_null", () => {
    const d = decideTaskCard({
      rows: [row("s1", 1000, null)],
      dismissedSid: null,
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(true);
    expect(d.activity).toBeNull();
    expect(d.project).toBe("proj-a");
  });

  it("test_decide_ignores_non_busy_rows", () => {
    // C2 修复钉：注册表 status 原样是 "busy"/"idle"/"shell"——只有
    // "busy" 算忙（"working" 是 session-status 事件的字段名，不是行值）
    const d = decideTaskCard({
      rows: [
        row("s1", 3000, "Bash: ls", "idle"),
        row("s2", 2000, "Bash: ls", "shell"),
        row("s3", 1000, "Bash: npm test", "busy"),
      ],
      dismissedSid: null,
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(true);
    expect(d.sid).toBe("s3");
  });

  it("test_decide_picks_most_recent_busy_session", () => {
    const d = decideTaskCard({
      rows: [
        row("s1", 1000, "Bash: old"),
        row("s2", 2000, "Bash: new"),
      ],
      dismissedSid: null,
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.sid).toBe("s2");
    expect(d.activity).toBe("Bash: new");
    expect(d.project).toBe("proj-a");
  });

  it("test_decide_hides_when_bubble_visible", () => {
    const d = decideTaskCard({
      rows: [row("s1", 1000, "Bash: npm test")],
      dismissedSid: null,
      bubbleVisible: true,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(false);
  });

  it("test_decide_dismiss_latch_stays_hidden_for_same_sid", () => {
    const hidden = decideTaskCard({
      rows: [row("s1", 1000, "Bash: npm test")],
      dismissedSid: "s1",
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(hidden.visible).toBe(false);
    // 闩按 sid 键：另一个会话 busy 不得被误伤
    const other = decideTaskCard({
      rows: [row("s2", 1000, "Bash: npm test")],
      dismissedSid: "s1",
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(other.visible).toBe(true);
    expect(other.sid).toBe("s2");
  });

  it("test_decide_completion_flip_wins_during_hold", () => {
    const d = decideTaskCard({
      rows: [],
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

  it("test_decide_completion_flip_beats_busy_session_during_hold", () => {
    // 「✓ 完成」保持期内压过一切 busy（busy 会话等翻转淡出后再接管）
    const d = decideTaskCard({
      rows: [row("s2", 3000, "Bash: next")],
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
      rows: [],
      dismissedSid: null,
      bubbleVisible: true,
      completion: COMPLETION,
      now: 2000 - 1,
    });
    expect(d.visible).toBe(false);
  });

  it("test_decide_completion_suppressed_for_dismissed_session", () => {
    // I2 终审裁决（推翻早先「致意不受闩约束」）：规格反目标「× 后必须
    // 安静到下回合」——被 × 会话的完成致意一并静音（闩由 turn-complete
    // 清，下回合恢复）
    const d = decideTaskCard({
      rows: [],
      dismissedSid: "s1",
      bubbleVisible: false,
      completion: COMPLETION,
      now: 2000 - 1,
    });
    expect(d.visible).toBe(false);
  });

  it("test_decide_completion_expired_hides", () => {
    const d = decideTaskCard({
      rows: [],
      dismissedSid: null,
      bubbleVisible: false,
      completion: COMPLETION,
      now: 2000,
    });
    expect(d.visible).toBe(false);
  });

  it("test_decide_all_empty_hides", () => {
    const d = decideTaskCard({
      rows: [],
      dismissedSid: null,
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(false);
  });
});
