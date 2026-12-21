import PencilKit
import XCTest
@testable import Memnoter

final class HandwritingArchiveTests: XCTestCase {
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
        try await draft.save(archive.recoveryBytes(ink: archive.drawing.dataRepresentation(), basedOn: contentId), revision: 1)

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
