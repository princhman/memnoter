import XCTest

extension XCUIElement {
    @MainActor func existsOrWait(timeout: TimeInterval) -> Bool {
        exists || waitForExistence(timeout: timeout)
    }
}

extension XCUIApplication {
    @MainActor func openNewModuleForm() {
        let add = buttons["Add"].firstMatch
        if !add.existsOrWait(timeout: 3) {
            let reveal = buttons["Show Sidebar"].firstMatch
            if reveal.exists { reveal.tap() }
            else { buttons["Toggle Sidebar"].firstMatch.tap() }
        }
        XCTAssertTrue(add.existsOrWait(timeout: 10))
        add.tap()
        buttons["New module"].firstMatch.tap()
        XCTAssertTrue(textFields["Name"].existsOrWait(timeout: 5))
    }
}
