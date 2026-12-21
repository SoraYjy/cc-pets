// 助手动画裁决（形象动作 v2 → 2026-12 形象格式对齐 Codex Pets）：**纯函数**——
// main.ts 的 petAnimTick 是唯一调用方，把模块态（busy/当前动画）翻译成本模块
// 入参，随机数（microChoice/nextDelayMs）也在调用方掷好传进来，本模块零
// import、零 DOM/零 Tauri 依赖，全分支金测钉死（pet-anim.test.ts）。
//
// 裁决顺序即规则（先到先得，一 tick 至多播一个动画）：
//   1. 微动到期且空闲且可见且没有单次动画在播 → 播调用方随机选好的微动
//      （形象表里带 micro 的条目；没有条目的形象传 null，永不播）。
//   2. 当前在播 base loop 但与 busy 推出的 base 不一致 → 归位（session-status
//      翻转的唯一落地路径；单次动画在播时不归位——播完的回落机制会落到
//      baseOf()）。
//   3. 都不满足 → play null（保持现状；静止态由播放器的「单帧 loop = 无
//      rAF 链」特例保证零开销）。
//
// 事件动画（done / wave / failed）不在这里裁决：它们由外部事件直接触发
// （main.ts 的 playEvent），只在「另一个事件动画正在播」时让路，判据是
// shouldPlayEvent。
//
// nextMicroAt 只在 play !== null 时有意义：微动重排微动时钟，base 归位
// 携带 0（调用方不得采用）。

/** 事件动画：语义是「发生了某件事」，在播的那个不被另一个事件动画打断 */
export const EVENT_ANIMS: ReadonlySet<string> = new Set(["done", "wave", "failed"]);

/** 基础动作：忙碌时循环 working，空闲时 idle */
export function baseAnimOf(busy: boolean): "working" | "idle" {
  return busy ? "working" : "idle";
}

/** 此刻能不能起一个事件动画：另一个事件动画在播就不行，别的（基础动作、微动）都可以让位 */
export function shouldPlayEvent(currentAnim: string, currentIsOneShot: boolean): boolean {
  return !(currentIsOneShot && EVENT_ANIMS.has(currentAnim));
}

export interface PetAnimInputs {
  /** session working（busy → base 是 working 循环，否则 idle） */
  busy: boolean;
  /** 正在播的动画名 */
  currentAnim: string;
  /** 当前动画是否 one-shot（loop === false） */
  currentIsOneShot: boolean;
  /** 调用方掷好的微动选择：形象表里带 micro 的条目名之一；形象没有微动条目时是 null */
  microChoice: string | null;
  /** now >= nextMicroAt */
  microDue: boolean;
  /** document.hidden（隐藏页不微动，回前台下个 tick 补播） */
  hidden: boolean;
  /** 调用方掷好的下一次微动间隔（播微动时用于重排） */
  nextDelayMs: number;
}

export interface PetAnimDecision {
  /** 要播的动画；null = 保持现状 */
  play: string | null;
  /** 重排后的微动时刻；仅 play !== null 时有意义（否则 0，调用方不得采用） */
  nextMicroAt: number;
}

export const MICRO_MIN_MS = 8_000;
export const MICRO_MAX_MS = 20_000;

export function decidePetAnim(inputs: PetAnimInputs, now: number): PetAnimDecision {
  const base = baseAnimOf(inputs.busy);

  if (
    inputs.microChoice !== null &&
    inputs.microDue &&
    !inputs.busy &&
    !inputs.hidden &&
    !inputs.currentIsOneShot
  ) {
    return { play: inputs.microChoice, nextMicroAt: now + inputs.nextDelayMs };
  }
  if (!inputs.currentIsOneShot && inputs.currentAnim !== base) {
    return { play: base, nextMicroAt: 0 };
  }
  return { play: null, nextMicroAt: 0 };
}
