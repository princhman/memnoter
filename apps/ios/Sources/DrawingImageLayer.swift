import PencilKit
import UniformTypeIdentifiers

private final class ImageSelectionOutline: UIView {
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        super.point(inside: point, with: event) || CGRect(x: bounds.maxX - 22, y: bounds.maxY - 22,
                                                         width: 44, height: 44).contains(point)
    }
}

/// Images use scroll content coordinates. Whiteboard positions are stored in
/// world coordinates and adjusted only when the PencilKit workspace recentres.
@MainActor
final class DrawingImageLayer: NSObject, UIGestureRecognizerDelegate, @preconcurrency UIEditMenuInteractionDelegate {
    // The file model checks its current revision and calls the commit in the
    // same main-actor turn. A changed revision retries with a fresh candidate.
    typealias ValidatePaste = @MainActor ([DrawingImage], @MainActor () -> Void) async throws -> Bool

    let content = UIView()
    private let outline = ImageSelectionOutline()
    private let handle = UIView()
    let removeButton = UIButton(type: .system)
    private weak var canvas: DrawingCanvas?
    private weak var history: UndoManager?
    private let changed: () -> Void
    private let reportError: (Error) -> Void
    private let validatePaste: ValidatePaste
    var canEdit: () -> Bool = { true }
    var acceptsLongPress: () -> Bool = { true }
    var didPaste: () -> Void = {}
    private var menu: UIEditMenuInteraction!
    private var tap: UITapGestureRecognizer!
    private var pan: UIPanGestureRecognizer!
    private var hold: UILongPressGestureRecognizer!
    private var rightClick: UITapGestureRecognizer!
    private var views: [UUID: UIImageView] = [:]
    private lazy var cache = DrawingImageCache { [weak self] id, image in self?.show(image, for: id) }
    private var loadedBounds = CGRect.null
    private var loadedZoom: CGFloat = 0
    private var zoom: CGFloat = 0
    private var selection: UUID?
    private struct ImageDrag {
        let index: Int
        let original: CGRect
        let start: CGPoint
        let resizing: Bool
        var displayed: CGRect
    }
    private var drag: ImageDrag?
    private var importing: Task<Void, Never>?
    private(set) var images: [DrawingImage] = []
    var origin = CGPoint.zero {
        didSet { if origin != oldValue { layoutImages() } }
    }
    var pageWidth: CGFloat?
    var isSelecting = false {
        didSet {
            if !isSelecting { select(nil) }
            tap.isEnabled = isSelecting
            pan.isEnabled = isSelecting
        }
    }

    init(canvas: DrawingCanvas, history: UndoManager, validatePaste: @escaping ValidatePaste,
         changed: @escaping () -> Void, reportError: @escaping (Error) -> Void) {
        self.canvas = canvas
        self.history = history
        self.validatePaste = validatePaste
        self.changed = changed
        self.reportError = reportError
        super.init()
        content.isUserInteractionEnabled = false
        content.layer.anchorPoint = .zero
        outline.layer.borderWidth = 2
        outline.layer.borderColor = UIColor(named: "BrandAccent")?.cgColor ?? UIColor.systemBlue.cgColor
        handle.backgroundColor = UIColor(named: "BrandAccent") ?? .systemBlue
        handle.layer.cornerRadius = 6
        handle.layer.borderColor = UIColor.white.cgColor
        handle.layer.borderWidth = 2
        outline.addSubview(handle)
        removeButton.setImage(UIImage(systemName: "trash"), for: .normal)
        removeButton.accessibilityLabel = "Delete image"
        removeButton.backgroundColor = .secondarySystemBackground
        removeButton.layer.cornerRadius = 22
        removeButton.addTarget(self, action: #selector(removeSelected), for: .touchUpInside)
        outline.isHidden = true
        removeButton.isHidden = true

        tap = UITapGestureRecognizer(target: self, action: #selector(selectImage(_:)))
        pan = UIPanGestureRecognizer(target: self, action: #selector(dragImage(_:)))
        pan.maximumNumberOfTouches = 1
        hold = UILongPressGestureRecognizer(target: self, action: #selector(showMenu(_:)))
        hold.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        rightClick = UITapGestureRecognizer(target: self, action: #selector(showMenu(_:)))
        rightClick.buttonMaskRequired = .secondary
        rightClick.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
        for gesture in [tap!, hold!, rightClick!] {
            gesture.delegate = self
            canvas.addGestureRecognizer(gesture)
        }
        pan.delegate = self
        outline.addGestureRecognizer(pan)
        tap.isEnabled = false
        pan.isEnabled = false
        canvas.panGestureRecognizer.require(toFail: pan)
        menu = UIEditMenuInteraction(delegate: self)
        canvas.addInteraction(menu)
    }

    func keepControlsInFront() {
        guard let canvas else { return }
        if outline.superview == nil {
            canvas.addSubview(outline)
            canvas.addSubview(removeButton)
        }
        if selection != nil, !canvas.subviews.suffix(2).elementsEqual([outline, removeButton]) {
            canvas.bringSubviewToFront(outline)
            canvas.bringSubviewToFront(removeButton)
        }
        // Match the scroll workspace so the compositor can see images when
        // the viewport is far from the canvas's local origin.
        let extent = DrawingCanvas.whiteboardExtent
        let size = canvas.handwritingWhiteboard ? CGSize(width: extent, height: extent) : canvas.documentSize
        if content.bounds.size != size { content.bounds.size = size }
        defer { loadVisibleImages() }
        let scale = canvas.zoomScale
        guard zoom != scale else { return }
        zoom = scale
        content.transform = CGAffineTransform(scaleX: scale, y: scale)
        layoutSelection()
    }

    private func show(_ image: UIImage?, for id: UUID) {
        views[id]?.image = image
        // Hold the image's place until its first copy is ready.
        views[id]?.backgroundColor = image == nil ? .tertiarySystemFill : nil
    }

    private func loadVisibleImages(force: Bool = false) {
        guard let canvas, zoom > 0, !canvas.bounds.isEmpty, force || !images.isEmpty else { return }
        let bounds = canvas.bounds
        // Scrolling calls this on every frame. Wait for a meaningful move.
        let step = min(bounds.width, bounds.height) / 16
        guard force || bounds.size != loadedBounds.size || abs(zoom / loadedZoom - 1) > 0.05
                || abs(bounds.minX - loadedBounds.minX) > step || abs(bounds.minY - loadedBounds.minY) > step else { return }
        loadedBounds = bounds
        loadedZoom = zoom
        let displayScale = max(1, canvas.traitCollection.displayScale)
        cache.update(images.map { image in
            let frame = localFrame(image).applying(CGAffineTransform(scaleX: zoom, y: zoom))
            let dx = max(0, frame.minX - bounds.maxX, bounds.minX - frame.maxX) / bounds.width
            let dy = max(0, frame.minY - bounds.maxY, bounds.minY - frame.maxY) / bounds.height
            return .init(image: image, pixels: max(frame.width, frame.height) * displayScale, distance: max(dx, dy))
        })
    }

    func restore(_ images: [DrawingImage]) {
        setImages(images, selection: nil)
    }

    private func setImages(_ images: [DrawingImage], selection: UUID?) {
        self.images = images
        let ids = Set(images.map(\.id))
        for id in Array(views.keys) where !ids.contains(id) {
            views.removeValue(forKey: id)?.removeFromSuperview()
        }
        for image in images {
            let view = views[image.id] ?? UIImageView()
            if views.updateValue(view, forKey: image.id) == nil { show(cache.image(for: image.id), for: image.id) }
            content.addSubview(view)
        }
        select(isSelecting ? selection : nil)
        layoutImages()
    }

    private func layoutImages() {
        for image in images { views[image.id]?.frame = localFrame(image) }
        layoutSelection()
        loadVisibleImages(force: true)
    }

    private func localFrame(_ image: DrawingImage) -> CGRect {
        image.frame.offsetBy(dx: -origin.x, dy: -origin.y)
    }

    private func layoutSelection(frame: CGRect? = nil) {
        guard let selected = images.first(where: { $0.id == selection }), zoom > 0 else { return }
        let rect = (frame ?? localFrame(selected)).applying(CGAffineTransform(scaleX: zoom, y: zoom))
        outline.frame = rect
        handle.frame = CGRect(x: rect.width - 7, y: rect.height - 7, width: 14, height: 14)
        removeButton.frame = CGRect(x: rect.maxX - 44, y: rect.minY - 44, width: 44, height: 44)
    }

    private func select(_ id: UUID?) {
        selection = id
        outline.isHidden = id == nil
        removeButton.isHidden = id == nil
        if id != nil { keepControlsInFront() }
        layoutSelection()
    }

    private func worldPoint(_ contentPoint: CGPoint) -> CGPoint {
        let scale = max(canvas?.zoomScale ?? 1, 0.001)
        return CGPoint(x: contentPoint.x / scale + origin.x, y: contentPoint.y / scale + origin.y)
    }

    private func replaceImages(_ replacement: [DrawingImage], selecting id: UUID?) {
        guard let history else { return }
        let previous = images
        let previousSelection = selection
        let startsGroup = !history.isUndoing && !history.isRedoing
        if startsGroup { history.beginUndoGrouping() }
        registerUndo(previous, selection: previousSelection)
        if startsGroup { history.endUndoGrouping() }
        setImages(replacement, selection: id)
        changed()
    }

    private func registerUndo(_ previous: [DrawingImage], selection: UUID?) {
        history?.registerUndo(withTarget: self) { target in
            MainActor.assumeIsolated { target.replaceImages(previous, selecting: selection) }
        }
    }

    @objc func removeSelected() {
        guard canDelete, let selection else { return }
        replaceImages(images.filter { $0.id != selection }, selecting: nil)
    }

    var isDragging: Bool { drag != nil }
    var isImporting: Bool { importing != nil }
    var canDelete: Bool { selection != nil && canEdit() && !isDragging }
    var canPaste: Bool { canEdit() && !isDragging && importing == nil && UIPasteboard.general.hasImages }
    var canSelectVisibleImage: Bool { isSelecting && canEdit() && images.contains(where: isVisible) }

    func selectNextImage() -> Bool {
        guard isSelecting, canEdit() else { return false }
        let visible = images.filter(isVisible)
        guard !visible.isEmpty else { return false }
        let next = visible.firstIndex { $0.id == selection }.map { ($0 + 1) % visible.count } ?? 0
        select(visible[next].id)
        return true
    }

    private func isVisible(_ image: DrawingImage) -> Bool {
        guard let canvas, zoom > 0 else { return false }
        let frame = localFrame(image).applying(CGAffineTransform(scaleX: zoom, y: zoom))
        return frame.intersects(canvas.bounds)
    }

    func selectedFrame(in surface: UIView) -> CGRect? {
        guard selection != nil, let canvas else { return nil }
        let frame = outline.frame.intersection(canvas.bounds)
        return frame.isEmpty || frame.isNull ? nil : canvas.convert(frame, to: surface)
    }

    func selectionActions() -> [UIAccessibilityCustomAction] {
        [
            UIAccessibilityCustomAction(name: "Move left") { [weak self] _ in self?.adjustSelection(dx: -24) ?? false },
            UIAccessibilityCustomAction(name: "Move right") { [weak self] _ in self?.adjustSelection(dx: 24) ?? false },
            UIAccessibilityCustomAction(name: "Move up") { [weak self] _ in self?.adjustSelection(dy: -24) ?? false },
            UIAccessibilityCustomAction(name: "Move down") { [weak self] _ in self?.adjustSelection(dy: 24) ?? false },
            UIAccessibilityCustomAction(name: "Enlarge image") { [weak self] _ in self?.adjustSelection(scale: 1.1) ?? false },
            UIAccessibilityCustomAction(name: "Shrink image") { [weak self] _ in self?.adjustSelection(scale: 0.9) ?? false },
            UIAccessibilityCustomAction(name: "Delete image") { [weak self] _ in
                guard let self, canDelete else { return false }
                removeSelected()
                return true
            },
        ]
    }

    private func adjustSelection(dx: CGFloat = 0, dy: CGFloat = 0, scale: CGFloat = 1) -> Bool {
        guard canDelete, zoom > 0, let index = images.firstIndex(where: { $0.id == selection }) else { return false }
        var replacement = images
        let frame = replacement[index].frame
        let next = scale == 1 ? constrained(frame.offsetBy(dx: dx / zoom, dy: dy / zoom)) : resized(frame, scale: scale)
        guard next != frame else { return false }
        replacement[index].frame = next
        replaceImages(replacement, selecting: selection)
        return true
    }

    func paste() {
        guard let canvas else { return }
        paste(at: CGPoint(x: canvas.bounds.midX, y: canvas.bounds.midY))
    }

    func finishImport() async throws {
        // The background save must stop waiting when its UIKit task expires.
        while isImporting { try await Task.sleep(for: .milliseconds(12)) }
        try Task.checkCancellation()
    }

    private func paste(at location: CGPoint) {
        guard canPaste else { return }
        let pasteboard = UIPasteboard.general
        let change = pasteboard.changeCount
        importImage(from: pasteboard.itemProviders, at: location) {
            guard pasteboard.changeCount == change else { return nil }
            for type in pasteboard.types where UTType(type)?.conforms(to: .image) == true {
                if let data = pasteboard.data(forPasteboardType: type) { return data }
            }
            return nil
        }
    }

    private func imageType(for provider: NSItemProvider) -> String? {
        provider.registeredContentTypes.first { $0.conforms(to: .image) }?.identifier
    }

    func importImage(from providers: [NSItemProvider], at location: CGPoint, acquisitionTimeout: Duration = .seconds(10),
                     clipboardData: (() -> Data?)? = nil) {
        guard canEdit(), !isDragging, importing == nil, let canvas, !canvas.bounds.isEmpty,
              clipboardData != nil || providers.contains(where: { imageType(for: $0) != nil }) else { return }
        let centre = worldPoint(location)
        let visible = canvas.bounds.size
        let scale = max(canvas.zoomScale, 0.001)
        let deadline = ContinuousClock.now + acquisitionTimeout
        let allowance = DrawingImage.Allowance(alongside: images)
        importing = Task { [weak self] in
            defer { self?.importing = nil }
            do {
                let image = try await Self.loadImage(from: providers, allowance: allowance, deadline: deadline, clipboardData: clipboardData)
                try Task.checkCancellation()
                try await self?.insert(image, at: centre, visibleSize: CGSize(width: visible.width / scale, height: visible.height / scale))
            } catch is CancellationError {
                return
            } catch {
                self?.reportError(error)
            }
        }
    }

    private static func loadImage(from providers: [NSItemProvider], allowance: DrawingImage.Allowance, deadline: ContinuousClock.Instant,
                                  clipboardData: (() -> Data?)?) async throws -> DrawingImage {
        for provider in providers {
            for type in provider.registeredContentTypes where type.conforms(to: .image) {
                try Task.checkCancellation()
                let data = try await providerData(before: deadline) { complete in
                    provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in
                        complete(data)
                    }
                }
                if let image = await prepare(data, allowance) { return image }
                let fileData = try await providerData(before: deadline) { complete in
                    provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                        guard ContinuousClock.now < deadline else { return }
                        complete(url.flatMap { try? Data(contentsOf: $0, options: .mappedIfSafe) })
                    }
                }
                if let image = await prepare(fileData, allowance) { return image }
            }
        }
        guard ContinuousClock.now < deadline else { throw DrawingImage.Failure.clipboardTimeout }
        if let image = await prepare(clipboardData?(), allowance) { return image }
        throw DrawingImage.Failure.invalidImage
    }

    private static func providerData(
        before deadline: ContinuousClock.Instant,
        load: (@escaping @Sendable (Data?) -> Void) -> Progress
    ) async throws -> Data? {
        guard ContinuousClock.now < deadline else { throw DrawingImage.Failure.clipboardTimeout }
        // Finishing the stream releases the waiter even if the provider ignores
        // cancellation. A callback after that can only yield to a closed stream.
        let (stream, response) = AsyncThrowingStream<Data?, Error>.makeStream(bufferingPolicy: .bufferingOldest(1))
        let progress = load { data in
            guard ContinuousClock.now < deadline else { return }
            response.yield(data)
            response.finish()
        }
        let timeout = Task {
            try await ContinuousClock().sleep(until: deadline)
            response.finish(throwing: DrawingImage.Failure.clipboardTimeout)
        }
        defer {
            timeout.cancel()
            response.finish()
        }
        do {
            var iterator = stream.makeAsyncIterator()
            let data = try await iterator.next() ?? nil
            try Task.checkCancellation()
            return data
        } catch {
            progress.cancel()
            throw error
        }
    }

    private static func prepare(_ data: Data?, _ allowance: DrawingImage.Allowance) async -> DrawingImage? {
        guard let data else { return nil }
        return await Task.detached(priority: .userInitiated) { try? DrawingImage.prepare(data, allowance: allowance) }.value
    }

    private func insert(_ image: DrawingImage, at centre: CGPoint, visibleSize: CGSize) async throws {
        let pixelWidth = image.pixelSize.width
        let pixelHeight = image.pixelSize.height
        let edge = max(pixelWidth, pixelHeight)
        let scale = min(max(1, 96 / edge), 600 / edge,
                        min(visibleSize.width * 0.65, pageWidth ?? .infinity) / pixelWidth,
                        visibleSize.height * 0.65 / pixelHeight)
        let size = CGSize(width: pixelWidth * scale, height: pixelHeight * scale)
        var placed = image
        placed.frame = constrained(CGRect(x: centre.x - size.width / 2, y: centre.y - size.height / 2,
                                           width: size.width, height: size.height))
        while true {
            try Task.checkCancellation()
            let proposed = images + [placed]
            guard proposed.count <= DrawingImage.maximumCount,
                  proposed.reduce(0, { $0 + $1.bytes.count }) <= DrawingImage.maximumBytes else {
                throw DrawingImage.Failure.imageLimit
            }
            let accepted = try await validatePaste(proposed) {
                didPaste()
                replaceImages(proposed, selecting: placed.id)
            }
            if accepted { return }
        }
    }

    private func constrained(_ frame: CGRect) -> CGRect {
        guard let pageWidth else { return frame }
        return CGRect(x: max(0, min(pageWidth - frame.width, frame.minX)),
                      y: max(0, frame.minY), width: frame.width, height: frame.height)
    }

    @objc private func selectImage(_ gesture: UITapGestureRecognizer) {
        let point = worldPoint(gesture.location(in: canvas))
        select(images.last { $0.frame.contains(point) }?.id)
    }

    @objc private func showMenu(_ gesture: UIGestureRecognizer) {
        let trigger: UIGestureRecognizer.State = gesture === hold ? .began : .ended
        guard canEdit(), let canvas, gesture.state == trigger else { return }
        if !canvas.isFirstResponder { canvas.becomeFirstResponder() }
        let point = gesture.location(in: canvas)
        if isSelecting { select(images.last { $0.frame.contains(worldPoint(point)) }?.id) }
        menu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
    }

    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
                             suggestedActions: [UIMenuElement]) -> UIMenu? {
        var actions: [UIMenuElement] = []
        if canPaste {
            let point = configuration.sourcePoint
            actions.append(UIAction(title: "Paste", image: UIImage(systemName: "clipboard")) { [weak self] _ in
                self?.paste(at: point)
            })
        }
        if canDelete {
            actions.append(UIAction(title: "Delete Image", image: UIImage(systemName: "trash"), attributes: .destructive) { [weak self] _ in
                self?.removeSelected()
            })
        }
        return UIMenu(children: actions)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard canEdit(), !(touch.view is UIControl) else { return false }
        if gestureRecognizer === hold { return acceptsLongPress() && (canPaste || canDelete) }
        if gestureRecognizer === pan { return importing == nil && selection != nil && zoom > 0 }
        return true
    }

    private func isOverHandle(_ point: CGPoint) -> Bool {
        CGRect(x: outline.frame.maxX - 22, y: outline.frame.maxY - 22, width: 44, height: 44).contains(point)
    }

    private func resized(_ frame: CGRect, scale: CGFloat) -> CGRect {
        let maximum = min((pageWidth.map { $0 - frame.minX } ?? .infinity) / frame.width,
                          DrawingImage.maximumCanvasSide / max(frame.width, frame.height))
        let minimum = min(1, 24 / (hypot(frame.width, frame.height) * zoom))
        let factor = min(maximum, max(minimum, scale))
        return CGRect(origin: frame.origin, size: CGSize(width: frame.width * factor, height: frame.height * factor))
    }

    @objc private func dragImage(_ gesture: UIPanGestureRecognizer) {
        guard let canvas, let viewport = canvas.superview else { return }
        switch gesture.state {
        case .began:
            guard importing == nil, let index = images.firstIndex(where: { $0.id == selection }) else { return }
            let location = gesture.location(in: viewport)
            let translation = gesture.translation(in: viewport)
            let start = CGPoint(x: location.x - translation.x, y: location.y - translation.y)
            let frame = images[index].frame
            drag = ImageDrag(index: index, original: frame, start: start,
                             resizing: isOverHandle(viewport.convert(start, to: canvas)), displayed: frame)
        case .changed:
            guard var drag else { return }
            let location = gesture.location(in: viewport)
            let frame = drag.original
            let dx = (location.x - drag.start.x) / zoom, dy = (location.y - drag.start.y) / zoom
            let next: CGRect
            if drag.resizing {
                let diagonal = hypot(frame.width, frame.height)
                let motion = dx * (frame.width / diagonal) + dy * (frame.height / diagonal)
                next = resized(frame, scale: 1 + motion / diagonal)
            } else {
                next = constrained(frame.offsetBy(dx: dx, dy: dy))
            }
            drag.displayed = next
            self.drag = drag
            let local = next.offsetBy(dx: -origin.x, dy: -origin.y)
            views[images[drag.index].id]?.frame = local
            layoutSelection(frame: local)
        case .ended:
            guard let drag else { return }
            self.drag = nil
            guard drag.displayed != drag.original else { return }
            var replacement = images
            replacement[drag.index].frame = drag.displayed
            replaceImages(replacement, selecting: selection)
        case .cancelled, .failed:
            guard drag != nil else { return }
            self.drag = nil
            layoutImages()
        default:
            break
        }
    }
}
