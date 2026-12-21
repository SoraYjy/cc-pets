// Tauri 桥的桩（回归夹具 L2）：在文档起始处注入，替换 window.__TAURI_INTERNALS__。
// 页面代码原样运行，只把「与原生层的往来」换成可控的假实现。
//
// 规则（spec.md §1.6 规则 4）：事件与窗口命令全部接管并记录调用序列；
// 白名单之外的命令拒绝并记入 unexpected——每个用例结束时断言它为空。
// 页面将来用到新的窗口命令时，这里会红，逼人决定该假造什么应答，而不是
// 默默拿到 null。

export const TAURI_STUB = String.raw`
(function () {
  var cbs = {};
  var nextId = 1;
  var listeners = {};
  var ALLOWED = new Set([
    "plugin:event|listen",
    "plugin:event|unlisten",
    "plugin:event|emit",
    "plugin:window|set_size",
    "plugin:window|show",
    "plugin:window|hide",
    "plugin:window|scale_factor",
    "plugin:window|cursor_position",
    "plugin:window|outer_position",
  ]);
  window.__regress = {
    calls: [],
    emitted: [],
    unexpected: [],
    listeners: listeners,
    // 页面最近一次请求的视口尺寸 [w, h]——执行器是否照办，由测试断言
    lastSize: null,
    // 按真实事件的形状回调已注册的监听：{ event, payload, id }
    fire: function (event, payload) {
      (listeners[event] || []).forEach(function (id) {
        if (cbs[id]) cbs[id]({ event: event, payload: payload, id: id });
      });
    },
  };
  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: window.__REGRESS_LABEL__ || "page" },
      currentWebview: { label: window.__REGRESS_LABEL__ || "page", windowLabel: window.__REGRESS_LABEL__ || "page" },
    },
    transformCallback: function (cb) {
      var id = nextId++;
      cbs[id] = cb;
      return id;
    },
    unregisterCallback: function (id) {
      delete cbs[id];
    },
    convertFileSrc: function (p) {
      return p;
    },
    invoke: function (cmd, args) {
      args = args || {};
      window.__regress.calls.push(cmd);
      if (!ALLOWED.has(cmd)) {
        window.__regress.unexpected.push(cmd);
        return Promise.reject(new Error("regress stub: unexpected command " + cmd));
      }
      if (cmd === "plugin:event|listen") {
        (listeners[args.event] = listeners[args.event] || []).push(args.handler);
        return Promise.resolve(args.handler);
      }
      if (cmd === "plugin:event|unlisten") return Promise.resolve(null);
      if (cmd === "plugin:event|emit") {
        window.__regress.emitted.push([args.event, args.payload === undefined ? null : args.payload]);
        return Promise.resolve(null);
      }
      if (cmd === "plugin:window|set_size") {
        // args.value 是 @tauri-apps/api 的 Size 包装类（字段名随版本变过：
        // 现在是 .size，更早的版本是 .data），所以不读它的内部字段，而是用
        // API 自己的 toJSON()——那正是真实应用里过 IPC 的形状：
        // { Logical: { width, height } } 或 { Physical: { … } }。
        var v = args.value;
        var wire = v && typeof v.toJSON === "function" ? v.toJSON() : v;
        var d = (wire && (wire.Logical || wire.Physical)) || {};
        window.__regress.lastSize = [d.width, d.height];
        window.webkit.messageHandlers.size.postMessage([d.width, d.height]);
        return new Promise(function (r) {
          setTimeout(r, 0);
        });
      }
      if (cmd === "plugin:window|scale_factor") return Promise.resolve(2);
      // 光标放在远处：圆钮与 × 的热区轮询恒不命中
      if (cmd === "plugin:window|cursor_position") return Promise.resolve({ x: -99999, y: -99999 });
      if (cmd === "plugin:window|outer_position") return Promise.resolve({ x: 0, y: 0 });
      return Promise.resolve(null);
    },
  };
})();
`;

// 页面专用的应答怎么接到桩上。用到它的那段脚本先定义好 base、answers、NOT_HERE
// 三个变量（同在各自的外层函数里）。
const ANSWERS_WRAPPER = String.raw`
  window.__TAURI_INTERNALS__.invoke = function (cmd, args) {
    if (!Object.prototype.hasOwnProperty.call(answers, cmd)) return base(cmd, args);
    var value = answers[cmd](args || {});
    if (value === NOT_HERE) return base(cmd, args);
    window.__regress.calls.push(cmd);
    return Promise.resolve(value);
  };
`;

// 助手主页面专用的应答（2026-12 形象格式对齐 Codex Pets）。不动上面那份白名单——
// 别的页面照旧把它当守卫；这一页多出来的命令在这里接住，记进 calls，
// 白名单之外的命令仍然进 unexpected。
//
// `window.__REGRESS_PET__` 是设置里选中的形象 id：桩的 get_settings 照它回。
const PET_PAGE_ANSWERS = String.raw`
(function () {
  var base = window.__TAURI_INTERNALS__.invoke;
  window.__regress.debugLines = [];
  // 页面每次切换点击穿透时记一笔：true = 穿透，false = 可点（只在状态变化时切）
  window.__regress.ignoreMouse = [];
  var settings = function () {
    return { style: "c", opacity: 0.92, petSkin: window.__REGRESS_PET__ || "default", pet_zoom: 1 };
  };
  // 这页造出来的窗口标签，按先后。真实后端的 get_all_windows 回全部窗口的
  // 标签（助手窗自己也在内），造出来的窗口从下一次查询起就在里面。
  //
  // 别改回恒回 []：@tauri-apps/api 的构造函数在 create_webview_window 应答后
  // 自己派发 tauri://created，页面收到就再跑一轮决策去 getByLabel；查不到就
  // 再造一个，圈里的应答又都是立刻兑现的，页面就再也回不到事件循环了
  // （执行器只能报「停摆」）。
  var created = [];
  var hidden = [];
  var ownLabel = window.__REGRESS_LABEL__ || "pet";
  // 应答只认某个窗口时回它：别的窗口问过来仍按白名单之外处理，进 unexpected
  var NOT_HERE = {};
  var answers = {
    "get_settings": settings,
    // 日志行：收下就算写过了，原文记在 window.__regress.debugLines 里
    "append_debug": function (args) {
      window.__regress.debugLines.push(args.line);
      return null;
    },
    // 形象目录（真机上由 Rust 给）：夹具的页面服务从 /__regress_pets/ 提供同一
    // 形状的列表与图片字节（pets-server.mjs）。图片与真机一样回 ArrayBuffer
    "list_pets": function () {
      return fetch("/__regress_pets/index.json").then(function (r) {
        if (!r.ok) throw new Error("regress stub: list_pets " + r.status);
        return r.json();
      });
    },
    "read_pet_sheet": function (args) {
      return fetch("/__regress_pets/" + encodeURIComponent(args.id) + "/sheet").then(function (r) {
        if (!r.ok) throw new Error("regress stub: read_pet_sheet " + r.status);
        return r.arrayBuffer();
      });
    },
    "plugin:window|set_ignore_cursor_events": function (args) {
      window.__regress.ignoreMouse.push(!!args.value);
      return null;
    },
    "plugin:window|get_all_windows": function () {
      return [ownLabel].concat(created);
    },
    // 探不到显示器：页面走「无显示器」那条放置分支（放置本身另有 L1 钉）
    "plugin:window|current_monitor": function () { return null; },
    // 新窗口一律造得出来，记进窗口列表
    "plugin:webview|create_webview_window": function (args) {
      // @tauri-apps/api 2.12 把窗口配置整体放在 options 里，标签在 options.label
      var label = args.options && args.options.label;
      if (label && created.indexOf(label) === -1) created.push(label);
      return null;
    },
    // 助手窗 288×312 逻辑，scale_factor 的应答是 2 → 物理尺寸翻倍
    "plugin:window|outer_size": function (args) {
      if (args.label !== ownLabel) return NOT_HERE;
      return { width: 576, height: 624 };
    },
    // 置顶与挪位置：助手窗和任务卡窗在真机上都做得到
    "plugin:window|set_always_on_top": function () { return null; },
    "plugin:window|set_position": function () { return null; },
    // 对话窗的开关与查询。造出来的窗口起初是可见的，hide 之后不可见
    "plugin:window|is_visible": function (args) {
      return created.indexOf(args.label) !== -1 && hidden.indexOf(args.label) === -1;
    },
    "plugin:window|hide": function (args) {
      if (hidden.indexOf(args.label) === -1) hidden.push(args.label);
      return null;
    },
    "plugin:window|show": function (args) {
      hidden = hidden.filter(function (label) { return label !== args.label; });
      return null;
    },
    "plugin:window|unminimize": function () { return null; },
    "plugin:window|set_focus": function () { return null; },
    // 对话进程：回一个 pid
    "spawn_chat": function () { return "0"; },
    // 系统通知：没授权、也申请不到
    "plugin:notification|is_permission_granted": function () { return false; },
    "plugin:notification|request_permission": function () { return "denied"; }
  };
${ANSWERS_WRAPPER}
})();
`;

/** 助手主页面用的桩：`petId` 是设置里选中的形象 id。 */
export function petPageStub(petId = "default"): string {
  return `window.__REGRESS_PET__ = ${JSON.stringify(petId)};\n${TAURI_STUB}\n${PET_PAGE_ANSWERS}`;
}

// 设置窗口专用的应答。`window.__REGRESS_PET__` 是设置里选中的形象 id。
// save_settings 的入参与 open_pets_dir 的调用次数记在 __regress 上，供断言。
const SETTINGS_PAGE_ANSWERS = String.raw`
(function () {
  var base = window.__TAURI_INTERNALS__.invoke;
  var NOT_HERE = {};
  window.__regress.debugLines = [];
  window.__regress.saved = [];
  window.__regress.openedPetsDir = 0;
  var answers = {
    "get_settings": function () {
      return { style: "c", opacity: 0.92, petSkin: window.__REGRESS_PET__ || "default", pet_zoom: 1 };
    },
    "save_settings": function (args) {
      window.__regress.saved.push(args);
      return null;
    },
    // 形象目录（真机上由 Rust 给）：与助手页同一个来源
    "list_pets": function () {
      return fetch("/__regress_pets/index.json").then(function (r) {
        if (!r.ok) throw new Error("regress stub: list_pets " + r.status);
        return r.json();
      });
    },
    "open_pets_dir": function () {
      window.__regress.openedPetsDir++;
      return null;
    },
    "append_debug": function (args) {
      window.__regress.debugLines.push(args.line);
      return null;
    }
  };
${ANSWERS_WRAPPER}
})();
`;

/** 设置窗口用的桩：`petId` 是设置里选中的形象 id。 */
export function settingsPageStub(petId = "default"): string {
  return `window.__REGRESS_PET__ = ${JSON.stringify(petId)};\n${TAURI_STUB}\n${SETTINGS_PAGE_ANSWERS}`;
}
