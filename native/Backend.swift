import Darwin
import Foundation

struct PanelError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

// Saved sessions are kept in the login Keychain by Contents/Helpers/T3PanelSessions (native/sessions/main.swift),
// whose code stays the same across panel rebuilds, so the Keychain access the user allows it lasts.
private func credentialReply(to input: Fields) -> Fields? {
    guard let id = input["id"], let action = input["action"] as? String,
          let key = input["key"] as? String, !key.isEmpty && key.utf8.count <= 1024 else { return nil }
    var response: Fields = ["credentialResult": id, "value": NSNull()]
    var request: Fields = ["action": action, "key": key]
    if let value = input["value"] as? String { request["value"] = value }
    let helper = Process(), requests = Pipe(), replies = Pipe()
    helper.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/T3PanelSessions")
    helper.standardInput = requests
    helper.standardOutput = replies
    helper.standardError = FileHandle.nullDevice
    do {
        try helper.run()
        try requests.fileHandleForWriting.write(contentsOf: JSONSerialization.data(withJSONObject: request))
        try requests.fileHandleForWriting.close()
        let data = replies.fileHandleForReading.readDataToEndOfFile()
        helper.waitUntilExit()
        guard let reply = (try? JSONSerialization.jsonObject(with: data)) as? Fields else {
            throw PanelError("The panel's Keychain helper did not reply.")
        }
        if let value = reply["value"] as? String { response["value"] = value }
        if let error = reply["error"] as? String { response["error"] = error }
    } catch {
        response["error"] = error.localizedDescription
    }
    return response
}

final class Backend {
    var onVoicePartial: (Fields) -> Void = { _ in }
    var onChange: (Fields) -> Void = { _ in }
    private var worker: Process?
    private var writer: FileHandle?
    private let writing = DispatchQueue(label: "local.t3panel.backend.write", autoreleaseFrequency: .workItem)
    private let keychain = DispatchQueue(label: "local.t3panel.backend.credentials", autoreleaseFrequency: .workItem)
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
        let readerHandle = output.fileHandleForReading
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            // Read directly into a reused byte buffer and drain an explicit autoreleasepool per
            // parsed JSON line. A never-returning GCD block never drains its thread autorelease
            // pool on its own, so Objective-C objects from NSFileHandle.availableData and
            // NSJSONSerialization would otherwise accumulate without bound for the app's lifetime.
            let fd = readerHandle.fileDescriptor
            let chunkSize = 64 * 1024
            var rawChunk = [UInt8](repeating: 0, count: chunkSize)
            var buffer = Data()
            var offset = 0
            while true {
                let count = Darwin.read(fd, &rawChunk, chunkSize)
                if count < 0 {
                    if errno == EINTR { continue }
                    break
                }
                if count == 0 { break }
                buffer.append(contentsOf: rawChunk[0..<count])
                while let newline = buffer[offset...].firstIndex(of: 10) {
                    let slice = buffer[offset..<newline]
                    offset = newline + 1
                    autoreleasepool {
                        let line = Data(slice)
                        guard let msg = (try? JSONSerialization.jsonObject(with: line)) as? Fields else { return }
                        DispatchQueue.main.async { [weak self] in
                            guard let self, self.worker === process else { return }
                            self.receive(msg)
                        }
                    }
                }
                if offset == buffer.count {
                    if buffer.count > 256 * 1024 {
                        buffer = Data()
                    } else {
                        buffer.removeAll(keepingCapacity: true)
                    }
                    offset = 0
                } else if offset > 256 * 1024 {
                    buffer = Data(buffer[offset...])
                    offset = 0
                }
                if buffer.count - offset > 64 * 1024 * 1024 {
                    if process.isRunning { process.terminate() }
                    break
                }
            }
            try? readerHandle.close()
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
