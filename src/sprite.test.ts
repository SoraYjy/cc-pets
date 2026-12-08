import { describe, expect, it } from "vitest";

import {
  cellTopWhitespace,
  decideCursorIgnore,
  frameAt,
  offsetFor,
  resolveSheetPath,
  shouldWriteFrame,
  type AnimationDef,
  type SkinDef,
} from "./sprite";

// 合成 2 列小图：RGBA 逐像素。helper 生成全透明底图，按行点亮 alpha。
function makeSheet(rows: number, litRows: number[], alpha = 255): Uint8ClampedArray {
  const data = new Uint8ClampedArray(rows * 2 * 4); // sheetW=2
  for (const r of litRows) {
    for (const x of [0, 1]) {
      data[(r * 2 + x) * 4 + 3] = alpha;
    }
  }
  return data;
}

describe("cellTopWhitespace", () => {
  // 「拉不到顶」实修钉：钳制线必须贴真实猫头——皮肤格顶留白从蒙版实测，
  // 不能按格顶估（lynn 留白约占格高 25%，按格顶算贴顶差一大截）。
  it("measures the smallest within-cell offset across frames", () => {
    // sheetW=2, cellH=4：cell0 首个不透明行=2（offset 2），cell1 首行=5（offset 1）
    const data = makeSheet(8, [2, 5]);
    expect(cellTopWhitespace(data, 2, 4, 16)).toBe(1);
  });

  it("takes the topmost opaque row within the first cell", () => {
    const data = makeSheet(8, [1, 6]);
    expect(cellTopWhitespace(data, 2, 4, 16)).toBe(1);
  });

  it("ignores pixels below the alpha threshold", () => {
    const faint = makeSheet(8, [1], 15); // 低于阈值 16，视作透明
    expect(cellTopWhitespace(faint, 2, 4, 16)).toBe(0);
    const lit = makeSheet(8, [1], 16);
    expect(cellTopWhitespace(lit, 2, 4, 16)).toBe(1);
  });

  it("returns 0 for a fully transparent sheet (fallback to cell-top)", () => {
    expect(cellTopWhitespace(makeSheet(8, []), 2, 4, 16)).toBe(0);
  });
});

const idle: AnimationDef = { name: "idle", row: 0, frames: 4, fps: 3, loop: true };
const done: AnimationDef = { name: "done", row: 2, frames: 4, fps: 4, loop: false };

describe("frameAt", () => {
  it("returns frame 0 at elapsed 0", () => {
    expect(frameAt(idle, 0)).toBe(0);
  });

  it("advances to frame 1 after one frame duration", () => {
    expect(frameAt(idle, 334)).toBe(1);
  });

  it("wraps around for looping animations", () => {
    expect(frameAt(idle, 1400)).toBe(0);
  });

  it("clamps at the last frame for non-looping animations", () => {
    expect(frameAt(done, 2000)).toBe(3);
  });
});

describe("shouldWriteFrame", () => {
  it("always writes when nothing was written yet (prev null)", () => {
    // 新 playAnimation 链的起点：首帧必写，样式才与动画对齐。
    expect(shouldWriteFrame(null, { row: 0, col: 0 })).toBe(true);
    expect(shouldWriteFrame(null, { row: 3, col: 2 })).toBe(true);
  });

  it("skips the write when row and col are unchanged", () => {
    const frame = { row: 0, col: 1 };
    expect(shouldWriteFrame(frame, { row: 0, col: 1 })).toBe(false);
  });

  it("writes when the column changes within the same row", () => {
    expect(shouldWriteFrame({ row: 0, col: 1 }, { row: 0, col: 2 })).toBe(true);
  });

  it("writes when the row changes even at the same column", () => {
    // idle(0) → working(1) 切行：背景必须重写，不能只看列。
    expect(shouldWriteFrame({ row: 0, col: 1 }, { row: 1, col: 1 })).toBe(true);
  });
});

describe("decideCursorIgnore", () => {
  // 验收修复「可点击区域大于形象」：busy 恒 false 是手势安全钉——按下/
  // 拖拽中途翻穿透会吃掉 mouseup / 丢窗口。
  it("pins non-ignore while a pointer gesture is busy, regardless of alpha", () => {
    expect(decideCursorIgnore(0, true, 16)).toBe(false);
    expect(decideCursorIgnore(255, true, 16)).toBe(false);
  });

  it("ignores the mouse below the alpha threshold", () => {
    expect(decideCursorIgnore(0, false, 16)).toBe(true);
    expect(decideCursorIgnore(15, false, 16)).toBe(true);
  });

  it("keeps the clickable cat at or above the threshold", () => {
    expect(decideCursorIgnore(16, false, 16)).toBe(false);
    expect(decideCursorIgnore(255, false, 16)).toBe(false);
  });
});

describe("offsetFor", () => {
  it("computes background-position for (row 0, col 1)", () => {
    expect(offsetFor(0, 1)).toBe("-192px 0px");
  });

  it("computes background-position for (row 2, col 3)", () => {
    expect(offsetFor(2, 3)).toBe("-576px -416px");
  });
});

describe("resolveSheetPath", () => {
  const skins: Record<string, SkinDef> = {
    default: { spritesheetPath: "spritesheet.png", displayName: "像素猫" },
    official: {
      spritesheetPath: "skins/official/spritesheet.png",
      displayName: "official",
    },
  };

  it("picks the requested skin's spritesheetPath", () => {
    expect(resolveSheetPath(skins, "spritesheet.png", "official")).toBe(
      "skins/official/spritesheet.png",
    );
  });

  it("falls back to the default skin for an unknown id", () => {
    expect(resolveSheetPath(skins, "spritesheet.png", "ghost")).toBe(
      "spritesheet.png",
    );
    // skins 集里连 default 都没有 → 只能退根路径。
    expect(resolveSheetPath({ official: skins.official }, "root.png", "ghost")).toBe(
      "root.png",
    );
  });

  it("falls back to the default skin for an empty id", () => {
    expect(resolveSheetPath(skins, "spritesheet.png", "")).toBe(
      "spritesheet.png",
    );
    expect(resolveSheetPath(skins, "spritesheet.png", undefined)).toBe(
      "spritesheet.png",
    );
  });

  it("falls back to the root path when there is no skins map at all", () => {
    expect(resolveSheetPath(undefined, "root.png", "official")).toBe("root.png");
    expect(resolveSheetPath({}, "root.png", undefined)).toBe("root.png");
    // 连根路径都缺（损坏的 pet.json）→ 稳定的兜底文件名。
    expect(resolveSheetPath(undefined, undefined, undefined)).toBe(
      "spritesheet.png",
    );
  });
});

describe("frameAt startCol", () => {
  const swish: AnimationDef = { name: "swish", row: 0, frames: 2, fps: 2, loop: true, startCol: 1 };
  const blink: AnimationDef = { name: "blink", row: 0, frames: 1, fps: 2, loop: false, startCol: 3 };
  it("offsets loop columns by startCol", () => {
    expect(frameAt(swish, 0)).toBe(1); // frame 0 + startCol 1
    expect(frameAt(swish, 600)).toBe(2); // frame 1 + 1
    expect(frameAt(swish, 1100)).toBe(1); // frame 2 取模回 0 + 1
  });
  it("clamps one-shot and offsets by startCol", () => {
    expect(frameAt(blink, 0)).toBe(3);
    expect(frameAt(blink, 10_000)).toBe(3); // 单帧钳制
  });
  it("defaults to 0 when startCol absent", () => {
    expect(frameAt({ name: "idle", row: 0, frames: 4, fps: 3, loop: true }, 0)).toBe(0);
  });
});
