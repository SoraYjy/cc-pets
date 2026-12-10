// 回归夹具的页面执行器（回归机制第 1 步，Task 3）：一个长驻进程，用系统
// WebKit 加载真实页面，由 vitest 经 stdin / stdout 驱动（一行一条 JSON）。
//
// 设计约束（spec.md §1.6）：
//   • 零系统权限，且不得打扰使用者：窗口完全放在屏幕外（原点 −20000），
//     激活策略 .prohibited，永不成为关键窗。
//   • 页面必须被 WebKit 判为可见：窗口子类重写 occlusionState 恒返回可见。
//     否则 WebKit 把动画时间线冻结在 0，挂在动画回调上的清理永不执行，
//     定时器与几何断言都不可信。
//   • stdout 只写一行一条 JSON（协议）；诊断一律走 stderr。
//
// 协议
//   请求：{"id":N,"cmd":"load","url":…,"stub":…,"label":…,"w":…,"h":…}
//         {"id":N,"cmd":"eval","js":"<函数体，需 return>"}
//         {"id":N,"cmd":"snapshot","path":"/abs/x.png"}
//         {"id":N,"cmd":"quit"}
//   响应：{"id":N,"ok":true,"value":…} 或 {"id":N,"ok":false,"error":…}
//   事件：{"ev":"ready"}；{"ev":"navStart"|"navCommit"|"navFinish","t":<unix 秒>}
//         {"ev":"size","w":…,"h":…}（页面调用 set_size 时）
//
// 导航完成事件**不等于页面就绪**：实测它可能先于模块脚本执行到达。就绪
// 判定由调用方按条件等待（见 src/regress/fixture.ts 的 waitReady）。
//
// 运行：swift scripts/regress/page_runner.swift（由 src/regress/swift-runner.mjs 启动）

import Cocoa
import WebKit
import Foundation

final class AlwaysVisibleWindow: NSWindow {
  override var occlusionState: NSWindow.OcclusionState { [.visible] }
}

func emit(_ obj: [String: Any]) {
  if let d = try? JSONSerialization.data(withJSONObject: obj, options: []) {
    FileHandle.standardOutput.write(d)
    FileHandle.standardOutput.write(Data("\n".utf8))
  }
}

func nowStamp() -> Double { Date().timeIntervalSince1970 }

final class Runner: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
  var web: WKWebView!
  var host: AlwaysVisibleWindow!
  // 在途导航 → 请求号。按导航对象对应：新导航会取消在途的旧导航，单槽的
  // 「最近一次 load」会把旧导航的失败回给新请求（评审实证）。
  var pendingLoads: [ObjectIdentifier: Int] = [:]

  override init() {
    super.init()
    let cfg = WKWebViewConfiguration()
    cfg.userContentController.add(self, name: "size")
    web = WKWebView(frame: NSRect(x: 0, y: 0, width: 300, height: 140), configuration: cfg)
    web.setValue(false, forKey: "drawsBackground")
    web.navigationDelegate = self
    // 完全在所有显示器之外：orderFrontRegardless 不会把它带到使用者面前
    host = AlwaysVisibleWindow(
      contentRect: NSRect(x: -20000, y: -20000, width: 300, height: 140),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    host.isOpaque = false
    host.backgroundColor = .clear
    host.contentView = web
    host.orderFrontRegardless()
  }

  func setViewport(_ w: Double, _ h: Double) {
    web.frame = NSRect(x: 0, y: 0, width: w, height: h)
    host.setContentSize(NSSize(width: w, height: h))
  }

  // 页面侧桩把 set_size 转发到这里：真实应用里这一步由系统完成。
  // 载荷是 JS 数组 [w, h]，到 Swift 这边是 NSNumber 数组——用 NSNumber 取
  // doubleValue，不做 `[Double]` 整体桥接（形状不合时把原因写到 stderr，
  // 不静默吞掉：视口不改而测试照样跑，是最难察觉的空转）。
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    guard m.name == "size" else { return }
    let arr = m.body as? [Any]
    let w = arr?.count == 2 ? (arr?[0] as? NSNumber)?.doubleValue : nil
    let h = arr?.count == 2 ? (arr?[1] as? NSNumber)?.doubleValue : nil
    guard let w, let h, w > 0, h > 0 else {
      let why = "page_runner: size message ignored, body=\(String(describing: m.body)) type=\(type(of: m.body))\n"
      FileHandle.standardError.write(Data(why.utf8))
      return
    }
    setViewport(w, h)
    emit(["ev": "size", "w": w, "h": h])
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation n: WKNavigation!) {
    emit(["ev": "navStart", "t": nowStamp()])
  }
  func webView(_ webView: WKWebView, didCommit n: WKNavigation!) {
    emit(["ev": "navCommit", "t": nowStamp()])
  }
  func webView(_ webView: WKWebView, didFinish n: WKNavigation!) {
    emit(["ev": "navFinish", "t": nowStamp()])
    guard let n = n, let id = pendingLoads.removeValue(forKey: ObjectIdentifier(n)) else { return }
    emit([
      "id": id, "ok": true,
      "value": [
        "width": webView.frame.width, "height": webView.frame.height,
        "scaleFactor": host.backingScaleFactor,
      ],
    ])
  }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
    failLoad(n, e)
  }
  func webView(_ webView: WKWebView, didFail n: WKNavigation!, withError e: Error) {
    failLoad(n, e)
  }
  private func failLoad(_ n: WKNavigation?, _ e: Error) {
    guard let n = n, let id = pendingLoads.removeValue(forKey: ObjectIdentifier(n)) else { return }
    emit(["id": id, "ok": false, "error": "load failed: \(e)"])
  }

  func handle(_ o: [String: Any]) {
    guard let cmd = o["cmd"] as? String else { return }
    let id = (o["id"] as? Int) ?? -1
    switch cmd {
    case "load":
      let cc = web.configuration.userContentController
      cc.removeAllUserScripts()
      let label = (o["label"] as? String) ?? "page"
      let safeLabel = label.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) || $0 == "-" } ? label : "page"
      let stub = (o["stub"] as? String) ?? ""
      // 顺序即执行顺序：先标签，后桩（桩读 window.__REGRESS_LABEL__）
      cc.addUserScript(WKUserScript(
        source: "window.__REGRESS_LABEL__ = \"\(safeLabel)\";",
        injectionTime: .atDocumentStart, forMainFrameOnly: true
      ))
      if !stub.isEmpty {
        cc.addUserScript(WKUserScript(source: stub, injectionTime: .atDocumentStart, forMainFrameOnly: true))
      }
      setViewport((o["w"] as? Double) ?? 300, (o["h"] as? Double) ?? 140)
      // 在途的旧导航被新导航取代后，WebKit 不一定会回报它的失败（实测：连发两个
      // load，第一个没有任何回调）。先替旧请求结案，不让它挂到驱动的超时。
      for (key, oldId) in pendingLoads {
        emit(["id": oldId, "ok": false, "error": "load superseded by a newer load"])
        pendingLoads.removeValue(forKey: key)
      }
      guard let urlStr = o["url"] as? String, let url = URL(string: urlStr) else {
        emit(["id": id, "ok": false, "error": "load: bad url"]); return
      }
      if let nav = web.load(URLRequest(url: url)) {
        pendingLoads[ObjectIdentifier(nav)] = id
      } else {
        emit(["id": id, "ok": false, "error": "load failed: navigation did not start"])
      }

    case "eval":
      // 调用方给的是函数体；结果经 JSON 往返，undefined/null 一律为 null
      let body = (o["js"] as? String) ?? "return null"
      let js = "(function(){ return JSON.stringify({ v: (function(){" + body + "})() }) })()"
      web.evaluateJavaScript(js) { r, e in
        if let e = e { emit(["id": id, "ok": false, "error": "\(e)"]); return }
        let s = r as? String ?? "null"
        if let data = s.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
          emit(["id": id, "ok": true, "value": obj["v"] ?? NSNull()])
        } else {
          emit(["id": id, "ok": false, "error": "eval: non-serializable result"])
        }
      }

    case "snapshot":
      let path = (o["path"] as? String) ?? "/tmp/cc-pets-regress-snapshot.png"
      web.takeSnapshot(with: nil) { img, err in
        guard let img = img, let tiff = img.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else {
          emit(["id": id, "ok": false, "error": "snapshot failed: \(String(describing: err))"]); return
        }
        do {
          try png.write(to: URL(fileURLWithPath: path))
          emit(["id": id, "ok": true, "value": ["path": path, "px": [rep.pixelsWide, rep.pixelsHigh]]])
        } catch {
          emit(["id": id, "ok": false, "error": "snapshot write failed: \(error)"])
        }
      }

    case "quit":
      exit(0)

    default:
      emit(["id": id, "ok": false, "error": "unknown cmd \(cmd)"])
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let runner = Runner()
emit(["ev": "ready"])
// 指令读取放在独立线程：readLine() 阻塞等下一行，主线程跑应用循环
Thread.detachNewThread {
  while let line = readLine() {
    guard let data = line.data(using: .utf8),
          let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
    DispatchQueue.main.async { runner.handle(o) }
  }
  exit(0) // stdin 关闭
}
app.run()
