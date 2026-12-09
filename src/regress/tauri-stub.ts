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
