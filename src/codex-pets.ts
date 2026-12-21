// Codex 形象的几何与帧表（形象格式对齐 Codex Pets）。
//
// 数值取自 Codex 桌面版 26.1215.61830 的程序本体（设计稿附录 A）。社区资料
// 停在 V1/V2，且 idle 的时长都没乘 6，不能当依据。
//
// - 帧数写死在 Codex 里，不按非空格子数；每行的帧数、逐帧时长都照它。
// - 帧数是 Codex 的，触发规则是 cc-pets 的：idle 与 working 循环，其余播一次。
//   （Codex 是非待机状态播三遍就回落待机。）
import type { AnimationDef } from "./sprite";

/** 清单里 spriteVersionNumber 的三种取值；省略按 1 */
export type CodexVersion = 1 | 2 | 3;

const ROWS: Record<CodexVersion, number> = { 1: 9, 2: 11, 3: 17 };

/** 图的行数（图高 = 行数 × 208） */
export function codexRows(v: CodexVersion): number {
  return ROWS[v];
}

// n 帧：前 n−1 帧各 ms，末帧 lastMs
function run(
  name: string,
  row: number,
  frames: number,
  ms: number,
  lastMs: number,
  loop: boolean,
): AnimationDef {
  return {
    name,
    row,
    frames,
    loop,
    frameMs: Array.from({ length: frames }, (_, i) => (i === frames - 1 ? lastMs : ms)),
  };
}

// V1、V2 的前九行相同。idle 的六个时长是程序里的原值
// （280, 110, 110, 140, 140, 320）乘 6。
const V1_V2: AnimationDef[] = [
  { name: "idle", row: 0, frames: 6, loop: true, frameMs: [1680, 660, 660, 840, 840, 1920] },
  run("working", 7, 6, 120, 220, true),
  run("done", 4, 5, 140, 280, false),
  run("wave", 3, 4, 140, 280, false),
  run("failed", 5, 8, 140, 240, false),
  run("waiting", 6, 6, 150, 260, false),
];

// V3：每个动作 4 帧，idle 有自己的节奏
const V3: AnimationDef[] = [
  { name: "idle", row: 0, frames: 4, loop: true, frameMs: [2010, 990, 1260, 2340] },
  run("working", 7, 4, 180, 280, true),
  run("done", 4, 4, 175, 315, false),
  run("wave", 3, 4, 140, 280, false),
  run("failed", 5, 4, 280, 380, false),
  run("waiting", 6, 4, 225, 335, false),
];

/**
 * 某个版本的 Codex 形象在 cc-pets 里的六条动画（没有 `animations` 的形象用）。
 * 行：idle 0、working 7、done 4、wave 3、failed 5、waiting 6。
 * 返回副本，调用方可以放心改。
 */
export function codexAnims(v: CodexVersion): AnimationDef[] {
  return (v === 3 ? V3 : V1_V2).map((a) => ({ ...a, frameMs: [...a.frameMs] }));
}
