import { describe, expect, it } from "vitest";

import { clampDrag, splitVerticalTarget, type MonitorBounds } from "../drag";
import { CELL_W, PET_WIN_H, PET_WIN_W, headTopOf, spriteHeightOf, spriteMarginX } from "../pet-layout";
import { dragViolations, type Rect } from "./invariants";
import {
  DRAG_MARGIN,
  EDGE_GAP,
  MONITORS,
  ZOOMS,
  reachablePetX,
  reachablePetYTop,
  range,
  type MonitorCase,
} from "./sweep";

// L1 拖拽钳制扫描（回归机制第 1 步，Task 5）：对可达的每一个横向位置 ×
// 每一档缩放 × 三种显示器配置，断言 spec.md §1.3 的 W5（助手精灵完整在屏内）。
// 扫描按逻辑 px（sf = 1）。上界由 splitVerticalTarget 单独扫（头顶钳制线）。

const toRect = (b: MonitorBounds): Rect => ({
  l: b.x,
  t: b.y,
  r: b.x + b.width,
  b: b.y + b.height,
});

// 窗口左上角在 (x, y) 时精灵在屏幕上的矩形：水平居中、底部对齐窗口底
function spriteAt(x: number, y: number, zoom: number): Rect {
  const l = x + spriteMarginX(zoom);
  const r = l + CELL_W * zoom;
  const b = y + PET_WIN_H;
  return { l, r, b, t: b - spriteHeightOf(zoom) };
}

function clampedSprite(m: MonitorCase, x: number, y: number, zoom: number): Rect {
  const pos = clampDrag(
    { x, y },
    PET_WIN_W,
    PET_WIN_H,
    m.workArea,
    DRAG_MARGIN,
    Number.NEGATIVE_INFINITY,
    spriteMarginX(zoom),
    EDGE_GAP,
  );
  return spriteAt(pos.x, pos.y, zoom);
}

describe("L1 drag clamp sweep", () => {
  it("W5 sprite stays inside horizontally with the edge gap", () => {
    const violations: string[] = [];
    let points = 0;
    for (const m of MONITORS) {
      for (const zoom of ZOOMS) {
        const { xLo, xHi } = reachablePetX(m.workArea, zoom);
        // 纵向取屏中，避开底部（底部另有一枚单独的用例）
        const yMid = m.workArea.y + Math.round(m.workArea.height / 3);
        for (const x of range(xLo, xHi, 1)) {
          points++;
          const found = dragViolations(clampedSprite(m, x, yMid, zoom), toRect(m.workArea), EDGE_GAP);
          if (found.length > 0 && violations.length < 20) {
            violations.push(`${m.name} zoom=${zoom} x=${x.toFixed(1)} → ${found.join("; ")}`);
          }
        }
        // 两端各再狠拖一次：超出范围很多，确认钳制确实咬得住
        for (const x of [-1e9, 1e9]) {
          points++;
          const found = dragViolations(clampedSprite(m, x, yMid, zoom), toRect(m.workArea), EDGE_GAP);
          if (found.length > 0 && violations.length < 20) {
            violations.push(`${m.name} zoom=${zoom} x=${x} → ${found.join("; ")}`);
          }
        }
      }
    }
    expect(points).toBeGreaterThan(10_000);
    expect(violations).toEqual([]);
  }, 30_000);

  it("W5 head never crosses the work-area top line", () => {
    const failures: string[] = [];
    for (const m of MONITORS) {
      for (const zoom of ZOOMS) {
        // 抓取瞬间：窗口顶 500，精灵未滑动
        const k = headTopOf(0, zoom, 0); // 头顶在窗口内的偏移
        const win0Y = 500;
        const cursor0Y = 1000;
        const line = m.workArea.y;
        for (const dy of range(-2000, 2000, 7)) {
          const r = splitVerticalTarget(cursor0Y + dy, cursor0Y, win0Y, 1, k, win0Y + k, line);
          const head = r.winY + k + r.shift;
          if (head < line - 1e-6 || r.winY < -1e-6) {
            failures.push(`${m.name} zoom=${zoom} dy=${dy} winY=${r.winY} shift=${r.shift} head=${head}`);
          }
        }
      }
    }
    expect(failures.slice(0, 20)).toEqual([]);
  }, 30_000);

  // 已知 bug（spec.md §1.3 W5 底边，Task 6 修复，Sora 已批准）：底部钳制沿用
  // 「窗口至少留 48px」的旧口径，而精灵贴在窗口底部——贴底时精灵整只在屏外。
  it.fails("W5 sprite stays above the bottom edge", () => {
    const violations: string[] = [];
    for (const m of MONITORS) {
      for (const zoom of ZOOMS) {
        const yBot = reachablePetYTop(m.workArea, zoom);
        const sprite = clampedSprite(m, 0, 1e9, zoom);
        violations.push(
          ...dragViolations(sprite, toRect(m.workArea), EDGE_GAP).map(
            (v) => `${m.name} zoom=${zoom} yBot=${yBot} → ${v}`,
          ),
        );
      }
    }
    expect(violations).toEqual([]);
  }, 30_000);
});
