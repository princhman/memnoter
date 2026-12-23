import UIKit

/// Decodes canvas images at the size they are shown. A small copy of every
/// image stays ready, so a fast pan or an overview never shows empty frames.
@MainActor final class DrawingImageCache {
    struct Request {
        let image: DrawingImage
        /// The longest side on screen, in pixels.
        let pixels: CGFloat
        /// Viewport lengths between the image and the visible area.
        let distance: CGFloat
    }

    private static let smallEdge = 160
    // Steps at most 1.5 apart limit both wasted pixels and repeated decoding.
    private static let edges = [160, 320, 480, 720, 1080, 1600]
    /// About 128 MB of decoded images.
    static let pixelBudget = 32_000_000
    private static let preloadDistance: CGFloat = 0.5

    private struct Work { let image: DrawingImage; let edge: Int }

    private var requests: [Request] = []
    private var small: [UUID: UIImage] = [:]
    private var sharp: [UUID: UIImage] = [:]
    private var decoding: Set<UUID> = []
    private var unreadable: Set<UUID> = []
    private let display: (UUID, UIImage?) -> Void
    private(set) var sharpPixels = 0

    init(display: @escaping (UUID, UIImage?) -> Void) {
        self.display = display
        NotificationCenter.default.addObserver(self, selector: #selector(releaseMemory),
                                               name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
    }

    func image(for id: UUID) -> UIImage? { sharp[id] ?? small[id] }

    func update(_ requests: [Request]) {
        self.requests = requests.sorted { $0.distance < $1.distance }
        let ids = Set(requests.map(\.image.id))
        small = small.filter { ids.contains($0.key) }
        for id in Array(sharp.keys) where !ids.contains(id) { dropSharp(id) }
        decodeNext()
    }

    private static func edge(for request: Request) -> Int {
        let size = request.image.pixelSize
        let pixels = min(request.pixels, max(size.width, size.height))
        return edges.first { CGFloat($0) >= pixels } ?? edges[edges.count - 1]
    }

    private static func pixels(_ image: UIImage) -> Int { image.cgImage.map { $0.width * $0.height } ?? 0 }

    private static func longestSide(_ image: UIImage) -> Int { image.cgImage.map { max($0.width, $0.height) } ?? 0 }

    private func nextWork() -> Work? {
        for request in requests where request.distance <= Self.preloadDistance {
            let id = request.image.id
            let edge = Self.edge(for: request)
            guard edge > Self.smallEdge, !decoding.contains(id), !unreadable.contains(id) else { continue }
            let size = request.image.pixelSize
            let scale = min(1, CGFloat(edge) / max(size.width, size.height))
            let needed = Int(size.width * scale) * Int(size.height * scale)
            let work = Work(image: request.image, edge: edge)
            if let current = sharp[id] {
                let side = Self.longestSide(current)
                // Allow for the rounding in a decoded thumbnail's size.
                let tooSmall = side + 1 < Int(max(size.width, size.height) * scale)
                let tooLarge = sharpPixels > Self.pixelBudget && needed < Self.pixels(current)
                if tooSmall || tooLarge { return work }
            } else if request.distance == 0 || sharpPixels + needed <= Self.pixelBudget {
                return work
            }
        }
        return requests.first {
            let id = $0.image.id
            return small[id] == nil && !decoding.contains(id) && !unreadable.contains(id)
        }.map { Work(image: $0.image, edge: Self.smallEdge) }
    }

    private func decodeNext() {
        while decoding.count < 2, let work = nextWork() {
            let id = work.image.id
            decoding.insert(id)
            Task { [weak self] in
                let bitmap = await Task.detached(priority: .userInitiated) { work.image.decoded(edge: work.edge) }.value
                self?.finish(work, bitmap)
            }
        }
    }

    private func finish(_ work: Work, _ bitmap: CGImage?) {
        let id = work.image.id
        decoding.remove(id)
        defer { decodeNext() }
        guard requests.contains(where: { $0.image.id == id }) else { return }
        guard let bitmap else {
            unreadable.insert(id)
            return
        }
        let image = UIImage(cgImage: bitmap)
        if work.edge == Self.smallEdge {
            small[id] = image
        } else {
            if let previous = sharp[id] { sharpPixels -= Self.pixels(previous) }
            sharp[id] = image
            sharpPixels += Self.pixels(image)
            trim(to: Self.pixelBudget)
        }
        display(id, self.image(for: id))
    }

    /// Visible images always stay sharp. The farthest ones go first.
    private func trim(to budget: Int) {
        for request in requests.reversed() {
            guard sharpPixels > budget, request.distance > 0 else { return }
            let id = request.image.id
            guard sharp[id] != nil else { continue }
            dropSharp(id)
            display(id, small[id])
        }
    }

    private func dropSharp(_ id: UUID) {
        guard let image = sharp.removeValue(forKey: id) else { return }
        sharpPixels -= Self.pixels(image)
    }

    @objc private func releaseMemory() { trim(to: 0) }
}
