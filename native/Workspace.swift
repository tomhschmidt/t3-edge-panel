import AppKit
import WebKit

func webOrigin(_ url: URL) -> String? {
    guard let scheme = url.scheme?.lowercased(), ["https","http"].contains(scheme),
          let name = url.host?.lowercased(), !name.isEmpty, url.user == nil, url.password == nil else { return nil }
    let suffix: String
    if let port = url.port, !(scheme == "https" && port == 443 || scheme == "http" && port == 80) { suffix = ":\(port)" } else { suffix = "" }
    return "\(scheme)://\(name)\(suffix)"
}

struct WorkspaceGrant {
    let url: URL
    let origin: String
    let environment: String
    let cookie: HTTPCookie
    init(_ payload: Any) throws {
        guard let data = payload as? Fields,
              let rawURL = data["url"] as? String, let url = URL(string: rawURL),
              let origin = webOrigin(url),
              let specified = data["origin"] as? String, let originURL = URL(string: specified),
              webOrigin(originURL) == origin,
              let env = data["environmentId"] as? String, !env.isEmpty,
              let dataCookie = data["cookie"] as? Fields,
              let name = dataCookie["name"] as? String, !name.isEmpty,
              name.range(of: #"^[A-Za-z0-9_.-]+$"#, options: .regularExpression) != nil,
              let value = dataCookie["value"] as? String, !value.isEmpty,
              value.unicodeScalars.allSatisfy({ $0.value >= 0x21 && $0.value <= 0x7e && ![34,44,59,92].contains($0.value) }) else {
            throw PanelError("T3 did not return a valid workspace session.")
        }
        let path = dataCookie["path"] as? String ?? "/"
        guard path.hasPrefix("/"), !path.contains(";"), path.rangeOfCharacter(from: .controlCharacters) == nil else {
            throw PanelError("T3 returned an invalid workspace cookie path.")
        }
        let secure = (dataCookie["secure"] as? Bool) == true || url.scheme == "https"
        let header = "\(name)=\(value); Path=\(path); HttpOnly" + (secure ? "; Secure" : "")
        guard let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie":header], for: url).first,
              cookie.isHTTPOnly else { throw PanelError("The T3 workspace session could not be initialized.") }
        self.url = url; self.origin = origin; self.environment = env; self.cookie = cookie
    }
    var publicInfo: Fields { ["url":url.absoluteString, "origin":origin, "environmentId":environment] }
}

private final class KeyButton: NSButton {
    override var acceptsFirstResponder: Bool { false }
}

final class Workspace: NSObject, WKNavigationDelegate, WKUIDelegate {
    let root = NSView()
    private let chrome = NSStackView()
    private let keyboard = NSStackView()
    private let status = NSTextField(labelWithString: "")
    private let web: WKWebView
    private let grant: WorkspaceGrant
    private var closed = false
    private var symbols = false, upper = false
    private var loadGeneration = 0
    private var retryButton: NSButton!
    private var keyButton: NSButton!
    var onClose: () -> Void = {}
    var onVardek: () -> Void = {}
    var emit: (Fields) -> Void = { _ in }

    init(_ grant: WorkspaceGrant, store: WKWebsiteDataStore) {
        self.grant = grant
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        if let script = Bundle.main.url(forResource: "touch-scroll", withExtension: "js", subdirectory: "ui"),
           let source = try? String(contentsOf: script, encoding: .utf8) {
            // A DOM-only gesture handler in an isolated JavaScript world. The
            // authenticated workspace never receives a native message handler.
            config.userContentController.addUserScript(WKUserScript(source: source,
                injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .defaultClient))
        }
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        root.wantsLayer = true
        root.layer?.backgroundColor = NSColor(red: 0.046, green: 0.055, blue: 0.08, alpha: 1).cgColor
        root.appearance = NSAppearance(named: .darkAqua)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        chrome.orientation = .horizontal; chrome.spacing = 10
        chrome.edgeInsets = NSEdgeInsets(top: 4, left: 12, bottom: 4, right: 12)
        chrome.addArrangedSubview(button("Back to panel", #selector(closePanel)))
        keyButton = button("Keyboard", #selector(toggleKeyboard))
        chrome.addArrangedSubview(keyButton)
        chrome.addArrangedSubview(button("Back to Vardek", #selector(returnToVardek)))
        status.textColor = .secondaryLabelColor
        status.lineBreakMode = .byTruncatingTail
        chrome.addArrangedSubview(status)
        retryButton = button("Retry", #selector(reload)); retryButton.isHidden = true
        chrome.addArrangedSubview(retryButton)
        chrome.addArrangedSubview(NSView())
        let main = NSStackView(views: [chrome, web, keyboard])
        main.orientation = .vertical; main.spacing = 0; main.alignment = .width
        main.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(main)
        keyboard.orientation = .vertical; keyboard.spacing = 3; keyboard.alignment = .width; keyboard.isHidden = true
        keyboard.edgeInsets = NSEdgeInsets(top: 4, left: 6, bottom: 4, right: 6)
        NSLayoutConstraint.activate([
            main.leadingAnchor.constraint(equalTo: root.leadingAnchor), main.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            main.topAnchor.constraint(equalTo: root.topAnchor), main.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            chrome.heightAnchor.constraint(equalToConstant: 50)
        ])
        web.setContentCompressionResistancePriority(.defaultLow, for:.vertical)
        web.setContentHuggingPriority(.defaultLow, for:.vertical)
        makeKeyboard()
    }
    private func button(_ text: String, _ action: Selector) -> NSButton {
        let b = KeyButton(title: text, target: self, action: action)
        b.bezelStyle = .rounded
        b.controlSize = .large
        b.setContentHuggingPriority(.required, for:.horizontal)
        return b
    }
    private func makeKeyboard() {
        for row in keyboard.arrangedSubviews { keyboard.removeArrangedSubview(row); row.removeFromSuperview() }
        let keySets = symbols
            ? ["1234567890-=", "!@#$%^&*()_+", "[]{}<>/\\|~`", ".,;:'\"?"]
            : ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm,.?"]
        var rows: [[String]] = keySets.map { $0.map { String($0) } }
        rows[0].append("Delete")
        rows[1].append("←"); rows[1].append("→")
        rows[2].append(contentsOf: ["Space", "Return"])
        rows[3].append(contentsOf: [symbols ? "ABC" : "#+=", "Shift", "Hide"])
        for keys in rows {
            let row = NSStackView(); row.orientation = .horizontal; row.spacing = 3; row.distribution = .fillEqually
            for key in keys {
                let label = upper && key.count == 1 ? key.uppercased() : key
                let b = button(label, #selector(tap(_:)))
                b.setContentHuggingPriority(.defaultLow, for: .horizontal)
                row.addArrangedSubview(b)
            }
            keyboard.addArrangedSubview(row)
            row.heightAnchor.constraint(equalToConstant: 40).isActive = true
        }
    }
    @objc private func closePanel() { onClose() }
    @objc private func returnToVardek() { onVardek() }
    @objc private func toggleKeyboard() { keyboard.isHidden.toggle(); keyButton.title = keyboard.isHidden ? "Keyboard" : "Hide keyboard" }
    @objc private func tap(_ sender: NSButton) {
        switch sender.title {
        case "Shift": upper.toggle(); makeKeyboard()
        case "#+=", "ABC": symbols.toggle(); upper = false; makeKeyboard()
        case "Hide": toggleKeyboard()
        default: insert(sender.title == "Space" ? " " : sender.title)
        }
    }
    func insert(_ key: String) {
        guard !closed, let window = root.window else { return }
        let special: [String: (UInt16,String)] = ["Delete":(51,"\u{7f}"),"←":(123,"\u{f702}"),"→":(124,"\u{f703}"),"Return":(36,"\r")]
        if let (code, chars) = special[key] {
            // Route through this workspace only; a key on the EDGE cannot target the LG.
            window.makeFirstResponder(web)
            for kind: NSEvent.EventType in [.keyDown, .keyUp] {
                if let event = NSEvent.keyEvent(with: kind, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                                 windowNumber: window.windowNumber, context: nil, characters: chars,
                                                 charactersIgnoringModifiers: chars, isARepeat: false, keyCode: code) { window.sendEvent(event) }
            }
        } else {
            web.callAsyncJavaScript("return document.execCommand('insertText', false, text)",
                                    arguments: ["text":key], in: nil, in: .page) { _ in }
        }
    }
    @objc func reload() {
        loadGeneration += 1
        let version = loadGeneration
        status.stringValue = "Connecting…"; retryButton.isHidden = true
        web.configuration.websiteDataStore.httpCookieStore.setCookie(grant.cookie) { [weak self] in
            guard let self, !self.closed, self.loadGeneration == version else { return }
            self.web.load(URLRequest(url: self.grant.url))
        }
    }
    func invalidate() {
        closed = true; web.stopLoading(); web.navigationDelegate = nil; web.uiDelegate = nil
        root.removeFromSuperview()
    }
    func webView(_ webView: WKWebView, decidePolicyFor nav: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = nav.request.url else { decisionHandler(.cancel); return }
        if webOrigin(url) == grant.origin { decisionHandler(.allow); return }
        if nav.targetFrame?.isMainFrame == false && url.absoluteString == "about:blank" { decisionHandler(.allow); return }
        if nav.navigationType == .linkActivated, webOrigin(url) != nil { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, webOrigin(url) == grant.origin { web.load(action.request) }
        return nil
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard let url = response.response.url, webOrigin(url) == grant.origin || (!response.isForMainFrame && url.absoluteString == "about:blank") else {
            decisionHandler(.cancel)
            if response.isForMainFrame { failed(PanelError("T3 redirected outside the paired workspace.")) }
            return
        }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        status.stringValue = ""
        emit(["type":"workspace","state":"open","environmentId":grant.environment])
    }
    private func failed(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled, !closed else { return }
        status.stringValue = error.localizedDescription; retryButton.isHidden = false
        emit(["type":"workspace","state":"error","error":error.localizedDescription])
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failed(PanelError("The workspace stopped.")) }
}
