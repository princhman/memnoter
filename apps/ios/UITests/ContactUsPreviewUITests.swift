import XCTest

/// Temporary, on the preview branch only: walks "Contact us" as a person would, for
/// stills and a recording. The server is a stand-in on the host.
final class ContactUsPreviewUITests: XCTestCase {
    private var directory: String { ProcessInfo.processInfo.environment["SHOT_DIR"] ?? NSTemporaryDirectory() }
    /// "iphone-light": the device and the appearance the host set.
    private var device: String { ProcessInfo.processInfo.environment["SHOT_DEVICE"] ?? "device" }
    private var look: String { ProcessInfo.processInfo.environment["SHOT_LOOK"] ?? "light" }

    @MainActor func testStills() throws {
        continueAfterFailure = false
        let app = launch()
        openAbout(app)
        pause(1.5)
        shot("about")
        app.buttons["Contact us"].tap()
        require(app.navigationBars["Contact us"], app)
        pause(2)
        shot("sheet-empty")
        dump(app, "sheet")
        if look == "largest-text" {
            app.swipeUp()
            pause(1.5)
            shot("sheet-scrolled")
        }
    }

    @MainActor func testRecording() throws {
        continueAfterFailure = false
        let app = launch()
        openAbout(app)
        pause(1)
        ask("\(device)-contact-us-\(look).start")
        pause(1.2)
        app.buttons["Contact us"].tap()
        let message = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Message")).firstMatch
        require(message, app)
        pause(0.8)
        message.tap()
        for word in ["Scrolling ", "stutters ", "in ", "long ", "notes"] { message.typeText(word) }
        pause(1)
        attach(app, button: "Add screenshot or video", kind: "Screenshot")
        require(app.staticTexts["Screenshot"], app)
        pause(1)
        attach(app, button: "Add video", kind: "Video")
        let video = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Video, ")).firstMatch
        require(video, app)
        pause(1.5)
        shot("sheet-filled")
        app.navigationBars.buttons["Send"].tap()
        let thanks = app.alerts["Thank you, your message was sent"]
        require(thanks, app, timeout: 30)
        pause(2)
        shot("sent")
        ask("\(device)-contact-us-\(look).stop")
        thanks.buttons["OK"].tap()
    }

    @MainActor func testFailedSend() throws {
        continueAfterFailure = false
        let app = launch(path: "/fail/api/feedback")
        openAbout(app)
        app.buttons["Contact us"].tap()
        let message = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Message")).firstMatch
        require(message, app)
        message.tap()
        message.typeText("Review does not open")
        app.navigationBars.buttons["Send"].tap()
        let instead = app.buttons["Email instead"]
        require(instead, app)
        pause(1.5)
        shot("send-failed")
        XCTAssertEqual(app.keyboards.count, 0, "The keyboard must not cover how the send went")
        XCTAssertTrue(instead.isHittable)
        instead.tap()
        pause(2.5)
        shot("email-instead")
    }

    @MainActor private func launch(path: String = "/api/feedback") -> XCUIApplication {
        let app = XCUIApplication()
        // The second argument pair is the address this device last sent with.
        app.launchArguments = ["--ui-testing-data-id", UUID().uuidString, "-feedbackEmail", "reader@example.com"]
        app.launchEnvironment["MEMNOTER_FEEDBACK_URL"] = "http://127.0.0.1:8899\(path)"
        app.launch()
        return app
    }

    @MainActor private func openAbout(_ app: XCUIApplication) {
        let settings = app.buttons["Settings"].firstMatch
        if !settings.waitForExistence(timeout: 30) {
            let reveal = app.buttons["Show Sidebar"].firstMatch
            if reveal.exists { reveal.tap() }
        }
        require(settings, app)
        settings.tap()
        require(app.navigationBars["Settings"], app)
        let requests = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Feature requests")).firstMatch
        for _ in 0..<12 where !(requests.exists && requests.isHittable) { app.swipeUp() }
        require(requests, app)
    }

    /// Through the system photo picker. The newest item of a kind is the one the host added.
    @MainActor private func attach(_ app: XCUIApplication, button: String, kind: String) {
        let add = app.buttons[button].firstMatch
        require(add, app)
        if !add.isHittable { app.swipeUp() }
        add.tap()
        let library = app.buttons["Photo Library"].firstMatch
        require(library, app)
        pause(0.8)
        library.tap()
        // The picker is another process and can take a while to list anything.
        let grid = app.images.matching(identifier: "PXGGridLayout-Info")
        require(grid.firstMatch, app, timeout: 60)
        pause(1)
        let item = grid.matching(NSPredicate(format: "label BEGINSWITH %@", kind)).firstMatch
        require(item, app, timeout: 30)
        dump(app, "picker-\(kind)")
        shot("picker-\(kind.lowercased())")
        item.tap()
    }

    @MainActor private func require(_ element: XCUIElement, _ app: XCUIApplication, timeout: TimeInterval = 15,
                                    file: StaticString = #filePath, line: UInt = #line) {
        if element.waitForExistence(timeout: timeout) { return }
        shot("failed")
        dump(app, "failed")
        XCTFail("Missing \(element)", file: file, line: line)
    }

    @MainActor private func dump(_ app: XCUIApplication, _ name: String) {
        let url = URL(fileURLWithPath: directory).appendingPathComponent("\(device)-\(name)-\(look).txt")
        try? app.debugDescription.write(to: url, atomically: true, encoding: .utf8)
    }

    private func shot(_ name: String) {
        ask("\(device)-\(name)-\(look).shot")
    }

    /// Asks the host for something only it can do, and waits until it has.
    private func ask(_ request: String) {
        let url = URL(fileURLWithPath: directory).appendingPathComponent("\(request).ask")
        FileManager.default.createFile(atPath: url.path, contents: nil)
        let deadline = Date().addingTimeInterval(40)
        while FileManager.default.fileExists(atPath: url.path), Date() < deadline { Thread.sleep(forTimeInterval: 0.1) }
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path), "The host did not answer \(request)")
    }

    private func pause(_ seconds: TimeInterval) {
        Thread.sleep(forTimeInterval: seconds)
    }
}
