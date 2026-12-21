// 设置窗口里形象列表的纯函数（形象格式对齐 Codex Pets，设计稿 7.7）。
import { describe, expect, it } from "vitest";

import { orderPets, rejectedLine } from "./pet-list";
import type { PetInfo, RejectedPack } from "./pet-manifest";

function pet(id: string, displayName: string, builtin = false): PetInfo {
  return { id, displayName, builtin, sheetType: "image/webp", spriteVersionNumber: 2, animations: null };
}

describe("orderPets", () => {
  it("puts the built-in pets first, in the order they came, and the rest by display name", () => {
    const sorted = orderPets([
      pet("zeta", "Zeta"),
      pet("default", "像素猫", true),
      pet("beanie", "Beanie"),
      pet("lynn", "lynn", true),
      pet("boxcat", "Boxcat"),
    ]);
    expect(sorted.map((p) => p.id)).toEqual(["default", "lynn", "beanie", "boxcat", "zeta"]);
  });

  it("breaks a tie between display names on the id", () => {
    const sorted = orderPets([pet("b", "Same"), pet("a", "Same")]);
    expect(sorted.map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("does not reorder the list it was given", () => {
    const given = [pet("b", "B"), pet("a", "A")];
    orderPets(given);
    expect(given.map((p) => p.id)).toEqual(["b", "a"]);
  });
});

describe("rejectedLine", () => {
  it("names every rejected package with its reason, separated by semicolons", () => {
    const rejected: RejectedPack[] = [
      { name: "broken", reason: "缺图片" },
      { name: "odd-size", reason: "图片宽度应为 1536，实际是 1024" },
    ];
    expect(rejectedLine(rejected)).toBe(
      "未采纳：broken（缺图片）；odd-size（图片宽度应为 1536，实际是 1024）",
    );
  });

  it("is empty when nothing was rejected", () => {
    expect(rejectedLine([])).toBe("");
  });
});
