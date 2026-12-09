import { describe, expect, it } from "vitest";

import {
  CELL_H,
  CELL_W,
  ELEM_X,
  ELEM_Y,
  PET_WIN_H,
  PET_WIN_W,
  headTopOf,
  spriteHeightOf,
  spriteMarginX,
} from "./pet-layout";

// 布局事实钉（回归机制第 1 步，Task 1）：这些常量与公式原先散在 main.ts，
// 搬到纯模块是为了让不变量扫描（src/regress/）与产品代码用同一份公式——
// 扫描若复制一份，扫的就不是产品行为。
describe("pet layout", () => {
  it("layout constants match the real window and sprite grid", () => {
    expect([PET_WIN_W, PET_WIN_H, CELL_W, CELL_H, ELEM_X, ELEM_Y]).toEqual([
      288, 312, 192, 208, 48, 104,
    ]);
  });

  it("headTopOf lands on the drawn head top at every zoom", () => {
    // 精灵围绕 bottom-center 缩放：头顶 = 窗口顶 + 104 + 208 × (1 − zoom)
    expect(headTopOf(1000, 1.0)).toBe(1104);
    expect(headTopOf(1000, 0.5)).toBe(1208);
    expect(headTopOf(1000, 1.5)).toBe(1000); // 放到最大：头顶就是窗口顶
    expect(headTopOf(1000, 1.0, -30)).toBe(1074); // 贴顶时窗内上滑
  });

  it("spriteMarginX is the transparent side band of the window", () => {
    expect(spriteMarginX(1.0)).toBe(48);
    expect(spriteMarginX(0.65)).toBeCloseTo(81.6);
    expect(spriteMarginX(1.5)).toBe(0);
  });

  it("spriteHeightOf scales the cell height", () => {
    expect(spriteHeightOf(0.65)).toBeCloseTo(135.2);
    expect(spriteHeightOf(1.0)).toBe(208);
  });
});
