import XCTest
import UIKit

final class TodoUITests: XCTestCase {
    @MainActor func testAddCompleteSettleAndCaptureFromNote() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-data-id", UUID().uuidString]
        app.launch()

        app.openNewModuleForm()
        let name = app.textFields["Name"]
        name.tap()
        name.typeText("Discrete maths")
        app.buttons["Save"].tap()
        let editor = app.webViews.textViews.firstMatch
        let ready = NSPredicate(format: "exists == true AND enabled == true")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: ready, object: editor)], timeout: 20), .completed)
        app.revealEditorIfCovered()
        editor.tap()
        for (input, rendered) in [("# Induction\n", "Induction"), ("Base cases", "Base cases")] {
            editor.typeText(input)
            XCTAssertTrue(app.webViews.staticTexts[rendered].existsOrWait(timeout: 10))
        }
        let hide = app.buttons["Hide keyboard"].firstMatch
        if hide.exists && hide.isHittable { hide.tap() }

        let actions = app.navigationBars.buttons["Note actions"]
        XCTAssertTrue(actions.existsOrWait(timeout: 5))
        actions.tap()
        let capture = app.buttons.matching(NSPredicate(format: "label == %@", "Add to Todo")).firstMatch
        XCTAssertTrue(capture.existsOrWait(timeout: 5))
        // The first iPad menu row overlaps its toolbar anchor. Tap inside the
        // visible menu content, clear of the anchor.
        capture.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).tap()
        let sheetAdd = app.textFields["todo.add"]
        XCTAssertTrue(sheetAdd.existsOrWait(timeout: 5))
        XCTAssertTrue(app.staticTexts["Discrete maths / Induction"].exists)
        if UIDevice.current.userInterfaceIdiom == .phone {
            XCTAssertTrue(app.keyboards.firstMatch.existsOrWait(timeout: 5))
        } else {
            _ = app.toolbars.buttons["Hide keyboard"].firstMatch.existsOrWait(timeout: 3)
        }
        // Typing without tapping the field also checks autofocus when the iPad
        // uses the hardware keyboard and only shows its shortcut bar.
        let linkedTitle = "Try the strong induction proof with all the examples from yesterday’s class"
        sheetAdd.typeText(linkedTitle)
        app.buttons["todo.capture.add"].tap()
        XCTAssertTrue(app.webViews.staticTexts["Base cases"].existsOrWait(timeout: 5))
        showTodo(in: app)
        app.revealEditorIfCovered()
        let source = app.buttons["todo.source.\(linkedTitle)"]
        XCTAssertTrue(source.existsOrWait(timeout: 5))

        let sourceY = source.frame.minY
        app.buttons["todo.title.\(linkedTitle)"].tap()
        let titleEditor = app.textViews["todo.titleEditor"]
        XCTAssertTrue(titleEditor.existsOrWait(timeout: 5))
        XCTAssertEqual(source.frame.minY, sourceY, accuracy: 0.1)
        titleEditor.typeText("\n")
        XCTAssertTrue(titleEditor.waitForNonExistence(timeout: 5))

        let add = app.textFields["todo.add"]
        add.tap()
        add.typeText("Keep this draft")
        if hide.exists && hide.isHittable { hide.tap() }
        source.tap()
        XCTAssertTrue(app.webViews.staticTexts["Induction"].existsOrWait(timeout: 10))
        app.navigationBars.buttons["Back to Todo"].tap()
        XCTAssertTrue(source.existsOrWait(timeout: 5))
        XCTAssertEqual(add.value as? String, "Keep this draft")

        let scope = app.navigationBars.buttons["Module scope"]
        XCTAssertTrue(scope.existsOrWait(timeout: 5))
        scope.tap()
        app.buttons["Discrete maths"].firstMatch.tap()
        XCTAssertTrue(add.existsOrWait(timeout: 5))
        XCTAssertEqual(add.value as? String, "Add a todo")
        add.tap()
        add.typeText("Save in Discrete maths")
        if hide.exists && hide.isHittable { hide.tap() }
        scope.tap()
        app.buttons["All modules"].firstMatch.tap()
        XCTAssertTrue(add.existsOrWait(timeout: 5))
        XCTAssertEqual(add.value as? String, "Keep this draft")

        add.tap()
        add.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "Keep this draft".count))
        add.typeText("Read proofs today\n")
        let check = app.buttons["todo.check.Read proofs"]
        XCTAssertTrue(check.existsOrWait(timeout: 5))
        add.typeText("Print the model in 3D\n")
        XCTAssertTrue(app.buttons["todo.check.Print the model in 3D"].existsOrWait(timeout: 5))
        check.tap()
        XCTAssertTrue(app.buttons["Done"].existsOrWait(timeout: 5))
        XCTAssertTrue(check.waitForNonExistence(timeout: 5))
        app.buttons["Done"].tap()
        XCTAssertTrue(check.existsOrWait(timeout: 5))
        XCTAssertEqual(check.label, "Mark incomplete: Read proofs")
    }

    @MainActor private func showTodo(in app: XCUIApplication) {
        showSidebar(in: app)
        let entry = app.descendants(matching: .any)["sidebar.todo"].firstMatch
        if entry.existsOrWait(timeout: 4), entry.isHittable {
            entry.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).tap()
        } else {
            app.buttons.containing(.staticText, identifier: "Todo").firstMatch.tap()
        }
    }

    @MainActor private func showSidebar(in app: XCUIApplication) {
        let hide = app.buttons["Hide keyboard"].firstMatch
        if hide.exists && hide.isHittable { hide.tap() }
        let button = app.navigationBars.buttons[UIDevice.current.userInterfaceIdiom == .phone ? "Show Sidebar" : "Toggle Sidebar"]
        if button.exists && button.isHittable { button.tap() }
    }
}
