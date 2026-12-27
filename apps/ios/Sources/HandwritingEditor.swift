import MemnoterCore
import PencilKit
import SwiftUI

@MainActor @Observable final class HandwritingModel: NSObject, PKCanvasViewDelegate, WorksheetToolPaletteModel {
    let canvas = DrawingCanvas()
    private(set) var document: LibraryDocument
    private let client: CoreClient
    private let preferences: UserDefaults
    let toolState: DrawingToolState
    private let directory: URL
    private var draft: DrawingDraftStore
    private let maximumSaveDelay: Duration
    private var contentId = ""
    private var origin = CGPoint.zero {
        didSet { canvas.imageLayer?.origin = origin }
    }
    private var placing = false
    @ObservationIgnored private var preparingRebase = false
    private var pendingViewport: HandwritingViewport?
    private var idleSave: Task<Void, Never>?
    private var deadlineSave: Task<Void, Never>?
    private var fullSave: Task<Void, Never>?
    private var write: Task<Void, any Error>?
    private var revision = 0
    private var savedRevision = 0
    private var checkpointRevision: Int?
    private var lastFullSave = ContinuousClock.now
    private var checkpointSerial = 0
    private var needsPublish = false
    private var lastDrawing = PKDrawing()
    private var useStart: InkState?
    private var completedStroke: (before: InkState, usesInk: Bool)?
    private var strokeCompletion: Task<Void, Never>?
    private let history = UndoManager()
    @ObservationIgnored private var inputShortcuts: DrawingInputShortcuts?
    private var viewportKey: String { "handwriting.viewport.\(document.id)" }

    private struct InkState {
        let drawing: PKDrawing
        let origin: CGPoint
    }

    private struct DocumentId: Encodable, Sendable { let id: String }
    private struct Content: Decodable, Sendable {
        let contentId, path: String
        let dirty: Bool
    }
    private struct Publish: Encodable, Sendable { let id, expectedContentId: String }

    private(set) var layout: HandwritingLayout?
    private(set) var loading = true
    private(set) var canUndo = false
    private(set) var canRedo = false
    private(set) var recoveredCopy = false
    private(set) var closing = false
    private(set) var failedSave: SaveIntent?
    var error: String?
    var imageError: String?
    var showInkOptions = false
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
    var paletteEnabled: Bool { layout != nil }
    var paletteDrawingToolSelected: Bool { !navigating && !selectingImages }
    /// Files restores a draft whose document is gone, so any complete
    /// checkpoint can be left on disk.
    var canCloseWithRecovery: Bool {
        checkpointRevision == revision && canvas.imageLayer?.isImporting != true
    }
    private var processingStroke: Bool { strokeCompletion != nil }

    func selectPaletteTool(_ tool: DrawingTool) {
        self.tool = tool
        if navigating { navigating = false }
        if selectingImages { selectingImages = false }
    }

    init(document: LibraryDocument, client: CoreClient, directory: URL, preferences: UserDefaults,
         maximumSaveDelay: Duration = .seconds(8)) {
        self.document = document
        self.client = client
        self.preferences = preferences
        toolState = DrawingToolState(defaults: preferences, namespace: "handwriting")
        self.directory = directory
        self.maximumSaveDelay = maximumSaveDelay
        draft = DrawingDraftStore(directory: directory, moduleId: "handwriting:\(document.id)")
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
            return canvas.toolsEnabled && !loading && !closing && !usingTool && !processingStroke
        }
        images.acceptsLongPress = { [weak self] in
            guard let self else { return false }
            return !fingerDrawing || navigating || selectingImages
        }
        images.didPaste = { [weak self] in
            guard let self, canvas.toolsEnabled, !closing, !usingTool else { return }
            navigating = false
            selectingImages = true
        }
        toolState.attach(to: canvas)
        updateInput()
        inputShortcuts = DrawingInputShortcuts(canvas: canvas, waitForNavigation: true, canUse: { [weak self] in
            self?.canUseInputShortcut == true
        }, undo: { [weak self] in self?.undo() }, redo: { [weak self] in self?.redo() }, pencilAction: { [weak self] action in
            guard let self, !self.usingTool, !self.processingStroke, self.applyPencilAction(action) else { return }
            if self.navigating { self.navigating = false }
            if self.selectingImages { self.selectingImages = false }
        })
    }

    private func updateInput() {
        canvas.drawingPolicy = fingerDrawing ? .anyInput : .pencilOnly
        let handsOnly = navigating || selectingImages
        canvas.drawingGestureRecognizer.isEnabled = !handsOnly
        canvas.panGestureRecognizer.minimumNumberOfTouches = handsOnly || !fingerDrawing ? 1 : 2
        // The scroll view takes fingers only; with Pan on, the pen moves the page too.
        let pan = canvas.panGestureRecognizer
        if fingerPanTypes == nil { fingerPanTypes = pan.allowedTouchTypes }
        let pencil = NSNumber(value: UITouch.TouchType.pencil.rawValue)
        pan.allowedTouchTypes = navigating ? (fingerPanTypes ?? []) + [pencil] : fingerPanTypes ?? pan.allowedTouchTypes
    }
    @ObservationIgnored private var fingerPanTypes: [NSNumber]?

    func load() async {
        guard loading else { return }
        do {
            Self.openEditors.add(self)
            let (content, bytes) = try await readDocument()
            let recoveryBytes = try await draft.load()
            let imageFiles = draft.imageFiles
            let (archive, recoveryBase) = try await Task.detached(priority: .userInitiated) {
                // A local draft cannot grant an older editor access to an
                // unsupported managed archive.
                let saved = try HandwritingArchive.decode(bytes)
                guard let recoveryBytes else { return (saved, nil as String?) }
                let recovered = try HandwritingArchive.decodeRecovery(recoveryBytes, imageFiles: imageFiles)
                guard recovered.archive.layout == saved.layout else { throw CocoaError(.fileReadCorruptFile) }
                let ink = recovered.archive
                if ink.origin == saved.origin, ink.paper == saved.paper, ink.drawing == saved.drawing, ink.images == saved.images {
                    return (saved, nil)
                }
                return (ink, recovered.recovery.base)
            }.value
            try Task.checkCancellation()
            contentId = recoveryBase ?? content.contentId
            needsPublish = content.dirty
            if recoveryBase != nil {
                revision = 1
                checkpointRevision = 1
            } else if recoveryBytes != nil {
                try? await draft.remove(through: 0)
            }
            await draft.removeUnusedImages()
            lastFullSave = .now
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
            canvas.imageLayer?.pageWidth = canvas.handwritingWhiteboard ? nil : DrawingModel.page.width
            canvas.imageLayer?.restore(archive.images)
            if canvas.handwritingWhiteboard {
                let initial = validViewport ?? HandwritingViewport(x: 0, y: 0, zoom: 1)
                let extent = DrawingCanvas.whiteboardExtent
                let localCenter = CGPoint(x: initial.x - archive.origin.x, y: initial.y - archive.origin.y)
                let inner = CGRect(x: extent / 4, y: extent / 4, width: extent / 2, height: extent / 2)
                if inner.contains(localCenter) {
                    setDrawing(archive.drawing)
                } else {
                    let next = Self.centeredOrigin(for: initial)
                    let drawing = await Self.translate(archive.drawing, from: archive.origin, to: next)
                    try Task.checkCancellation()
                    origin = next
                    setDrawing(drawing)
                }
                pendingViewport = initial
            } else {
                setDrawing(archive.drawing)
                // A top-docked palette can cover the first line. Keep room to
                // scroll it clear without moving the ink or the palette.
                canvas.contentInset.top = DrawingPalettePlacement.thickness + 2 * DrawingPalettePlacement.inset
                let inkBounds = archive.drawing.bounds
                let inkBottom = inkBounds.isNull || !inkBounds.maxY.isFinite ? 0 : inkBounds.maxY
                let bottom = archive.images.reduce(inkBottom) { max($0, $1.frame.maxY) }
                let top = validViewport?.y ?? 0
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
        if layout != nil, revision != savedRevision { scheduleSave() }
    }

    /// Maps the file, so opening a large board reads only the pages it needs.
    private func readDocument() async throws -> (Content, Data) {
        func read() async throws -> (Content, Data) {
            let content: Content = try await client.call("document_content_file", DocumentId(id: document.id))
            return (content, try Data(contentsOf: URL(fileURLWithPath: content.path), options: .alwaysMapped))
        }
        do { return try await read() }
        catch CocoaError.fileReadNoSuchFile {
            // Sync replaced the revision between the two steps.
            return try await read()
        }
    }

    private static let openEditors = NSHashTable<HandwritingModel>.weakObjects()

    static func isEditing(draftAt url: URL) -> Bool {
        openEditors.allObjects.contains { $0.draft.url == url }
    }

    func closed() {
        for pending in [idleSave, deadlineSave, fullSave] { pending?.cancel() }
        Task {
            // A save still in flight can be replacing a deleted document.
            while let write { try? await write.value }
            await draft.removeUnusedImages()
            Self.openEditors.remove(self)
            // Files can now restore a draft that has no document.
            if checkpointRevision != nil { NotificationCenter.default.post(name: .coreDidWrite, object: nil) }
        }
    }

    func placeInitialViewport() {
        guard let viewport = pendingViewport, canvas.bounds.width > 0, canvas.bounds.height > 0 else { return }
        pendingViewport = nil
        placeOnWhiteboard(viewport)
    }

    private static func centeredOrigin(for viewport: HandwritingViewport) -> CGPoint {
        let half = DrawingCanvas.whiteboardExtent / 2
        return CGPoint(x: viewport.x - half, y: viewport.y - half)
    }

    private static func translate(_ drawing: PKDrawing, from: CGPoint, to: CGPoint) async -> PKDrawing {
        await Task.detached(priority: .userInitiated) {
            let translated = drawing.transformed(using: CGAffineTransform(translationX: from.x - to.x, y: from.y - to.y))
            // Resolve the native bounds alongside the transform before the
            // canvas asks for them when installing the replacement drawing.
            _ = translated.bounds
            return translated
        }.value
    }

    private func placeOnWhiteboard(_ viewport: HandwritingViewport, replacement: (drawing: PKDrawing, origin: CGPoint)? = nil) {
        placing = true
        defer { placing = false }
        if let replacement {
            origin = replacement.origin
            setDrawing(replacement.drawing)
        }
        let zoom = min(canvas.maximumZoomScale, max(canvas.minimumZoomScale, viewport.zoom))
        if abs(canvas.zoomScale - zoom) > 0.0001 { canvas.setZoomScale(zoom, animated: false) }
        canvas.setContentOffset(CGPoint(x: (viewport.x - origin.x) * zoom - canvas.bounds.width / 2,
                                        y: (viewport.y - origin.y) * zoom - canvas.bounds.height / 2), animated: false)
    }

    private func viewport() -> HandwritingViewport {
        let zoom = max(0.001, canvas.zoomScale)
        if layout == .whiteboard {
            return HandwritingViewport(x: origin.x + (canvas.contentOffset.x + canvas.bounds.width / 2) / zoom,
                                       y: origin.y + (canvas.contentOffset.y + canvas.bounds.height / 2) / zoom, zoom: zoom)
        }
        return HandwritingViewport(x: 0, y: max(-canvas.adjustedContentInset.top, canvas.contentOffset.y) / zoom, zoom: 1)
    }

    func checkpointViewport() {
        guard !placing, !loading, layout != nil, canvas.bounds.width > 0 else { return }
        let state = viewport()
        if state.isValid, let data = try? JSONEncoder().encode(state) { preferences.set(data, forKey: viewportKey) }
    }

    private var viewportIsIdle: Bool {
        !placing && !loading && !usingTool && !processingStroke && canvas.imageLayer?.isDragging != true
            && !canvas.isZooming && !canvas.isDragging && !canvas.isDecelerating
    }

    var canUseInputShortcut: Bool {
        layout != nil && !closing && viewportIsIdle
    }

    private var nearWhiteboardEdge: Bool {
        let inset = min(canvas.bounds.width, canvas.bounds.height) * 0.75
        return canvas.contentOffset.x < inset || canvas.contentOffset.y < inset
            || canvas.contentSize.width - canvas.bounds.maxX < inset
            || canvas.contentSize.height - canvas.bounds.maxY < inset
    }

    private func settleViewport() {
        guard viewportIsIdle else { return }
        checkpointViewport()
        guard layout == .whiteboard, nearWhiteboardEdge, !preparingRebase else { return }
        let state = viewport()
        guard state.isValid else { return }
        let next = Self.centeredOrigin(for: state)
        let previous = origin
        guard next != previous else { return }
        let drawing = canvas.drawing
        let generation = revision
        preparingRebase = true
        Task { [weak self] in
            let translated = await Self.translate(drawing, from: previous, to: next)
            guard let self else { return }
            self.preparingRebase = false
            guard self.viewportIsIdle, self.nearWhiteboardEdge else { return }
            let current = self.viewport()
            guard self.revision == generation, self.origin == previous, self.canvas.drawing == drawing,
                  current.x == state.x, current.y == state.y, current.zoom == state.zoom else {
                // An edit or another pan completed during preparation. Take a
                // fresh snapshot so neither newer ink nor the viewport moves.
                self.settleViewport()
                return
            }
            self.placeOnWhiteboard(current, replacement: (translated, next))
        }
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
        idleSave?.cancel()
        idleSave = nil
        if let strokeCompletion {
            strokeCompletion.cancel()
            self.strokeCompletion = nil
            captureDrawingChange(canvasView.drawing)
        }
        completedStroke = nil
        useStart = InkState(drawing: lastDrawing, origin: origin)
        inputShortcuts?.setHistoryTapsEnabled(false)
    }

    func canvasViewDidEndUsingTool(_ canvasView: PKCanvasView) {
        guard let before = useStart else { return }
        useStart = nil
        completedStroke = (before, tool.usesInk)
        strokeCompletion = Task { [weak self] in
            // PencilKit can deliver the last drawing change after tool end.
            await Task.yield()
            guard let self, !Task.isCancelled else { return }
            self.captureDrawingChange(canvasView.drawing)
            self.strokeCompletion = nil
            self.inputShortcuts?.setHistoryTapsEnabled(true)
            if self.revision != self.savedRevision, self.idleSave == nil { self.scheduleSave() }
            if self.layout == .whiteboard && self.nearWhiteboardEdge { self.settleViewport() }
        }
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard !loading, !placing, !usingTool, !processingStroke else { return }
        captureDrawingChange(canvasView.drawing)
    }

    private func captureDrawingChange(_ current: PKDrawing) {
        guard current != lastDrawing else { return }
        let edit = completedStroke
        finishStroke(current, before: edit?.before ?? InkState(drawing: lastDrawing, origin: origin),
                     usesInk: edit?.usesInk ?? false)
    }

    private func finishStroke(_ drawing: PKDrawing, before: InkState, usesInk: Bool) {
        completedStroke = nil
        if usesInk, let erased = ScribbleDeletion.removingInk(in: drawing, before: before.drawing) {
            placing = true
            setDrawing(erased)
            placing = false
        } else {
            lastDrawing = drawing
        }
        recordUndo(before)
        changed()
    }

    private func setDrawing(_ drawing: PKDrawing) {
        completedStroke = nil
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
                target.setDrawing((state.origin == target.origin ? state.drawing : state.drawing.transformed(using: translation)).detached)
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
        guard !closing, !usingTool, !processingStroke, canvas.imageLayer?.isDragging != true else { return }
        history.undo()
        refreshHistory()
    }
    func redo() {
        guard !closing, !usingTool, !processingStroke, canvas.imageLayer?.isDragging != true else { return }
        history.redo()
        refreshHistory()
    }

    private func changed() {
        canvas.keepWritingRoom()
        revision += 1
        scheduleSave()
    }

    private func scheduleSave() {
        idleSave?.cancel()
        idleSave = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(1200)) } catch { return }
            guard let self else { return }
            self.idleSave = nil
            if !self.usingTool { await self.save(.checkpoint) }
        }
        if deadlineSave == nil {
            deadlineSave = Task { [weak self] in
                guard let delay = self?.maximumSaveDelay else { return }
                do { try await Task.sleep(for: delay) } catch { return }
                guard let self else { return }
                self.deadlineSave = nil
                await self.save(.checkpoint)
            }
        }
    }

    private func acceptPaste(_ proposed: [DrawingImage], commit: @MainActor () -> Void) async throws -> Bool {
        guard let layout else { throw CancellationError() }
        if let strokeCompletion { await strokeCompletion.value }
        if usingTool {
            try await Task.sleep(for: .milliseconds(50))
            return false
        }
        captureDrawingChange(canvas.drawing)
        let generation = revision
        let archive = snapshot(layout, images: proposed)
        let result = await Task.detached(priority: .userInitiated) { Result { try archive.checkPasteSize() } }.value
        try Task.checkCancellation()
        guard generation == revision, origin == archive.origin, !usingTool, !processingStroke,
              canvas.drawing == lastDrawing else { return false }
        do { try result.get() }
        catch HandwritingArchive.Failure.tooLarge { throw DrawingImage.Failure.fileLimit }
        commit()
        // Imported bytes cannot be recreated from the PencilKit drawing. Start
        // the crash checkpoint as soon as the image is on the canvas.
        await save(.checkpoint)
        return true
    }

    private func snapshot(_ layout: HandwritingLayout, images: [DrawingImage]) -> HandwritingArchive {
        HandwritingArchive(layout: layout, paper: paper, origin: origin, drawing: lastDrawing,
                           viewport: viewport(), images: images)
    }

    enum SaveIntent: Int {
        case checkpoint, background, close
    }

    func save(_ intent: SaveIntent, retrying: Bool = false, dismiss: () -> Void = {}) async {
        if intent == .close {
            guard !closing else { return }
            closing = true
        }
        defer { if intent == .close { closing = false } }
        do {
            try Task.checkCancellation()
            let publish = intent != .checkpoint
            if intent == .background { try await waitForBackgroundStroke() }
            if publish || retrying { try await canvas.imageLayer?.finishImport() }
            if publish {
                if !usingTool && !processingStroke { captureDrawingChange(canvas.drawing) }
            }
            try await flush(publish: publish)
            if publish {
                try Task.checkCancellation()
                captureDrawingChange(canvas.drawing)
                if revision != savedRevision || needsPublish { try await flush(publish: true) }
            }
            if intent.rawValue >= (failedSave?.rawValue ?? 0) {
                failedSave = nil
                error = nil
            }
            if intent == .close { dismiss() }
        } catch is CancellationError {
            return
        } catch {
            if intent.rawValue >= (failedSave?.rawValue ?? 0) {
                failedSave = intent
                self.error = error.localizedDescription
            }
        }
    }

    private func waitForBackgroundStroke() async throws {
        guard usingTool || processingStroke else { return }
        let deadline = ContinuousClock.now + .seconds(1)
        while usingTool || processingStroke {
            if ContinuousClock.now >= deadline {
                // PencilKit may never report tool end after suspension. Let
                // the save capture the ink that is already on the canvas.
                useStart = nil
                completedStroke = nil
                strokeCompletion?.cancel()
                strokeCompletion = nil
                inputShortcuts?.setHistoryTapsEnabled(true)
                return
            }
            try await Task.sleep(for: .milliseconds(12))
        }
    }

    func keepEditingAfterSaveFailure() { failedSave = nil }

    func flush(publish: Bool = false) async throws {
        try Task.checkCancellation()
        while let strokeCompletion { await strokeCompletion.value }
        checkpointViewport()
        let requestedRevision = revision
        while layout != nil {
            try Task.checkCancellation()
            while let strokeCompletion { await strokeCompletion.value }
            if let write {
                try await write.value
                if !publish && max(savedRevision, checkpointRevision ?? -1) >= requestedRevision { return }
                continue
            }
            guard revision != savedRevision || (publish && needsPublish) else { return }
            let work = Task {
                defer { write = nil }
                if revision != savedRevision {
                    try await persistDraft(publishing: publish)
                } else {
                    try await publishRevision()
                }
            }
            write = work
            try await work.value
            if !publish { return }
        }
    }

    /// The checkpoint already protects every edit. A full save writes all the
    /// photos again, so it runs less often as they add up.
    private func fullSaveDate(bytes: Int) -> ContinuousClock.Instant {
        lastFullSave + .seconds(max(0, Double(bytes) / 1_048_576 - 4) * 4)
    }

    private func scheduleFullSave(at date: ContinuousClock.Instant) {
        guard fullSave == nil else { return }
        fullSave = Task { [weak self] in
            do { try await Task.sleep(until: date, clock: .continuous) } catch { return }
            guard let self else { return }
            // A checkpoint in flight may have found this save already scheduled.
            while let write = self.write { try? await write.value }
            guard !Task.isCancelled else { return }
            self.fullSave = nil
            if self.revision != self.savedRevision { await self.save(.checkpoint) }
        }
    }

    private func persistDraft(publishing: Bool) async throws {
        guard let layout else { return }
        idleSave?.cancel()
        idleSave = nil
        deadlineSave?.cancel()
        deadlineSave = nil
        let generation = revision
        checkpointSerial += 1
        let serial = checkpointSerial
        let base = contentId
        let archive = snapshot(layout, images: canvas.imageLayer?.images ?? [])
        let recovery = HandwritingArchive.Recovery(base: base, name: document.name, moduleId: document.moduleId)
        // The first encode serves both the crash checkpoint and the library
        // save. The checkpoint reaches disk before we try the size-limited save.
        let (ink, checkpoint) = try await Task.detached(priority: .utility) {
            let ink = archive.drawing.dataRepresentation()
            return (ink, try archive.recoveryBytes(ink: ink, recovery))
        }.value
        try await draft.save(checkpoint, images: archive.images, revision: serial)
        checkpointRevision = generation
        let due = fullSaveDate(bytes: archive.images.reduce(ink.count) { $0 + $1.bytes.count })
        guard publishing || due <= .now else {
            scheduleFullSave(at: due)
            return
        }
        fullSave?.cancel()
        fullSave = nil

        let saved: LibraryDocument
        do {
            saved = try await archive.save(over: document, basedOn: base, ink: ink, client: client)
        } catch {
            // A dirty revision can already have a core conflict copy. Let core
            // find it first, and recover here only once the original is gone.
            guard try await !documentExists() else { throw error }
            let modules: [NoteModule] = try await client.call("modules", Empty())
            let module = modules.first { $0.id == document.moduleId }
            saved = try await archive.addDocument(named: document.name, in: module?.id, ink: ink, client: client)
        }
        guard let revisionId = saved.contentId else { throw CocoaError(.coderReadCorrupt) }
        checkpointRevision = nil
        lastFullSave = .now
        // Remove the old draft while this editor still owns it. Files would
        // otherwise restore it as a second copy.
        try? await draft.remove(through: serial)
        if saved.id != document.id {
            await draft.removeUnusedImages()
            document = saved
            draft = DrawingDraftStore(directory: directory, moduleId: "handwriting:\(saved.id)")
            recoveredCopy = true
            checkpointViewport()
        }
        contentId = revisionId
        savedRevision = generation
        needsPublish = true
        NotificationCenter.default.post(name: .coreDidWrite, object: nil)
    }

    private func documentExists() async throws -> Bool {
        let files: [LibraryDocument] = try await client.call("list_documents", Empty())
        return files.contains { $0.id == document.id }
    }

    private var errorForStalePublication: CocoaError {
        CocoaError(.fileWriteUnknown, userInfo: [
            NSLocalizedDescriptionKey: "This handwriting changed elsewhere. Retry to keep your edits.",
        ])
    }

    private func publishRevision() async throws {
        let published: LibraryDocument
        do {
            published = try await client.call("publish_document", Publish(id: document.id, expectedContentId: contentId))
        } catch MemnoterError.Storage(message: "STALE_DOCUMENT_CONTENT") {
            // Keep the canvas and its original receipt together. Saving the
            // snapshot again lets core resolve it against the remote version.
            savedRevision = -1
            needsPublish = false
            throw errorForStalePublication
        } catch {
            guard try await !documentExists() else { throw error }
            savedRevision = -1
            needsPublish = false
            return
        }
        if let id = published.contentId { contentId = id }
        needsPublish = false
        NotificationCenter.default.post(name: .coreDidWrite, object: nil)
    }
}

private final class HandwritingAccessibilitySurface: UIView {
    let canvas: DrawingCanvas
    private lazy var drawingElement: UIAccessibilityElement = {
        let element = UIAccessibilityElement(accessibilityContainer: self)
        element.accessibilityLabel = canvas.accessibilityLabel
        element.accessibilityTraits = .allowsDirectInteraction
        return element
    }()
    private lazy var imageElement: UIAccessibilityElement = {
        let element = UIAccessibilityElement(accessibilityContainer: self)
        element.accessibilityLabel = "Selected image"
        element.accessibilityTraits = [.image, .selected]
        element.accessibilityCustomActions = canvas.imageLayer?.selectionActions()
        return element
    }()
    private lazy var selectImage = UIAccessibilityCustomAction(name: "Select next image") { [weak self] _ in
        guard let self, let layer = canvas.imageLayer, layer.selectNextImage(),
              let frame = layer.selectedFrame(in: self) else { return false }
        imageElement.accessibilityFrameInContainerSpace = frame
        UIAccessibility.post(notification: .layoutChanged, argument: imageElement)
        return true
    }

    init(canvas: DrawingCanvas) {
        self.canvas = canvas
        super.init(frame: .zero)
        backgroundColor = .systemBackground
        canvas.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(canvas)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var accessibilityElements: [Any]? {
        get {
            guard canvas.handwritingWhiteboard else { return super.accessibilityElements }
            drawingElement.accessibilityFrameInContainerSpace = bounds
            drawingElement.accessibilityCustomActions = canvas.imageLayer?.canSelectVisibleImage == true ? [selectImage] : nil
            guard let frame = canvas.imageLayer?.selectedFrame(in: self) else { return [drawingElement] }
            imageElement.accessibilityFrameInContainerSpace = frame
            return [drawingElement, imageElement]
        }
        set { super.accessibilityElements = newValue }
    }
}

private struct HandwritingCanvasSurface: UIViewRepresentable {
    let model: HandwritingModel
    func makeUIView(context: Context) -> HandwritingAccessibilitySurface {
        HandwritingAccessibilitySurface(canvas: model.canvas)
    }

    func updateUIView(_ view: HandwritingAccessibilitySurface, context: Context) {
        let whiteboard = model.layout == .whiteboard
        // PencilKit exposes a separate accessibility element for each visible
        // stroke. Keep an accessible drawing surface with direct touch while
        // avoiding a tree that has to be rebuilt as thousands of strokes pan.
        model.canvas.accessibilityElementsHidden = whiteboard
        // The first size pass can follow the read on a fast local file.
        DispatchQueue.main.async { model.placeInitialViewport() }
    }
}

struct HandwritingEditor: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var model: HandwritingModel
    private let preferences: UserDefaults

    init(document: LibraryDocument, client: CoreClient, directory: URL, preferences: UserDefaults) {
        _model = State(initialValue: HandwritingModel(document: document, client: client, directory: directory, preferences: preferences))
        self.preferences = preferences
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if model.recoveredCopy {
                    Text("Edits saved in a conflicted copy").font(.caption).foregroundStyle(.secondary)
                }
                GeometryReader { geometry in
                    ZStack {
                        HandwritingCanvasSurface(model: model)
                            .allowsHitTesting(!model.closing)
                        if model.layout != nil {
                            WorksheetToolPalette(model: model, viewport: geometry.size,
                                                 placement: .handwriting, preferences: preferences, extraTools: [
                                .init(id: "pan", title: "Pan", symbol: "hand.raised", selected: model.navigating) {
                                    model.selectingImages = false
                                    model.navigating.toggle()
                                },
                                .init(id: "select-images", title: "Select images", symbol: "photo.on.rectangle",
                                      selected: model.selectingImages) {
                                    model.navigating = false
                                    model.selectingImages.toggle()
                                }
                            ])
                            .allowsHitTesting(!model.closing)
                        }
                        if model.loading { ProgressView("Opening handwriting…") }
                        else if model.layout == nil, let error = model.error {
                            ContentUnavailableView("Can't open handwriting", systemImage: "signature", description: Text(error))
                        }
                    }
                    .coordinateSpace(name: DrawingPalettePlacement.handwriting.coordinateSpace)
                }
            }
            .navigationTitle(model.document.displayName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close handwriting", systemImage: "xmark") {
                        Task { await model.save(.close, dismiss: { dismiss() }) }
                    }
                        .labelStyle(.iconOnly)
                        .disabled(model.closing || model.usingTool)
                }
                if model.layout != nil {
                    ToolbarItem(placement: .topBarTrailing) { optionsMenu }
                }
            }
        }
        .tint(Color("BrandAccent"))
        .interactiveDismissDisabled()
        .task { await model.load() }
        .onDisappear { model.closed() }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .background, model.layout != nil else { return }
            saveInBackground()
        }
        .alert("Couldn't save handwriting", isPresented: Binding(get: { model.layout != nil && model.error != nil },
                                                                 set: { if !$0 { model.error = nil } })) {
            Button("Retry") {
                Task { await Self.retryAfterSaveAlert(model: model, dismiss: { dismiss() }) }
            }
            if model.canCloseWithRecovery {
                Button("Close and keep draft") { dismiss() }
            }
            Button("Keep editing", role: .cancel) { model.keepEditingAfterSaveFailure() }
        } message: { Text(model.error ?? "") }
        .alert("Couldn't paste image", isPresented: Binding(get: { model.imageError != nil },
                                                           set: { if !$0 { model.imageError = nil } })) {
            Button("OK") { model.imageError = nil }
        } message: { Text(model.imageError ?? "") }
    }

    static func retryAfterSaveAlert(model: HandwritingModel, dismiss: () -> Void) async {
        guard let intent = model.failedSave else { return }
        await model.save(intent, retrying: true, dismiss: dismiss)
    }

    private func saveInBackground() {
        var token = UIBackgroundTaskIdentifier.invalid
        var work: Task<Void, Never>?
        func end() {
            guard token != .invalid else { return }
            let ending = token
            token = .invalid
            UIApplication.shared.endBackgroundTask(ending)
        }
        token = UIApplication.shared.beginBackgroundTask(withName: "Save handwriting") {
            work?.cancel()
            end()
        }
        work = Task {
            defer { end() }
            await model.save(.background)
        }
    }

    private var optionsMenu: some View {
        @Bindable var model = model
        return Menu {
            Button("Paste image", systemImage: "clipboard") { model.canvas.imageLayer?.paste() }
                .disabled(model.canvas.imageLayer?.canPaste != true)
            DrawingFingerToggle(enabled: $model.fingerDrawing)
            if model.layout == .continuous { DrawingPaperPicker(selection: $model.paper) }
        } label: {
            if #available(iOS 26.0, *) {
                DrawingOptionsIcon()
            } else {
                DrawingOptionsIcon().modifier(DrawingGlass())
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Handwriting options")
        .disabled(model.closing)
        .allowsHitTesting(!model.usingTool)
    }
}

/// Brings back ink whose document was deleted on another device before the
/// editor could save it. The draft on disk is then the only copy.
@MainActor enum HandwritingRecovery {
    private static var running: Task<Void, any Error>?

    static func restore(in directory: URL, client: CoreClient) async throws {
        if let running { return try await running.value }
        let work = Task {
            defer { running = nil }
            try await restoreDrafts(in: directory, client: client)
        }
        running = work
        try await work.value
    }

    private static func restoreDrafts(in directory: URL, client: CoreClient) async throws {
        let drafts = try await Task.detached(priority: .utility) {
            try DrawingDraftStore.existing(in: directory).filter { HandwritingArchive.isArchive(at: $0.url) }
        }.value
        guard !drafts.isEmpty else { return }
        // List the documents after the drafts, so a new file never looks deleted.
        let documents: [LibraryDocument] = try await client.call("list_documents", Empty())
        let known = Set(documents.map { DrawingDraftStore(directory: directory, moduleId: "handwriting:\($0.id)").url.lastPathComponent })
        let modules: [NoteModule] = try await client.call("modules", Empty())
        var failure: (any Error)?
        for draft in drafts where !known.contains(draft.url.lastPathComponent) {
            // One draft that can't be stored must not hold back the others.
            do { try await restore(draft, modules: modules, client: client) } catch { failure = error }
        }
        if let failure { throw failure }
    }

    private static func restore(_ draft: DrawingDraftStore, modules: [NoteModule], client: CoreClient) async throws {
        guard !deleting.contains(draft.url), !HandwritingModel.isEditing(draftAt: draft.url),
              let bytes = try await draft.load() else { return }
        let decoded = await Task.detached(priority: .utility) {
            try? HandwritingArchive.decodeRecovery(bytes, imageFiles: draft.imageFiles)
        }.value
        // Leave a draft this version can't read for one that can.
        guard let (archive, recovery) = decoded else { return }
        let name = recovery.name.isEmpty ? "Recovered handwriting.memink" : recovery.name
        let module = modules.first { $0.id == recovery.moduleId }?.id
        do {
            _ = try await archive.addDocument(named: name, in: module, client: client)
        } catch HandwritingArchive.Failure.tooLarge {
            // A draft can outgrow the file limit. Its ink and its photos each
            // fit, and both copies keep their places on the board.
            let ink = try await archive.withoutImages.addDocument(named: name, in: module, client: client)
            do {
                _ = try await archive.withoutInk.addDocument(named: "Images from \(name)", in: module, client: client)
            } catch {
                // The draft still holds everything, so the next try starts over.
                try? await client.write("delete_document", LibraryDocumentArgs(id: ink.id))
                throw error
            }
        }
        try await draft.remove(through: .max)
        await draft.removeUnusedImages()
    }

    private static var deleting: Set<URL> = []

    /// Deleting the file on this device also discards its unsaved ink, once
    /// the deletion has gone through.
    static func deletingDraft(of document: LibraryDocument, in directory: URL, _ delete: () async throws -> Void) async throws {
        let draft = DrawingDraftStore(directory: directory, moduleId: "handwriting:\(document.id)")
        deleting.insert(draft.url)
        defer { deleting.remove(draft.url) }
        try await delete()
        try await draft.remove(through: .max)
        await draft.removeUnusedImages()
    }
}
