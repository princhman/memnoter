import MemnoterCore
import PencilKit

enum HandwritingLayout: String, Codable, CaseIterable, Identifiable, Sendable {
    case continuous, whiteboard

    var id: Self { self }
    var title: String { rawValue.capitalized }
    var symbol: String { self == .continuous ? "arrow.up.and.down.text.horizontal" : "arrow.up.left.and.down.right.magnifyingglass" }

    @MainActor func create(in moduleId: String?, client: CoreClient) async throws -> LibraryDocument {
        let archive = HandwritingArchive(layout: self, paper: .blank, origin: .zero, drawing: PKDrawing(), images: [])
        let name = "Untitled \(self == .continuous ? "handwriting" : "whiteboard").memink"
        let document = try await archive.addDocument(named: name, in: moduleId, includePreview: false, client: client)
        NotificationCenter.default.post(name: .coreDidWrite, object: nil)
        return document
    }
}

struct HandwritingArchive: Sendable {
    private struct Import: Encodable, Sendable {
        let moduleId: String?
        let path, name: String
    }

    private struct Save: Encodable, Sendable {
        let id, path, expectedContentId: String
        let resolveConflict: Bool
    }

    func addDocument(named name: String, in moduleId: String?, includePreview: Bool = true, ink: Data? = nil,
                     client: CoreClient) async throws -> LibraryDocument {
        try await withFile(includePreview: includePreview, ink: ink) { path in
            try await client.call("add_document", Import(moduleId: moduleId, path: path, name: name))
        }
    }

    func save(over document: LibraryDocument, basedOn base: String, ink: Data, client: CoreClient) async throws -> LibraryDocument {
        try await withFile(includePreview: true, ink: ink) { path in
            do {
                return try await client.call("save_document_file", Save(id: document.id, path: path, expectedContentId: base, resolveConflict: false))
            } catch MemnoterError.Storage(message: "STALE_DOCUMENT_CONTENT") {
                return try await client.call("save_document_file", Save(id: document.id, path: path, expectedContentId: base, resolveConflict: true))
            }
        }
    }

    /// Hands core a file, so a board full of photos never sits in memory as text.
    private func withFile<Result: Sendable>(includePreview: Bool, ink: Data?,
                                            _ body: (String) async throws -> Result) async throws -> Result {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("Handwriting.memink")
        try await Task.detached(priority: .utility) {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try write(to: url, includePreview: includePreview, ink: ink)
        }.value
        return try await body(url.path)
    }

    // MNINK001 + two little-endian UInt32 section lengths, then the JSON
    // manifest, optional PNG, optional image section, then PencilKit to EOF.
    private static let magic = Data("MNINK001".utf8)
    private static let headerBytes = 16
    static let maxBytes = 50 * 1024 * 1024 - 29
    private static let maxManifestBytes = 4096
    private static let maxPreviewBytes = 256 * 1024

    enum Version: UInt32 {
        case inkOnly = 1
        case images = 2
    }

    private struct Manifest: Codable {
        let version: UInt32
        let layout: HandwritingLayout
        let paper: DrawingPaperStyle
        let originX: Double
        let originY: Double
        let viewport: HandwritingViewport?
        var recovery: Recovery? = nil
    }

    /// Only local drafts carry this. The base revision resolves a later sync
    /// conflict. The name and module bring ink back if its document is gone.
    struct Recovery: Codable, Sendable {
        let base, name, moduleId: String
    }

    let layout: HandwritingLayout
    let paper: DrawingPaperStyle
    let origin: CGPoint
    let drawing: PKDrawing
    var viewport: HandwritingViewport? = nil
    let images: [DrawingImage]

    var withoutImages: Self {
        Self(layout: layout, paper: paper, origin: origin, drawing: drawing, viewport: viewport, images: [])
    }

    var withoutInk: Self {
        Self(layout: layout, paper: paper, origin: origin, drawing: PKDrawing(), viewport: viewport, images: images)
    }

    func encoded(includePreview: Bool = true, ink: Data? = nil) throws -> Data {
        try contentChunks(includePreview: includePreview, ink: ink).reduce(into: Data()) { $0.append($1) }
    }

    private func write(to url: URL, includePreview: Bool, ink: Data?) throws {
        let chunks = try contentChunks(includePreview: includePreview, ink: ink)
        try Data().write(to: url)
        let file = try FileHandle(forWritingTo: url)
        defer { try? file.close() }
        for chunk in chunks { try file.write(contentsOf: chunk) }
    }

    private func contentChunks(includePreview: Bool, ink: Data?) throws -> [Data] {
        let ink = ink ?? drawing.dataRepresentation()
        let preview = includePreview ? thumbnail() ?? Data() : Data()
        let imageSection = try DrawingImageSection.Encoded(images)
        let manifest = try manifest()
        try Self.checkSize(ink: ink.count, manifest: manifest.count, preview: preview.count, imageSection: imageSection.byteCount)
        return Self.header(manifest: manifest, preview: preview) + imageSection.chunks() + [ink]
    }

    // A recovery checkpoint has no sync size limit and needs no thumbnail. Its
    // images stay in their own files, which a later checkpoint doesn't rewrite.
    func recoveryBytes(ink: Data, _ recovery: Recovery) throws -> Data {
        var manifest = try manifest(recovery)
        if manifest.count > Self.maxManifestBytes {
            manifest = try self.manifest(Recovery(base: recovery.base, name: "", moduleId: recovery.moduleId))
        }
        let images = try DrawingImageSection.Encoded(images).chunks(includingImages: false)
        return (Self.header(manifest: manifest, preview: Data()) + images + [ink]).reduce(into: Data()) { $0.append($1) }
    }

    private func manifest(_ recovery: Recovery? = nil) throws -> Data {
        let version: Version = images.isEmpty ? .inkOnly : .images
        return try JSONEncoder().encode(Manifest(version: version.rawValue, layout: layout, paper: paper,
                                                 originX: origin.x, originY: origin.y, viewport: viewport, recovery: recovery))
    }

    private static func header(manifest: Data, preview: Data) -> [Data] {
        let lengths = [manifest.count, preview.count].map { length in
            withUnsafeBytes(of: UInt32(length).littleEndian) { Data($0) }
        }
        return [magic] + lengths + [manifest, preview]
    }

    /// Reserve the manifest and thumbnail budgets because the viewport and ink
    /// can change while a paste is loading. Measure the ink and image bytes.
    func checkPasteSize() throws {
        let imageSection = try DrawingImageSection.Encoded(images)
        try Self.checkSize(ink: drawing.dataRepresentation().count, manifest: Self.maxManifestBytes,
                           preview: Self.maxPreviewBytes, imageSection: imageSection.byteCount)
    }

    static func checkSize(ink: Int, manifest: Int, preview: Int, imageSection: Int) throws {
        guard Self.headerBytes + ink + manifest + preview + imageSection <= maxBytes else { throw Failure.tooLarge }
    }

    static func decode(_ bytes: Data, maximumSupportedVersion: Version = .images) throws -> Self {
        guard bytes.count <= maxBytes else { throw Failure.tooLarge }
        let decoded = try decodeContainer(bytes, maximumSupportedVersion: maximumSupportedVersion)
        guard decoded.recovery == nil else { throw CocoaError(.fileReadCorruptFile) }
        return decoded.archive
    }

    static func decodeRecovery(_ bytes: Data, imageFiles: URL) throws -> (archive: Self, recovery: Recovery) {
        let decoded = try decodeContainer(bytes, maximumSupportedVersion: .images, imageFiles: imageFiles)
        guard let recovery = decoded.recovery, !recovery.base.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
        return (decoded.archive, recovery)
    }

    /// Whether a local draft holds handwriting rather than a note's drawing.
    static func isArchive(at url: URL) -> Bool {
        guard let file = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? file.close() }
        return (try? file.read(upToCount: magic.count)) == magic
    }

    private static func decodeContainer(_ bytes: Data, maximumSupportedVersion: Version,
                                        imageFiles: URL? = nil) throws -> (archive: Self, recovery: Recovery?) {
        let sections = try sectionLengths(bytes.prefix(headerBytes))
        let start = headerBytes + sections.manifest + sections.preview
        guard start < bytes.count else { throw CocoaError(.fileReadCorruptFile) }
        let manifest = try JSONDecoder().decode(Manifest.self, from: bytes[headerBytes..<headerBytes + sections.manifest])
        guard let version = Version(rawValue: manifest.version),
              version.rawValue <= maximumSupportedVersion.rawValue else { throw Failure.unsupportedVersion }
        guard manifest.originX.isFinite, manifest.originY.isFinite,
              manifest.layout == .whiteboard || (manifest.originX == 0 && manifest.originY == 0) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let imageSection = try DrawingImageSection.read(in: bytes, at: start, expectingImages: version == .images,
                                                       imageFiles: imageFiles)
        if manifest.layout == .continuous {
            guard imageSection.images.allSatisfy({ $0.frame.minX >= 0 && $0.frame.minY >= 0 }) else {
                throw CocoaError(.fileReadCorruptFile)
            }
        }
        let drawing = try PKDrawing(data: bytes.subdata(in: imageSection.inkOffset..<bytes.count))
        return (Self(layout: manifest.layout, paper: manifest.paper,
                     origin: CGPoint(x: manifest.originX, y: manifest.originY), drawing: drawing,
                     viewport: manifest.viewport.flatMap { $0.isValid ? $0 : nil }, images: imageSection.images), manifest.recovery)
    }

    // The Files list only reads the prefix and thumbnail, even for a large board.
    static func readThumbnail(at path: String) throws -> Data? {
        let file = try FileHandle(forReadingFrom: URL(fileURLWithPath: path))
        defer { try? file.close() }
        let sections = try sectionLengths(file.read(upToCount: headerBytes) ?? Data())
        guard sections.preview > 0 else { return nil }
        try file.seek(toOffset: UInt64(headerBytes + sections.manifest))
        guard let bytes = try file.read(upToCount: sections.preview), bytes.count == sections.preview else { return nil }
        return bytes
    }

    private static func sectionLengths(_ header: Data) throws -> (manifest: Int, preview: Int) {
        guard header.count == headerBytes, header.starts(with: magic) else { throw CocoaError(.fileReadCorruptFile) }
        func readLength(at offset: Int) -> Int {
            Int(header.withUnsafeBytes { UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: offset, as: UInt32.self)) })
        }
        let manifest = readLength(at: 8)
        let preview = readLength(at: 12)
        guard (1...maxManifestBytes).contains(manifest), preview <= maxPreviewBytes else { throw CocoaError(.fileReadCorruptFile) }
        return (manifest, preview)
    }

    private func thumbnail() -> Data? {
        let offset = CGPoint(x: -origin.x, y: -origin.y)
        let imageBounds = images.map { $0.frame.offsetBy(dx: offset.x, dy: offset.y) }
        let bounds = imageBounds.reduce(drawing.bounds) { $0.union($1) }
        guard let rect = Self.previewRect(bounds: bounds, marks: drawing.strokes.map(\.renderBounds) + imageBounds) else { return nil }
        guard let preview = DrawingSnapshot(drawing: drawing, size: rect.size, paperStyle: paper.rawValue)
            .preview(in: rect, maxPixels: 176, images: images, imageOffset: offset), preview.count <= Self.maxPreviewBytes else { return nil }
        return preview
    }

    private static func previewRect(bounds: CGRect, marks: @autoclosure () -> [CGRect]) -> CGRect? {
        guard !bounds.isNull, !bounds.isEmpty, bounds.isFinite else { return nil }
        let regionSide: CGFloat = 480
        var content = bounds
        if max(bounds.width, bounds.height) > regionSide {
            // Cluster marks by their centres. Tight bounds around the region
            // with the most marks keep a distant stroke from hiding a sketch.
            struct Cell: Hashable { let column, row: CGFloat }
            var regions: [Cell: (count: Int, bounds: CGRect)] = [:]
            var best = (count: 0, bounds: CGRect.null)
            for mark in marks() where !mark.isEmpty && mark.isFinite {
                let cell = Cell(column: floor(mark.midX / regionSide), row: floor(mark.midY / regionSide))
                let previous = regions[cell] ?? (count: 0, bounds: .null)
                let region = (count: previous.count + 1, bounds: previous.bounds.union(mark))
                regions[cell] = region
                if region.count > best.count || (region.count == best.count
                    && max(region.bounds.width, region.bounds.height) > max(best.bounds.width, best.bounds.height)) {
                    best = region
                }
            }
            if best.count > 0 { content = best.bounds }
        }
        // Bound the paper raster even for an exceptionally long stroke.
        let width = min(content.width, 12_000)
        let height = min(content.height, 12_000)
        let rect = CGRect(x: content.midX - width / 2, y: content.midY - height / 2, width: width, height: height)
        let margin = max(2, max(width, height) * 0.10)
        return rect.insetBy(dx: -margin, dy: -margin)
    }

    enum Failure: LocalizedError, Equatable {
        case tooLarge, unsupportedVersion
        var errorDescription: String? {
            switch self {
            case .tooLarge: "This handwriting document exceeds the 50 MB file limit. Undo recent edits, remove images, or erase ink to save it."
            case .unsupportedVersion: "This handwriting document requires a newer version of Memnoter."
            }
        }
    }
}

private extension CGRect {
    var isFinite: Bool { minX.isFinite && minY.isFinite && width.isFinite && height.isFinite }
}

struct HandwritingViewport: Codable, Sendable {
    // Whiteboard coordinates use the world center. Continuous uses the
    // fixed-width document's top edge so a rotation preserves the reading position.
    var x: Double
    var y: Double
    var zoom: Double

    var isValid: Bool { x.isFinite && y.isFinite && zoom.isFinite && zoom > 0 }
}
