import Foundation
import XCTest
@testable import Memnoter

final class SidebarSectionsTests: XCTestCase {
    @MainActor func testModuleMenusStayInPlaceAcrossViewsAndFocusedHeadings() {
        let module = NoteModule(id: "logic", name: "Logic", heading_numbering: false)
        for compact in [true, false] {
            for width: CGFloat in [150, 210, 249, 300, 560] {
                func bar(_ section: String, _ item: String? = nil) -> TabletBreadcrumb {
                    TabletBreadcrumb(modules: [module], scope: module.id, section: section, item: item,
                                     questionsEnabled: true, maximumWidth: width, changeScope: { _ in },
                                     changeSection: { _ in }, compact: compact)
                }
                let notes = bar("notes")
                if width == 150 { XCTAssertTrue(notes.combinesMenus) }
                if width == 560 { XCTAssertFalse(notes.combinesMenus) }
                for other in [bar("files"), bar("questions"), bar("review"),
                              bar("notes", String(repeating: "Long heading ", count: 12))] {
                    XCTAssertEqual(other.combinesMenus, notes.combinesMenus)
                    XCTAssertEqual(other.labelWidths.module, notes.labelWidths.module)
                    XCTAssertEqual(other.labelWidths.section, notes.labelWidths.section)
                }
            }
        }
    }

    func testClosedSectionTargetsRoundTripToNativeNavigation() throws {
        let data = Data("""
        {"sections":[
          {"key":"intro","title":"Introduction","number":"1","target":{"kind":"heading","id":"intro"}},
          {"key":"chapter-4294967295-27","title":"Untitled section","number":"2",
           "target":{"kind":"legacy-heading","itemId":{"client":4294967295,"clock":27}}}
        ]}
        """.utf8)
        let snapshot = try JSONDecoder().decode(SidebarSectionSnapshot.self, from: data)
        XCTAssertNil(snapshot.error)
        XCTAssertNil(snapshot.focusedKey)
        XCTAssertEqual(snapshot.sections.map { $0.label(numbered: true) }, ["1 Introduction", "2 Untitled section"])
        XCTAssertEqual(snapshot.sections.map { $0.label(numbered: false) }, ["Introduction", "Untitled section"])

        let ordinary = try XCTUnwrap(snapshot.sections.first)
        XCTAssertEqual(SidebarNoteDestination.section(ordinary.target).arguments as? [String: String],
                       ["kind": "heading", "id": "intro"])
        let legacy = try XCTUnwrap(snapshot.sections.last)
        let request = SidebarNoteDestination.section(legacy.target).arguments
        XCTAssertEqual(request["kind"] as? String, "legacy-heading")
        XCTAssertEqual(request["itemId"] as? [String: Int], ["client": 4_294_967_295, "clock": 27])
    }

    func testAnIncompleteLegacyIdentityCannotBeUsedAsADestination() {
        let partial = Data("""
        {"key":"partial","title":"Chapter","number":"1","target":{"kind":"legacy-heading","itemId":{"client":12}}}
        """.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(SidebarSection.self, from: partial))
    }
}
