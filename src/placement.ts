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
  /** 任务卡专用（v2.0 收起圆钮）：底边恒钉 headTop − gap，头顶空间不足
   * 时 y_top 越过 workArea（顶条藏进菜单栏后方）而不下压窗口——圆钮（窗
   * 口底缘）永远贴着助手；连一张卡都放不下才侧翻。纵向上限仍为屏顶（超
   * 出部分被 OS 裁掉，调用方按 availH 裁内容）。气泡/面板不带此位：既有
   * 「下压凑钳制」行为逐行不变。 */
  pinBottom?: boolean;
}

export interface Placement {
  x?: number;
  y?: number;
  /** pinBottom 时返回：所选分支的纵向可用空间（逻辑 px）——调用方据此
   * 裁牌堆内容（放得下几张出几张）。未启用 pinBottom / 无 monitor 时缺省。 */
  availH?: number;
  /** pinBottom 正上分支返回：圆钮在窗内的横向偏移（逻辑 px，0 = 窗正中；
   * 正 = 右移）。助手贴近左右屏缘时窗被显示器钳住（窗挂出屏外多少、卡片
   * 就缺多少——内容 300px 宽，屏内放不下就是放不下，窗内怎么挪都无用），
   * 圆钮按理想位被钳掉的量反向偏移，恒居中于助手头顶。侧翻分支 / 无
   * monitor 时缺省（调用方按 0）。 */
  toggleShiftX?: number;
}

export function computePlacement(input: PlacementInput): Placement {
  const { mon, pet, headTop, width, height, gap, pinBottom } = input;
  let x: number | undefined;
  let y: number | undefined;
  let availH: number | undefined;
  let toggleShiftX: number | undefined;
  x = Math.round(pet.x + (pet.w - width) / 2);
  y = Math.round(headTop - gap - height);
  if (mon) {
    if (pinBottom) {
      // 任务卡模式：底边恒钉 headTop − gap。上方还有一点空间（headTop−gap
      // > 屏顶）→ y_top 允许为负（牌堆顶端被屏幕裁掉——无边框窗悬挂屏顶
      // 与宠物窗拖拽同款，v1.3 已实证），绝不下压窗口；上方完全没有空间
      // （zoom 1.5 贴屏顶，头线=屏顶）→ 侧翻，纵列以屏底兜底。
      const avail = headTop - gap;
      const idealX = x; // 窗居中于助手头顶的理想位（钳制前）
      const above = avail > mon.y;
      if (above) {
        y = Math.round(headTop - gap - height); // 不钳：负 y = 顶部溢出被裁
        availH = avail;
      } else {
        x = Math.round(pet.x + pet.w + gap);
        if (x + width > mon.x + mon.w) {
          x = Math.round(pet.x - width - gap);
        }
        y = Math.min(Math.max(Math.round(headTop), mon.workAreaTop), mon.y + mon.h - height);
        availH = mon.y + mon.h - y - gap;
      }
      // 横向恒钳入显示器：窗（卡片）完整留在屏内
      x = Math.min(Math.max(x, mon.x), mon.x + mon.w - width);
      if (above) {
        // 圆钮偏移 = 理想位被钳掉的量（钳制只在助手贴近屏缘时发生；屏中
        // 为 0）。窗心 + 偏移 = 头心，圆钮钉在头顶。
        toggleShiftX = idealX - x;
      }
      return { x, y, availH, toggleShiftX };
    }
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
