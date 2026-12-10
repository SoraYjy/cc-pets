import { describe, expect, it } from "vitest";

import {
  clampDrag,
  dragWinBottomLimit,
  splitVerticalTarget,
  type MonitorBounds,
} from "../drag";
import { CELL_W, PET_WIN_H, PET_WIN_W, headTopOf, spriteHeightOf, spriteMarginX } from "../pet-layout";
import { dragViolations, type Rect } from "./invariants";
import {
  DRAG_MARGIN,
  EDGE_GAP,
  MONITORS,
  ZOOMS,
  range,
  reachablePetX,
  type MonitorCase,
} from "./sweep";

// L1 拖拽钳制扫描（回归机制第 1 步，Task 5/6）：对可达的每一个位置 × 每一档
// 缩放 × 三种显示器配置，断言 spec.md §1.3 的 W5（助手精灵完整在屏内）。
// 扫描按逻辑 px（sf = 1）。
//
// 扫的必须是**产品路径的组合**：横向取 clampDrag 的 x，纵向取
// splitVerticalTarget 的 winY / shift。只扫 clampDrag 曾让我误判——它的纵向
// 结果在产品里根本没被使用，底部那条「48px」限制是死代码。

const toRect = (b: MonitorBounds): Rect => ({
  l: b.x,
  t: b.y,
  r: b.x + b.width,
  b: b.y + b.height,
});

function clampX(m: MonitorCase, x: number, zoom: number): number {
  return clampDrag(
    { x, y: 0 },
    PET_WIN_W,
    PET_WIN_H,
    m.workArea,
    DRAG_MARGIN,
    Number.NEGATIVE_INFINITY,
    spriteMarginX(zoom),
    EDGE_GAP,
  ).x;
}

describe("L1 drag clamp sweep", () => {
  it("W5 sprite stays inside horizontally with the edge gap", () => {
    const violations: string[] = [];
    let points = 0;
    for (const m of MONITORS) {
      for (const zoom of ZOOMS) {
        const { xLo, xHi } = reachablePetX(m.workArea, zoom);
        const margin = spriteMarginX(zoom);
        for (const x of [...range(xLo, xHi, 1), -1e9, 1e9]) {
          points++;
          const clamped = clampX(m, x, zoom);
          const found = dragViolations(
            { l: clamped + margin, r: clamped + margin + CELL_W * zoom, t: 0, b: 1 },
            toRect(m.workArea),
            EDGE_GAP,
          ).filter((v) => /W5: sprite (left|right)/.test(v));
          if (found.length > 0 && violations.length < 20) {
            violations.push(`${m.name} zoom=${zoom} x=${x} → ${found.join("; ")}`);
          }
        }
      }
    }
    expect(points).toBeGreaterThan(10_000);
    expect(violations).toEqual([]);
  }, 30_000);

  it("W5 sprite stays on screen along the whole vertical drag path", () => {
    const failures: string[] = [];
    let points = 0;
    for (const m of MONITORS) {
      for (const zoom of ZOOMS) {
        const k = headTopOf(0, zoom, 0); // 头顶在窗口内的偏移（shift = 0 时）
        const line = m.workArea.y;
        const winBot = dragWinBottomLimit(m.workArea, PET_WIN_H, EDGE_GAP);
        const spriteH = spriteHeightOf(zoom);
        const margin = spriteMarginX(zoom);
        // 两种抓取起点：屏中自然位；贴顶位（精灵已在窗内上滑，头顶钉在线上）
        const midY = m.workArea.y + Math.round(m.workArea.height / 3);
        const grabs = [
          { name: "mid", win0Y: midY, head0: midY + k, cursor0Y: midY + 60 },
          { name: "top-pinned", win0Y: 0, head0: line, cursor0Y: line - 40 },
        ];
        for (const g of grabs) {
          for (const dy of range(-5000, 5000, 13)) {
            points++;
            const r = splitVerticalTarget(g.cursor0Y + dy, g.cursor0Y, g.win0Y, 1, k, g.head0, line, winBot);
            const head = r.winY + k + r.shift;
            const sprite: Rect = { l: margin, r: margin + CELL_W * zoom, t: head, b: head + spriteH };
            // 本枚只看上下两边（横向由上一枚负责）：精灵的 x 在这里是随意摆的
            const found = dragViolations(sprite, toRect(m.workArea), EDGE_GAP).filter(
              (v) => /W5: sprite (top|bottom)/.test(v),
            );
            if ((found.length > 0 || r.winY < -1e-9) && failures.length < 20) {
              failures.push(
                `${m.name} zoom=${zoom} from ${g.name} dy=${dy} winY=${r.winY.toFixed(1)} shift=${r.shift.toFixed(1)} → ${found.join("; ") || "winY < 0"}`,
              );
            }
          }
        }
      }
    }
    expect(points).toBeGreaterThan(10_000);
    expect(failures).toEqual([]);
  }, 30_000);

  it("dragging hard to the bottom leaves the sprite resting just above the limit", () => {
    for (const m of MONITORS) {
      for (const zoom of ZOOMS) {
        const k = headTopOf(0, zoom, 0);
        const line = m.workArea.y;
        const winBot = dragWinBottomLimit(m.workArea, PET_WIN_H, EDGE_GAP);
        // 从贴顶位一路拖到底：窗口停在下限，精灵归位，脚离工作区下缘 12px
        const r = splitVerticalTarget(1e6, line - 40, 0, 1, k, line, line, winBot);
        expect(r.winY, `${m.name} zoom=${zoom}`).toBeCloseTo(winBot, 6);
        expect(r.shift, `${m.name} zoom=${zoom}`).toBeCloseTo(0, 6);
        const feet = r.winY + k + r.shift + spriteHeightOf(zoom);
        expect(feet, `${m.name} zoom=${zoom}`).toBeCloseTo(m.workArea.y + m.workArea.height - EDGE_GAP, 6);
      }
    }
  });
});
