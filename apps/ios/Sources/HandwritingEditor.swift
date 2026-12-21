import PencilKit
import SwiftUI

@MainActor @Observable final class HandwritingModel: NSObject, PKCanvasViewDelegate {
    let canvas = DrawingCanvas()
    let document: LibraryDocument
    private let client: CoreClient
    private let preferences: UserDefaults
    private var documentId: String
    private var contentId = ""
    private var origin = CGPoint.zero {
        didSet { canvas.imageLayer?.origin = origin }
    }
    private var placing = false
    private var pendingViewport: HandwritingViewport?
    private var autosave: Task<Void, Never>?
    private var write: Task<Void, any Error>?
    private var revision = 0
    private var savedRevision = 0
    private var needsPublish = false
    private var lastDrawing = PKDrawing()
    private var useStart: InkState?
    private var updatedDuringTool = false
    private let history = UndoManager()
    private var viewportKey: String { "handwriting.viewport.\(documentId)" }

    private struct InkState {
        let drawing: PKDrawing
        let origin: CGPoint
    }

    private struct DocumentId: Encodable, Sendable { let id: String }
    private struct Content: Decodable, Sendable { let contentId, base64: String }
    private struct Save: Encodable, Sendable { let id, expectedContentId, bytesBase64: String }
    private struct Publish: Encodable, Sendable { let id, expectedContentId: String }

    private(set) var layout: HandwritingLayout?
    private(set) var loading = true
    private(set) var canUndo = false
    private(set) var canRedo = false
    private(set) var recoveredCopy = false
    var error: String?
    var imageError: String?
    var tool: DrawingTool = .pen { didSet { updateInput() } }
    var ink: DrawingInk = .black { didSet { updateInput() } }
    var inkWidth: CGFloat = 3 { didSet { updateInput() } }
    var eraserWidth: CGFloat = 20 { didSet { updateInput() } }
    var paper: DrawingPaperStyle = .blank {
        didSet {
            canvas.paperStyle = paper.rawValue
            if !loading && paper != oldValue { changed() }
        }
    }
    var navigating = false { didSet { updateInput() } }
    var selectingImages = false {
        didSet {
            canvas.imageLayer?.isSelecting = selectingImages
            updateInput()
        }
    }
    var fingerDrawing = false {
        didSet {
            preferences.set(fingerDrawing, forKey: "handwriting.fingerDrawing")
            updateInput()
        }
    }
    var usingTool: Bool { useStart != nil }

    init(document: LibraryDocument, client: CoreClient, preferences: UserDefaults) {
        self.document = document
        self.client = client
        self.preferences = preferences
        documentId = document.id
        #if targetEnvironment(simulator)
        fingerDrawing = preferences.object(forKey: "handwriting.fingerDrawing") == nil || preferences.bool(forKey: "handwriting.fingerDrawing")
        #else
        fingerDrawing = preferences.bool(forKey: "handwriting.fingerDrawing")
        #endif
        super.init()
        canvas.libraryHandwriting = true
        canvas.maximumSupportedContentVersion = .version2
        canvas.accessibilityLabel = "Handwriting canvas"
        canvas.isUserInteractionEnabled = false
        history.levelsOfUndo = 24
        history.groupsByEvent = false
        let images = canvas.installImages(history: history, validatePaste: { [weak self] proposed, commit in
            guard let self else { throw CancellationError() }
            return try await acceptPaste(proposed, commit: commit)
        }, changed: { [weak self] in
            self?.changed()
            self?.refreshHistory()
        }, reportError: { [weak self] in self?.imageError = $0.localizedDescription })
        images.canEdit = { [weak self] in
            guard let self else { return false }
            return canvas.toolsEnabled && !loading && !usingTool
        }
        images.acceptsLongPress = { [weak self] in
            guard let self else { return false }
            return !fingerDrawing || navigating || selectingImages
        }
        images.didPaste = { [weak self] in
            guard let self, canvas.toolsEnabled, !usingTool else { return }
            navigating = false
            selectingImages = true
        }
        updateInput()
    }

    private func updateInput() {
        canvas.tool = tool.pencilKitTool(ink: ink, inkWidth: inkWidth, eraserWidth: eraserWidth)
        canvas.drawingPolicy = fingerDrawing ? .anyInput : .pencilOnly
        let handsOnly = navigating || selectingImages
        canvas.drawingGestureRecognizer.isEnabled = !handsOnly
        canvas.panGestureRecognizer.minimumNumberOfTouches = handsOnly || !fingerDrawing ? 1 : 2
    }

    func load() async {
        guard loading else { return }
        do {
            let content: Content = try await client.call("read_document_content", DocumentId(id: documentId))
            let archive = try await Task.detached(priority: .userInitiated) {
                guard let bytes = Data(base64Encoded: content.base64) else { throw CocoaError(.fileReadCorruptFile) }
                return try HandwritingArchive.decode(bytes)
            }.value
            try Task.checkCancellation()
            contentId = content.contentId
            origin = archive.origin
            paper = archive.paper
            let viewport = preferences.data(forKey: viewportKey).flatMap { try? JSONDecoder().decode(HandwritingViewport.self, from: $0) }
            let validViewport = viewport.flatMap { $0.isValid ? $0 : nil } ?? archive.viewport
            canvas.handwritingWhiteboard = archive.layout == .whiteboard
            canvas.pinchGestureRecognizer?.isEnabled = canvas.handwritingWhiteboard
            canvas.bounces = !canvas.handwritingWhiteboard
            canvas.alwaysBounceVertical = !canvas.handwritingWhiteboard
            canvas.showsVerticalScrollIndicator = !canvas.handwritingWhiteboard
            canvas.isDirectionalLockEnabled = !canvas.handwritingWhiteboard
            setDrawing(archive.drawing)
            canvas.imageLayer?.pageWidth = canvas.handwritingWhiteboard ? nil : DrawingModel.page.width
            canvas.imageLayer?.restore(archive.images)
            if canvas.handwritingWhiteboard {
                pendingViewport = validViewport ?? HandwritingViewport(x: 0, y: 0, zoom: 1)
            } else {
                let inkBounds = archive.drawing.bounds
                let inkBottom = inkBounds.isNull || !inkBounds.maxY.isFinite ? 0 : inkBounds.maxY
                let bottom = archive.images.reduce(inkBottom) { max($0, $1.frame.maxY) }
                let top = max(0, validViewport?.y ?? 0)
                canvas.restoreView(DrawingViewState(top: top, height: max(1440, max(top, bottom) + 900)),
                                   maximumHeight: .greatestFiniteMagnitude)
            }
            layout = archive.layout
            canvas.setNeedsLayout()
            canvas.layoutIfNeeded()
            placeInitialViewport()
            canvas.delegate = self
            canvas.isUserInteractionEnabled = true
            canvas.toolsEnabled = true
        } catch is CancellationError {
            return
        } catch {
            self.error = error.localizedDescription
        }
        loading = false
    }

    func placeInitialViewport() {
        guard let viewport = pendingViewport, canvas.bounds.width > 0, canvas.bounds.height > 0 else { return }
        pendingViewport = nil
        let extent = DrawingCanvas.whiteboardExtent
        let local = CGPoint(x: viewport.x - origin.x, y: viewport.y - origin.y)
        let safe = CGRect(x: extent / 4, y: extent / 4, width: extent / 2, height: extent / 2)
        placeOnWhiteboard(viewport, recenter: !safe.contains(local))
    }

    private func placeOnWhiteboard(_ viewport: HandwritingViewport, recenter: Bool) {
        placing = true
        defer { placing = false }
        let extent = DrawingCanvas.whiteboardExtent
        let center = CGPoint(x: viewport.x, y: viewport.y)
        if recenter {
            let next = CGPoint(x: center.x - extent / 2, y: center.y - extent / 2)
            if origin != next {
                let delta = CGAffineTransform(translationX: origin.x - next.x, y: origin.y - next.y)
                setDrawing(canvas.drawing.transformed(using: delta))
                origin = next
            }
        }
        let zoom = min(canvas.maximumZoomScale, max(canvas.minimumZoomScale, viewport.zoom))
        if abs(canvas.zoomScale - zoom) > 0.0001 { canvas.setZoomScale(zoom, animated: false) }
        canvas.setContentOffset(CGPoint(x: (center.x - origin.x) * zoom - canvas.bounds.width / 2,
                                        y: (center.y - origin.y) * zoom - canvas.bounds.height / 2), animated: false)
        canvas.positionPaper()
    }

    private func viewport() -> HandwritingViewport {
        let zoom = max(0.001, canvas.zoomScale)
        if layout == .whiteboard {
            return HandwritingViewport(x: origin.x + (canvas.contentOffset.x + canvas.bounds.width / 2) / zoom,
                                       y: origin.y + (canvas.contentOffset.y + canvas.bounds.height / 2) / zoom, zoom: zoom)
        }
        return HandwritingViewport(x: 0, y: max(0, canvas.contentOffset.y) / zoom, zoom: 1)
    }

    func checkpointViewport() {
        guard !placing, !loading, layout != nil, canvas.bounds.width > 0 else { return }
        let state = viewport()
        if state.isValid, let data = try? JSONEncoder().encode(state) { preferences.set(data, forKey: viewportKey) }
    }

    private func settleViewport() {
        guard !placing, !loading, !usingTool, canvas.imageLayer?.isDragging != true,
              !canvas.isZooming, !canvas.isDragging, !canvas.isDecelerating else { return }
        if layout == .whiteboard {
            let inset = min(canvas.bounds.width, canvas.bounds.height) * 0.75
            if canvas.contentOffset.x < inset || canvas.contentOffset.y < inset
                || canvas.contentSize.width - canvas.bounds.maxX < inset
                || canvas.contentSize.height - canvas.bounds.maxY < inset {
                // This is outside the scroll/zoom hot path. Rebase the drawing
                // and viewport together, without changing world coordinates.
                placeOnWhiteboard(viewport(), recenter: true)
            }
        }
        checkpointViewport()
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard layout == .continuous else { return }
        canvas.keepWritingRoom(includeInk: false)
        canvas.positionPaper()
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { settleViewport() }
    }
    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { settleViewport() }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { canvas.imageLayer?.keepControlsInFront() }
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) { settleViewport() }

    func canvasViewDidBeginUsingTool(_ canvasView: PKCanvasView) {
        autosave?.cancel()
        useStart = InkState(drawing: lastDrawing, origin: origin)
        updatedDuringTool = false
    }

    func canvasViewDidEndUsingTool(_ canvasView: PKCanvasView) {
        let before = useStart
        useStart = nil
        if updatedDuringTool, let before {
            lastDrawing = canvasView.drawing
            recordUndo(before)
            changed()
        } else if revision != savedRevision {
            scheduleSave()
        }
        updatedDuringTool = false
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard !loading, !placing else { return }
        if usingTool {
            updatedDuringTool = true
            return
        }
        let current = canvasView.drawing
        guard current != lastDrawing else { return }
        recordUndo(InkState(drawing: lastDrawing, origin: origin))
        lastDrawing = current
        changed()
    }

    private func setDrawing(_ drawing: PKDrawing) {
        lastDrawing = drawing
        canvas.drawing = drawing
    }

    private func recordUndo(_ state: InkState) {
        history.beginUndoGrouping()
        registerUndo(state)
        history.endUndoGrouping()
        refreshHistory()
    }

    private func registerUndo(_ state: InkState) {
        history.registerUndo(withTarget: self) { target in
            MainActor.assumeIsolated {
                target.registerUndo(InkState(drawing: target.canvas.drawing, origin: target.origin))
                let translation = CGAffineTransform(translationX: state.origin.x - target.origin.x, y: state.origin.y - target.origin.y)
                target.placing = true
                target.setDrawing(state.origin == target.origin ? state.drawing : state.drawing.transformed(using: translation))
                target.placing = false
                target.changed()
            }
        }
    }

    private func refreshHistory() {
        canUndo = history.canUndo
        canRedo = history.canRedo
    }

    func undo() {
        guard !usingTool, canvas.imageLayer?.isDragging != true else { return }
        history.undo()
        refreshHistory()
    }
    func redo() {
        guard !usingTool, canvas.imageLayer?.isDragging != true else { return }
        history.redo()
        refreshHistory()
    }

    private func changed() {
        canvas.keepWritingRoom()
        revision += 1
        scheduleSave()
    }

    private func scheduleSave() {
        autosave?.cancel()
        autosave = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(1.2)) } catch { return }
            guard let self, !self.usingTool else { return }
            do { try await self.flush() }
            catch { self.error = error.localizedDescription }
        }
    }

    private func acceptPaste(_ proposed: [DrawingImage], commit: () -> Void) async throws -> Bool {
        guard let layout else { throw CancellationError() }
        if usingTool {
            try await Task.sleep(for: .milliseconds(50))
            return false
        }
        let generation = revision
        let archive = snapshot(layout, images: proposed)
        let result = await Task.detached(priority: .userInitiated) { Result { try archive.checkPasteSize() } }.value
        try Task.checkCancellation()
        guard generation == revision, origin == archive.origin, !usingTool else { return false }
        do { try result.get() }
        catch HandwritingArchive.Failure.tooLarge { throw DrawingImage.Failure.fileLimit }
        commit()
        return true
    }

    private func snapshot(_ layout: HandwritingLayout, images: [DrawingImage]) -> HandwritingArchive {
        HandwritingArchive(layout: layout, paper: paper, origin: origin, drawing: canvas.drawing,
                           viewport: viewport(), images: images)
    }

    func flush() async throws {
        checkpointViewport()
        // Closing and backgrounding may overlap the debounce. Share the same
        // write, then drain edits that arrived while it was running.
        while layout != nil, !usingTool, revision != savedRevision || needsPublish {
            if let write {
                try await write.value
            } else {
                let write = Task { try await persist() }
                self.write = write
                try await write.value
            }
        }
    }

    private func persist() async throws {
        defer { write = nil }
        if revision != savedRevision, let layout {
            let generation = revision
            let archive = snapshot(layout, images: canvas.imageLayer?.images ?? [])
            let base64 = try await Task.detached(priority: .utility) { try archive.encoded().base64EncodedString() }.value
            let args = Save(id: documentId, expectedContentId: contentId, bytesBase64: base64)
            let saved: LibraryDocument
            do {
                saved = try await client.call("save_document_content", args)
            } catch where error.localizedDescription.contains("STALE_DOCUMENT_CONTENT") {
                saved = try await client.call("resolve_document_conflict", args)
            }
            if saved.id != documentId {
                documentId = saved.id
                recoveredCopy = true
                checkpointViewport()
            }
            guard let revisionId = saved.contentId else { throw CocoaError(.coderReadCorrupt) }
            contentId = revisionId
            savedRevision = generation
            needsPublish = true
        }
        if needsPublish {
            try await client.write("publish_document", Publish(id: documentId, expectedContentId: contentId))
            needsPublish = false
            NotificationCenter.default.post(name: .coreDidWrite, object: nil)
        }
        error = nil
    }
}

private struct HandwritingCanvasSurface: UIViewRepresentable {
    let model: HandwritingModel
    func makeUIView(context: Context) -> DrawingCanvas { model.canvas }
    func updateUIView(_ view: DrawingCanvas, context: Context) {
        // The first size pass can follow the read on a fast local file.
        DispatchQueue.main.async { model.placeInitialViewport() }
    }
}

struct HandwritingEditor: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var model: HandwritingModel
    @State private var closing = false
    @State private var inkOptions = false

    init(document: LibraryDocument, client: CoreClient, preferences: UserDefaults) {
        _model = State(initialValue: HandwritingModel(document: document, client: client, preferences: preferences))
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if model.layout != nil {
                    toolbar.padding(.vertical, 4)
                    if model.recoveredCopy {
                        Text("Edits saved in a conflicted copy").font(.caption).foregroundStyle(.secondary)
                    }
                }
                HandwritingCanvasSurface(model: model)
                    .allowsHitTesting(!closing)
                    .overlay {
                        if model.loading { ProgressView("Opening handwriting…") }
                        else if model.layout == nil, let error = model.error {
                            ContentUnavailableView("Can't open handwriting", systemImage: "signature", description: Text(error))
                        }
                    }
            }
            .navigationTitle(model.document.displayName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close handwriting", systemImage: "xmark", action: close)
                        .labelStyle(.iconOnly)
                        .disabled(closing || model.usingTool)
                }
            }
        }
        .tint(Color("BrandAccent"))
        .interactiveDismissDisabled()
        .task { await model.load() }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .background, model.layout != nil else { return }
            let token = UIApplication.shared.beginBackgroundTask(withName: "Save handwriting")
            Task {
                defer { UIApplication.shared.endBackgroundTask(token) }
                await save()
            }
        }
        .alert("Couldn't save handwriting", isPresented: Binding(get: { model.layout != nil && model.error != nil },
                                                                 set: { if !$0 { model.error = nil } })) {
            Button("Retry") { Task { await save() } }
            Button("Keep editing", role: .cancel) {}
        } message: { Text(model.error ?? "") }
        .alert("Couldn't paste image", isPresented: Binding(get: { model.imageError != nil },
                                                           set: { if !$0 { model.imageError = nil } })) {
            Button("OK") { model.imageError = nil }
        } message: { Text(model.imageError ?? "") }
    }

    private var toolbar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                toolButton("Undo", "arrow.uturn.backward", action: model.undo).disabled(!model.canUndo)
                toolButton("Redo", "arrow.uturn.forward", action: model.redo).disabled(!model.canRedo)
                ForEach(DrawingTool.allCases) { tool in
                    toolButton(tool.title, tool.symbol, selected: !model.navigating && !model.selectingImages && model.tool == tool) {
                        model.tool = tool
                        model.navigating = false
                        model.selectingImages = false
                    }
                }
                toolButton("Pan", "hand.raised", selected: model.navigating) {
                    model.selectingImages = false
                    model.navigating.toggle()
                }
                toolButton("Select images", "photo.on.rectangle", selected: model.selectingImages) {
                    model.navigating = false
                    model.selectingImages.toggle()
                }
                toolButton("Ink options", "slider.horizontal.3") { inkOptions = true }
                    .popover(isPresented: $inkOptions) { inkSettings }
                Menu {
                    if model.layout == .continuous {
                        Picker("Paper", selection: $model.paper) {
                            ForEach(DrawingPaperStyle.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) }
                        }
                    }
                    Button("Paste image", systemImage: "clipboard") { model.canvas.imageLayer?.paste() }
                        .disabled(model.canvas.imageLayer?.canPaste != true)
                    Toggle("Draw with finger", isOn: $model.fingerDrawing)
                } label: {
                    Image(systemName: "ellipsis.circle").frame(width: 44, height: 44)
                }
                .accessibilityLabel("Handwriting options")
            }
            .padding(.horizontal, 10)
        }
        .fixedSize(horizontal: false, vertical: true)
        .disabled(closing || model.usingTool)
    }

    private var inkSettings: some View {
        @Bindable var model = model
        return VStack(alignment: .leading, spacing: 12) {
            InkColourChoices(selected: model.ink) {
                model.ink = $0
                if !model.tool.usesInk { model.tool = .pen }
                model.navigating = false
                model.selectingImages = false
            }
            if model.tool == .eraser {
                Text("Eraser size").font(.headline)
                Slider(value: $model.eraserWidth, in: 4...80, step: 0.5).accessibilityLabel("Eraser size")
            } else {
                Text("Stroke width").font(.headline)
                Slider(value: $model.inkWidth, in: 1...10, step: 0.5).accessibilityLabel("Stroke width")
            }
        }
        .padding(16)
        .frame(width: 320)
    }

    private func toolButton(_ name: String, _ icon: String, selected: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).frame(width: 44, height: 44)
                .background(selected ? DrawingStyle.accent.opacity(0.16) : .clear, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func save() async {
        do { try await model.flush() }
        catch { model.error = error.localizedDescription }
    }

    private func close() {
        closing = true
        model.canvas.toolsEnabled = false
        Task {
            defer { closing = false }
            await model.canvas.imageLayer?.finishImport()
            await save()
            if model.error == nil || model.layout == nil { dismiss() }
            else { model.canvas.toolsEnabled = true }
        }
    }
}
