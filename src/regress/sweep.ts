// L1 扫描的共用输入（回归机制第 1 步，Task 5）：显示器配置、缩放档位、
// 以及「助手能到达的位置范围」——范围取自 clampDrag 本身，扫的是真实的
// 可达空间，不是随手划的一块。

import { clampDrag, type MonitorBounds } from "../drag";
import { PET_WIN_H, PET_WIN_W, spriteMarginX } from "../pet-layout";

export interface RectLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MonitorCase {
  name: string;
  /** 完整显示器矩形（computePlacement 的 mon 用它） */
  mon: RectLike;
  /** 工作区矩形（clampDrag 的 bounds 用它：菜单栏与 Dock 之外） */
  workArea: MonitorBounds;
  workAreaTop: number;
}

// 屏高统一取 1117、菜单栏 38。三种配置覆盖：无 Dock、底部有 Dock、位于
// 主屏左侧的副屏（负坐标原点——跨屏时最容易算错符号）。
export const MONITORS: MonitorCase[] = [
  {
    name: "no-dock",
    mon: { x: 0, y: 0, width: 1728, height: 1117 },
    workArea: { x: 0, y: 38, width: 1728, height: 1117 - 38 },
    workAreaTop: 38,
  },
  {
    name: "bottom-dock",
    mon: { x: 0, y: 0, width: 1728, height: 1117 },
    workArea: { x: 0, y: 38, width: 1728, height: 1117 - 38 - 75 },
    workAreaTop: 38,
  },
  {
    name: "left-secondary",
    mon: { x: -1920, y: -200, width: 1920, height: 1080 },
    workArea: { x: -1920, y: -162, width: 1920, height: 1080 - 38 },
    workAreaTop: -162,
  },
];

/** 下限、当前常用值、默认、上限 */
export const ZOOMS = [0.5, 0.65, 1, 1.5];

/** 任务卡窗（main.ts 的 CARD_WIDTH；高度取两张卡的典型值） */
export const CARD = { width: 300, height: 128, gap: -22 };

/** 拖拽横向钳制：精灵离屏缘的间隙（main.ts 的 DRAG_EDGE_GAP_PX） */
export const EDGE_GAP = 12;
/** 拖拽纵向旧口径：窗口至少保留的可见像素（main.ts 的 DRAG_VISIBLE_MARGIN_PX） */
export const DRAG_MARGIN = 48;

// 扫描按逻辑 px（sf = 1）：纯函数在物理 px 上运算，缩放比为 1 时两者相等。
const SF = 1;

/** 助手窗口横向能到达的范围 [xLo, xHi]（含端点，可能为小数） */
export function reachablePetX(workArea: MonitorBounds, zoom: number): { xLo: number; xHi: number } {
  const margin = spriteMarginX(zoom) * SF;
  const at = (x: number): number =>
    clampDrag({ x, y: 0 }, PET_WIN_W, PET_WIN_H, workArea, DRAG_MARGIN, Number.NEGATIVE_INFINITY, margin, EDGE_GAP * SF).x;
  return { xLo: at(-1e9), xHi: at(1e9) };
}

/** 助手窗口顶纵向能到达的最大值（往下拖到底） */
export function reachablePetYTop(workArea: MonitorBounds, zoom: number): number {
  return clampDrag(
    { x: 0, y: 1e9 },
    PET_WIN_W,
    PET_WIN_H,
    workArea,
    DRAG_MARGIN,
    Number.NEGATIVE_INFINITY,
    spriteMarginX(zoom) * SF,
    EDGE_GAP * SF,
  ).y;
}

/** [lo, hi] 上的等差取值，含两端 */
export function range(lo: number, hi: number, step: number): number[] {
  const out: number[] = [];
  for (let v = lo; v < hi; v += step) out.push(v);
  out.push(hi);
  return out;
}

// 头顶留白（cellHeadGapPx）：精灵格顶到真实头顶（第一个不透明像素）的距离，
// 运行时从蒙版量取，随皮肤变。默认像素猫实测 45，lynn 皮肤约占格高四分之一。
// 拖拽的头顶钳制线是给**真实头顶**的；换算到格顶要减掉 gap × zoom。
export const HEAD_GAPS = [45, 52];
