import { describe, expect, it } from "vitest";

import {
  buildUnionAlpha,
  cellTopWhitespace,
  decideCursorIgnore,
  decideHover,
  durationMs,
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

describe("buildUnionAlpha", () => {
  // 全帧并集蒙版（评审 I-1 修）：hover 信号必须帧稳定——生成帧轮廓有 1-3px
  // 漂移，活帧 alpha 会让静止光标跨阈值翻转产生伪上升沿 → 挥手连播。
  // 并集 = 格内同一像素位取全部 cell 的 max alpha，与正在播哪帧无关。
  it("takes the max alpha across all cells per cell-local pixel", () => {
    // sheetW=4、cellW=2（每 cell 2 像素宽）、cellH=1（2 行）→ 4 cell。
    // 点亮：cell(0,0) 的格内左像素、cell(0,1) 的格内右像素。并集格内两位
    // 都该是 255——各被一个 cell 覆盖，其余 cell 全透明不拖低。
    const data = new Uint8ClampedArray(2 * 4 * 4);
    data[(0 * 4 + 0) * 4 + 3] = 255; // row0 cell0，格内 x=0
    data[(0 * 4 + 3) * 4 + 3] = 255; // row0 cell1，格内 x=1
    const union = buildUnionAlpha(data, 4, 2, 1);
    expect(union).toEqual(new Uint8ClampedArray([255, 255]));
  });

  it("is fully transparent when every cell is transparent at that pixel", () => {
    const data = new Uint8ClampedArray(2 * 4 * 4); // 全透明
    const union = buildUnionAlpha(data, 4, 2, 1);
    expect(union).toEqual(new Uint8ClampedArray([0, 0]));
  });
});

describe("decideHover", () => {
  // 手势冻结（评审 I-2 修）：按压/拖拽期间 hover 态原样保持——按下把
  // hovering 压低、松手即伪「进入」，每次点击松手都会挥一次。冻结 + 仅
  // 非手势真实采样才翻转。
  it("freezes hover during gestures regardless of the sample", () => {
    expect(decideHover(true, true, false)).toEqual({ hovering: true, rising: false });
    expect(decideHover(true, false, true)).toEqual({ hovering: false, rising: false });
    expect(decideHover(true, true, true)).toEqual({ hovering: true, rising: false });
  });

  it("flips and reports a rising edge on genuine non-gesture entry", () => {
    expect(decideHover(false, false, true)).toEqual({ hovering: true, rising: true });
  });

  it("flips with no rising edge on genuine leave", () => {
    expect(decideHover(false, true, false)).toEqual({ hovering: false, rising: false });
  });

  it("holds steady when the sample agrees with the current state", () => {
    expect(decideHover(false, true, true)).toEqual({ hovering: true, rising: false });
    expect(decideHover(false, false, false)).toEqual({ hovering: false, rising: false });
  });
});
