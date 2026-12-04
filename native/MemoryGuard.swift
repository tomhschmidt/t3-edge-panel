import AppKit
import Darwin
import Foundation
import os

private let memoryLog = Logger(subsystem: "local.t3panel.app", category: "memory")

struct MemoryFootprint {
    let physicalBytes: UInt64
    let compressedBytes: UInt64
    let residentBytes: UInt64

    var physicalMB: Double { Double(physicalBytes) / (1024.0 * 1024.0) }
    var compressedMB: Double { Double(compressedBytes) / (1024.0 * 1024.0) }
    var residentMB: Double { Double(residentBytes) / (1024.0 * 1024.0) }

    static func current() -> MemoryFootprint? {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let status: kern_return_t = withUnsafeMutablePointer(to: &info) { ptr in
            ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), intPtr, &count)
            }
        }
        guard status == KERN_SUCCESS else { return nil }
        return MemoryFootprint(
            physicalBytes: info.phys_footprint,
            compressedBytes: info.compressed,
            residentBytes: info.resident_size
        )
    }
}

/// Periodic self-monitoring guardrail for T3Panel's native process footprint.
/// Logs physical & compressed memory to OSLog and a bounded rolling file, warns
/// past `warnMB` (default 500 MB), and cleanly restarts the app if memory stays
/// past `hardCapMB` (default 1024 MB) for consecutive samples.
final class MemoryGuard {
    private let warnMB: Double
    private let hardCapMB: Double
    private let sampleInterval: TimeInterval
    private let requiredHardStreak: Int
    private let logEverySamples: Int
    private let noRelaunch: Bool
    private let logURL: URL
    private let onBeforeRestart: () -> Void
    private var timer: DispatchSourceTimer?
    private var sampleCount = 0
    private var hardStreak = 0
    private var warned = false
    private var restarting = false

    private static let lastRestartKey = "memoryGuardLastRestartTimestamp"
    private static let restartCooldownSeconds: TimeInterval = 300
    private static let maxLogBytes = 256 * 1024
    private static let keepLogBytes = 128 * 1024

    init(onBeforeRestart: @escaping () -> Void) {
        let env = ProcessInfo.processInfo.environment
        self.warnMB = Self.envDouble(env["T3PANEL_MEMORY_WARN_MB"], default: 500, min: 1)
        self.hardCapMB = max(self.warnMB, Self.envDouble(env["T3PANEL_MEMORY_HARD_MB"], default: 1024, min: 2))
        self.sampleInterval = Self.envDouble(env["T3PANEL_MEMORY_SAMPLE_SECONDS"], default: 60, min: 1)
        self.requiredHardStreak = max(1, Int(env["T3PANEL_MEMORY_HARD_STREAK"] ?? "") ?? 2)
        self.logEverySamples = self.sampleInterval < 15 ? 1 : 5
        self.noRelaunch = env["T3PANEL_MEMORY_NO_RELAUNCH"] == "1"
        if let customLog = env["T3PANEL_MEMORY_LOG_PATH"], !customLog.isEmpty {
            self.logURL = URL(fileURLWithPath: customLog)
        } else {
            let logs = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/Logs/T3 Edge Panel", isDirectory: true)
            self.logURL = logs.appendingPathComponent("memory.log")
        }
        self.onBeforeRestart = onBeforeRestart
    }

    private static func envDouble(_ raw: String?, default fallback: Double, min floor: Double) -> Double {
        guard let raw, let parsed = Double(raw), parsed.isFinite, parsed >= floor else { return fallback }
        return parsed
    }

    func start() {
        stop()
        sample(forceLog: true, note: "startup")
        let source = DispatchSource.makeTimerSource(queue: .main)
        let intervalMs = Int(sampleInterval * 1000)
        source.schedule(deadline: .now() + .milliseconds(intervalMs), repeating: .milliseconds(intervalMs), leeway: .milliseconds(250))
        source.setEventHandler { [weak self] in
            self?.sample(forceLog: false, note: nil)
        }
        timer = source
        source.resume()
    }

    func stop() {
        timer?.cancel()
        timer = nil
    }

    private func sample(forceLog: Bool, note: String?) {
        guard !restarting, let mem = MemoryFootprint.current() else { return }
        sampleCount += 1
        let phys = mem.physicalMB
        let cmprs = mem.compressedMB
        let rss = mem.residentMB

        if phys >= hardCapMB {
            hardStreak += 1
            let line = formatLine(level: "FAULT", phys: phys, cmprs: cmprs, rss: rss,
                                  detail: "hard cap \(Int(hardCapMB))MB exceeded (\(hardStreak)/\(requiredHardStreak))")
            memoryLog.fault("\(line, privacy: .public)")
            appendLog(line)
            if hardStreak >= requiredHardStreak {
                triggerRestart(phys: phys, cmprs: cmprs, rss: rss)
            }
            return
        }

        hardStreak = 0
        if phys >= warnMB {
            warned = true
            let line = formatLine(level: "WARN", phys: phys, cmprs: cmprs, rss: rss,
                                  detail: "above warning ceiling \(Int(warnMB))MB (hard cap \(Int(hardCapMB))MB)")
            memoryLog.warning("\(line, privacy: .public)")
            appendLog(line)
            return
        }

        if warned {
            warned = false
            let line = formatLine(level: "INFO", phys: phys, cmprs: cmprs, rss: rss,
                                  detail: "returned below warning ceiling \(Int(warnMB))MB")
            memoryLog.notice("\(line, privacy: .public)")
            appendLog(line)
            return
        }

        if forceLog || (sampleCount % logEverySamples == 0) {
            let suffix = note ?? "periodic"
            let line = formatLine(level: "INFO", phys: phys, cmprs: cmprs, rss: rss,
                                  detail: "\(suffix) warn=\(Int(warnMB))MB hard=\(Int(hardCapMB))MB")
            memoryLog.notice("\(line, privacy: .public)")
            appendLog(line)
        }
    }

    private func triggerRestart(phys: Double, cmprs: Double, rss: Double) {
        restarting = true
        stop()
        let now = Date().timeIntervalSince1970
        let last = UserDefaults.standard.double(forKey: Self.lastRestartKey)
        let inCooldown = last > 0 && (now - last) < Self.restartCooldownSeconds
        let shouldRelaunch = !noRelaunch && !inCooldown && Bundle.main.bundleURL.pathExtension == "app"

        let action = shouldRelaunch ? "relaunching app bundle" : (inCooldown ? "exiting without relaunch (restart cooldown active)" : "exiting without relaunch")
        let line = formatLine(level: "RESTART", phys: phys, cmprs: cmprs, rss: rss, detail: action)
        memoryLog.fault("\(line, privacy: .public)")
        appendLog(line)

        onBeforeRestart()

        if shouldRelaunch {
            UserDefaults.standard.set(now, forKey: Self.lastRestartKey)
            UserDefaults.standard.synchronize()
            let relaunch = Process()
            relaunch.executableURL = URL(fileURLWithPath: "/bin/sh")
            relaunch.arguments = ["-c", "sleep 1; /usr/bin/open \"$1\"", "_", Bundle.main.bundleURL.path]
            relaunch.standardInput = FileHandle.nullDevice
            relaunch.standardOutput = FileHandle.nullDevice
            relaunch.standardError = FileHandle.nullDevice
            try? relaunch.run()
        }

        NSApp.terminate(nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(2)) {
            exit(0)
        }
    }

    private func formatLine(level: String, phys: Double, cmprs: Double, rss: Double, detail: String) -> String {
        let iso = ISO8601DateFormatter().string(from: Date())
        let pid = ProcessInfo.processInfo.processIdentifier
        return String(format: "%@ [%@] pid=%d phys=%.1fMB cmprs=%.1fMB rss=%.1fMB %@", iso, level, pid, phys, cmprs, rss, detail)
    }

    private func appendLog(_ line: String) {
        autoreleasepool {
            let fm = FileManager.default
            let dir = logURL.deletingLastPathComponent()
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            let entry = Data((line + "\n").utf8)
            if fm.fileExists(atPath: logURL.path) {
                if let attrs = try? fm.attributesOfItem(atPath: logURL.path),
                   let size = attrs[.size] as? Int, size > Self.maxLogBytes,
                   let existing = try? Data(contentsOf: logURL) {
                    let tail = existing.suffix(Self.keepLogBytes)
                    try? tail.write(to: logURL, options: .atomic)
                }
                if let handle = try? FileHandle(forWritingTo: logURL) {
                    defer { try? handle.close() }
                    _ = try? handle.seekToEnd()
                    try? handle.write(contentsOf: entry)
                }
            } else {
                try? entry.write(to: logURL, options: .atomic)
            }
        }
    }
}
