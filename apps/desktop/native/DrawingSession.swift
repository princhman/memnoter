import SwiftUI
import AppKit
import PencilKit

struct EditorRequest: Codable, Sendable {
    let moduleId: String
    let imageId: String
    let sourceId: String?
    let sourcePath: String?
    let draftPath: String
    let resultPath: String
    let maximumBytes: Int
    let preferencesScope: String
    var handwriting: HandwritingRequest? = nil

    // The existing Rust wire request and draft paths remain unchanged.
    var sessionRequest: DrawingSessionRequest {
        DrawingSessionRequest(owner: .note(moduleId: moduleId, imageId: imageId), sourceId: sourceId,
            sourcePath: sourcePath, draftPath: draftPath, resultPath: resultPath,
            maximumBytes: maximumBytes, preferencesScope: preferencesScope, handwriting: handwriting)
    }
}

/// A `.memink` document's ink, decoded by the web view. Pictures and the view
/// are in the ink's own (PencilKit) coordinates; the web view owns the file.
struct HandwritingRequest: Codable, Sendable {
    struct Picture: Codable, Sendable { let data: String; let x, y, width, height: Double }
    let nativeData: String
    let layout: String
    let paper: String
    let viewport: HandwritingView?
    let pictures: [Picture]
    var board: Bool { layout == "whiteboard" }
}

/// A board's view centre and zoom, or a page's top.
struct HandwritingView: Codable, Sendable { let x, y, zoom: Double }

struct LocalDraft: Codable, Sendable {
    let document: DrawingDocument
    let baseSourceId: String?
}

struct EditorResult: Codable {
    let status: String
    var sourcePath: String?
    var previewPath: String?
    var expectedSourceId: String?
    var asCopy = false
    var hasChanges = false
    var message: String?
    var nativeData: String?
    var portable: PortableInk?
    var paperStyle: DrawingPaperStyle?
    var viewport: HandwritingView?
}

// A host supplies paths and a revision; neither a note embed nor a window is
// required to load/checkpoint/publish a canvas. Answer persistence comes later.
struct DrawingSessionRequest: Sendable {
    let owner: DrawingOwner
    let sourceId: String?
    let sourcePath: String?
    let draftPath: String
    let resultPath: String
    let maximumBytes: Int
    let preferencesScope: String
    var handwriting: HandwritingRequest? = nil
}

actor DrawingStorage {
    let request: DrawingSessionRequest
    private var revision = -1
    private var discarded = false
    init(_ request: DrawingSessionRequest) { self.request = request }

    func load() throws -> (PKDrawing, Double, Double, String?, Bool, DrawingPaperStyle?) {
        let draftURL = URL(fileURLWithPath: request.draftPath)
        if FileManager.default.fileExists(atPath: draftURL.path) {
            let draft = try JSONDecoder().decode(LocalDraft.self, from: Data(contentsOf: draftURL))
            try draft.document.validate()
            return (try restore(draft.document), draft.document.width, draft.document.height, draft.baseSourceId, true, draft.document.paperStyle)
        }
        if let handwriting = request.handwriting {
            guard let data = Data(base64Encoded: handwriting.nativeData) else { throw CocoaError(.fileReadCorruptFile) }
            let drawing = data.isEmpty ? PKDrawing() : try PKDrawing(data: data)
            let bottom = handwriting.pictures.map { $0.y + $0.height }.max() ?? 0
            return (try restore(DrawingDocument(version: 1, nativeData: drawing.dataRepresentation(), width: 1024, height: 1440, geometry: nil)),
                    1024, max(1440, drawing.bounds.isEmpty ? 0 : drawing.bounds.maxY + 900, bottom + 900),
                    request.sourceId, false, DrawingPaperStyle(rawValue: handwriting.paper))
        }
        if let sourcePath = request.sourcePath {
            let document = try JSONDecoder().decode(DrawingDocument.self, from: Data(contentsOf: URL(fileURLWithPath: sourcePath)))
            try document.validate()
            return (try restore(document), document.width, document.height, request.sourceId, false, document.paperStyle)
        }
        guard request.sourceId == nil else { throw NSError(domain: "Drawing", code: 1, userInfo: [NSLocalizedDescriptionKey: "The drawing source has not downloaded yet. Close and try again after sync finishes."]) }
        return (PKDrawing(), 1024, 1440, nil, false, nil)
    }

    private func restore(_ document: DrawingDocument) throws -> PKDrawing {
        let drawing = try document.drawing()
        var strokes = drawing.strokes
        var repaired = false
        for (i, stroke) in strokes.enumerated() {
            guard stroke.mask == nil, stroke.path.count > 1, let point = stroke.path.first,
                  stroke.path.allSatisfy({ $0.location == point.location }) else { continue }
            let path = PKStrokePath(controlPoints: [point], creationDate: stroke.path.creationDate)
            strokes[i] = PKStroke(ink: stroke.ink, path: path, transform: stroke.transform, mask: nil, randomSeed: stroke.randomSeed)
            repaired = true
        }
        return repaired ? PKDrawing(strokes: strokes) : drawing
    }

    func checkpoint(_ drawing: PKDrawing, width: Double, height: Double, paperStyle: DrawingPaperStyle, base: String?, revision: Int) throws {
        guard !discarded, revision >= self.revision else { return }
        let document = DrawingDocument(version: 1, nativeData: drawing.dataRepresentation(), width: width, height: height, geometry: nil, paperStyle: paperStyle)
        try document.validate()
        let url = URL(fileURLWithPath: request.draftPath)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(LocalDraft(document: document, baseSourceId: base)).write(to: url, options: .atomic)
        self.revision = revision
    }

    func discard() throws {
        let url = URL(fileURLWithPath: request.draftPath)
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        discarded = true // Queued autosaves must not recreate an abandoned draft.
    }

    /// Real PencilKit data, so released iPads keep editing, plus its portable copy.
    func handwritingPublication(_ drawing: PKDrawing) throws -> (String, PortableInk?) {
        guard drawing.requiredContentVersion.rawValue <= PKContentVersion.version2.rawValue else {
            throw NSError(domain: "Drawing", code: 2, userInfo: [NSLocalizedDescriptionKey: "This ink requires a newer iPad version. Your Mac draft is safe."])
        }
        return (drawing.dataRepresentation().base64EncodedString(), PortableInk.exporting(drawing))
    }

    func publication(_ drawing: PKDrawing, width: Double, height: Double, paperStyle: DrawingPaperStyle) throws -> (String, String) {
        let document = DrawingDocument(version: 1, nativeData: drawing.dataRepresentation(), width: width, height: height, geometry: nil, portable: PortableInk.exporting(drawing), paperStyle: paperStyle)
        try document.validate()
        guard drawing.requiredContentVersion.rawValue <= PKContentVersion.version2.rawValue else {
            throw NSError(domain: "Drawing", code: 2, userInfo: [NSLocalizedDescriptionKey: "This ink requires a newer iPad version. Your Mac draft is safe."])
        }
        let source = try JSONEncoder().encode(document)
        guard source.count <= request.maximumBytes else { throw CocoaError(.fileWriteOutOfSpace) }
        let scale: CGFloat = 2
        let previewInk = try Self.cropPreviewInk(drawing, width: width, height: height, scale: scale)
        let rect = previewInk?.rect ?? CGRect(x: 0, y: 0, width: width, height: min(height, 240))
        let pixelSize = CGSize(width: max(1, ceil(rect.width * scale)), height: max(1, ceil(rect.height * scale)))
        // Retain retina resolution rather than silently reducing ink quality.
        // Bound allocation for the document format's very large page limits.
        guard pixelSize.width * pixelSize.height <= 64 * 1024 * 1024 else { throw CocoaError(.fileWriteOutOfSpace) }
        guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(pixelSize.width), pixelsHigh: Int(pixelSize.height), bitsPerSample: 8,
                                             samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let context = NSGraphicsContext(bitmapImageRep: bitmap) else { throw CocoaError(.fileWriteUnknown) }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        NSColor.white.setFill(); CGRect(origin: .zero, size: pixelSize).fill()
        NSAppearance(named: .aqua)!.performAsCurrentDrawingAppearance {
            // Rules and ink use the same top-down page coordinates.
            NSGraphicsContext.saveGraphicsState()
            let transform = NSAffineTransform()
            transform.scale(by: scale)
            transform.translateX(by: 0, yBy: rect.height)
            transform.scaleX(by: 1, yBy: -1)
            transform.concat()
            paperStyle.draw(in: rect, export: true)
            NSGraphicsContext.restoreGraphicsState()
            if let ink = previewInk?.image {
                let image = NSImage(cgImage: ink, size: rect.size)
                image.draw(in: CGRect(origin: .zero, size: pixelSize))
            }
        }
        NSGraphicsContext.restoreGraphicsState()
        guard let preview = bitmap.representation(using: .png, properties: [:]), preview.count <= request.maximumBytes else { throw CocoaError(.fileWriteOutOfSpace) }
        let folder = URL(fileURLWithPath: request.resultPath).deletingLastPathComponent()
        let sourceURL = folder.appendingPathComponent("source.json")
        let previewURL = folder.appendingPathComponent("preview.png")
        try source.write(to: sourceURL, options: .atomic)
        try preview.write(to: previewURL, options: .atomic)
        return (sourceURL.path, previewURL.path)
    }

    private static func cropPreviewInk(_ drawing: PKDrawing, width: CGFloat, height: CGFloat, scale: CGFloat)
        throws -> (rect: CGRect, image: CGImage)? {
        let bounds = drawing.bounds
        guard !bounds.isEmpty else { return nil }
        let margin: CGFloat = 24
        let top = floor(max(0, bounds.minY - margin) * scale) / scale
        let bottom = ceil(min(height, bounds.maxY + margin) * scale) / scale
        guard bottom > top else { return nil }
        let sample = CGRect(x: 0, y: top, width: width, height: bottom - top)
        guard ceil(sample.width * scale) * ceil(sample.height * scale) <= 64 * 1024 * 1024 else {
            throw CocoaError(.fileWriteOutOfSpace)
        }

        // PencilKit bounds can include fully masked strokes. Crop using only
        // the rendered ink, before laying down the paper and its ruling.
        var image: CGImage?
        NSAppearance(named: .aqua)!.performAsCurrentDrawingAppearance {
            image = drawing.image(from: sample, scale: scale).cgImage(forProposedRect: nil, context: nil, hints: nil)
        }
        guard let image,
              let alpha = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                                    bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
              let data = alpha.data else { throw CocoaError(.fileWriteUnknown) }
        alpha.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let pixels = data.assumingMemoryBound(to: UInt8.self)
        func hasInk(_ row: Int) -> Bool {
            let start = row * alpha.bytesPerRow
            return stride(from: start + 3, to: start + image.width * 4, by: 4).contains { pixels[$0] != 0 }
        }
        let rows = 0..<image.height
        guard let first = rows.first(where: hasInk), let last = rows.last(where: hasInk) else { return nil }
        let padding = Int(margin * scale)
        let firstRow = max(0, first - padding)
        let rowCount = min(image.height, last + 1 + padding) - firstRow
        guard let cropped = image.cropping(to: CGRect(x: 0, y: firstRow, width: image.width, height: rowCount)) else {
            throw CocoaError(.fileWriteUnknown)
        }
        return (CGRect(x: 0, y: top + CGFloat(firstRow) / scale, width: width, height: CGFloat(rowCount) / scale), cropped)
    }
}

@MainActor final class DrawingSession: NSObject, ObservableObject {
    let request: DrawingSessionRequest
    let storage: DrawingStorage
    let preferences: UserDefaults
    @Published var drawing = PKDrawing()
    @Published var revision = 0
    @Published var loaded = false
    @Published var saving = false
    @Published var usingTool = false {
        didSet { if !usingTool && closeRequested { closeRequested = false; close() } }
    }
    @Published var error: String?
    @Published var tool: InkTool = .pen {
        didSet {
            preferences.set(tool.rawValue, forKey: "tool")
            if tool.usesInk { lastPen = tool }
        }
    }
    private(set) var lastPen: InkTool = .pen
    @Published var eraserMode: EraserMode = .object {
        didSet { preferences.set(eraserMode.rawValue, forKey: "eraserMode") }
    }
    @Published var eraserSize = 24.0
    @Published var color: InkColor = .black { didSet { preferences.set(color.rawValue, forKey: "color") } }
    @Published var paperStyle: DrawingPaperStyle = .blank {
        didSet {
            guard loaded, paperStyle != oldValue else { return }
            changed()
        }
    }
    @Published var width: Double = 3 { didSet { preferences.set(width, forKey: "width") } }
    @Published var undoStack: [PKDrawing] = []
    @Published var redoStack: [PKDrawing] = []
    var paperWidth = 1024.0
    var paperHeight = 1440.0
    var baseSourceId: String?
    var hasChanges = false
    var finished = false
    var onFinish: (() -> Void)?
    var scrollTop = 0.0
    var handwriting: HandwritingRequest? { request.handwriting }
    /// A handwriting document's pictures, in paper coordinates.
    let pictures: [(image: NSImage, frame: CGRect)]
    /// What the canvas shows now, saved with a handwriting document.
    var currentView: (() -> HandwritingView?)?
    private var closeRequested = false
    private var pendingSave: Task<Void, Never>?
    var viewKey: String { request.owner.viewportKey }
    var requiresCopy: Bool { baseSourceId != request.sourceId }
    var ink: PKInk {
        switch tool {
        case .pencil: PKInk(.pencil, color: color.value)
        case .marker: PKInk(.marker, color: color.value)
        default: PKInk(.monoline, color: color.value)
        }
    }
    var strokeWidth: CGFloat { width * (tool == .marker ? 5 : 1) }

    convenience init(_ request: EditorRequest) { self.init(request.sessionRequest) }

    init(_ request: DrawingSessionRequest) {
        self.request = request; storage = DrawingStorage(request)
        pictures = (request.handwriting?.pictures ?? []).compactMap { picture in
            guard let data = Data(base64Encoded: picture.data), let image = NSImage(data: data) else { return nil }
            return (image, CGRect(x: picture.x, y: picture.y, width: picture.width, height: picture.height))
        }
        preferences = UserDefaults(suiteName: "com.memnoter.mac.drawing.\(request.preferencesScope)")!
        super.init()
        tool = InkTool(rawValue: preferences.string(forKey: "tool") ?? "") ?? .pen
        if tool.usesInk { lastPen = tool }
        eraserMode = EraserMode(rawValue: preferences.string(forKey: "eraserMode") ?? "") ?? .object
        color = InkColor(rawValue: preferences.string(forKey: "color") ?? "") ?? .black
        paperStyle = DrawingPaperStyle(rawValue: preferences.string(forKey: "drawing.paper") ?? "") ?? .blank
        let savedWidth = preferences.object(forKey: "width") as? Double ?? 3
        width = savedWidth.isFinite ? max(1, min(10, savedWidth)) : 3
        scrollTop = max(0, preferences.double(forKey: viewKey))
        if let handwriting = request.handwriting { scrollTop = handwriting.board ? 0 : handwriting.viewport?.y ?? 0 }
        if !scrollTop.isFinite || scrollTop > 1_000_000 { scrollTop = 0 }
    }
    func load() async {
        do {
            let result = try await storage.load()
            drawing = result.0; paperWidth = result.1; paperHeight = max(result.2, scrollTop + 1440)
            baseSourceId = result.3; hasChanges = result.4
            if let style = result.5 { paperStyle = style }
            revision += 1 // Invalidate the surface's initial empty snapshot after loading.
            loaded = true
        } catch { self.error = error.localizedDescription }
    }
    func commit(_ drawing: PKDrawing) {
        guard drawing != self.drawing else { return }
        undoStack.append(self.drawing); if undoStack.count > 50 { undoStack.removeFirst() }
        redoStack.removeAll(); self.drawing = drawing; changed()
    }
    func undo() {
        guard !usingTool, !saving else { return }
        guard let previous = undoStack.popLast() else { return }
        redoStack.append(drawing); drawing = previous; changed()
    }
    func redo() {
        guard !usingTool, !saving else { return }
        guard let next = redoStack.popLast() else { return }
        undoStack.append(drawing); drawing = next; changed()
    }
    private func changed() {
        revision += 1; hasChanges = true; pendingSave?.cancel()
        pendingSave = Task {
            do { try await Task.sleep(for: .milliseconds(700)); try await flush() }
            catch is CancellationError { }
            catch { self.error = error.localizedDescription }
        }
    }
    func flush() async throws {
        preferences.set(scrollTop, forKey: viewKey)
        if hasChanges { try await storage.checkpoint(drawing, width: paperWidth, height: paperHeight, paperStyle: paperStyle, base: baseSourceId, revision: revision) }
    }
    func done(copy: Bool = false) {
        guard loaded, !saving, !usingTool else { return }
        saving = true; pendingSave?.cancel()
        Task {
            do {
                try await flush()
                let makingCopy = copy && (request.sourceId != nil || requiresCopy)
                if !hasChanges && !makingCopy { finish(EditorResult(status: request.sourceId == nil ? "empty" : "unchanged")); return }
                if handwriting != nil {
                    let ink = try await storage.handwritingPublication(drawing)
                    finish(EditorResult(status: "save", expectedSourceId: baseSourceId, asCopy: makingCopy, hasChanges: true,
                                        nativeData: ink.0, portable: ink.1, paperStyle: paperStyle))
                    return
                }
                let files = try await storage.publication(drawing, width: paperWidth, height: paperHeight, paperStyle: paperStyle)
                finish(EditorResult(status: "save", sourcePath: files.0, previewPath: files.1, expectedSourceId: baseSourceId, asCopy: makingCopy, hasChanges: true))
            } catch { saving = false; self.error = error.localizedDescription }
        }
    }
    func discardLocalChanges() {
        guard loaded, !saving, !usingTool, !finished else { return }
        saving = true; pendingSave?.cancel()
        Task {
            do {
                try await storage.discard()
                hasChanges = false
                finish(EditorResult(status: "discarded"))
            } catch { saving = false; self.error = error.localizedDescription }
        }
    }

    func close() {
        if usingTool { closeRequested = true; return }
        // A document saves when it closes, as it does everywhere else.
        if handwriting != nil { done(copy: requiresCopy); return }
        guard !saving, !finished else { return }
        saving = true; pendingSave?.cancel()
        Task {
            do { try await flush(); finish(EditorResult(status: "cancel", hasChanges: hasChanges)) }
            catch { saving = false; self.error = error.localizedDescription }
        }
    }
    private func finish(_ result: EditorResult) {
        guard !finished else { return }
        var result = result
        if handwriting != nil { result.viewport = currentView?() }
        do {
            try JSONEncoder().encode(result).write(to: URL(fileURLWithPath: request.resultPath), options: .atomic)
            finished = true
            onFinish?()
        } catch { saving = false; self.error = error.localizedDescription }
    }
}
