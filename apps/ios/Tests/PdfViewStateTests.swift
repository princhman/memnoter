import XCTest
import WebKit
@testable import Memnoter

@MainActor final class PdfViewStateTests: XCTestCase {
    func testPdfPositionSurvivesNativeSaveAndRestartAndOldRecordsStillLoad() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let suite = "PdfViewStateTests.\(UUID().uuidString)"
        let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer {
            preferences.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: directory)
        }
        preferences.set(["old": ["page": 2, "zoom": 1.25]], forKey: "pdfViewState")
        let client = try await CoreClient.open(directory)
        let frame = CGRect(x: 0, y: 0, width: 800, height: 600)
        let window = (UIApplication.shared.connectedScenes.first as? UIWindowScene).map { UIWindow(windowScene: $0) } ?? UIWindow(frame: frame)
        window.frame = frame
        window.isHidden = false
        defer { window.isHidden = true }

        func load(_ session: WebSession, script: String) async throws {
            session.web.stopLoading()
            session.web.frame = window.bounds
            window.addSubview(session.web)
            session.web.loadHTMLString("<script>\(script); window.testLoaded = true;</script>", baseURL: URL(string: "memnoter-app://localhost/editor.html"))
            let deadline = ContinuousClock.now + .seconds(30)
            while ContinuousClock.now < deadline {
                if (try? await session.web.evaluateJavaScript("window.testLoaded === true")) as? Bool == true { return }
                try await Task.sleep(for: .milliseconds(50))
            }
            XCTFail("PDF state test page did not load")
        }

        let session = WebSession(client: client, directory: directory, preferences: preferences)
        defer { session.dispose() }
        try await load(session, script: """
            const post = payload => window.webkit.messageHandlers.memnoter.postMessage({kind: 'event', event: 'pdfViewState', payload});
            post({documentId: 'position', page: 3, zoom: 1.5, horizontal: 425.5, vertical: 0.625});
            post({documentId: 'badHorizontal', page: 1, zoom: 1, horizontal: -1});
            post({documentId: 'badVertical', page: 1, zoom: 1, vertical: 1.1});
            post({documentId: 'badType', page: 1, zoom: 1, horizontal: '425'});
            """)
        let saved = try XCTUnwrap(preferences.dictionary(forKey: "pdfViewState"))
        let position = try XCTUnwrap(saved["position"] as? [String: Any])
        XCTAssertEqual(position["horizontal"] as? Double, 425.5)
        XCTAssertEqual(position["vertical"] as? Double, 0.625)
        XCTAssertNil(saved["badHorizontal"])
        XCTAssertNil(saved["badVertical"])
        XCTAssertNil(saved["badType"])
        session.web.removeFromSuperview()

        let restarted = WebSession(client: client, directory: directory, preferences: preferences)
        defer { restarted.dispose(); restarted.web.removeFromSuperview() }
        try await load(restarted, script: "")
        let restoredValue = try await restarted.web.evaluateJavaScript("window.__memnoterPdfViewState")
        let restored = try XCTUnwrap(restoredValue as? [String: Any])
        let restoredPosition = try XCTUnwrap(restored["position"] as? [String: Any])
        XCTAssertEqual(restoredPosition["page"] as? Int, 3)
        XCTAssertEqual(restoredPosition["zoom"] as? Double, 1.5)
        XCTAssertEqual(restoredPosition["horizontal"] as? Double, 425.5)
        XCTAssertEqual(restoredPosition["vertical"] as? Double, 0.625)
        let old = try XCTUnwrap(restored["old"] as? [String: Any])
        XCTAssertEqual(old["page"] as? Int, 2)
        XCTAssertEqual(old["zoom"] as? Double, 1.25)
        XCTAssertNil(old["horizontal"])
        XCTAssertNil(old["vertical"])
    }
}
