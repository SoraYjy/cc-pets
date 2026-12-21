// decidePetAnim 金测（形象动作 v2 → 2026-12 形象格式对齐 Codex Pets）：裁决顺序即
// 规则——到期微动 > base 归位 > 不动。事件动画（done / wave / failed）的
// 「在播的不被打断」由 shouldPlayEvent 单独判。随机数不入函数（microChoice /
// nextDelayMs 都是调用方入参），这里全部确定性断言。
import { describe, expect, it } from "vitest";

import {
  baseAnimOf,
  decidePetAnim,
  EVENT_ANIMS,
  MICRO_MAX_MS,
  MICRO_MIN_MS,
  shouldPlayEvent,
} from "./pet-anim";

const NOW = 1_000_000;
const DELAY = 12_345;
const EXPECTED_NEXT = NOW + DELAY; // 1_012_345

interface Overrides {
  busy?: boolean;
  currentAnim?: string;
  currentIsOneShot?: boolean;
  microChoice?: string | null;
  microDue?: boolean;
  hidden?: boolean;
}

function inputs(o: Overrides = {}) {
  return {
    busy: o.busy ?? false,
    currentAnim: o.currentAnim ?? "idle",
    currentIsOneShot: o.currentIsOneShot ?? false,
    // null 是有意义的入参（没有微动条目的形象），不能用 ?? 兜底
    microChoice: o.microChoice === undefined ? "blink" : o.microChoice,
    microDue: o.microDue ?? false,
    hidden: o.hidden ?? false,
    nextDelayMs: DELAY,
  };
}

describe("pet anim constants", () => {
  it("micro window is 8-20s", () => {
    expect(MICRO_MIN_MS).toBe(8_000);
    expect(MICRO_MAX_MS).toBe(20_000);
  });

  it("event anims are done, wave and failed", () => {
    expect([...EVENT_ANIMS].sort()).toEqual(["done", "failed", "wave"]);
  });
});

describe("shouldPlayEvent", () => {
  it("an event in flight is not interrupted, anything else is", () => {
    expect(shouldPlayEvent("idle", false)).toBe(true);
    expect(shouldPlayEvent("working", false)).toBe(true);
    expect(shouldPlayEvent("blink", true)).toBe(true); // 微动可以让位
    expect(shouldPlayEvent("done", true)).toBe(false);
    expect(shouldPlayEvent("wave", true)).toBe(false);
    expect(shouldPlayEvent("failed", true)).toBe(false);
  });
});

describe("baseAnimOf", () => {
  it("working when busy, idle otherwise", () => {
    expect(baseAnimOf(true)).toBe("working");
    expect(baseAnimOf(false)).toBe("idle");
  });
});

describe("decidePetAnim — ambient micro-motion", () => {
  it("plays the chosen micro when due", () => {
    for (const microChoice of ["blink", "swish"]) {
      const d = decidePetAnim(inputs({ microDue: true, microChoice }), NOW);
      expect(d.play).toBe(microChoice);
      expect(d.nextMicroAt).toBe(EXPECTED_NEXT);
    }
  });

  it("a pet without micro entries never plays one", () => {
    // 没有 micro 条目的形象（导入的 Codex 形象）：到期也不播，时钟不重排
    const d = decidePetAnim(inputs({ microDue: true, microChoice: null }), NOW);
    expect(d).toEqual({ play: null, nextMicroAt: 0 });
  });

  it("suppresses micro while hidden", () => {
    const d = decidePetAnim(inputs({ microDue: true, hidden: true }), NOW);
    expect(d.play).toBeNull();
    expect(d.nextMicroAt).toBe(0); // 无 play 即不重排（调用方保持原时钟）
  });

  it("suppresses micro while working", () => {
    const d = decidePetAnim(
      inputs({ busy: true, currentAnim: "working", microDue: true }),
      NOW,
    );
    expect(d.play).toBeNull();
    expect(d.nextMicroAt).toBe(0);
  });

  it("suppresses micro while an event one-shot is playing", () => {
    for (const event of ["done", "wave", "failed"]) {
      const d = decidePetAnim(
        inputs({ currentAnim: event, currentIsOneShot: true, microDue: true }),
        NOW,
      );
      expect(d.play, event).toBeNull();
      expect(d.nextMicroAt, event).toBe(0);
    }
  });

  it("a due micro beats the base switch in the same tick", () => {
    // 空闲、播着 working 循环（busy 刚翻假）、微动恰好到期：先播微动，播完回落 idle
    const d = decidePetAnim(
      inputs({ busy: false, currentAnim: "working", microDue: true }),
      NOW,
    );
    expect(d.play).toBe("blink");
  });
});

describe("decidePetAnim — base switch", () => {
  it("plays idle when busy flips off (working loop on screen)", () => {
    const d = decidePetAnim(inputs({ busy: false, currentAnim: "working" }), NOW);
    expect(d.play).toBe("idle");
  });

  it("plays working when busy flips on", () => {
    const d = decidePetAnim(inputs({ busy: true }), NOW);
    expect(d.play).toBe("working");
  });

  it("defers to the one-shot fallback when busy flips during a micro", () => {
    // busy 已翻 true（base 应为 working），但 blink 单次还在播 → 不归位，
    // 播完由回落机制落 baseOf()。
    const d = decidePetAnim(
      inputs({ busy: true, currentAnim: "blink", currentIsOneShot: true }),
      NOW,
    );
    expect(d.play).toBeNull();
  });

  it("fires nothing when the base already matches", () => {
    const d = decidePetAnim(inputs(), NOW);
    expect(d.play).toBeNull();
  });
});
