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
        env["NC_VERSION"] = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "v.1.1.1.24"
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

    private static let bridgeScript: String = """
    (function() {
      if (!["https://www.noobchart.com", "https://noobchart.com"].includes(location.origin)) return;
      if (window.__NC_DESKTOP__) return;
      const version = "v.1.1.1.24";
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

    private static let runtimeScripts = ["market-sessions", "fxcm-provider", "chart-runtime"].compactMap { name -> WKUserScript? in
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
        wv.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) NoobChartDesktop/1.1.1.24 Safari/605.1.15"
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

        if action == "browserLogin" { browserLogin(); resolveJs(reqId,json:"{}"); return }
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
        }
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
                    // The hosted workspace may reload as soon as Supabase saves its session.
                    // Only treat that navigation as success if this exact session was persisted.
                    let result = try? await self.webView.callAsyncJavaScript("""
                      if(!['https://www.noobchart.com','https://noobchart.com'].includes(location.origin)) return false;
                      for(let i=0;i<50&&!window.__ncDesktopCompleteLogin;i++)await new Promise(done=>setTimeout(done,100));
                      return await window.__ncDesktopCompleteLogin?.(tokens);
                      """,arguments:["tokens":tokens],in:nil,contentWorld:.page)
                    if result as? Bool != true {
                        try await Task.sleep(nanoseconds: 650_000_000)
                        try Task.checkCancellation()
                        guard let current=self.webView.url, current.scheme=="https", current.host==target.host else { throw URLError(.badURL) }
                        let saved=try await self.webView.callAsyncJavaScript("""
                          if(!['https://www.noobchart.com','https://noobchart.com'].includes(location.origin))return false;
                          const session=JSON.parse(localStorage.getItem('noobchart_sb_auth_v1')||'null');
                          return !!session?.user?.id && session.access_token===tokens.access_token;
                          """,arguments:["tokens":tokens],in:nil,contentWorld:.page)
                        guard saved as? Bool == true else {throw URLError(.userAuthenticationRequired)}
                    }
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
        buildMainMenu()
        openChartTab(inNewWindow: true)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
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

    @objc func browseFXCM(_ sender: Any?) {
        currentWebView()?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('noobchart:open-symbol-search',{detail:{mode:'chart',initialQuery:'FXCM:'}}))",completionHandler:nil)
    }

    @objc func reloadPage(_ sender: Any?) {
        purgeWebHttpCaches { [weak self] in
            self?.currentWebView()?.reloadFromOrigin()
        }
    }

    @objc func hardReloadPage(_ sender: Any?) {
        currentWebView()?.reloadFromOrigin()
    }

    @objc func showAbout(_ sender: Any?) {
        let ver = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "v.1.1.1.24"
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
        viewMenu.addItem(withTitle: "Browse FXCM Symbols…", action: #selector(browseFXCM(_:)), keyEquivalent: "")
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

    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
