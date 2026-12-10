import { describe, expect, it } from "vitest";

import {
  cardCountViolations,
  cardsInsideViewport,
  countVisibilityViolations,
  deckOrderViolations,
  dragViolations,
  placementViolations,
  togglePlacementViolations,
  windowHeightViolations,
  type CardBox,
} from "./invariants";

// 检查器的正例与反例（spec.md §1.1 R8：每个检查器至少一枚反例钉）。
// 只测正例的检查器可能恒返回空——那是空转通过，比没有检查器更糟。
// ids() 取每条违规信息的不变量 ID（冒号前），断言「恰好违反了哪几条」。
const ids = (violations: string[]): string[] => [
  ...new Set(violations.map((m) => m.split(":")[0])),
];
const VP = { l: 0, t: 0, r: 300, b: 120 };
const card = (l: number, t: number, z: number): CardBox => ({
  l, t, z, r: l + 268, b: t + 52,
});

describe("cardCountViolations", () => {
  it("card count equals min(entries, capacity)", () => {
    expect(cardCountViolations(5, 5, Number.POSITIVE_INFINITY)).toEqual([]);
    expect(cardCountViolations(3, 5, 3)).toEqual([]);
  });
  it("fewer cards than entries while capacity allows", () => {
    expect(ids(cardCountViolations(2, 5, Number.POSITIVE_INFINITY))).toEqual(["C1"]);
  });
  it("more cards than entries", () => {
    expect(ids(cardCountViolations(3, 2, Number.POSITIVE_INFINITY))).toEqual(["C1"]);
  });
});

describe("cardsInsideViewport", () => {
  it("cards inside viewport", () => {
    expect(cardsInsideViewport([card(16, 36, 2), card(23, 44, 1)], VP, 268)).toEqual([]);
  });
  it("a card crossing the right edge", () => {
    expect(ids(cardsInsideViewport([card(40, 36, 1)], VP, 268))).toEqual(["C2"]);
  });
  it("a card with unexpected width", () => {
    const narrow = { ...card(16, 36, 1), r: 16 + 250 };
    expect(ids(cardsInsideViewport([narrow], VP, 268))).toEqual(["C2"]);
  });
});

describe("deckOrderViolations", () => {
  it("deck z strictly decreasing front to back", () => {
    expect(deckOrderViolations([card(16, 36, 3), card(23, 44, 2), card(30, 52, 1)])).toEqual([]);
  });
  it("two cards sharing a z", () => {
    expect(ids(deckOrderViolations([card(16, 36, 2), card(23, 44, 2)]))).toEqual(["C3"]);
  });
});

describe("countVisibilityViolations", () => {
  it("count shown only when collapsed", () => {
    expect(countVisibilityViolations(false, "none")).toEqual([]);
    expect(countVisibilityViolations(true, "block")).toEqual([]);
  });
  it("count visible while expanded", () => {
    expect(ids(countVisibilityViolations(false, "block"))).toEqual(["C5"]);
  });
  it("count hidden while collapsed", () => {
    expect(ids(countVisibilityViolations(true, "none"))).toEqual(["C4"]);
  });
});

describe("windowHeightViolations", () => {
  it("expanded window height = deck + toggle block", () => {
    expect(windowHeightViolations(false, 120, 64)).toEqual([]);
  });
  it("expanded window height off by two", () => {
    expect(ids(windowHeightViolations(false, 118, 64))).toEqual(["C8"]);
  });
  it("collapsed window height = toggle block", () => {
    expect(windowHeightViolations(true, 56, 0)).toEqual([]);
    expect(ids(windowHeightViolations(true, 120, 0))).toEqual(["C8"]);
  });
});

describe("togglePlacementViolations", () => {
  const DECK = { l: 16, r: 284 };
  it("toggle inside viewport and under the deck", () => {
    expect(togglePlacementViolations({ l: 214, t: 86, r: 238, b: 110 }, VP, DECK.l, DECK.r)).toEqual([]);
  });
  it("toggle poking out of the viewport", () => {
    expect(ids(togglePlacementViolations({ l: 290, t: 86, r: 314, b: 110 }, VP, DECK.l, DECK.r))).toEqual(["W3"]);
  });
  it("toggle beside the deck footprint", () => {
    expect(ids(togglePlacementViolations({ l: 276, t: 86, r: 300, b: 110 }, VP, DECK.l, DECK.r))).toEqual(["W3"]);
  });
});

describe("placementViolations", () => {
  // 助手贴右缘的真实几何：窗 x = 1428（右缘贴屏）、头顶中心 1636、偏移 58
  const ctx = {
    mon: { l: 0, t: 0, r: 1728, b: 1117 },
    workAreaTop: 38,
    width: 300,
    height: 128,
    headCenterX: 1636,
    headTop: 102,
    gap: -22,
  };
  it("card window inside monitor, bottom pinned, toggle on the head", () => {
    expect(placementViolations({ x: 1428, y: -4, toggleShiftX: 58 }, ctx)).toEqual([]);
  });
  it("card window over the right edge", () => {
    expect(
      placementViolations({ x: 1694, y: -4, toggleShiftX: 0 }, ctx).some((m) => m.startsWith("W1")),
    ).toBe(true);
  });
  it("toggle center three pixels off the head", () => {
    expect(ids(placementViolations({ x: 1428, y: -4, toggleShiftX: 61 }, ctx))).toEqual(["W3"]);
  });
  it("above-branch bottom edge pushed down", () => {
    expect(ids(placementViolations({ x: 1428, y: 0, toggleShiftX: 58 }, ctx))).toEqual(["W2"]);
  });
  it("side-branch window fully inside the monitor", () => {
    // 头顶 −25：头顶空间为零 → 侧翻分支（窗在助手侧旁，无圆钮偏移）
    const side = { ...ctx, headTop: -25 };
    expect(placementViolations({ x: 336, y: 38 }, side)).toEqual([]);
  });
  it("side-branch window above the work area", () => {
    const side = { ...ctx, headTop: -25 };
    expect(ids(placementViolations({ x: 336, y: 10 }, side))).toEqual(["W2"]);
  });
});

describe("dragViolations", () => {
  const BOUNDS = { l: 0, t: 38, r: 1728, b: 1117 };
  it("sprite inside bounds with the edge gap", () => {
    expect(dragViolations({ l: 12, t: 100, r: 180, b: 1105 }, BOUNDS, 12)).toEqual([]);
  });
  it("sprite touching the right edge", () => {
    expect(ids(dragViolations({ l: 1570, t: 100, r: 1728, b: 1105 }, BOUNDS, 12))).toEqual(["W5"]);
  });
  it("sprite crossing the left edge", () => {
    expect(ids(dragViolations({ l: 4, t: 100, r: 172, b: 1105 }, BOUNDS, 12))).toEqual(["W5"]);
  });
  it("sprite poking above the work-area top", () => {
    expect(ids(dragViolations({ l: 12, t: 20, r: 180, b: 1105 }, BOUNDS, 12))).toEqual(["W5"]);
  });
  it("sprite below the bottom edge", () => {
    expect(ids(dragViolations({ l: 12, t: 100, r: 180, b: 1200 }, BOUNDS, 12))).toEqual(["W5"]);
  });
});
