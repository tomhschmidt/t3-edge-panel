import AVFoundation
import AudioToolbox
import AppKit
import CoreAudio
import os

private let dictationLog = Logger(subsystem: "local.t3panel.app", category: "dictation")

typealias Fields = [String: Any]

private func property(_ selector: AudioObjectPropertySelector, scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

private func audioString(_ device: AudioDeviceID, _ selector: AudioObjectPropertySelector) -> String? {
    var address = property(selector)
    var result: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout<CFString?>.size)
    guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &result) == noErr else { return nil }
    return result?.takeRetainedValue() as String?
}

private struct Microphone {
    let id: String
    let name: String
    let device: AudioDeviceID

    static func list() -> [Microphone] {
        var address = property(kAudioHardwarePropertyDevices)
        var size: UInt32 = 0
        let system = AudioObjectID(kAudioObjectSystemObject)
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr else { return [] }
        var devices = [AudioDeviceID](repeating: 0, count: Int(size)/MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &devices) == noErr else { return [] }
        return devices.compactMap { device in
            var streams = property(kAudioDevicePropertyStreams, scope: kAudioDevicePropertyScopeInput)
            var bytes: UInt32 = 0
            guard AudioObjectGetPropertyDataSize(device, &streams, 0, nil, &bytes) == noErr, bytes > 0,
                  let id = audioString(device, kAudioDevicePropertyDeviceUID),
                  let name = audioString(device, kAudioObjectPropertyName) else { return nil }
            return Microphone(id: id, name: name, device: device)
        }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    static var defaultDevice: AudioDeviceID {
        var address = property(kAudioHardwarePropertyDefaultInputDevice)
        var result = AudioDeviceID(0)
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &result)
        return result
    }
}

private final class Recording {
    let context: Fields
    let id: String
    let capture = PanelMicrophone()
    let converter = PanelMicrophone.WireConverter()
    var pending = Data()
    var received = 0
    var sending = false
    var stopping = false
    var drained = false
    var finalizing = false
    var partial = ""
    var timer: Timer?

    init(context: Fields, id: String) {
        self.context = context
        self.id = id
    }
}

final class SpeechInput {
    private let backend: Backend
    init(backend: Backend) { self.backend = backend }
    var emit: (Fields) -> Void = { _ in }
    private var recording: Recording?
    private var selectedID: String? {
        get { UserDefaults.standard.string(forKey: "microphoneUID") }
        set { UserDefaults.standard.set(newValue, forKey: "microphoneUID") }
    }

    private func preferredDevice(in devices: [Microphone]) -> Microphone? {
        devices.first { $0.id == selectedID } ?? devices.first { $0.device == Microphone.defaultDevice }
    }
    var active: Bool { recording != nil }
    var microphones: Fields {
        let devices = Microphone.list()
        let preferred = preferredDevice(in: devices)
        return ["devices": devices.map { ["id": $0.id, "name": $0.name] }, "selectedId": preferred?.id ?? ""]
    }
    func select(_ id: String) throws {
        guard !active else { throw PanelError("Finish the current recording before changing microphones.") }
        guard Microphone.list().contains(where: { $0.id == id }) else { throw PanelError("This microphone is disconnected.") }
        selectedID = id
    }

    private func state(_ take: Recording, _ value: String, _ fields: Fields = [:]) {
        if value != "partial" {
            dictationLog.notice("Dictation \(take.id, privacy: .public) is \(value, privacy: .public)\((fields["error"] as? String).map { ": " + $0 } ?? "", privacy: .public)")
        }
        var event = take.context
        event["type"] = "dictation"
        event["state"] = value
        event["text"] = take.partial
        event.merge(fields) { _, new in new }
        emit(event)
    }

    func start(_ arguments: Fields) {
        guard !active, let id = arguments["requestId"] as? String, !id.isEmpty else {
            dictationLog.error("Ignored a dictation start: \(self.active ? "a recording is active" : "no request id", privacy: .public)")
            return
        }
        let context = arguments.filter { ["requestId", "threadId", "environmentId"].contains($0.key) }
        let take = Recording(context: context, id: id)
        recording = take
        state(take, "requesting")
        guard let device = preferredDevice(in: Microphone.list()) else {
            fail(take, "Choose an available microphone and retry."); return
        }
        // macOS shows its microphone prompt on the main display, out of sight of the EDGE panel.
        // It asks again whenever the build no longer matches the one access was given to: after every
        // rebuild, unless the signing certificate is trusted (tools/create-signing-identity.sh).
        let access = AVCaptureDevice.authorizationStatus(for: .audio)
        dictationLog.notice("Microphone \(device.name, privacy: .public), access \(access.rawValue, privacy: .public)")
        if access == .notDetermined { state(take, "permission") }
        AVCaptureDevice.requestAccess(for: .audio) { [weak self] allowed in
            DispatchQueue.main.async {
                dictationLog.notice("Microphone access \(allowed ? "allowed" : "denied", privacy: .public)")
                guard let self, self.recording === take else { return }
                guard allowed else {
                    self.fail(take, "Enable T3 Panel in Privacy & Security → Microphone, then retry."); return
                }
                self.backend.call("voice.start", context) { result in
                    guard self.recording === take else { return }
                    switch result {
                    case .failure(let error): self.fail(take, error.localizedDescription)
                    case .success: self.begin(take, device: device)
                    }
                }
            }
        }
    }

    private func begin(_ take: Recording, device: Microphone) {
        take.capture.start(deviceID: device.id, onStarted: { [weak self, weak take] in
            guard let self, let take, self.recording === take, !take.stopping else { return }
            self.state(take, "recording", ["microphone": device.name])
            take.timer = Timer.scheduledTimer(withTimeInterval: 300, repeats: false) { [weak self, weak take] _ in
                if let self, let take, self.recording === take { self.stop() }
            }
        }, onBuffer: { [weak self, weak take] buffer, level in
            guard let take else { return }
            do {
                let bytes = try take.converter.append(buffer)
                DispatchQueue.main.async {
                    guard let self, self.recording === take else { return }
                    self.accept(take, bytes)
                    if !take.stopping { self.emit(["type":"level", "value":level, "requestId":take.id]) }
                }
            } catch {
                DispatchQueue.main.async { self?.fail(take, error.localizedDescription) }
            }
        }, onError: { [weak self, weak take] error in
            if let take { self?.fail(take, error) }
        })
    }

    private func accept(_ take: Recording, _ data: Data) {
        // T3 accepts five minutes of mono 16 kHz Float32 per utterance.
        let room = 5 * 60 * 16_000 * 4 - take.received
        let count = min(room, data.count)
        take.pending.append(data.prefix(count))
        take.received += count
        if count == room && !take.stopping { stop() }
        pump(take)
    }

    private func pump(_ take: Recording) {
        guard recording === take, !take.sending, !take.finalizing else { return }
        // A quarter-second batch keeps the live recognizer responsive and IPC bounded.
        let chunk = 16_000
        if take.pending.count >= chunk || (take.drained && !take.pending.isEmpty) {
            let count = min(chunk, take.pending.count)
            let payload = take.pending.prefix(count).base64EncodedString()
            take.pending.removeFirst(count)
            take.sending = true
            backend.call("voice.audio", ["requestId":take.id, "data":payload]) { [weak self] result in
                guard let self, self.recording === take else { return }
                take.sending = false
                if case .failure(let error) = result { self.fail(take, error.localizedDescription); return }
                self.pump(take)
            }
        } else if take.drained {
            guard take.received > 0 else { fail(take, "No audio reached the panel. Check the selected microphone and retry."); return }
            take.finalizing = true
            backend.call("voice.stop", ["requestId":take.id]) { [weak self] result in
                guard let self, self.recording === take else { return }
                switch result {
                case .failure(let error): self.fail(take, error.localizedDescription)
                case .success(let value):
                    guard let text = (value as? Fields)?["text"] as? String else {
                        self.fail(take, "T3 returned an unreadable transcript. Please retry."); return
                    }
                    take.partial = text
                    self.recording = nil
                    self.state(take, "final")
                }
            }
        }
    }

    func receivePartial(_ message: Fields) {
        guard let take = recording, take.id == message["requestId"] as? String,
              let text = message["text"] as? String else { return }
        take.partial = text
        state(take, "partial")
    }

    func stop() {
        guard let take = recording, !take.stopping else { return }
        take.stopping = true
        take.timer?.invalidate()
        state(take, "transcribing")
        take.capture.stop()
        // stop drains the sample queue; its last main-queue deliveries precede this flush.
        DispatchQueue.main.async { [weak self] in
            guard let self, self.recording === take else { return }
            do {
                let tail = try take.converter.finish()
                self.accept(take, tail)
                take.drained = true
                self.pump(take)
            } catch { self.fail(take, error.localizedDescription) }
        }
    }

    func cancel() {
        guard let take = recording else { return }
        discard(take)
        state(take, "cancelled")
    }

    private func discard(_ take: Recording) {
        recording = nil
        take.timer?.invalidate()
        take.capture.stop()
        backend.call("voice.cancel", ["requestId":take.id]) { _ in }
    }

    private func fail(_ take: Recording, _ message: String) {
        guard recording === take else { return }
        discard(take)
        state(take, "error", ["error":message])
    }
}
