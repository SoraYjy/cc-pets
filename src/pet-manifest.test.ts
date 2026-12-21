// 形象清单的归一化、空行判定与兜底（形象格式对齐 Codex Pets，设计稿 7.3）。
import { describe, expect, it } from "vitest";

import { contentHeightOf, normalizeAnims, rowHasPixels, withFallbacks } from "./pet-manifest";
import type { AnimationDef } from "./sprite";

describe("normalizeAnims", () => {
  it("turns fps into equal frame durations and keeps the rest", () => {
    const [a] = normalizeAnims([
      { name: "working", row: 7, startCol: 0, frames: 6, fps: 4.5, loop: true },
    ]);
    expect(a!.name).toBe("working");
    expect(a!.row).toBe(7);
    expect(a!.startCol).toBe(0);
    expect(a!.loop).toBe(true);
    expect(a!.frameMs).toHaveLength(6);
    expect(a!.frameMs[0]).toBeCloseTo(222.222, 2);
  });

  it("passes frameMs and micro through", () => {
    const [a] = normalizeAnims([
      { name: "failed", row: 5, frames: 1, frameMs: [1200], loop: false, micro: true },
    ]);
    expect(a!.frameMs).toEqual([1200]);
    expect(a!.micro).toBe(true);
    expect(a!.startCol).toBeUndefined();
  });

  it("gives an entry without any timing zero-length frames", () => {
    // Rust 侧的校验不会放这种清单过来；前端只保证不抛、不产生 NaN
    const [a] = normalizeAnims([{ name: "x", row: 0, frames: 2, loop: true }]);
    expect(a!.frameMs).toEqual([0, 0]);
  });
});

describe("rowHasPixels", () => {
  it("marks only the rows that have a pixel at or above the threshold", () => {
    // 两列、三行的小图：sheetW = 384，格子 192×208
    const data = new Uint8ClampedArray(384 * (208 * 3) * 4);
    data[(300 * 384 + 300) * 4 + 3] = 200; // y = 300，落在第 1 行
    data[(5 * 384 + 5) * 4 + 3] = 15; //  第 0 行，低于阈值 16
    data[(208 * 2 * 384) * 4 + 3] = 16; // 第 2 行的第一格第一像素，正好等于阈值
    expect(rowHasPixels(data, 384, 3, 16)).toEqual([false, true, true]);
  });

  it("reports nothing for a fully transparent sheet", () => {
    expect(rowHasPixels(new Uint8ClampedArray(384 * 208 * 2 * 4), 384, 2, 16)).toEqual([
      false,
      false,
    ]);
  });
});

describe("contentHeightOf", () => {
  // 两列、一行的小图：sheetW = 384，格子 192×208
  function sheet() {
    const data = new Uint8ClampedArray(384 * 208 * 4);
    for (let y = 64; y < 144; y++) data[(y * 384 + 10) * 4 + 3] = 255; // 第 0 格：y 64–143
    for (let y = 100; y < 208; y++) data[(y * 384 + 200) * 4 + 3] = 255; // 第 1 格：y 100–207
    data[(10 * 384 + 11) * 4 + 3] = 15; // 第 0 格里一个低于阈值的像素（y = 10）
    return data;
  }

  it("spans the topmost to the lowest pixel of the given cells", () => {
    // 第 0 格单独量：64–143，高 80
    expect(contentHeightOf(sheet(), 384, 0, 0, 1, 16)).toBe(80);
  });

  it("takes every frame of the animation into account", () => {
    // 第 0、1 格一起量：64–207，高 144
    expect(contentHeightOf(sheet(), 384, 0, 0, 2, 16)).toBe(144);
  });

  it("only looks at the cells the animation plays", () => {
    // 只量第 1 格：100–207，高 108（第 0 格更高的像素不算）
    expect(contentHeightOf(sheet(), 384, 0, 1, 1, 16)).toBe(108);
  });

  it("is 0 when the cells are empty", () => {
    const data = new Uint8ClampedArray(384 * 208 * 4);
    data[(10 * 384 + 10) * 4 + 3] = 15;
    expect(contentHeightOf(data, 384, 0, 0, 2, 16)).toBe(0);
  });
});

const ms = (n: number) => Array(n).fill(100) as number[];
const table: AnimationDef[] = [
  { name: "idle", row: 0, frames: 6, loop: true, frameMs: ms(6) },
  { name: "blink", row: 0, frames: 1, loop: false, frameMs: ms(1), micro: true },
  { name: "working", row: 7, frames: 6, loop: true, frameMs: ms(6) },
  { name: "done", row: 4, frames: 5, loop: false, frameMs: ms(5) },
  { name: "wave", row: 3, frames: 4, loop: false, frameMs: ms(4) },
  { name: "failed", row: 5, frames: 8, loop: false, frameMs: ms(8) },
  { name: "waiting", row: 6, frames: 6, loop: false, frameMs: ms(6) },
];
const find = (as: AnimationDef[], name: string) => as.find((a) => a.name === name);
const ok = Array.from({ length: 9 }, () => true);
const withRow = (n: number) => ok.map((v, i) => (i === n ? false : v));

describe("withFallbacks", () => {
  it("an empty idle row makes the pet unusable (empty result)", () => {
    expect(withFallbacks(table, withRow(0))).toEqual([]);
  });

  it("an empty working row falls back to idle", () => {
    expect(find(withFallbacks(table, withRow(7)), "working")).toMatchObject({
      name: "working",
      row: 0,
      frames: 6,
      loop: true,
    });
  });

  it("an empty failed row falls back to waiting", () => {
    expect(find(withFallbacks(table, withRow(5)), "failed")).toMatchObject({
      name: "failed",
      row: 6,
      frames: 6,
      loop: false,
    });
  });

  it("failed is dropped when waiting is empty too", () => {
    const out = withFallbacks(table, ok.map((v, i) => (i === 5 || i === 6 ? false : v)));
    expect(find(out, "failed")).toBeUndefined();
  });

  it("done, wave, waiting and micro entries on empty rows are dropped", () => {
    expect(find(withFallbacks(table, withRow(4)), "done")).toBeUndefined();
    expect(find(withFallbacks(table, withRow(3)), "wave")).toBeUndefined();
    expect(find(withFallbacks(table, withRow(6)), "waiting")).toBeUndefined();
    // 没有 idle 条目时第 0 行为空不触发整只不可用，只删掉落在这一行上的微动
    expect(
      find(withFallbacks([table[1]!, ...table.slice(2)], withRow(0)), "blink"),
    ).toBeUndefined();
  });

  it("nothing empty: the table comes back unchanged", () => {
    expect(withFallbacks(table, ok)).toEqual(table);
  });

  it("never leaves an entry pointing at an empty row", () => {
    // 全空间：每一条规则单独把某一行置空后，结果里没有任何条目的行是空的
    for (let n = 0; n < 9; n++) {
      const rowOk = withRow(n);
      for (const a of withFallbacks(table, rowOk)) {
        expect(rowOk[a.row], `${a.name} with row ${n} empty`).toBe(true);
      }
    }
  });
});
