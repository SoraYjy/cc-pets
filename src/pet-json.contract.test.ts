// pet.json 数据契约钉（形象动作 v2）：动画表是全项目的字符串真相——
// main.ts 的 playAnimation 名字、pet-anim.ts 的 base 常量都指向这里的键。
// 静态 import（resolveJsonModule）——tsc 原生类型检查，Vite 原生打包，
// 不引 node:fs（前端 tsconfig 无 @types/node）。手滑（删错/改错参数）当场红。
import { describe, expect, it } from "vitest";

import petJson from "../assets/pet/pet.json";

interface AnimDefJson {
  name: string;
  row: number;
  frames: number;
  fps: number;
  loop: boolean;
  startCol?: number;
}

const pet = petJson as unknown as {
  spriteVersionNumber: number;
  animations: AnimDefJson[];
};

function anim(name: string): AnimDefJson {
  const a = pet.animations.find((x) => x.name === name);
  if (a === undefined) throw new Error(`animation "${name}" missing`);
  return a;
}

describe("pet.json contract", () => {
  it("marks anim-table format revision 4 (no runtime cache consumer; format marker only)", () => {
    expect(pet.spriteVersionNumber).toBe(4);
  });

  it("animation set is exactly the six names (idle deleted)", () => {
    expect(pet.animations.map((a) => a.name).sort()).toEqual(
      ["blink", "done", "idle-still", "swish", "wave", "working"].sort(),
    );
  });

  it("idle-still: row 0, single frame, looping, no startCol", () => {
    const a = anim("idle-still");
    expect(a).toMatchObject({ row: 0, frames: 1, fps: 1, loop: true });
    expect(a.startCol).toBeUndefined();
  });

  it("blink: row 0 col 3, single frame, one-shot ~0.5s", () => {
    expect(anim("blink")).toMatchObject({
      row: 0,
      startCol: 3,
      frames: 1,
      fps: 2,
      loop: false,
    });
  });

  it("swish: row 0 cols 1-2, two frames, one-shot ~0.7s", () => {
    expect(anim("swish")).toMatchObject({
      row: 0,
      startCol: 1,
      frames: 2,
      fps: 3,
      loop: false,
    });
  });

  it("working: untouched (row 1, 8 frames, loop)", () => {
    expect(anim("working")).toMatchObject({
      row: 1,
      frames: 8,
      fps: 6,
      loop: true,
    });
  });
});
