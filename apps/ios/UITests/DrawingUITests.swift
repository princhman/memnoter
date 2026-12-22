import XCTest

final class DrawingUITests: XCTestCase {
    @MainActor func testHandwritingHistoryUsesTwoAndThreeFingerTaps() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "Handwriting editing is available on iPad")
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-data-id", UUID().uuidString]
        app.launch()
        app.openNewModuleForm()
        let name = app.textFields["Name"]
        name.tap()
        name.typeText("Handwriting history")
        app.buttons["Save"].tap()
        XCTAssertTrue(name.waitForNonExistence(timeout: 5), "Wait for the module form to dismiss")
        XCTAssertTrue(app.buttons["New folder"].firstMatch.waitForNonExistence(timeout: 5),
                      "Wait for the module creation menu to dismiss")
        XCTAssertTrue(app.webViews.textViews.firstMatch.existsOrWait(timeout: 15))
        app.revealEditorIfCovered()
        XCTAssertTrue(app.buttons["Hide Sidebar"].firstMatch.waitForNonExistence(timeout: 5),
                      "Wait for the sidebar to dismiss before opening the module section picker")

        let hittable = NSPredicate(format: "exists == true AND hittable == true")
        let section = app.navigationBars.buttons["Select module section"].firstMatch
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: hittable, object: section)],
                                     timeout: 8), .completed)
        section.tap()
        let files = app.buttons["Files"].firstMatch
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: hittable, object: files)],
                                     timeout: 5), .completed)
        files.tap()
        XCTAssertTrue(files.waitForNonExistence(timeout: 5), "Wait for the module section picker to dismiss")

        for layout in ["Continuous", "Whiteboard"] {
            let create = app.buttons["Create or add files"].firstMatch
            XCTAssertTrue(create.existsOrWait(timeout: 10))
            create.tap()
            app.buttons["New handwriting document"].firstMatch.tap()
            app.buttons[layout].firstMatch.tap()
            let canvas = app.descendants(matching: .any)["Handwriting canvas"].firstMatch
            let undo = app.buttons["Undo"].firstMatch
            let redo = app.buttons["Redo"].firstMatch
            XCTAssertTrue(undo.existsOrWait(timeout: 10))
            XCTAssertTrue(canvas.existsOrWait(timeout: 5))
            canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.32))
                .press(forDuration: 0.08, thenDragTo: canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.41)))
            XCTAssertTrue(undo.isEnabled, "One drawn stroke can be undone in \(layout)")
            XCTAssertFalse(redo.isEnabled)
            if layout == "Whiteboard" {
                canvas.pinch(withScale: 1.3, velocity: 1)
                XCTAssertTrue(undo.isEnabled, "Pinching leaves the ink unchanged")
                XCTAssertFalse(redo.isEnabled)
            }
            // XCTest can treat the continuous canvas's PencilKit tiles as
            // occluding its scroll view. The window center is on the canvas.
            let drawingWindow = app.windows.firstMatch
            drawingWindow.tap(withNumberOfTaps: 1, numberOfTouches: 2)
            XCTAssertFalse(undo.isEnabled, "A two-finger tap removed the only stroke in \(layout)")
            XCTAssertTrue(redo.isEnabled)
            drawingWindow.tap(withNumberOfTaps: 1, numberOfTouches: 3)
            XCTAssertTrue(undo.isEnabled, "A three-finger tap restored the stroke in \(layout)")
            XCTAssertFalse(redo.isEnabled)
            app.buttons["Close handwriting"].tap()
            XCTAssertTrue(create.existsOrWait(timeout: 10))
        }
    }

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
}
