import PencilKit
import Observation

struct DrawingToolPreferences {
    let defaults: UserDefaults
    let namespace: String

    var tool: DrawingTool {
        get { defaults.string(forKey: "\(namespace).tool").flatMap(DrawingTool.init(rawValue:)) ?? .pen }
        nonmutating set { defaults.set(newValue.rawValue, forKey: "\(namespace).tool") }
    }

    var ink: DrawingInk {
        get { defaults.string(forKey: "\(namespace).ink").flatMap(DrawingInk.init(rawValue:)) ?? .black }
        nonmutating set { defaults.set(newValue.rawValue, forKey: "\(namespace).ink") }
    }

    var inkWidth: CGFloat {
        get { width("width", in: Self.inkWidthRange, fallback: 3) }
        nonmutating set { defaults.set(Double(newValue), forKey: "\(namespace).width") }
    }

    var eraserWidth: CGFloat {
        get { width("eraserWidth", in: Self.eraserWidthRange, fallback: 20) }
        nonmutating set { defaults.set(Double(newValue), forKey: "\(namespace).eraserWidth") }
    }

    private func width(_ name: String, in range: ClosedRange<CGFloat>, fallback: CGFloat) -> CGFloat {
        guard let value = defaults.object(forKey: "\(namespace).\(name)") as? Double, value.isFinite else { return fallback }
        return min(range.upperBound, max(range.lowerBound, CGFloat(value)))
    }

    static let inkWidthRange: ClosedRange<CGFloat> = 1...10
    static let eraserWidthRange: ClosedRange<CGFloat> = 4...80
}

@MainActor @Observable final class DrawingToolState {
    private let preferences: DrawingToolPreferences
    @ObservationIgnored private weak var canvas: DrawingCanvas?
    private(set) var previousTool: DrawingTool = .pen
    private(set) var lastPen: DrawingTool = .pen
    private(set) var lastEraser: DrawingTool = .eraser

    var tool: DrawingTool {
        didSet {
            if tool != oldValue { previousTool = oldValue }
            rememberVariant()
            preferences.tool = tool
            updateCanvas()
        }
    }
    var ink: DrawingInk { didSet { preferences.ink = ink; updateCanvas() } }
    var inkWidth: CGFloat { didSet { preferences.inkWidth = inkWidth; updateCanvas() } }
    var eraserWidth: CGFloat { didSet { preferences.eraserWidth = eraserWidth; updateCanvas() } }
    var activeWidth: CGFloat {
        get { tool == .eraser ? eraserWidth : inkWidth }
        set { if tool == .eraser { eraserWidth = newValue } else { inkWidth = newValue } }
    }
    var activeWidthRange: ClosedRange<CGFloat> {
        tool == .eraser ? DrawingToolPreferences.eraserWidthRange : DrawingToolPreferences.inkWidthRange
    }

    init(defaults: UserDefaults, namespace: String) {
        let preferences = DrawingToolPreferences(defaults: defaults, namespace: namespace)
        self.preferences = preferences
        tool = preferences.tool
        ink = preferences.ink
        inkWidth = preferences.inkWidth
        eraserWidth = preferences.eraserWidth
        rememberVariant()
    }

    private func rememberVariant() {
        if tool.usesInk { lastPen = tool }
        if tool == .eraser || tool == .objectEraser { lastEraser = tool }
    }

    func attach(to canvas: DrawingCanvas) {
        self.canvas = canvas
        updateCanvas()
    }

    func updateCanvas() {
        canvas?.tool = tool.pencilKitTool(ink: ink, inkWidth: inkWidth, eraserWidth: eraserWidth)
    }
}

@MainActor final class DrawingInputShortcuts: NSObject, UIGestureRecognizerDelegate, UIPencilInteractionDelegate {
    private let canUse: () -> Bool
    private let undo: () -> Void
    private let redo: () -> Void
    private let pencilAction: (UIPencilPreferredAction) -> Void
    private let undoTap = UITapGestureRecognizer()
    private let redoTap = UITapGestureRecognizer()

    init(canvas: DrawingCanvas, waitForNavigation: Bool = false, canUse: @escaping () -> Bool,
         undo: @escaping () -> Void, redo: @escaping () -> Void, pencilAction: @escaping (UIPencilPreferredAction) -> Void) {
        self.canUse = canUse
        self.undo = undo
        self.redo = redo
        self.pencilAction = pencilAction
        super.init()

        let pencil = UIPencilInteraction()
        pencil.delegate = self
        canvas.addInteraction(pencil)
        undoTap.addTarget(self, action: #selector(undoTapped))
        undoTap.numberOfTouchesRequired = 2
        redoTap.addTarget(self, action: #selector(redoTapped))
        redoTap.numberOfTouchesRequired = 3
        for tap in [undoTap, redoTap] {
            tap.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
            canvas.addGestureRecognizer(tap)
            if waitForNavigation {
                tap.delegate = self
                tap.require(toFail: canvas.panGestureRecognizer)
                if let pinch = canvas.pinchGestureRecognizer { tap.require(toFail: pinch) }
            }
        }
        undoTap.require(toFail: redoTap)
    }

    func setHistoryTapsEnabled(_ enabled: Bool) {
        undoTap.isEnabled = enabled
        redoTap.isEnabled = enabled
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        canUse()
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool { canUse() }

    @objc private func undoTapped() { if canUse() { undo() } }
    @objc private func redoTapped() { if canUse() { redo() } }

    func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
        if canUse() { pencilAction(UIPencilInteraction.preferredTapAction) }
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        if canUse() { pencilAction(UIPencilInteraction.preferredTapAction) }
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        if squeeze.phase == .ended, canUse() { pencilAction(UIPencilInteraction.preferredSqueezeAction) }
    }
}

// PKDrawing is Sendable. Copy its value on the main actor, then encode and
// render that fixed revision away from the canvas/input thread.
struct DrawingSnapshot: Sendable {
    let drawing: PKDrawing
    let size: CGSize
    var paperStyle = "blank"

    func document(includeGeometry: Bool) throws -> DrawingDocument {
        let document = DrawingDocument(version: 1, nativeData: drawing.dataRepresentation(), width: size.width, height: size.height,
                                       geometry: includeGeometry ? try JSONEncoder().encode(DrawingStrokeExport(drawing: drawing, page: size)) : nil,
                                       portable: includeGeometry ? PortableInk.exporting(drawing) : nil,
                                       paperStyle: DrawingPaperStyle(rawValue: paperStyle) ?? .blank)
        try document.validate()
        return document
    }

    func preview() throws -> (bytes: Data, pixelSize: CGSize) {
        let bounds = drawing.bounds
        let rect = bounds.isNull || bounds.isEmpty ? CGRect(x: 0, y: 0, width: 640, height: 240) : bounds.insetBy(dx: -24, dy: -24)
        guard let image = previewImage(in: rect, maxPixels: 2048),
              let bytes = image.pngData(), let bitmap = image.cgImage else { throw CocoaError(.fileWriteUnknown) }
        return (bytes, CGSize(width: bitmap.width, height: bitmap.height))
    }

    func preview(in rect: CGRect, maxPixels: CGFloat, images: [DrawingImage] = [], imageOffset: CGPoint = .zero) -> Data? {
        // Give a small glyph the full pixel budget. Use nextDown because the
        // renderer rounds up its pixel dimensions after scaling.
        previewImage(in: rect, maxPixels: maxPixels.nextDown, forFiles: true, images: images, imageOffset: imageOffset)?.pngData()
    }

    private func previewImage(in rect: CGRect, maxPixels: CGFloat, forFiles: Bool = false,
                              images: [DrawingImage] = [], imageOffset: CGPoint = .zero) -> UIImage? {
        guard rect.width.isFinite, rect.height.isFinite else { return nil }
        let fitScale = maxPixels / max(rect.width, rect.height)
        let scale = forFiles ? fitScale : min(2, fitScale)
        var image: UIImage!
        UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
            let ink = drawing.image(from: rect, scale: scale)
            let format = UIGraphicsImageRendererFormat(); format.scale = scale; format.opaque = true
            image = UIGraphicsImageRenderer(size: rect.size, format: format).image { context in
                UIColor.white.setFill(); context.fill(CGRect(origin: .zero, size: rect.size))
                drawPaper(in: rect)
                for image in images { image.draw(in: rect, offset: imageOffset, scale: scale) }
                let frame = CGRect(origin: .zero, size: rect.size)
                if forFiles && scale > 2 {
                    // Very fine ink can disappear when Files downsamples a tight
                    // crop to 28 pt. Fill neighbouring pixels with the same ink.
                    for y in -2...2 {
                        for x in -2...2 where x * x + y * y <= 5 {
                            ink.draw(in: frame.offsetBy(dx: CGFloat(x) / scale, dy: CGFloat(y) / scale))
                        }
                    }
                } else {
                    ink.draw(in: frame)
                }
            }
        }
        return image
    }

    /// The same ruling the canvas shows (every 28 pt in page coordinates), so the image matches what was drawn on.
    private func drawPaper(in rect: CGRect) {
        guard paperStyle == "lined" || paperStyle == "grid" else { return }
        let spacing: CGFloat = 28
        // The editor turns the white page transparent before showing it, which erases
        // hairlines; a 1 pt mid-gray rule stays visible in light and dark mode.
        let path = UIBezierPath(); path.lineWidth = 1
        var y = (rect.minY / spacing).rounded(.up) * spacing
        while y <= rect.maxY { path.move(to: CGPoint(x: 0, y: y - rect.minY)); path.addLine(to: CGPoint(x: rect.width, y: y - rect.minY)); y += spacing }
        if paperStyle == "grid" {
            var x = (rect.minX / spacing).rounded(.up) * spacing
            while x <= rect.maxX { path.move(to: CGPoint(x: x - rect.minX, y: 0)); path.addLine(to: CGPoint(x: x - rect.minX, y: rect.height)); x += spacing }
        }
        UIColor(white: 0.6, alpha: 1).setStroke()
        path.stroke()
    }
}

struct DrawingLocalDraft: Codable, Sendable {
    let document: DrawingDocument
    let baseSourceId: String?
}

struct DrawingViewState: Codable {
    let top: Double
    let height: Double

    var isValid: Bool {
        top.isFinite && height.isFinite && top >= 0 && height > top && height <= 1_000_000
    }
}

struct DrawingRequest: Identifiable {
    let id = UUID()
    let module: NoteModule
    let imageId: String
    let sourceId: String?
    var importPrototype = false
    var isNew = false
    // Answer canvases never publish through the note editor bridge. The native
    // worksheet host must provide the complete pinned answer identity.
    var answer: DrawingAnswerOwner? = nil
    var answerLabel: String? = nil

    var storageId: String {
        guard let answer else { return "\(module.id)/\(imageId)" }
        let components = [module.id, answer.attemptId, answer.revisionId, answer.leafPartId, imageId]
        return "worksheet:" + components.map { Data($0.utf8).base64EncodedString() }.joined(separator: ".")
    }
}

struct DrawingAnswerOwner: Sendable {
    let attemptId: String
    let revisionId: String
    let leafPartId: String

    // Match the Rust/shared-ui answer key, including JSON escaping of IDs.
    var key: String {
        get throws {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.withoutEscapingSlashes]
            return String(decoding: try encoder.encode([attemptId, revisionId, leafPartId]), as: UTF8.self)
        }
    }
}

struct DrawingAnswerSaveArgs: Encodable, Sendable {
    let moduleId, attemptId, revisionId, leafPartId, canvasId: String
    let sourceId, previewId: String
    let expectedSourceId: String?
    let width, height: Double
    let asCopy: Bool
}

// Decode only the ownership/reference receipt; text remains owned by the shared
// answer document editor and must never be rewritten by the native ink surface.
struct DrawingAnswerBank: Decodable, Sendable {
    struct Ink: Decodable, Sendable { let sourceId, previewId: String }
    struct Canvas: Decodable, Sendable { let revision: Ink?; let copies: [Ink] }
    struct Answer: Decodable, Sendable { let canvases: [String: Canvas] }
    let answers: [String: Answer]
}
struct DrawingAnswerReceipt: Decodable, Sendable { let bank: DrawingAnswerBank }

struct DrawingOpenEvent: Decodable, Equatable {
    let moduleId: String
    let imageId: String
    let sourceId: String?
}

struct DrawingFileArgs: Encodable, Sendable { let moduleId: String; let fileId: String }
struct DrawingFileContents: Decodable, Sendable { let bytes: [UInt8] }

enum DrawingFailure: LocalizedError {
    case unavailable, changed, inputChanged, tooLarge
    var errorDescription: String? {
        switch self {
        case .unavailable: "The drawing source is unavailable or still downloading. Your saved drawing has not been replaced. Try again after sync finishes."
        case .changed: "This drawing changed elsewhere. Save a copy to keep both versions."
        case .inputChanged: "The last stroke was updated while saving. Your draft is safe; tap Done again to save the final version."
        case .tooLarge: "This drawing exceeds the size that can be saved and synced. Your local draft is safe. Export the strokes to keep a separate copy."
        }
    }
}

// Wire shape shared with the desktop DrawingResult. Optional assets are present
// only for a save; ownership always travels separately in the bridge request.
struct WorksheetDrawingResult: Encodable {
    let status: String
    var source: SavedFile? = nil
    var preview: SavedFile? = nil
    var width: Double? = nil
    var height: Double? = nil
    var expectedSourceId: String? = nil
    var asCopy = false
    var hasChanges = false

    func json() throws -> String {
        String(decoding: try JSONEncoder().encode(self), as: UTF8.self)
    }
}
