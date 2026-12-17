import { beforeAll, describe, expect, it } from "vitest";

import { RegressBlockedError } from "./fixture";
import { isDarwin, runScript } from "./shell-runner.mjs";

// 分发脚本的回归钉（spec.md §2 分发约束）。脚本判定的是产物与发版流程，
// 夹不到的失败模式见 plan 的 Review Focus。

beforeAll(() => {
  if (!isDarwin()) throw new RegressBlockedError("分发脚本的钉需要 macOS（hdiutil、codesign）");
});

describe("check-node-version.sh", () => {
  it.each(["20.19.0", "22.12.0", "24.0.0", "26.1.0", "v24.15.0"])("accepts %s", async (v) => {
    expect((await runScript("check-node-version.sh", [v])).code).toBe(0);
  });

  it.each(["18.20.0", "20.18.0", "21.14.0", "22.11.0"])("rejects %s and names the requirement", async (v) => {
    const r = await runScript("check-node-version.sh", [v]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("20.19.0");
  });

  it.each(["abc", "22", "22.12", "22.12.0.1"])("treats %s as malformed", async (v) => {
    expect((await runScript("check-node-version.sh", [v])).code).toBe(2);
  });

  it("no argument is a usage error", async () => {
    expect((await runScript("check-node-version.sh", [])).code).toBe(2);
  });
});
