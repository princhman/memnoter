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
}
