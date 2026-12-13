import { describe, expect, it } from "vitest";

import {
  CARD_INITIAL_HEIGHT,
  CARD_WIDTH,
  decideTaskCard,
  taskCardWindowOptions,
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
  cwd = `/tmp/${sid}-proj`,
): TaskCardSession {
  return { sessionId: sid, status, cwd, updatedAtMs, activity };
}

const COMPLETION: ActiveCompletion = {
  sid: "s1",
  project: "s1-proj",
  expiresAt: 2000,
};

describe("decideTaskCard", () => {
  it("test_decide_shows_running_card_on_busy", () => {
    const d = decideTaskCard({
      rows: [row("s1", 1000, "Bash: npm test")],
      dismissedSids: [],
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(true);
    expect(d.entries).toHaveLength(1);
    expect(d.entries[0]).toEqual({
      sid: "s1",
      mode: "running",
      project: "s1-proj",
      activity: "Bash: npm test",
    });
  });

  it("test_decide_shows_running_card_when_activity_null", () => {
    const d = decideTaskCard({
      rows: [row("s1", 1000, null)],
      dismissedSids: [],
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(true);
    expect(d.entries[0].activity).toBeNull();
    expect(d.entries[0].project).toBe("s1-proj");
  });

  it("test_decide_ignores_non_busy_rows", () => {
    const d = decideTaskCard({
      rows: [
        row("s1", 3000, "Bash: ls", "idle"),
        row("s2", 2000, "Bash: ls", "shell"),
        row("s3", 1000, "Bash: npm test", "busy"),
      ],
      dismissedSids: [],
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.entries).toHaveLength(1);
    expect(d.entries[0].sid).toBe("s3");
  });

  it("test_decide_stacks_all_busy_newest_on_top", () => {
    // 堆叠语义（Sora 指定）：全部 busy 都出卡，updatedAtMs 降序 = 最新在上
    const d = decideTaskCard({
      rows: [row("s1", 1000, "Bash: old"), row("s2", 2000, "Bash: new"), row("s3", 1500, null)],
      dismissedSids: [],
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.entries.map((e) => e.sid)).toEqual(["s2", "s3", "s1"]);
    expect(d.entries.every((e) => e.mode === "running")).toBe(true);
  });

  it("test_decide_hides_when_bubble_visible", () => {
    const d = decideTaskCard({
      rows: [row("s1", 1000, "Bash: npm test")],
      dismissedSids: [],
      bubbleVisible: true,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(false);
    expect(d.entries).toHaveLength(0);
  });

  it("test_decide_dismiss_removes_only_that_card", () => {
    // 每张卡各自可关：闩集合按 sid 消音，其余照常
    const d = decideTaskCard({
      rows: [row("s1", 1000, "Bash: a"), row("s2", 2000, "Bash: b")],
      dismissedSids: ["s1"],
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.entries.map((e) => e.sid)).toEqual(["s2"]);
  });

  it("test_decide_completion_flip_beats_busy_during_hold", () => {
    // 「✓ 完成」保持期内是最新事件 → 占堆叠顶位，busy 卡在其下
    const d = decideTaskCard({
      rows: [row("s2", 3000, "Bash: next")],
      dismissedSids: [],
      bubbleVisible: false,
      completion: COMPLETION,
      now: 2000 - 1,
    });
    expect(d.visible).toBe(true);
    expect(d.entries[0]).toEqual({
      sid: "s1",
      mode: "done",
      project: "s1-proj",
      activity: null,
    });
    expect(d.entries[1].sid).toBe("s2");
  });

  it("test_decide_completion_flip_yields_to_bubble_too", () => {
    const d = decideTaskCard({
      rows: [],
      dismissedSids: [],
      bubbleVisible: true,
      completion: COMPLETION,
      now: 2000 - 1,
    });
    expect(d.visible).toBe(false);
  });

  it("test_decide_completion_suppressed_for_dismissed_session", () => {
    // × 静音全回合（含完成致意）——规格反目标权威
    const d = decideTaskCard({
      rows: [],
      dismissedSids: ["s1"],
      bubbleVisible: false,
      completion: COMPLETION,
      now: 2000 - 1,
    });
    expect(d.visible).toBe(false);
  });

  it("test_decide_completion_expired_hides", () => {
    const d = decideTaskCard({
      rows: [],
      dismissedSids: [],
      bubbleVisible: false,
      completion: COMPLETION,
      now: 2000,
    });
    expect(d.visible).toBe(false);
  });

  it("test_decide_all_empty_hides", () => {
    const d = decideTaskCard({
      rows: [],
      dismissedSids: [],
      bubbleVisible: false,
      completion: null,
      now: 500,
    });
    expect(d.visible).toBe(false);
    expect(d.entries).toHaveLength(0);
  });
});

// 回归钉（2026-12-14 阴影与贴边残影）：taskcard 是装分散元素的透明无边框窗，
// 伴随动态 setSize 与窗内圆钮位移。Tauri/tao 默认 shadow=true 会由 macOS
// WindowServer 缓存窗口级原生投影：展开时卡片背后出现重阴影，收起态贴边移位
// 时旧圆形阴影留在原地不动。必须显式 shadow: false。
describe("taskCardWindowOptions", () => {
  it("disables native window shadow on the transparent taskcard window", () => {
    const opts = taskCardWindowOptions(100, 200);
    expect(opts.shadow).toBe(false);
    expect(opts).toMatchObject({
      url: "taskcard.html",
      x: 100,
      y: 200,
      width: CARD_WIDTH,
      height: CARD_INITIAL_HEIGHT,
      transparent: true,
      decorations: false,
      alwaysOnTop: true,
      visible: false,
      focusable: false,
    });
  });
});
