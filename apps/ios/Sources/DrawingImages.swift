import ImageIO
import UIKit
import UniformTypeIdentifiers

struct DrawingImage: Sendable, Equatable {
    let id: UUID
    var frame: CGRect
    /// The compressed file, backed by disk so a long undo history and images
    /// that are off screen don't occupy memory.
    let bytes: Data
    let pixelSize: CGSize

    static let maximumCount = 160
    static let maximumBytes = 40 * 1024 * 1024
    static let maximumCanvasSide: CGFloat = 10_000
    private static let maximumEdge = 1600
    private static let maximumImageBytes = 8 * 1024 * 1024

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id && lhs.frame == rhs.frame && lhs.bytes == rhs.bytes
    }

    /// Shares the file's image space between the images it can still hold, so
    /// a full board gets smaller copies instead of refusing the next paste.
    struct Allowance {
        let photo, transparent: Int

        init(alongside images: [DrawingImage]) {
            let remaining = max(0, maximumBytes - images.reduce(0) { $0 + $1.bytes.count })
            photo = remaining * 5 / (2 * max(1, maximumCount - images.count))
            transparent = min(maximumImageBytes, max(photo, remaining / 8))
        }
    }

    static func prepare(_ data: Data, allowance: Allowance = Allowance(alongside: [])) throws -> Self {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
            throw Failure.invalidImage
        }
        var transparent: Bool?
        var smallest: (bytes: Data, bitmap: CGImage)?
        for edge in [maximumEdge, 1280, 1024, 800] {
            guard let bitmap = thumbnail(of: source, edge: edge) else { throw Failure.invalidImage }
            let usesAlpha = transparent ?? hasTransparency(bitmap)
            transparent = usesAlpha
            guard let bytes = compressed(bitmap, transparent: usesAlpha) else { throw Failure.invalidImage }
            smallest = (bytes, bitmap)
            if bytes.count <= (usesAlpha ? allowance.transparent : allowance.photo) { break }
        }
        guard let smallest, smallest.bytes.count <= maximumImageBytes else { throw Failure.invalidImage }
        return Self(id: UUID(), frame: .zero, bytes: fileBacked(smallest.bytes),
                    pixelSize: CGSize(width: smallest.bitmap.width, height: smallest.bitmap.height))
    }

    private static func thumbnail(of source: CGImageSource, edge: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: edge,
            kCGImageSourceShouldCacheImmediately: true,
        ] as CFDictionary)
    }

    /// Screenshots often carry an alpha channel without using it. Storing them
    /// as PNG would take several times the space.
    private static func hasTransparency(_ bitmap: CGImage) -> Bool {
        switch bitmap.alphaInfo {
        case .first, .last, .premultipliedFirst, .premultipliedLast, .alphaOnly: break
        default: return false
        }
        let width = bitmap.width, height = bitmap.height
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue)
        else { return true }
        context.draw(bitmap, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let alpha = context.data else { return true }
        return UnsafeRawBufferPointer(start: alpha, count: context.bytesPerRow * height).contains { $0 != 255 }
    }

    private static func compressed(_ bitmap: CGImage, transparent: Bool) -> Data? {
        let bytes = NSMutableData()
        let type = transparent ? UTType.png : .jpeg
        guard let destination = CGImageDestinationCreateWithData(bytes, type.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, bitmap, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? bytes as Data : nil
    }

    /// The mapping keeps the unlinked file alive until the last copy goes away.
    private static func fileBacked(_ bytes: Data) -> Data {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        guard (try? bytes.write(to: url)) != nil,
              let mapped = try? Data(contentsOf: url, options: .alwaysMapped) else { return bytes }
        return mapped
    }

    static func restore(id: UUID, frame: CGRect, bytes: Data) throws -> Self {
        guard abs(frame.origin.x) <= 1e12, abs(frame.origin.y) <= 1e12,
              frame.size.width > 0, frame.size.height > 0,
              max(frame.size.width, frame.size.height) <= maximumCanvasSide,
              (1...maximumImageBytes).contains(bytes.count),
              let source = CGImageSourceCreateWithData(bytes as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              (1...maximumEdge).contains(width), (1...maximumEdge).contains(height) else { throw CocoaError(.fileReadCorruptFile) }
        return Self(id: id, frame: frame, bytes: bytes, pixelSize: CGSize(width: width, height: height))
    }

    /// Decodes a copy whose longest side is at most `edge` pixels.
    func decoded(edge: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(bytes as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        return Self.thumbnail(of: source, edge: edge)
    }

    func draw(in region: CGRect, offset: CGPoint = .zero, scale: CGFloat) {
        let rect = frame.offsetBy(dx: offset.x, dy: offset.y)
        let edge = min(CGFloat(Self.maximumEdge), max(1, (max(rect.width, rect.height) * scale).rounded(.up)))
        guard rect.intersects(region), let bitmap = decoded(edge: Int(edge)) else { return }
        UIImage(cgImage: bitmap).draw(in: rect.offsetBy(dx: -region.minX, dy: -region.minY))
    }

    enum Failure: LocalizedError {
        case invalidImage, imageLimit, fileLimit, clipboardTimeout
        var errorDescription: String? {
            switch self {
            case .invalidImage: "The image format couldn't be read."
            case .imageLimit: "This document has reached its image limit."
            case .fileLimit: "This image would exceed the 50 MB handwriting file limit."
            case .clipboardTimeout: "The clipboard took too long to provide the image. Try pasting again."
            }
        }
    }
}

/// Version 2 places this section before the PencilKit payload. Readers must
/// check the outer manifest version before passing any bytes to PencilKit.
enum DrawingImageSection {
    private static let magic = Data("MNIMAGE1".utf8)
    private static let maximumIndexBytes = 64 * 1024

    private struct Entry: Codable {
        let id: UUID
        let frame: CGRect
        let length: Int
    }

    struct Encoded {
        private let images: [DrawingImage]
        private let index: Data
        let byteCount: Int

        init(_ images: [DrawingImage]) throws {
            self.images = images
            if images.isEmpty {
                index = Data()
                byteCount = 0
                return
            }
            let entries = images.map { Entry(id: $0.id, frame: $0.frame, length: $0.bytes.count) }
            index = try JSONEncoder().encode(entries)
            let assets = images.reduce(0) { $0 + $1.bytes.count }
            guard index.count <= maximumIndexBytes, images.count <= DrawingImage.maximumCount,
                  assets <= DrawingImage.maximumBytes else { throw DrawingImage.Failure.imageLimit }
            byteCount = magic.count + 4 + index.count + assets
        }

        /// Without its images, the section lists files kept beside a local draft.
        func chunks(includingImages: Bool = true) -> [Data] {
            guard !images.isEmpty else { return [] }
            let length = withUnsafeBytes(of: UInt32(index.count).littleEndian) { Data($0) }
            return [magic, length, index] + (includingImages ? images.map(\.bytes) : [])
        }
    }

    /// With `expectingImages` nil, the section is present if its magic is.
    static func read(in bytes: Data, at start: Int, expectingImages: Bool?,
                     imageFiles: URL? = nil) throws -> (images: [DrawingImage], inkOffset: Int) {
        let present = bytes[start...].starts(with: magic)
        guard present == (expectingImages ?? present) else { throw CocoaError(.fileReadCorruptFile) }
        let expectingImages = present
        guard expectingImages else { return ([], start) }
        let lengthOffset = start + magic.count
        let indexStart = lengthOffset + 4
        guard indexStart < bytes.endIndex else { throw CocoaError(.fileReadCorruptFile) }
        let length = bytes.withUnsafeBytes {
            Int(UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: lengthOffset - bytes.startIndex, as: UInt32.self)))
        }
        guard (1...maximumIndexBytes).contains(length), indexStart + length < bytes.endIndex else {
            throw CocoaError(.fileReadCorruptFile)
        }
        var position = indexStart + length
        let entries = try JSONDecoder().decode([Entry].self, from: bytes[indexStart..<position])
        guard (1...DrawingImage.maximumCount).contains(entries.count), Set(entries.map(\.id)).count == entries.count else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let payloadStart = position
        var images: [DrawingImage] = []
        if let imageFiles {
            for entry in entries {
                // A missing file must not take the ink down with it.
                guard let image = try? Data(contentsOf: file(for: entry.id, in: imageFiles), options: .alwaysMapped),
                      image.count == entry.length else { continue }
                images.append(try DrawingImage.restore(id: entry.id, frame: entry.frame, bytes: image))
            }
            return (images, position)
        }
        for entry in entries {
            guard entry.length > 0, entry.length < bytes.endIndex - position,
                  entry.length <= DrawingImage.maximumBytes - (position - payloadStart) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            let end = position + entry.length
            // The slice shares the document's mapped file.
            images.append(try DrawingImage.restore(id: entry.id, frame: entry.frame, bytes: bytes[position..<end]))
            position = end
        }
        return (images, position)
    }

    static func file(for id: UUID, in folder: URL) -> URL { folder.appendingPathComponent(id.uuidString) }
}
