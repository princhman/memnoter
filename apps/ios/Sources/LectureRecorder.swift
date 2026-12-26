import AVFoundation
import AudioToolbox
import SwiftUI

/// One uninterrupted stretch of audio, written to disk as it arrives.
@MainActor protocol LectureSegment: AnyObject {
    var seconds: Double { get }
    var isRecording: Bool { get }
    func stop()
}

/// Everything the recorder needs from the system and the core.
struct LectureHost {
    var requestPermission: @MainActor () async -> Bool
    var activate: @MainActor () throws -> Void
    var deactivate: @MainActor () -> Void
    var makeSegment: @MainActor (URL) throws -> any LectureSegment
    var freeSpace: @MainActor () -> Int64
    var isForeground: @MainActor () -> Bool
    var name: @MainActor () async throws -> String
    var file: @MainActor (_ id: String, _ moduleId: String?, _ name: String, _ audio: URL) async throws -> Void
}

/// Records lectures straight to disk, independently of the web view.
///
/// Each recording is a folder holding `meta.json` and ADTS AAC segments. ADTS
/// has no index, so what was written survives the app being killed, and
/// segments of one recording join by appending their bytes. A finished folder
/// becomes one m4a recording document in the core, then is removed.
@MainActor @Observable final class LectureRecorder {
    struct Active: Equatable {
        let id: String
        let moduleId: String?
        let name: String
        let part: Int
        let baseName: String
    }
    struct Saved: Identifiable, Equatable { let id: String; let name: String }
    private struct Meta: Codable { let moduleId: String?; let name: String }

    static let startSpace: Int64 = 200 << 20
    /// Enough left to write the finished file and the core's copy of it.
    static let stopSpace: Int64 = 150 << 20
    static let interruptedNotice = "The recording could not resume after the interruption. What was recorded is saved to Files."

    private(set) var active: Active?
    private(set) var seconds = 0
    private(set) var interrupted = false
    var saved: [Saved] = []
    var notice: String?
    var permissionDenied = false

    private let root: URL
    private let host: LectureHost
    private let partSeconds: Double
    private var segment: (any LectureSegment)?
    private var segmentCount = 0
    private var partElapsed = 0.0
    private var earlierParts = 0.0
    private var starting = false
    private var interruptionEnded = false
    private var silentTicks = 0
    private var ticks = 0
    private var ticker: Task<Void, Never>?
    private var filing: Set<String> = []
    private var observers: [any NSObjectProtocol] = []

    init(root: URL, host: LectureHost, partSeconds: Double = 3 * 3600) {
        self.root = root
        self.host = host
        self.partSeconds = partSeconds
        observe(AVAudioSession.interruptionNotification) { recorder, type in
            if type == AVAudioSession.InterruptionType.began.rawValue { recorder.interruptionBegan() }
            else { recorder.interruptionFinished() }
        }
        observe(AVAudioSession.mediaServicesWereResetNotification) { recorder, _ in recorder.restart() }
        observe(UIApplication.didBecomeActiveNotification) { recorder, _ in recorder.becameActive() }
    }

    private func observe(_ name: Notification.Name, _ action: @escaping @MainActor (LectureRecorder, UInt?) -> Void) {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
            let type = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            MainActor.assumeIsolated {
                if let self { action(self, type) }
            }
        })
    }

    func start(moduleId: String?) async {
        guard active == nil, !starting else { return }
        starting = true
        defer { starting = false }
        guard await host.requestPermission() else { permissionDenied = true; return }
        guard host.freeSpace() >= Self.startSpace else {
            notice = "There is not enough free space to record a lecture."
            return
        }
        do {
            let name = try await host.name()
            try host.activate()
            earlierParts = 0
            try begin(moduleId: moduleId, baseName: name, part: 1)
            seconds = 0
            ticker = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(500))
                    self?.tick()
                }
            }
        } catch {
            host.deactivate()
            notice = "Recording could not start. \(error.localizedDescription)"
        }
    }

    private func begin(moduleId: String?, baseName: String, part: Int) throws {
        let next = Active(id: UUID().uuidString.lowercased(), moduleId: moduleId,
                          name: part == 1 ? baseName : "\(baseName) (part \(part))", part: part, baseName: baseName)
        let folder = root.appendingPathComponent(next.id, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try JSONEncoder().encode(Meta(moduleId: moduleId, name: next.name))
                .write(to: folder.appendingPathComponent("meta.json"), options: .atomic)
            segmentCount = 0
            partElapsed = 0
            active = next
            try startSegment()
        } catch {
            active = nil
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }

    private func startSegment() throws {
        guard let active else { return }
        segmentCount += 1
        let name = String(format: "%04d.aac", segmentCount)
        segment = try host.makeSegment(root.appendingPathComponent(active.id, isDirectory: true).appendingPathComponent(name))
        silentTicks = 0
    }

    private func endSegment() {
        guard let segment else { return }
        partElapsed += segment.seconds
        segment.stop()
        self.segment = nil
    }

    /// Stops and files what was recorded, saying why when it was not the user.
    @discardableResult func stop(_ why: String? = nil) -> Task<Void, Never>? {
        guard let finished = active else { return nil }
        endSegment()
        active = nil
        interrupted = false
        ticker?.cancel()
        host.deactivate()
        if let why { notice = why }
        return file(finished.id)
    }

    func tick() {
        guard let current = active else { return }
        ticks += 1
        if interrupted {
            if ticks % 10 == 0 { resume() }
            return
        }
        // An interruption stops the segment just before iOS announces it.
        if let segment, !segment.isRecording {
            silentTicks += 1
            if silentTicks >= 4 { restart() }
            return
        }
        silentTicks = 0
        let part = partElapsed + (segment?.seconds ?? 0)
        seconds = Int(earlierParts + part)
        if part >= partSeconds {
            endSegment()
            earlierParts += partElapsed
            do {
                try begin(moduleId: current.moduleId, baseName: current.baseName, part: current.part + 1)
            } catch {
                active = current
                stop("The recording stopped. \(error.localizedDescription)")
                return
            }
            file(current.id)
        } else if ticks % 20 == 0, host.freeSpace() < Self.stopSpace {
            stop("The recording stopped because storage is almost full. What was recorded is saved to Files.")
        }
    }

    func interruptionBegan() {
        guard active != nil else { return }
        endSegment()
        interrupted = true
        interruptionEnded = false
    }

    func interruptionFinished() {
        guard interrupted else { return }
        interruptionEnded = true
        resume()
    }

    func becameActive() {
        if interrupted { resume() }
    }

    /// A new microphone or headset is picked up by a new segment.
    func restart() {
        guard active != nil, !interrupted else { return }
        endSegment()
        interrupted = true
        interruptionEnded = false
        resume()
    }

    private func resume() {
        guard active != nil, interrupted else { return }
        do {
            try host.activate()
            try startSegment()
            interrupted = false
        } catch {
            // In the background, or during the call itself, try again later.
            if interruptionEnded && host.isForeground() { stop(Self.interruptedNotice) }
        }
    }

    /// Files recordings left behind by an app that was killed.
    func recover() async {
        let folders = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        for folder in folders where folder.lastPathComponent != active?.id {
            await file(folder.lastPathComponent)?.value
        }
    }

    @discardableResult private func file(_ id: String) -> Task<Void, Never>? {
        guard filing.insert(id).inserted else { return nil }
        let background = UIApplication.shared.beginBackgroundTask()
        return Task {
            defer {
                filing.remove(id)
                UIApplication.shared.endBackgroundTask(background)
            }
            let folder = root.appendingPathComponent(id, isDirectory: true)
            do {
                let audio = folder.appendingPathComponent("lecture.m4a")
                let meta = try? JSONDecoder().decode(Meta.self, from: Data(contentsOf: folder.appendingPathComponent("meta.json")))
                if let meta, try await Task.detached(operation: { try LectureAudio.join(folder, into: audio) }).value {
                    try await host.file(id, meta.moduleId, meta.name, audio)
                    saved.append(Saved(id: id, name: meta.name))
                }
                try FileManager.default.removeItem(at: folder)
            } catch {
                notice = "The recording is kept on this device and will be saved the next time Memnoter opens. \(error.localizedDescription)"
            }
        }
    }
}

enum LectureAudio {
    /// Writes the folder's ADTS segments into one m4a without re-encoding.
    /// Returns false when they hold no audio.
    static func join(_ folder: URL, into output: URL) throws -> Bool {
        let manager = FileManager.default
        let segments = try manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "aac" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        let joined = folder.appendingPathComponent("joined.adts")
        _ = manager.createFile(atPath: joined.path, contents: nil)
        defer { try? manager.removeItem(at: joined) }
        let writer = try FileHandle(forWritingTo: joined)
        var total = 0
        for segment in segments {
            let data = try Data(contentsOf: segment, options: .mappedIfSafe)
            // A kill can cut the last frame in half, which would garble the next.
            let whole = wholeFrames(data)
            try writer.write(contentsOf: data.prefix(whole))
            total += whole
        }
        try writer.close()
        guard total > 0 else { return false }
        try copyPackets(joined, into: output)
        return true
    }

    /// The length of the complete ADTS frames at the start of `data`.
    static func wholeFrames(_ data: Data) -> Int {
        data.withUnsafeBytes { bytes in
            var at = 0
            while at + 7 <= bytes.count, bytes[at] == 0xff, bytes[at + 1] & 0xf0 == 0xf0 {
                let length = Int(bytes[at + 3] & 3) << 11 | Int(bytes[at + 4]) << 3 | Int(bytes[at + 5]) >> 5
                if length < 7 || at + length > bytes.count { break }
                at += length
            }
            return at
        }
    }

    private static func check(_ status: OSStatus) throws {
        if status != noErr { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    private static func copyPackets(_ input: URL, into output: URL) throws {
        var source: AudioFileID?
        try check(AudioFileOpenURL(input as CFURL, .readPermission, kAudioFileAAC_ADTSType, &source))
        guard let source else { return }
        defer { AudioFileClose(source) }
        var format = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout.size(ofValue: format))
        try check(AudioFileGetProperty(source, kAudioFilePropertyDataFormat, &size, &format))
        var target: AudioFileID?
        try check(AudioFileCreateWithURL(output as CFURL, kAudioFileM4AType, &format, .eraseFile, &target))
        guard let target else { return }
        defer { AudioFileClose(target) }
        var cookieSize: UInt32 = 0
        if AudioFileGetPropertyInfo(source, kAudioFilePropertyMagicCookieData, &cookieSize, nil) == noErr, cookieSize > 0 {
            var cookie = [UInt8](repeating: 0, count: Int(cookieSize))
            try check(AudioFileGetProperty(source, kAudioFilePropertyMagicCookieData, &cookieSize, &cookie))
            try check(AudioFileSetProperty(target, kAudioFilePropertyMagicCookieData, cookieSize, cookie))
        }
        var buffer = [UInt8](repeating: 0, count: 1 << 16)
        var descriptions = [AudioStreamPacketDescription](repeating: .init(), count: 256)
        var packet: Int64 = 0
        while true {
            var bytes = UInt32(buffer.count)
            var count = UInt32(descriptions.count)
            let status = AudioFileReadPacketData(source, false, &bytes, &descriptions, packet, &count, &buffer)
            if status != kAudioFileEndOfFileError { try check(status) }
            if count == 0 { return }
            try check(AudioFileWritePackets(target, false, bytes, descriptions, packet, &count, buffer))
            packet += Int64(count)
        }
    }
}

/// AAC at 32 kbps mono, the desktop's format. The `.aac` name selects ADTS.
@MainActor final class MicrophoneSegment: LectureSegment {
    private let recorder: AVAudioRecorder
    init(_ url: URL) throws {
        recorder = try AVAudioRecorder(url: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32_000,
        ])
        guard recorder.record() else {
            throw NSError(domain: "LectureRecorder", code: 1, userInfo: [NSLocalizedDescriptionKey: "The microphone is not available."])
        }
    }
    var seconds: Double { recorder.currentTime }
    var isRecording: Bool { recorder.isRecording }
    func stop() { recorder.stop() }
}

extension LectureHost {
    @MainActor static func device(client: CoreClient, directory: URL) -> LectureHost {
        LectureHost(
            requestPermission: { await AVAudioApplication.requestRecordPermission() },
            activate: {
                let session = AVAudioSession.sharedInstance()
                // Mixing keeps another app's sound from interrupting the lecture.
                try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker])
                try session.setActive(true)
            },
            deactivate: {
                let session = AVAudioSession.sharedInstance()
                try? session.setActive(false, options: .notifyOthersOnDeactivation)
                try? session.setCategory(.soloAmbient)
            },
            makeSegment: { try MicrophoneSegment($0) },
            freeSpace: {
                let values = try? directory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
                return values?.volumeAvailableCapacityForImportantUsage ?? .max
            },
            isForeground: { UIApplication.shared.applicationState == .active },
            name: {
                let format = DateFormatter()
                format.locale = Locale(identifier: "en_US_POSIX")
                format.dateFormat = "'Lecture' d MMM, HH:mm"
                return try await client.freeRecordingName(format.string(from: Date()))
            },
            file: { id, moduleId, name, audio in
                try await client.addRecording(id: id, moduleId: moduleId, name: name, file: audio)
            })
    }
}
