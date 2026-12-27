import XCTest

extension XCUIElement {
    @MainActor func existsOrWait(timeout: TimeInterval) -> Bool {
        exists || waitForExistence(timeout: timeout)
    }
}

extension XCUIApplication {
    @MainActor func openNewModuleForm() {
        let create = buttons["New module"].firstMatch
        if UIDevice.current.userInterfaceIdiom == .phone, create.existsOrWait(timeout: 3), create.isHittable {
            create.tap()
            XCTAssertTrue(textFields["Name"].existsOrWait(timeout: 5))
            return
        }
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

    @MainActor func revealEditorIfCovered() {
        guard UIDevice.current.userInterfaceIdiom == .pad else { return }
        let hide = buttons["Hide Sidebar"].firstMatch
        if hide.exists && hide.isHittable { hide.tap() }
    }
}
