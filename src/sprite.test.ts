import { describe, expect, it } from "vitest";

import {
  cellTopWhitespace,
  decideCursorIgnore,
  durationMs,
  frameAt,
  cellClip,
  cellOffset,
  cellPointAt,
  fitForContent,
  insetOf,
  sheetSize,
  shouldWriteFrame,
  type AnimationDef,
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

// 清单里的 fps 在归一化后是等长的 frameMs（1000/fps）
const idle: AnimationDef = {
  name: "idle",
  row: 0,
  frames: 4,
  frameMs: Array(4).fill(1000 / 3),
  loop: true,
};
const done: AnimationDef = {
  name: "done",
  row: 2,
  frames: 4,
  frameMs: Array(4).fill(250),
  loop: false,
};
// Codex 的 idle 行：一圈里五种时长，一个帧率装不下
const codexIdle: AnimationDef = {
  name: "idle",
  row: 0,
  frames: 6,
  loop: true,
  frameMs: [280, 110, 110, 140, 140, 320],
};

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

  it("advances by per-frame durations, not by one rate", () => {
    expect(frameAt(codexIdle, 0)).toBe(0);
    expect(frameAt(codexIdle, 279)).toBe(0);
    expect(frameAt(codexIdle, 280)).toBe(1);
    expect(frameAt(codexIdle, 389)).toBe(1);
    expect(frameAt(codexIdle, 390)).toBe(2);
    expect(frameAt(codexIdle, 500)).toBe(3);
    expect(frameAt(codexIdle, 640)).toBe(4);
    expect(frameAt(codexIdle, 780)).toBe(5);
    expect(frameAt(codexIdle, 1099)).toBe(5);
    expect(frameAt(codexIdle, 1100)).toBe(0);
  });
});

describe("durationMs", () => {
  it("is Infinity for loops and the frame sum otherwise", () => {
    expect(durationMs(codexIdle)).toBe(Infinity);
    expect(durationMs({ ...codexIdle, loop: false })).toBe(1100);
    expect(
      durationMs({ name: "failed", row: 5, frames: 1, loop: false, frameMs: [1200] }),
    ).toBe(1200);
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

describe("fit", () => {
  it("insetOf", () => {
    expect(insetOf(1)).toEqual({ x: 0, y: 0 });
    expect(insetOf(0.5)).toEqual({ x: 48, y: 104 });
    // 十进制下才整的比例不留浮点尾巴（192 × (1 − 0.8) / 2 算出来是 19.199999999999996）
    expect(insetOf(0.8)).toEqual({ x: 19.2, y: 41.6 });
  });
  it("cellPointAt maps layer pixels back into the unscaled cell", () => {
    expect(cellPointAt(0, 0, 1)).toEqual({ x: 0, y: 0 });
    expect(cellPointAt(191.9, 207.9, 1)).toEqual({ x: 191.9, y: 207.9 });
    expect(cellPointAt(192, 100, 1)).toBeNull();
    expect(cellPointAt(0, -1, 1)).toBeNull();
    expect(cellPointAt(48, 104, 0.5)).toEqual({ x: 0, y: 0 });
    expect(cellPointAt(47.9, 104, 0.5)).toBeNull();
    const p = cellPointAt(143.9, 207.9, 0.5)!;
    expect(p.x).toBeCloseTo(191.8, 6);
    expect(p.y).toBeCloseTo(207.8, 6);
  });
  it("fitForContent", () => {
    expect(fitForContent(144)).toBe(1);
    expect(fitForContent(158)).toBe(1);
    expect(fitForContent(170)).toBe(0.847);
    expect(fitForContent(198)).toBe(0.727);
    expect(fitForContent(100)).toBe(1);
  });
  it("cellOffset", () => {
    expect(cellOffset(0, 1)).toBe("-192px 0px");
    expect(cellOffset(2, 3)).toBe("-576px -416px");
    expect(cellOffset(0, 0, 0.5)).toBe("48px 104px");
    expect(cellOffset(1, 0, 0.5)).toBe("48px 0px");
    expect(cellOffset(0, 1, 0.5)).toBe("-48px 104px");
    expect(cellOffset(0, 1, 0.8)).toBe("-134.4px 41.6px");
    expect(cellOffset(4, 2, 0.847)).toBe("-310.56px -672.88px");
  });
  it("cellClip clips the layer to the scaled cell so no neighbour shows", () => {
    // 缩小后格子只占层的底部中间；不裁的话，左右与上方的透明边带里会露出图上
    // 相邻格子的边（真实形象包 Beanie、Boxcat 里都有）
    expect(cellClip(1)).toBe("none");
    expect(cellClip(0.8)).toBe("inset(41.6px 19.2px 0px)");
  });
  it("sheetSize", () => {
    expect(sheetSize(9)).toBe("1536px 1872px");
    expect(sheetSize(11)).toBe("1536px 2288px");
    expect(sheetSize(9, 0.8)).toBe("1228.8px 1497.6px");
    expect(sheetSize(17, 0.766)).toBe("1176.576px 2708.576px");
  });
  it("a bottom-anchored pet keeps at least 36px above its idle head (K9)", () => {
    for (let h = 1; h <= 208; h++) {
      for (let gap = 0; gap <= 14; gap++) {
        const fit = fitForContent(h);
        expect(208 - (gap + h) * fit).toBeGreaterThanOrEqual(36 - 1e-9);
      }
    }
  });
});

describe("frameAt startCol", () => {
  const swish: AnimationDef = { name: "swish", row: 0, frames: 2, frameMs: [500, 500], loop: true, startCol: 1 };
  const blink: AnimationDef = { name: "blink", row: 0, frames: 1, frameMs: [500], loop: false, startCol: 3 };
  it("offsets loop columns by startCol", () => {
    expect(frameAt(swish, 0)).toBe(1); // frame 0 + startCol 1
    expect(frameAt(swish, 600)).toBe(2); // frame 1 + 1
    expect(frameAt(swish, 1100)).toBe(1); // frame 2 取模回 0 + 1
  });
  it("clamps one-shot and offsets by startCol", () => {
    expect(frameAt(blink, 0)).toBe(3);
    expect(frameAt(blink, 10_000)).toBe(3); // 单帧钳制
  });

  it("clamps a real-shape one-shot (two frames + startCol)", () => {
    // pet.json 里 swish 的真实形状：row0、startCol 1、2 帧单次——超时钳到
    // 末帧（startCol 1 + frame 1 = 绝对列 2），不越界到 wave 行。
    const swishOneShot: AnimationDef = {
      name: "swish",
      row: 0,
      frames: 2,
      frameMs: Array(2).fill(1000 / 3),
      loop: false,
      startCol: 1,
    };
    expect(frameAt(swishOneShot, 0)).toBe(1);
    expect(frameAt(swishOneShot, 10_000)).toBe(2);
  });
  it("defaults to 0 when startCol absent", () => {
    expect(frameAt({ name: "idle", row: 0, frames: 4, frameMs: Array(4).fill(1000 / 3), loop: true }, 0)).toBe(0);
  });
});
