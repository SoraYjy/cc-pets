import { describe, expect, it } from "vitest";

import { TASKCARD_COLLECTOR } from "./collectors";

// 采集器靠 Function.prototype.toString() 序列化后注入页面执行。这个假设
// 一旦不成立（转译后残留 TS 语法、函数体被改写），所有 L2 用例会以费解的
// 方式全挂——在这里单独钉住。
describe("TASKCARD_COLLECTOR", () => {
  it("is valid standalone JavaScript (parses as a function body)", () => {
    expect(() => new Function(TASKCARD_COLLECTOR)).not.toThrow();
  });

  it("carries the real function body, not a native stub", () => {
    expect(TASKCARD_COLLECTOR).toContain("getBoundingClientRect");
    expect(TASKCARD_COLLECTOR).not.toContain("native code");
    // 类型标注必须已被转译掉
    expect(TASKCARD_COLLECTOR).not.toMatch(/:\s*(HTMLElement|Element|TaskcardState)\b/);
  });
});
