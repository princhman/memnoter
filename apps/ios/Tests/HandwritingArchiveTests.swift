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
        future[range.upperBound - 1] = UInt8(ascii: "3")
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
        future[key.upperBound - 1] = UInt8(ascii: "3")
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
}
