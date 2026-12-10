// 采集器：注入页面执行的一段 JS，返回纯数据（不判定）。判定在
// invariants.ts 的检查器——采集与判定分离，检查器才能脱离 DOM 被单测。
//
// 采集器写成真实函数再 toString()：函数体受 TypeScript 类型检查，序列化后
// 的源码在页面里执行（vitest 不压缩，toString 得到的就是转译后的 JS）。

import type { CardBox, Rect } from "./invariants";

export interface TaskcardState {
  viewport: Rect;
  cards: CardBox[];
  /** 与 cards 同序：卡片上实际渲染出来的文字（项目名、活动行；无活动行为 null） */
  cardTexts: Array<{ project: string; activity: string | null }>;
  toggle: Rect;
  toggleClasses: string;
  /** 圆钮的行内 left（窗内偏移，pet 侧经 task-card-anchor 下发） */
  toggleStyleLeft: string;
  stackChildren: number;
  /** #task-stack 的行内 height，如 "64px"；收起稳态为 "0px" */
  stackHeight: string;
  countText: string;
  countDisplay: string;
  wrapHidden: boolean;
  visibility: string;
  runningCount: number;
  /** html 与 body 的 computed background-color（透明窗不得有底色） */
  backgrounds: string[];
}

function collectTaskcard(): TaskcardState {
  const rect = (el: Element): Rect => {
    const b = el.getBoundingClientRect();
    return { l: b.left, t: b.top, r: b.right, b: b.bottom };
  };
  const stack = document.getElementById("task-stack");
  const toggle = document.getElementById("task-toggle") as HTMLElement;
  const count = document.getElementById("task-count") as HTMLElement;
  const wrap = document.getElementById("task-wrap") as HTMLElement;
  if (!stack || !toggle || !count || !wrap) {
    throw new Error("taskcard page structure missing (stack/toggle/count/wrap)");
  }
  const cardEls = [...stack.querySelectorAll<HTMLElement>(".task-card")];
  const activityOf = (el: HTMLElement): string | null => {
    const line = el.querySelector<HTMLElement>(".card-activity");
    // 页面用 display:none 隐藏无内容的活动行——读 computed style，不读行内值
    if (!line || getComputedStyle(line).display === "none") return null;
    return line.textContent;
  };
  return {
    viewport: { l: 0, t: 0, r: window.innerWidth, b: window.innerHeight },
    cards: cardEls.map((el) => ({ ...rect(el), z: Number(el.style.zIndex) })),
    cardTexts: cardEls.map((el) => ({
      project: el.querySelector(".card-project")?.textContent ?? "",
      activity: activityOf(el),
    })),
    toggle: rect(toggle),
    toggleClasses: toggle.className,
    toggleStyleLeft: toggle.style.left,
    stackChildren: stack.children.length,
    stackHeight: stack.style.height,
    countText: count.textContent ?? "",
    countDisplay: getComputedStyle(count).display,
    // lib.dom 里 hidden 是 string | boolean（until-found 语义）；这里只关心是否隐藏
    wrapHidden: wrap.hidden === true,
    visibility: document.visibilityState,
    runningCount: stack.querySelectorAll(".task-card:not(.done)").length,
    backgrounds: [
      getComputedStyle(document.documentElement).backgroundColor,
      getComputedStyle(document.body).backgroundColor,
    ],
  };
}

/** 函数体字符串：`return (function collectTaskcard(){…})()` */
export const TASKCARD_COLLECTOR = `return (${collectTaskcard.toString()})()`;
