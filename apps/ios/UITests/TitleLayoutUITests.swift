import XCTest
import UIKit

final class TitleLayoutUITests: XCTestCase {
    @MainActor func testTitlesUseAvailableSpaceWithoutEvictingNavigation() throws {
        continueAfterFailure = false
        let tablet = UIDevice.current.userInterfaceIdiom == .pad
        let name = tablet ? "Research methods and memory" : Array(repeating: "Research methods", count: 6).joined(separator: " ")
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-data-id", UUID().uuidString]
        app.launch()
        let add = app.buttons["New module"].firstMatch
        if !add.existsOrWait(timeout: 3) {
            let sidebar = app.buttons["Show Sidebar"]
            if sidebar.exists { sidebar.tap() }
            app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Home")).firstMatch.tap()
        }
        XCTAssertTrue(add.existsOrWait(timeout: 15))
        add.tap()
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.existsOrWait(timeout: 5))
        field.tap()
        field.typeText(name)
        app.buttons["Save"].tap()
        let editor = app.webViews.textViews.firstMatch
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == true AND enabled == true"), object: editor
        )], timeout: 20), .completed)

        if tablet {
            let hideSidebar = app.buttons["Hide Sidebar"]
            if hideSidebar.exists && hideSidebar.isHittable { hideSidebar.tap() }
        }
        let title = app.navigationBars.staticTexts[name].firstMatch
        XCTAssertTrue(title.existsOrWait(timeout: 5))
        let actions = app.navigationBars.buttons["Note actions"]
        XCTAssertTrue(actions.isHittable)
        XCTAssertTrue(app.windows.firstMatch.frame.contains(actions.frame))
        XCTAssertFalse(title.frame.intersects(actions.frame), "A title must not draw over overflow controls")
        if tablet {
            let naturalWidth = (name as NSString).size(withAttributes: [
                .font: UIFont.preferredFont(forTextStyle: .subheadline)
            ]).width
            let fits = NSPredicate { _, _ in title.exists && title.frame.width >= naturalWidth - 2 }
            XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: fits, object: title)], timeout: 5), .completed,
                           "A title that fits an iPad must keep its natural width")
        } else {
            let back = app.navigationBars.buttons["Memnoter"]
            XCTAssertTrue(back.isHittable)
            XCTAssertTrue(app.windows.firstMatch.frame.contains(back.frame))
            XCTAssertFalse(title.frame.intersects(back.frame))
        }
        let contents = app.buttons["Contents"]
        if contents.exists && contents.isHittable { contents.tap() }
        else {
            actions.tap()
            app.buttons["Contents"].tap()
        }
        let close = app.buttons["Done"].firstMatch
        XCTAssertTrue(close.existsOrWait(timeout: 5))
        XCTAssertTrue(close.isHittable)
        XCTAssertTrue(app.windows.firstMatch.frame.contains(close.frame))
        close.tap()
        XCTAssertTrue(actions.isHittable)

        if !tablet {
            app.navigationBars.buttons["Memnoter"].tap()
            app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Files")).firstMatch.tap()
            let bar = app.navigationBars
            let separate = bar.buttons["Module scope"]
            let combined = bar.buttons["All modules, module and view"]
            let scope = app.frame.width < 400 ? combined : separate
            XCTAssertTrue(scope.existsOrWait(timeout: 5))
            scope.tap()
            app.buttons[name].firstMatch.tap()
            let menu = bar.buttons["\(name), module and view"]
            XCTAssertTrue(menu.existsOrWait(timeout: 5), app.navigationBars.debugDescription)
            XCTAssertFalse(bar.staticTexts["Files"].exists)
            XCTAssertFalse(bar.buttons["Select module section"].exists)
            menu.tap()
            XCTAssertTrue(app.buttons["All modules"].firstMatch.existsOrWait(timeout: 5))
            XCTAssertTrue(app.buttons["Files"].firstMatch.isHittable)
            XCTAssertTrue(app.buttons["Review"].firstMatch.isHittable)
        }
    }
}
