import XCTest
import UIKit

final class PhoneNavigationUITests: XCTestCase {
    // Owns the phone navigation/storage contract. The existing section-focus
    // scenario covers iPad toolbars, not collapsed navigation or native Back.
    @MainActor func testReopeningSameNoteAndRelaunchPreserveEdits() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "Phone navigation scenario")
        continueAfterFailure = false
        let name = "Phone navigation"
        let app = launchNote(name)
        let editor = app.webViews.textViews.firstMatch
        editor.tap()
        let style = app.buttons["Block style"]
        XCTAssertTrue(style.existsOrWait(timeout: 5))
        let leadingControls = [style, app.buttons["Bold"], app.buttons["Italic"],
                               app.buttons["Underline"], app.buttons["Strikethrough"]]
        let positions = leadingControls.map { $0.frame.midX }
        XCTAssertTrue(zip(positions, positions.dropFirst()).allSatisfy { pair in pair.0 < pair.1 },
                      "Block style must lead the inline formatting controls from left to right")
        style.tap()
        app.buttons["H1"].tap()
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Heading 1"), object: style)], timeout: 5), .completed)
        style.tap()
        app.buttons["Text"].tap()
        editor.typeText("Saved from iPhone\nQuestion :: Answer")
        let title = app.navigationBars.staticTexts[name]
        // Narrow phones combine the module and section menus into one control.
        let separate = app.navigationBars.buttons["Module scope"]
        let scope = separate.exists ? separate : app.navigationBars.buttons["\(name), module and view"]
        XCTAssertTrue(title.exists, "The current module name must remain in the breadcrumb")
        XCTAssertTrue(scope.isHittable, "Module scope must remain reachable beside note actions")
        XCTAssertTrue(title.frame.intersects(scope.frame), "Module title must remain visible within its menu control")
        let actions = app.navigationBars.buttons["Note actions"]
        XCTAssertTrue(actions.isHittable, "Note actions must remain reachable beside the module title")
        actions.tap()
        let undo = app.buttons["Undo"]
        let redo = app.buttons["Redo"]
        XCTAssertTrue(undo.existsOrWait(timeout: 5))
        XCTAssertTrue(undo.isHittable, "Editor undo must be reachable in Note actions")
        undo.tap()
        let canRedo = NSPredicate(format: "exists == true AND enabled == true")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: canRedo, object: redo)], timeout: 5), .completed)
        XCTAssertTrue(redo.isHittable, "Editor redo must be reachable in Note actions")
        redo.tap()
        // The open menu covers its trigger; dismiss through the uncovered left margin.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.4)).tap()
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: undo)], timeout: 5), .completed)
        XCTAssertTrue(app.webViews.staticTexts["Saved from iPhone"].existsOrWait(timeout: 10), "Redo must restore the text before navigating away")
        let dismissKeyboard = app.buttons["Hide keyboard"]
        XCTAssertTrue(dismissKeyboard.existsOrWait(timeout: 5))
        dismissKeyboard.tap()

        back(in: app)
        let note = app.buttons[name]
        XCTAssertTrue(note.existsOrWait(timeout: 5))
        note.tap()
        XCTAssertTrue(app.webViews.staticTexts["Saved from iPhone"].existsOrWait(timeout: 10))

        // Reopening the currently selected row must still navigate after Back.
        back(in: app)
        XCTAssertTrue(note.existsOrWait(timeout: 5))
        note.tap()
        XCTAssertTrue(editor.existsOrWait(timeout: 10))

        app.terminate()
        app.launch()
        XCTAssertTrue(app.webViews.staticTexts["Saved from iPhone"].existsOrWait(timeout: 20))
        back(in: app)
        let review = app.buttons.containing(.staticText, identifier: "Review").firstMatch
        XCTAssertTrue(review.existsOrWait(timeout: 5))
        review.tap()
        // Review starts a new web view. Wait for the persisted card to render,
        // since the native counts toolbar is present before the queue loads.
        let question = app.webViews.staticTexts["Question"]
        XCTAssertTrue(question.waitForExistence(timeout: 40), "Review must show the saved card after relaunch")
        XCTAssertTrue(app.descendants(matching: .any)["review.counts"].exists)
        let reveal = app.buttons["Show answer"]
        let readyToReveal = NSPredicate(format: "exists == true AND enabled == true")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: readyToReveal, object: reveal)], timeout: 5), .completed)
        reveal.tap()
        let good = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Good")).firstMatch
        XCTAssertTrue(good.existsOrWait(timeout: 5))
        XCTAssertTrue(good.isHittable, "Rating must fit on a small phone")
        good.tap()
        app.buttons["Review actions"].tap()
        XCTAssertTrue(app.buttons["Undo"].isEnabled, "A phone rating must be persisted and undoable")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.4)).tap()
        back(in: app)
        XCTAssertTrue(note.existsOrWait(timeout: 5))
    }

    @MainActor func testFindClearsOnDoneAndNavigation() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "Phone navigation scenario")
        continueAfterFailure = false
        let title = "Find navigation"
        let app = launchNote(title)
        let field = app.textFields["Find in note"]
        func openFind() {
            app.navigationBars.buttons["Note actions"].tap()
            let command = app.buttons["Find in note"]
            XCTAssertTrue(command.existsOrWait(timeout: 5))
            command.tap()
            XCTAssertTrue(field.existsOrWait(timeout: 5))
            XCTAssertNotEqual(field.value as? String, "previous")
        }
        openFind()
        field.tap()
        field.typeText("previous")
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 5))
        openFind()
        field.tap()
        field.typeText("previous")
        back(in: app)
        let note = app.buttons[title]
        XCTAssertTrue(note.existsOrWait(timeout: 5))
        note.tap()
        XCTAssertTrue(app.navigationBars.buttons["Note actions"].existsOrWait(timeout: 5))
        openFind()
    }

    @MainActor func testLandscapeLibraryFileReturnsToFiles() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "Phone navigation scenario")
        continueAfterFailure = false
        let app = launchNote("Astronomy", landscape: true)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        if !app.buttons["Files"].firstMatch.isHittable {
            if app.buttons["Show Sidebar"].firstMatch.exists { app.buttons["Show Sidebar"].firstMatch.tap() }
            else { back(in: app) }
        }
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Files")).firstMatch.tap()
        let create = app.buttons["Create or add files"].firstMatch
        XCTAssertTrue(create.existsOrWait(timeout: 10))
        create.tap()
        app.buttons["New presentation"].firstMatch.tap()
        let exit = app.navigationBars.buttons.matching(NSPredicate(format: "label IN %@", ["Files", "Back to files"])).firstMatch
        XCTAssertTrue(exit.existsOrWait(timeout: 20))
        XCTAssertTrue(exit.isHittable)
        XCTAssertTrue(app.navigationBars.staticTexts["Untitled presentation"].firstMatch.existsOrWait(timeout: 5))
        exit.tap()
        XCTAssertTrue(create.existsOrWait(timeout: 10))
        XCTAssertTrue(app.buttons["Untitled presentation, Presentation"].firstMatch.existsOrWait(timeout: 5))
    }

    @MainActor func testModuleMenuStaysInPlaceWithOneTrailingAction() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "Phone navigation scenario")
        continueAfterFailure = false
        let app = launchNote("Logic")
        let bar = app.navigationBars
        let separate = bar.buttons["Select module section"]
        let combined = bar.buttons["Logic, module and view"]
        XCTAssertTrue(bar.buttons["Note actions"].existsOrWait(timeout: 5))
        let selector = separate.exists ? separate : combined
        XCTAssertTrue(selector.isHittable)
        let initial = selector.frame
        for (view, action) in [("Files", "Create or add files"), ("Questions", "Show files"), ("Notes", "Note actions")] {
            selector.tap()
            let next = app.buttons[view].firstMatch
            XCTAssertTrue(next.existsOrWait(timeout: 5))
            next.tap()
            XCTAssertTrue(bar.buttons[action].existsOrWait(timeout: 10))
            XCTAssertTrue(selector.isHittable)
            XCTAssertEqual(selector.frame.minX, initial.minX, accuracy: 2, view)
            XCTAssertEqual(selector.frame.width, initial.width, accuracy: 2, view)
        }
        bar.buttons["Note actions"].tap()
        let menuItem = { (title: String) in
            app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
        }
        XCTAssertTrue(menuItem("Add to Todo").existsOrWait(timeout: 5))
        for title in ["Undo", "Redo", "Contents", "Find in note", "Show files"] {
            XCTAssertTrue(menuItem(title).exists, title)
        }
        for title in ["Insert drawing", "Insert photo", "Add files"] {
            XCTAssertFalse(menuItem(title).exists, title)
        }
    }

    @MainActor private func launchNote(_ name: String, landscape: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-data-id", UUID().uuidString]
        if landscape { app.launchArguments.append("--ui-testing-landscape") }
        app.launch()
        app.openNewModuleForm()
        let field = app.textFields["Name"]
        field.tap()
        field.typeText(name)
        app.buttons["Save"].tap()
        let ready = NSPredicate(format: "exists == true AND enabled == true")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: ready, object: app.webViews.textViews.firstMatch)], timeout: 20), .completed)
        return app
    }

    @MainActor private func back(in app: XCUIApplication) {
        let back = app.navigationBars.buttons["Show Sidebar"]
        XCTAssertTrue(back.existsOrWait(timeout: 5), "The sidebar must remain accessible")
        back.tap()
    }
}
