import { describe, expect, it } from "vitest";

import { computePlacement } from "../placement";
import { PET_WIN_W, headTopOf } from "../pet-layout";
import { placementViolations, type PlacementCtx, type Rect } from "./invariants";
import {
  CARD,
  HEAD_GAPS,
  MONITORS,
  ZOOMS,
  type MonitorCase,
  reachablePetX,
  reachablePetYTop,
} from "./sweep";

// L1 放置扫描（回归机制第 1 步，Task 5）：对「助手能到达的每一个位置 ×
// 每一档缩放 × 三种显示器配置」跑 computePlacement，断言 spec.md §1.3 的
// W1（卡片窗横向完整在屏内）、W2（底边钉头线）、W3（圆钮中心 = 头顶中心）。
// 与金测的分工：金测钉几个点，扫描保证可达空间里没有漏网的角。

const Y_STEP = 16;

function xsAcross(xLo: number, xHi: number): number[] {
  const xs: number[] = [];
  for (let i = 0; ; i++) {
    const x = xLo + i;
    if (x > xHi) {
      xs.push(xHi);
      break;
    }
    xs.push(x);
  }
  return xs;
}

// 从 from 递减到 to（含两端）
function downFrom(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  for (let v = from; v > to; v -= step) out.push(v);
  out.push(to);
  return out;
}

/** 生产口径下头顶（格顶）的可达最低值：真实头顶贴在钳制线上 */
function lowestHeadTop(m: MonitorCase, zoom: number, headGap: number): number {
  return m.workAreaTop - headGap * zoom;
}

// 助手窗口能到达的每一个 (x, headTop)。headTop 是精灵**格顶**的屏幕 y，
// 即 computePlacement 实际收到的那个值（main.ts 的 headTopOf）。
//
// 纵向按 splitVerticalTarget 的真实语义建模：
//   • 窗口顶在屏内时（winY > 0），精灵未滑动，头顶 = 自然位置；
//   • 窗口顶贴着屏顶（winY = 0）后继续上拖，精灵在窗内上滑，头顶从自然位置
//     一路降到「真实头顶贴线」。钳制线是给真实头顶的，所以格顶的最低值是
//     workAreaTop − gap × zoom——可以低于菜单栏下缘，放大时甚至为负。
//     此前这里按「头顶不低于菜单栏下缘」建模，与生产口径不符，导致扫描从
//     未进入侧翻分支（整轮评审 Important 3）。
function* petPositions(m: MonitorCase, zoom: number): Generator<{ x: number; headTop: number }> {
  const { xLo, xHi } = reachablePetX(m.workArea, zoom);
  const yBot = reachablePetYTop(m.workArea, zoom);
  const xs = xsAcross(xLo, xHi);
  const natural = headTopOf(0, zoom, 0);
  for (const headGap of HEAD_GAPS) {
    for (const headTop of downFrom(natural, lowestHeadTop(m, zoom, headGap), Y_STEP)) {
      for (const x of xs) yield { x, headTop };
    }
  }
  for (let y = Y_STEP; y <= yBot; y += Y_STEP) {
    const headTop = headTopOf(y, zoom, 0);
    for (const x of xs) yield { x, headTop };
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

  it("the sweep actually reaches every edge, the pinned top, and the side branch", () => {
    // 反例钉（防空转）：每个显示器的左右极限、贴顶最低点、贴底都必须被扫到；
    // 放大到 1.5 倍贴顶时真实头顶贴线，格顶在显示器顶之上——产品在这时走
    // 侧翻分支，扫描必须真的进得去（此前从未进入，侧翻的 W2 是死代码）。
    for (const m of MONITORS) {
      for (const zoom of ZOOMS) {
        const { xLo, xHi } = reachablePetX(m.workArea, zoom);
        const yBot = reachablePetYTop(m.workArea, zoom);
        const headBot = headTopOf(yBot, zoom, 0);
        const lowest = HEAD_GAPS.map((gap) => lowestHeadTop(m, zoom, gap));
        let sawLo = false;
        let sawHi = false;
        let sawBottom = false;
        const seenLowest = new Set<number>();
        let sidePoints = 0;
        for (const pos of petPositions(m, zoom)) {
          sawLo ||= Math.abs(pos.x - xLo) < 1e-9;
          sawHi ||= Math.abs(pos.x - xHi) < 1e-9;
          sawBottom ||= pos.headTop === headBot;
          lowest.forEach((h, i) => {
            if (pos.headTop === h) seenLowest.add(i);
          });
          if (pos.headTop - CARD.gap <= m.mon.y) sidePoints++;
        }
        expect({ sawLo, sawHi, sawBottom }, `${m.name} zoom=${zoom}`).toEqual({
          sawLo: true,
          sawHi: true,
          sawBottom: true,
        });
        expect(seenLowest.size, `${m.name} zoom=${zoom} 贴顶最低点`).toBe(HEAD_GAPS.length);
        if (zoom === 1.5) {
          expect(sidePoints, `${m.name} zoom=1.5 应进入侧翻分支`).toBeGreaterThan(0);
        }
      }
    }
  }, 30_000);
});
