import ImageIO
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Why something cannot be attached, in words for the user.
struct FeedbackProblem: LocalizedError {
    let message: String
    var errorDescription: String? { message }

    static let unsupported = Self(message: "Use a PNG, JPEG, MP4, MOV or WebM file.")
    static let videoTooLarge = Self(message: "That video is over 50 MB. Record a shorter one.")
    static let unreadableImage = Self(message: "Could not read that image.")
    static let unreadableVideo = Self(message: "Could not read that video.")
}

/// Turns what was picked into something the server takes.
enum FeedbackFiles {
    private static let videoTypes = ["mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm"]
    /// Where the draft's copy of a video is kept until it is sent or removed.
    static var folder: URL { FileManager.default.temporaryDirectory.appendingPathComponent("Feedback", isDirectory: true) }
    static var pickableTypes: [UTType] {
        [.png, .jpeg, .heic, .heif, .mpeg4Movie, .quickTimeMovie] + [UTType(filenameExtension: "webm")].compactMap { $0 }
    }

    /// A draft does not outlive the app, so neither do its copies.
    static func removeLeftovers() {
        remove(folder)
    }

    static func remove(_ url: URL?) {
        if let url { try? FileManager.default.removeItem(at: url) }
    }

    static func copy(_ source: URL) throws -> URL {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let destination = folder.appendingPathComponent(UUID().uuidString).appendingPathExtension(source.pathExtension.lowercased())
        try FileManager.default.copyItem(at: source, to: destination)
        return destination
    }

    /// A video this draft already owns a copy of. One over the limit is deleted.
    static func video(owning url: URL) throws -> FeedbackVideo {
        do {
            guard let type = videoTypes[url.pathExtension.lowercased()] else { throw FeedbackProblem.unsupported }
            return FeedbackVideo(type: type, url: url, size: try size(of: url))
        } catch {
            remove(url)
            throw error
        }
    }

    private static func size(of url: URL) throws -> Int {
        guard let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize else { throw FeedbackProblem.unreadableVideo }
        if size > FeedbackLimits.video { throw FeedbackProblem.videoTooLarge }
        return size
    }

    /// A file from anywhere, checked before any of it is copied.
    static func read(_ url: URL) throws -> FeedbackAttachment {
        if UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true {
            return .screenshot(try screenshot(Data(contentsOf: url)))
        }
        guard videoTypes[url.pathExtension.lowercased()] != nil else { throw FeedbackProblem.unsupported }
        _ = try size(of: url)
        return .video(try video(owning: copy(url)))
    }

    /// PNG stays PNG while it fits; anything else, HEIC included, becomes JPEG.
    /// Only the pixels are written, so a photo's location stays behind.
    static func screenshot(_ data: Data, limit: Int = FeedbackLimits.screenshot) throws -> FeedbackScreenshot {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { throw FeedbackProblem.unreadableImage }
        let isPNG = (CGImageSourceGetType(source) as String?) == UTType.png.identifier
        var pixels = 4096
        while pixels >= 256 {
            let options = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: pixels,
            ] as [CFString: Any] as CFDictionary
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { break }
            if isPNG, pixels == 4096, let encoded = encode(image, as: .png), encoded.count <= limit {
                return FeedbackScreenshot(type: "image/png", data: encoded)
            }
            if let encoded = encode(image, as: .jpeg), encoded.count <= limit {
                return FeedbackScreenshot(type: "image/jpeg", data: encoded)
            }
            pixels = pixels * 3 / 4
        }
        throw FeedbackProblem.unreadableImage
    }

    private static func encode(_ image: CGImage, as type: UTType) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data as CFMutableData, type.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    /// From the system photo picker, which needs no photo library permission.
    @MainActor static func load(_ item: PhotosPickerItem) async throws -> FeedbackAttachment {
        if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
            guard let movie = try await item.loadTransferable(type: PickedMovie.self) else { throw FeedbackProblem.unreadableVideo }
            return .video(try video(owning: movie.url))
        }
        guard let data = try await item.loadTransferable(type: Data.self) else { throw FeedbackProblem.unreadableImage }
        return .screenshot(try await Task.detached { try screenshot(data) }.value)
    }

    /// From Files.
    static func load(file url: URL) async throws -> FeedbackAttachment {
        try await Task.detached { () throws -> FeedbackAttachment in
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            var coordinationError: NSError?
            var result: Result<FeedbackAttachment, Error>?
            // Downloads a file that is still only in iCloud.
            NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordinationError) { readable in
                result = Result { try read(readable) }
            }
            if let coordinationError { throw coordinationError }
            guard let result else { throw FeedbackProblem.unsupported }
            return try result.get()
        }.value
    }
}

/// A picked video, copied as a file so that it is never held in memory.
private struct PickedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { movie in
            SentTransferredFile(movie.url)
        } importing: { received in
            PickedMovie(url: try FeedbackFiles.copy(received.file))
        }
    }
}
