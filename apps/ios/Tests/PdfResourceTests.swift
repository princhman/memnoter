import PDFKit
import SwiftUI
import XCTest
import WebKit
@testable import Memnoter

@MainActor private final class SchemeProbe: NSObject, @preconcurrency WKURLSchemeTask {
    let request: URLRequest
    let completion: XCTestExpectation
    var response: URLResponse?
    var data = Data()
    var error: Error?
    init(url: URL, completion: XCTestExpectation) {
        request = URLRequest(url: url)
        self.completion = completion
    }
    func didReceive(_ response: URLResponse) { self.response = response }
    func didReceive(_ data: Data) { self.data.append(data) }
    func didFinish() { completion.fulfill() }
    func didFailWithError(_ error: Error) { self.error = error; completion.fulfill() }
}

final class PdfResourceTests: XCTestCase {
    @MainActor func testDeletedFileFilterReturnsToAllModules() {
        XCTAssertNil(FilesView.validFilter("deleted", moduleIDs: ["other"]))
        XCTAssertNil(FilesView.validFilter("deleted", moduleIDs: []))
        XCTAssertNil(FilesView.validFilter(nil, moduleIDs: ["other"]))
        XCTAssertEqual(FilesView.validFilter("other", moduleIDs: ["other"]), "other")
    }

    func testLibraryUsesStoredDocumentKindWhenOpeningAndRenaming() {
        for (kind, suffix, label) in [("docx", "docx", "Document"), ("pptx", "pptx", "Presentation"),
                                      ("latex", "tex", "LaTeX"), ("latex", "zip", "LaTeX"), ("pdf", "pdf", "PDF"),
                                      ("handwriting", "memink", "Handwriting")] {
            let document = LibraryDocument(id: "id", moduleId: "", moduleName: "", name: "Original.\(suffix)",
                                           kind: kind, size: 1, pageCount: nil, createdAt: 0, available: true)
            XCTAssertEqual(document.displayName, "Original")
            XCTAssertEqual(document.metadata, label)
            XCTAssertEqual(document.renamed(" New "), "New.\(suffix)")
            XCTAssertEqual(document.renamed("New.\(suffix.uppercased())"), "New.\(suffix)")
            XCTAssertNil(document.renamed(".\(suffix)"))
        }
    }

    @MainActor func testStandaloneReaderDisplaysUnassignedPdf() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let text = "Standalone PDF page"
        let bounds = CGRect(x: 0, y: 0, width: 300, height: 400)
        let data = UIGraphicsPDFRenderer(bounds: bounds).pdfData { context in
            context.beginPage()
            (text as NSString).draw(at: CGPoint(x: 20, y: 20), withAttributes: [.font: UIFont.systemFont(ofSize: 18)])
        }
        let fixture = UnassignedPdfFixture(name: "Loose pages.pdf", bytes: Array(data))
        try await client.write("add_document_bytes", fixture)
        let documents: [LibraryDocument] = try await client.call("list_documents", Empty())
        let document = try XCTUnwrap(documents.first)

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let previous = scene.keyWindow
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: StandalonePdfReader(client: client, document: document))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil; previous?.makeKey() }

        let deadline = ContinuousClock.now + .seconds(5)
        while pdfView(in: host.view) == nil && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        let reader = try XCTUnwrap(pdfView(in: host.view), "The standalone reader should render the PDF without a module")
        XCTAssertEqual(reader.document?.page(at: 0)?.string?.trimmingCharacters(in: .whitespacesAndNewlines), text)
    }

    @MainActor func testReaderResourcesHaveUsableTypesWithinTheExistingFileBoundary() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root.appendingPathComponent("files"), withIntermediateDirectories: true)
        let pdf = Data("%PDF-1.7\nreader resource".utf8)
        try pdf.write(to: root.appendingPathComponent("files/7934d37b-5681-423e-98e2-2ac76d656629"))
        try Data("export const WorkerMessageHandler = {};".utf8).write(to: root.appendingPathComponent("pdf.worker.mjs"))
        try Data([0, 97, 115, 109]).write(to: root.appendingPathComponent("decoder.wasm"))
        let web = WKWebView(frame: .zero)
        let files = ResourceHandler(root: root, images: true)
        let bundle = ResourceHandler(root: root, images: false)
        for (handler, path, mime) in [
            (files, "files/7934d37b-5681-423e-98e2-2ac76d656629", "application/pdf"),
            (bundle, "pdf.worker.mjs", "text/javascript"),
            (bundle, "decoder.wasm", "application/wasm"),
        ] {
            let completed = expectation(description: "Load \(path)")
            let scheme = handler === files ? BridgeProtocol.fileScheme : BridgeProtocol.appScheme
            let probe = SchemeProbe(url: URL(string: "\(scheme)://localhost/\(path)")!, completion: completed)
            handler.webView(web, start: probe)
            await fulfillment(of: [completed], timeout: 3)
            XCTAssertNil(probe.error)
            XCTAssertEqual(probe.response?.mimeType, mime)
            XCTAssertFalse(probe.data.isEmpty)
            if mime == "application/pdf" { XCTAssertEqual(probe.data, pdf) }
        }
        for url in ["memnoter-file://localhost/main.db", "memnoter-file://localhost/files/%2e%2e/main.db", "memnoter-file://elsewhere/files/7934d37b-5681-423e-98e2-2ac76d656629"] {
            let blocked = expectation(description: "Reject \(url)")
            let probe = SchemeProbe(url: URL(string: url)!, completion: blocked)
            files.webView(web, start: probe)
            await fulfillment(of: [blocked], timeout: 3)
            XCTAssertNotNil(probe.error)
            XCTAssertNil(probe.response)
            XCTAssertTrue(probe.data.isEmpty)
        }
    }

    @MainActor private func pdfView(in view: UIView) -> PDFView? {
        if let pdf = view as? PDFView { return pdf }
        for subview in view.subviews {
            if let pdf = pdfView(in: subview) { return pdf }
        }
        return nil
    }
}

private struct UnassignedPdfFixture: Encodable, Sendable {
    let name: String
    let bytes: [UInt8]
}
