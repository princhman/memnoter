import XCTest

final class FileDragUITests: XCTestCase {
    @MainActor func testDragKeepsThePressedRowWhenTheMenuOpens() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "iPad file list drag")
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-data-id", UUID().uuidString]
        app.launch()
        app.openNewModuleForm()
        let name = app.textFields["Name"]
        name.tap()
        name.typeText("Logic")
        app.buttons["Save"].tap()
        XCTAssertTrue(app.webViews.textViews.firstMatch.existsOrWait(timeout: 15))
        let sidebar = app.navigationBars.buttons["Toggle Sidebar"]
        if sidebar.exists && sidebar.isHittable { sidebar.tap() }
        app.buttons.containing(.staticText, identifier: "Files").firstMatch.tap()
        app.revealEditorIfCovered()

        func row(_ label: String) -> XCUIElement { app.buttons[label].firstMatch }
        for chapter in ["Chapter 1", "Chapter 2", "Chapter 7"] {
            let create = row("Create or add files")
            XCTAssertTrue(create.existsOrWait(timeout: 10))
            create.tap()
            if !row("New folder").exists { row("Logic").tap() }
            row("New folder").tap()
            let field = app.alerts.textFields.firstMatch
            XCTAssertTrue(field.existsOrWait(timeout: 5))
            field.tap()
            field.typeText(chapter)
            app.alerts.buttons["Create"].tap()
            XCTAssertTrue(row(chapter).existsOrWait(timeout: 5))
        }

        let first = row("Chapter 1"), second = row("Chapter 2"), last = row("Chapter 7")
        XCTAssertGreaterThan(last.frame.midY, second.frame.midY)
        let start = last.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let target = first.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.1))
        start.press(forDuration: 1.2, thenDragTo: target, withVelocity: 300, thenHoldForDuration: 0.4)
        let reordered = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            MainActor.assumeIsolated {
                last.frame.midY < first.frame.midY && first.frame.midY < second.frame.midY
            }
        }, object: nil)
        wait(for: [reordered], timeout: 5)

        // Drop inside Chapter 2, then pull the nested folder back to the
        // edge of Chapter 1. It should become a sibling, not a child.
        let inside = second.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.5))
        start.press(forDuration: 1.2, thenDragTo: inside, withVelocity: 300, thenHoldForDuration: 0.5)
        XCTAssertTrue(last.existsOrWait(timeout: 5))
        XCTAssertGreaterThan(last.frame.midY, second.frame.midY)
        start.press(forDuration: 1.2, thenDragTo: target, withVelocity: 300, thenHoldForDuration: 0.5)
        XCTAssertLessThan(last.frame.midY, first.frame.midY)
        first.tap()
        XCTAssertTrue(last.exists)
    }
}
