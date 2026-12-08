// pet.json 数据契约钉（形象动作 v2）：动画表是全项目的字符串真相——
// main.ts 的 playAnimation 名字、pet-anim.ts 的 base 常量都指向这里的键。
// 本测试用 fs 直读资产文件，任何手滑（删错/改错参数）当场红。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface AnimDefJson {
  name: string;
  row: number;
  frames: number;
  fps: number;
  loop: boolean;
  startCol?: number;
}

const pet = JSON.parse(
  readFileSync(new URL("../assets/pet/pet.json", import.meta.url), "utf8"),
) as {
  spriteVersionNumber: number;
  animations: AnimDefJson[];
};

function anim(name: string): AnimDefJson {
  const a = pet.animations.find((x) => x.name === name);
  if (a === undefined) throw new Error(`animation "${name}" missing`);
  return a;
}

describe("pet.json contract", () => {
  it("bumps spriteVersionNumber to 4 (cache bust for the new anim table)", () => {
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
