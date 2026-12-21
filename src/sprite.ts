export interface AnimationDef {
  name: string;
  row: number;
  frames: number;
  loop: boolean;
  /** 每帧时长（毫秒）。Codex 的 idle 行一圈里五种时长，一个帧率装不下；
   * 清单里写 fps 的条目在载入时换成等长的 1000/fps。 */
  frameMs: number[];
  /** 子帧动画起始列（缺省 0）：从行中段取帧（blink=row0 f3、swish=row0 f1-2）。
   * frameAt 返回绝对列号——调用点 cellOffset 与 alpha 蒙版（整图）直读即正确。 */
  startCol?: number;
  /** 空闲时的微动候选（原生形象用；导入的 Codex 形象没有） */
  micro?: boolean;
}

export function frameAt(anim: AnimationDef, elapsedMs: number): number {
  // 按累计时长找当前帧；elapsedMs 为负或 frameMs 异常时落在第 0 帧
  let acc = 0;
  let frame = 0;
  for (let i = 0; i < anim.frames; i++) {
    const ms = anim.frameMs[i];
    if (ms === undefined || !(ms > 0)) break;
    if (elapsedMs < acc + ms) {
      frame = i;
      break;
    }
    acc += ms;
    frame = i + 1;
  }
  const col = anim.loop ? frame % anim.frames : Math.min(frame, anim.frames - 1);
  return (anim.startCol ?? 0) + col;
}

/** 一次播放的总时长：循环的是 Infinity，否则是各帧时长之和 */
export function durationMs(anim: AnimationDef): number {
  if (anim.loop) return Infinity;
  let total = 0;
  for (let i = 0; i < anim.frames; i++) total += anim.frameMs[i] ?? 0;
  return total;
}

// 帧去重判定（v1.2 Task 2 CPU 优化，纯函数）：prev 为 null 表示本链尚未写
// 过任何样式（playAnimation 新闭包的起点，换动画/换肤即重置），必须首写；
// row 或 col 任一变化才需要再写。rAF tick 用它把「每 tick 一次 style 写」
// 降为「每帧变化一次」。
export function shouldWriteFrame(
  prev: { row: number; col: number } | null,
  next: { row: number; col: number },
): boolean {
  return prev === null || prev.row !== next.row || prev.col !== next.col;
}

// 命中判定（纯函数，验收修复「可点击区域大于形象」）：busy（按下/拖拽进行
// 中）恒 false——手势中途翻穿透会吃掉后续 mouseup/拖不动窗口；其余按 alpha
// 与阈值判定，低于阈值的透明像素 → 穿透。
export function decideCursorIgnore(
  alpha: number,
  busy: boolean,
  threshold: number,
): boolean {
  return busy ? false : alpha < threshold;
}

// 皮肤内「真实猫头」顶部留白（「拉不到顶」实修）：精灵格顶到该皮肤实际
// 不透明像素的最小距离（cell 像素、zoom=1 口径），跨全部帧取最小——钳制
// 线贴真实猫头而非格顶，皮肤内留白不再吃掉贴顶高度。全透明数据 → 0。
export function cellTopWhitespace(
  data: Uint8ClampedArray | Uint8Array,
  sheetW: number,
  cellH: number,
  threshold: number,
): number {
  let minOffset = Infinity;
  const rows = Math.floor(data.length / 4 / sheetW);
  for (let y = 0; y < rows; y++) {
    const base = y * sheetW * 4;
    let opaque = false;
    for (let x = 0; x < sheetW; x++) {
      if (data[base + x * 4 + 3] >= threshold) {
        opaque = true;
        break;
      }
    }
    if (opaque) {
      const off = y % cellH;
      if (off < minOffset) minOffset = off;
    }
  }
  return minOffset === Infinity ? 0 : minOffset;
}

function axisOffset(cellPx: number): string {
  const offset = -cellPx;
  // Avoid "-0px" — JS stringifies negative zero with the minus sign.
  return offset === 0 ? "0px" : `${offset}px`;
}

// 形象在 192×208 的层里的显示比例（fit）。导入的 Codex 形象占满整格，比
// 像素猫高三分之一；不缩的话换形象时忽大忽小，头顶位置也乱。fit ≤ 1：
// 格子按 fit 缩小后贴底居中，下面四个函数是同一套几何的四个侧面。

/** 精灵格的高 */
const FIT_CELL_W = 192;
const FIT_CELL_H = 208;
/** 默认形象（像素猫）idle 帧的内容高度 */
const DEFAULT_CONTENT_H = 144;
/** 内容高度不超过它的 1.1 倍就不缩 */
const FIT_FREE_RATIO = 1.1;

/** 留三位小数：再往后是浮点尾巴（192 × (1 − 0.8) / 2 算出来是 19.199999999999996） */
function px(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** 缩小后的格子贴底居中时，格子左上角在层里的位置 */
export function insetOf(fit: number): { x: number; y: number } {
  return {
    x: px((FIT_CELL_W * (1 - fit)) / 2),
    y: px(FIT_CELL_H * (1 - fit)),
  };
}

/** 层上的一个像素落在缩小后格子的哪个位置（未缩放的格内坐标）；落在格子外回 null */
export function cellPointAt(
  layerX: number,
  layerY: number,
  fit: number,
): { x: number; y: number } | null {
  const inset = insetOf(fit);
  const x = (layerX - inset.x) / fit;
  const y = (layerY - inset.y) / fit;
  if (x < 0 || y < 0 || x >= FIT_CELL_W || y >= FIT_CELL_H) return null;
  return { x, y };
}

/** idle 帧内容高 contentH 时的显示比例：不超过默认形象的 1.1 倍就是 1，否则等比缩到默认高度 */
export function fitForContent(contentH: number): number {
  if (contentH <= DEFAULT_CONTENT_H * FIT_FREE_RATIO) return 1;
  return Math.min(1, Number((DEFAULT_CONTENT_H / contentH).toFixed(3)));
}

/** 把第 row 行第 col 列的格子画到层上时的 background-position */
export function cellOffset(row: number, col: number, fit = 1): string {
  const inset = insetOf(fit);
  return `${axisOffset(px(col * FIT_CELL_W * fit - inset.x))} ${axisOffset(px(row * FIT_CELL_H * fit - inset.y))}`;
}

/**
 * 把层裁到缩小后的那一格（clip-path 的 inset：上 右 下，左边与右边同宽）。
 * 不裁的话，层的左右与上方那圈透明边带里会露出图上相邻的格子。原尺寸就是 none。
 */
export function cellClip(fit = 1): string {
  if (fit >= 1) return "none";
  const inset = insetOf(fit);
  return `inset(${axisOffset(-inset.y)} ${axisOffset(-inset.x)} 0px)`;
}

/** 一张 rows 行的图按 fit 缩小后的 background-size */
export function sheetSize(rows: number, fit = 1): string {
  return `${px(FIT_CELL_W * 8 * fit)}px ${px(rows * FIT_CELL_H * fit)}px`;
}
