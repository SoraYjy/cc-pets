import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { pathJoin, readFile, repoRoot } from "./shell-runner.mjs";
import { startPageRunner, type PageRunner } from "./swift-runner.mjs";
import { settingsPageStub } from "./tauri-stub";
import { RegressBlockedError, startVite, waitFor, type ViteHandle } from "./fixture";

// 设置窗口的 L2 回归用例（2026-12 形象格式对齐 Codex Pets）：真实页面 + 真 WebKit
// + 桩 Tauri 桥。形象列表来自夹具的页面服务（pets-server.mjs）：内置两只在前，
// 三只测试形象在后。
//
// 每个用例自己加载页面（设置里选中的形象随用例变），所以不用固定的 beforeEach。

let vite: ViteHandle;
let runner: PageRunner;

beforeAll(async () => {
  vite = await startVite();
  runner = await startPageRunner();
}, 120_000);

afterAll(async () => {
  await runner?.close();
  await vite?.close();
});

afterEach(async () => {
  // 只吞「页面已不可用」的求值错误；页面调了桩没有应答的命令必须红出来
  let unexpected: string[];
  try {
    unexpected = await runner.eval<string[]>("return window.__regress.unexpected");
  } catch {
    return;
  }
  expect(unexpected, "页面调用了桩没有应答的 Tauri 命令").toEqual([]);
});

/** 真窗口的内窗尺寸（src-tauri/src/app_menu.rs 的 SETTINGS_WIDTH / SETTINGS_HEIGHT） */
const WINDOW = { width: 360, height: 500 };

/** 加载设置窗口（与真窗口同尺寸），等形象芯片画出来，再确认窗口可见 */
async function loadSettingsPage(petId = "default"): Promise<void> {
  await runner.load(`${vite.url}settings.html`, {
    width: WINDOW.width,
    height: WINDOW.height,
    label: "settings",
    stub: settingsPageStub(petId),
  });
  await waitFor(
    runner,
    `var c = document.getElementById("pet-chips");
     return !!c && c.querySelectorAll(".chip").length > 0;`,
    { timeoutMs: 10_000 },
  );
  const visibility = await runner.eval<string>("return document.visibilityState");
  if (visibility !== "visible") {
    throw new RegressBlockedError(`页面不可见（visibilityState=${visibility}）`);
  }
}

const CHIP_TEXTS = `
  return Array.prototype.map.call(
    document.querySelectorAll("#pet-chips .chip"),
    function (c) { return c.textContent; });`;

function chipTexts(): Promise<string[]> {
  return runner.eval<string[]>(CHIP_TEXTS);
}

/** 当前高亮的那枚芯片的文字；没有高亮的是 null */
function activeChip(): Promise<string | null> {
  return runner.eval<string | null>(
    `var c = document.querySelector("#pet-chips .chip.active"); return c ? c.textContent : null;`,
  );
}

function clickChip(text: string): Promise<unknown> {
  return runner.eval(`
    var chips = document.querySelectorAll("#pet-chips .chip");
    for (var i = 0; i < chips.length; i++) {
      if (chips[i].textContent === ${JSON.stringify(text)}) { chips[i].click(); return true; }
    }
    return false;`);
}

/** 窗口重新显示（获得焦点）：页面据此重读设置与形象列表 */
const showAgain = (): Promise<unknown> =>
  runner.eval(`window.__regress.fire("tauri://focus", true); return true;`);

describe("settings page: pets", () => {
  it("the fixture window has the size of the real one", () => {
    const rust = readFile(pathJoin(repoRoot(), "src-tauri/src/app_menu.rs"));
    expect(rust).toContain(`const SETTINGS_WIDTH: f64 = ${WINDOW.width}.0;`);
    expect(rust).toContain(`const SETTINGS_HEIGHT: f64 = ${WINDOW.height}.0;`);
  });

  it("lists the built-in pets first and the imported ones after, by name", async () => {
    await loadSettingsPage();
    expect(await chipTexts()).toEqual(["像素猫", "lynn", "Fixture V1", "Fixture V2", "Fixture V3"]);
    expect(await activeChip()).toBe("像素猫");
  }, 60_000);

  it("fits the window without scrolling when nothing was imported", async () => {
    // 五只形象排成一行，高度与只装着两只内置形象时相同
    await loadSettingsPage();
    expect(
      await runner.eval<boolean>(
        "return document.documentElement.scrollHeight <= window.innerHeight;",
      ),
    ).toBe(true);
  }, 60_000);

  it("choosing a pet saves it and tells the pet window", async () => {
    await loadSettingsPage();
    await clickChip("Fixture V2");
    expect(await activeChip()).toBe("Fixture V2");
    const saved = await runner.eval<Array<Record<string, unknown>>>(
      "return window.__regress.saved",
    );
    expect(saved[saved.length - 1]?.petSkin).toBe("fixture-v2");
    const emitted = await runner.eval<[string, unknown][][]>("return window.__regress.emitted");
    expect(emitted).toContainEqual(["pet-changed", { petId: "fixture-v2" }]);
  }, 60_000);

  it("a selected pet that is not in the list falls back to default", async () => {
    await loadSettingsPage("ghost");
    expect(await activeChip()).toBe("像素猫");
  }, 60_000);

  it("names the packages it did not take, and hides that line when there are none", async () => {
    await loadSettingsPage();
    // 没有被拒的包：这一行不显示
    expect(
      await runner.eval<boolean>(`return document.getElementById("pets-rejected").hidden;`),
    ).toBe(true);
    // 往形象目录里放了一个缺图片的包：窗口重新显示时读到了
    await runner.eval(`
      var inv = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = function (cmd, args) {
        var r = inv(cmd, args);
        if (cmd !== "list_pets") return r;
        return r.then(function (payload) {
          payload.rejected = [{ name: "broken", reason: "缺图片" }];
          return payload;
        });
      };
      return true;`);
    await showAgain();
    await waitFor(
      runner,
      `var el = document.getElementById("pets-rejected");
       return !el.hidden && el.textContent === "未采纳：broken（缺图片）";`,
    );
  }, 60_000);

  it("picks up a package that arrived while the window was hidden", async () => {
    await loadSettingsPage();
    expect(await chipTexts()).toHaveLength(5);
    await runner.eval(`
      var inv = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = function (cmd, args) {
        var r = inv(cmd, args);
        if (cmd !== "list_pets") return r;
        return r.then(function (payload) {
          payload.pets.push({
            id: "newcomer", displayName: "AA Newcomer", builtin: false,
            sheetType: "image/webp", spriteVersionNumber: 2, animations: null,
          });
          return payload;
        });
      };
      return true;`);
    await showAgain();
    await waitFor(
      runner,
      `var chips = document.querySelectorAll("#pet-chips .chip");
       return chips.length === 6 && chips[2].textContent === "AA Newcomer";`,
    );
  }, 60_000);

  it("the open-folder button asks the app to open the pet directory", async () => {
    await loadSettingsPage();
    expect(await runner.eval<number>("return window.__regress.openedPetsDir")).toBe(0);
    await runner.eval(
      `document.getElementById("open-pets-dir").click(); return true;`,
    );
    expect(await runner.eval<number>("return window.__regress.openedPetsDir")).toBe(1);
  }, 60_000);
});
