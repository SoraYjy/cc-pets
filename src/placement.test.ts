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
});
