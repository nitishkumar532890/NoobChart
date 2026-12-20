import Cocoa
import WebKit

final class LocalEngineSupervisor {
    static let shared = LocalEngineSupervisor()
    private var process: Process?
    let key = UUID().uuidString + UUID().uuidString
    var running: Bool { process?.isRunning == true }
    let port = 45112

    func start() {
        guard process == nil else { return }
        guard let engineURL = Bundle.main.url(forResource: "mac-engine", withExtension: "mjs") else {
            return
        }
        let candidates = [
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin/node").path,
            "/usr/local/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/bin/node"
        ]
        guard let nodePath = candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
            return
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodePath)
        proc.arguments = [engineURL.path]
        var env = ProcessInfo.processInfo.environment
        env["NC_MAC_ENGINE_PORT"] = "\(port)"
        env["NC_W2_KEY"] = key
        env["NC_FXCM_DEMO"] = "1"
        env["NC_VERSION"] = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "v.1.1.1.23"
        proc.environment = env
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            self.process = proc
        } catch {
            NSLog("[NoobChart] Failed to start local Mac engine: \(error)")
        }
    }

    func stop() {
        if let process, process.isRunning { process.terminate() }
        process = nil
    }
}

final class ChartWindowController: NSWindowController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    let webView: WKWebView
    private var downloadDestURL: URL?
    private var tradeDock: NSView?
    private var tradeContext = TradeContext()
    private var isChartWindow = false
    private static let dockPreference = "Worker2ShowTradeDock"

    func showTrade(_ visible: Bool, remember: Bool = true) {
        guard isChartWindow, let host=window?.contentView else {return}
        if remember {UserDefaults.standard.set(visible, forKey:Self.dockPreference)}
        if visible && tradeDock == nil {
            let width: CGFloat = 326
            let dock=makeTradeView(context:tradeContext)
            dock.frame=NSRect(x:host.bounds.width-width,y:0,width:width,height:host.bounds.height)
            dock.autoresizingMask=[.height,.minXMargin]
            host.addSubview(dock)
            webView.frame=NSRect(x:0,y:0,width:host.bounds.width-width,height:host.bounds.height)
            tradeDock=dock
        } else if !visible, let dock=tradeDock {
            dock.removeFromSuperview()
            tradeDock=nil
            webView.frame=host.bounds
        }
        webView.evaluateJavaScript("window.__ncW2TradeState?.(\(visible ? "true":"false"))",completionHandler:nil)
    }
    func toggleTrade(){ showTrade(tradeDock == nil) }

    private static let bridgeScript: String = """
    (function() {
      if (!["https://www.noobchart.com", "https://noobchart.com"].includes(location.origin)) return;
      if (window.__NC_DESKTOP__) return;
      const version = "v.1.1.1.23";
      window.__NC_DESKTOP__ = { platform: "macos", arch: "x86_64", version: version, nativeTabs: true };
      const pending = new Map();
      let seq = 1;
      window.__ncDesktopResolve = function(id, payload) {
        const cb = pending.get(id);
        if (!cb) return;
        pending.delete(id);
        cb(payload || null);
      };
      function callNative(action, payload, timeoutMs) {
        return new Promise(function(resolve) {
          const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ncDesktop;
          if (!handler) { resolve(null); return; }
          const id = seq++;
          const timer = setTimeout(function() {
            if (pending.has(id)) { pending.delete(id); resolve(null); }
          }, typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : 180);
          pending.set(id, function(result) { clearTimeout(timer); resolve(result); });
          handler.postMessage({ id: id, action: action, payload: payload || {} });
        });
      }
      window.__ncNativeCall = callNative;
      window.__ncDesktopOpenExternalLogin = () => callNative("browserLogin");
      window.__ncDesktopCancelLogin = () => callNative("cancelLogin");
      window.__ncDesktopCache = {
        getBars: function(key, limit) {
          return callNative("getBars", { key: key, limit: limit || 0 });
        },
        putBars: function(key, bars) {
          if (!Array.isArray(bars) || !bars.length) return;
          const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ncDesktop;
          if (!handler || bars.length > 10000) return;
          // Send a single JSON string instead of bridging thousands of NSDictionary objects.
          const write = () => handler.postMessage({ id: 0, action: "putBars", payload: { json: JSON.stringify({key, bars}) } });
          if (window.requestIdleCallback) window.requestIdleCallback(write, { timeout: 1200 });
          else setTimeout(write, 100);
        }
      };
      window.__ncDesktopNewWindow = function(targetUrl) {
        const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ncDesktop;
        if (handler) handler.postMessage({ id: 0, action: "newWindow", payload: { url: targetUrl } });
      };
      document.addEventListener("DOMContentLoaded", function() {
        try {
          document.documentElement.style.overscrollBehavior = "none";
          document.body.style.overscrollBehavior = "none";
        } catch (e) {}
      });
    })();
    """

    private static let runtimeScripts = ["mt5-provider", "fxcm-provider", "chart-runtime"].compactMap { name -> WKUserScript? in
        guard let url = Bundle.main.url(forResource: name, withExtension: "js"),
              let js = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        return WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    static func makeConfiguration(popupConfig: WKWebViewConfiguration? = nil) -> WKWebViewConfiguration {
        let config = popupConfig ?? WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore.default()
        config.preferences.isElementFullscreenEnabled = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        if popupConfig == nil {
            let script = WKUserScript(source: bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            config.userContentController.addUserScript(script)
            for runtime in runtimeScripts { config.userContentController.addUserScript(runtime) }
        }
        return config
    }

    init(url: URL? = nil, configuration: WKWebViewConfiguration? = nil, isPopup: Bool = false) {
        let resolvedConfig = ChartWindowController.makeConfiguration(popupConfig: configuration)
        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: isPopup ? 520 : 1440, height: isPopup ? 720 : 900), configuration: resolvedConfig)
        wv.allowsBackForwardNavigationGestures = false
        wv.allowsMagnification = false
        wv.wantsLayer = true
        wv.layer?.contentsScale = NSScreen.main?.backingScaleFactor ?? 2.0
        wv.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) NoobChartDesktop/1.1.1.23 Safari/605.1.15"
        self.webView = wv

        let styleMask: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: isPopup ? 520 : 1440, height: isPopup ? 720 : 900),
            styleMask: styleMask,
            backing: .buffered,
            defer: false
        )
        win.backgroundColor = NSColor(calibratedRed: 0.043, green: 0.055, blue: 0.078, alpha: 1.0)
        wv.underPageBackgroundColor = NSColor(calibratedRed: 0.043, green: 0.055, blue: 0.078, alpha: 1.0)
        win.title = isPopup ? "NoobChart Sign In" : "NoobChart Worker 2"
        win.tabbingMode = isPopup ? .disallowed : .preferred
        win.collectionBehavior = [.fullScreenPrimary]
        if !isPopup && url == nil {
            win.setFrameAutosaveName("NoobChartMainWindow")
        }
        win.center()
        if !isPopup && url != nil {
            let f = win.frame
            win.setFrameOrigin(NSPoint(x: f.origin.x + 28, y: max(40, f.origin.y - 28)))
        }
        if isPopup { win.contentView=wv }
        else {
            let host=NSView(frame:win.contentLayoutRect)
            win.contentView=host
            win.contentMinSize=NSSize(width:840,height:510)
            wv.frame=host.bounds
            wv.autoresizingMask=[.width,.height]
            host.addSubview(wv)
        }
        super.init(window: win)
        isChartWindow = !isPopup
        tradeContext.close = { [weak self] in self?.showTrade(false) }
        tradeContext.visible = { [weak win] in win?.occlusionState.contains(.visible) == true && win?.isMainWindow == true }
        tradeContext.syncChart = { [weak self] in self?.webView.evaluateJavaScript("void window.__ncW2SyncNow?.(false)",completionHandler:nil) }

        wv.navigationDelegate = self
        wv.uiDelegate = self
        resolvedConfig.userContentController.removeScriptMessageHandler(forName: "ncDesktop")
        resolvedConfig.userContentController.add(self, name: "ncDesktop")

        if let targetURL = url {
            let policy: URLRequest.CachePolicy = (targetURL.path == "/chart" || targetURL.path == "/")
                ? .reloadIgnoringLocalCacheData
                : .useProtocolCachePolicy
            wv.load(URLRequest(url: targetURL, cachePolicy: policy, timeoutInterval: 30))
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    deinit {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "ncDesktop")
    }

    // MARK: - Local Mac Engine Bridge
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "ncDesktop",
              message.frameInfo.securityOrigin.protocol == "https",
              message.frameInfo.isMainFrame,
              let originHost = message.frameInfo.securityOrigin.host as String?,
              (originHost.lowercased() == "www.noobchart.com" || originHost.lowercased() == "noobchart.com"),
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }
        let reqId = (body["id"] as? Int) ?? 0
        let payload = (body["payload"] as? [String: Any]) ?? [:]
        let port = LocalEngineSupervisor.shared.port

        if ["chartInstrument","toggleTrade","tradePanel"].contains(action) {
            let instrument=payload["symbol"] as? String ?? ""
            if tradeContext.instrument != instrument { tradeContext.instrument=instrument }
            if action == "toggleTrade" { toggleTrade() }
            else if action == "tradePanel" { showTrade(true) }
            else if tradeDock == nil {
                showTrade(UserDefaults.standard.object(forKey:Self.dockPreference) as? Bool ?? true, remember:false)
            } else {showTrade(true,remember:false)}
            resolveJs(reqId,json:"true")
            return
        }
        if action == "browserLogin" { browserLogin(); return }
        if action == "cancelLogin" { stopLogin(); return }
        if action == "getBars", let key = payload["key"] as? String {
            let limit = (payload["limit"] as? Int) ?? 0
            var comps = URLComponents(string: "http://127.0.0.1:\(port)/bars")!
            comps.queryItems = [
                URLQueryItem(name: "key", value: key),
                URLQueryItem(name: "limit", value: "\(limit)")
            ]
            guard let reqUrl = comps.url else { resolveJs(reqId, json: "null"); return }
            URLSession.shared.dataTask(with: reqUrl) { [weak self] data, _, _ in
                if let data = data, let text = String(data: data, encoding: .utf8) {
                    self?.resolveJs(reqId, json: text)
                } else {
                    self?.resolveJs(reqId, json: "null")
                }
            }.resume()
        } else if action == "putBars", let json = payload["json"] as? String {
            guard let reqUrl = URL(string: "http://127.0.0.1:\(port)/bars"),
                  let data = json.data(using: .utf8) else { return }
            var req = URLRequest(url: reqUrl)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = data
            URLSession.shared.dataTask(with: req).resume()
        } else if action == "newWindow" {
            let urlStr = (payload["url"] as? String) ?? "https://www.noobchart.com/chart"
            if let target = URL(string: urlStr),
               target.scheme?.lowercased() == "https",
               let host = target.host?.lowercased(),
               (host == "www.noobchart.com" || host == "noobchart.com") {
                DispatchQueue.main.async {
                    AppDelegate.shared?.openChartTab(inNewWindow: true, customURL: target)
                }
            }
        } else if action == "fxcm" {
            var url=URLComponents(string:"http://127.0.0.1:\(port)/fxcm")!
            url.queryItems=["op","symbol","tf","to","since"].compactMap { name in
                guard let text=payload[name] as? String,text.utf8.count<=512 else {return nil}
                return URLQueryItem(name:name,value:text)
            }
            guard let target=url.url else {resolveJs(reqId,json:"null");return}
            var request=URLRequest(url:target,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:19)
            request.setValue(LocalEngineSupervisor.shared.key,forHTTPHeaderField:"X-W2-Key")
            URLSession.shared.dataTask(with:request){[weak self] data,_,_ in
                self?.resolveJs(reqId,json:data.flatMap{String(data:$0,encoding:.utf8)} ?? "null")
            }.resume()
        } else if action == "mt5Status" {
            proxyEngineGet("http://127.0.0.1:\(port)/mt5/status", timeout: 5, reqId: reqId)
        } else if action == "mt5Connect" {
            proxyEnginePost("http://127.0.0.1:\(port)/mt5/connect", body: [:], timeout: 35, reqId: reqId)
        } else if action == "mt5Symbols" {
            let refresh = (payload["refresh"] as? Bool) == true ? "1" : "0"
            proxyEngineGet("http://127.0.0.1:\(port)/mt5/symbols?refresh=\(refresh)", timeout: 9, reqId: reqId)
        } else if action == "mt5Quotes" {
            let syms = (payload["symbols"] as? [String])?.joined(separator: ",") ?? ""
            var comps = URLComponents(string: "http://127.0.0.1:\(port)/mt5/quotes")!
            if !syms.isEmpty { comps.queryItems = [URLQueryItem(name: "symbols", value: syms)] }
            proxyEngineGet(comps.url?.absoluteString ?? "http://127.0.0.1:\(port)/mt5/quotes", timeout: 5, reqId: reqId)
        } else if action == "mt5Watch" {
            let syms = (payload["symbols"] as? [String]) ?? []
            proxyEnginePost("http://127.0.0.1:\(port)/mt5/watch", body: ["symbols": syms], timeout: 5, reqId: reqId)
        } else if action == "mt5Bars", let sym = payload["symbol"] as? String {
            let tf = (payload["tf"] as? String) ?? "15"
            let limit = min(10001, max(1, (payload["limit"] as? Int) ?? 350))
            var comps = URLComponents(string: "http://127.0.0.1:\(port)/mt5/bars")!
            var qItems = [
                URLQueryItem(name: "symbol", value: sym),
                URLQueryItem(name: "tf", value: tf),
                URLQueryItem(name: "limit", value: "\(limit)")
            ]
            if let fromNum = payload["from"] as? Double, fromNum.isFinite, abs(fromNum) < 1e16 {
                qItems.append(URLQueryItem(name: "from", value: "\(Int64(fromNum))"))
            }
            if let toNum = payload["to"] as? Double, toNum.isFinite, abs(toNum) < 1e16 {
                qItems.append(URLQueryItem(name: "to", value: "\(Int64(toNum))"))
            }
            comps.queryItems = qItems
            if let urlStr = comps.url?.absoluteString {
                proxyEngineGet(urlStr, timeout: 25, reqId: reqId)
            } else {
                resolveJs(reqId, json: "null")
            }
        }
    }

    private func proxyEngineGet(_ urlString: String, timeout: TimeInterval, reqId: Int) {
        guard let url = URL(string: urlString) else { resolveJs(reqId, json: "null"); return }
        let req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
            if let data = data, let text = String(data: data, encoding: .utf8) {
                self?.resolveJs(reqId, json: text)
            } else {
                self?.resolveJs(reqId, json: "null")
            }
        }.resume()
    }

    private func proxyEnginePost(_ urlString: String, body: [String: Any], timeout: TimeInterval, reqId: Int) {
        guard let url = URL(string: urlString),
              let data = try? JSONSerialization.data(withJSONObject: body) else {
            resolveJs(reqId, json: "null")
            return
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = data
        URLSession.shared.dataTask(with: req) { [weak self] respData, _, _ in
            if let respData = respData, let text = String(data: respData, encoding: .utf8) {
                self?.resolveJs(reqId, json: text)
            } else {
                self?.resolveJs(reqId, json: "null")
            }
        }.resume()
    }

    private func resolveJs(_ reqId: Int, json: String) {
        let trimmed = json.trimmingCharacters(in: .whitespacesAndNewlines)
        let safeJson = (trimmed == "null" || trimmed.hasPrefix("{") || trimmed.hasPrefix("[")) ? trimmed : "null"
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript("window.__ncDesktopResolve && window.__ncDesktopResolve(\(reqId), \(safeJson));", completionHandler: nil)
        }
    }

    // MARK: - Window Titles, OAuth Popups & Downloads
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let title = webView.title, !title.isEmpty {
            window?.title = title + " · Worker 2"
        }
    }

    private var loginTask: Task<Void,Never>?
    private var loginNonce = ""
    private func handoff(_ route: String, _ nonce: String) async throws -> Data {
        let engine = LocalEngineSupervisor.shared
        guard engine.running else { throw URLError(.cannotConnectToHost) }
        var request = URLRequest(url:URL(string:"http://127.0.0.1:\(engine.port)/auth-\(route)")!, timeoutInterval:4)
        request.httpMethod = "POST"
        request.setValue(engine.key, forHTTPHeaderField:"X-W2-Key")
        request.httpBody = try JSONEncoder().encode(["nonce":nonce])
        let (data,response) = try await URLSession.shared.data(for:request)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {throw URLError(.badServerResponse)}
        return data
    }
    func stopLogin() {
        loginTask?.cancel()
        let old = loginNonce
        loginNonce = ""
        if !old.isEmpty { Task { _ = try? await handoff("cancel",old) } }
    }
    func browserLogin() {
        stopLogin()
        let nonce = UUID().uuidString.replacingOccurrences(of:"-",with:"")
        loginNonce = nonce
        loginTask = Task { @MainActor [weak self] in
            do {
                _ = try await self?.handoff("start",nonce)
                try Task.checkCancellation()
                guard self != nil, let url = URL(string:"http://127.0.0.1:45112/login?desktop_handoff=\(nonce)&next=/chart"),
                      NSWorkspace.shared.open(url) else { throw URLError(.badURL) }
                for _ in 0..<300 {
                    try await Task.sleep(nanoseconds:1_000_000_000)
                    guard let self, let win=self.window, self.loginNonce == nonce else {return}
                    let data = try await self.handoff("take",nonce)
                    if data.isEmpty {continue}
                    try Task.checkCancellation()
                    guard let tokens = try JSONSerialization.jsonObject(with:data) as? [String:String], tokens["nonce"] == nonce,
                          let target = self.webView.url, target.scheme=="https", ["www.noobchart.com","noobchart.com"].contains(target.host ?? "") else {throw URLError(.badURL)}
                    let result = try await self.webView.callAsyncJavaScript("""
                      if(!['https://www.noobchart.com','https://noobchart.com'].includes(location.origin)) return false;
                      return await window.__ncDesktopCompleteLogin?.(tokens);
                      """,arguments:["tokens":tokens],in:nil,contentWorld:.page)
                    guard result as? Bool == true else {throw URLError(.userAuthenticationRequired)}
                    self.loginNonce = ""
                    NSApp.activate(ignoringOtherApps:true)
                    win.makeKeyAndOrderFront(nil)
                    return
                }
                throw URLError(.timedOut)
            } catch {
                guard !Task.isCancelled, let win=self?.window else { return }
                let alert=NSAlert()
                alert.messageText="Sign-in did not finish"
                alert.informativeText="Try File → Sign In via Browser again. Keep this chart open until you return."
                _ = await alert.beginSheetModal(for:win)
            }
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil {
            let popup = ChartWindowController(url: navigationAction.request.url, configuration: configuration, isPopup: true)
            popup.showWindow(self)
            AppDelegate.shared?.registerWindowController(popup)
            return popup.webView
        }
        return nil
    }

    func webViewDidClose(_ webView: WKWebView) {
        window?.close()
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        if let win = window {
            alert.beginSheetModal(for: win) { _ in completionHandler() }
        } else {
            alert.runModal()
            completionHandler()
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        if let win = window {
            alert.beginSheetModal(for: win) { resp in completionHandler(resp == .alertFirstButtonReturn) }
        } else {
            completionHandler(alert.runModal() == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.canShowMIMEType {
            decisionHandler(.allow)
        } else {
            decisionHandler(.download)
        }
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let downloads = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        let dest = downloads?.appendingPathComponent(suggestedFilename)
        self.downloadDestURL = dest
        completionHandler(dest)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let url = downloadDestURL {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    static weak var shared: AppDelegate?
    private var controllers: [ChartWindowController] = []
    private let defaultURL = URL(string: "https://www.noobchart.com/chart")!
    private var mt5TickTimer: Timer?
    private var mt5TickInFlight = false
    private var mt5LastTickSeq = 0
    private var nextStatusPoll: TimeInterval = 0
    private var mt5LastConnectedState: Bool? = nil
    private var mt5LastSymbolCount: Int = -1
    private var lastQuoteFresh = false

    private func startMt5TickRelay() {
        mt5TickTimer?.invalidate()
        let interval: TimeInterval = mt5LastConnectedState == false ? 1.5 : (NSApp.isActive ? 0.035 : 0.4)
        let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
            self?.pollMt5TicksOnce()
            if self?.mt5TickInFlight == false { self?.startMt5TickRelay() }
        }
        timer.tolerance = interval * 0.1
        RunLoop.main.add(timer, forMode: .common)
        mt5TickTimer = timer
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        nextStatusPoll = 0
        pollMt5TicksOnce()
        startMt5TickRelay()
    }

    private func pollMt5TicksOnce() {
        guard !mt5TickInFlight, !controllers.isEmpty else { return }
        mt5TickInFlight = true
        let now = ProcessInfo.processInfo.systemUptime
        let wantStatus = (now >= nextStatusPoll || mt5LastConnectedState != true) ? 1 : 0
        if wantStatus == 1 { nextStatusPoll = now + 2.5 }
        let port = LocalEngineSupervisor.shared.port
        guard let url = URL(string: "http://127.0.0.1:\(port)/mt5/poll-ticks?since=\(mt5LastTickSeq)&wait=1&status=\(wantStatus)") else {
            mt5TickInFlight = false
            return
        }
        let req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 2.0)
        URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
            // Decode on the session queue. Only hand finished scripts to WebKit on main.
            let obj = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            let seq = obj?["seq"] as? Int
            var tickScript: String?
            if let ticks = obj?["ticks"] as? [[String: Any]], !ticks.isEmpty,
               let buf = try? JSONSerialization.data(withJSONObject: ticks),
               let json = String(data: buf, encoding: .utf8) {
                tickScript = "window.__ncMt5PushTicks?.(\(json));"
            }
            let status = obj?["status"] as? [String: Any]
            let script = tickScript
            DispatchQueue.main.async {
                guard let self else { return }
                self.mt5TickInFlight = false
                self.startMt5TickRelay()
                if let seq { self.mt5LastTickSeq = seq }
                var js = script ?? ""
                if let status {
                    let connected = status["connected"] as? Bool ?? false
                    let count = status["symbolCount"] as? Int ?? 0
                    let identity = "\(status["server"] ?? "")|\(status["login"] ?? "")|\(status["serverOffsetSec"] ?? "")"
                    let fresh = (status["lastTickAt"] as? Double).map { abs(Date().timeIntervalSince1970 - $0/1000)<15 } ?? false
                    if self.lastQuoteFresh != fresh || self.mt5LastConnectedState != connected || self.mt5LastSymbolCount != count || self.lastIdentity != identity {
                        self.lastQuoteFresh = fresh
                        self.mt5LastConnectedState = connected
                        self.mt5LastSymbolCount = count
                        self.lastIdentity = identity
                        if let buf = try? JSONSerialization.data(withJSONObject: status),
                           let json = String(data: buf, encoding: .utf8) {
                            js = "window.__ncMt5UpdateStatus?.(\(json));" + js
                        }
                    }
                }
                guard !js.isEmpty else { return }
                for wc in self.controllers {
                    guard let url = wc.webView.url, url.scheme == "https",
                          ["www.noobchart.com", "noobchart.com"].contains(url.host ?? ""),
                          url.path.hasPrefix("/chart") else { continue }
                    wc.webView.evaluateJavaScript(js, completionHandler: nil)
                }
            }
        }.resume()
    }

    private var lastIdentity = ""

    private func purgeWebHttpCaches(completion: (() -> Void)? = nil) {
        URLCache.shared.removeAllCachedResponses()
        // Clear HTTP/JS/Fetch/Disk caches while preserving Cookies, LocalStorage, and IndexedDB login/workspace state.
        let volatileTypes: Set<String> = [
            WKWebsiteDataTypeDiskCache,
            WKWebsiteDataTypeMemoryCache,
            WKWebsiteDataTypeFetchCache,
            WKWebsiteDataTypeOfflineWebApplicationCache
        ]
        WKWebsiteDataStore.default().removeData(ofTypes: volatileTypes, modifiedSince: .distantPast) {
            DispatchQueue.main.async {
                completion?()
            }
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        AppDelegate.shared = self
        let cachePath = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("com.noobchart.desktop.worker2/urlcache").path
        URLCache.shared = URLCache(memoryCapacity: 16 * 1024 * 1024, diskCapacity: 64 * 1024 * 1024, diskPath: cachePath)
        LocalEngineSupervisor.shared.start()
        startMt5TickRelay()
        buildMainMenu()
        openChartTab(inNewWindow: true)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        mt5TickTimer?.invalidate()
        mt5TickTimer = nil
        LocalEngineSupervisor.shared.stop()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func registerWindowController(_ wc: ChartWindowController) {
        wc.window?.delegate = self
        controllers.append(wc)
    }

    func windowWillClose(_ notification: Notification) {
        guard let closedWin = notification.object as? NSWindow else { return }
        if let wc = closedWin.windowController as? ChartWindowController {
            wc.stopLogin()
            wc.webView.configuration.userContentController.removeScriptMessageHandler(forName: "ncDesktop")
        }
        controllers.removeAll { $0.window === closedWin }
    }

    @objc func signIn(_ sender: Any?) {
        controllers.first(where: { $0.webView == currentWebView() })?.browserLogin()
    }

    @objc func newTab(_ sender: Any?) {
        openChartTab(inNewWindow: false)
    }

    @objc func newWindow(_ sender: Any?) {
        let winId = "m\(Int(Date().timeIntervalSince1970 * 1000))"
        let url = URL(string: "https://www.noobchart.com/chart?nc_win=\(winId)&global_sync=0")
        openChartTab(inNewWindow: true, customURL: url)
    }

    @objc func reloadPage(_ sender: Any?) {
        purgeWebHttpCaches { [weak self] in
            self?.currentWebView()?.reloadFromOrigin()
        }
    }

    @objc func hardReloadPage(_ sender: Any?) {
        currentWebView()?.reloadFromOrigin()
    }

    @MainActor @objc func tradePanel(_ sender: Any?) {
        (NSApp.keyWindow?.windowController as? ChartWindowController)?.toggleTrade()
    }

    @objc func connectMt5Menu(_ sender: Any?) {
        currentWebView()?.evaluateJavaScript("window.__ncMt5ConnectAndOpenSearch && window.__ncMt5ConnectAndOpenSearch();", completionHandler: nil)
    }

    @objc func browseMt5PairsMenu(_ sender: Any?) {
        currentWebView()?.evaluateJavaScript("window.__ncMt5OpenSearch && window.__ncMt5OpenSearch('MT5:');", completionHandler: nil)
    }

    @objc func refreshMt5SymbolsMenu(_ sender: Any?) {
        currentWebView()?.evaluateJavaScript("window.__ncMt5RefreshSymbols && window.__ncMt5RefreshSymbols();", completionHandler: nil)
    }

    @objc func showAbout(_ sender: Any?) {
        let ver = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "v.1.1.1.23"
        let alert = NSAlert()
        alert.messageText = "NoobChart Worker 2 (Intel x86_64)"
        alert.informativeText = "Version \(ver)\nHybrid Native macOS WebKit/Metal + Local Mac SSD Bar Cache Engine."
        alert.runModal()
    }

    private func currentWebView() -> WKWebView? {
        (NSApp.keyWindow?.windowController as? ChartWindowController)?.webView
    }

    func openChartTab(inNewWindow: Bool, customURL: URL? = nil) {
        let wc = ChartWindowController(url: customURL ?? defaultURL)
        registerWindowController(wc)
        if !inNewWindow, let keyWin = NSApp.keyWindow, let tabWin = wc.window {
            keyWin.addTabbedWindow(tabWin, ordered: .above)
            tabWin.makeKeyAndOrderFront(nil)
        } else {
            wc.showWindow(nil)
            wc.window?.makeKeyAndOrderFront(nil)
        }
    }

    private func buildMainMenu() {
        let mainMenu = NSMenu()
        NSApp.mainMenu = mainMenu

        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appItem.submenu = appMenu
        appMenu.addItem(withTitle: "About NoobChart", action: #selector(showAbout(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Hide NoobChart", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Quit NoobChart", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let fileItem = NSMenuItem()
        mainMenu.addItem(fileItem)
        let fileMenu = NSMenu(title: "File")
        fileItem.submenu = fileMenu
        fileMenu.addItem(withTitle: "Sign In via Browser…", action: #selector(signIn(_:)), keyEquivalent: "")
        fileMenu.addItem(withTitle: "New Chart Tab", action: #selector(newTab(_:)), keyEquivalent: "t")
        fileMenu.addItem(withTitle: "New Chart Window", action: #selector(newWindow(_:)), keyEquivalent: "n")
        fileMenu.addItem(NSMenuItem.separator())
        fileMenu.addItem(withTitle: "Close Tab", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")

        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "Edit")
        editItem.submenu = editMenu
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

        let viewItem = NSMenuItem()
        mainMenu.addItem(viewItem)
        let viewMenu = NSMenu(title: "View")
        viewItem.submenu = viewMenu
        viewMenu.addItem(withTitle: "Reload Chart", action: #selector(reloadPage(_:)), keyEquivalent: "r")
        viewMenu.addItem(withTitle: "Hard Reload Chart", action: #selector(hardReloadPage(_:)), keyEquivalent: "R")
        viewMenu.addItem(NSMenuItem.separator())
        viewMenu.addItem(withTitle: "Toggle Tab Bar", action: #selector(NSWindow.toggleTabBar(_:)), keyEquivalent: "")
        viewMenu.addItem(withTitle: "Toggle Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")

        let winItem = NSMenuItem()
        mainMenu.addItem(winItem)
        let winMenu = NSMenu(title: "Window")
        winItem.submenu = winMenu
        NSApp.windowsMenu = winMenu
        winMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        winMenu.addItem(withTitle: "Merge All Windows", action: #selector(NSWindow.mergeAllWindows(_:)), keyEquivalent: "")

        let mt5Item = NSMenuItem()
        mainMenu.addItem(mt5Item)
        let mt5Menu = NSMenu(title: "MetaTrader 5")
        mt5Item.submenu = mt5Menu
        mt5Menu.addItem(withTitle: "Show / Hide Trade", action: #selector(tradePanel(_:)), keyEquivalent: "t").keyEquivalentModifierMask = [.command,.shift]
        mt5Menu.addItem(withTitle: "Connect MetaTrader 5…", action: #selector(connectMt5Menu(_:)), keyEquivalent: "")
        mt5Menu.addItem(withTitle: "Browse All MT5 Pairs…", action: #selector(browseMt5PairsMenu(_:)), keyEquivalent: "")
        mt5Menu.addItem(withTitle: "Refresh MT5 Symbols", action: #selector(refreshMt5SymbolsMenu(_:)), keyEquivalent: "")
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
