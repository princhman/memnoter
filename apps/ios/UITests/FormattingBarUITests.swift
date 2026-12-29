import XCTest

final class FormattingBarUITests: XCTestCase {
    @MainActor func testCollapseKeepsTypingAndSurvivesRelaunch() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "iPad formatting toolbar")
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-data-id", UUID().uuidString]
        app.launch()
        app.openNewModuleForm()
        let name = app.textFields["Name"]
        name.tap()
        name.typeText("Natural deduction")
        app.buttons["Save"].tap()
        let editor = app.webViews.textViews.firstMatch
        let collapse = app.buttons["Collapse formatting toolbar"].firstMatch
        let show = app.buttons["Show formatting toolbar"].firstMatch
        func focusNote() {
            XCTAssertTrue(editor.existsOrWait(timeout: 20))
            app.revealEditorIfCovered()
            editor.tap()
        }
        focusNote()
        XCTAssertTrue(collapse.existsOrWait(timeout: 5))
        app.typeText("A proof starts with premises.\n")
        XCTAssertTrue(app.webViews.staticTexts["A proof starts with premises."].existsOrWait(timeout: 5))
        collapse.tap()
        XCTAssertTrue(show.existsOrWait(timeout: 5))
        let original = show.frame
        let destination = app.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.2))
        show.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.25, thenDragTo: destination, withVelocity: 660, thenHoldForDuration: 0.2)
        XCTAssertTrue(show.exists)
        XCTAssertLessThan(show.frame.maxX, app.frame.width / 4)
        XCTAssertLessThan(show.frame.maxY, original.midY)
        app.typeText("Which rule applies next?")
        XCTAssertTrue(app.webViews.staticTexts["Which rule applies next?"].existsOrWait(timeout: 5))
        XCTAssertFalse(collapse.exists)
        app.terminate()
        app.launch()
        focusNote()
        XCTAssertTrue(show.existsOrWait(timeout: 5))
        XCTAssertFalse(collapse.exists)
        XCTAssertLessThan(show.frame.maxX, app.frame.width / 4)
        XCTAssertLessThan(show.frame.maxY, original.midY)
        show.tap()
        XCTAssertTrue(collapse.existsOrWait(timeout: 5))
        XCTAssertFalse(show.exists)
    }
}
