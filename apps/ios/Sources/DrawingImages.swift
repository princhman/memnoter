import ImageIO
import UIKit
import UniformTypeIdentifiers

struct DrawingImage: Sendable, Equatable {
    let id: UUID
    var frame: CGRect
    let bytes: Data
    let bitmap: CGImage

    // A document keeps ready-to-display bitmaps so pan and zoom never decode.
    static let maximumCount = 128
    static let maximumBytes = 32 * 1024 * 1024
    static let maximumPixels = 32_000_000
    static let maximumCanvasSide: CGFloat = 10_000
    private static let maximumEdge = 1600
    private static let maximumImageBytes = 8 * 1024 * 1024

    var pixelCount: Int { bitmap.width * bitmap.height }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id && lhs.frame == rhs.frame && lhs.bytes == rhs.bytes
    }

    static func prepare(_ data: Data) throws -> Self {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
            throw Failure.invalidImage
        }
        for edge in [maximumEdge, 1280] {
            guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: edge,
                kCGImageSourceShouldCacheImmediately: true,
            ] as CFDictionary) else { throw Failure.invalidImage }
            if let bytes = compressed(thumbnail) {
                return Self(id: UUID(), frame: .zero, bytes: bytes, bitmap: thumbnail)
            }
        }
        throw Failure.invalidImage
    }

    private static func compressed(_ bitmap: CGImage) -> Data? {
        let transparent = switch bitmap.alphaInfo {
        case .first, .last, .premultipliedFirst, .premultipliedLast, .alphaOnly: true
        default: false
        }
        let bytes = NSMutableData()
        let type = transparent ? UTType.png : .jpeg
        guard let destination = CGImageDestinationCreateWithData(bytes, type.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, bitmap, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        guard CGImageDestinationFinalize(destination), bytes.length <= maximumImageBytes else { return nil }
        return bytes as Data
    }

    static func restore(id: UUID, frame: CGRect, bytes: Data, remainingPixels: Int) throws -> Self {
        guard abs(frame.origin.x) <= 1e12, abs(frame.origin.y) <= 1e12,
              frame.size.width > 0, frame.size.height > 0,
              max(frame.size.width, frame.size.height) <= maximumCanvasSide,
              (1...maximumImageBytes).contains(bytes.count),
              let source = CGImageSourceCreateWithData(bytes as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              (1...maximumEdge).contains(width), (1...maximumEdge).contains(height), width * height <= remainingPixels,
              let bitmap = CGImageSourceCreateImageAtIndex(source, 0, [
                kCGImageSourceShouldCacheImmediately: true,
              ] as CFDictionary) else { throw CocoaError(.fileReadCorruptFile) }
        return Self(id: id, frame: frame, bytes: bytes, bitmap: bitmap)
    }

    func draw(in region: CGRect, offset: CGPoint = .zero) {
        let rect = frame.offsetBy(dx: offset.x, dy: offset.y)
        guard rect.intersects(region) else { return }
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
    private static let maximumIndexBytes = 32 * 1024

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

        func append(to output: inout Data) {
            guard !images.isEmpty else { return }
            output.append(magic)
            var length = UInt32(index.count).littleEndian
            withUnsafeBytes(of: &length) { output.append(contentsOf: $0) }
            output.append(index)
            for image in images { output.append(image.bytes) }
        }
    }

    static func read(in bytes: Data, at start: Int, expectingImages: Bool) throws -> (images: [DrawingImage], inkOffset: Int) {
        guard bytes[start...].starts(with: magic) == expectingImages else { throw CocoaError(.fileReadCorruptFile) }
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
        var pixels = DrawingImage.maximumPixels
        var images: [DrawingImage] = []
        for entry in entries {
            guard entry.length > 0, entry.length < bytes.endIndex - position,
                  entry.length <= DrawingImage.maximumBytes - (position - payloadStart) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            let end = position + entry.length
            let image = try DrawingImage.restore(id: entry.id, frame: entry.frame,
                                                 bytes: bytes.subdata(in: position..<end), remainingPixels: pixels)
            images.append(image)
            position = end
            pixels -= image.pixelCount
        }
        return (images, position)
    }
}
