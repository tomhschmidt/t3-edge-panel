import Foundation
import Security

struct PanelError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

private func credentialReply(to input: Fields) -> Fields? {
    guard let id = input["id"], let action = input["action"] as? String,
          let key = input["key"] as? String, !key.isEmpty && key.utf8.count <= 1024 else { return nil }
    var response: Fields = ["credentialResult": id, "value": NSNull()]
    let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "local.t3panel.app.sessions",
        kSecAttrAccount as String: key
    ]
    var status: OSStatus
    switch action {
    case "get":
        var attributes = query
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        attributes[kSecReturnData as String] = true
        var value: CFTypeRef?
        status = SecItemCopyMatching(attributes as CFDictionary, &value)
        if let data = value as? Data, let text = String(data: data, encoding: .utf8) { response["value"] = text }
        if status == errSecItemNotFound { status = errSecSuccess }
    case "set":
        guard let value = input["value"] as? String else { response["error"] = "Missing credential."; return response }
        let data = Data(value.utf8)
        status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var item = query
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(item as CFDictionary, nil)
        }
    case "delete":
        status = SecItemDelete(query as CFDictionary)
        if status == errSecItemNotFound { status = errSecSuccess }
    default:
        response["error"] = "Unsupported credential operation."
        return response
    }
    if status != errSecSuccess {
        response["error"] = SecCopyErrorMessageString(status, nil) as String? ?? "Keychain error \(status)"
    }
    return response
}

final class Backend {
    var onVoicePartial: (Fields) -> Void = { _ in }
    var onChange: (Fields) -> Void = { _ in }
    private var worker: Process?
    private var writer: FileHandle?
    private let writing = DispatchQueue(label: "local.t3panel.backend.write")
    private let keychain = DispatchQueue(label: "local.t3panel.backend.credentials")
    private var pending: [String: (Result<Any, Error>) -> Void] = [:]
    private var deadlines: [String: DispatchWorkItem] = [:]
    private func start() throws {
        if let worker {
            if worker.isRunning { return }
            disconnect()
        }
        guard let assets = Bundle.main.resourceURL else { throw PanelError("T3 Panel resources are missing.") }
        let executable = assets.appendingPathComponent("node")
        let module = assets.appendingPathComponent("backend/panel-host.mjs")
        guard FileManager.default.isExecutableFile(atPath: executable.path),
              FileManager.default.fileExists(atPath: module.path) else { throw PanelError("The bundled T3 connector is missing.") }
        let process = Process()
        let input = Pipe(), output = Pipe()
        process.executableURL = executable
        process.arguments = [module.path]
        process.currentDirectoryURL = module.deletingLastPathComponent()
        var environment = ProcessInfo.processInfo.environment
        environment.removeValue(forKey: "NODE_OPTIONS")
        environment.removeValue(forKey: "NODE_PATH")
        process.environment = environment
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        // Reading until EOF processes the final reply before failing any outstanding requests.
        try process.run()
        worker = process
        writer = input.fileHandleForWriting
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var buffer = Data()
            while true {
                let chunk = output.fileHandleForReading.availableData
                if chunk.isEmpty { break }
                buffer.append(chunk)
                while let newline = buffer.firstIndex(of: 10) {
                    let line = Data(buffer[..<newline])
                    buffer.removeSubrange(...newline)
                    guard let msg = (try? JSONSerialization.jsonObject(with: line)) as? Fields else { continue }
                    DispatchQueue.main.async { [weak self] in
                        guard let self, self.worker === process else { return }
                        self.receive(msg)
                    }
                }
                if buffer.count > 64 * 1024 * 1024 { if process.isRunning { process.terminate() }; break }
            }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.worker === process else { return }
                self.disconnect()
            }
        }
    }
    private func receive(_ message: Fields) {
        if message["event"] as? String == "credential" {
            let source = worker
            keychain.async { [weak self] in
                guard let reply = credentialReply(to: message) else { return }
                DispatchQueue.main.async {
                    guard let self, self.worker === source else { return }
                    self.write(reply)
                }
            }
            return
        }
        if message["event"] as? String == "voice.partial" { onVoicePartial(message); return }
        if message["event"] as? String == "commandOutput" {
            // Live output of an expanded command row (backend/command-output.mjs), shown only while visible.
            var event = message
            event["event"] = nil
            event["type"] = "commandOutput"
            onChange(event)
            return
        }
        if message["event"] as? String == "changed" {
            var event: Fields = ["type": "changed"]
            if let id = message["environmentId"] as? String { event["environmentId"] = id }
            onChange(event)
            return
        }
        guard let id = message["id"] as? String,
              let done = pending.removeValue(forKey: id) else { return }
        deadlines.removeValue(forKey: id)?.cancel()
        if let error = message["error"] as? String { done(.failure(PanelError(error))) }
        else { done(.success(message["result"] ?? NSNull())) }
    }
    private func write(_ object: Fields) {
        guard let writer, let data = try? JSONSerialization.data(withJSONObject: object) else { return }
        let process = worker
        writing.async { [weak self] in
            do { try writer.write(contentsOf: data + Data([10])) }
            catch {
                DispatchQueue.main.async {
                    guard let self, self.worker === process else { return }
                    self.disconnect()
                }
            }
        }
    }
    private func disconnect() {
        let process = worker
        worker = nil
        let pipe = writer
        writer = nil
        writing.async { try? pipe?.close() }
        if let process, process.isRunning { process.terminate() }
        let waiting = pending.values
        pending.removeAll()
        deadlines.values.forEach { $0.cancel() }
        deadlines.removeAll()
        waiting.forEach { $0(.failure(PanelError("The T3 connector disconnected. Check delivery before retrying."))) }
    }
    func call(_ method: String, _ args: Fields, then callback: @escaping (Result<Any, Error>) -> Void) {
        do { try start() } catch { callback(.failure(error)); return }
        let id = UUID().uuidString
        pending[id] = callback
        let timeout = DispatchWorkItem { [weak self] in
            guard let self, let done = self.pending.removeValue(forKey: id) else { return }
            self.deadlines.removeValue(forKey: id)
            let text = method.hasPrefix("voice.") ? "T3 dictation timed out. Please retry." : "The T3 connector timed out. Check delivery before retrying."
            done(.failure(PanelError(text)))
        }
        deadlines[id] = timeout
        let seconds = method == "voice.stop" ? 270 : 90
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(seconds), execute: timeout)
        write(["id": id, "op": method, "args": args])
    }
    func stop() { disconnect() }
}
