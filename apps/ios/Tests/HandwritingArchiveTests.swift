import PencilKit
import XCTest
@testable import Memnoter

final class HandwritingArchiveTests: XCTestCase {
    func testSmallInkFillsPreviewAndDistantInkDoesNotHideTheMainSketch() throws {
        func stroke(_ points: [CGPoint]) -> PKStroke {
            let samples = points.enumerated().map { index, point in
                PKStrokePoint(location: point, timeOffset: Double(index) * 0.02,
                              size: CGSize(width: 2, height: 2), opacity: 1, force: 1,
                              azimuth: 0, altitude: .pi / 2)
            }
            return PKStroke(ink: PKInk(.pen, color: .black), path: PKStrokePath(controlPoints: samples, creationDate: Date()))
        }
        func thumbnail(_ layout: HandwritingLayout, _ strokes: [PKStroke]) throws -> Data {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: file) }
            let archive = HandwritingArchive(layout: layout, paper: .blank, origin: .zero, drawing: PKDrawing(strokes: strokes), images: [])
            try archive.encoded().write(to: file)
            return try XCTUnwrap(HandwritingArchive.readThumbnail(at: file.path))
        }

        let two = stroke([CGPoint(x: 45, y: 44), CGPoint(x: 50, y: 41), CGPoint(x: 57, y: 46),
                          CGPoint(x: 48, y: 55), CGPoint(x: 45, y: 59), CGPoint(x: 58, y: 59)])
        let small = try XCTUnwrap(UIImage(data: thumbnail(.continuous, [two]))?.cgImage)
        XCTAssertEqual(max(small.width, small.height), 176)
        let icon = try XCTUnwrap(CGContext(data: nil, width: 24, height: 28, bitsPerComponent: 8, bytesPerRow: 24,
                                          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
        icon.interpolationQuality = .high
        icon.draw(small, in: CGRect(x: 0, y: 0, width: 24, height: 28))
        let pixels = try XCTUnwrap(icon.data?.assumingMemoryBound(to: UInt8.self))
        XCTAssertGreaterThan((0..<(24 * 28)).filter { pixels[$0] < 180 }.count, 12)

        let underline = stroke([CGPoint(x: 43, y: 64), CGPoint(x: 60, y: 64), CGPoint(x: 63, y: 63)])
        let distant = stroke([CGPoint(x: -8_000, y: 9_000), CGPoint(x: -7_994, y: 9_005)])
        let compact = try thumbnail(.whiteboard, [two, underline])
        let dispersed = try thumbnail(.whiteboard, [two, underline, distant])
        XCTAssertEqual(dispersed, compact)
    }

    func testInkOnlyReaderRejectsUnknownAndMissingVersions() throws {
        let archive = HandwritingArchive(layout: .whiteboard, paper: .blank, origin: .zero, drawing: PKDrawing(), images: [])
        let bytes = try archive.encoded(includePreview: false)
        XCTAssertEqual(try HandwritingArchive.decode(bytes).layout, .whiteboard)

        let key = Data("\"version\":1".utf8)
        let range = try XCTUnwrap(bytes.range(of: key))
        var future = bytes
        future[range.upperBound - 1] = UInt8(ascii: "2")
        XCTAssertThrowsError(try HandwritingArchive.decode(future, maximumSupportedVersion: .inkOnly)) { error in
            XCTAssertEqual(error as? HandwritingArchive.Failure, .unsupportedVersion)
        }
        future[range.upperBound - 1] = UInt8(ascii: "4")
        XCTAssertThrowsError(try HandwritingArchive.decode(future)) { error in
            XCTAssertEqual(error as? HandwritingArchive.Failure, .unsupportedVersion)
        }

        var missing = bytes
        // Keep all section lengths and the valid, decodable ink payload intact.
        missing.replaceSubrange(range, with: Data("\"ignored\":1".utf8))
        XCTAssertThrowsError(try HandwritingArchive.decode(missing))
    }

    @MainActor func testFutureArchiveOpensWithSavingDisabledEvenIfThereIsALocalDraft() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
        let archive = HandwritingArchive(layout: .continuous, paper: .blank, origin: .zero, drawing: PKDrawing(), images: [])
        var future = try archive.encoded(includePreview: false)
        let key = try XCTUnwrap(future.range(of: Data("\"version\":1".utf8)))
        future[key.upperBound - 1] = UInt8(ascii: "4")
        let url = root.appendingPathComponent("Future.memink")
        try future.write(to: url)
        let doc: LibraryDocument = try await client.call("add_document", DocumentPathArgs(moduleId: module, path: url.path))
        let draft = DrawingDraftStore(directory: root, moduleId: "handwriting:\(doc.id)")
        let contentId = try XCTUnwrap(doc.contentId)
        try await draft.save(archive.recoveryBytes(ink: archive.drawing.dataRepresentation(),
                                                   .init(base: contentId, name: doc.name, moduleId: module)), revision: 1)

        let model = HandwritingModel(document: doc, client: client, directory: root, preferences: .standard)
        await model.load()
        XCTAssertNil(model.layout)
        XCTAssertFalse(model.canvas.isUserInteractionEnabled)
        XCTAssertEqual(model.error, HandwritingArchive.Failure.unsupportedVersion.localizedDescription)
        try await model.flush(publish: true)
        let documents: [LibraryDocument] = try await client.call("list_documents", Empty())
        XCTAssertEqual(documents.first?.contentId, contentId)
    }

    // Desktop's portable ink (apps/shared-ui/src/lib/handwriting-archive.ts).
    // Regenerate the iPad fixture with TEST_RUNNER_MEMNOTER_WRITE_FIXTURES=1,
    // then the desktop one with WRITE_FIXTURES=1 in tests/drawings.test.mjs.
    private static let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures")

    private static func stroke(_ points: [CGPoint], _ ink: PKInk = PKInk(.pen, color: .black)) -> PKStroke {
        let samples = points.enumerated().map { index, point in
            PKStrokePoint(location: point, timeOffset: Double(index) * 0.02, size: CGSize(width: 3, height: 3),
                          opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        return PKStroke(ink: ink, path: PKStrokePath(controlPoints: samples, creationDate: Date()))
    }

    private static func inkStart(_ bytes: Data) -> Int {
        func length(_ offset: Int) -> Int { Int(bytes.subdata(in: offset..<offset + 4).withUnsafeBytes { UInt32(littleEndian: $0.loadUnaligned(as: UInt32.self)) }) }
        return 16 + length(8) + length(12)
    }

    func testReleasedReadersSkipThePortableCopyAndAStaleCopyIsIgnored() throws {
        let one = Self.stroke([CGPoint(x: 10, y: 10), CGPoint(x: 60, y: 40), CGPoint(x: 90, y: 20)])
        let archive = HandwritingArchive(layout: .whiteboard, paper: .grid, origin: CGPoint(x: -40, y: 25),
                                         drawing: PKDrawing(strokes: [one]), viewport: HandwritingViewport(x: 10, y: 20, zoom: 1.5), images: [])
        let bytes = try archive.encoded(includePreview: false)
        let start = Self.inkStart(bytes)
        // A released build passes everything after the manifest to PencilKit.
        XCTAssertEqual(try PKDrawing(data: bytes.subdata(in: start..<bytes.count)).strokes.count, 1)
        XCTAssertEqual(try HandwritingArchive.decode(bytes, maximumSupportedVersion: .inkOnly).drawing.strokes.count, 1)
        let split = PortableTrailer.split(bytes, ink: start..<bytes.count)
        XCTAssertLessThan(split.native.upperBound, bytes.count)
        XCTAssertEqual(split.portable?.strokes.map(\.kind), ["native"])

        // An older editor rewrote the ink but kept the old copy after it.
        let rewritten = PKDrawing(strokes: [one, Self.stroke([CGPoint(x: 0, y: 0), CGPoint(x: 5, y: 80)])]).dataRepresentation()
        let stale = bytes.prefix(start) + rewritten + bytes.subdata(in: split.native.upperBound..<bytes.count)
        XCTAssertNil(PortableTrailer.split(stale, ink: start..<stale.count).portable)
        XCTAssertEqual(try HandwritingArchive.decode(stale).drawing.strokes.count, 2)
    }

    func testDesktopPortableArchiveOpensAndResavesForReleasedBuilds() throws {
        let bytes = try Data(contentsOf: Self.fixtures.appendingPathComponent("handwriting-desktop.memink"))
        XCTAssertThrowsError(try HandwritingArchive.decode(bytes, maximumSupportedVersion: .images)) { error in
            XCTAssertEqual(error as? HandwritingArchive.Failure, .unsupportedVersion)
        }
        let archive = try HandwritingArchive.decode(bytes)
        XCTAssertEqual(archive.layout, .whiteboard)
        XCTAssertEqual(archive.paper, .grid)
        XCTAssertEqual(archive.origin, CGPoint(x: -512, y: 300))
        XCTAssertEqual(archive.viewport?.zoom, 0.75)
        XCTAssertEqual(archive.images.count, 1)
        // The desktop erased the iPad's pen stroke, kept its marker and drew a new line.
        XCTAssertEqual(archive.drawing.strokes.map(\.ink.inkType), [.marker, .pen])
        let line = try XCTUnwrap(archive.drawing.strokes.last)
        XCTAssertEqual(line.path.first?.location.x ?? 0, 200, accuracy: 0.5)

        // Saving on the iPad writes a version every released build reads.
        let resaved = try archive.encoded()
        let reopened = try HandwritingArchive.decode(resaved, maximumSupportedVersion: .images)
        XCTAssertEqual(reopened.drawing.strokes.count, 2)
        XCTAssertEqual(reopened.images, archive.images)
        XCTAssertEqual(reopened.paper, .grid)
        XCTAssertEqual(reopened.viewport?.x, archive.viewport?.x)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        try resaved.write(to: file)
        XCTAssertNotNil(try HandwritingArchive.readThumbnail(at: file.path))
    }

    func testIpadFixtureCarriesACurrentPortableCopy() throws {
        let url = Self.fixtures.appendingPathComponent("handwriting-ipad.memink")
        if ProcessInfo.processInfo.environment["MEMNOTER_WRITE_FIXTURES"] == "1" {
            let png = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 30)).image { context in
                UIColor.systemTeal.setFill(); context.fill(CGRect(x: 0, y: 0, width: 40, height: 30))
            }.pngData()!
            let image = try DrawingImage.restore(id: UUID(uuidString: "6B0C1D4E-2F3A-4B5C-8D9E-0F1A2B3C4D5E")!,
                                                 frame: CGRect(x: -480, y: 340, width: 160, height: 120), bytes: png)
            let pen = Self.stroke([CGPoint(x: 40, y: 60), CGPoint(x: 120, y: 90), CGPoint(x: 180, y: 70)])
            let marker = Self.stroke([CGPoint(x: 30, y: 140), CGPoint(x: 220, y: 150)], PKInk(.marker, color: .systemYellow))
            let archive = HandwritingArchive(layout: .whiteboard, paper: .lined, origin: CGPoint(x: -512, y: 300),
                                             drawing: PKDrawing(strokes: [pen, marker]),
                                             viewport: HandwritingViewport(x: -400, y: 420, zoom: 1.25), images: [image])
            try archive.encoded().write(to: url)
        }
        let bytes = try Data(contentsOf: url)
        let archive = try HandwritingArchive.decode(bytes, maximumSupportedVersion: .images)
        // tests/drawings.test.mjs checks its portable copy from the desktop side.
        XCTAssertEqual(archive.drawing.strokes.count, 2)
        XCTAssertEqual(archive.images.count, 1)
        XCTAssertEqual(archive.viewport?.zoom, 1.25)
    }
}
