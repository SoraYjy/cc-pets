//! 浮窗锚定的纯几何（自 main.ts positionNearPet 抽出——气泡/面板/任务卡
//! 三窗共用的放置算法，2026-11-27 抽出时语义逐行搬运并钉金测）。
//!
//! 放置顺序：① 居中于宠物窗正上方、头线（精灵实际头顶，见调用方 headTop
//! 合成）之上留 gap；② 顶部无头部空间（y < 屏顶）→ 右侧回退（top 贴头
//! 线）；③ 右侧溢出 → 左侧回退；④ 最终钳入所在显示器（水平钳完整
//! bounds，y 下界用 workArea 顶——侧回退后 headTop 可低于菜单栏下缘，
//! 钳回完整顶会让顶条压进菜单栏区；y 上界用完整 bounds 底，dock 行为
//! 不变）。所有坐标逻辑 px；无 monitor 时跳过钳制（宁可不钳不锁错屏）。

export interface PlacementMonitor {
  x: number;
  y: number;
  w: number;
  h: number; // 逻辑 px，完整 bounds
  workAreaTop: number; // 逻辑 px，菜单栏下缘
}

export interface PlacementPet {
  x: number;
  y: number;
  w: number; // 逻辑 px，宠物窗外窗
}

export interface PlacementInput {
  mon: PlacementMonitor | null;
  pet: PlacementPet;
  /** 精灵头顶的屏幕逻辑 y（调用方按缩放/贴线上滑合成）。 */
  headTop: number;
  width: number;
  height: number;
  /** 与助手的间距（气泡/卡片同款 8px）。 */
  gap: number;
}

export interface Placement {
  x?: number;
  y?: number;
}

export function computePlacement(input: PlacementInput): Placement {
  const { mon, pet, headTop, width, height, gap } = input;
  let x: number | undefined;
  let y: number | undefined;
  x = Math.round(pet.x + (pet.w - width) / 2);
  y = Math.round(headTop - gap - height);
  if (mon) {
    if (y < mon.y) {
      // 顶部无头部空间 → 右侧回退（top 贴头线）；右溢出 → 左侧回退
      x = Math.round(pet.x + pet.w + gap);
      y = Math.round(headTop);
      if (x + width > mon.x + mon.w) {
        x = Math.round(pet.x - width - gap);
      }
    }
    // 最终钳入显示器：y 下界用 workArea 顶（侧回退后 headTop 可低于菜单
    // 栏下缘），水平与底部钳不动（dock 行为未变）。
    x = Math.min(Math.max(x, mon.x), mon.x + mon.w - width);
    y = Math.min(Math.max(y, mon.workAreaTop), mon.y + mon.h - height);
  }
  return { x, y };
}
