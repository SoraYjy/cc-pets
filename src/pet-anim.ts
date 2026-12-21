// 宠物动画裁决（形象动作 v2）：**纯函数**——main.ts 的 petAnimTick 是唯一
// 调用方，把模块态（busy/hovering/当前动画）翻译成本模块入参，随机数
// （microChoice/nextDelayMs）也在调用方掷好传进来，本模块零 import、
// 零 DOM/零 Tauri 依赖，全分支金测钉死（pet-anim.test.ts）。
//
// 裁决顺序即规则（先到先得，一 tick 至多播一个动画）：
//   1. hover 上升沿（压上猫身那一刻）→ wave 一次——但事件动画（done/wave）
//      在播时不打断（done 是完成致意、wave 是自己，重触即连播）；
//      环境微动（blink/swish）和 base loop 可被打断。
//   2. 微动到期且空闲且可见且无 one-shot 在播 → 撇 microChoice（调用方随机
//      选好的 blink/swish）。
//   3. 当前在播 base loop 但与 busy 推出的 base 不一致 → 归位（session-status
//      翻转的唯一落地路径；one-shot 在播时不归位——播完的回落机制会落到
//      baseOf()）。
//   4. 都不满足 → play null（保持现状；静止态由播放器的「单帧 loop = 无
//      rAF 链」特例保证零开销）。
//
// nextMicroAt 只在 play !== null 时有意义：wave 和 micro 都重排微动时钟
// （挥手后猫需要安静一会儿，不能下一拍就眨眼）。

export interface PetAnimInputs {
  /** session working（busy → base 是 working 循环，否则 idle） */
  busy: boolean;
  /** 光标压在猫身上（调用方保证拖拽/按压中恒 false） */
  hovering: boolean;
  /** 上一拍的 hover 态（边沿检测） */
  prevHovering: boolean;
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
  /** 调用方掷好的下一次微动间隔（播 wave/micro 时用于重排） */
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

// 事件动画：语义是「发生了某件事」，不放打断（也不自我重触）。
const EVENT_ANIMS = new Set(["done", "wave"]);

export function decidePetAnim(inputs: PetAnimInputs, now: number): PetAnimDecision {
  const base = inputs.busy ? "working" : "idle";
  const risingEdge = inputs.hovering && !inputs.prevHovering;

  if (risingEdge && !(inputs.currentIsOneShot && EVENT_ANIMS.has(inputs.currentAnim))) {
    return { play: "wave", nextMicroAt: now + inputs.nextDelayMs };
  }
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
