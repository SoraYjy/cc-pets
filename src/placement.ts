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
  /** 任务卡牌堆的内缩宽（#task-wrap 侧边距，逻辑 px）：pinBottom 正上分支
   * 横向不钳窗（圆钮恒居中于头）时，牌堆溢出屏外的量转窗内平移 deckShiftX
   * 返回——牌堆内容始终可见而圆钮不动。未传 = 不算平移（兼容旧调用）。 */
  deckInset?: number;
}

export interface Placement {
  x?: number;
  y?: number;
  /** pinBottom 时返回：所选分支的纵向可用空间（逻辑 px）——调用方据此
   * 裁牌堆内容（放得下几张出几张）。未启用 pinBottom / 无 monitor 时缺省。 */
  availH?: number;
  /** pinBottom 正上分支 + deckInset 时返回：牌堆在窗内横向平移量（逻辑
   * px，0 = 无需）。侧翻分支窗已钳屏内，恒缺省。 */
  deckShiftX?: number;
}

export function computePlacement(input: PlacementInput): Placement {
  const { mon, pet, headTop, width, height, gap, pinBottom, deckInset } = input;
  let x: number | undefined;
  let y: number | undefined;
  let availH: number | undefined;
  let deckShiftX: number | undefined;
  x = Math.round(pet.x + (pet.w - width) / 2);
  y = Math.round(headTop - gap - height);
  if (mon) {
    if (pinBottom) {
      // 任务卡模式：底边恒钉 headTop − gap。上方还有一点空间（headTop−gap
      // > 屏顶）→ y_top 允许为负（牌堆顶端被屏幕裁掉——无边框窗悬挂屏顶
      // 与宠物窗拖拽同款，v1.3 已实证），绝不下压窗口；上方完全没有空间
      // （zoom 1.5 贴屏顶，头线=屏顶）→ 侧翻，纵列以屏底兜底。
      const avail = headTop - gap;
      if (avail > mon.y) {
        y = Math.round(headTop - gap - height); // 不钳：负 y = 顶部溢出被裁
        availH = avail;
        // 横向也不钳窗（圆钮贴头轮 #2）：窗恒居中于头（圆钮钉头顶），
        // 透明部分可悬挂屏外；牌堆内容的屏外溢出量转窗内平移，内容始终
        // 可见而圆钮纹丝不动——与纵向「窗口悬挂、内容可见」同一哲学。
        if (deckInset !== undefined) {
          const deckL = x + deckInset;
          const deckR = x + width - deckInset;
          let shift = 0;
          if (deckL < mon.x) shift = mon.x - deckL;
          if (deckR + shift > mon.x + mon.w) shift = mon.x + mon.w - deckR;
          deckShiftX = Math.round(shift);
        }
      } else {
        x = Math.round(pet.x + pet.w + gap);
        if (x + width > mon.x + mon.w) {
          x = Math.round(pet.x - width - gap);
        }
        y = Math.min(Math.max(Math.round(headTop), mon.workAreaTop), mon.y + mon.h - height);
        availH = mon.y + mon.h - y - gap;
        // 侧翻：窗整体钳进屏（下两行），牌堆随窗可见，无平移
        x = Math.min(Math.max(x, mon.x), mon.x + mon.w - width);
      }
      return { x, y, availH, deckShiftX };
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
