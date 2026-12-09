import { describe, expect, it } from "vitest";

import { computePlacement, type PlacementInput } from "./placement";

// 测试基准：1920×1080 @ (0,0) 显示器，菜单栏 24px（workAreaTop=24）。
// 宠物窗 288×312。卡片 300 宽。
const MON = { x: 0, y: 0, w: 1920, h: 1080, workAreaTop: 24 };
const GAP = 8;
const W = 300;
const H = 120;

function base(pet: { x: number; y: number; w: number }, headTop: number): PlacementInput {
  return { mon: MON, pet, headTop, width: W, height: H, gap: GAP };
}

describe("computePlacement", () => {
  it("test_place_centered_above_pet_with_headroom", () => {
    // 宠物在屏幕中部：正上方居中，头线之上留 8px 间距
    const d = computePlacement(base({ x: 800, y: 400, w: 288 }, 504));
    expect(d.x).toBe(800 + (288 - W) / 2);
    expect(d.y).toBe(504 - GAP - H);
  });

  it("test_place_no_monitor_skips_clamp", () => {
    // mon 探测失败：只算理想位，不钳（宁可不钳不锁错屏）
    const d = computePlacement({ ...base({ x: 800, y: 400, w: 288 }, 504), mon: null });
    expect(d.x).toBe(800 + (288 - W) / 2);
    expect(d.y).toBe(504 - GAP - H);
  });

  it("test_place_top_left_corner_falls_back_right", () => {
    // 顶部无头部空间 → 右侧回退（top 贴头线）
    const d = computePlacement(base({ x: 40, y: 0, w: 288 }, 104));
    expect(d.y).toBe(104);
    expect(d.x).toBe(40 + 288 + GAP);
  });

  it("test_place_top_right_corner_falls_back_left", () => {
    // 右侧放不下 → 左侧回退
    const d = computePlacement(base({ x: 1600, y: 0, w: 288 }, 104));
    expect(d.y).toBe(104);
    expect(d.x).toBe(1600 - W - GAP);
  });

  it("test_place_side_fallback_y_clamped_to_workarea_top", () => {
    // zoom 1.5 时头线 = 屏顶（0）< workAreaTop(24)：侧回退的 y 必须钳到
    // 菜单栏下缘，否则卡片顶条压进菜单栏区
    const d = computePlacement(base({ x: 40, y: 0, w: 288 }, 0));
    expect(d.y).toBe(24);
    expect(d.x).toBe(40 + 288 + GAP);
  });

  it("test_place_bottom_edge_clamps_above_head", () => {
    // 底部钳制是保险带：真实几何下头线最多到屏底（宠物窗被 AppKit 钳在
    // 屏内），正上方算出的 y 够不到屏底——用超界输入钉住钳制数学本身
    const d = computePlacement(base({ x: 800, y: 688, w: 288 }, 1200));
    expect(d.y).toBe(MON.h - H);
    expect(d.x).toBe(800 + (288 - W) / 2);
  });

  it("test_place_left_edge_x_clamped_into_monitor", () => {
    // 左缘：居中算出负 x → 钳回屏左
    const d = computePlacement(base({ x: 0, y: 400, w: 288 }, 504));
    expect(d.x).toBe(0);
    expect(d.y).toBe(504 - GAP - H);
  });

  it("test_place_exact_headroom_stays_above", () => {
    // 边界钉：头线距 workAreaTop 恰好放下卡片（y == mon.y 时不算溢出，
    // 严格 < 才回退）——正上方贴线停留
    const headTop = MON.workAreaTop + GAP + H; // y = 24 = mon.y
    const d = computePlacement(base({ x: 800, y: 0, w: 288 }, headTop));
    expect(d.y).toBe(MON.workAreaTop);
    expect(d.x).toBe(800 + (288 - W) / 2);
  });

  it("test_place_secondary_monitor_offsets_respected", () => {
    // 副屏（x 从 1920 起，显示坐标可为负的场景等价）：钳制以所在屏为界
    const mon2 = { x: 1920, y: 0, w: 1512, h: 982, workAreaTop: 24 };
    const d = computePlacement({
      mon: mon2,
      pet: { x: 3300, y: 0, w: 288 }, // 副屏右上角
      headTop: 104,
      width: W,
      height: H,
      gap: GAP,
    });
    // 右回退溢出 → 左回退；副屏右界 3432
    expect(d.x).toBe(3300 - W - GAP);
    expect(d.y).toBe(104);
  });

  // ---- pinBottom（任务卡专用：底边钉头线，纵向溢出裁内容而非压窗）----

  it("test_pinned_bottom_bottom_edge_stays_above_head_even_when_top_under_menubar", () => {
    // 核心语义：头顶空间不足时**不把窗口下压**——y_top 允许越过 workArea
    // （顶条藏进菜单栏后方），底边恒 = headTop − gap，圆钮永远贴着助手
    const d = computePlacement({
      ...base({ x: 800, y: 0, w: 288 }, 104),
      pinBottom: true,
    });
    expect(d.y).toBe(104 - GAP - H); // 104-8-120 = -24 < mon.y → 钳回 0
    expect(d.x).toBe(800 + (288 - W) / 2);
    expect(d.toggleShiftX).toBe(0); // 屏中：窗未被钳 → 圆钮在窗正中
  });

  it("test_pinned_bottom_right_edge_window_stays_on_screen_toggle_follows_head", () => {
    // 圆钮贴头（Sora 反馈轮「对话框缺一部分」实修）：窗横向钳进显示器——
    // 卡片完整可见（窗挂出屏外多少内容就缺多少，窗内怎么挪都装不下）；
    // 圆钮按被钳掉的量在窗内反向偏移，恒居中于助手头顶。
    // zoom 0.65、精灵贴右缘 gap 12 时的窗口位：pet.x = 1920 − 12 − (288 − 81.6)
    const d = computePlacement({ ...base({ x: 1701.6, y: 0, w: 288 }, 104), pinBottom: true });
    expect(d.x).toBe(1920 - W); // 1620：窗完整留在屏内
    expect(d.x === undefined || d.x + W > MON.x + MON.w).toBe(false);
    // 头心 = 1701.6 + 144；窗心 = 1620 + 150；偏移 = 理想位被钳掉的量
    expect(d.toggleShiftX).toBe(76);
    // 圆钮仍落在窗内（半径 12）
    expect(W / 2 + (d.toggleShiftX ?? NaN)).toBeGreaterThan(12);
    expect(W / 2 + (d.toggleShiftX ?? NaN)).toBeLessThan(W - 12);
  });

  it("test_pinned_bottom_left_edge_toggle_mirrors", () => {
    // 精灵贴左缘：窗 x = 12 − 81.6 = −69.6 → 理想位 −76 被钳到 0，圆钮左偏
    const d = computePlacement({ ...base({ x: -69.6, y: 0, w: 288 }, 104), pinBottom: true });
    expect(d.x).toBe(0);
    expect(d.toggleShiftX).toBe(-76);
  });

  it("test_pinned_bottom_side_fallback_has_no_toggle_shift", () => {
    // 侧翻分支：窗在助手侧旁、不在头顶，圆钮偏移无意义 → 缺省（调用方按 0）
    const d = computePlacement({ ...base({ x: 40, y: 0, w: 288 }, 8), pinBottom: true });
    expect(d.toggleShiftX).toBeUndefined();
  });

  it("test_pinned_bottom_no_monitor_has_no_toggle_shift", () => {
    const d = computePlacement({
      ...base({ x: 1701.6, y: 0, w: 288 }, 104),
      mon: null,
      pinBottom: true,
    });
    expect(d.x).toBe(1696); // 不钳（宁可不钳不锁错屏）
    expect(d.toggleShiftX).toBeUndefined();
  });

  it("test_pinned_bottom_returns_available_headroom", () => {
    // availH = 头线 − 屏顶 − gap：调用方据此裁牌堆（放得下几张出几张）
    const d = computePlacement({
      ...base({ x: 800, y: 0, w: 288 }, 104),
      pinBottom: true,
    });
    expect(d.availH).toBe(104 - GAP);
  });

  it("test_pinned_bottom_falls_to_side_when_even_one_card_cannot_fit", () => {
    // 头线贴屏顶（zoom 1.5）：上方空间为零 → 右侧回退，y_top 贴头线钳进
    // workArea 之下界由屏底兜（侧放纵向余量大，纵列够用）
    const d = computePlacement({
      ...base({ x: 40, y: 0, w: 288 }, 8),
      pinBottom: true,
    });
    expect(d.x).toBe(40 + 288 + GAP);
    expect(d.y).toBe(24); // workAreaTop
    // 侧放的纵向可用 = 屏底 − y_top − gap
    expect(d.availH).toBe(MON.h - 24 - GAP);
  });

  it("test_pinned_bottom_side_left_fallback_when_right_overflows", () => {
    const d = computePlacement({
      ...base({ x: 1600, y: 0, w: 288 }, 8),
      pinBottom: true,
    });
    expect(d.x).toBe(1600 - W - GAP);
    expect(d.y).toBe(24);
  });

  it("test_pinned_bottom_no_monitor_returns_ideal_no_avail", () => {
    const d = computePlacement({
      ...base({ x: 800, y: 400, w: 288 }, 504),
      mon: null,
      pinBottom: true,
    });
    expect(d.y).toBe(504 - GAP - H);
    expect(d.availH).toBeUndefined();
  });

  it("test_unpinned_placement_has_no_avail_and_unchanged", () => {
    // 兼容钉：气泡/面板的既有放置不带 availH（不裁内容）、不带圆钮偏移
    const d = computePlacement(base({ x: 800, y: 400, w: 288 }, 504));
    expect(d.availH).toBeUndefined();
    expect(d.toggleShiftX).toBeUndefined();
  });
});
