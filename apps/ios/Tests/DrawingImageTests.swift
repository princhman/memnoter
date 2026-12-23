import PencilKit
import UniformTypeIdentifiers
import XCTest
@testable import Memnoter

final class DrawingImageTests: XCTestCase {
    func testImageSectionRoundTripsWithoutChangingInkBytes() throws {
        let native = PKDrawing().dataRepresentation()
        var bytes = Data("outer container".utf8)
        let sectionStart = bytes.count
        var first = try DrawingImage.prepare(samplePNG())
        first.frame = CGRect(x: -350, y: 9_000, width: 200, height: 100)
        var second = try DrawingImage.prepare(samplePNG())
        second.frame = CGRect(x: 100, y: -25, width: 100, height: 50)
        for chunk in try DrawingImageSection.Encoded([first, second]).chunks() { bytes.append(chunk) }
        bytes.append(native)

        let decoded = try DrawingImageSection.read(in: bytes, at: sectionStart, expectingImages: true)
        XCTAssertEqual(decoded.images.map(\.id), [first.id, second.id])
        XCTAssertEqual(decoded.images.map(\.frame), [first.frame, second.frame])
        XCTAssertEqual(decoded.images.map(\.bytes), [first.bytes, second.bytes])
        XCTAssertEqual(bytes.subdata(in: decoded.inkOffset..<bytes.count), native)
    }

    func testInkOnlyBytesKeepOriginalFormatAndTruncatedImagesFailClosed() throws {
        let native = PKDrawing().dataRepresentation()
        XCTAssertTrue(try DrawingImageSection.Encoded([]).chunks().isEmpty)
        let bytes = native
        let decoded = try DrawingImageSection.read(in: bytes, at: 0, expectingImages: false)
        XCTAssertTrue(decoded.images.isEmpty)
        XCTAssertEqual(decoded.inkOffset, 0)
        XCTAssertThrowsError(try DrawingImageSection.read(in: Data("MNIMAGE1".utf8), at: 0, expectingImages: true))
    }

    func testVersionOneDecoderRejectsVariedImageSectionsBeforeReadingThePayload() throws {
        let template = try DrawingImage.prepare(samplePNG())
        for index in 0..<128 {
            let image = DrawingImage(id: UUID(), frame: CGRect(x: index * 31, y: index * index, width: 180, height: 90),
                                     bytes: template.bytes, pixelSize: template.pixelSize)
            let file = HandwritingArchive(layout: .whiteboard, paper: .blank, origin: .zero, drawing: PKDrawing(), images: [image])
            var bytes = try file.encoded(includePreview: false)
            XCTAssertThrowsError(try HandwritingArchive.decode(bytes, maximumSupportedVersion: .inkOnly)) { error in
                XCTAssertEqual(error as? HandwritingArchive.Failure, .unsupportedVersion)
            }
            let section = try XCTUnwrap(bytes.range(of: Data("MNIMAGE1".utf8)))
            bytes[section.lowerBound] = 0
            // Even an invalid image section cannot change the old reader's error.
            XCTAssertThrowsError(try HandwritingArchive.decode(bytes, maximumSupportedVersion: .inkOnly)) { error in
                XCTAssertEqual(error as? HandwritingArchive.Failure, .unsupportedVersion)
            }
        }
    }

    func testWholeArchiveSizeIncludesImageIndexAndBytes() throws {
        var image = try DrawingImage.prepare(samplePNG())
        image.frame = CGRect(x: 12, y: 15, width: 100, height: 50)
        let encoded = try DrawingImageSection.Encoded([image])
        let section = encoded.chunks().reduce(into: Data()) { $0.append($1) }
        let limit = HandwritingArchive.maxBytes
        let ink = limit - 16 - 128 - 10 - section.count
        XCTAssertEqual(encoded.byteCount, section.count)
        XCTAssertGreaterThan(encoded.byteCount, image.bytes.count)
        XCTAssertNoThrow(try HandwritingArchive.checkSize(ink: ink, manifest: 128, preview: 10, imageSection: encoded.byteCount))
        XCTAssertThrowsError(try HandwritingArchive.checkSize(ink: ink + 1, manifest: 128, preview: 10, imageSection: encoded.byteCount))
    }

    func testLargeImageUsesBoundedBitmapAndKeepsTransparency() throws {
        let image = try DrawingImage.prepare(samplePNG())
        XCTAssertEqual(image.pixelSize, CGSize(width: 1600, height: 800))
        XCTAssertTrue(image.bytes.starts(with: [0x89, 0x50, 0x4E, 0x47]))
    }

    func testABoardHoldsMoreThanAHundredDetailedPhotos() throws {
        let photo = noisePhoto()
        var images: [DrawingImage] = []
        for _ in 0..<120 {
            var image = try autoreleasepool { try DrawingImage.prepare(photo, allowance: .init(alongside: images)) }
            image.frame = CGRect(x: 0, y: 0, width: 600, height: 450)
            images.append(image)
        }
        XCTAssertEqual(images.first?.pixelSize.width, 1600)
        let section = try DrawingImageSection.Encoded(images)
        XCTAssertNoThrow(try HandwritingArchive.checkSize(ink: 8 * 1024 * 1024, manifest: 4096, preview: 0,
                                                          imageSection: section.byteCount))
    }

    func testAnUnusedAlphaChannelDoesNotForceALargePNG() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let png = UIGraphicsImageRenderer(size: CGSize(width: 300, height: 200), format: format).pngData { context in
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
        }
        XCTAssertTrue(try DrawingImage.prepare(png).bytes.starts(with: [0xFF, 0xD8]))
    }

    /// Blocky colour noise compresses about as badly as a detailed photo.
    private func noisePhoto() -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: CGSize(width: 1600, height: 1200), format: format).jpegData(withCompressionQuality: 0.95) { context in
            for _ in 0..<2500 {
                UIColor(hue: .random(in: 0...1), saturation: 0.6, brightness: .random(in: 0.2...1), alpha: 0.6).setFill()
                let side = CGFloat.random(in: 6...90)
                context.cgContext.fillEllipse(in: CGRect(x: .random(in: 0...1600), y: .random(in: 0...1200), width: side, height: side))
            }
        }
    }

    @MainActor func testImagesDecodeForTheScreenAndDistantOnesAreReleased() async throws {
        let canvas = DrawingCanvas(frame: CGRect(x: 0, y: 0, width: 1000, height: 700))
        canvas.handwritingWhiteboard = true
        let layer = canvas.installImages(history: UndoManager(), validatePaste: { _, _ in true }, changed: {}, reportError: { _ in })
        canvas.layoutIfNeeded()
        let photo = try DrawingImage.prepare(noisePhoto())
        let images = (0..<60).map { index in
            DrawingImage(id: UUID(), frame: CGRect(x: 4000, y: 100 + index * 130, width: 1200, height: 900),
                         bytes: photo.bytes, pixelSize: photo.pixelSize)
        }
        layer.restore(images)
        func shown(_ index: Int) -> CGFloat { (layer.content.subviews[index] as? UIImageView)?.image?.size.width ?? 0 }
        func settle(until done: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(20)
            while !done(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
            XCTAssertTrue(done())
        }
        // Everything has a small copy, and only what is nearby is sharp.
        canvas.contentOffset = CGPoint(x: 4000, y: 100)
        canvas.layoutIfNeeded()
        try await settle { shown(0) == 1600 && (0..<60).allSatisfy { shown($0) > 0 } }
        XCTAssertEqual(shown(59), 160)
        canvas.contentOffset = CGPoint(x: 4000, y: 7400)
        canvas.layoutIfNeeded()
        try await settle { shown(59) == 1600 }
        NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
        XCTAssertEqual(shown(0), 160)
        XCTAssertEqual(shown(59), 1600)
    }

    @MainActor func testAPileOfVisiblePhotosStaysWithinTheMemoryBudget() async throws {
        var shown: [UUID: UIImage] = [:]
        let cache = DrawingImageCache { shown[$0] = $1 }
        let photo = try DrawingImage.prepare(noisePhoto())
        let pile = (0..<100).map { _ in
            DrawingImage(id: UUID(), frame: CGRect(x: 0, y: 0, width: 800, height: 600), bytes: photo.bytes, pixelSize: photo.pixelSize)
        }
        cache.update(pile.map { .init(image: $0, pixels: 1600, distance: 0) })
        let deadline = ContinuousClock.now + .seconds(30)
        while !pile.allSatisfy({ (shown[$0.id]?.size.width ?? 0) > 160 }), ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(pile.allSatisfy { (shown[$0.id]?.size.width ?? 0) > 160 })
        XCTAssertLessThanOrEqual(cache.sharpPixels, DrawingImageCache.pixelBudget)
    }

    private func samplePNG() -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: 2400, height: 1200), format: format).pngData { renderer in
            renderer.cgContext.setFillColor(UIColor.red.cgColor)
            renderer.fill(CGRect(x: 32, y: 32, width: 2336, height: 1136))
        }
    }
}

extension DrawingImageTests {
    private struct ImageFileID: Encodable, Sendable { let id: String }
    private struct ImageFileContent: Decodable, Sendable { let base64: String; let dirty: Bool }
    private struct ImageSyncAccount: Encodable, Sendable { let account: String }

    @MainActor func testPasteTriesAnotherRepresentationWhenTheFirstIsUnavailable() async throws {
        let canvas = DrawingCanvas(frame: CGRect(x: 0, y: 0, width: 500, height: 400))
        canvas.toolsEnabled = true
        let history = UndoManager()
        let layer = canvas.installImages(history: history, validatePaste: { _, commit in
            commit()
            return true
        }, changed: {}, reportError: { XCTFail($0.localizedDescription) })
        let provider = NSItemProvider()
        provider.registerDataRepresentation(forTypeIdentifier: UTType.tiff.identifier, visibility: .all) { completion in
            completion(nil, CocoaError(.fileReadUnknown))
            return nil
        }
        let png = samplePNG()
        provider.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { completion in
            completion(png, nil)
            return nil
        }
        XCTAssertEqual(provider.registeredContentTypes.first, .tiff)
        layer.importImage(from: [provider], at: CGPoint(x: 200, y: 200))
        try await layer.finishImport()
        XCTAssertEqual(layer.images.first?.pixelSize.width, 1600)
        XCTAssertTrue(history.canUndo)
    }

    @MainActor func testRefusedPasteLeavesTheCanvasAndUndoHistoryUnchanged() async throws {
        let canvas = DrawingCanvas(frame: CGRect(x: 0, y: 0, width: 1000, height: 700))
        let history = UndoManager()
        var reported: Error?
        let layer = canvas.installImages(history: history, validatePaste: { _, _ in
            throw DrawingImage.Failure.fileLimit
        }, changed: {
            XCTFail("A rejected paste must not change the document")
        }, reportError: { reported = $0 })
        let provider = NSItemProvider(item: samplePNG() as NSData, typeIdentifier: UTType.png.identifier)
        layer.importImage(from: [provider], at: CGPoint(x: 200, y: 200))
        try await layer.finishImport()
        XCTAssertTrue(layer.images.isEmpty)
        XCTAssertFalse(history.canUndo)
        XCTAssertEqual(reported?.localizedDescription, DrawingImage.Failure.fileLimit.localizedDescription)
    }

    @MainActor func testImagePasteDeleteAndUndoSurviveHandwritingPublication() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Image round trip"))
        let suite = "handwriting.images.\(UUID())"
        let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { preferences.removePersistentDomain(forName: suite) }

        let png = samplePNG()
        for layout in HandwritingLayout.allCases {
            let file = try await layout.create(in: module, client: client)
            let model = HandwritingModel(document: file, client: client, directory: root, preferences: preferences)
            model.canvas.frame = CGRect(x: 0, y: 0, width: 1000, height: 700)
            await model.load()
            let layer = try XCTUnwrap(model.canvas.imageLayer)
            let provider = NSItemProvider(item: png as NSData, typeIdentifier: UTType.png.identifier)
            let bounds = model.canvas.bounds
            layer.importImage(from: [provider], at: CGPoint(x: bounds.midX, y: bounds.midY))
            try await layer.finishImport()
            let image = try XCTUnwrap(layer.images.first, model.imageError ?? "The image should be pasted")
            XCTAssertTrue(model.canUndo)
            model.undo()
            XCTAssertTrue(layer.images.isEmpty)
            model.redo()
            XCTAssertEqual(layer.images.first?.id, image.id)
            layer.removeSelected()
            XCTAssertTrue(layer.images.isEmpty)
            model.undo()
            XCTAssertEqual(layer.images.first?.id, image.id)
            try await model.flush(publish: true)

            let reopened = HandwritingModel(document: file, client: client, directory: root, preferences: preferences)
            reopened.canvas.frame = model.canvas.frame
            await reopened.load()
            XCTAssertEqual(reopened.canvas.imageLayer?.images.first?.frame, image.frame)
            XCTAssertEqual(reopened.canvas.imageLayer?.images.first?.bytes, image.bytes)
        }
    }

    @MainActor func testWhiteboardRecoversAnImageOnlyDraftAcrossAnOriginShift() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Image draft"))
        let file = try await HandwritingLayout.whiteboard.create(in: module, client: client)
        let base = try XCTUnwrap(file.contentId)
        var image = try DrawingImage.prepare(samplePNG())
        image.frame = CGRect(x: -150, y: -80, width: 300, height: 150)
        let draftArchive = HandwritingArchive(layout: .whiteboard, paper: .blank, origin: .zero, drawing: PKDrawing(),
                                              viewport: HandwritingViewport(x: 0, y: 0, zoom: 1), images: [image])
        let draft = DrawingDraftStore(directory: root, moduleId: "handwriting:\(file.id)")
        let checkpoint = try draftArchive.recoveryBytes(ink: draftArchive.drawing.dataRepresentation(),
                                                        .init(base: base, name: file.name, moduleId: module))
        try await draft.save(checkpoint, images: draftArchive.images, revision: 1)
        let suite = "handwriting.images.\(UUID())"
        let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { preferences.removePersistentDomain(forName: suite) }

        let model = HandwritingModel(document: file, client: client, directory: root, preferences: preferences)
        model.canvas.frame = CGRect(x: 0, y: 0, width: 1000, height: 700)
        await model.load()
        let layer = try XCTUnwrap(model.canvas.imageLayer)
        XCTAssertNotEqual(layer.origin, draftArchive.origin)
        XCTAssertEqual(layer.images, [image])
        try await model.flush(publish: true)

        let reopened = HandwritingModel(document: file, client: client, directory: root, preferences: preferences)
        reopened.canvas.frame = model.canvas.frame
        await reopened.load()
        XCTAssertEqual(reopened.canvas.imageLayer?.images, [image])
    }

    @MainActor func testDeletingAnOpenHandwritingDocumentRecoversItsMovedImage() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        try await client.write("sync_enable", ImageSyncAccount(account: "handwriting-image-recovery-test"))
        let module: String = try await client.call("create_module", NameArgs(name: "Image recovery"))
        let file = try await HandwritingLayout.whiteboard.create(in: module, client: client)
        let suite = "handwriting.images.\(UUID())"
        let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { preferences.removePersistentDomain(forName: suite) }
        let model = HandwritingModel(document: file, client: client, directory: root, preferences: preferences)
        model.canvas.frame = CGRect(x: 0, y: 0, width: 1000, height: 700)
        await model.load()
        let layer = try XCTUnwrap(model.canvas.imageLayer)
        let provider = NSItemProvider(item: samplePNG() as NSData, typeIdentifier: UTType.png.identifier)
        layer.importImage(from: [provider], at: CGPoint(x: model.canvas.bounds.midX, y: model.canvas.bounds.midY))
        try await layer.finishImport()
        let initial = try XCTUnwrap(layer.images.first)
        try await model.flush(publish: true)

        try await client.write("delete_document", ImageFileID(id: file.id))
        let move = try XCTUnwrap(layer.selectionActions().first { $0.name == "Move right" })
        XCTAssertTrue(move.actionHandler?(move) == true)
        let moved = try XCTUnwrap(layer.images.first)
        XCTAssertNotEqual(moved.frame, initial.frame)

        var dismissed = false
        await model.save(.close, dismiss: { dismissed = true })
        XCTAssertTrue(dismissed)
        XCTAssertNil(model.error)
        XCTAssertTrue(model.recoveredCopy)
        XCTAssertNotEqual(model.document.id, file.id)
        XCTAssertEqual(model.document.name, file.name)
        let stored: ImageFileContent = try await client.call("read_document_content", ImageFileID(id: model.document.id))
        XCTAssertFalse(stored.dirty)
        let bytes = try XCTUnwrap(Data(base64Encoded: stored.base64))
        XCTAssertThrowsError(try HandwritingArchive.decode(bytes, maximumSupportedVersion: .inkOnly)) {
            XCTAssertEqual($0 as? HandwritingArchive.Failure, .unsupportedVersion)
        }
        XCTAssertEqual(try HandwritingArchive.decode(bytes).images, [moved])

        let reopened = HandwritingModel(document: model.document, client: client, directory: root, preferences: preferences)
        reopened.canvas.frame = model.canvas.frame
        await reopened.load()
        XCTAssertEqual(reopened.canvas.imageLayer?.images, [moved])
    }

    @MainActor func testBackgroundSaveKeepsAnImageWhileItsProviderIsStillLoading() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        try await client.write("sync_enable", ImageSyncAccount(account: "handwriting-image-background-test"))
        let module: String = try await client.call("create_module", NameArgs(name: "Background image"))
        let file = try await HandwritingLayout.continuous.create(in: module, client: client)
        let suite = "handwriting.images.\(UUID())"
        let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { preferences.removePersistentDomain(forName: suite) }
        let model = HandwritingModel(document: file, client: client, directory: root, preferences: preferences)
        model.canvas.frame = CGRect(x: 0, y: 0, width: 1000, height: 700)
        await model.load()
        let layer = try XCTUnwrap(model.canvas.imageLayer)
        let gate = AsyncStream<Void>.makeStream()
        defer { gate.continuation.finish() }
        let png = samplePNG()
        let provider = NSItemProvider()
        provider.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { completion in
            Task {
                for await _ in gate.stream { break }
                completion(png, nil)
            }
            return nil
        }
        layer.importImage(from: [provider], at: CGPoint(x: model.canvas.bounds.midX, y: model.canvas.bounds.midY))
        XCTAssertTrue(layer.isImporting)

        var returned = false
        let background = Task {
            await model.save(.background)
            returned = true
        }
        defer { background.cancel() }
        try await Task.sleep(for: .milliseconds(60))
        XCTAssertFalse(returned)
        XCTAssertTrue(layer.images.isEmpty)
        gate.continuation.yield(())
        gate.continuation.finish()
        await background.value

        XCTAssertNil(model.error)
        let image = try XCTUnwrap(layer.images.first)
        let stored: ImageFileContent = try await client.call("read_document_content", ImageFileID(id: file.id))
        XCTAssertFalse(stored.dirty)
        let bytes = try XCTUnwrap(Data(base64Encoded: stored.base64))
        XCTAssertEqual(try HandwritingArchive.decode(bytes).images, [image])
    }

    @MainActor func testCloseSavesExistingEditsWhenTheClipboardTimesOut() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        try await client.write("sync_enable", ImageSyncAccount(account: "handwriting-image-timeout-test"))
        let module: String = try await client.call("create_module", NameArgs(name: "Image timeout"))
        let file = try await HandwritingLayout.continuous.create(in: module, client: client)
        let suite = "handwriting.images.\(UUID())"
        let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { preferences.removePersistentDomain(forName: suite) }
        let model = HandwritingModel(document: file, client: client, directory: root, preferences: preferences)
        model.canvas.frame = CGRect(x: 0, y: 0, width: 1000, height: 700)
        await model.load()
        let layer = try XCTUnwrap(model.canvas.imageLayer)
        let png = samplePNG()
        let working = NSItemProvider(item: png as NSData, typeIdentifier: UTType.png.identifier)
        let centre = CGPoint(x: model.canvas.bounds.midX, y: model.canvas.bounds.midY)
        layer.importImage(from: [working], at: centre)
        try await layer.finishImport()
        let existing = try XCTUnwrap(layer.images.first)
        model.paper = .grid

        let lateResponse = AsyncStream<Void>.makeStream()
        defer { lateResponse.continuation.finish() }
        let lateCallback = expectation(description: "Provider sent its late response")
        let providerProgress = Progress(totalUnitCount: 1)
        providerProgress.isCancellable = true
        let slow = NSItemProvider()
        slow.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { completion in
            Task {
                for await _ in lateResponse.stream {
                    completion(png, nil)
                    lateCallback.fulfill()
                }
            }
            return providerProgress
        }
        layer.importImage(from: [slow], at: centre, acquisitionTimeout: .milliseconds(250))
        XCTAssertTrue(layer.isImporting)

        let dismissed = expectation(description: "Close finished after the clipboard deadline")
        let close = Task { await model.save(.close, dismiss: { dismissed.fulfill() }) }
        defer { close.cancel() }
        await fulfillment(of: [dismissed], timeout: 3)
        XCTAssertFalse(layer.isImporting)
        XCTAssertTrue(providerProgress.isCancelled)
        XCTAssertNil(model.error)
        XCTAssertEqual(model.imageError, DrawingImage.Failure.clipboardTimeout.localizedDescription)

        lateResponse.continuation.yield(())
        lateResponse.continuation.finish()
        await fulfillment(of: [lateCallback], timeout: 3)
        XCTAssertEqual(layer.images, [existing])
        let stored: ImageFileContent = try await client.call("read_document_content", ImageFileID(id: file.id))
        XCTAssertFalse(stored.dirty)
        let archive = try HandwritingArchive.decode(XCTUnwrap(Data(base64Encoded: stored.base64)))
        XCTAssertEqual(archive.paper, .grid)
        XCTAssertEqual(archive.images, [existing])
    }

    func testImageOnlyHandwritingPublishesPreviewAndRestoresWorldCoordinates() throws {
        var photo = try DrawingImage.prepare(samplePNG())
        for layout in HandwritingLayout.allCases {
            let origin = layout == .whiteboard ? CGPoint(x: -11_000, y: 4_000) : .zero
            photo.frame = CGRect(x: origin.x + 100, y: origin.y + 400, width: 300, height: 150)
            let archive = HandwritingArchive(layout: layout, paper: .grid, origin: origin, drawing: PKDrawing(),
                                             images: [photo])
            let bytes = try archive.encoded()
            let decoded = try HandwritingArchive.decode(bytes)
            XCTAssertEqual(decoded.layout, layout)
            XCTAssertEqual(decoded.origin, origin)
            XCTAssertTrue(decoded.drawing.strokes.isEmpty)
            XCTAssertEqual(decoded.images.first?.frame, photo.frame)
            XCTAssertEqual(decoded.images.first?.bytes, photo.bytes)
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: url) }
            try bytes.write(to: url)
            let png = try XCTUnwrap(HandwritingArchive.readThumbnail(at: url.path))
            let bitmap = try XCTUnwrap(UIImage(data: png)?.cgImage)
            XCTAssertEqual(bitmap.width, 176)
            let centre = CGRect(x: bitmap.width / 2, y: bitmap.height / 2, width: 1, height: 1)
            let sample = try XCTUnwrap(bitmap.cropping(to: centre))
            let rgba = try XCTUnwrap(CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                               space: CGColorSpaceCreateDeviceRGB(),
                                               bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            rgba.draw(sample, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            let colour = try XCTUnwrap(rgba.data?.assumingMemoryBound(to: UInt8.self))
            XCTAssertGreaterThan(colour[0], 200)
            XCTAssertLessThan(colour[1], 40)
            XCTAssertLessThan(colour[2], 40)
        }
    }
}
