import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { startPageRunner, type PageRunner } from "./swift-runner.mjs";
import { petPageStub } from "./tauri-stub";
import { RegressBlockedError, startVite, waitFor, type ViteHandle } from "./fixture";
import { cellOffset, fitForContent, insetOf } from "../sprite";

// 助手主页面的 L2 回归用例（2026-12 形象格式对齐 Codex Pets）：真实页面 +
// 真 WebKit + 桩 Tauri 桥。断言的是每个动作画在精灵图的哪一行上——
// 待机、干活、完成、挥手、失败各对应一行，行号是 spec.md §1.3 的 K3。
//
// 这里的行号都是按比例 1 量的（见 petRow）：测试形象与内置形象的比例都是 1。
// 缩放那一条用例另量背景尺寸与背景位置，不经 petRow。
// 每个用例自己加载页面（选中的形象随用例变），所以不用固定的 beforeEach。
//
// 防空转：发完事件先等页面确实画到那一行（waitRow），再往下走。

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
  // 只吞「页面已不可用」的求值错误；页面调了桩白名单之外的命令必须红出来
  let unexpected: string[];
  try {
    unexpected = await runner.eval<string[]>("return window.__regress.unexpected");
  } catch {
    return;
  }
  expect(unexpected, "页面调用了桩没有应答的 Tauri 命令").toEqual([]);
});

/** 精灵格的高：背景位置每换一行挪这么多像素（比例 1） */
const ROW_PX = 208;
/** 比这条命令的等待上限略长，让「阻塞」先于裸的超时出现 */
const PAGE_TIMEOUT_MS = 90_000;

/** 页面此刻把精灵画在第几行；比例 1 时它就是行号 */
const ROW_BODY = `
  var p = document.getElementById("pet");
  var y = parseFloat(p.style.backgroundPosition.split(" ")[1]);
  var row = Math.round(-y / ${ROW_PX});`;

/**
 * 加载助手页，等形象挂上（图片字节来自 Rust，背景图是一个 blob: 地址），再确认窗口可见。
 * `extraStub` 接在桩后面、页面脚本之前执行：要在页面第一次挂载之前就改掉应答时用它。
 */
async function loadPetPage(petId: string, extraStub = ""): Promise<void> {
  await runner.load(`${vite.url}index.html`, {
    width: 288,
    height: 312,
    label: "pet",
    stub: petPageStub(petId) + "\n" + extraStub,
  });
  await waitFor(
    runner,
    `var p = document.getElementById("pet");
     if (!p) return false;
     var bg = p.style.backgroundImage;
     return bg.indexOf("blob:") !== -1;`,
    { timeoutMs: 10_000 },
  );
  // 前提（spec 1.6 规则 3）：窗口被判遮挡时 WebKit 把动画时间线冻在 0，
  // rAF 不走、帧不换，行号断言不可信——判阻塞
  const visibility = await runner.eval<string>("return document.visibilityState");
  if (visibility !== "visible") {
    throw new RegressBlockedError(
      `页面不可见（visibilityState=${visibility}），行号断言不可信`,
    );
  }
}

function petRow(): Promise<number> {
  return runner.eval<number>(`${ROW_BODY}\nreturn row;`);
}

/** 等页面把精灵画到第 row 行：每 30ms 量一次，2 秒内没到就抛错 */
function waitRow(row: number): Promise<unknown> {
  return waitFor(runner, `${ROW_BODY}\nreturn row === ${row};`, { timeoutMs: 2_000 });
}

/** 按真实事件的形状回调页面已注册的监听 */
function fire(event: string, payload: unknown): Promise<unknown> {
  return runner.eval(
    `window.__regress.fire(${JSON.stringify(event)}, ${JSON.stringify(payload)});`,
  );
}

/** 在助手身上按一下再松开（窗口逻辑坐标 144, 250：身体的中间） */
function clickPet(): Promise<unknown> {
  return runner.eval(`
    var o = { button: 0, clientX: 144, clientY: 250, bubbles: true };
    document.dispatchEvent(new MouseEvent("mousedown", o));
    document.dispatchEvent(new MouseEvent("mouseup", o));
    return true;`);
}

/** 接下来 ms 毫秒里精灵一直停在第 row 行；中途离开就抛错 */
async function staysOnRow(row: number, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    const got = await petRow();
    if (got !== row) throw new Error(`期望停在第 ${row} 行，实际到了第 ${got} 行`);
    if (Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

const TURN_DONE = {
  sessionId: "s1",
  cwd: "/tmp/p",
  summary: "ok",
  name: "t",
  durationMs: 1000,
  failed: null,
};

/** 每只形象的图高（8 列 × 192 宽；行数随 Codex 的版本：9、11、17） */
const SHEET_H = {
  default: 1872,
  lynn: 1872,
  "fixture-v1": 1872,
  "fixture-v2": 2288,
  "fixture-v3": 3536,
} as const;

const backgroundSize = (): Promise<string> =>
  runner.eval<string>("return document.getElementById('pet').style.backgroundSize");

// 行号是 spec.md §1.3 的 K3，也是 Codex 的约定：待机 0，挥手 3，完成 4，
// 失败 5，等待 6，干活 7。
describe("pet page: each action on its row", () => {
  it.each(Object.entries(SHEET_H))(
    "%s: each action lands on its row",
    async (id, sheetH) => {
      await loadPetPage(id);
      await waitRow(0);
      expect(await backgroundSize()).toBe(`1536px ${sheetH}px`);
      await fire("session-status", { working: true });
      await waitRow(7);
      await fire("turn-complete", TURN_DONE);
      await waitRow(4);
      expect(await petRow()).toBe(4);
      await waitRow(7); // 跳完回到干活
      await fire("session-status", { working: false });
      await waitRow(0);
    },
    PAGE_TIMEOUT_MS,
  );

  it("an imported pet taller than the default is scaled to its height and set on the floor", async () => {
    // 给 fixture-v1 换一张「占满格子」的图：每个用到的格子里，内容从 y 20 一直到
    // 格底（高 188）。像素猫是 144，188 超过它的 1.1 倍，所以要缩。
    const TALL_CONTENT_H = 188;
    await loadPetPage("default");
    await runner.eval(`
      (function () {
        var sheet = document.createElement("canvas");
        sheet.width = 1536;
        sheet.height = 1872;
        var ctx = sheet.getContext("2d");
        var frames = [6, 8, 8, 4, 5, 8, 6, 6, 6];
        for (var row = 0; row < 9; row++) {
          for (var col = 0; col < frames[row]; col++) {
            ctx.fillStyle = "rgb(" + (30 + row * 20) + "," + (30 + col * 25) + ",128)";
            ctx.fillRect(col * 192 + 60, row * 208 + ${208 - TALL_CONTENT_H}, 72, ${TALL_CONTENT_H});
          }
        }
        sheet.toBlob(function (blob) {
          var reader = new FileReader();
          reader.onload = function () {
            window.__tallSheet = reader.result;
          };
          reader.readAsArrayBuffer(blob);
        }, "image/png");
      })();
      return true;`);
    await waitFor(runner, "return !!window.__tallSheet;");
    await runner.eval(`
      var inv = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = function (cmd, args) {
        if (cmd === "read_pet_sheet" && args.id === "fixture-v1") {
          return Promise.resolve(window.__tallSheet);
        }
        return inv(cmd, args);
      };
      return true;`);
    await fire("pet-changed", { petId: "fixture-v1" });

    const fit = fitForContent(TALL_CONTENT_H);
    expect(fit).toBeLessThan(1);
    // 图整体按 fit 缩小
    await waitFor(
      runner,
      `return document.getElementById("pet").style.backgroundSize === "${1536 * fit}px ${1872 * fit}px";`,
    );
    // 缩小过的图用平滑插值
    expect(await runner.eval<string>("return document.getElementById('pet').style.imageRendering")).toBe(
      "auto",
    );
    // 层只画缩小后的那一格：左右与上方的透明边带里不露出图上相邻的格子
    expect(await runner.eval<string>("return document.getElementById('pet').style.clipPath")).toBe(
      `inset(${insetOf(fit).y}px ${insetOf(fit).x}px 0px)`,
    );
    // 缩小后的格子贴底居中：待机（第 0 行，6 帧循环）某一格的位置 = 贴底偏移 − 该格左上角
    const idlePositions = Array.from({ length: 6 }, (_, col) => cellOffset(0, col, fit));
    expect(idlePositions[0]).toBe(`${insetOf(fit).x}px ${insetOf(fit).y}px`);
    await waitFor(
      runner,
      `return ${JSON.stringify(idlePositions)}.indexOf(document.getElementById("pet").style.backgroundPosition) !== -1;`,
    );
    // 干活（第 7 行）：同一套几何
    await fire("session-status", { working: true });
    const workingPositions = Array.from({ length: 6 }, (_, col) => cellOffset(7, col, fit));
    await waitFor(
      runner,
      `return ${JSON.stringify(workingPositions)}.indexOf(document.getElementById("pet").style.backgroundPosition) !== -1;`,
    );

    // 命中（K7）：缩放后身体可点，身体之外的透明边带穿透。桩的窗口在 (0,0)、
    // 缩放系数 2，所以光标的物理坐标 = 逻辑坐标 × 2。色块在窗口逻辑坐标
    // x 116–172、y 168–312；层的其余部分是透明的。
    await runner.eval(`
      var inv = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = function (cmd, args) {
        if (cmd === "plugin:window|cursor_position") return Promise.resolve(window.__cursor);
        return inv(cmd, args);
      };
      return true;`);
    const parkCursor = async (x: number, y: number, ignored: boolean): Promise<void> => {
      await runner.eval(
        `window.__cursor = { x: ${x * 2}, y: ${y * 2} }; window.__regress.ignoreMouse.length = 0; return true;`,
      );
      await waitFor(
        runner,
        `var h = window.__regress.ignoreMouse; return h.length > 0 && h[h.length - 1] === ${ignored};`,
      );
    };
    // 上一步光标在远处（穿透），所以每一步都会切换状态
    await parkCursor(144, 260, false); // 身体中间
    await parkCursor(70, 260, true); // 左边的透明边带
    await parkCursor(144, 260, false);
    await parkCursor(144, 150, true); // 上面的透明边带
    await parkCursor(144, 260, false);
    await parkCursor(200, 260, true); // 右边的透明边带
  }, PAGE_TIMEOUT_MS);

  // 用户目录里同名的包会替换内置的 default。它在 Rust 那边过了校验、到这里却挂不上时，
  // 内置那一只已经取不到了——窗口不能因此空着，换列表里的下一只。
  it.each([
    ["its sheet cannot be read", "no such file", "reject"],
    ["the idle row of its sheet is empty", "", "empty"],
  ])(
    "when default itself cannot be shown (%s), the window takes the next pet",
    async (reason, detail, mode) => {
      const breakDefault = `
        (function () {
          var inv = window.__TAURI_INTERNALS__.invoke;
          window.__TAURI_INTERNALS__.invoke = function (cmd, args) {
            if (cmd !== "read_pet_sheet" || args.id !== "default") return inv(cmd, args);
            ${mode === "reject" ? 'return Promise.reject("no such file");' : ""}
            var c = document.createElement("canvas");
            c.width = 1536;
            c.height = 1872;
            return fetch(c.toDataURL("image/png")).then(function (r) { return r.arrayBuffer(); });
          };
        })();`;
      await loadPetPage("default", breakDefault);
      await waitRow(0);
      expect(await backgroundSize()).toBe("1536px 1872px");
      const lines = await runner.eval<string[]>("return window.__regress.debugLines");
      expect(lines).toContain(
        `pet "default" cannot be shown (${reason}${detail ? `: ${detail}` : ""}); using "lynn"`,
      );
    },
    PAGE_TIMEOUT_MS,
  );

  it("logs and leaves the window as it is when no pet can be shown", async () => {
    const breakAll = `
      (function () {
        var inv = window.__TAURI_INTERNALS__.invoke;
        window.__TAURI_INTERNALS__.invoke = function (cmd, args) {
          if (cmd !== "read_pet_sheet") return inv(cmd, args);
          return Promise.reject("no such file");
        };
      })();`;
    await runner.load(`${vite.url}index.html`, {
      width: 288,
      height: 312,
      label: "pet",
      stub: petPageStub("default") + "\n" + breakAll,
    });
    await waitFor(
      runner,
      `return window.__regress.debugLines.some(function (l) { return l.indexOf("no pet can be shown") !== -1; });`,
      { timeoutMs: 10_000 },
    );
    expect(await runner.eval<boolean>('return document.getElementById("pet") === null;')).toBe(true);
    // 五只都试过了，每只都留了原因
    const lines = await runner.eval<string[]>("return window.__regress.debugLines");
    expect(lines.filter((l) => l.includes("cannot be shown"))).toHaveLength(5);
  }, PAGE_TIMEOUT_MS);

  it("a slow failed switch does not override a newer one", async () => {
    await loadPetPage("fixture-v3");
    // fixture-v1 的图先悬着，等测试发话才报错
    await runner.eval(`
      var inv = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = function (cmd, args) {
        if (cmd === "read_pet_sheet" && args.id === "fixture-v1") {
          return new Promise(function (resolve, reject) {
            window.__failSlow = function () { reject("no such file"); };
          });
        }
        return inv(cmd, args);
      };
      return true;`);
    await fire("pet-changed", { petId: "fixture-v1" });
    await waitFor(runner, "return !!window.__failSlow;"); // 第一次挂载停在读图上
    await fire("pet-changed", { petId: "fixture-v2" });
    await waitFor(
      runner,
      `return document.getElementById("pet").style.backgroundSize === "1536px 2288px";`,
    );
    // 现在那次慢的失败才到。它已经被后一次挂载盖过去：不回落、不写回落的日志。
    // 微任务先于定时器跑，所以 __settled 置位时失败的后续已经走完。
    await runner.eval(`
      window.__regress.debugLines.length = 0;
      window.__failSlow();
      setTimeout(function () { window.__settled = true; }, 0);
      return true;`);
    await waitFor(runner, "return !!window.__settled;");
    expect(await runner.eval<string[]>("return window.__regress.debugLines")).toEqual([]);
    expect(await backgroundSize()).toBe("1536px 2288px");
  }, PAGE_TIMEOUT_MS);

  it("a pet that is gone falls back to default (Review Focus 3)", async () => {
    await loadPetPage("fixture-v2");
    await fire("pet-changed", { petId: "ghost" });
    await waitFor(
      runner,
      `return document.getElementById("pet").style.backgroundSize === "1536px 1872px";`,
    );
    await waitRow(0);
  }, PAGE_TIMEOUT_MS);

  it("a pet whose sheet cannot be read falls back to default and says why (Review Focus 3)", async () => {
    await loadPetPage("default");
    await waitRow(0);
    // 列表时还在、读图时已经没了：桩对 fixture-v2 的图片报错
    await runner.eval(`
      var inv = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = function (cmd, args) {
        if (cmd === "read_pet_sheet" && args.id === "fixture-v2") {
          return Promise.reject("no such file");
        }
        return inv(cmd, args);
      };
      window.__regress.debugLines.length = 0;
      return true;`);
    await fire("pet-changed", { petId: "fixture-v2" });
    await waitFor(
      runner,
      // 原因进了调试日志（append_debug 的行）
      `return window.__regress.debugLines.some(function (l) {
         return l.indexOf("cannot be shown") !== -1 && l.indexOf("using") !== -1;
       });`,
    );
    // 屏幕上留着原来那只：default 的图、第 0 行
    expect(await backgroundSize()).toBe("1536px 1872px");
    await waitRow(0);
    const lines = await runner.eval<string[]>("return window.__regress.debugLines");
    expect(lines).toContain(
      'pet "fixture-v2" cannot be shown (its sheet cannot be read: no such file); using "default"',
    );
  }, PAGE_TIMEOUT_MS);
});

// 失败动作：回合以接口报错或用户中断结束时播第 5 行（失败），不播完成。
describe("pet page: a failed turn", () => {
  it("a failed turn plays failed, not done", async () => {
    await loadPetPage("default");
    await fire("session-status", { working: true });
    await waitRow(7);
    await fire("turn-complete", {
      sessionId: "s1",
      cwd: "/tmp/p",
      summary: "",
      name: "t",
      durationMs: null,
      failed: "api-error",
    });
    await waitRow(5);
    await waitRow(7); // 播完回到干活
  }, PAGE_TIMEOUT_MS);

  it("an interrupted turn plays failed", async () => {
    await loadPetPage("default");
    await waitRow(0);
    await fire("turn-failed", { sessionId: "s1", cwd: "/tmp/p", name: "t", reason: "interrupted" });
    await waitRow(5);
    await waitRow(0); // 播完回到待机
  }, PAGE_TIMEOUT_MS);
});

// 挥手（Sora 的决定）：点击让对话窗出现或重新显示时挥一次；让对话窗隐藏的
// 点击、因刚收起而跳过的点击不挥。
describe("pet page: waving on click", () => {
  it("a click that opens the chat makes the pet wave", async () => {
    await loadPetPage("default");
    await waitRow(0);
    await clickPet();
    await waitRow(3);
    await waitRow(0); // 挥完回到待机
  }, PAGE_TIMEOUT_MS);

  it("a click that hides the chat does not wave; the next one that shows it again does", async () => {
    await loadPetPage("default");
    await waitRow(0);
    await clickPet(); // 开对话窗：挥
    await waitRow(3);
    await waitRow(0);
    await clickPet(); // 关对话窗：不挥
    await staysOnRow(0, 150);
    await clickPet(); // 刚收起（不到 350 毫秒）：跳过，不挥
    await staysOnRow(0, 400);
    await clickPet(); // 收起已超过 350 毫秒：重新显示，挥
    await waitRow(3);
    await waitRow(0);
  }, PAGE_TIMEOUT_MS);
});
