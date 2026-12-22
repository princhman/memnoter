import PencilKit

enum HandwritingLayout: String, Codable, CaseIterable, Identifiable, Sendable {
    case continuous, whiteboard

    var id: Self { self }
    var title: String { rawValue.capitalized }
    var symbol: String { self == .continuous ? "arrow.up.and.down.text.horizontal" : "arrow.up.left.and.down.right.magnifyingglass" }

    @MainActor func create(in moduleId: String, client: CoreClient) async throws -> LibraryDocument {
        let archive = HandwritingArchive(layout: self, paper: .blank, origin: .zero, drawing: PKDrawing())
        let name = "Untitled \(self == .continuous ? "handwriting" : "whiteboard").memink"
        let document = try await HandwritingArchive.addDocument(archive.encoded(includePreview: false),
                                                                 named: name, in: moduleId, client: client)
        NotificationCenter.default.post(name: .coreDidWrite, object: nil)
        return document
    }
}

struct HandwritingArchive: Sendable {
    private struct Import: Encodable, Sendable {
        let moduleId: String?
        let path, name: String
    }

    static func addDocument(_ bytes: Data, named name: String, in moduleId: String?, client: CoreClient) async throws -> LibraryDocument {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("Handwriting.memink")
        try bytes.write(to: url)
        return try await client.call("add_document", Import(moduleId: moduleId, path: url.path, name: name))
    }

    // MNINK001 + two little-endian UInt32 section lengths, then the JSON
    // manifest, optional PNG, and a lossless PencilKit archive to EOF.
    private static let magic = Data("MNINK001".utf8)
    static let maxBytes = 50 * 1024 * 1024 - 29
    private static let maxPreviewBytes = 256 * 1024

    private struct Manifest: Codable {
        let version: UInt32
        let layout: HandwritingLayout
        let paper: DrawingPaperStyle
        let originX: Double
        let originY: Double
        let viewport: HandwritingViewport?
        let recoveryBase: String?
    }

    let layout: HandwritingLayout
    let paper: DrawingPaperStyle
    let origin: CGPoint
    let drawing: PKDrawing
    var viewport: HandwritingViewport? = nil

    func encoded(includePreview: Bool = true, ink: Data? = nil) throws -> Data {
        let native = ink ?? drawing.dataRepresentation()
        let preview = includePreview ? thumbnail() ?? Data() : Data()
        let bytes = try container(ink: native, preview: preview, recoveryBase: nil)
        guard bytes.count <= Self.maxBytes else { throw Failure.tooLarge }
        return bytes
    }

    // A recovery checkpoint has no sync size limit and needs no thumbnail.
    // Its base revision allows the editor to resolve a later sync conflict.
    func recoveryBytes(ink: Data, basedOn contentId: String) throws -> Data {
        try container(ink: ink, preview: Data(), recoveryBase: contentId)
    }

    private func container(ink: Data, preview: Data, recoveryBase: String?) throws -> Data {
        let manifest = try JSONEncoder().encode(Manifest(version: 1, layout: layout, paper: paper,
                                                         originX: origin.x, originY: origin.y, viewport: viewport,
                                                         recoveryBase: recoveryBase))
        var bytes = Self.magic
        for length in [manifest.count, preview.count] {
            var littleEndian = UInt32(length).littleEndian
            withUnsafeBytes(of: &littleEndian) { bytes.append(contentsOf: $0) }
        }
        bytes.append(manifest)
        bytes.append(preview)
        bytes.append(ink)
        return bytes
    }

    static func decode(_ bytes: Data) throws -> Self {
        guard bytes.count <= maxBytes else { throw Failure.tooLarge }
        return try decodeContainer(bytes).archive
    }

    static func decodeRecovery(_ bytes: Data) throws -> (archive: Self, base: String) {
        let decoded = try decodeContainer(bytes)
        guard let base = decoded.recoveryBase, !base.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
        return (decoded.archive, base)
    }

    private static func decodeContainer(_ bytes: Data) throws -> (archive: Self, recoveryBase: String?) {
        let sections = try sectionLengths(bytes.prefix(16))
        let start = 16 + sections.manifest + sections.preview
        guard start < bytes.count else { throw CocoaError(.fileReadCorruptFile) }
        let manifest = try JSONDecoder().decode(Manifest.self, from: bytes[16..<16 + sections.manifest])
        guard manifest.version == 1 else { throw Failure.unsupportedVersion }
        guard manifest.originX.isFinite, manifest.originY.isFinite,
              manifest.layout == .whiteboard || (manifest.originX == 0 && manifest.originY == 0) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let drawing = try PKDrawing(data: bytes.subdata(in: start..<bytes.count))
        return (Self(layout: manifest.layout, paper: manifest.paper,
                     origin: CGPoint(x: manifest.originX, y: manifest.originY), drawing: drawing,
                     viewport: manifest.viewport.flatMap { $0.isValid ? $0 : nil }), manifest.recoveryBase)
    }

    // The Files list only reads the prefix and thumbnail, even for a large board.
    static func readThumbnail(at path: String) throws -> Data? {
        let file = try FileHandle(forReadingFrom: URL(fileURLWithPath: path))
        defer { try? file.close() }
        let sections = try sectionLengths(file.read(upToCount: 16) ?? Data())
        guard sections.preview > 0 else { return nil }
        try file.seek(toOffset: UInt64(16 + sections.manifest))
        guard let bytes = try file.read(upToCount: sections.preview), bytes.count == sections.preview else { return nil }
        return bytes
    }

    private static func sectionLengths(_ header: Data) throws -> (manifest: Int, preview: Int) {
        guard header.count == 16, header.starts(with: magic) else { throw CocoaError(.fileReadCorruptFile) }
        func readLength(at offset: Int) -> Int {
            Int(header.withUnsafeBytes { UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: offset, as: UInt32.self)) })
        }
        let manifest = readLength(at: 8)
        let preview = readLength(at: 12)
        guard (1...4096).contains(manifest), preview <= maxPreviewBytes else { throw CocoaError(.fileReadCorruptFile) }
        return (manifest, preview)
    }

    private func thumbnail() -> Data? {
        guard let rect = Self.previewRect(bounds: drawing.bounds, marks: drawing.strokes.map(\.renderBounds)) else { return nil }
        guard let preview = DrawingSnapshot(drawing: drawing, size: rect.size, paperStyle: paper.rawValue)
            .preview(in: rect, maxPixels: 176), preview.count <= Self.maxPreviewBytes else { return nil }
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
            case .tooLarge: "This handwriting document exceeds the 50 MB file limit. Undo recent edits or erase ink to save it."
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
