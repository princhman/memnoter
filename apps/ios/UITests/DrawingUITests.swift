import XCTest

final class DrawingUITests: XCTestCase {
    @MainActor func testDrawingReturnsWithoutImageSelectionAfterDoneAndClose() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-data-id", UUID().uuidString]
        app.launch()
        app.openNewModuleForm()
        let field = app.textFields["Name"]
        field.tap(); field.typeText("Drawing save regression")
        app.buttons["Save"].tap()
        XCTAssertTrue(app.webViews.textViews.firstMatch.existsOrWait(timeout: 15))
        app.revealEditorIfCovered()
        let actions = app.navigationBars.buttons["Note actions"].firstMatch
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == true AND hittable == true"), object: actions)], timeout: 8), .completed)
        if UIDevice.current.userInterfaceIdiom == .phone {
            let editor = app.webViews.textViews.firstMatch
            editor.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.08)).tap()
            let hideKeyboard = app.buttons["Hide keyboard"].firstMatch
            XCTAssertTrue(hideKeyboard.existsOrWait(timeout: 8))
            let insert = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Insert")).firstMatch
            let origin = app.coordinate(withNormalizedOffset: .zero)
            let start = origin.withOffset(CGVector(dx: hideKeyboard.frame.minX - 20, dy: hideKeyboard.frame.midY))
            let end = origin.withOffset(CGVector(dx: 45, dy: hideKeyboard.frame.midY))
            for _ in 0..<3 where !insert.isHittable {
                start.press(forDuration: 0.05, thenDragTo: end)
            }
            XCTAssertTrue(insert.isHittable)
            insert.tap()
        } else {
            actions.tap()
        }
        let title = UIDevice.current.userInterfaceIdiom == .phone ? "Drawing" : "Insert drawing"
        let drawingAction = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
        XCTAssertTrue(drawingAction.existsOrWait(timeout: 5)); drawingAction.tap()
        let canvas = app.scrollViews["Drawing canvas"].firstMatch
        XCTAssertTrue(canvas.existsOrWait(timeout: 10))
        app.buttons["Blue ink"].tap()
        let options = app.buttons["Drawing options"]
        options.tap()
        let finger = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Draw with finger")).firstMatch
        XCTAssertTrue(finger.existsOrWait(timeout: 5)); finger.tap()
        canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.25))
            .press(forDuration: 0.1, thenDragTo: canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.35)))
        options.tap()
        XCTAssertTrue(finger.existsOrWait(timeout: 5)); finger.tap()
        canvas.swipeUp()
        app.buttons["Done"].tap()
        XCTAssertTrue(actions.existsOrWait(timeout: 10), "Done must finish and return to the note")
        let drawing = app.webViews.images["Drawing"].firstMatch
        XCTAssertTrue(drawing.existsOrWait(timeout: 10), "The saved drawing must be embedded")
        XCTAssertTrue(canvas.waitForNonExistence(timeout: 5), "Wait for the drawing sheet to finish dismissing")
        drawing.tap()
        let imageActions = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Image actions")).firstMatch
        let edit = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Edit drawing")).firstMatch
        XCTAssertTrue(imageActions.existsOrWait(timeout: 5), "The first tap must select the drawing and expose its actions")
        XCTAssertFalse(canvas.exists, "Selecting a drawing must leave the note open")
        imageActions.tap()
        XCTAssertTrue(edit.existsOrWait(timeout: 5))
        edit.tap()
        XCTAssertTrue(app.buttons["Done"].existsOrWait(timeout: 10), "Saved strokes must reopen")
        XCTAssertTrue(app.buttons["Blue ink"].isSelected, "Reopening must retain the selected ink")
        app.buttons["Done"].tap()
        XCTAssertTrue(actions.existsOrWait(timeout: 10), "Done without edits must also dismiss without a responder cycle")
        XCTAssertFalse(imageActions.exists, "Returning from drawing editing must not leave the image toolbar selected")
        XCTAssertTrue(canvas.waitForNonExistence(timeout: 5), "Wait for the drawing sheet to finish dismissing")
        drawing.tap()
        XCTAssertTrue(imageActions.existsOrWait(timeout: 5))
        XCTAssertFalse(canvas.exists, "The first tap after returning must select the drawing again")
        imageActions.tap()
        XCTAssertTrue(edit.existsOrWait(timeout: 5))
        edit.tap()
        XCTAssertTrue(app.buttons["Close drawing"].existsOrWait(timeout: 10))
        app.buttons["Close drawing"].tap()
        XCTAssertTrue(actions.existsOrWait(timeout: 10))
        XCTAssertFalse(imageActions.exists, "Close must also return without an image selection")
        app.terminate(); app.launch()
        XCTAssertTrue(drawing.existsOrWait(timeout: 15))
        app.revealEditorIfCovered()
        XCTAssertTrue(canvas.waitForNonExistence(timeout: 5), "Wait for the drawing sheet to finish dismissing")
        drawing.tap()
        XCTAssertTrue(imageActions.existsOrWait(timeout: 5)); imageActions.tap()
        XCTAssertTrue(edit.existsOrWait(timeout: 5)); edit.tap()
        XCTAssertTrue(app.buttons["Done"].existsOrWait(timeout: 10))
        XCTAssertTrue(app.buttons["Blue ink"].isSelected, "Ink preference must survive app relaunch")
        app.buttons["Done"].tap()
        XCTAssertTrue(actions.existsOrWait(timeout: 10))
    }

    @MainActor func testUndoneStrokesStayAwayWhenDrawingContinues() throws {
        continueAfterFailure = false
        let app = openNote(named: "Undo in a note")
        let actions = app.navigationBars.buttons["Note actions"].firstMatch
        XCTAssertTrue(actions.existsOrWait(timeout: 8)); actions.tap()
        let insert = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Insert drawing")).firstMatch
        XCTAssertTrue(insert.existsOrWait(timeout: 5)); insert.tap()
        let canvas = app.scrollViews["Drawing canvas"].firstMatch
        XCTAssertTrue(canvas.existsOrWait(timeout: 10))
        app.buttons["Drawing options"].tap()
        let finger = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Draw with finger")).firstMatch
        XCTAssertTrue(finger.existsOrWait(timeout: 5)); finger.tap()
        try checkUndo(on: canvas, in: app)
    }

    @MainActor func testUndoneStrokesStayAwayInHandwritingDocuments() throws {
        continueAfterFailure = false
        for layout in ["Continuous", "Whiteboard"] {
            let app = openNote(named: "Undo in handwriting")
            let toggle = app.navigationBars.buttons["Toggle Sidebar"]
            if toggle.exists && toggle.isHittable { toggle.tap() }
            let files = app.buttons.containing(.staticText, identifier: "Files").firstMatch
            XCTAssertTrue(files.existsOrWait(timeout: 5)); files.tap()
            app.revealEditorIfCovered()
            for label in ["Create or add files", "New handwriting document", layout] {
                let button = app.buttons[label].firstMatch
                XCTAssertTrue(button.existsOrWait(timeout: 10), label); button.tap()
            }
            let canvas = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Handwriting canvas")).firstMatch
            XCTAssertTrue(canvas.existsOrWait(timeout: 10))
            try checkUndo(on: canvas, in: app)
        }
    }

    @MainActor private func openNote(named name: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-data-id", UUID().uuidString]
        app.launch()
        app.openNewModuleForm()
        let field = app.textFields["Name"]
        field.tap(); field.typeText(name)
        app.buttons["Save"].tap()
        XCTAssertTrue(app.webViews.textViews.firstMatch.existsOrWait(timeout: 15))
        app.revealEditorIfCovered()
        return app
    }

    @MainActor private func checkUndo(on canvas: XCUIElement, in app: XCUIApplication) throws {
        func draw(_ y: CGFloat) {
            canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: y))
                .press(forDuration: 0.01, thenDragTo: canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: y + 0.02)))
        }
        let undo = app.buttons["Undo"].firstMatch
        draw(0.25); draw(0.35)
        XCTAssertEqual(try lines(on: canvas), 2)
        undo.tap()
        XCTAssertEqual(try lines(on: canvas), 1)
        draw(0.45)
        XCTAssertEqual(try lines(on: canvas), 2, "Drawing must not bring back the undone line")
        undo.tap(); undo.tap()
        draw(0.55)
        XCTAssertEqual(try lines(on: canvas), 1, "Drawing must not bring back any undone line")
        undo.tap()
        app.buttons["Redo"].firstMatch.tap()
        XCTAssertEqual(try lines(on: canvas), 1, "Redo must still restore the last line")
    }

    /// Counts the dark lines that cross the middle of the canvas.
    @MainActor private func lines(on canvas: XCUIElement) throws -> Int {
        let image = try XCTUnwrap(canvas.screenshot().image.cgImage)
        let height = image.height
        var pixels = [UInt8](repeating: 0, count: height)
        let context = try XCTUnwrap(CGContext(data: &pixels, width: 1, height: height, bitsPerComponent: 8, bytesPerRow: 1,
                                             space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
        context.draw(image, in: CGRect(x: -image.width / 2, y: 0, width: image.width, height: height))
        var count = 0, dark = false
        for value in pixels[height / 5..<height * 7 / 10] {
            if value < 128, !dark { count += 1 }
            dark = value < 128
        }
        return count
    }
}
