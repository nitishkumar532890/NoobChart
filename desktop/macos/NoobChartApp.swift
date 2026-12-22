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
        env["NC_VERSION"] = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "v.1.1.1.63"
        env["NC_PARENT_PID"] = "\(ProcessInfo.processInfo.processIdentifier)"
        env["NC_DEVICE_TIER"] = ChartWindowController.computeDeviceTier()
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
    private let ownsMessageHandler: Bool
    private var downloadDestURL: URL?

    static func deviceProfileDict() -> [String: Any] {
        let info = ProcessInfo.processInfo
        let ramGB = Double(info.physicalMemory) / (1024.0 * 1024.0 * 1024.0)
        let cores = info.activeProcessorCount
        let lowPower = info.isLowPowerModeEnabled
        let thermal: String
        switch info.thermalState {
        case .nominal: thermal = "nominal"
        case .fair: thermal = "fair"
        case .serious: thermal = "serious"
        case .critical: thermal = "critical"
        @unknown default: thermal = "nominal"
        }
        #if arch(arm64)
        let arch = "arm64"
        #else
        let arch = "x86_64"
        #endif
        let scale = Double(NSScreen.main?.backingScaleFactor ?? 2.0)
        return [
            "source": "native",
            "ramGB": (ramGB * 10).rounded() / 10,
            "cores": cores,
            "arch": arch,
            "lowPower": lowPower,
            "thermal": thermal,
            "backingScale": scale
        ]
    }

    static func computeDeviceTier() -> String {
        let p = deviceProfileDict()
        let ramGB = (p["ramGB"] as? Double) ?? 0
        let cores = (p["cores"] as? Int) ?? 0
        let lowPower = (p["lowPower"] as? Bool) ?? false
        let thermal = (p["thermal"] as? String) ?? "nominal"
        let arch = (p["arch"] as? String) ?? "x86_64"
        if lowPower || thermal == "serious" || thermal == "critical" || ramGB <= 6 || cores <= 4 {
            return "lite"
        }
        if thermal == "fair" {
            return "normal"
        }
        if ramGB >= 16 && (cores >= 10 || (arch == "arm64" && cores >= 8)) {
            return "ultra"
        }
        return "normal"
    }

    static func deviceProfileJson() -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: deviceProfileDict()),
              let str = String(data: data, encoding: .utf8) else { return "null" }
        return str
    }

    private static var bridgeScript: String {
        let profileJson = deviceProfileJson()
        return """
    (function() {
      if (!["https://www.noobchart.com", "https://noobchart.com"].includes(location.origin)) return;
      if (window.__NC_DESKTOP__) return;
      const version = "v.1.1.1.63";
      window.__NC_DESKTOP__ = { platform: "macos", arch: "x86_64", version: version, nativeTabs: true };
      window.__NC_DEVICE_PROFILE__ = \(profileJson);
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
      window.__ncDesktopOpenExternalLogin = function(nonce, loginUrl) {
        return callNative("openExternalLogin", { nonce: nonce, url: loginUrl });
      };
      window.__ncDesktopCancelLogin = function() {
        return callNative("cancelLogin");
      };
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
    }

    private static let runtimeScripts = ["device-tier", "sync-guard", "market-sessions", "symbol-icons", "fxcm-provider", "chart-runtime", "tv-replay", "tv-tools"].compactMap { name -> WKUserScript? in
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

    private static let localChartShellData: Data? = {
        guard let url = Bundle.main.url(forResource: "chart-standalone", withExtension: "html", subdirectory: "web-shell") else {
            return nil
        }
        return try? Data(contentsOf: url, options: .mappedIfSafe)
    }()

    private static let localChartCSP = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' data: blob: https://accounts.google.com https://apis.google.com https://static.cloudflareinsights.com; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://accounts.google.com; font-src 'self' data:; img-src 'self' data: https: blob:; connect-src 'self' https://feed.noobchart.com https://*.supabase.co wss://*.supabase.co https://api.binance.com https://api.binance.us https://fapi.binance.com wss://stream.binance.com:9443 wss://stream.binance.com wss://stream.binance.us:9443 wss://fstream.binance.com https://api.exchange.coinbase.com wss://ws-feed.exchange.coinbase.com https://api.kraken.com wss://ws.kraken.com https://api.hyperliquid.xyz wss://api.hyperliquid.xyz https://accounts.google.com https://cloudflareinsights.com http://127.0.0.1:45110 http://localhost:45110; frame-src 'self' https://accounts.google.com https://*.supabase.co; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"

    func reloadChart() {
        guard let url = webView.url else { return }
        webView.evaluateJavaScript("window.__ncFlushBeforeReload?.(); true") { [weak self] _, _ in
            guard let self, self.webView.url == url else { return }
            self.loadChartURL(url)
        }
    }

    func loadChartURL(_ targetURL: URL, forceLive: Bool = false) {
        let host = targetURL.host?.lowercased() ?? ""
        let isChart = (host == "www.noobchart.com" || host == "noobchart.com") &&
            (targetURL.path == "/chart" || targetURL.path == "/chart/")
        if !forceLive, isChart, let htmlData = ChartWindowController.localChartShellData,
           let resp = HTTPURLResponse(
                url: targetURL,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: [
                    "Content-Type": "text/html; charset=utf-8",
                    "Content-Security-Policy": ChartWindowController.localChartCSP,
                    "Cache-Control": "no-store",
                    "X-NoobChart-Shell": "bundled"
                ]
           ) {
            webView.loadSimulatedRequest(URLRequest(url: targetURL), response: resp, responseData: htmlData)
            return
        }
        let policy: URLRequest.CachePolicy = forceLive ? .reloadIgnoringLocalCacheData : .returnCacheDataElseLoad
        webView.load(URLRequest(url: targetURL, cachePolicy: policy, timeoutInterval: 30))
    }

    init(url: URL? = nil, configuration: WKWebViewConfiguration? = nil, isPopup: Bool = false) {
        let resolvedConfig = ChartWindowController.makeConfiguration(popupConfig: configuration)
        self.ownsMessageHandler = (configuration == nil)
        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: isPopup ? 520 : 1440, height: isPopup ? 720 : 900), configuration: resolvedConfig)
        wv.allowsBackForwardNavigationGestures = false
        wv.allowsMagnification = false
        wv.wantsLayer = true
        wv.layer?.contentsScale = NSScreen.main?.backingScaleFactor ?? 2.0
        wv.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) NoobChartDesktop/1.1.1.59 Safari/605.1.15"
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
        if configuration == nil {
            resolvedConfig.userContentController.removeScriptMessageHandler(forName: "ncDesktop")
            resolvedConfig.userContentController.add(self, name: "ncDesktop")
        }

        if let targetURL = url {
            loadChartURL(targetURL, forceLive: false)
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    deinit {
        if ownsMessageHandler {
            webView.configuration.userContentController.removeScriptMessageHandler(forName: "ncDesktop")
        }
    }

    var shouldRemoveMessageHandlerOnClose: Bool { ownsMessageHandler }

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

        if action == "openExternalLogin" {
            let nonce = payload["nonce"] as? String
            let urlStr = payload["url"] as? String
            startExternalLogin(nonce: nonce, loginUrlString: urlStr)
            resolveJs(reqId, json: "{}")
            return
        }
        if action == "browserLogin" { startExternalLogin(); resolveJs(reqId, json: "{}"); return }
        if action == "cancelLogin" { stopLogin(); resolveJs(reqId, json: "{}"); return }
        if action == "getBars", let key = payload["key"] as? String {
            let limit = (payload["limit"] as? Int) ?? 0
            var comps = URLComponents(string: "http://127.0.0.1:\(port)/bars")!
            comps.queryItems = [
                URLQueryItem(name: "key", value: key),
                URLQueryItem(name: "limit", value: "\(limit)")
            ]
            guard let reqUrl = comps.url else { resolveJs(reqId, json: "null"); return }
            var req = URLRequest(url: reqUrl, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6)
            req.setValue(LocalEngineSupervisor.shared.key, forHTTPHeaderField: "X-W2-Key")
            URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
                if let data = data, let text = String(data: data, encoding: .utf8) {
                    self?.resolveJs(reqId, json: text)
                } else {
                    self?.resolveJs(reqId, json: "null")
                }
            }.resume()
        } else if action == "putBars", let json = payload["json"] as? String {
            guard json.utf8.count <= 4 * 1024 * 1024,
                  let reqUrl = URL(string: "http://127.0.0.1:\(port)/bars"),
                  let data = json.data(using: .utf8) else { return }
            var req = URLRequest(url: reqUrl)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue(LocalEngineSupervisor.shared.key, forHTTPHeaderField: "X-W2-Key")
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
            url.queryItems=["op","symbol","tf","to","from","limit","anchor","since"].compactMap { name in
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
        if pendingDesktopLogin != nil {
            flushPendingDesktopLogin()
        }
    }

    private var loginTask: Task<Void, Never>?
    private var loginNonce = ""
    private var mintedLoginNonces: [String] = []
    private var lastBrowserLaunchAt: Date = .distantPast
    private var pendingDesktopLogin: (accessToken: String, refreshToken: String, nonce: String)?
    private var isFlushingLogin = false
    private var loginFlushRetries = 0

    private func isAuthUrl(_ url: URL) -> Bool {
        let host = (url.host ?? "").lowercased()
        let path = url.path.lowercased()
        if host.contains("accounts.google.com") || (host.hasSuffix(".supabase.co") && path.contains("/auth/")) {
            return true
        }
        if (host == "www.noobchart.com" || host == "noobchart.com") &&
            (path == "/login" || path == "/login.html" || path == "/signup" || path == "/signup.html") {
            return true
        }
        return false
    }

    private func isValidNonce(_ value: String) -> Bool {
        guard value.count >= 8 && value.count <= 128 else { return false }
        return value.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil
    }

    private func recordMintedNonce(_ nonce: String) {
        if let idx = mintedLoginNonces.firstIndex(of: nonce) {
            mintedLoginNonces.remove(at: idx)
        }
        mintedLoginNonces.append(nonce)
        if mintedLoginNonces.count > 10 {
            mintedLoginNonces.removeFirst(mintedLoginNonces.count - 10)
        }
    }

    func hasMintedNonce(_ nonce: String) -> Bool {
        mintedLoginNonces.contains(nonce)
    }

    private func handoff(_ route: String, _ nonce: String) async throws -> Data {
        let engine = LocalEngineSupervisor.shared
        guard engine.running else { throw URLError(.cannotConnectToHost) }
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(engine.port)/auth-\(route)")!, timeoutInterval: 4)
        request.httpMethod = "POST"
        request.setValue(engine.key, forHTTPHeaderField: "X-W2-Key")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["nonce": nonce])
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
        return data
    }

    func stopLogin(clearMinted: Bool = true) {
        loginTask?.cancel()
        loginTask = nil
        let old = loginNonce
        loginNonce = ""
        if clearMinted { mintedLoginNonces.removeAll() }
        if !old.isEmpty {
            Task { _ = try? await handoff("cancel", old) }
        }
    }

    func browserLogin() {
        startExternalLogin()
    }

    func startExternalLogin(nonce rawNonce: String? = nil, loginUrlString: String? = nil, nextPath: String? = nil) {
        let trimmedRaw = rawNonce?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let nonce = isValidNonce(trimmedRaw) ? trimmedRaw : UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let resolvedNext: String = {
            if let np = nextPath, !np.isEmpty, np.hasPrefix("/"), !np.hasPrefix("//") { return np }
            return "/chart"
        }()
        let targetStr: String
        if let s = loginUrlString, let parsed = URL(string: s),
           parsed.scheme?.lowercased() == "https",
           let host = parsed.host?.lowercased(), (host == "www.noobchart.com" || host == "noobchart.com") {
            var comps = URLComponents(url: parsed, resolvingAgainstBaseURL: false)
            var items = comps?.queryItems ?? []
            if let idx = items.firstIndex(where: { $0.name == "desktop_handoff" }) {
                items[idx] = URLQueryItem(name: "desktop_handoff", value: nonce)
            } else {
                items.append(URLQueryItem(name: "desktop_handoff", value: nonce))
            }
            comps?.queryItems = items
            targetStr = comps?.string ?? parsed.absoluteString
        } else {
            var comps = URLComponents(string: "https://www.noobchart.com/login")!
            comps.queryItems = [
                URLQueryItem(name: "desktop_handoff", value: nonce),
                URLQueryItem(name: "next", value: resolvedNext)
            ]
            targetStr = comps.string ?? "https://www.noobchart.com/login?desktop_handoff=\(nonce)&next=%2Fchart"
        }
        guard let targetURL = URL(string: targetStr) else { return }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let now = Date()
            let minGap: TimeInterval = isValidNonce(trimmedRaw) ? 0.45 : 1.2
            guard now.timeIntervalSince(self.lastBrowserLaunchAt) >= minGap || self.loginNonce != nonce else { return }

            self.stopLogin(clearMinted: false)
            self.pendingDesktopLogin = nil
            self.loginFlushRetries = 0
            self.loginNonce = nonce
            self.recordMintedNonce(nonce)
            self.lastBrowserLaunchAt = now

            // Ensure noobchart:// auth callback routes back to Worker 2 for this sign-in.
            AppDelegate.shared?.ensureUrlSchemeRegisteredToSelf()

            self.loginTask = Task { @MainActor [weak self] in
                guard let self = self else { return }
                // Prepare single-use handoff + ephemeral 127.0.0.1:45110 listener before opening browser.
                _ = try? await self.handoff("start", nonce)
                if Task.isCancelled || self.loginNonce != nonce { return }
                guard NSWorkspace.shared.open(targetURL) else {
                    if !Task.isCancelled, let win = self.window {
                        let alert = NSAlert()
                        alert.messageText = "Could not open browser"
                        alert.informativeText = "Please open https://www.noobchart.com/login in your default browser to sign in."
                        _ = await alert.beginSheetModal(for: win)
                    }
                    return
                }
                for _ in 0..<750 {
                    try? await Task.sleep(nanoseconds: 400_000_000)
                    if Task.isCancelled || self.loginNonce != nonce { return }
                    guard let data = try? await self.handoff("take", nonce), !data.isEmpty else { continue }
                    if Task.isCancelled || self.loginNonce != nonce { return }
                    guard let tokens = try? JSONSerialization.jsonObject(with: data) as? [String: String],
                          tokens["nonce"] == nonce,
                          let access = tokens["access_token"], !access.isEmpty,
                          let refresh = tokens["refresh_token"], !refresh.isEmpty else { continue }
                    AppDelegate.shared?.deliverDesktopLogin(
                        accessToken: access,
                        refreshToken: refresh,
                        nonce: nonce,
                        preferredController: self
                    )
                    return
                }
                if self.loginNonce == nonce {
                    self.stopLogin()
                }
            }
        }
    }

    func pollAuthHandoffOnce() {
        let nonce = loginNonce
        guard !nonce.isEmpty else { return }
        Task { @MainActor [weak self] in
            guard let self = self, self.loginNonce == nonce else { return }
            guard let data = try? await self.handoff("take", nonce), !data.isEmpty else { return }
            guard self.loginNonce == nonce,
                  let tokens = try? JSONSerialization.jsonObject(with: data) as? [String: String],
                  tokens["nonce"] == nonce,
                  let access = tokens["access_token"], !access.isEmpty,
                  let refresh = tokens["refresh_token"], !refresh.isEmpty else { return }
            AppDelegate.shared?.deliverDesktopLogin(
                accessToken: access,
                refreshToken: refresh,
                nonce: nonce,
                preferredController: self
            )
        }
    }

    func applyDesktopLogin(accessToken: String, refreshToken: String, nonce: String) {
        stopLogin()
        pendingDesktopLogin = (accessToken, refreshToken, nonce)
        loginFlushRetries = 0
        flushPendingDesktopLogin()
    }

    func syncSecondaryAfterPrimaryLogin() {
        stopLogin()
        pendingDesktopLogin = nil
        webView.evaluateJavaScript("""
        try {
          document.querySelectorAll('.nc-modal-backdrop').forEach(function(el){ el.hidden = true; });
          if (document.body) document.body.style.overflow = '';
          window.location.reload();
        } catch (_) {}
        """, completionHandler: nil)
    }

    private func flushPendingDesktopLogin() {
        guard !isFlushingLogin, let payload = pendingDesktopLogin else { return }
        isFlushingLogin = true
        let asyncFn = """
        if (!['https://www.noobchart.com', 'https://noobchart.com'].includes(location.origin)) {
          return { status: 'bad_origin', path: location.pathname || '' };
        }
        try {
          document.querySelectorAll('.nc-modal-backdrop').forEach(function(el){ el.hidden = true; });
          if (document.body) document.body.style.overflow = '';
        } catch (_) {}
        if (typeof window.__ncDesktopCompleteLogin !== 'function') {
          return { status: 'missing', path: location.pathname || '' };
        }
        const ok = await window.__ncDesktopCompleteLogin(tokens);
        try {
          document.querySelectorAll('.nc-modal-backdrop').forEach(function(el){ el.hidden = true; });
          if (document.body) document.body.style.overflow = '';
        } catch (_) {}
        let hasSession = false;
        try {
          for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (k && (k === 'noobchart_sb_auth_v1' || /^sb-.*-auth-token$/i.test(k))) {
              const raw = window.localStorage.getItem(k);
              if (raw && raw.includes(tokens.access_token)) {
                hasSession = true;
                break;
              }
            }
          }
        } catch (_) {}
        return {
          status: (ok && hasSession) ? 'ok' : (ok ? 'ok_unverified' : (hasSession ? 'ok' : 'failed')),
          path: location.pathname || ''
        };
        """
        let tokenDict: [String: String] = [
            "access_token": payload.accessToken,
            "refresh_token": payload.refreshToken,
            "nonce": payload.nonce
        ]
        webView.callAsyncJavaScript(
            asyncFn,
            arguments: ["tokens": tokenDict],
            in: nil,
            in: .page
        ) { [weak self] result in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.isFlushingLogin = false
                guard self.pendingDesktopLogin != nil else { return }
                let dict = (try? result.get()) as? [String: Any]
                let status = (dict?["status"] as? String) ?? "failed"
                let curPath = (dict?["path"] as? String) ?? ""

                if status == "ok" || status == "ok_unverified" {
                    self.pendingDesktopLogin = nil
                    self.loginFlushRetries = 0
                    NSApp.activate(ignoringOtherApps: true)
                    self.window?.makeKeyAndOrderFront(nil)
                    AppDelegate.shared?.didCompletePrimaryDesktopLogin(from: self)
                    return
                }

                if (status == "missing" || status == "bad_origin") && !curPath.hasPrefix("/chart") && curPath != "/login" {
                    if let chartUrl = URL(string: "https://www.noobchart.com/chart") {
                        self.loadChartURL(chartUrl, forceLive: false)
                    }
                    return
                }

                self.loginFlushRetries += 1
                let maxRetries = (status == "missing") ? 14 : 6
                if self.loginFlushRetries <= maxRetries {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
                        self?.flushPendingDesktopLogin()
                    }
                } else {
                    self.pendingDesktopLogin = nil
                    self.loginFlushRetries = 0
                    if let win = self.window {
                        let alert = NSAlert()
                        alert.messageText = "Sign-in did not finish"
                        alert.informativeText = "Try File → Sign In via Browser again. Keep this chart open until you return."
                        alert.beginSheetModal(for: win, completionHandler: nil)
                    }
                }
            }
        }
    }

    private func isAllowedWebViewUrl(_ url: URL) -> Bool {
        let scheme = (url.scheme ?? "").lowercased()
        if scheme == "about" || scheme == "blob" || scheme == "data" { return true }
        guard scheme == "https" else { return false }
        let host = (url.host ?? "").lowercased()
        return host == "www.noobchart.com" || host == "noobchart.com" ||
               host == "accounts.google.com" || host.hasSuffix(".supabase.co")
    }

    func pushDeviceProfile() {
        let json = ChartWindowController.deviceProfileJson()
        webView.evaluateJavaScript("window.__ncDeviceTier?.applyNativeProfile?.(\(json));", completionHandler: nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.navigationType == .reload, navigationAction.targetFrame?.isMainFrame == true,
           let url = navigationAction.request.url, ["www.noobchart.com","noobchart.com"].contains(url.host ?? ""),
           ["/chart","/chart/"].contains(url.path), ChartWindowController.localChartShellData != nil {
            decisionHandler(.cancel)
            reloadChart()
            return
        }
        if let url = navigationAction.request.url, navigationAction.targetFrame?.isMainFrame == true, isAuthUrl(url) {
            let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            let alreadyNonce = comps?.queryItems?.first(where: { $0.name == "desktop_handoff" })?.value
            let nextParam = comps?.queryItems?.first(where: { $0.name == "next" })?.value
            if let nonce = alreadyNonce, isValidNonce(nonce) {
                startExternalLogin(nonce: nonce, loginUrlString: url.absoluteString, nextPath: nextParam)
            } else {
                startExternalLogin(nextPath: nextParam)
            }
            decisionHandler(.cancel)
            return
        }
        if let url = navigationAction.request.url, navigationAction.targetFrame?.isMainFrame == true, !isAllowedWebViewUrl(url) {
            let s = (url.scheme ?? "").lowercased()
            if s == "https" || s == "http" {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, isAuthUrl(url) {
            let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            let nextParam = comps?.queryItems?.first(where: { $0.name == "next" })?.value
            startExternalLogin(nextPath: nextParam)
            return nil
        }
        if let url = navigationAction.request.url, !isAllowedWebViewUrl(url) {
            let s = (url.scheme ?? "").lowercased()
            if s == "https" || s == "http" {
                NSWorkspace.shared.open(url)
            }
            return nil
        }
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
        let rawBase = URL(fileURLWithPath: suggestedFilename).lastPathComponent
            .replacingOccurrences(of: "\\", with: "_")
            .trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        let safeName = rawBase.isEmpty ? "noobchart-download" : rawBase
        let dest = downloads?.appendingPathComponent(safeName)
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
    private var completedAuthNonces: Set<String> = []
    private let defaultURL = URL(string: "https://www.noobchart.com/chart")!

    func ensureUrlSchemeRegisteredToSelf() {
        guard let schemeUrl = URL(string: "noobchart://auth") else { return }
        let currentHandler = NSWorkspace.shared.urlForApplication(toOpen: schemeUrl)?.standardizedFileURL
        let myBundle = Bundle.main.bundleURL.standardizedFileURL
        if currentHandler == myBundle { return }
        let lsreg = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
        guard FileManager.default.isExecutableFile(atPath: lsreg) else { return }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: lsreg)
        proc.arguments = ["-f", myBundle.path]
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        try? proc.run()
    }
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
        DispatchQueue.global(qos: .utility).async { [weak self] in
            self?.ensureUrlSchemeRegisteredToSelf()
        }
        LocalEngineSupervisor.shared.start()
        buildMainMenu()
        NotificationCenter.default.addObserver(
            forName: NSApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self = self else { return }
            for wc in self.controllers {
                wc.pollAuthHandoffOnce()
            }
        }
        NotificationCenter.default.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self = self else { return }
            for wc in self.controllers { wc.pushDeviceProfile() }
        }
        NotificationCenter.default.addObserver(
            forName: NSNotification.Name.NSProcessInfoPowerStateDidChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self = self else { return }
            for wc in self.controllers { wc.pushDeviceProfile() }
        }
        openChartTab(inNewWindow: true)
        NSApp.activate(ignoringOtherApps: true)
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls {
            guard url.scheme?.lowercased() == "noobchart" else { continue }
            var comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            if (comps?.queryItems == nil || comps?.queryItems?.isEmpty == true),
               let frag = comps?.fragment, !frag.isEmpty {
                comps?.query = frag
            }
            let items = comps?.queryItems ?? []
            let access = items.first(where: { $0.name == "access_token" })?.value ?? ""
            let refresh = items.first(where: { $0.name == "refresh_token" })?.value ?? ""
            let nonce = items.first(where: { $0.name == "nonce" })?.value ?? ""
            guard !access.isEmpty, !refresh.isEmpty, nonce.count >= 8 else { continue }
            DispatchQueue.main.async {
                guard let initiator = self.controllers.first(where: { $0.hasMintedNonce(nonce) }) else { return }
                self.deliverDesktopLogin(accessToken: access, refreshToken: refresh, nonce: nonce, preferredController: initiator)
            }
            break
        }
    }

    func deliverDesktopLogin(accessToken: String, refreshToken: String, nonce: String, preferredController: ChartWindowController? = nil) {
        NSApp.activate(ignoringOtherApps: true)
        if !nonce.isEmpty && completedAuthNonces.contains(nonce) {
            for wc in controllers { wc.stopLogin() }
            (preferredController ?? controllers.first)?.window?.makeKeyAndOrderFront(nil)
            return
        }
        if !nonce.isEmpty {
            if completedAuthNonces.count >= 32 { completedAuthNonces.removeAll() }
            completedAuthNonces.insert(nonce)
        }
        guard let primary = preferredController ?? controllers.first else { return }
        for wc in controllers { wc.stopLogin() }
        primary.window?.makeKeyAndOrderFront(nil)
        primary.applyDesktopLogin(accessToken: accessToken, refreshToken: refreshToken, nonce: nonce)
    }

    func didCompletePrimaryDesktopLogin(from primary: ChartWindowController) {
        for wc in controllers where wc !== primary {
            wc.syncSecondaryAfterPrimaryLogin()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        LocalEngineSupervisor.shared.stop()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func ensureWindowVisibleOnScreen(_ win: NSWindow) {
        if win.isMiniaturized { win.deminiaturize(nil) }
        let frame = win.frame
        let onAnyScreen = NSScreen.screens.contains { screen in
            let hit = screen.visibleFrame.intersection(frame)
            return hit.width >= 80 && hit.height >= 80
        }
        if !onAnyScreen {
            win.center()
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag || controllers.isEmpty {
            if let existing = controllers.first, let win = existing.window {
                ensureWindowVisibleOnScreen(win)
                existing.showWindow(nil)
                win.makeKeyAndOrderFront(nil)
            } else {
                NotificationCenter.default.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self = self else { return }
            for wc in self.controllers { wc.pushDeviceProfile() }
        }
        NotificationCenter.default.addObserver(
            forName: NSNotification.Name.NSProcessInfoPowerStateDidChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self = self else { return }
            for wc in self.controllers { wc.pushDeviceProfile() }
        }
        openChartTab(inNewWindow: true)
            }
        } else if let win = controllers.first(where: { $0.window?.isVisible == true })?.window ?? controllers.first?.window {
            ensureWindowVisibleOnScreen(win)
            win.makeKeyAndOrderFront(nil)
        }
        NSApp.activate(ignoringOtherApps: true)
        return true
    }

    func registerWindowController(_ wc: ChartWindowController) {
        wc.window?.delegate = self
        controllers.append(wc)
    }

    func windowDidChangeBackingProperties(_ notification: Notification) {
        guard let win = notification.object as? NSWindow,
              let wc = win.windowController as? ChartWindowController else { return }
        wc.webView.layer?.contentsScale = win.backingScaleFactor
    }

    func windowWillClose(_ notification: Notification) {
        guard let closedWin = notification.object as? NSWindow else { return }
        if let wc = closedWin.windowController as? ChartWindowController {
            wc.stopLogin()
            if wc.shouldRemoveMessageHandlerOnClose {
                wc.webView.configuration.userContentController.removeScriptMessageHandler(forName: "ncDesktop")
            }
        }
        controllers.removeAll { $0.window === closedWin }
    }

    @objc func signIn(_ sender: Any?) {
        (controllers.first(where: { $0.webView == currentWebView() }) ?? controllers.first)?.startExternalLogin()
    }

    @objc func newTab(_ sender: Any?) {
        openChartTab(inNewWindow: false)
    }

    @objc func newWindow(_ sender: Any?) {
        let winId = "m\(Int(Date().timeIntervalSince1970 * 1000))"
        let url = URL(string: "https://www.noobchart.com/chart?nc_win=\(winId)")
        openChartTab(inNewWindow: true, customURL: url)
    }

    @objc func browseFXCM(_ sender: Any?) {
        currentWebView()?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('noobchart:open-symbol-search',{detail:{mode:'chart',initialQuery:'FXCM:'}}))",completionHandler:nil)
    }

    @objc func reloadPage(_ sender: Any?) {
        currentController()?.reloadChart()
    }

    @objc func hardReloadPage(_ sender: Any?) {
        guard let wc = currentController() else { return }
        purgeWebHttpCaches { [weak wc] in wc?.reloadChart() }
    }

    @objc func showAbout(_ sender: Any?) {
        let ver = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "v.1.1.1.63"
        let alert = NSAlert()
        alert.messageText = "NoobChart Worker 2 (Intel x86_64)"
        alert.informativeText = "Version \(ver)\nHybrid Native macOS WebKit/Metal + Instant Local Shell + SSD Bar Cache Engine."
        alert.runModal()
    }

    private func currentController() -> ChartWindowController? {
        (NSApp.keyWindow?.windowController as? ChartWindowController) ?? controllers.first
    }

    private func currentWebView() -> WKWebView? {
        currentController()?.webView
    }

    func openChartTab(inNewWindow: Bool, customURL: URL? = nil) {
        let wc = ChartWindowController(url: customURL ?? defaultURL)
        registerWindowController(wc)
        if !inNewWindow, let keyWin = NSApp.keyWindow, let tabWin = wc.window {
            keyWin.addTabbedWindow(tabWin, ordered: .above)
            ensureWindowVisibleOnScreen(tabWin)
            tabWin.makeKeyAndOrderFront(nil)
        } else {
            if let win = wc.window { ensureWindowVisibleOnScreen(win) }
            wc.showWindow(nil)
            wc.window?.makeKeyAndOrderFront(nil)
        }
        NSApp.activate(ignoringOtherApps: true)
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
