import PencilKit

/// Document-space tiles keep the second render aligned with the native canvas
/// when it scrolls, zooms or recentres. Both sides use the same stored drawing.
struct HandwritingImageInkTile: Hashable, Sendable {
    let column: Int
    let row: Int
    let level: Int

    var scale: CGFloat { pow(2, CGFloat(level)) }
    var side: CGFloat { 512 / scale }
    var rect: CGRect { CGRect(x: CGFloat(column) * side, y: CGFloat(row) * side, width: side, height: side) }
    // Adjacent opaque tiles share a little ink and paper so fractional zoom
    // cannot expose a seam between their independently sampled edges.
    var renderRect: CGRect { rect.insetBy(dx: -1 / scale, dy: -1 / scale) }

    static func covering(_ rect: CGRect, level: Int) -> [Self] {
        guard !rect.isEmpty else { return [] }
        let side = Self(column: 0, row: 0, level: level).side
        let columns = Int(floor(rect.minX / side))..<Int(ceil(rect.maxX / side))
        let rows = Int(floor(rect.minY / side))..<Int(ceil(rect.maxY / side))
        return rows.flatMap { row in columns.map { Self(column: $0, row: row, level: level) } }
    }

    static func trueInk(_ drawing: PKDrawing, in rect: CGRect, scale: CGFloat) -> CGImage? {
        var bitmap: CGImage?
        UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
            bitmap = drawing.image(from: rect, scale: scale).cgImage
        }
        return bitmap
    }

    /// A covered pixel gets a replacement for the entire photo and ink stack.
    /// Painting another ink layer over adaptive ink would double marker alpha.
    static func cover(in tile: CGRect, photos: [CGRect], excluding liveInk: CGRect) -> [CGRect] {
        photos.flatMap { photo -> [CGRect] in
            let rect = tile.intersection(photo)
            guard !rect.isEmpty else { return [] }
            let hole = rect.intersection(liveInk)
            guard !hole.isEmpty else { return [rect] }
            return [
                CGRect(x: rect.minX, y: rect.minY, width: rect.width, height: hole.minY - rect.minY),
                CGRect(x: rect.minX, y: hole.maxY, width: rect.width, height: rect.maxY - hole.maxY),
                CGRect(x: rect.minX, y: hole.minY, width: hole.minX - rect.minX, height: hole.height),
                CGRect(x: hole.maxX, y: hole.minY, width: rect.maxX - hole.maxX, height: hole.height),
            ].filter { !$0.isEmpty }
        }
    }
}

@MainActor final class HandwritingImageInk {
    private typealias Tile = HandwritingImageInkTile
    private struct RenderRequest: Sendable {
        let tile: Tile
        let photos: [CGRect]
    }

    private struct VisibleTiles: Equatable {
        let tiles: Set<Tile>
        let photos: [UUID]
        let scale: CGFloat
        let level: Int
        let zooming: Bool
    }

    private enum Rendered: Sendable {
        case ink(CGImage)
        case empty
        // Geometry can change without changing the ink in this tile.
        case outsidePhotos([CGRect])
    }

    let content = UIView()
    private weak var canvas: DrawingCanvas?
    private var drawing: PKDrawing
    private var drawingOrigin: CGPoint
    private var origin: CGPoint
    private var photos: [DrawingImage] = []
    private var views: [Tile: HandwritingInkTileView] = [:]
    private var rendered: [Tile: Rendered] = [:]
    private var renderOrder: [Tile] = []
    private var worker: Task<[(Tile, Rendered)], Never>?
    private var requestID = 0
    private var level: Int?
    private var zoom: CGFloat = 0
    private var lastVisibleTiles: VisibleTiles?
    private var lastPaper: UIImage?
    private var liveInk = CGRect.null
    private var usingTool = false
    private var nativeSelection = false
    private static let maximumTiles = 48

    init(canvas: DrawingCanvas, origin: CGPoint) {
        self.canvas = canvas
        self.origin = origin
        drawingOrigin = origin
        drawing = canvas.drawing
        content.isUserInteractionEnabled = false
        content.accessibilityElementsHidden = true
        content.layer.anchorPoint = .zero
    }

    deinit { worker?.cancel() }

    func update(photos: [DrawingImage], origin: CGPoint) {
        let geometryChanged = self.photos != photos || self.origin != origin
        self.photos = photos
        self.origin = origin
        refresh(force: geometryChanged)
    }

    func replaceDrawing(_ drawing: PKDrawing, origin: CGPoint, dirty: CGRect? = nil) {
        self.drawing = drawing
        drawingOrigin = origin
        requestID += 1
        worker?.cancel()
        worker = nil
        let invalid = Set(renderOrder.filter { tile in dirty?.intersects(tile.renderRect) ?? true })
        evict(invalid)
        refresh()
    }

    func useNativeSelection(_ enabled: Bool) {
        guard nativeSelection != enabled else { return }
        nativeSelection = enabled
        refresh()
    }

    func beginTool() {
        usingTool = true
        liveInk = .null
        if let canvas, !(canvas.tool is PKInkingTool) {
            liveInk = .infinite
        }
        trackTool()
    }

    func trackTool() {
        guard usingTool, let canvas else { return }
        let gesture = canvas.drawingGestureRecognizer
        if !liveInk.isInfinite, gesture.state == .began || gesture.state == .changed || gesture.state == .ended {
            let position = gesture.location(in: canvas)
            let scale = max(canvas.zoomScale, 0.001)
            // Keep PencilKit's native wet stroke visible. The completed second
            // pass swaps in when PencilKit publishes its updated drawing.
            let point = CGPoint(x: origin.x + position.x / scale, y: origin.y + position.y / scale)
            let margin: CGFloat = 32
            liveInk = liveInk.union(CGRect(x: point.x - margin, y: point.y - margin, width: 2 * margin, height: 2 * margin))
        }
        for view in views.values { view.exclude(liveInk) }
    }

    func endTool(with drawing: PKDrawing?, origin: CGPoint) {
        guard usingTool else {
            if let drawing { replaceDrawing(drawing, origin: origin) }
            return
        }
        trackTool()
        let dirty = liveInk.isNull || liveInk.isInfinite ? nil : liveInk
        usingTool = false
        liveInk = .null
        if let drawing {
            replaceDrawing(drawing, origin: origin, dirty: dirty)
        } else {
            refresh()
        }
    }

    private func refresh(force: Bool = true) {
        guard let canvas, canvas.zoomScale > 0, !canvas.bounds.isEmpty else { return }
        let zoom = canvas.zoomScale
        if self.zoom != zoom {
            self.zoom = zoom
            content.transform = CGAffineTransform(scaleX: zoom, y: zoom)
        }
        let extent = DrawingCanvas.whiteboardExtent
        let size = canvas.handwritingWhiteboard ? CGSize(width: extent, height: extent) : canvas.documentSize
        if content.bounds.size != size { content.bounds.size = size }
        let visible = canvas.bounds.applying(CGAffineTransform(scaleX: 1 / zoom, y: 1 / zoom))
            .offsetBy(dx: origin.x, dy: origin.y)
        let visiblePhotos = photos.filter { $0.frame.intersects(visible) }
        guard !visiblePhotos.isEmpty, !nativeSelection else {
            content.isHidden = true
            lastVisibleTiles = nil
            return
        }
        let desiredLevel = min(2, max(-2, Int(floor(log2(zoom * max(1, canvas.traitCollection.displayScale))))))
        let level = canvas.isZooming ? (level ?? desiredLevel) : desiredLevel
        self.level = level
        let keys = canvas.isZooming ? Set(views.keys) :
            Set(visiblePhotos.flatMap { Tile.covering($0.frame.intersection(visible), level: level) })
        let paper = canvas.handwritingWhiteboard ? nil : canvas.paperPattern
        let viewport = VisibleTiles(tiles: keys, photos: visiblePhotos.map(\.id), scale: zoom,
                                    level: level, zooming: canvas.isZooming)
        if !force, lastVisibleTiles == viewport, lastPaper === paper { return }
        lastVisibleTiles = viewport
        lastPaper = paper
        // Keep available tiles at the preceding zoom scale while replacements
        // arrive. They are opaque over the photo clip, so ink is only drawn once.
        let retained = views.keys.filter { tile in
            tile.level != level && tile.rect.intersects(visible)
                && visiblePhotos.contains(where: { $0.frame.intersects(tile.rect) })
        }
        for tile in Array(views.keys) where !keys.contains(tile) && !retained.contains(tile) {
            views.removeValue(forKey: tile)?.removeFromSuperview()
        }

        let photoFrames = visiblePhotos.map(\.frame)
        var requests: [RenderRequest] = []
        for tile in keys {
            let regions = photoFrames.map { $0.intersection(tile.renderRect) }.filter { !$0.isEmpty }
            switch rendered[tile] {
            case .ink(let bitmap):
                display(tile, bitmap: bitmap, photos: visiblePhotos, zoom: zoom, paper: paper)
            case .empty:
                continue
            case .outsidePhotos(let previous) where previous == regions:
                continue
            default:
                requests.append(RenderRequest(tile: tile, photos: regions))
            }
        }
        if requests.isEmpty {
            for tile in retained { views.removeValue(forKey: tile)?.removeFromSuperview() }
        } else {
            for tile in retained {
                if case .ink(let bitmap) = rendered[tile] {
                    display(tile, bitmap: bitmap, photos: visiblePhotos, zoom: zoom, paper: paper)
                }
            }
        }
        content.isHidden = views.isEmpty
        if !content.isHidden, content.superview == nil { canvas.addSubview(content) }
        guard worker == nil, !requests.isEmpty, !liveInk.isInfinite, !canvas.isZooming else { return }
        requests.sort { hypot($0.tile.rect.midX - visible.midX, $0.tile.rect.midY - visible.midY)
            < hypot($1.tile.rect.midX - visible.midX, $1.tile.rect.midY - visible.midY) }
        let batch = Array(requests.prefix(4))
        let drawing = drawing
        let origin = drawingOrigin
        let id = requestID
        let worker = Task.detached(priority: .utility) {
            Self.render(batch, drawing: drawing, origin: origin)
        }
        self.worker = worker
        Task { [weak self] in
            let result = await worker.value
            guard let self, self.requestID == id else { return }
            self.worker = nil
            for (tile, ink) in result {
                self.rendered[tile] = ink
                self.renderOrder.removeAll { $0 == tile }
                self.renderOrder.append(tile)
            }
            let overflow = max(0, self.renderOrder.count - Self.maximumTiles)
            self.evict(Set(self.renderOrder.prefix(overflow)))
            self.refresh()
        }
    }

    private static nonisolated func render(_ requests: [RenderRequest], drawing: PKDrawing,
                                           origin: CGPoint) -> [(Tile, Rendered)] {
        let strokes = drawing.strokes.map { (stroke: $0, frame: $0.renderBounds.offsetBy(dx: origin.x, dy: origin.y)) }
        var rendered: [(Tile, Rendered)] = []
        for request in requests {
            if Task.isCancelled { break }
            let tile = request.tile
            let visibleStrokes = strokes.filter { $0.frame.intersects(tile.renderRect) }
            let result: Rendered
            if visibleStrokes.isEmpty {
                result = .empty
            } else if visibleStrokes.contains(where: { stroke in request.photos.contains(where: stroke.frame.intersects) }) {
                let local = tile.renderRect.offsetBy(dx: -origin.x, dy: -origin.y)
                let clippedDrawing = PKDrawing(strokes: visibleStrokes.map(\.stroke))
                result = Tile.trueInk(clippedDrawing, in: local, scale: tile.scale).map(Rendered.ink) ?? .empty
            } else {
                result = .outsidePhotos(request.photos)
            }
            rendered.append((tile, result))
        }
        return rendered
    }

    private func display(_ tile: Tile, bitmap: CGImage, photos: [DrawingImage], zoom: CGFloat, paper: UIImage?) {
        let view: HandwritingInkTileView
        if let existing = views[tile] {
            view = existing
        } else {
            view = HandwritingInkTileView(tile: tile, bitmap: bitmap)
            views[tile] = view
            if tile.level == level { content.addSubview(view) }
            else { content.insertSubview(view, at: 0) }
        }
        view.update(photos: photos, origin: origin, paper: paper, zoom: zoom)
        view.exclude(liveInk)
    }

    private func evict(_ tiles: Set<Tile>) {
        guard !tiles.isEmpty else { return }
        renderOrder.removeAll(where: tiles.contains)
        for tile in tiles {
            rendered.removeValue(forKey: tile)
            views.removeValue(forKey: tile)?.removeFromSuperview()
        }
    }

    #if DEBUG
    func covers(_ worldPoint: CGPoint) -> Bool {
        !content.isHidden && views.values.contains { $0.covers(worldPoint) }
    }
    #endif
}

@MainActor private final class HandwritingInkTileView: UIView {
    private let world: CGRect
    private let inkLayer = CALayer()
    private let paperView = UIView()
    private let clip = CAShapeLayer()
    private var photoLayers: [UUID: CALayer] = [:]
    private var photos: [DrawingImage] = []
    private var liveInk = CGRect.null
    private var paper: UIImage?
    private var paperOrigin = CGPoint.zero
    private var zoom: CGFloat = 0

    init(tile: HandwritingImageInkTile, bitmap: CGImage) {
        world = tile.renderRect
        super.init(frame: CGRect(origin: .zero, size: world.size))
        isUserInteractionEnabled = false
        clipsToBounds = true
        backgroundColor = .systemBackground
        clip.fillColor = UIColor.black.cgColor
        clip.frame = bounds
        layer.mask = clip
        addSubview(paperView)
        layer.addSublayer(inkLayer)
        inkLayer.frame = bounds
        inkLayer.contents = bitmap
    }

    required init?(coder: NSCoder) { fatalError("HandwritingInkTileView requires a tile") }

    func update(photos: [DrawingImage], origin: CGPoint, paper: UIImage?, zoom: CGFloat) {
        let local = world.offsetBy(dx: -origin.x, dy: -origin.y)
        if frame != local { frame = local }
        let overlaps = photos.filter { $0.frame.intersects(world) }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        if self.photos != overlaps {
            self.photos = overlaps
            let ids = Set(overlaps.map(\.id))
            for id in Array(photoLayers.keys) where !ids.contains(id) {
                photoLayers.removeValue(forKey: id)?.removeFromSuperlayer()
            }
            for photo in overlaps {
                let layer = photoLayers[photo.id] ?? CALayer()
                layer.contents = photo.bitmap
                layer.frame = photo.frame.offsetBy(dx: -world.minX, dy: -world.minY)
                self.layer.insertSublayer(layer, below: inkLayer)
                photoLayers[photo.id] = layer
            }
            updateClip()
        }
        if self.paper !== paper || self.zoom != zoom || paperOrigin != origin {
            self.paper = paper
            self.zoom = zoom
            paperOrigin = origin
            placePaper(relativeTo: local.origin)
        }
    }

    func exclude(_ rect: CGRect) {
        let rect = rect.intersection(world)
        guard liveInk != rect else { return }
        liveInk = rect
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        updateClip()
        CATransaction.commit()
    }

    private func updateClip() {
        let cover = HandwritingImageInkTile.cover(in: world, photos: photos.map(\.frame), excluding: liveInk)
        isHidden = cover.isEmpty
        if cover.contains(world) {
            layer.mask = nil
            return
        }
        let path = CGMutablePath()
        for area in cover {
            path.addRect(area.offsetBy(dx: -world.minX, dy: -world.minY))
        }
        if layer.mask == nil { layer.mask = clip }
        clip.path = path
    }

    #if DEBUG
    func covers(_ worldPoint: CGPoint) -> Bool {
        guard !isHidden, world.contains(worldPoint) else { return false }
        return layer.mask == nil || clip.path?.contains(CGPoint(x: worldPoint.x - world.minX, y: worldPoint.y - world.minY)) == true
    }
    #endif

    private func placePaper(relativeTo tileOrigin: CGPoint) {
        guard let paper, let bitmap = paper.cgImage else { paperView.isHidden = true; return }
        // Reuse the canvas's ruling and put its pattern on the same page grid.
        let pattern = UIImage(cgImage: bitmap, scale: paper.scale * zoom, orientation: .up)
        let side = pattern.size.width
        let x = floor(tileOrigin.x / side) * side - tileOrigin.x
        let y = floor(tileOrigin.y / side) * side - tileOrigin.y
        paperView.frame = CGRect(x: x, y: y, width: bounds.width - x, height: bounds.height - y)
        paperView.backgroundColor = UIColor(patternImage: pattern)
        paperView.isHidden = false
    }
}
