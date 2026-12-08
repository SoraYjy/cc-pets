// decidePetAnim 金测（形象动作 v2）：裁决顺序即规则——上升沿挥手 > 到期
// 微动 > base 归位 > 不动。随机数不入函数（microChoice/nextDelayMs 都是
// 调用方入参），这里全部确定性断言。
import { describe, expect, it } from "vitest";

import { decidePetAnim, MICRO_MAX_MS, MICRO_MIN_MS } from "./pet-anim";

const NOW = 1_000_000;
const DELAY = 12_345;
const EXPECTED_NEXT = NOW + DELAY; // 1_012_345

interface Overrides {
  busy?: boolean;
  hovering?: boolean;
  prevHovering?: boolean;
  currentAnim?: string;
  currentIsOneShot?: boolean;
  microChoice?: "blink" | "swish";
  microDue?: boolean;
  hidden?: boolean;
}

function inputs(o: Overrides = {}) {
  return {
    busy: o.busy ?? false,
    hovering: o.hovering ?? false,
    prevHovering: o.prevHovering ?? false,
    currentAnim: o.currentAnim ?? "idle-still",
    currentIsOneShot: o.currentIsOneShot ?? false,
    microChoice: o.microChoice ?? "blink",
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
});

describe("decidePetAnim — hover rising edge", () => {
  it("waves on hover rising edge over still base", () => {
    const d = decidePetAnim(inputs({ hovering: true, prevHovering: false }), NOW);
    expect(d.play).toBe("wave");
    expect(d.nextMicroAt).toBe(EXPECTED_NEXT);
  });

  it("does not interrupt done (event anim)", () => {
    const d = decidePetAnim(
      inputs({ hovering: true, currentAnim: "done", currentIsOneShot: true }),
      NOW,
    );
    expect(d.play).toBeNull();
  });

  it("does not interrupt an in-flight wave (no re-trigger)", () => {
    const d = decidePetAnim(
      inputs({ hovering: true, currentAnim: "wave", currentIsOneShot: true }),
      NOW,
    );
    expect(d.play).toBeNull();
  });

  it("interrupts ambient micro (blink mid-play)", () => {
    const d = decidePetAnim(
      inputs({ hovering: true, currentAnim: "blink", currentIsOneShot: true }),
      NOW,
    );
    expect(d.play).toBe("wave");
  });

  it("interrupts the working loop (busy base)", () => {
    const d = decidePetAnim(
      inputs({ busy: true, hovering: true, currentAnim: "working" }),
      NOW,
    );
    expect(d.play).toBe("wave");
  });

  it("fires nothing while hover is held (no spam)", () => {
    const d = decidePetAnim(inputs({ hovering: true, prevHovering: true }), NOW);
    expect(d.play).toBeNull();
  });

  it("fires nothing on the falling edge", () => {
    const d = decidePetAnim(inputs({ prevHovering: true }), NOW);
    expect(d.play).toBeNull();
  });
});

describe("decidePetAnim — ambient micro-motion", () => {
  it("plays the chosen micro when due", () => {
    for (const microChoice of ["blink", "swish"] as const) {
      const d = decidePetAnim(inputs({ microDue: true, microChoice }), NOW);
      expect(d.play).toBe(microChoice);
      expect(d.nextMicroAt).toBe(EXPECTED_NEXT);
    }
  });

  it("suppresses micro while hidden", () => {
    const d = decidePetAnim(inputs({ microDue: true, hidden: true }), NOW);
    expect(d.play).toBeNull();
  });

  it("suppresses micro while working", () => {
    const d = decidePetAnim(
      inputs({ busy: true, currentAnim: "working", microDue: true }),
      NOW,
    );
    expect(d.play).toBeNull();
  });

  it("suppresses micro while an event one-shot is playing", () => {
    const d = decidePetAnim(
      inputs({ currentAnim: "done", currentIsOneShot: true, microDue: true }),
      NOW,
    );
    expect(d.play).toBeNull();
  });

  it("rising edge wins over a due micro in the same tick", () => {
    const d = decidePetAnim(inputs({ hovering: true, microDue: true }), NOW);
    expect(d.play).toBe("wave");
  });
});

describe("decidePetAnim — base switch", () => {
  it("plays idle-still when busy flips off (working loop on screen)", () => {
    const d = decidePetAnim(inputs({ busy: false, currentAnim: "working" }), NOW);
    expect(d.play).toBe("idle-still");
  });

  it("plays working when busy flips on", () => {
    const d = decidePetAnim(inputs({ busy: true }), NOW);
    expect(d.play).toBe("working");
  });

  it("defers to the one-shot fallback when busy flips during a micro", () => {
    const d = decidePetAnim(
      inputs({ currentAnim: "blink", currentIsOneShot: true }),
      NOW,
    );
    expect(d.play).toBeNull();
  });

  it("fires nothing when the base already matches", () => {
    const d = decidePetAnim(inputs(), NOW);
    expect(d.play).toBeNull();
  });
});
