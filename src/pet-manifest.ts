// 形象清单到动画表的纯函数（形象格式对齐 Codex Pets，设计稿 7.3）。
//
// 零 DOM、零 Tauri 依赖。结构校验在 Rust（pets.rs）做；这里只负责两件事：
// 把清单里的时长表示统一成逐帧毫秒，以及在图上有空行时让动作退到相近的行。
import { CELL_H } from "./pet-layout";
import type { AnimationDef } from "./sprite";

/** 清单 `animations` 数组里的一条（原生形象用；Codex 形象没有这个数组） */
export interface AnimEntryJson {
  name: string;
  row: number;
  frames: number;
  loop: boolean;
  startCol?: number;
  /** 均匀帧率，与 frameMs 二选一 */
  fps?: number;
  /** 逐帧时长，与 fps 二选一 */
  frameMs?: number[];
  /** 空闲时的微动候选 */
  micro?: boolean;
}

/**
 * 清单条目 → 运行时的动画表。
 * 写 fps 的铺成等长的 1000/fps；写 frameMs 的原样带过；两样都没有的
 * （Rust 侧不会放过来）给零时长，保证不出现 NaN。
 */
export function normalizeAnims(entries: AnimEntryJson[]): AnimationDef[] {
  return entries.map(({ fps, frameMs, ...rest }) => {
    const perFrame =
      frameMs !== undefined
        ? [...frameMs]
        : typeof fps === "number" && fps > 0
          ? Array<number>(rest.frames).fill(1000 / fps)
          : Array<number>(rest.frames).fill(0);
    return { ...rest, frameMs: perFrame };
  });
}

/**
 * 图上哪些行有像素（alpha ≥ threshold）。下标是行号。
 * 一行只要有一个像素就不再往下扫；图比 rows 短时多出来的行按空行算。
 */
export function rowHasPixels(
  alpha: Uint8ClampedArray | Uint8Array,
  sheetW: number,
  rows: number,
  threshold: number,
): boolean[] {
  const out = Array<boolean>(rows).fill(false);
  const totalRows = Math.floor(alpha.length / 4 / sheetW);
  for (let r = 0; r < Math.min(rows, totalRows); r++) {
    const yEnd = Math.min((r + 1) * CELL_H, totalRows);
    scan: for (let y = r * CELL_H; y < yEnd; y++) {
      const base = y * sheetW * 4;
      for (let x = 0; x < sheetW; x++) {
        if (alpha[base + x * 4 + 3] >= threshold) {
          out[r] = true;
          break scan;
        }
      }
    }
  }
  return out;
}

/**
 * 空行兜底：所选的行是空的时，不让动作切到空格子。
 *   - idle 所在的行是空的：这只形象不可用，返回空数组（调用方改挂默认形象）。
 *   - working 所在的行是空的：改指 idle。
 *   - failed 所在的行是空的：改指 waiting；waiting 也是空的就不播。
 *   - done、wave、waiting、微动所在的行是空的：不播。
 * 被去掉的事件不切动画，停留在当前动作，所以不会空白，也不会错帧。
 */
export function withFallbacks(anims: AnimationDef[], rowOk: boolean[]): AnimationDef[] {
  const has = (a: AnimationDef): boolean => rowOk[a.row] === true;
  const idle = anims.find((a) => a.name === "idle");
  if (idle && !has(idle)) return [];
  const out: AnimationDef[] = [];
  for (const a of anims) {
    if (has(a)) {
      out.push(a);
    } else if (a.name === "working" && idle) {
      out.push({ ...idle, name: "working" });
    } else if (a.name === "failed") {
      const waiting = anims.find((x) => x.name === "waiting");
      if (waiting && has(waiting)) out.push({ ...waiting, name: "failed", loop: false });
    }
  }
  return out;
}
