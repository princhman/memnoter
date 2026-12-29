import AVFoundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import Memnoter

/// Answers like the feedback server without reaching it.
private actor FakeFeedbackServer: FeedbackTransport {
    private(set) var posts: [Data] = []
    private(set) var videos: [URL] = []
    private var postStatus = 503
    private var videoStatus = 503

    func answer(post: Int, video: Int) {
        postStatus = post
        videoStatus = video
    }

    func post(_ request: URLRequest) async throws -> (Data, URLResponse) {
        posts.append(request.httpBody ?? Data())
        return reply(request, postStatus)
    }

    func put(_ request: URLRequest, file: URL, sent: @escaping @Sendable (Int64) -> Void) async throws -> (Data, URLResponse) {
        videos.append(request.url!)
        return reply(request, videoStatus)
    }

    private func reply(_ request: URLRequest, _ status: Int) -> (Data, URLResponse) {
        let body = status == 201 ? #"{"ok":true}"# : #"{"error":"Try again later."}"#
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }

    func bodies() -> [Data] { posts }
}

/// A one-frame MOV that says where it was taken, as the camera writes it.
private func movie(at place: String) async throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).mov")
    let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
    let location = AVMutableMetadataItem()
    location.identifier = .quickTimeMetadataLocationISO6709
    location.dataType = kCMMetadataBaseDataType_UTF8 as String
    location.value = place as NSString
    writer.metadata = [location]
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 64, AVVideoHeightKey: 64,
    ])
    let frames = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
    writer.add(input)
    XCTAssertTrue(writer.startWriting())
    writer.startSession(atSourceTime: .zero)
    var frame: CVPixelBuffer?
    CVPixelBufferCreate(nil, 64, 64, kCVPixelFormatType_32BGRA, nil, &frame)
    while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertTrue(frames.append(try XCTUnwrap(frame), withPresentationTime: .zero))
    input.markAsFinished()
    writer.endSession(atSourceTime: CMTime(value: 1, timescale: 1))
    await writer.finishWriting()
    XCTAssertEqual(writer.status, .completed)
    return url
}

@MainActor final class FeedbackTests: XCTestCase {
    private let app = FeedbackApp(version: "1.2.3", platform: "iPadOS")
    private let server = FakeFeedbackServer()
    private let suite = "com.memnoter.tests.feedback.\(UUID().uuidString)"

    private func model() -> FeedbackModel {
        addTeardownBlock { [suite] in UserDefaults.standard.removePersistentDomain(forName: suite) }
        let preferences = UserDefaults(suiteName: suite)!
        return FeedbackModel(preferences: preferences, transport: server, endpoint: URL(string: "https://feedback.test/api/feedback")!)
    }

    private func sent() async throws -> [[String: Any]] {
        try await server.bodies().map { try XCTUnwrap(JSONSerialization.jsonObject(with: $0) as? [String: Any]) }
    }

    private func video(bytes: Int = 5) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).webm")
        XCTAssertTrue(FileManager.default.createFile(atPath: url.path, contents: nil))
        let handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: UInt64(bytes))
        try handle.close()
        return url
    }

    private func png(side: Int) throws -> Data {
        let context = try XCTUnwrap(CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
                                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        // Noise, so that PNG cannot make it small.
        let pixels = try XCTUnwrap(context.data).bindMemory(to: UInt8.self, capacity: context.bytesPerRow * side)
        for index in 0..<(context.bytesPerRow * side) { pixels[index] = UInt8.random(in: 0...255) }
        let image = try XCTUnwrap(context.makeImage())
        let data = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(data as CFMutableData, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return data as Data
    }

    func testRetryKeepsItsIdUntilTheContentChanges() async throws {
        let feedback = model()
        feedback.draft.message = "  It freezes  "
        func attempt() async throws -> String {
            await feedback.send(account: nil, app: app)
            let bodies = try await sent()
            return try XCTUnwrap(bodies.last?["id"] as? String)
        }
        var ids = [try await attempt()]
        let retried = try await attempt()
        XCTAssertEqual(retried, ids[0], "an unchanged retry")
        feedback.draft.message = "It freezes on scroll"
        ids.append(try await attempt())
        feedback.editEmail("reader@example.com", account: nil)
        ids.append(try await attempt())
        let picture = try png(side: 8)
        await feedback.attach { .screenshot(try FeedbackFiles.screenshot(picture)) }
        ids.append(try await attempt())
        feedback.removeScreenshot()
        ids.append(try await attempt())
        XCTAssertEqual(Set(ids).count, ids.count, "each change takes a new id")

        let file = try video()
        defer { try? FileManager.default.removeItem(at: file) }
        await feedback.attach { try await FeedbackFiles.read(file) }
        let withVideo = try await attempt()
        XCTAssertEqual(withVideo, ids.last, "adding a video")
        feedback.removeVideo()
        let withoutVideo = try await attempt()
        XCTAssertEqual(withoutVideo, ids.last, "removing it")

        let first = try await sent()[0]
        XCTAssertEqual(first["message"] as? String, "It freezes")
        XCTAssertNil(first["email"])
        XCTAssertNil(first["screenshot"])
        XCTAssertEqual(first["app"] as? [String: String], ["version": "1.2.3", "platform": "iPadOS"])
        XCTAssertEqual(feedback.draft.message, "It freezes on scroll", "a failure keeps the draft")
    }

    func testAVideoRetrySendsOnlyTheVideoUnderTheSameId() async throws {
        let feedback = model()
        let file = try video()
        defer { try? FileManager.default.removeItem(at: file) }
        feedback.draft.message = "Stutters"
        await feedback.attach { try await FeedbackFiles.read(file) }
        await server.answer(post: 201, video: 503)
        await feedback.send(account: nil, app: app)
        XCTAssertTrue(feedback.videoFailed)
        XCTAssertEqual(feedback.outcome, .videoNotSent)

        await server.answer(post: 201, video: 201)
        await feedback.send(account: nil, app: app)
        let posts = try await sent()
        let videos = await server.videos
        XCTAssertEqual(posts.count, 1, "the message is not sent again")
        XCTAssertEqual(videos.map(\.path), Array(repeating: "/api/feedback/\(posts[0]["id"] as? String ?? "")/video", count: 2))
        XCTAssertEqual(feedback.outcome, .sent)
        XCTAssertEqual(feedback.draft.message, "")
        XCTAssertNil(feedback.draft.video)
    }

    func testRemovingTheVideoAfterTheMessageWasSentStartsANewOne() async throws {
        let feedback = model()
        let file = try video()
        defer { try? FileManager.default.removeItem(at: file) }
        feedback.draft.message = "Stutters"
        await feedback.attach { try await FeedbackFiles.read(file) }
        await server.answer(post: 201, video: 503)
        await feedback.send(account: nil, app: app)
        feedback.removeVideo()
        XCTAssertEqual(feedback.draft.message, "")
        XCTAssertFalse(feedback.videoFailed)
    }

    func testMessageAndVideoLimits() async throws {
        let feedback = model()
        feedback.draft.message = String(repeating: "a", count: FeedbackLimits.message + 1)
        await feedback.send(account: nil, app: app)
        let bodies = try await sent()
        XCTAssertTrue(bodies.isEmpty)
        XCTAssertNotNil(feedback.error)

        let fits = try video(bytes: FeedbackLimits.video)
        let over = try video(bytes: FeedbackLimits.video + 1)
        defer {
            try? FileManager.default.removeItem(at: fits)
            try? FileManager.default.removeItem(at: over)
        }
        await feedback.attach { try await FeedbackFiles.read(over) }
        XCTAssertNil(feedback.draft.video)
        XCTAssertEqual(feedback.attachmentProblem, "That video is over 50 MB. Record a shorter one.")
        await feedback.attach { try await FeedbackFiles.read(fits) }
        XCTAssertEqual(feedback.draft.video?.size, FeedbackLimits.video)
        XCTAssertEqual(feedback.draft.video?.type, "video/webm")
        feedback.removeVideo()
    }

    func testAMovieLosesItsLocationOrIsNotAttached() async throws {
        let feedback = model()
        let place = "+51.5074-000.1278/"
        let file = try await movie(at: place)
        let broken = file.deletingLastPathComponent().appendingPathComponent("\(UUID().uuidString).mov")
        try Data("not a movie".utf8).write(to: broken)
        defer {
            try? FileManager.default.removeItem(at: file)
            try? FileManager.default.removeItem(at: broken)
        }
        func kept() -> Set<String> {
            Set((try? FileManager.default.contentsOfDirectory(atPath: FeedbackFiles.folder.path)) ?? [])
        }
        XCTAssertNotNil(try Data(contentsOf: file).range(of: Data(place.utf8)), "the movie says where")
        let before = kept()

        await feedback.attach { try await FeedbackFiles.read(file) }
        let prepared = try XCTUnwrap(feedback.draft.video, feedback.attachmentProblem ?? "")
        XCTAssertEqual(prepared.type, "video/quicktime")
        XCTAssertNil(try Data(contentsOf: prepared.url).range(of: Data(place.utf8)))
        XCTAssertEqual(kept().subtracting(before), [prepared.url.lastPathComponent], "only the result is kept")
        feedback.removeVideo()

        await feedback.attach { try await FeedbackFiles.read(broken) }
        XCTAssertNil(feedback.draft.video)
        XCTAssertEqual(feedback.attachmentProblem, "Could not prepare that video.")
        XCTAssertEqual(kept(), before)
    }

    func testAScreenshotStaysPNGWhileItFitsAndOtherwiseBecomesASmallerJPEG() throws {
        let data = try png(side: 600)
        XCTAssertEqual(try FeedbackFiles.screenshot(data).type, "image/png")
        let limit = data.count / 4
        let smaller = try FeedbackFiles.screenshot(data, limit: limit)
        XCTAssertEqual(smaller.type, "image/jpeg")
        XCTAssertLessThanOrEqual(smaller.data.count, limit)
    }

    func testTheEmailStartsAsTheSyncAccountsOrTheLastOneUsedAndStaysAsTheUserLeavesIt() async throws {
        let feedback = model()
        await server.answer(post: 201, video: 201)
        XCTAssertEqual(feedback.email(account: nil), "")
        feedback.editEmail("last@example.com", account: nil)
        feedback.draft.message = "Hello"
        await feedback.send(account: nil, app: app)
        XCTAssertEqual(feedback.email(account: nil), "last@example.com")
        XCTAssertEqual(feedback.email(account: "sync@example.com"), "sync@example.com")

        // A field writing back what it shows does not fix the default in place.
        feedback.editEmail("last@example.com", account: nil)
        XCTAssertNil(feedback.draft.email)

        feedback.editEmail("", account: "sync@example.com")
        XCTAssertEqual(feedback.email(account: "sync@example.com"), "", "cleared stays cleared")
        feedback.draft.message = "Hello"
        await feedback.send(account: "sync@example.com", app: app)
        let bodies = try await sent()
        XCTAssertNil(bodies.last?["email"])
        XCTAssertEqual(feedback.email(account: "sync@example.com"), "sync@example.com")
        XCTAssertEqual(feedback.email(account: nil), "last@example.com", "sending without one forgets nothing")
    }
}
