// 桩本身也要钉一下：它是几段拼出来的字符串，模板里多一个花括号，用到它的
// 页面夹具就整片超时而看不出原因（2026-12 踩过）。
import { describe, expect, it } from "vitest";

import { petPageStub, settingsPageStub, TAURI_STUB } from "./tauri-stub";

describe("the stub scripts", () => {
  it("are valid JavaScript", () => {
    for (const script of [TAURI_STUB, petPageStub("default"), settingsPageStub("default")]) {
      expect(() => new Function(script)).not.toThrow();
    }
  });
});
