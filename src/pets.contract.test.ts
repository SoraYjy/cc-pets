// 内置形象包的契约钉（形象格式对齐 Codex Pets）。
//
// 像素猫与 lynn 迁到 Codex 的 V1 网格之后，仓库根目录的 pets/<id>/ 就是
// 两份 Codex 能直接加载的包。这里钉的是：清单是 Codex 清单的形状、动画表
// 与迁移的决定一致、图的尺寸对得上。静态 import（resolveJsonModule）——
// tsc 原生类型检查，不引 node:fs；读字节与扫目录走 src/regress 的 .mjs。
import { describe, expect, it } from "vitest";

import defaultJson from "../pets/default/pet.json";
import lynnJson from "../pets/lynn/pet.json";
import { codexAnims } from "./codex-pets";
import { normalizeAnims } from "./pet-manifest";
import { listFiles, pathJoin, readBytes, readFile, repoRoot } from "./regress/shell-runner.mjs";

/** 迁移的决定（设计稿 8.2）。fps 4.5 × 6 帧与 fps 6 × 8 帧同为 1.33 秒一圈 */
const NATIVE_TABLE = [
  { name: "idle", row: 0, startCol: 0, frames: 1, fps: 1, loop: true },
  { name: "swish", row: 0, startCol: 1, frames: 2, fps: 3, loop: false, micro: true },
  { name: "blink", row: 0, startCol: 3, frames: 1, fps: 2, loop: false, micro: true },
  { name: "working", row: 7, startCol: 0, frames: 6, fps: 4.5, loop: true },
  { name: "done", row: 4, startCol: 0, frames: 4, fps: 4, loop: false },
  { name: "wave", row: 3, startCol: 0, frames: 4, fps: 5, loop: false },
  { name: "failed", row: 5, startCol: 0, frames: 1, frameMs: [1200], loop: false },
  {
    name: "waiting",
    row: 6,
    startCol: 0,
    frames: 6,
    frameMs: [150, 150, 150, 150, 150, 260],
    loop: true,
  },
];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** 读 PNG 的 IHDR，返回 [宽, 高] */
function pngSize(rel: string): [number, number] {
  const b = readBytes(pathJoin(repoRoot(), rel));
  expect(Array.from(b.subarray(0, 8))).toEqual(PNG_SIGNATURE);
  expect(String.fromCharCode(...b.subarray(12, 16))).toBe("IHDR");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return [v.getUint32(16), v.getUint32(20)];
}

describe.each([
  ["default", defaultJson],
  ["lynn", lynnJson],
])("pets/%s", (id, json) => {
  it("is a Codex V1 manifest at the pack root", () => {
    expect(json.id).toBe(id);
    expect(json.spritesheetPath).toBe("spritesheet.png");
    expect((json as { spriteVersionNumber?: number }).spriteVersionNumber).toBeUndefined();
    expect(pngSize(`pets/${id}/spritesheet.png`)).toEqual([1536, 1872]);
  });

  it("carries the migrated animation table", () => {
    expect(json.animations).toEqual(NATIVE_TABLE);
  });
});

describe("built-in pets against the Codex tables", () => {
  it("native actions sit on the same rows Codex plays them (K4)", () => {
    const native = Object.fromEntries(
      normalizeAnims(defaultJson.animations).map((a) => [a.name, a]),
    );
    for (const a of codexAnims(1)) {
      expect(native[a.name]?.row, a.name).toBe(a.row);
    }
  });

  it("working keeps its 1.33s cycle with six frames", () => {
    const working = normalizeAnims(defaultJson.animations).find((a) => a.name === "working")!;
    expect(working.frames).toBe(6);
    expect(working.frameMs.reduce((s, ms) => s + ms, 0)).toBeCloseTo(1333.33, 0);
  });

  it("done and wave keep the pace they had before the migration", () => {
    const native = Object.fromEntries(
      normalizeAnims(defaultJson.animations).map((a) => [a.name, a]),
    );
    expect(native.done!.frameMs).toEqual(Array(4).fill(250));
    expect(native.wave!.frameMs).toEqual(Array(4).fill(200));
    expect(native.swish!.frameMs).toEqual(Array(2).fill(1000 / 3));
    expect(native.blink!.frameMs).toEqual([500]);
  });
});

describe("the 4-row sheet is gone", () => {
  // 旧路径：assets/pet/ 下的 4 行图、按 pet.json 的 skins 映射列出形象、/pet/ 静态目录。
  // 这枚钉自己带着这三个词，所以不扫自己。
  const OLD = ["get_skins", "skin-changed", "/pet/"];

  it("assets/pet/pet.json no longer exists", () => {
    expect(() => readBytes(pathJoin(repoRoot(), "assets/pet/pet.json"))).toThrow();
  });

  it("no page source still takes the old path", () => {
    // src 下的脚本、页面与样式，加上根目录那几个页面的入口文件
    const root = repoRoot();
    const src = pathJoin(root, "src");
    const self = pathJoin(src, "pets.contract.test.ts");
    const pages = ["index.html", "chat.html", "sessions.html", "settings.html", "taskcard.html"];
    const files = [...listFiles(src, [".ts", ".html", ".css"]), ...pages.map((f) => pathJoin(root, f))];
    for (const file of files) {
      if (file === self) continue;
      const name = file.slice(root.length + 1);
      const text = readFile(file);
      for (const word of OLD) {
        expect(text, `${name} still mentions ${word}`).not.toContain(word);
      }
    }
  });
});

describe("where pets come from", () => {
  it("no runtime source path is left in the backend (K2)", () => {
    // CI 出的包曾把 runner 上的源码路径烤进二进制，别的机器上换形象就失败。
    // 内置形象现在编译进二进制（include_str!/include_bytes! 用的是相对源码文件的路径）。
    const backend = pathJoin(repoRoot(), "src-tauri/src");
    const files = listFiles(backend, [".rs"]);
    expect(files.length).toBeGreaterThan(0);
    expect(files.map((f) => f.slice(backend.length + 1))).not.toContain("skins.rs");
    for (const file of files) {
      expect(readFile(file), file.slice(backend.length + 1)).not.toContain("CARGO_MANIFEST_DIR");
    }
  });
});
