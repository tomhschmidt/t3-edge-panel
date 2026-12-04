import AVFoundation
import CoreMedia
import Foundation

/// One capture session per user-initiated recording. The output's format comes
/// from each delivered sample; no audio graph or assumed hardware rate is used.
final class PanelMicrophone: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    private struct Handlers {
        let buffer: (AVAudioPCMBuffer, Float) -> Void
        let error: (String) -> Void
    }
    private let configuration = DispatchQueue(label: "local.t3panel.microphone.session", autoreleaseFrequency: .workItem)
    private let samples = DispatchQueue(label: "local.t3panel.microphone.samples", autoreleaseFrequency: .workItem)
    private var handlers: Handlers? // samples queue
    private var session: AVCaptureSession? // configuration queue
    private var output: AVCaptureAudioDataOutput?
    private var observers: [NSObjectProtocol] = []

    func start(deviceID: String, onStarted: @escaping () -> Void,
               onBuffer: @escaping (AVAudioPCMBuffer, Float) -> Void, onError: @escaping (String) -> Void) {
        samples.sync { handlers = Handlers(buffer: onBuffer, error: onError) }
        configuration.async { [self] in
            guard samples.sync(execute: { handlers != nil }) else { return }
            guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
                fail("Allow microphone access in System Settings to record a reply."); return
            }
            guard let device = AVCaptureDevice(uniqueID: deviceID), device.hasMediaType(.audio), device.isConnected else {
                fail("The selected microphone disconnected. Choose an available microphone."); return
            }
            do {
                let input = try AVCaptureDeviceInput(device: device)
                let capture = AVCaptureSession()
                let audio = AVCaptureAudioDataOutput()
                capture.beginConfiguration()
                guard capture.canAddInput(input) else {
                    capture.commitConfiguration()
                    throw PanelError("Unable to open \(device.localizedName).")
                }
                capture.addInput(input)
                guard capture.canAddOutput(audio) else {
                    capture.commitConfiguration()
                    throw PanelError("Unable to read audio from \(device.localizedName).")
                }
                capture.addOutput(audio)
                audio.setSampleBufferDelegate(self, queue: samples)
                capture.commitConfiguration()
                session = capture
                output = audio
                observe(AVCaptureSession.runtimeErrorNotification, object: capture) { notice in
                    (notice.userInfo?[AVCaptureSessionErrorKey] as? Error)?.localizedDescription ?? "Microphone capture failed."
                }
                observe(AVCaptureSession.wasInterruptedNotification, object: capture) { _ in "Microphone capture was interrupted." }
                observe(AVCaptureDevice.wasDisconnectedNotification, object: device) { _ in "The selected microphone disconnected." }
                guard samples.sync(execute: { handlers != nil }) else { tearDown(); return }
                capture.startRunning()
                guard capture.isRunning else { fail("The selected microphone did not start."); return }
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.samples.sync(execute: { self.handlers != nil }) else { return }
                    onStarted()
                }
            } catch { fail(error.localizedDescription) }
        }
    }
    private func observe(_ name: Notification.Name, object: AnyObject, reason: @escaping (Notification) -> String) {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: object, queue: nil) { [weak self] notice in
            self?.fail(reason(notice))
        })
    }

    /// Call outside onBuffer. All accepted callbacks have returned on exit.
    /// Later samples are discarded while the hardware stops on its own queue.
    func stop() {
        samples.sync { handlers = nil }
        configuration.async { [self] in tearDown() }
    }
    private func tearDown() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
        output?.setSampleBufferDelegate(nil, queue: nil)
        if let session, session.isRunning { session.stopRunning() }
        output = nil
        session = nil
    }
    private func fail(_ message: String) {
        samples.async { [self] in
            guard let notify = handlers?.error else { return }
            handlers = nil
            configuration.async { [self] in tearDown() }
            DispatchQueue.main.async { notify(message) }
        }
    }
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        autoreleasepool {
            guard let handlers, CMSampleBufferGetNumSamples(sampleBuffer) > 0 else { return }
            do {
                let buffer = try Self.pcmBuffer(from: sampleBuffer)
                handlers.buffer(buffer, Self.level(buffer))
            } catch { fail(error.localizedDescription) }
        }
    }

    static func pcmBuffer(from sample: CMSampleBuffer) throws -> AVAudioPCMBuffer {
        let frames = CMSampleBufferGetNumSamples(sample)
        guard frames > 0, frames <= Int(Int32.max),
              let description = CMSampleBufferGetFormatDescription(sample),
              let stream = CMAudioFormatDescriptionGetStreamBasicDescription(description),
              stream.pointee.mFormatID == kAudioFormatLinearPCM,
              stream.pointee.mSampleRate > 0,
              let format = AVAudioFormat(streamDescription: stream),
              let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else {
            throw PanelError("The microphone did not supply a valid PCM audio format.")
        }
        pcm.frameLength = pcm.frameCapacity
        let result = CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, at: 0, frameCount: Int32(frames), into: pcm.mutableAudioBufferList)
        guard result == noErr else { throw PanelError("Unable to read microphone samples (\(result)).") }
        if format.commonFormat == .pcmFormatFloat32 && !format.isInterleaved { return pcm }
        guard let normalized = AVAudioFormat(standardFormatWithSampleRate: format.sampleRate, channels: format.channelCount),
              let converter = AVAudioConverter(from: format, to: normalized),
              let float = AVAudioPCMBuffer(pcmFormat: normalized, frameCapacity: pcm.frameLength) else {
            throw PanelError("Unable to convert the microphone's sample format.")
        }
        try converter.convert(to: float, from: pcm)
        return float
    }

    static func level(_ buffer: AVAudioPCMBuffer) -> Float {
        guard let channels = buffer.floatChannelData, buffer.frameLength > 0, buffer.format.channelCount > 0 else { return 0 }
        let count = Int(buffer.format.channelCount), frames = Int(buffer.frameLength)
        var energy: Float = 0
        for frame in stride(from: 0, to: frames, by: 8) {
            var sample: Float = 0
            for channel in 0..<count { sample += channels[channel][frame * buffer.stride] }
            sample /= Float(count)
            energy += sample * sample
        }
        let rms = sqrt(energy / Float((frames + 7) / 8))
        return min(1, 4 * rms)
    }

    /// Implements T3's pcmResampler.ts / pcmWorklet.ts mono averaging and FIR,
    /// with history across buffers and the same raw Float32 little-endian wire format.
    final class WireConverter {
        private var rate: Double?
        private var kernel: [Double] = []
        private var history: [Float] = []
        private var position = 0
        private var phase = 0.0
        private var ended = false

        private func configure(_ sourceRate: Double) throws {
            guard sourceRate.isFinite, sourceRate >= 16_000 else { throw PanelError("T3 requires a microphone sample rate of at least 16 kHz.") }
            if let rate {
                guard rate == sourceRate else { throw PanelError("The microphone sample rate changed during recording.") }
                return
            }
            rate = sourceRate
            let count = sourceRate == 16_000 ? 1 : 63
            let middle = Double(count - 1) / 2
            let cutoff = 7_200 / sourceRate
            kernel = (0..<count).map { i in
                let x = Double(i) - middle
                let sinc = x == 0 ? 2 * cutoff : sin(2 * .pi * cutoff * x) / (.pi * x)
                let window = middle == 0 ? 1 : 0.54 - 0.46 * cos(.pi * Double(i) / middle)
                return sinc * window
            }
            let sum = kernel.reduce(0,+)
            kernel = kernel.map { $0 / sum }
            history = [Float](repeating: 0, count: count)
        }
        private func feed(_ sample: Float, ratio: Double, into out: inout [Float]) {
            history[position] = sample
            phase += 1
            if phase >= ratio {
                phase -= ratio
                var value = 0.0
                var index = position
                for tap in kernel {
                    value += Double(history[index]) * tap
                    index = index == 0 ? kernel.count - 1 : index - 1
                }
                out.append(Float(max(-1, min(1, value))))
            }
            position += 1
            if position == kernel.count { position = 0 }
        }
        func append(_ input: AVAudioPCMBuffer) throws -> Data {
            guard !ended else { throw PanelError("The recording has finished.") }
            guard let channels = input.floatChannelData, input.format.channelCount > 0 else { throw PanelError("Expected floating-point PCM input.") }
            try configure(input.format.sampleRate)
            let ratio = input.format.sampleRate / 16_000
            let count = Int(input.format.channelCount)
            var out: [Float] = []
            out.reserveCapacity(Int(Double(input.frameLength) / ratio) + 1)
            for frame in 0..<Int(input.frameLength) {
                var mono: Float = 0
                for channel in 0..<count { mono += channels[channel][frame * input.stride] / Float(count) }
                feed(mono, ratio: ratio, into: &out)
            }
            return out.withUnsafeBytes { Data($0) } // Supported arm64 macOS hosts are little-endian.
        }
        func finish() throws -> Data {
            guard !ended, let rate else { return Data() }
            ended = true
            var out: [Float] = []
            for _ in 0..<(history.count - 1) { feed(0, ratio: rate / 16_000, into: &out) }
            return out.withUnsafeBytes { Data($0) }
        }
    }
}
