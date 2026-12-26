import AVFoundation
import AudioToolbox
import XCTest
@testable import Memnoter

/// One second of a tone as ADTS AAC, what the microphone segment writes.
private func writeTone(_ url: URL, seconds: Double = 1) throws {
    var format = AudioStreamBasicDescription(mSampleRate: 16_000, mFormatID: kAudioFormatMPEG4AAC, mFormatFlags: 0,
        mBytesPerPacket: 0, mFramesPerPacket: 1024, mBytesPerFrame: 0, mChannelsPerFrame: 1, mBitsPerChannel: 0, mReserved: 0)
    var file: ExtAudioFileRef?
    XCTAssertEqual(ExtAudioFileCreateWithURL(url as CFURL, kAudioFileAAC_ADTSType, &format, nil,
                                             AudioFileFlags.eraseFile.rawValue, &file), noErr)
    let pcm = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    var client = pcm.streamDescription.pointee
    XCTAssertEqual(ExtAudioFileSetProperty(file!, kExtAudioFileProperty_ClientDataFormat,
                                           UInt32(MemoryLayout.size(ofValue: client)), &client), noErr)
    let buffer = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: AVAudioFrameCount(16_000 * seconds))!
    buffer.frameLength = buffer.frameCapacity
    for i in 0..<Int(buffer.frameLength) { buffer.int16ChannelData![0][i] = Int16(sin(Double(i) / 6) * 8000) }
    XCTAssertEqual(ExtAudioFileWrite(file!, buffer.frameLength, buffer.audioBufferList), noErr)
    ExtAudioFileDispose(file!)
}

private func duration(_ url: URL) throws -> Double {
    let file = try AVAudioFile(forReading: url)
    return Double(file.length) / file.fileFormat.sampleRate
}

@MainActor private final class FakeSegment: LectureSegment {
    var seconds = 1.0
    var isRecording = true
    func stop() { isRecording = false }
}

@MainActor private final class FakeSystem {
    struct Filed { let id: String; let moduleId: String?; let name: String; let seconds: Double }
    var permission = true
    var microphone = true
    var foreground = true
    var space: Int64 = .max
    var fileFails = false
    var filed: [Filed] = []
    var segments: [FakeSegment] = []
    var host: LectureHost {
        LectureHost(
            requestPermission: { self.permission },
            activate: { if !self.microphone { throw CocoaError(.featureUnsupported) } },
            deactivate: {},
            makeSegment: { url in
                try writeTone(url)
                self.segments.append(FakeSegment())
                return self.segments.last!
            },
            freeSpace: { self.space },
            isForeground: { self.foreground },
            name: { "Lecture 1 Jan, 09:00" },
            file: { id, moduleId, name, audio in
                if self.fileFails { throw CocoaError(.fileWriteOutOfSpace) }
                self.filed.append(Filed(id: id, moduleId: moduleId, name: name, seconds: try duration(audio)))
            })
    }
}

@MainActor final class LectureRecorderTests: XCTestCase {
    private var root = URL.temporaryDirectory

    override func setUp() async throws {
        root = URL.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    }
    override func tearDown() async throws { try? FileManager.default.removeItem(at: root) }

    private func folders() -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
    }

    func testStartAndStopFileOneRecording() async throws {
        let system = FakeSystem()
        let recorder = LectureRecorder(root: root, host: system.host)
        await recorder.start(moduleId: "module")
        await recorder.start(moduleId: "other")
        XCTAssertEqual(system.segments.count, 1)
        let id = try XCTUnwrap(recorder.active?.id)
        await recorder.stop()?.value
        XCTAssertNil(recorder.active)
        XCTAssertNil(recorder.stop())
        XCTAssertEqual(system.filed.map(\.id), [id])
        XCTAssertEqual(system.filed[0].moduleId, "module")
        XCTAssertEqual(system.filed[0].seconds, 1, accuracy: 0.2)
        XCTAssertEqual(recorder.saved, [.init(id: id, name: "Lecture 1 Jan, 09:00")])
        XCTAssertEqual(folders(), [])
    }

    func testRefusedPermissionAndFullDiskRecordNothing() async {
        let system = FakeSystem()
        let recorder = LectureRecorder(root: root, host: system.host)
        system.permission = false
        await recorder.start(moduleId: "module")
        XCTAssertTrue(recorder.permissionDenied)
        system.permission = true
        system.space = 1
        await recorder.start(moduleId: "module")
        XCTAssertNotNil(recorder.notice)
        XCTAssertNil(recorder.active)
        XCTAssertEqual(folders(), [])
    }

    func testRecordingLeftByAKillIsRecovered() async throws {
        let system = FakeSystem()
        let killed = LectureRecorder(root: root, host: system.host)
        await killed.start(moduleId: "module")
        let id = try XCTUnwrap(killed.active?.id)
        let folder = root.appendingPathComponent(id)
        // A second segment whose last frame was cut off by the kill.
        let second = folder.appendingPathComponent("0002.aac")
        try writeTone(second)
        try Data(try Data(contentsOf: second).dropLast(9)).write(to: second)
        try writeTone(folder.appendingPathComponent("0003.aac"))

        system.fileFails = true
        let relaunched = LectureRecorder(root: root, host: system.host)
        await relaunched.recover()
        XCTAssertEqual(folders(), [id], "audio is kept until the core has it")
        XCTAssertNotNil(relaunched.notice)
        system.fileFails = false
        await relaunched.recover()
        XCTAssertEqual(system.filed.map(\.name), ["Lecture 1 Jan, 09:00"])
        XCTAssertEqual(system.filed[0].seconds, 3, accuracy: 0.4)
        XCTAssertEqual(folders(), [])
    }

    func testInterruptionResumesInANewSegment() async throws {
        let system = FakeSystem()
        let recorder = LectureRecorder(root: root, host: system.host)
        await recorder.start(moduleId: nil)
        NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil,
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue])
        await Task.yield()
        XCTAssertTrue(recorder.interrupted)
        XCTAssertFalse(system.segments[0].isRecording)
        // In the background iOS may refuse the microphone for now.
        system.microphone = false
        system.foreground = false
        recorder.interruptionFinished()
        XCTAssertTrue(recorder.interrupted)
        system.microphone = true
        recorder.becameActive()
        XCTAssertFalse(recorder.interrupted)
        XCTAssertEqual(system.segments.count, 2)
        await recorder.stop()?.value
        XCTAssertEqual(system.filed[0].seconds, 2, accuracy: 0.3)
    }

    func testInterruptionThatCannotResumeKeepsTheAudioAndSaysSo() async {
        let system = FakeSystem()
        let recorder = LectureRecorder(root: root, host: system.host)
        await recorder.start(moduleId: nil)
        recorder.interruptionBegan()
        system.microphone = false
        recorder.becameActive()
        XCTAssertNotNil(recorder.active, "a call still going on does not end the recording")
        recorder.interruptionFinished()
        XCTAssertNil(recorder.active)
        XCTAssertEqual(recorder.notice, LectureRecorder.interruptedNotice)
        await recorder.recover()
        for _ in 0..<50 where system.filed.isEmpty { try? await Task.sleep(for: .milliseconds(100)) }
        XCTAssertEqual(system.filed.count, 1)
    }

    func testLongLectureContinuesInASecondPartAndLowSpaceStops() async {
        let system = FakeSystem()
        let recorder = LectureRecorder(root: root, host: system.host, partSeconds: 1)
        await recorder.start(moduleId: nil)
        recorder.tick()
        XCTAssertEqual(recorder.active?.name, "Lecture 1 Jan, 09:00 (part 2)")
        for _ in 0..<50 where system.filed.isEmpty { try? await Task.sleep(for: .milliseconds(100)) }
        XCTAssertEqual(system.filed.map(\.name), ["Lecture 1 Jan, 09:00"])
        system.segments.last?.seconds = 0
        system.space = 1
        for _ in 0..<20 { recorder.tick() }
        XCTAssertNil(recorder.active)
        XCTAssertNotNil(recorder.notice)
    }

    func testFinishedFileReachesTheCore() async throws {
        let directory = root.appendingPathComponent("vault", isDirectory: true)
        let client = try await CoreClient.open(directory)
        var host = LectureHost.device(client: client, directory: directory)
        host.requestPermission = { true }
        host.activate = {}
        host.deactivate = {}
        host.makeSegment = { url in try writeTone(url); return FakeSegment() }
        let recorder = LectureRecorder(root: directory.appendingPathComponent("lecture-recording"), host: host)
        for _ in 0..<2 {
            await recorder.start(moduleId: nil)
            await recorder.stop()?.value
        }
        XCTAssertNil(recorder.notice)
        let files: [LibraryDocument] = try await client.call("list_documents", Empty())
        XCTAssertEqual(files.map(\.kind), ["recording", "recording"])
        XCTAssertEqual(Set(files.map(\.id)), Set(recorder.saved.map(\.id)))
        XCTAssertTrue(files.allSatisfy { $0.available && $0.size > 1000 })
        XCTAssertEqual(Set(files.map(\.name)).count, 2)
    }
}
