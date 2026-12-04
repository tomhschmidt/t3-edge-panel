import AppKit
import AVFoundation
import os
import WebKit

private let touchLog = Logger(subsystem: "local.t3panel.app", category: "touch")

final class PanelWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

final class Host: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private let backend = Backend()
    private lazy var speech = SpeechInput(backend: backend)
    private lazy var memoryGuard = MemoryGuard { [weak self] in
        self?.speech.cancel()
        self?.backend.stop()
    }
    private var panel: PanelWindow?
    private var ui: WKWebView?
    private var uiFile: URL?
    private var workspace: Workspace?
    private var stores: [String:WKWebsiteDataStore] = [:]
    private var granted: [String: WorkspaceGrant] = [:]
    private var uiEpoch = UUID()
    private var workspaceRequest = UUID()
    private var requestedVisible = true
    private var dashboardVisible = false
    private var panelOnScreen = false
    private var touchRefresh: DispatchWorkItem?
    static var edge: NSScreen? {
        NSScreen.screens.first { screen in
            guard let id = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value else { return false }
            return CGDisplayVendorNumber(id) == 3672 && CGDisplayModelNumber(id) == 60672 ||
                screen.localizedName.localizedCaseInsensitiveContains("XENEON EDGE")
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        backend.onChange = { [weak self] event in
            // Showing the dashboard requests a fresh snapshot covering changes while hidden.
            guard let self, self.dashboardVisible else { return }
            self.emit(event)
        }
        backend.onVoicePartial = { [weak self] event in self?.speech.receivePartial(event) }
        speech.emit = { [weak self] event in self?.emit(event) }
        NotificationCenter.default.addObserver(self, selector: #selector(screenChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)
        let system = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.screensDidWakeNotification, NSWorkspace.didWakeNotification, NSWorkspace.sessionDidBecomeActiveNotification] {
            system.addObserver(self, selector: #selector(touchTargetsMayBeStale), name: name, object: nil)
        }
        show()
        memoryGuard.start()
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        requestedVisible = true; show(); return false
    }
    func application(_ application: NSApplication, open urls: [URL]) { requestedVisible = true; show() }
    func applicationWillTerminate(_ notification: Notification) { memoryGuard.stop(); speech.cancel(); backend.stop() }
    @objc private func screenChanged() {
        guard let edge = Self.edge else {
            hidePanel()
            return
        }
        if requestedVisible && panel?.isVisible != true { show(activate: false); return }
        if panel?.isVisible == true { place(edge); touchTargetsMayBeStale() }
    }
    @objc private func occlusionChanged() {
        let onScreen = panel?.occlusionState.contains(.visible) == true
        if onScreen && !panelOnScreen { touchTargetsMayBeStale() }
        panelOnScreen = onScreen
    }
    // WebKit answers accessibility clients with the window it saw when its view last moved into one.
    // Display sleep, an EDGE reconnect or the lock screen can replace the panel's window in the window
    // server without AppKit ordering it out, and the EDGE touch driver then rejects every tap.
    // Moving the content out of the window and back gives WebKit the current window and keeps the page.
    @objc private func touchTargetsMayBeStale() {
        touchRefresh?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.refreshTouchTargets() }
        touchRefresh = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(600), execute: work)
    }
    private func refreshTouchTargets() {
        touchRefresh = nil
        guard let panel, panel.isVisible, let root = panel.contentView else { return }
        let responder = panel.firstResponder as? NSView
        panel.contentView = NSView()
        panel.contentView = root
        if let responder, responder.isDescendant(of: root) { panel.makeFirstResponder(responder) }
        touchLog.notice("Reattached the panel content to refresh EDGE touch targets.")
    }
    private func show(activate: Bool = true) {
        guard let screen = Self.edge else { return }
        if panel == nil {
            let config = WKWebViewConfiguration()
            config.userContentController.add(self, name: "panel")
            let directory = Bundle.main.resourceURL!.appendingPathComponent("ui", isDirectory: true)
            let file = directory.appendingPathComponent("index.html")
            let web = WKWebView(frame: .zero, configuration: config)
            self.ui = web; self.uiFile = file.standardizedFileURL
            web.navigationDelegate = self
            web.translatesAutoresizingMaskIntoConstraints = false
            let panel = PanelWindow(contentRect: screen.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            panel.title = "T3 Panel"
            panel.level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue+1)
            panel.hidesOnDeactivate = false
            panel.isReleasedWhenClosed = false
            panel.animationBehavior = .none
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            panel.isMovable = false
            panel.hasShadow = false
            panel.backgroundColor = .black
            panel.contentView = NSView()
            self.panel = panel
            NotificationCenter.default.addObserver(self, selector: #selector(occlusionChanged), name: NSWindow.didChangeOcclusionStateNotification, object: panel)
            web.loadFileURL(file, allowingReadAccessTo: directory)
        }
        if let web = ui, let root = panel?.contentView, web.superview == nil {
            root.addSubview(web)
            NSLayoutConstraint.activate([
                web.leadingAnchor.constraint(equalTo:root.leadingAnchor),
                web.trailingAnchor.constraint(equalTo:root.trailingAnchor),
                web.topAnchor.constraint(equalTo:root.topAnchor),
                web.bottomAnchor.constraint(equalTo:root.bottomAnchor)
            ])
        }
        place(screen)
        if activate {
            if NSApp.isHidden { NSApp.unhide(nil) }
            panel?.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
        panel?.orderFrontRegardless()
        setDashboardVisible(workspace == nil)
    }
    private func place(_ edge: NSScreen) {
        guard let panel, panel.frame != edge.frame else { return }
        panel.setFrame(edge.frame, display: true)
    }
    private func setDashboardVisible(_ visible: Bool) {
        guard dashboardVisible != visible else { return }
        dashboardVisible = visible
        emit(["type":visible ? "visible" : "hidden"])
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy)->Void) {
        guard let url = action.request.url, action.targetFrame?.isMainFrame == true, url.isFileURL, url.standardizedFileURL.path == uiFile?.path else {
            decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { ready() }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        speech.cancel(); uiEpoch = UUID(); closeWorkspace()
        webView.reload()
    }
    private func ready() {
        var info = speech.microphones
        info["type"] = "ready"
        info["visible"] = dashboardVisible
        emit(info)
    }
    func emit(_ event: Fields) {
        guard let ui else { return }
        ui.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('panel-native',{detail:event})); return true",
                               arguments: ["event":event], in: nil, in: .page) { _ in }
    }
    private func closeWorkspace(revealDashboard: Bool = true) {
        workspaceRequest = UUID()
        guard let current = workspace else { return }
        current.invalidate()
        workspace = nil
        ui?.isHidden = false
        if revealDashboard { setDashboardVisible(requestedVisible && panel?.isVisible == true) }
        emit(["type":"workspace","state":"closed"])
    }
    private func hidePanel() {
        setDashboardVisible(false)
        speech.cancel()
        closeWorkspace(revealDashboard: false)
        // WebKit otherwise keeps a stale AXWindow for its controls after orderOut.
        // Reattaching the same web view refreshes that link and preserves the page.
        ui?.removeFromSuperview()
        if let panel, panel.isVisible { panel.orderOut(nil) }
    }
    private func vardek() {
        requestedVisible = false
        hidePanel()
        if let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.vardek.app").first {
            app.unhide()
            app.activate(options: [])
        } else if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.vardek.app") {
            NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration(), completionHandler: nil)
        }
    }
    private func open(_ grant: WorkspaceGrant) {
        guard panel?.isVisible == true, let root = panel?.contentView else { return }
        workspace?.invalidate()
        let store = stores[grant.environment] ?? WKWebsiteDataStore.nonPersistent()
        stores[grant.environment] = store
        let space = Workspace(grant, store: store)
        workspace = space
        space.onClose = { [weak self] in self?.closeWorkspace() }
        space.onVardek = { [weak self] in self?.vardek() }
        space.emit = { [weak self] fields in self?.emit(fields) }
        space.root.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(space.root)
        NSLayoutConstraint.activate([space.root.topAnchor.constraint(equalTo:root.topAnchor),space.root.bottomAnchor.constraint(equalTo:root.bottomAnchor),
                                     space.root.leadingAnchor.constraint(equalTo:root.leadingAnchor),space.root.trailingAnchor.constraint(equalTo:root.trailingAnchor)])
        setDashboardVisible(false)
        ui?.isHidden = true
        space.reload()
    }
    // Operations the page may ask the connector for. Voice runs from SpeechInput, not the page.
    // backend/tests/native-allowlist.mjs keeps this in step with backend.mjs and the UI.
    private static let pageOperations: Set<String> = [
        "snapshot","thread","toolDetail","send","approval","pair","workspace","projectIcon",
        "creationOptions","launchThread","commandOutput.start","commandOutput.stop",
        "interrupt","visit","answerQuestion","dismissQuestion","implementPlan",
        "queued.cancel","queued.edit","queued.resume","queued.sendNow","queued.reorder",
        "checkpoint.rollback",
        "triage.settle","triage.unsettle","triage.snooze","triage.unsnooze",
        "thread.pin","thread.rename","thread.markUnread","thread.fork",
        "thread.archive","thread.unarchive","threads.archived",
        "stopSubagent",
        "limitRecovery.set",
        "threadSettings.options","threadSettings.update",
        "changes",
        "pr.checks", "pr.watch",
        "attachment.image",
        "composer.commands",
        "files.list", "files.read",
        "git.status", "git.pull", "git.action",
        "unpair",
        "search.threads", "search.thread", "threads.olderSettled",
    ]
    private func rpc(_ method: String, args: Fields, then done: @escaping (Result<Any,Error>) -> Void) {
        guard Host.pageOperations.contains(method) else {
            done(.failure(PanelError("Unknown T3 operation."))); return
        }
        backend.call(method, args) { [weak self] result in
            if method == "workspace", case .success(let raw) = result {
                do {
                    let grant = try WorkspaceGrant(raw)
                    guard grant.environment == args["environmentId"] as? String else { throw PanelError("The workspace environment changed.") }
                    self?.granted[grant.environment] = grant
                    done(.success(grant.publicInfo))
                } catch { done(.failure(error)) }
            } else {
                if method == "unpair", case .success = result, let id = args["environmentId"] as? String {
                    self?.granted.removeValue(forKey: id)
                    self?.stores.removeValue(forKey: id)
                }
                done(result)
            }
        }
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === ui, message.frameInfo.isMainFrame,
              let frame = message.frameInfo.request.url, frame.isFileURL, frame.standardizedFileURL.path == uiFile?.path,
              let body = message.body as? Fields, let op = body["op"] as? String else { return }
        switch op {
        case "ready": ready()
        case "clipboard.copy":
            guard let id = body["requestId"] as? String, let text = body["text"] as? String else { return }
            let board = NSPasteboard.general
            board.clearContents()
            let ok = board.setString(text, forType: .string)
            emit(["type":"clipboard", "requestId":id, "ok":ok])
        case "link.open":
            guard let raw = body["url"] as? String, let url = URL(string: raw),
                  let scheme = url.scheme?.lowercased(), ["https","http"].contains(scheme),
                  url.host?.isEmpty == false, url.user == nil, url.password == nil else { return }
            NSWorkspace.shared.open(url)
        case "microphones", "microphone.list":
            var data = speech.microphones; data["type"] = "microphones"; emit(data)
        case "microphone.select":
            do {
                try speech.select(body["id"] as? String ?? "")
                var data = speech.microphones; data["type"] = "microphones"; emit(data)
            } catch { emit(["type":"error","error":error.localizedDescription]) }
        case "dictation.start":
            if panel?.isVisible == true && workspace == nil { speech.start(body) }
            else { Logger(subsystem: "local.t3panel.app", category: "dictation").error("Ignored a dictation start: panel visible \(self.panel?.isVisible == true, privacy: .public), workspace open \(self.workspace != nil, privacy: .public)") }
        case "dictation.stop": speech.stop()
        case "dictation.cancel": speech.cancel()
        case "vardek.open": vardek()
        case "workspace.close": closeWorkspace()
        case "workspace.insert": if let text = body["text"] as? String { workspace?.insert(text) }
        case "workspace.open":
            if speech.active { emit(["type":"workspace","state":"error","error":"Finish recording before opening the workspace."]); return }
            let token = UUID(); workspaceRequest = token
            if let url = body["url"] as? String {
                let matches = granted.values.filter { $0.url.absoluteString == url && (body["environmentId"] == nil || $0.environment == body["environmentId"] as? String) }
                guard matches.count == 1, let grant = matches.first else { emit(["type":"workspace","state":"error","error":"Open the workspace from a paired T3 environment."]); return }
                open(grant); return
            }
            let args = body.filter { ["environmentId","threadId"].contains($0.key) }
            emit(["type":"workspace","state":"loading"])
            rpc("workspace",args:args) { [weak self] result in
                guard let self, self.workspaceRequest == token, self.requestedVisible else { return }
                switch result {
                case .success:
                    if let id = args["environmentId"] as? String, let grant = self.granted[id] { self.open(grant) }
                case .failure(let error): self.emit(["type":"workspace","state":"error","error":error.localizedDescription])
                }
            }
        case "rpc":
            guard let id = body["id"], let method = body["method"] as? String else { return }
            let epoch = uiEpoch
            rpc(method, args:body["args"] as? Fields ?? [:]) { [weak self] result in
                guard let self, self.uiEpoch == epoch else { return }
                switch result {
                case .success(let value): self.emit(["type":"rpc","id":id,"result":value])
                case .failure(let error): self.emit(["type":"rpc","id":id,"error":error.localizedDescription])
                }
            }
        default: emit(["type":"error","error":"Unsupported panel operation."])
        }
    }
}

func writeJSON(_ obj: Fields) {
    if let bytes = try? JSONSerialization.data(withJSONObject: obj) {
        FileHandle.standardOutput.write(bytes + Data([10]))
    }
}

signal(SIGPIPE, SIG_IGN)
if CommandLine.arguments.contains("--rpc-once") {
    let backend = Backend()
    do {
        guard let request = (try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? Fields,
              let op = request["op"] as? String, ["snapshot","thread","pair"].contains(op) else { throw PanelError("Use snapshot, thread, or pair.") }
        var ended = false
        var status: Int32 = 1
        var options = request["args"] as? Fields ?? [:]
        if op == "snapshot" { options["waitForConnections"] = true }
        backend.call(op, options) { result in
            if case .success(let value) = result {
                // Pair tokens and session cookies are never appropriate CLI output.
                if op == "pair" { writeJSON(["result":["paired":true]]) }
                else { writeJSON(["result":value]) }
                status = 0
            } else if case .failure(let error) = result { writeJSON(["error":error.localizedDescription]) }
            ended = true
        }
        while !ended { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05)) }
        backend.stop()
        exit(status)
    } catch { writeJSON(["error":error.localizedDescription]); exit(1) }
} else if CommandLine.arguments.contains("--self-check") {
    _ = NSApplication.shared
    let directory = Bundle.main.resourceURL
    let devices = SpeechInput(backend: Backend()).microphones
    var result: Fields = ["display": Host.edge?.localizedName ?? "missing", "microphones": devices,
                           "resources":["ui/index.html","backend/panel-host.mjs","node"].map { name in
                             ["name":name,"present":FileManager.default.fileExists(atPath:directory?.appendingPathComponent(name).path ?? "")] as Fields
                           }]
    result["microphoneAuthorized"] = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
    result["bundle"] = Bundle.main.bundleIdentifier
    writeJSON(result)
} else {
    let app = NSApplication.shared
    let host = Host()
    app.setActivationPolicy(.accessory)
    app.delegate = host
    app.run()
}
