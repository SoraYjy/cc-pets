export interface AnimationDef {
  name: string;
  row: number;
  frames: number;
  loop: boolean;
  /** 每帧时长（毫秒）。Codex 的 idle 行一圈里五种时长，一个帧率装不下；
   * 清单里写 fps 的条目在载入时换成等长的 1000/fps。 */
  frameMs: number[];
  /** 子帧动画起始列（缺省 0）：从行中段取帧（blink=row0 f3、swish=row0 f1-2）。
   * frameAt 返回绝对列号——调用点 offsetFor 与 alpha 蒙版（整图）直读即正确。 */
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

// 全帧并集蒙版（形象动作 v2，评审 I-1 修）：hover 信号的帧稳定性问题——
// 生成帧轮廓有 1-3px 漂移（尾巴/爪子位置），活帧 alpha 会让静止光标跨阈值
// 翻转 → 伪上升沿 → 挥手连播。并集 = 格内同一像素位取全部 cell 的 max
// alpha，结果只与「这一位在任一帧是否属于猫身」有关，与正在播哪帧无关。
// 返回 cellW×cellH 的 alpha-only 数组（格内行主序）。
export function buildUnionAlpha(
  data: Uint8ClampedArray | Uint8Array,
  sheetW: number,
  cellW: number,
  cellH: number,
): Uint8ClampedArray {
  const totalPx = data.length / 4;
  const cols = Math.floor(sheetW / cellW);
  const rows = Math.floor(totalPx / sheetW / cellH);
  const union = new Uint8ClampedArray(cellW * cellH);
  for (let cy = 0; cy < cellH; cy++) {
    for (let cx = 0; cx < cellW; cx++) {
      let max = 0;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const a = data[((r * cellH + cy) * sheetW + (c * cellW + cx)) * 4 + 3];
          if (a > max) max = a;
        }
      }
      union[cy * cellW + cx] = max;
    }
  }
  return union;
}

// hover 边沿裁决（评审 I-2 修）：手势（按压/拖拽）期间 hover 态冻结——
// 按下把 hovering 压低、松手即伪「进入」，每次点击松手都会挥一次。仅
// 非手势的真实采样才允许翻转；rising 标记进入沿（供测试与调用方语义）。
export function decideHover(
  gesturing: boolean,
  hovering: boolean,
  onBody: boolean,
): { hovering: boolean; rising: boolean } {
  if (gesturing) return { hovering, rising: false };
  if (onBody !== hovering) return { hovering: onBody, rising: onBody };
  return { hovering, rising: false };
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

export function offsetFor(row: number, col: number, cellW = 192, cellH = 208): string {
  return `${axisOffset(col * cellW)} ${axisOffset(row * cellH)}`;
}

export interface Pet {
  anims: AnimationDef[];
  sheet: string;
}

// pet.json 的 skins 映射条目（v1.2 多皮肤）。所有皮肤共用同一网格规格，
// 只有 spritesheet 图不同。
export interface SkinDef {
  spritesheetPath: string;
  displayName: string;
}

// 皮肤解析（纯函数，v1.2）：skins[petSkin] → skins.default → 根
// spritesheetPath 三级回退。petSkin 不在 skins 集（手改 settings.json / 皮肤
// 被删）或为空 → 回 default；连 skins 映射都没有（旧版单皮肤）→ 回根路径。
export function resolveSheetPath(
  skins: Record<string, SkinDef> | undefined,
  rootPath: string | undefined,
  petSkin: string | undefined,
): string {
  const fromSkin = petSkin ? skins?.[petSkin]?.spritesheetPath : undefined;
  if (fromSkin) return fromSkin;
  const fromDefault = skins?.default?.spritesheetPath;
  if (fromDefault) return fromDefault;
  return rootPath ?? "spritesheet.png";
}

export async function loadPet(baseUrl: string, petSkin?: string): Promise<Pet> {
  const res = await fetch(`${baseUrl}/pet.json`);
  if (!res.ok) {
    throw new Error(`Failed to load pet.json from ${baseUrl}: ${res.status}`);
  }
  const json = await res.json();
  // 清单里的 fps 换成逐帧时长（任务 2 挪进 pet-manifest 的 normalizeAnims）
  type JsonAnim = Omit<AnimationDef, "frameMs"> & { fps: number };
  const anims: AnimationDef[] = (json.animations as JsonAnim[]).map(({ fps, ...a }) => ({
    ...a,
    frameMs: Array(a.frames).fill(1000 / fps),
  }));
  return {
    anims,
    sheet: `${baseUrl}/${resolveSheetPath(json.skins, json.spritesheetPath, petSkin)}`,
  };
}
