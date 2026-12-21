// Codex 形象帧表的钉（形象格式对齐 Codex Pets）。数值取自 Codex 桌面版
// 26.1215.61830 的程序本体（设计稿附录 A），不是社区文章的转述——社区资料
// 停在 V1/V2，且 idle 的时长都没乘 6。
import { describe, expect, it } from "vitest";

import { codexAnims, codexRows } from "./codex-pets";

const NAMES = ["done", "failed", "idle", "waiting", "wave", "working"];

function byName(version: 1 | 2 | 3) {
  return Object.fromEntries(codexAnims(version).map((a) => [a.name, a]));
}

describe("codexRows", () => {
  it("gives the row count of each sheet version", () => {
    expect(codexRows(1)).toBe(9);
    expect(codexRows(2)).toBe(11);
    expect(codexRows(3)).toBe(17);
  });
});

describe("codexAnims", () => {
  it("V1: rows, frame counts and durations are the ones Codex plays", () => {
    const by = byName(1);
    expect(Object.keys(by).sort()).toEqual(NAMES);
    expect(by.idle).toMatchObject({
      row: 0,
      frames: 6,
      loop: true,
      frameMs: [1680, 660, 660, 840, 840, 1920],
    });
    expect(by.working).toMatchObject({
      row: 7,
      frames: 6,
      loop: true,
      frameMs: [120, 120, 120, 120, 120, 220],
    });
    expect(by.done).toMatchObject({
      row: 4,
      frames: 5,
      loop: false,
      frameMs: [140, 140, 140, 140, 280],
    });
    expect(by.wave).toMatchObject({
      row: 3,
      frames: 4,
      loop: false,
      frameMs: [140, 140, 140, 280],
    });
    expect(by.failed).toMatchObject({
      row: 5,
      frames: 8,
      loop: false,
      frameMs: [140, 140, 140, 140, 140, 140, 140, 240],
    });
    expect(by.waiting).toMatchObject({
      row: 6,
      frames: 6,
      loop: false,
      frameMs: [150, 150, 150, 150, 150, 260],
    });
    expect(codexAnims(1).every((a) => a.startCol === undefined)).toBe(true);
  });

  it("V2 plays the same six rows as V1", () => {
    expect(codexAnims(2)).toEqual(codexAnims(1));
  });

  it("V3: four frames per action with its own durations", () => {
    const by = byName(3);
    expect(Object.keys(by).sort()).toEqual(NAMES);
    expect(by.idle).toMatchObject({
      row: 0,
      frames: 4,
      loop: true,
      frameMs: [2010, 990, 1260, 2340],
    });
    expect(by.working).toMatchObject({
      row: 7,
      frames: 4,
      loop: true,
      frameMs: [180, 180, 180, 280],
    });
    expect(by.done).toMatchObject({
      row: 4,
      frames: 4,
      loop: false,
      frameMs: [175, 175, 175, 315],
    });
    expect(by.wave).toMatchObject({
      row: 3,
      frames: 4,
      loop: false,
      frameMs: [140, 140, 140, 280],
    });
    expect(by.failed).toMatchObject({
      row: 5,
      frames: 4,
      loop: false,
      frameMs: [280, 280, 280, 380],
    });
    expect(by.waiting).toMatchObject({
      row: 6,
      frames: 4,
      loop: false,
      frameMs: [225, 225, 225, 335],
    });
  });

  it("every table stays inside its own sheet", () => {
    for (const v of [1, 2, 3] as const) {
      for (const a of codexAnims(v)) {
        expect(a.row, `${v}/${a.name}`).toBeLessThan(codexRows(v));
        expect(a.frameMs, `${v}/${a.name}`).toHaveLength(a.frames);
      }
    }
  });
});
