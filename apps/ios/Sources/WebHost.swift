import SwiftUI
import WebKit
import UniformTypeIdentifiers
import ImageIO
import PDFKit

/// One sheet size in CSS pixels, shared by every page of the print copy.
/// Pages the page sends rotated a quarter turn are turned back in the PDF.
struct PrintLayout {
    let width: CGFloat
    let height: CGFloat
    let pages: Int
    let rotated: Set<Int>
    init?(_ args: [String: Any]) {
        guard let width = (args["width"] as? NSNumber)?.doubleValue, let height = (args["height"] as? NSNumber)?.doubleValue,
              let pages = (args["pages"] as? NSNumber)?.intValue,
              width.isFinite, height.isFinite, (1...20_000).contains(width), (1...20_000).contains(height),
              (1...10_000).contains(pages) else { return nil }
        self.width = width; self.height = height; self.pages = pages
        rotated = Set((args["rotated"] as? [NSNumber] ?? []).map(\.intValue).filter { (0..<pages).contains($0) })
    }
    var landscape: Bool { width > height }

    private final class Renderer: UIPrintPageRenderer {
        let paper: CGRect
        init(paper: CGRect) { self.paper = paper; super.init() }
        override var paperRect: CGRect { paper }
        override var printableRect: CGRect { paper }
    }

    @MainActor func pdf(from formatter: UIViewPrintFormatter) throws -> Data {
        // WebKit cuts pages at the width-to-height ratio of the printable area.
        // Give it one pixel of slack below each sheet: every sheet starts a new
        // page, so a rounded-down page height can't push a sliver onto a blank one.
        let renderer = Renderer(paper: CGRect(x: 0, y: 0, width: width.rounded(.up), height: height.rounded(.up) + 1))
        formatter.perPageContentInsets = .zero
        renderer.addPrintFormatter(formatter, startingAtPageAt: 0)
        let count = min(renderer.numberOfPages, pages)
        guard count > 0 else { throw CocoaError(.featureUnsupported) }
        let points: CGFloat = 72 / 96
        let bounds = CGRect(x: 0, y: 0, width: width * points, height: height * points)
        let data = UIGraphicsPDFRenderer(bounds: bounds).pdfData { context in
            for index in 0..<count {
                context.beginPage()
                context.cgContext.saveGState()
                context.cgContext.scaleBy(x: points, y: points)
                renderer.drawPage(at: index, in: renderer.printableRect)
                context.cgContext.restoreGState()
            }
        }
        guard !rotated.isEmpty, let document = PDFDocument(data: data) else { return data }
        for index in rotated { document.page(at: index)?.rotation = 90 }
        return document.dataRepresentation() ?? data
    }
}

private func validPdfDocumentId(_ value: String) -> Bool {
    !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && value.utf8.count <= 256
}

private struct PdfViewStateRecord: Codable {
    let page: Int
    let zoom: Double
    let horizontal: Double?
    let vertical: Double?
    init?(_ value: Any) {
        guard let object = value as? [String: Any], JSONSerialization.isValidJSONObject(object),
              let bytes = try? JSONSerialization.data(withJSONObject: object),
              let decoded = try? JSONDecoder().decode(Self.self, from: bytes),
              decoded.page > 0, decoded.page <= 9_007_199_254_740_991,
              decoded.zoom.isFinite, (0.25...3).contains(decoded.zoom),
              decoded.horizontal.map({ $0.isFinite && $0 >= 0 }) ?? true,
              decoded.vertical.map({ $0.isFinite && (0...1).contains($0) }) ?? true else { return nil }
        self = decoded
    }
    var payload: [String: Any] {
        var result: [String: Any] = ["page": page, "zoom": zoom]
        if let horizontal { result["horizontal"] = horizontal }
        if let vertical { result["vertical"] = vertical }
        return result
    }
}

/// Paths are decoded once by URLComponents and confined to one bundle/data child.
@MainActor final class ResourceHandler: NSObject, WKURLSchemeHandler {
    let root: URL
    let images: Bool
    init(root: URL, images: Bool) { self.root = root; self.images = images }
    private var pending: [ObjectIdentifier: Task<Void, Never>] = [:]
    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, url.host == "localhost" else {
            task.didFailWithError(URLError(.badURL)); return
        }
        let encoded = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath ?? ""
        let parts = encoded.split(separator: "/", omittingEmptySubsequences: false).dropFirst().map { String($0).removingPercentEncoding ?? ".." }
        guard !parts.isEmpty, parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("/") && !$0.contains("\\") }),
              !images || (parts.count == 2 && parts[0] == "files") else {
            task.didFailWithError(URLError(.noPermissionsToReadFile)); return
        }
        let file = parts.reduce(root) { $0.appendingPathComponent($1) }
        // Core assets have UUID names, so determine their type from bytes.
        let key = ObjectIdentifier(task)
        pending[key] = Task {
          defer { pending[key] = nil }
          do {
            let data = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: file) }.value
            guard !Task.isCancelled else { return }
            let mime: String
            if images {
                if data.starts(with: Array("%PDF-".utf8)) { mime = "application/pdf" }
                else if let source = CGImageSourceCreateWithData(data as CFData, nil), let type = CGImageSourceGetType(source), let detected = UTType(type as String)?.preferredMIMEType { mime = detected }
                else if data.starts(with: [0x89, 0x50, 0x4e, 0x47]) { mime = "image/png" }
                else if data.starts(with: [0xff, 0xd8]) { mime = "image/jpeg" }
                else if data.starts(with: Array("GIF".utf8)) { mime = "image/gif" }
                else if data.count > 12 && String(decoding: data[8..<12], as: UTF8.self) == "WEBP" { mime = "image/webp" }
                else { mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream" }
            } else {
                mime = ["js": "text/javascript", "mjs": "text/javascript", "wasm": "application/wasm", "css": "text/css", "html": "text/html" ][file.pathExtension] ?? UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            }
            #if DEBUG
            if images, let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                headerFields: ["Content-Type": mime, "Access-Control-Allow-Origin": "*"]) {
                task.didReceive(response)
            } else {
                task.didReceive(URLResponse(url: url, mimeType: mime, expectedContentLength: data.count, textEncodingName: nil))
            }
            #else
            task.didReceive(URLResponse(url: url, mimeType: mime, expectedContentLength: data.count, textEncodingName: nil))
            #endif
            task.didReceive(data); task.didFinish()
          } catch {
            if !Task.isCancelled {
                #if DEBUG
                NSLog("[editor resource] %@: %@", url.lastPathComponent, error.localizedDescription)
                #endif
                task.didFailWithError(error)
            }
          }
        }
    }
    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        pending.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }
}
// Report navigation/safe-area occlusion after UIKit has laid out the web view.
@MainActor final class EditorWebView: WKWebView {
    var pdfSelection = PdfSelectionState() {
        didSet {
            UIMenuSystem.context.setNeedsRebuild()
            UIMenuSystem.main.setNeedsRebuild()
        }
    }
    var pdfSelectionAction: ((PdfSelectionAction, String?) -> Void)?
    var noteTodoAction: (() -> Void)?
    var noteSelectionActive = false {
        didSet { if oldValue != noteSelectionActive { UIMenuSystem.context.setNeedsRebuild() } }
    }
    override func buildMenu(with builder: UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard builder.system == UIMenuSystem.context else { return }
        if !pdfSelection.active {
            if noteSelectionActive {
                let action = UIAction(title: "Add to Todo", image: UIImage(systemName: "checklist")) { [weak self] _ in
                    self?.noteTodoAction?()
                }
                builder.insertSibling(UIMenu(options: .displayInline, children: [action]), afterMenu: .standardEdit)
            }
            return
        }
        let selection = pdfSelection
        func action(_ title: String, _ kind: PdfSelectionAction, enabled: Bool, color: String? = nil) -> UIAction {
            UIAction(title: title, attributes: enabled ? [] : [.disabled]) { [weak self] _ in
                self?.pdfSelectionAction?(kind, color)
            }
        }
        let colors = BridgeProtocol.highlightColors.map { color in
            let item = action(color.capitalized, .highlight, enabled: selection.canHighlight, color: color)
            item.state = selection.lastColor == color ? .on : .off
            return item
        }
        let menu = UIMenu(title: "", identifier: UIMenu.Identifier("memnoter.pdfSelection"), options: .displayInline, children: [
            action("Quote", .quote, enabled: selection.canQuote),
            action("Highlight", .highlight, enabled: selection.canHighlight, color: selection.lastColor),
            UIMenu(title: "Highlight colour", children: colors),
            action("Comment", .comment, enabled: selection.canComment),
        ])
        // Preserve the standard Copy and Look Up groups.
        builder.remove(menu: .share)
        builder.insertSibling(menu, afterMenu: .standardEdit)
    }
    var viewportChanged: (() -> Void)?
    // WebKit forwards its content responder's accessory lookup here. The
    // phone form-navigation row duplicates our formatting/dismiss controls;
    // inputAssistantItem only controls the separate iPad shortcut groups.
    override var inputAccessoryView: UIView? {
        UIDevice.current.userInterfaceIdiom == .phone ? nil : super.inputAccessoryView
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        viewportChanged?()
    }
}
@MainActor @Observable final class WebSession: NSObject, WKScriptMessageHandler, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate, UIScrollViewDelegate {
    #if DEBUG
    private var liveURL: URL?
    private var bundledURL: URL!
    private var liveWatchdog: Task<Void, Never>?
    private var restoringLiveSession = false
    private func fallbackToBundle() {
        guard liveURL != nil else { return }
        liveURL = nil
        liveWatchdog?.cancel()
        web.load(URLRequest(url: bundledURL))
        let label = UILabel()
        label.text = "Live editor unavailable, using bundle"
        label.font = .systemFont(ofSize: 11)
        label.textColor = .secondaryLabel
        label.backgroundColor = .systemBackground
        label.translatesAutoresizingMaskIntoConstraints = false
        web.addSubview(label)
        NSLayoutConstraint.activate([label.trailingAnchor.constraint(equalTo: web.trailingAnchor, constant: -8), label.bottomAnchor.constraint(equalTo: web.safeAreaLayoutGuide.bottomAnchor, constant: -4)])
    }
    private var scrollObservations: [NSKeyValueObservation] = []
    #endif
    @ObservationIgnored private var exportDownload: WKDownload?
    @ObservationIgnored private var exportDestination: URL?
    @ObservationIgnored private var exportSheet: UIActivityViewController?
    private var reviewScope: Any = NSNull()
    private var reviewLoaded = false
    var web: WKWebView!
    var formattingTopInset: CGFloat = 0 {
        didSet { if ready && formattingTopInset != oldValue { reportBottomInset() } }
    }
    var bottomInset: CGFloat = 0 {
        didSet { if ready { reportBottomInset() } }
    }
    private var reportedViewport: [CGFloat] = []
    private var insetReport: Task<Void, Never>?
    private func reportBottomInset() {
        let viewport = [bottomInset, web.safeAreaInsets.top + formattingTopInset, web.bounds.height, web.bounds.width]
        insetReport?.cancel()
        guard viewport != reportedViewport else { return }
        insetReport = Task { @MainActor in
            do {
                // Coalesce keyboard, formatting bar and safe-area layout into
                // one occlusion report. Native never reveals the selection.
                try await Task.sleep(for: .milliseconds(40))
                guard !Task.isCancelled, ready else { return }
                // innerHeight can shrink with the software keyboard while the
                // HTML scroll container keeps the full layout height. Derive
                // CSS pixel scale from width so occlusion is not scaled twice.
                _ = try await run("window.memnoterEditor?.[topMethod](top * window.innerWidth / width); window.memnoterEditor?.[bottomMethod](inset * window.innerWidth / width)",
                                  ["topMethod": EditorApiMethod.setTopInset.rawValue, "bottomMethod": EditorApiMethod.setBottomInset.rawValue,
                                   "inset": viewport[0], "top": viewport[1], "width": max(1, viewport[3])])
                reportedViewport = viewport
            } catch is CancellationError { }
            catch { self.error = String(describing: error) }
        }
    }
    let worksheetDrawing: WorksheetDrawingBridge
    var bankControls: BankToolbarState?
    var questionsOpen = false
    var worksheetChrome: WorksheetChrome?
    /// The open presentation, while the web editor reports one.
    var presentation: PresentationBarState?
    var worksheetAnswerFocused = false
    var worksheetAnswerModule: String?
    var worksheetAnswerID: String?
    @ObservationIgnored var drawerGestureActive = false
    var questionsModuleId: String?
    // Retain the intended surface across WebKit/live-editor reloads.
    private var questionsRequested = false
    private var questionsScope: String?
    private let isReviewHost: Bool
    var reviewState = ReviewState()
    var immersivePreviewOpen = false
    var drawingToEdit: DrawingOpenEvent?
    var filesOpen = false
    var pdfCoveringNote = false
    var pdfFocused = false
    /// The open PDF reader, drawn as native toolbar items; nil while the pane is closed.
    var pdfReader: PdfReaderState?
    var libraryPreviewId: String?
    var requestedPdfImport: String?
    var requestedTodoCapture: TodoCapture?
    var noteTodoAction: (() -> Void)?
    var requestedModule: String?
    var requestedModuleReference: NoteMentionReference?
    /** A card the review host's card browser asked to edit in its note. */
    var requestedCard: ReviewCardRequest?
    var ready = false
    private(set) var sidebarSections: SidebarSectionSnapshot?
    func sidebarSections(for id: String) -> SidebarSectionSnapshot? {
        moduleId == id ? sidebarSections : nil
    }
    func readSidebarSections(_ id: String) async throws -> SidebarSectionSnapshot {
        guard let result = try await callEditor(.readSidebarSections, ["id": id], parameters: ["id"]) else {
            throw CocoaError(.coderValueNotFound)
        }
        return try JSONDecoder().decode(SidebarSectionSnapshot.self, from: JSONSerialization.data(withJSONObject: result))
    }
    func reorderSidebarSection(_ id: String, heading: String, anchor: String, after: Bool) async throws {
        guard ready else { throw URLError(.resourceUnavailable) }
        let move = ["moduleId": id, "headingId": heading, "anchorId": anchor, "edge": after ? "after" : "before"]
        try await serialized(.reorderSidebarSection, ["move": move], parameters: ["move"])
    }
    func trackSidebarSections(_ enabled: Bool) async {
        if !enabled { sidebarSections = nil }
        _ = try? await callEditor(.setSidebarSectionsTracking, ["enabled": enabled], parameters: ["enabled"])
    }
    func navigateSidebar(_ id: String, to target: SidebarNoteDestination) async throws -> SidebarNavigationResult {
        guard ready, moduleId == id else { return .unavailable }
        let result = try await callEditor(.navigateSidebar, ["id": id, "target": target.arguments],
                                          parameters: ["id", "target"]) as? String
        return result.flatMap(SidebarNavigationResult.init(rawValue:)) ?? .unavailable
    }
    func readTodoCapture(_ module: NoteModule) async throws -> TodoCapture? {
        guard let value = try await callEditor(.readTodoCapture, ["id": module.id, "name": module.name],
                                               parameters: ["id", "name"]) else { return nil }
        return try JSONDecoder().decode(TodoCapture.self, from: JSONSerialization.data(withJSONObject: value))
    }

    func navigateMention(_ id: String, to reference: NoteMentionReference) async throws -> Bool {
        guard ready, moduleId == id else { return false }
        return try await callEditor(.navigateMention, ["id": id, "reference": reference.arguments],
                                    parameters: ["id", "reference"]) as? Bool == true
    }

    func waitForNoteFrame() async {
        guard web.window != nil, !web.bounds.isEmpty else { return }
        // Wait for WebKit's screen update without copying the full note view.
        let configuration = WKSnapshotConfiguration()
        configuration.rect = CGRect(x: 0, y: 0, width: 1, height: 1)
        configuration.afterScreenUpdates = true
        _ = try? await web.takeSnapshot(configuration: configuration)
    }
    var headings: [Heading] = []
    var allHeadings: [Heading] = []
    var currentHeadingId: String?
    private var outlineTracking = false
    func trackOutline(_ enabled: Bool) {
        outlineTracking = enabled
        guard ready else { return }
        Task {
            guard ready else { return }
            do { _ = try await run("window.memnoterEditor?.[method](enabled)", ["method": EditorApiMethod.setOutlineTracking.rawValue, "enabled": outlineTracking]) }
            catch { self.error = String(describing: error) }
        }
    }
    var state = EditorState()
    var error: String?
    var showRecoveryWarning = false
    var saveStatus = ""
    @ObservationIgnored private var terminations: [Date] = []
    var onReady: (() -> Void)?
    let client: CoreClient
    private let preferences: UserDefaults
    private func storedPdfViewStates() -> [String: PdfViewStateRecord] {
        var result: [String: PdfViewStateRecord] = [:]
        for (id, value) in preferences.dictionary(forKey: "pdfViewState") ?? [:] {
            if validPdfDocumentId(id), let state = PdfViewStateRecord(value) { result[id] = state }
        }
        return result
    }
    private var moduleId: String?
    @ObservationIgnored private var archiveRequests: [UUID: Task<String, Error>] = [:]
    private(set) var generation = UUID()
    private var barrier: Task<Void, Error>?
    init(client: CoreClient, directory: URL, entry: String = BridgeProtocol.editorEntry, preferences: UserDefaults = .standard) {
        self.client = client
        self.isReviewHost = entry == BridgeProtocol.reviewEntry
        self.preferences = preferences
        self.worksheetDrawing = WorksheetDrawingBridge(client: client, directory: directory, preferences: preferences)
        super.init()
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "memnoter")
        #if DEBUG
        config.userContentController.add(self, name: "memnoterLive")
        config.userContentController.add(self, name: "memnoterDiagnostics")
        config.userContentController.addUserScript(WKUserScript(source: """
            const reportStartupError = message => window.webkit.messageHandlers.memnoterDiagnostics.postMessage(String(message));
            window.addEventListener('error', event => reportStartupError(event.message || `Resource failed: ${event.target?.src || event.target?.href || 'unknown'}`), true);
            window.addEventListener('unhandledrejection', event => reportStartupError(event.reason));
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #endif
        // Inject decoded JSON before the shared store mounts, independent of
        // Web Storage support for our custom scheme origin.
        let savedView = preferences.string(forKey: "editorViewState") ?? "{}"
        config.userContentController.addUserScript(WKUserScript(
            source: "window.__memnoterViewState = \(savedView);",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let pdfViewScript: String
        do {
            let json = try JSONEncoder().encode(storedPdfViewStates())
            let literal = try JSONEncoder().encode(String(decoding: json, as: UTF8.self))
            pdfViewScript = "window.__memnoterPdfViewState = JSON.parse(\(String(decoding: literal, as: UTF8.self)));"
        } catch { pdfViewScript = "window.__memnoterPdfViewState = {};" }
        config.userContentController.addUserScript(WKUserScript(
            source: pdfViewScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.setURLSchemeHandler(ResourceHandler(root: directory, images: true), forURLScheme: BridgeProtocol.fileScheme)
        config.setURLSchemeHandler(ResourceHandler(root: Bundle.main.resourceURL!.appendingPathComponent("Web"), images: false), forURLScheme: BridgeProtocol.appScheme)
        let editorWeb = EditorWebView(frame: .zero, configuration: config)
        web = editorWeb
        editorWeb.noteTodoAction = { [weak self] in self?.noteTodoAction?() }
        editorWeb.pdfSelectionAction = { [weak self] action, color in
            guard let self, self.ready else { return }
            Task {
                do {
                    _ = try await self.callEditor(.pdfSelectionAction,
                        ["action": action.rawValue, "color": color ?? NSNull()], parameters: ["action", "color"])
                } catch { self.error = String(describing: error) }
            }
        }
        // The HTML inner container owns scrolling; UIKit must not pan the page
        // to reveal a caret while JS is revealing it in that container.
        web.scrollView.delegate = self
        web.scrollView.isScrollEnabled = false
        if UIDevice.current.userInterfaceIdiom == .pad { _ = PDFTrackpadPinch(webView: web) }
        web.scrollView.bounces = false
        if #available(iOS 26.0, *) { web.scrollView.topEdgeEffect.isHidden = true }
        web.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        config.userContentController.addUserScript(WKUserScript(source: "window.__memnoterScrollDebug = true", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        scrollObservations = [
            web.scrollView.observe(\.contentOffset, options: [.old, .new]) { _, change in
                NSLog("[scroll \(Date().timeIntervalSince1970)] native offset \(change)")
            },
            web.scrollView.observe(\.contentInset, options: [.old, .new]) { _, change in
                NSLog("[scroll \(Date().timeIntervalSince1970)] native inset \(change)")
            }
        ]
        #endif
        editorWeb.viewportChanged = { [weak self] in
            guard let self, self.ready else { return }
            self.reportBottomInset()
        }
        // Clear before loading so even the initial page paint uses the native surface.
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.underPageBackgroundColor = .clear
        hideEditorInputAssistant()
        for name in [UIResponder.keyboardWillShowNotification, UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardWillHideNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(keyboardWillChange), name: name, object: nil)
        }
        web.uiDelegate = self
        web.navigationDelegate = self
        #if DEBUG
        web.isInspectable = true
        #endif
        let bundleURL = URL(string: "\(BridgeProtocol.appScheme)://localhost/\(entry)")!
        #if DEBUG
        bundledURL = bundleURL
        if let raw = Bundle.main.object(forInfoDictionaryKey: "MemnoterEditorDevURL") as? String,
           let base = URL(string: raw), base.scheme == "http", base.host != nil {
            liveURL = base.appendingPathComponent(entry)
        }
        web.load(URLRequest(url: liveURL ?? bundleURL, timeoutInterval: 5))
        #else
        web.load(URLRequest(url: bundleURL))
        #endif
    }
    // isScrollEnabled only disables gestures. WK still pans its outer viewport
    // on keyboard focus. Reject that offset synchronously, before it is drawn;
    // the shared editor's reveal policy alone moves the inner scroll container.
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if scrollView.contentOffset != .zero {
            scrollView.setContentOffset(.zero, animated: false)
        }
    }

    // WKWebView delegates text input to a content subview. Use only public
    // UIView / UIResponder APIs, without private selectors or runtime changes.
    private var editorInputViews: [UIView] {
        func descendants(_ view: UIView) -> [UIView] {
            [view] + view.subviews.flatMap { descendants($0) }
        }
        return descendants(web.scrollView).filter {
            $0.isFirstResponder || String(describing: type(of: $0)).hasPrefix("WKContent")
        }
    }
    var editorFirstResponder: UIView? { editorInputViews.first { $0.isFirstResponder } }

    func hideEditorInputAssistant() {
        for view in [web!] + editorInputViews {
            let item = view.inputAssistantItem
            let changed = !item.leadingBarButtonGroups.isEmpty || !item.trailingBarButtonGroups.isEmpty
            item.leadingBarButtonGroups = []
            item.trailingBarButtonGroups = []
            if changed && view.isFirstResponder { view.reloadInputViews() }
        }
    }
    @objc private func keyboardWillChange(_ notification: Notification) {
        #if DEBUG
        NSLog("[scroll \(Date().timeIntervalSince1970)] keyboard \(notification.name) \(notification.userInfo ?? [:])")
        #endif
        hideEditorInputAssistant()
    }

    // Keep WebKit's native rich clipboard and paste permission handling.
    func clipboard(_ action: Selector) {
        guard let responder = editorFirstResponder,
              responder.canPerformAction(action, withSender: nil) else { return }
        switch action {
        case #selector(UIResponderStandardEditActions.copy(_:)): responder.copy(nil)
        case #selector(UIResponderStandardEditActions.cut(_:)): responder.cut(nil)
        case #selector(UIResponderStandardEditActions.paste(_:)): responder.paste(nil)
        default: break
        }
    }
    func run(_ script: String, _ arguments: [String: Any] = [:]) async throws -> Any? {
        do {
            return try await web.callAsyncJavaScript("\(script)\n; return null;", arguments: arguments, in: nil, contentWorld: .page)
        } catch let error as WKError where error.code == .javaScriptResultTypeIsUnsupported {
            // The script already ran. A result WebKit cannot bridge is a host
            // programming error, not a failed note operation for the user.
            NSLog("Ignoring unsupported JavaScript bridge result: %@", error.localizedDescription)
            return nil
        }
    }
    func exec(_ command: ExecCommand, _ args: [String: Any] = [:], focusAfter: Bool = false) {
        let target = moduleId
        Task {
            guard target == moduleId else { return }
            do {
                #if DEBUG
                print("[editor exec] \(command) \(args)")
                #endif
                // Tiptap also returns false for harmless no-ops, such as setting
                // an existing paragraph. Failures arrive through the error event
                // or the JavaScript exception handled below.
                _ = try await execute(command, args)
                if focusAfter { _ = try await callEditor(.focus) }
            } catch { self.error = String(describing: error) }
        }
    }
    func callEditor(_ method: EditorApiMethod, _ arguments: [String: Any] = [:], parameters: [String] = []) async throws -> Any? {
        try await run("return (await window.memnoterEditor.\(method.rawValue)(\(parameters.joined(separator: ",")))) ?? null", arguments)
    }
    func callReview(_ method: ReviewApiMethod, _ arguments: [String: Any] = [:], parameters: [String] = []) async throws -> Any? {
        if method == .load || method == .showHome { reviewScope = arguments["scope"] ?? NSNull(); reviewLoaded = true }
        return try await run("return (await window.memnoterReview.\(method.rawValue)(\(parameters.joined(separator: ",")))) ?? null", arguments)
    }
    func execute(_ command: ExecCommand, _ args: [String: Any] = [:]) async throws -> Any? {
        try await callEditor(.exec, ["command": command.rawValue, "args": args], parameters: ["command", "args"])
    }
    func worksheetAction(_ action: String = "worksheet-back") {
        Task {
            do {
                if action == "worksheet-back" {
                    try await worksheetDrawing.cancel()
                    try await flush()
                }
                _ = try await run("window.dispatchEvent(new Event(action)); return null", ["action": action])
            } catch { self.error = error.localizedDescription }
        }
    }
    func presentationAction(_ action: String, _ value: Int? = nil) {
        Task {
            do {
                _ = try await run("window.dispatchEvent(new CustomEvent(\"presentation-action\", {detail:{action, value}})); return null",
                                  ["action": action, "value": value ?? NSNull()])
            } catch { self.error = error.localizedDescription }
        }
    }
    func worksheetQuestion(_ index: Int) {
        Task {
            do {
                try await worksheetDrawing.cancel(); try await flush()
                _ = try await run("window.dispatchEvent(new CustomEvent(\"worksheet-question\", {detail:index})); return null", ["index": index])
            } catch { self.error = error.localizedDescription }
        }
    }
    /// Starts a drawing in the focused worksheet answer, the same flow as its /drawing command.
    func insertWorksheetDrawing() {
        Task {
            web.endEditing(true)
            _ = try? await run("return window.memnoterInsertWorksheetDrawing?.() ?? false", [:])
        }
    }
    func anchorWorksheetDrawing() {
        Task {
            // Re-anchor once, after the editor has the sheet's new occlusion: anchoring first
            // and then receiving the inset moved the answer twice (a visible jiggle).
            try? await Task.sleep(for: .milliseconds(60))
            await insetReport?.value
            _ = try? await run("window.dispatchEvent(new Event(\"worksheet-drawer-resized\")); return null", [:])
        }
    }
    func toggleFiles() {
        guard ready, moduleId != nil || questionsOpen && questionsModuleId != nil else { return }
        Task {
            guard ready else { return }
            do { _ = try await callEditor(.toggleFiles) }
            catch { self.error = String(describing: error) }
        }
    }
    func pdfCommand(_ command: PdfCommand, _ value: Any? = nil) {
        guard ready, moduleId != nil || questionsOpen || libraryPreviewId != nil else { return }
        Task {
            guard libraryPreviewId == nil || web.isUserInteractionEnabled else { return }
            do { _ = try await callEditor(.pdfCommand, ["command": command.rawValue, "value": value ?? NSNull()], parameters: ["command", "value"]) }
            catch { self.error = String(describing: error) }
        }
    }
    private func serialized(_ method: EditorApiMethod, _ arguments: [String: Any] = [:], parameters: [String] = []) async throws {
        #if DEBUG
        if method == .open { NSLog("[editor startup] Open queued") }
        #endif
        let previous = barrier
        let token = generation
        let next = Task { @MainActor in
            // A failed flush can be retried; open itself also drains pending writes.
            do { _ = try await previous?.value }
            catch { NSLog("Previous editor operation failed; retrying: %@", String(describing: error)) }
            #if DEBUG
            if method == .open { NSLog("[editor startup] Open JavaScript dispatch") }
            #endif
            guard token == generation else { throw CancellationError() }
            do { _ = try await callEditor(method, arguments, parameters: parameters) }
            // The editor reloads itself after iOS stops it; that isn't this call's error to show.
            catch let error as WKError where error.code == .webContentProcessTerminated { throw CancellationError() }
            #if DEBUG
            if method == .open { NSLog("[editor startup] Open JavaScript completed") }
            #endif
        }
        barrier = next
        try await next.value
    }
    func flush() async throws { guard ready else { return }; try await serialized(.flush) }
    func flushForBackup() async throws {
        let token = generation
        guard ready else { throw URLError(.resourceUnavailable) }
        try await serialized(.flush)
        guard ready, generation == token else { throw URLError(.resourceUnavailable) }
    }
    func openQuestions(_ scope: String?, reference: NoteMentionReference? = nil) async throws {
        guard ready else { throw URLError(.resourceUnavailable) }
        try await worksheetDrawing.cancel()
        try await flush()
        if let reference {
            try await serialized(.openQuestions, ["scope": scope as Any? ?? NSNull(), "reference": reference.arguments],
                                 parameters: ["scope", "reference"])
        } else {
            try await serialized(.openQuestions, ["scope": scope as Any? ?? NSNull()], parameters: ["scope"])
        }
        (web as? EditorWebView)?.noteSelectionActive = false
        questionsRequested = true
        questionsScope = scope
        questionsModuleId = scope
        questionsOpen = true
        filesOpen = false; pdfCoveringNote = false; pdfFocused = false; pdfReader = nil
    }
    func closeQuestions() async throws {
        try await worksheetDrawing.cancel()
        if ready, questionsRequested || questionsOpen { try await serialized(.closeQuestions) }
        questionsRequested = false
        questionsOpen = false
        worksheetAnswerFocused = false; worksheetAnswerModule = nil; worksheetAnswerID = nil
        state = EditorState()
    }
    func open(_ id: String) async throws {
        #if DEBUG
        NSLog("[editor startup] Open requested")
        #endif
        try await worksheetDrawing.cancel()
        try await closeQuestions()
        if moduleId != id {
            moduleId = id
            (web as? EditorWebView)?.noteSelectionActive = false
            sidebarSections = nil
            state = EditorState(); headings = []; allHeadings = []; currentHeadingId = nil
            filesOpen = false; pdfCoveringNote = false; pdfFocused = false; pdfReader = nil
            requestedPdfImport = nil; requestedModule = nil; requestedModuleReference = nil
        }
        try await serialized(.open, ["id": id], parameters: ["id"])
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        #if DEBUG
        NSLog("[editor startup] Navigation finished; ready=%d", ready)
        #endif
        hideEditorInputAssistant()
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        #if DEBUG
        NSLog("[editor startup] Navigation started")
        #endif
        Task { try? await worksheetDrawing.cancel() }
        (webView as? EditorWebView)?.pdfSelection = PdfSelectionState()
        #if DEBUG
        restoringLiveSession = ready || restoringLiveSession
        if liveURL != nil {
            liveWatchdog?.cancel()
            liveWatchdog = Task { @MainActor in
                try? await Task.sleep(for: .seconds(15))
                guard !Task.isCancelled, !ready else { return }
                fallbackToBundle()
            }
        }
        #endif
        generation = UUID(); ready = false; reportedViewport = []; sidebarSections = nil
        questionsOpen = false; worksheetChrome = nil; presentation = nil; worksheetAnswerFocused = false; worksheetAnswerModule = nil; worksheetAnswerID = nil
        filesOpen = false; pdfCoveringNote = false; pdfFocused = false; pdfReader = nil
        requestedPdfImport = nil; requestedModule = nil; requestedModuleReference = nil
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == "blob" || action.shouldPerformDownload {
            guard action.shouldPerformDownload, url.scheme == "blob",
                  isLocalEditorFrame(action.sourceFrame) else { return .cancel }
            return .download
        }
        if url.scheme == BridgeProtocol.appScheme { return .allow }
        #if DEBUG
        if let liveURL, action.targetFrame?.isMainFrame == true,
           url.scheme == liveURL.scheme, url.host == liveURL.host, url.port == liveURL.port,
           url.path == liveURL.path { return .allow }
        #endif
        if ["https", "http", "mailto"].contains(url.scheme ?? "") { await UIApplication.shared.open(url) }
        return .cancel
    }
    private func isLocalEditorFrame(_ frame: WKFrameInfo) -> Bool {
        guard frame.isMainFrame, let url = frame.request.url else { return false }
        if url.scheme == BridgeProtocol.appScheme && url.host == "localhost" { return true }
        #if DEBUG
        if url == liveURL { return true }
        #endif
        return false
    }
    private var editorPresenter: UIViewController? {
        guard let root = web.window?.rootViewController else { return nil }
        var presenter = root
        while let presented = presenter.presentedViewController { presenter = presented }
        return presenter.isBeingDismissed || presenter.viewIfLoaded?.window == nil ? nil : presenter
    }
    private func showExportError(_ message: String) {
        guard let presenter = editorPresenter, !(presenter is UIAlertController) else { return }
        let alert = UIAlertController(title: "Couldn’t Export File", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        presenter.present(alert, animated: true)
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        guard exportDownload == nil, exportSheet == nil else {
            download.cancel { _ in }
            return
        }
        exportDownload = download
        download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
        guard download === exportDownload else { completionHandler(nil); return }
        guard response.url?.scheme == "blob" else {
            exportDownload = nil
            completionHandler(nil)
            showExportError("The download did not come from the editor.")
            return
        }
        let forbidden = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\:"))
        let name = suggestedFilename.components(separatedBy: forbidden).joined(separator: "_")
            .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
        let filename = name.isEmpty || name.utf8.count > 255 ? "Download" : name
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
            let destination = directory.appendingPathComponent(filename, isDirectory: false)
            exportDestination = destination
            completionHandler(destination)
        } catch {
            exportDownload = nil
            completionHandler(nil)
            showExportError(error.localizedDescription)
        }
    }
    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping @MainActor (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(.cancel)
    }
    func downloadDidFinish(_ download: WKDownload) {
        guard download === exportDownload, let destination = exportDestination else { return }
        exportDownload = nil
        exportDestination = nil
        let directory = destination.deletingLastPathComponent()
        guard let presenter = editorPresenter else {
            try? FileManager.default.removeItem(at: directory)
            showExportError("Reopen the editor and try exporting again.")
            return
        }
        let sheet = UIActivityViewController(activityItems: [destination], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = web
        sheet.popoverPresentationController?.sourceRect = CGRect(x: web.bounds.midX, y: web.bounds.midY, width: 1, height: 1)
        sheet.completionWithItemsHandler = { [weak self] _, _, _, error in
            try? FileManager.default.removeItem(at: directory)
            self?.exportSheet = nil
            if let error { self?.showExportError(error.localizedDescription) }
        }
        exportSheet = sheet
        presenter.present(sheet, animated: true)
    }
    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        guard download === exportDownload else { return }
        exportDownload = nil
        if let destination = exportDestination {
            try? FileManager.default.removeItem(at: destination.deletingLastPathComponent())
        }
        exportDestination = nil
        if (error as? URLError)?.code != .cancelled && (error as? CocoaError)?.code != .userCancelled {
            showExportError(error.localizedDescription)
        }
    }
    private func cancelExportDownload() {
        guard let download = exportDownload else { return }
        let directory = exportDestination?.deletingLastPathComponent()
        exportDownload = nil
        exportDestination = nil
        download.cancel { _ in
            if let directory { try? FileManager.default.removeItem(at: directory) }
        }
    }
    private func printEditor(_ args: [String: Any]) async throws {
        guard UIPrintInteractionController.isPrintingAvailable, web.window != nil else {
            throw CocoaError(.featureUnsupported)
        }
        let controller = UIPrintInteractionController.shared
        guard controller.printFormatter == nil, controller.printingItem == nil, controller.printPageRenderer == nil else {
            throw CocoaError(.featureUnsupported)
        }
        let info = UIPrintInfo.printInfo()
        info.outputType = .general
        if let layout = PrintLayout(args) {
            // Paginate at the document's own page size and print the result as a
            // PDF, so each logical page or slide becomes exactly one sheet.
            controller.printingItem = try layout.pdf(from: web.viewPrintFormatter())
            info.orientation = layout.landscape ? .landscape : .portrait
        } else {
            controller.printFormatter = web.viewPrintFormatter()
        }
        controller.printInfo = info
        defer { controller.printFormatter = nil; controller.printingItem = nil }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            // Cancelling the dialog completes without an error, like printing.
            let complete: UIPrintInteractionController.CompletionHandler = { _, _, error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume() }
            }
            let shown: Bool
            if web.traitCollection.userInterfaceIdiom == .pad {
                let anchor = CGRect(x: web.bounds.midX, y: web.bounds.midY, width: 1, height: 1)
                shown = controller.present(from: anchor, in: web, animated: true, completionHandler: complete)
            } else {
                shown = controller.present(animated: true, completionHandler: complete)
            }
            if !shown { continuation.resume(throwing: CocoaError(.featureUnsupported)) }
        }
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        #if DEBUG
        if message.name == "memnoterDiagnostics", message.frameInfo.isMainFrame {
            NSLog("[editor startup] JavaScript: %@", String(describing: message.body))
            return
        }
        if message.name == "memnoterLive", message.frameInfo.isMainFrame {
            fallbackToBundle()
            return
        }
        #endif
        guard let body = message.body as? [String: Any] else { return }
        if body["kind"] as? String == "call", let id = body["id"] as? String, let command = body["command"] as? String {
            let token = generation
            Task {
                do {
                    let bytes = try JSONSerialization.data(withJSONObject: body["args"] ?? [:])
                    let result: String
                    if command == "print_editor" {
                        guard token == generation, ready, isLocalEditorFrame(message.frameInfo) else {
                            throw CocoaError(.userCancelled)
                        }
                        try await printEditor(body["args"] as? [String: Any] ?? [:])
                        result = "null"
                    } else if command == "worksheet_drawing_open" {
                        guard token == generation, ready, questionsOpen else { throw CocoaError(.userCancelled) }
                        result = try await worksheetDrawing.open(body["args"] as? [String: Any] ?? [:])
                    } else if command == "worksheet_drawing_has_draft" {
                        guard token == generation, ready, questionsOpen else { throw CocoaError(.userCancelled) }
                        result = try await worksheetDrawing.hasUnsavedDraft(body["args"] as? [String: Any] ?? [:])
                    } else if command == "worksheet_drawing_committed" {
                        guard token == generation, ready, questionsOpen else { throw CocoaError(.userCancelled) }
                        result = try await worksheetDrawing.committed(body["args"] as? [String: Any] ?? [:])
                    } else if command == "open_external_link" {
                        let args = body["args"] as? [String: Any]
                        guard let href = args?["href"] as? String, let url = URL(string: href),
                              ["https", "http", "mailto"].contains(url.scheme ?? "") else { throw CocoaError(.validationMissingMandatoryProperty) }
                        await UIApplication.shared.open(url)
                        result = "null"
                    } else if command == "tex_archive_download" || command == "tex_archive_cancel" {
                        guard token == generation, ready, isLocalEditorFrame(message.frameInfo),
                              let args = body["args"] as? [String: Any],
                              let rawID = args["requestId"] as? String, let requestID = UUID(uuidString: rawID)
                        else { throw CocoaError(.userCancelled) }
                        if command == "tex_archive_cancel" {
                            archiveRequests[requestID]?.cancel()
                            result = "null"
                        } else {
                            let name = args["name"] as? String
                            let limit = args["maxBytes"] as? Int
                            let mirror = args["mirror"] as? String
                            let request = Task { try await TexArchives.download(name: name, maxBytes: limit, mirror: mirror) }
                            archiveRequests[requestID] = request
                            defer { archiveRequests[requestID] = nil }
                            result = try await request.value
                        }
                    } else if command == BridgeProtocol.pdfChunkCommand {
                        let args = try JSONDecoder().decode(PdfChunkArgs.self, from: bytes)
                        let reply = try await client.readPdfChunk(args)
                        result = String(decoding: try JSONEncoder().encode(reply), as: UTF8.self)
                    } else {
                        result = try await client.raw(command, json: String(decoding: bytes, as: UTF8.self))
                    }
                    guard token == generation else { return }
                    let value = try JSONSerialization.jsonObject(with: Data(result.utf8), options: [.fragmentsAllowed])
                    _ = try await run("window.__memnoterBridge.resolve(id, value)", ["id": id, "value": value])
                } catch {
                    guard token == generation else { return }
                    do { _ = try await run("window.__memnoterBridge.reject(id, error)", ["id": id, "error": String(describing: error)]) }
                    catch { self.error = String(describing: error) }
                }
            }
        } else if body["kind"] as? String == "event", let event = body["event"] as? String {
            let payload = body["payload"] as? [String: Any] ?? [:]
            do {
                guard let event = NativeEventName(rawValue: event) else { throw CocoaError(.coderReadCorrupt) }
                switch event {
                #if DEBUG
                case .scrollDebug: NSLog("[scroll JS] \(payload)")
                #endif
                case .viewState:
                    let data = try JSONSerialization.data(withJSONObject: payload)
                    preferences.set(String(decoding: data, as: UTF8.self), forKey: "editorViewState")
                case .pdfViewState:
                    guard let id = payload["documentId"] as? String, validPdfDocumentId(id),
                          let state = PdfViewStateRecord(payload) else { return }
                    var states = storedPdfViewStates()
                    states[id] = state
                    preferences.set(states.mapValues { $0.payload }, forKey: "pdfViewState")
                case .ready:
                    #if DEBUG
                    NSLog("[editor startup] Ready event received")
                    #endif
                    guard payload["protocolVersion"] as? Int == BridgeProtocol.version else {
                        throw NSError(domain: "BridgeProtocol", code: 1, userInfo: [NSLocalizedDescriptionKey: "Incompatible web bridge protocol version"])
                    }
                    #if DEBUG
                    liveWatchdog?.cancel()
                    if restoringLiveSession {
                        restoringLiveSession = false
                        if onReady == nil { onReady = { [weak self] in self?.restoreSurface() } }
                    }
                    #endif
                    ready = true
                    let deviceClass = UIDevice.current.userInterfaceIdiom == .pad ? "native-tablet" : "native-phone"
                    Task {
                        _ = try? await run("""
                            document.documentElement.classList.add(deviceClass, "native-worksheet-beside-toolbar");
                            document.documentElement.classList.toggle("native-presentation-controls", presentationControls);
                            return null
                            """, ["deviceClass": deviceClass, "presentationControls": libraryPreviewId != nil && deviceClass == "native-tablet"])
                    }
                    trackOutline(outlineTracking)
                    reportBottomInset()
                    let token = generation
                    Task {
                        await updatePreferences()
                        guard token == generation else { return }
                        let callback = onReady
                        onReady = nil
                        #if DEBUG
                        NSLog("[editor startup] Ready callback; deferred navigation=%d", callback != nil)
                        #endif
                        callback?()
                    }
                case .worksheetEditorState:
                    guard questionsOpen else { return }
                    worksheetAnswerFocused = payload["active"] as? Bool == true
                    worksheetAnswerModule = worksheetAnswerFocused ? payload["moduleId"] as? String : nil
                    worksheetAnswerID = worksheetAnswerFocused ? payload["answerId"] as? String : nil
                    if worksheetAnswerFocused {
                        state = try JSONDecoder().decode(EditorState.self, from: JSONSerialization.data(withJSONObject: payload))
                    } else if questionsOpen { state = EditorState() }
                case .worksheetState:
                    let data = try JSONSerialization.data(withJSONObject: payload)
                    let chrome = try JSONDecoder().decode(WorksheetChrome.self, from: data)
                    if chrome.title == nil { Task { try? await worksheetDrawing.cancel() } }
                    let nextChrome = chrome.title == nil ? nil : chrome
                    if worksheetChrome != nextChrome { worksheetChrome = nextChrome }
                case .questionBankState:
                    let open = payload["open"] as? Bool == true
                    let scope = payload["moduleId"] as? String
                    if !open || scope != questionsModuleId { Task { try? await worksheetDrawing.cancel() } }
                    if let controls = payload["controls"] as? [String: Any] {
                        bankControls = try JSONDecoder().decode(BankToolbarState.self, from: JSONSerialization.data(withJSONObject: controls))
                    } else { bankControls = nil }
                    questionsOpen = open
                    if !open { worksheetAnswerFocused = false; worksheetAnswerModule = nil; worksheetAnswerID = nil }
                    if ready { questionsRequested = open }
                    questionsModuleId = scope
                    if ready { questionsScope = scope }
                case .reviewState:
                    let data = try JSONSerialization.data(withJSONObject: payload)
                    reviewState = try JSONDecoder().decode(ReviewState.self, from: data)
                case .cardsChanged:
                    NotificationCenter.default.post(name: .cardsDidChange, object: client)
                case .presentationState:
                    let next = body["payload"] is NSNull ? nil : try JSONDecoder().decode(PresentationBarState.self, from: JSONSerialization.data(withJSONObject: payload))
                    if presentation != next { presentation = next }
                case .imagePreview, .slideshow:
                    immersivePreviewOpen = payload["open"] as? Bool == true
                case .editDrawing:
                    guard payload["moduleId"] as? String == moduleId else { return }
                    drawingToEdit = try JSONDecoder().decode(DrawingOpenEvent.self, from: JSONSerialization.data(withJSONObject: payload))
                case .captureTodo:
                    guard ready, questionsOpen, let id = payload["module_id"] as? String,
                          questionsModuleId == nil || questionsModuleId == id else { return }
                    requestedTodoCapture = try JSONDecoder().decode(TodoCapture.self, from: JSONSerialization.data(withJSONObject: payload))
                case .pickPdfs:
                    guard ready, let destination = payload["moduleId"] as? String, destination == moduleId else { return }
                    requestedPdfImport = destination
                case .openModule:
                    guard ready, moduleId != nil || questionsOpen || isReviewHost || libraryPreviewId != nil, let destination = payload["moduleId"] as? String, !destination.isEmpty else { return }
                    requestedModuleReference = UIDevice.current.userInterfaceIdiom == .pad
                        ? NoteMentionReference(payload["reference"] as? [String: Any]) : nil
                    requestedModule = destination
                case .editCard:
                    guard ready, isReviewHost, let destination = payload["moduleId"] as? String, let cardId = payload["cardId"] as? String,
                          !destination.isEmpty else { return }
                    requestedCard = ReviewCardRequest(moduleId: destination, cardId: cardId)
                case .pdfState:
                    guard ready, let currentModule = questionsOpen ? questionsModuleId : moduleId, payload["moduleId"] as? String == currentModule else { return }
                    filesOpen = payload["open"] as? Bool == true
                    pdfCoveringNote = filesOpen && (payload["coveringNote"] as? Bool == true)
                    pdfFocused = filesOpen && (payload["focused"] as? Bool == true)
                case .pdfSelectionChanged:
                    guard ready, let editorWeb = web as? EditorWebView else { return }
                    editorWeb.pdfSelection = try JSONDecoder().decode(PdfSelectionState.self, from: JSONSerialization.data(withJSONObject: payload))
                case .pdfReader:
                    guard ready else { return }
                    if payload.isEmpty { pdfReader = nil; return }
                    let reader = try JSONDecoder().decode(PdfReaderState.self, from: JSONSerialization.data(withJSONObject: payload))
                    guard (libraryPreviewId != nil && reader.activeId == libraryPreviewId) || reader.moduleId == moduleId || questionsOpen && (questionsModuleId == nil || reader.moduleId == questionsModuleId) else { return }
                    if reader != pdfReader { pdfReader = reader }
                case .outlineCurrent:
                    guard payload["moduleId"] as? String == moduleId else { return }
                    currentHeadingId = payload["currentHeadingId"] as? String
                case .sidebarSections:
                    guard payload["moduleId"] as? String == moduleId else { return }
                    let snapshot = try JSONDecoder().decode(SidebarSectionSnapshot.self, from: JSONSerialization.data(withJSONObject: payload))
                    if sidebarSections != snapshot { sidebarSections = snapshot }
                case .outline:
                    guard payload["moduleId"] as? String == moduleId else { return }
                    guard let value = payload["headings"] else { throw CocoaError(.coderValueNotFound) }
                    let data = try JSONSerialization.data(withJSONObject: value)
                    headings = try JSONDecoder().decode([Heading].self, from: data)
                    let complete = try JSONSerialization.data(withJSONObject: payload["allHeadings"] ?? value)
                    allHeadings = try JSONDecoder().decode([Heading].self, from: complete)
                case .state:
                    #if DEBUG
                    print("[editor state] \(payload)")
                    #endif
                    guard payload["moduleId"] as? String == moduleId else {
                        #if DEBUG
                        print("[editor state ignored] expected module \(String(describing: moduleId))")
                        #endif
                        return
                    }
                    let data = try JSONSerialization.data(withJSONObject: payload)
                    state = try JSONDecoder().decode(EditorState.self, from: data)
                    (web as? EditorWebView)?.noteSelectionActive = state.hasSelection && !questionsOpen
                case .error: error = payload["message"] as? String
                case .saveStatus: saveStatus = payload["failing"] as? Bool == true ? "Save failed" : (payload["pending"] as? Int ?? 0) > 0 ? "Saving…" : ""
                default: break
                }
            } catch {
                self.error = "Native bridge event \(event) failed: \(error)"
                NSLog("%@", self.error!)
            }
        }
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if !action.shouldPerformDownload, let url = action.request.url,
           ["https", "http", "mailto"].contains(url.scheme ?? "") { UIApplication.shared.open(url) }
        return nil
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        #if DEBUG
        NSLog("[editor startup] Provisional navigation failed: %@", error.localizedDescription)
        #endif
        #if DEBUG
        if liveURL != nil { fallbackToBundle(); return }
        #endif
        self.error = String(describing: error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        #if DEBUG
        NSLog("[editor startup] Navigation failed: %@", error.localizedDescription)
        #endif
        #if DEBUG
        if liveURL != nil { fallbackToBundle(); return }
        #endif
        self.error = String(describing: error)
    }
    private func restoreSurface() {
        let token = generation
        Task {
            guard token == generation, ready else { return }
            do {
                if reviewLoaded { _ = try await callReview(.showHome, ["scope": reviewScope], parameters: ["scope"]) }
                else if questionsRequested { try await openQuestions(questionsScope) }
                else if let moduleId { try await open(moduleId) }
            } catch { self.error = String(describing: error) }
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // iOS stops web views to free memory, mostly in the background after a save. Reload
        // quietly, and speak up only when an edit was still unsaved or reloading doesn't help.
        let unsaved = !saveStatus.isEmpty
        let now = Date()
        terminations = terminations.filter { now.timeIntervalSince($0) < 60 } + [now]
        ready = false
        generation = UUID()
        presentation = nil
        barrier?.cancel()
        barrier = nil
        insetReport?.cancel()
        reviewState = ReviewState()
        state = EditorState()
        immersivePreviewOpen = false
        saveStatus = ""
        guard terminations.count <= 3 else {
            error = "The editor keeps stopping. Reopen Memnoter to try again."
            return
        }
        if unsaved { showRecoveryWarning = true }
        // A newer navigation can replace or clear this callback during reload.
        if onReady == nil { onReady = { [weak self] in self?.restoreSurface() } }
        webView.reload()
    }
    func updatePreferences() async {
        guard ready else { return }
        do {
            _ = try await run("""
                window.__memnoterBridge.emit(skipEvent, skip)
                window.__memnoterBridge.emit(settingsEvent, settings)
                """, [
                    "skipEvent": NativeEventName.skipCardsCreatedToday.rawValue,
                    "skip": preferences.bool(forKey: "skipCardsCreatedToday"),
                    "settingsEvent": NativeEventName.editorPreferences.rawValue,
                    "settings": ["learnAhead": preferences.bool(forKey: "learnAhead"),
                                 "autoCorrectPastedImages": preferences.bool(forKey: "autoCorrectPastedImages")]
                ])
        }
        catch { self.error = String(describing: error) }
    }
    func dispose() {
        for task in archiveRequests.values { task.cancel() }
        cancelExportDownload()
        Task { try? await worksheetDrawing.cancel() }
        ready = false
        #if DEBUG
        liveWatchdog?.cancel()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "memnoterLive")
        web.configuration.userContentController.removeScriptMessageHandler(forName: "memnoterDiagnostics")
        #endif
        web.scrollView.delegate = nil
        web.navigationDelegate = nil
        onReady = nil
        insetReport?.cancel()
        insetReport = nil
        NotificationCenter.default.removeObserver(self)
        generation = UUID()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "memnoter")
    }
}
struct WebSurface: View {
    @Bindable var session: WebSession

    var body: some View {
        EditorSurface(session: session)
            .alert("The editor had to restart", isPresented: $session.showRecoveryWarning) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Your last edit may not have been saved.")
            }
    }
}

private struct EditorSurface: UIViewRepresentable {
    let session: WebSession
    func makeUIView(context: Context) -> WKWebView { session.web }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

extension Notification.Name { static let cardsDidChange = Notification.Name("memnoter.cardsDidChange") }

struct PresentationBarState: Decodable, Equatable {
    struct Section: Decodable, Equatable {
        let name: String
        let slide: Int
        let current, empty: Bool
    }
    let ready, editable: Bool
    let percent: Int
    let fit, hasHidden: Bool
    let sections: [Section]
}

struct WorksheetChrome: Decodable, Equatable {
    let title: String?
    let answered, total: Int
    let status: String
    let index, count: Int
    var finished: Bool?
    /// A finished worksheet's marks, such as 31/40, or how many parts are left to mark.
    var score: String?
    /// The bank's question names (A1, B4…); older web bundles send none.
    var labels: [String]?
    func label(_ index: Int) -> String { labels?.indices.contains(index) == true ? labels![index] : "\(index + 1)" }
}

struct ReviewCardRequest: Equatable {
    let moduleId: String
    let cardId: String
}
