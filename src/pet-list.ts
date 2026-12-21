// 设置窗口里形象列表的纯函数（形象格式对齐 Codex Pets，设计稿 7.7）。
// 零 DOM、零 Tauri 依赖；settings.ts 只负责把它们画出来。

import type { PetInfo, RejectedPack } from "./pet-manifest";

/** 显示名的先后：按码位比，不随系统的语言设置变；同名的按 id 再比一次 */
function byDisplayName(a: PetInfo, b: PetInfo): number {
  if (a.displayName !== b.displayName) {
    return a.displayName < b.displayName ? -1 : 1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return 0;
}

/** 芯片的顺序：内置形象在前（保持来的顺序：default、lynn），其余按显示名 */
export function orderPets(pets: PetInfo[]): PetInfo[] {
  const builtin = pets.filter((p) => p.builtin);
  const imported = pets.filter((p) => !p.builtin).sort(byDisplayName);
  return [...builtin, ...imported];
}

/** 被拒的包的一行说明；没有被拒的包是空串（这一行不显示） */
export function rejectedLine(rejected: RejectedPack[]): string {
  if (rejected.length === 0) return "";
  return `未采纳：${rejected.map((r) => `${r.name}（${r.reason}）`).join("；")}`;
}
