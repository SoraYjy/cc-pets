import { describe, expect, it } from "vitest";

import { computePlacement } from "../placement";
import { PET_WIN_W, headTopOf } from "../pet-layout";
import { placementViolations, type PlacementCtx, type Rect } from "./invariants";
import { CARD, MONITORS, ZOOMS, type MonitorCase, reachablePetX, reachablePetYTop } from "./sweep";

// L1 放置扫描（回归机制第 1 步，Task 5）：对「助手能到达的每一个位置 ×
// 每一档缩放 × 三种显示器配置」跑 computePlacement，断言 spec.md §1.3 的
// W1（卡片窗横向完整在屏内）、W2（底边钉头线）、W3（圆钮中心 = 头顶中心）。
// 与金测的分工：金测钉几个点，扫描保证可达空间里没有漏网的角。

const Y_STEP = 16;

function* petPositions(m: MonitorCase, zoom: number): Generator<{ x: number; headTop: number }> {
  const { xLo, xHi } = reachablePetX(m.workArea, zoom);
  const yBot = reachablePetYTop(m.workArea, zoom);
  const xs: number[] = [];
  for (let i = 0; ; i++) {
    const x = xLo + i;
    if (x > xHi) {
      xs.push(xHi);
      break;
    }
    xs.push(x);
  }
  for (let y = 0; y <= yBot; y += Y_STEP) {
    const natural = headTopOf(y, zoom, 0);
    // 头顶的可达位置（splitVerticalTarget 的钳制语义）：
    //   • 自然位置在钳制线之上（放大且贴顶）→ 精灵在窗内下滑，头顶钉在线上；
    //   • 窗口顶被 AppKit 钳在屏顶（y = 0）后继续上拖 → 精灵在窗内上滑，
    //     头顶从自然位置一路降到钳制线，这段中间位置也都可达；
    //   • 其余 → 头顶就是自然位置。
    const heads =
      natural < m.workAreaTop
        ? [m.workAreaTop]
        : y === 0
          ? Array.from({ length: Math.ceil((natural - m.workAreaTop) / Y_STEP) + 1 }, (_, i) =>
              Math.max(m.workAreaTop, natural - i * Y_STEP),
            )
          : [natural];
    for (const headTop of heads) {
      for (const x of xs) yield { x, headTop };
    }
  }
  // 步进可能越过下端点：补上贴底那一行
  const headBot = headTopOf(yBot, zoom, 0);
  for (const x of xs) yield { x, headTop: headBot };
}

const toRect = (r: { x: number; y: number; width: number; height: number }): Rect => ({
  l: r.x,
  t: r.y,
  r: r.x + r.width,
  b: r.y + r.height,
});

describe("L1 placement sweep", () => {
  it("W1 W2 W3 hold across the whole reachable pet range", () => {
    const violations: string[] = [];
    let points = 0;
    for (const m of MONITORS) {
      for (const zoom of ZOOMS) {
        const mon = { x: m.mon.x, y: m.mon.y, w: m.mon.width, h: m.mon.height, workAreaTop: m.workAreaTop };
        const monRect = toRect(m.mon);
        for (const pos of petPositions(m, zoom)) {
          points++;
          const p = computePlacement({
            mon,
            pet: { x: pos.x, y: 0, w: PET_WIN_W },
            headTop: pos.headTop,
            width: CARD.width,
            height: CARD.height,
            gap: CARD.gap,
            pinBottom: true,
          });
          const ctx: PlacementCtx = {
            mon: monRect,
            workAreaTop: m.workAreaTop,
            width: CARD.width,
            height: CARD.height,
            headCenterX: pos.x + PET_WIN_W / 2,
            headTop: pos.headTop,
            gap: CARD.gap,
          };
          const found = placementViolations(p, ctx);
          if (found.length > 0 && violations.length < 20) {
            violations.push(`${m.name} zoom=${zoom} x=${pos.x.toFixed(1)} head=${pos.headTop.toFixed(1)} → ${found.join("; ")}`);
          }
        }
      }
    }
    // 扫描范围意外为空时，上面的断言会空转通过——用点数兜底
    expect(points).toBeGreaterThan(10_000);
    expect(violations).toEqual([]);
  }, 30_000);

  it("the sweep actually reaches every edge of every monitor", () => {
    // 反例钉（防空转）：每个显示器的左右极限、贴顶、贴底都必须被上面的扫描覆盖到
    for (const m of MONITORS) {
      for (const zoom of ZOOMS) {
        const { xLo, xHi } = reachablePetX(m.workArea, zoom);
        let sawLo = false;
        let sawHi = false;
        let sawTop = false;
        let sawBottom = false;
        const yBot = reachablePetYTop(m.workArea, zoom);
        const headBot = headTopOf(yBot, zoom, 0);
        for (const pos of petPositions(m, zoom)) {
          sawLo ||= Math.abs(pos.x - xLo) < 1e-9;
          sawHi ||= Math.abs(pos.x - xHi) < 1e-9;
          sawTop ||= pos.headTop === m.workAreaTop;
          sawBottom ||= pos.headTop === headBot;
        }
        expect({ sawLo, sawHi, sawTop, sawBottom }, `${m.name} zoom=${zoom}`).toEqual({
          sawLo: true,
          sawHi: true,
          sawTop: true,
          sawBottom: true,
        });
      }
    }
  }, 30_000);
});
