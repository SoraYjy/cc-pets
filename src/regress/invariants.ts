// 回归检查器（spec.md §1.3 的不变量，L1 / L2 共用）：输入纯数据，输出被
// 违反的不变量列表，每条形如「ID: 说明」。零 import、零 DOM——既给 L1
// 扫描（直接喂 placement / drag 的输出）用，也给 L2 页面夹具（喂采集器取
// 回的纯数据）用。容差 0.5px：逻辑像素经物理像素取整回来的抖动。
//
// 每个检查器在 invariants.test.ts 里配正例与至少一枚反例（R8）。

export interface Rect {
  l: number;
  t: number;
  r: number;
  b: number;
}

export interface CardBox extends Rect {
  z: number;
}

const EPS = 0.5;

function inside(inner: Rect, outer: Rect): boolean {
  return (
    inner.l >= outer.l - EPS &&
    inner.t >= outer.t - EPS &&
    inner.r <= outer.r + EPS &&
    inner.b <= outer.b + EPS
  );
}

// C1：可见卡数 = min(应展示条目数, 可容纳数)。capacity 传 Infinity 表示无上限。
export function cardCountViolations(
  visible: number,
  entries: number,
  capacity: number,
): string[] {
  const expected = Math.min(entries, capacity);
  return visible === expected
    ? []
    : [`C1: visible ${visible}, expected min(entries ${entries}, capacity ${capacity}) = ${expected}`];
}

// C2：每张可见卡完整在视口内；给了 expectedWidth 时卡宽必须等于它。
export function cardsInsideViewport(
  cards: CardBox[],
  viewport: Rect,
  expectedWidth?: number,
): string[] {
  const out: string[] = [];
  cards.forEach((c, i) => {
    if (!inside(c, viewport)) {
      const over = [
        c.l < viewport.l - EPS ? `left=${c.l}` : "",
        c.t < viewport.t - EPS ? `top=${c.t}` : "",
        c.r > viewport.r + EPS ? `right=${c.r}` : "",
        c.b > viewport.b + EPS ? `bottom=${c.b}` : "",
      ].filter(Boolean).join(" ");
      out.push(`C2: card ${i} ${over} outside viewport ${viewport.r}x${viewport.b}`);
    }
    if (expectedWidth !== undefined && Math.abs(c.r - c.l - expectedWidth) > EPS) {
      out.push(`C2: card ${i} width=${round(c.r - c.l)}, expected ${expectedWidth}`);
    }
  });
  return out;
}

// C3：牌堆自前向后 z 严格递减（最新在最上）。
export function deckOrderViolations(cards: CardBox[]): string[] {
  const out: string[] = [];
  for (let i = 1; i < cards.length; i++) {
    if (!(cards[i].z < cards[i - 1].z)) {
      out.push(`C3: card ${i} z=${cards[i].z} not below card ${i - 1} z=${cards[i - 1].z}`);
    }
  }
  return out;
}

// C4 / C5：计数只在收起态显示。countDisplay 是 #task-count 的 computed display。
export function countVisibilityViolations(
  collapsed: boolean,
  countDisplay: string,
): string[] {
  if (collapsed && countDisplay === "none") {
    return ["C4: count hidden while collapsed"];
  }
  if (!collapsed && countDisplay !== "none") {
    return [`C5: count visible (${countDisplay}) while expanded`];
  }
  return [];
}

// C8：窗高。展开 = 牌堆高 + 圆钮块（56 = 间距 10 + 圆钮 24 + 上下外边距
// 16 + 6）；收起 = 圆钮块。页面用 Math.ceil 取整，容差 1px。
export function windowHeightViolations(
  collapsed: boolean,
  viewportH: number,
  deckH: number,
  toggleBlock = 56,
): string[] {
  const expected = collapsed ? toggleBlock : deckH + toggleBlock;
  return Math.abs(viewportH - expected) <= 1
    ? []
    : [`C8: viewport ${viewportH}, expected ${collapsed ? "collapsed" : "deck + toggle"} ${expected}`];
}

// W3（页面级）：圆钮完整在视口内，且中心落在牌堆的水平投影范围内。
export function togglePlacementViolations(
  toggle: Rect,
  viewport: Rect,
  deckL: number,
  deckR: number,
): string[] {
  const out: string[] = [];
  if (!inside(toggle, viewport)) {
    out.push(`W3: toggle [${toggle.l}, ${toggle.r}] outside viewport [${viewport.l}, ${viewport.r}]`);
  }
  const cx = (toggle.l + toggle.r) / 2;
  if (cx < deckL || cx > deckR) {
    out.push(`W3: toggle center ${round(cx)} outside deck footprint [${deckL}, ${deckR}]`);
  }
  return out;
}

export interface PlacementLike {
  x?: number;
  y?: number;
  availH?: number;
  toggleShiftX?: number;
}

export interface PlacementCtx {
  /** 完整显示器矩形 */
  mon: Rect;
  workAreaTop: number;
  width: number;
  height: number;
  /** 助手头顶中心的屏幕 x */
  headCenterX: number;
  headTop: number;
  gap: number;
}

// W1 / W2 / W3（窗口级）：喂 computePlacement 的输出。
// 分支判定与 placement.ts 用同一条件：headTop − gap > 显示器顶 → 正上分支。
// 正上分支：底边钉在 headTop − gap（W2），圆钮中心 = 头顶中心（W3）。
// 侧翻分支：窗完整在显示器内（W2）；窗不在头顶，圆钮偏移无意义，不查 W3。
export function placementViolations(p: PlacementLike, ctx: PlacementCtx): string[] {
  if (p.x === undefined || p.y === undefined) {
    return ["W1: no placement (probe failed)"];
  }
  const out: string[] = [];
  if (p.x < ctx.mon.l - EPS || p.x + ctx.width > ctx.mon.r + EPS) {
    out.push(
      `W1: card window [${p.x}, ${p.x + ctx.width}] crosses monitor [${ctx.mon.l}, ${ctx.mon.r}]`,
    );
  }
  const above = ctx.headTop - ctx.gap > ctx.mon.t;
  if (above) {
    const bottom = p.y + ctx.height;
    if (Math.abs(bottom - (ctx.headTop - ctx.gap)) > 1) {
      out.push(`W2: bottom edge ${bottom}, expected head line ${ctx.headTop - ctx.gap}`);
    }
    const cx = p.x + ctx.width / 2 + (p.toggleShiftX ?? 0);
    if (Math.abs(cx - ctx.headCenterX) > 1) {
      out.push(`W3: toggle center ${round(cx)}, head center ${ctx.headCenterX}`);
    }
  } else if (
    p.y < ctx.workAreaTop - EPS ||
    p.y + ctx.height > ctx.mon.b + EPS
  ) {
    out.push(
      `W2: side-branch window [${p.y}, ${p.y + ctx.height}] outside work area [${ctx.workAreaTop}, ${ctx.mon.b}]`,
    );
  }
  return out;
}

// W5：精灵矩形完整落在 bounds（工作区）内。左右与底部各留 edgeGap；顶部
// 以头顶不过工作区顶线为界（产品是贴线即停，不留间隙——spec W5 原文
// 「头顶不过菜单栏下缘」）。
export function dragViolations(sprite: Rect, bounds: Rect, edgeGap: number): string[] {
  const out: string[] = [];
  if (sprite.l < bounds.l + edgeGap - EPS) {
    out.push(`W5: sprite left ${round(sprite.l)} inside the ${edgeGap}px gap`);
  }
  if (sprite.r > bounds.r - edgeGap + EPS) {
    out.push(`W5: sprite right ${round(sprite.r)} inside the ${edgeGap}px gap`);
  }
  if (sprite.t < bounds.t - EPS) {
    out.push(`W5: sprite top ${round(sprite.t)} above the work-area top ${bounds.t}`);
  }
  if (sprite.b > bounds.b - edgeGap + EPS) {
    out.push(`W5: sprite bottom ${round(sprite.b)} below the work-area bottom ${bounds.b - edgeGap}`);
  }
  return out;
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}
