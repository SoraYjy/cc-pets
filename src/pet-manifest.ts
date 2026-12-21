// 形象清单到动画表的纯函数（形象格式对齐 Codex Pets，设计稿 7.3）。
//
// 零 DOM、零 Tauri 依赖。结构校验在 Rust（pets.rs）做；这里只负责两件事：
// 把清单里的时长表示统一成逐帧毫秒，以及在图上有空行时让动作退到相近的行。
import { CELL_H, CELL_W } from "./pet-layout";
import type { CodexVersion } from "./codex-pets";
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
 * 一组格子（同一行、从 startCol 列起 frames 格）里的内容高度：从最高的有
 * 像素的那一行到最低的那一行，几格合起来量。决定导入形象缩多少（sprite.ts
 * 的 fitForContent）。格子里没有像素是 0。
 */
export function contentHeightOf(
  alpha: Uint8ClampedArray | Uint8Array,
  sheetW: number,
  row: number,
  startCol: number,
  frames: number,
  threshold: number,
): number {
  const x0 = startCol * CELL_W;
  const x1 = (startCol + frames) * CELL_W;
  const yTop = row * CELL_H;
  const yBottom = yTop + CELL_H - 1;
  const rowHasInk = (y: number): boolean => {
    const base = y * sheetW * 4;
    for (let x = x0; x < x1; x++) {
      if (alpha[base + x * 4 + 3] >= threshold) return true;
    }
    return false;
  };
  let top = yTop;
  while (top <= yBottom && !rowHasInk(top)) top++;
  if (top > yBottom) return 0;
  let bottom = yBottom;
  while (bottom > top && !rowHasInk(bottom)) bottom--;
  return bottom - top + 1;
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

// `list_pets` 的负载（Rust 的 pets.rs 给出，两页共用）。

/** 图片的种类，同时也是造 Blob 用的 MIME 类型 */
export type SheetMime = "image/png" | "image/webp";

export interface PetInfo {
  id: string;
  displayName: string;
  /** 来自应用自带的那一批（被用户目录里同名的包替换后就是 false） */
  builtin: boolean;
  sheetType: SheetMime;
  /** Codex 的网格版本：1 是 9 行，2 是 11 行，3 是 17 行 */
  spriteVersionNumber: CodexVersion;
  /** 自有形象的动画表；导入的 Codex 形象没有（null），由程序按版本生成 */
  animations: AnimEntryJson[] | null;
}

/** 一个没过校验的包与原因 */
export interface RejectedPack {
  name: string;
  reason: string;
}

export interface PetsPayload {
  pets: PetInfo[];
  rejected: RejectedPack[];
}
