// 助手窗与精灵的布局事实（纯常量与纯函数）。
//
// 这些值与公式原先散在 main.ts（窗口常量、headTop 表达式、拖拽帧里的精灵
// 侧位）。搬到纯模块的原因：不变量扫描（src/regress/）要扫「产品代码真实
// 使用的公式」——扫描若自己复制一份，扫的就不是产品行为。main.ts 必须
// 从这里取用，不得再写同形表达式。

/** 助手窗外框（逻辑 px）：1.5 倍净空，透明区无视觉成本 */
export const PET_WIN_W = 288;
export const PET_WIN_H = 312;
/** 精灵格（assets/pet/pet.json 的 cellWidth / cellHeight） */
export const CELL_W = 192;
export const CELL_H = 208;
/** 精灵层在窗口内的偏移：水平居中，底部对齐 */
export const ELEM_X = (PET_WIN_W - CELL_W) / 2; // 48
export const ELEM_Y = PET_WIN_H - CELL_H; // 104

// 绘制内容上缘（精灵头顶）的屏幕 y：窗口顶 + 格顶偏移 + 贴顶上滑 + 缩放
// 留白。精灵围绕 bottom-center 缩放，zoom 越小头顶越低；zoom 1.5 时头顶
// 就是窗口顶。elemYShift 是窗口顶被 AppKit 钳在屏顶后的窗内上滑量（≤0，
// 见 drag.ts 的 splitVerticalTarget）。
export function headTopOf(
  petTop: number,
  zoom: number,
  elemYShift = 0,
): number {
  return petTop + ELEM_Y + elemYShift + CELL_H * (1 - zoom);
}

// 精灵左右两侧的透明带宽度（窗口坐标，逻辑 px）：scale 围绕 bottom-center，
// 水平居中不变。拖拽钳制按精灵口径时用它把窗口坐标换算成精灵边界。
export function spriteMarginX(zoom: number): number {
  return (PET_WIN_W - CELL_W * zoom) / 2;
}

export function spriteHeightOf(zoom: number): number {
  return CELL_H * zoom;
}
