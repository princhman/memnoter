import PencilKit
import XCTest
@testable import Memnoter

final class HandwritingTests: XCTestCase {
    private struct FileID: Encodable, Sendable { let id: String }
    private struct ImportFile: Encodable, Sendable { let name, path: String }
    private struct RenameFile: Encodable, Sendable { let id, name: String }
    private struct Account: Encodable, Sendable { let account: String }

    private struct Revision: Decodable, Sendable { let contentId: String; let dirty: Bool }

    @MainActor func testPaletteRestoresVariantsAndLeavesPanForDrawing() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
        let document = try await HandwritingLayout.continuous.create(in: module, client: client)
        let model = HandwritingModel(document: document, client: client, directory: root, preferences: .standard)
        await model.load()
        model.canvas.frame = CGRect(x: 0, y: 0, width: 1024, height: 700)
        model.canvas.layoutIfNeeded()
        let clearance = DrawingPalettePlacement.thickness + 2 * DrawingPalettePlacement.inset
        model.canvas.contentOffset.y = -clearance
        XCTAssertEqual(model.canvas.contentOffset.y, -clearance)

        model.selectPaletteTool(.marker)
        model.selectPaletteTool(.objectEraser)
        model.selectPaletteTool(.lasso)
        XCTAssertEqual(model.lastPen, .marker)
        XCTAssertEqual(model.lastEraser, .objectEraser)
        model.navigating = true
        XCTAssertFalse(model.paletteDrawingToolSelected)
        model.selectPaletteTool(model.lastEraser)
        XCTAssertTrue(model.paletteDrawingToolSelected)
        XCTAssertEqual(model.tool, .objectEraser)
        XCTAssertTrue(model.canvas.drawingGestureRecognizer.isEnabled)

        model.navigating = true
        model.selectPaletteInk(.blue, pen: model.lastPen)
        XCTAssertTrue(model.paletteDrawingToolSelected)
        XCTAssertEqual(model.tool, .marker)
        XCTAssertEqual(model.ink, .blue)
        model.selectPaletteTool(.eraser)
        model.activeWidth = 28
        XCTAssertEqual(model.eraserWidth, 28)
        XCTAssertEqual(model.inkWidth, 3)
    }

    @MainActor func testReopeningRestoresValidatedHandwritingToolPreferences() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let suite = "handwriting.test.\(UUID())"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
        let continuous = try await HandwritingLayout.continuous.create(in: module, client: client)
        let whiteboard = try await HandwritingLayout.whiteboard.create(in: module, client: client)
        let noteTools = DrawingToolPreferences(defaults: defaults, namespace: "drawing")
        noteTools.tool = .pencil
        noteTools.ink = .red
        noteTools.inkWidth = 2
        noteTools.eraserWidth = 12
        let model = HandwritingModel(document: continuous, client: client, directory: root, preferences: defaults)
        await model.load()
        model.selectPaletteTool(.marker)
        model.ink = .purple
        model.inkWidth = 6.5
        model.eraserWidth = 35
        try await model.flush()

        for document in [continuous, whiteboard] {
            let reopened = HandwritingModel(document: document, client: client, directory: root, preferences: defaults)
            await reopened.load()
            XCTAssertEqual(reopened.tool, .marker)
            XCTAssertEqual(reopened.lastPen, .marker)
            XCTAssertEqual(reopened.ink, .purple)
            XCTAssertEqual(reopened.inkWidth, 6.5)
            XCTAssertEqual(reopened.eraserWidth, 35)
        }
        XCTAssertEqual(noteTools.tool, .pencil)
        XCTAssertEqual(noteTools.ink, .red)
        XCTAssertEqual(noteTools.inkWidth, 2)
        XCTAssertEqual(noteTools.eraserWidth, 12)

        defaults.set("invalid", forKey: "handwriting.tool")
        defaults.set("invalid", forKey: "handwriting.ink")
        defaults.set(Double.nan, forKey: "handwriting.width")
        defaults.set(400, forKey: "handwriting.eraserWidth")
        let invalid = HandwritingModel(document: continuous, client: client, directory: root, preferences: defaults)
        XCTAssertEqual(invalid.tool, .pen)
        XCTAssertEqual(invalid.ink, .black)
        XCTAssertEqual(invalid.inkWidth, 3)
        XCTAssertEqual(invalid.eraserWidth, 80)
    }

    @MainActor func testScratchErasureIsOneUndoStepInBothLayoutsAfterAWhiteboardShift() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let suite = "handwriting.test.\(UUID())"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
        for layout in HandwritingLayout.allCases {
            let document = try await layout.create(in: module, client: client)
            let model = HandwritingModel(document: document, client: client, directory: root, preferences: defaults)
            let canvas = model.canvas
            canvas.frame = CGRect(x: 0, y: 0, width: 1024, height: 700)
            await model.load()
            let x: CGFloat = layout == .whiteboard ? 200 : 280
            canvas.drawing = PKDrawing(strokes: [stroke(x: x, y: 400), stroke(x: x + 250, y: 400)])
            model.canvasViewDrawingDidChange(canvas)
            if layout == .whiteboard {
                canvas.contentOffset = CGPoint(x: 8, y: 1200)
                model.scrollViewDidEndDecelerating(canvas)
                let deadline = ContinuousClock.now + .seconds(4)
                while canvas.contentOffset.x < 1000 && ContinuousClock.now < deadline {
                    try await Task.sleep(for: .milliseconds(10))
                }
                XCTAssertGreaterThan(canvas.contentOffset.x, 1000)
            }
            let before = canvas.drawing
            let target = try XCTUnwrap(before.strokes.first)
            let point = try XCTUnwrap(target.path.first).location.applying(target.transform)
            let scratch = (0..<12).map { step in
                PKStrokePoint(location: CGPoint(x: point.x + (step.isMultiple(of: 2) ? -12 : 56),
                                               y: point.y - 10 + CGFloat(step) * 2),
                              timeOffset: Double(step) * 0.04, size: CGSize(width: 5, height: 5),
                              opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
            }
            XCTAssertTrue(model.canUseInputShortcut)
            model.canvasViewDidBeginUsingTool(canvas)
            XCTAssertFalse(model.canUseInputShortcut)
            model.undo()
            XCTAssertEqual(canvas.drawing, before)
            canvas.drawing.append(PKDrawing(strokes: [
                PKStroke(ink: target.ink, path: PKStrokePath(controlPoints: scratch, creationDate: Date()))
            ]))
            model.canvasViewDrawingDidChange(canvas)
            model.canvasViewDidEndUsingTool(canvas)
            try await model.flush()
            let erased = canvas.drawing
            // PencilKit assigns a different identity to each newly built drawing.
            XCTAssertEqual(erased.strokes.count, 1)
            XCTAssertEqual(erased.strokes.first?.renderBounds, before.strokes.last?.renderBounds)
            model.undo()
            XCTAssertEqual(canvas.drawing.strokes.map(\.renderBounds), before.strokes.map(\.renderBounds),
                           "One undo restores the erased ink and removes the scratch")
            model.redo()
            XCTAssertEqual(canvas.drawing.strokes.map(\.renderBounds), erased.strokes.map(\.renderBounds))
            try await model.flush()
        }
    }

    @MainActor func testDeadlineSavesCompletedInkWhileAnotherStrokeIsActive() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
        let document = try await HandwritingLayout.whiteboard.create(in: module, client: client)
        let model = HandwritingModel(document: document, client: client, directory: root,
                                     preferences: .standard, maximumSaveDelay: .milliseconds(60))
        await model.load()
        model.canvas.drawing = PKDrawing(strokes: [stroke(x: 4120, y: 4130)])
        model.canvasViewDrawingDidChange(model.canvas)
        model.canvasViewDidBeginUsingTool(model.canvas)
        defer { model.canvasViewDidEndUsingTool(model.canvas) }

        let deadline = ContinuousClock.now + .seconds(4)
        while ContinuousClock.now < deadline {
            let saved: Revision = try await client.call("read_document_content", FileID(id: document.id))
            if saved.contentId != document.contentId {
                XCTAssertTrue(saved.dirty)
                XCTAssertTrue(model.usingTool)
                return
            }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("Completed ink did not reach durable storage while drawing continued")
    }

    @MainActor func testFailedSaveRecoversInkAfterReopening() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
        let document = try await HandwritingLayout.continuous.create(in: module, client: client)
        let model = HandwritingModel(document: document, client: client, directory: root, preferences: .standard)
        await model.load()
        let ink = PKDrawing(strokes: [stroke(x: 80, y: 140)])
        model.canvas.drawing = ink
        model.canvasViewDrawingDidChange(model.canvas)

        // Keep the recovery folder writable while making the managed asset
        // directory temporarily unwritable, including for a privileged runner.
        let files = root.appendingPathComponent("files")
        let parked = root.appendingPathComponent("parked-files")
        try FileManager.default.moveItem(at: files, to: parked)
        try Data().write(to: files)
        do {
            try await model.flush()
            XCTFail("Saving to the blocked asset directory should fail")
        } catch {
            XCTAssertTrue(model.canCloseWithRecovery)
        }
        try FileManager.default.removeItem(at: files)
        try FileManager.default.moveItem(at: parked, to: files)

        let reopened = HandwritingModel(document: document, client: client, directory: root, preferences: .standard)
        await reopened.load()
        XCTAssertEqual(reopened.canvas.drawing, ink)
        try await reopened.flush()
        let path: String = try await client.call("document_path", FileID(id: document.id))
        XCTAssertEqual(try HandwritingArchive.decode(Data(contentsOf: URL(fileURLWithPath: path))).drawing, ink)
    }

    @MainActor func testDeletedDocumentRestoresInkWithItsNameAndOnlyCreatesOneCopy() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let name = "Vectors / practice.tex"
        let ink = PKDrawing(strokes: [stroke(x: 100, y: 200)])

        for deleteModule in [false, true] {
            let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
            let original = try await HandwritingLayout.continuous.create(in: module, client: client)
            try await client.write("rename_document", RenameFile(id: original.id, name: name))
            let before: [LibraryDocument] = try await client.call("list_documents", Empty())
            let renamed = try XCTUnwrap(before.first { $0.id == original.id })
            let model = HandwritingModel(document: renamed, client: client, directory: root, preferences: .standard)
            await model.load()
            model.canvas.drawing = ink
            model.canvasViewDrawingDidChange(model.canvas)

            if deleteModule {
                try await client.write("delete_module", ModuleArgs(moduleId: module))
            } else {
                try await client.write("delete_document", FileID(id: original.id))
            }
            let recoveryDraft = DrawingDraftStore(directory: root, moduleId: "handwriting:\(original.id)")
            let files = root.appendingPathComponent("files")
            let parked = root.appendingPathComponent("parked-files")
            try FileManager.default.moveItem(at: files, to: parked)
            try Data().write(to: files)
            await model.save(.checkpoint)
            XCTAssertNotNil(model.error)
            XCTAssertTrue(model.canCloseWithRecovery, "Files can restore the draft of a deleted document")
            let retained = try await recoveryDraft.load()
            XCTAssertNotNil(retained, "Keep the old draft until the replacement is durable")
            try FileManager.default.removeItem(at: files)
            try FileManager.default.moveItem(at: parked, to: files)

            await HandwritingEditor.retryAfterSaveAlert(model: model, dismiss: { XCTFail("An autosave retry must leave the editor open") })
            XCTAssertNil(model.error)
            XCTAssertTrue(model.recoveredCopy)
            XCTAssertNotEqual(model.document.id, original.id)
            XCTAssertEqual(model.document.name, name)
            XCTAssertEqual(model.document.moduleId, deleteModule ? "" : module)
            let removed = try await recoveryDraft.load()
            XCTAssertNil(removed)
            try await model.flush(publish: true)
            let after: [LibraryDocument] = try await client.call("list_documents", Empty())
            XCTAssertEqual(Set(after.map(\.id)), Set(before.filter { $0.id != original.id }.map(\.id) + [model.document.id]))
            let reopened = HandwritingModel(document: model.document, client: client, directory: root, preferences: .standard)
            await reopened.load()
            XCTAssertEqual(reopened.canvas.drawing, ink)
        }
    }

    @MainActor func testFilesRestoresTheDraftOfADeletedDocumentOnceItsEditorCloses() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
        let original = try await HandwritingLayout.whiteboard.create(in: module, client: client)
        try await client.write("rename_document", RenameFile(id: original.id, name: "Vectors.memink"))
        let listed: [LibraryDocument] = try await client.call("list_documents", Empty())
        let model = HandwritingModel(document: try XCTUnwrap(listed.first), client: client, directory: root, preferences: .standard)
        await model.load()
        let ink = PKDrawing(strokes: [stroke(x: 4100, y: 4200)])
        let photo = UIGraphicsImageRenderer(size: CGSize(width: 80, height: 60)).pngData { context in
            UIColor.blue.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 80, height: 60))
        }
        var image = try DrawingImage.prepare(photo)
        image.frame = CGRect(x: 20, y: 30, width: 80, height: 60)
        model.canvas.imageLayer?.restore([image])
        let inkOrigin = try XCTUnwrap(model.canvas.imageLayer?.origin)
        model.canvas.drawing = ink
        model.canvasViewDrawingDidChange(model.canvas)

        // Neither the original nor a replacement can be stored.
        try await client.write("delete_document", FileID(id: original.id))
        let files = root.appendingPathComponent("files")
        let parked = root.appendingPathComponent("parked-files")
        try FileManager.default.moveItem(at: files, to: parked)
        try Data().write(to: files)
        await model.save(.checkpoint)
        XCTAssertNotNil(model.error)
        do {
            model.closed()
            try await Task.sleep(for: .milliseconds(100))
            try await HandwritingRecovery.restore(in: root, client: client)
            XCTFail("The replacement cannot be stored yet")
        } catch {}
        try FileManager.default.removeItem(at: files)
        try FileManager.default.moveItem(at: parked, to: files)

        // Two Files windows can ask at the same time.
        async let first: Void = HandwritingRecovery.restore(in: root, client: client)
        async let second: Void = HandwritingRecovery.restore(in: root, client: client)
        _ = try await (first, second)
        try await HandwritingRecovery.restore(in: root, client: client)
        let restored: [LibraryDocument] = try await client.call("list_documents", Empty())
        XCTAssertEqual(restored.map(\.name), ["Vectors.memink"])
        XCTAssertEqual(restored.first?.moduleId, module)
        let reopened = HandwritingModel(document: try XCTUnwrap(restored.first), client: client, directory: root, preferences: .standard)
        await reopened.load()
        // Reopening can recentre the workspace, so compare board positions.
        let origin = try XCTUnwrap(reopened.canvas.imageLayer?.origin)
        XCTAssertEqual(reopened.canvas.drawing.strokes.count, 1)
        XCTAssertEqual(reopened.canvas.drawing.bounds.midX + origin.x, ink.bounds.midX + inkOrigin.x, accuracy: 1)
        XCTAssertEqual(reopened.canvas.imageLayer?.images, [image])

        // An open editor owns its draft, even while its document is missing.
        reopened.paper = .grid
        reopened.canvas.drawing = PKDrawing(strokes: [stroke(x: 4000, y: 4000)])
        reopened.canvasViewDrawingDidChange(reopened.canvas)
        try await client.write("delete_document", FileID(id: reopened.document.id))
        try FileManager.default.moveItem(at: files, to: parked)
        try Data().write(to: files)
        await reopened.save(.checkpoint)
        try FileManager.default.removeItem(at: files)
        try FileManager.default.moveItem(at: parked, to: files)
        try await HandwritingRecovery.restore(in: root, client: client)
        let untouched: [LibraryDocument] = try await client.call("list_documents", Empty())
        XCTAssertTrue(untouched.isEmpty)
    }

    @MainActor func testFilesRestoresADraftOverTheFileLimitAsInkAndImages() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let photo = UIGraphicsImageRenderer(size: CGSize(width: 80, height: 60)).jpegData(withCompressionQuality: 0.8) { context in
            UIColor.blue.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 80, height: 60))
        }
        // A JPEG reader ignores what follows the image, so padding makes it large.
        let bytes = photo + Data(count: 2_090_000)
        let images = (0..<20).map { index in
            DrawingImage(id: UUID(), frame: CGRect(x: index * 90, y: 30, width: 80, height: 60),
                         bytes: bytes, pixelSize: CGSize(width: 80, height: 60))
        }
        // PencilKit packs repeated ink, so every point is different.
        let drawing = PKDrawing(strokes: (0..<1_000).map { _ in
            let points = (0..<2_000).map { index in
                PKStrokePoint(location: CGPoint(x: .random(in: 4000...4600), y: .random(in: 4000...4600)), timeOffset: Double(index) / 240,
                              size: CGSize(width: 3, height: 3), opacity: 1, force: .random(in: 0...1), azimuth: 0, altitude: .pi / 2)
            }
            return PKStroke(ink: PKInk(.pen, color: .black), path: PKStrokePath(controlPoints: points, creationDate: Date()))
        })
        let archive = HandwritingArchive(layout: .whiteboard, paper: .grid, origin: .zero, drawing: drawing, images: images)
        XCTAssertThrowsError(try archive.encoded(includePreview: false)) {
            XCTAssertEqual($0 as? HandwritingArchive.Failure, .tooLarge)
        }
        let draft = DrawingDraftStore(directory: root, moduleId: "handwriting:gone")
        let recovery = HandwritingArchive.Recovery(base: "base", name: "Board.memink", moduleId: "gone")
        try await draft.save(archive.recoveryBytes(ink: drawing.dataRepresentation(), recovery), images: images, revision: 1)

        try await HandwritingRecovery.restore(in: root, client: client)
        try await HandwritingRecovery.restore(in: root, client: client)
        let restored: [LibraryDocument] = try await client.call("list_documents", Empty())
        XCTAssertEqual(Set(restored.map(\.name)), ["Board.memink", "Images from Board.memink"])
        XCTAssertEqual(restored.count, 2)
        for document in restored {
            let model = HandwritingModel(document: document, client: client, directory: root, preferences: .standard)
            await model.load()
            XCTAssertNil(model.error)
            let isInk = document.name == "Board.memink"
            XCTAssertEqual(model.canvas.drawing.strokes.count, isInk ? 1_000 : 0)
            XCTAssertEqual(model.canvas.imageLayer?.images.count, isInk ? 0 : 20)
        }
    }

    @MainActor func testCloseAndBackgroundCaptureFinalStrokeAfterToolEnd() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))

        for (layout, intent) in [(HandwritingLayout.continuous, HandwritingModel.SaveIntent.close), (.whiteboard, .background)] {
            let document = try await layout.create(in: module, client: client)
            let model = HandwritingModel(document: document, client: client, directory: root, preferences: .standard)
            await model.load()
            let canvas = model.canvas
            canvas.delegate = nil // Deliver tool end before PencilKit posts its final drawing change.
            let first = stroke(x: 200, y: 300)
            canvas.drawing = PKDrawing(strokes: [first])
            model.canvasViewDrawingDidChange(canvas)
            model.canvasViewDidBeginUsingTool(canvas)
            model.canvasViewDidEndUsingTool(canvas)
            model.undo()
            XCTAssertEqual(canvas.drawing.strokes.count, 1, "History must wait for the ending stroke")
            let finished = PKDrawing(strokes: [first, stroke(x: 300, y: 400)])
            canvas.drawing = finished

            var dismissed = false
            await model.save(intent, dismiss: { dismissed = true })
            XCTAssertNil(model.error)
            XCTAssertEqual(dismissed, intent == .close)
            let path: String = try await client.call("document_path", FileID(id: document.id))
            XCTAssertEqual(try HandwritingArchive.decode(Data(contentsOf: URL(fileURLWithPath: path))).drawing, finished)
        }
    }

    @MainActor func testBackgroundSaveWaitsForAnActiveStrokeAndItsFinalChange() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
        let document = try await HandwritingLayout.continuous.create(in: module, client: client)
        let model = HandwritingModel(document: document, client: client, directory: root, preferences: .standard)
        await model.load()
        let canvas = model.canvas
        canvas.delegate = nil
        model.canvasViewDidBeginUsingTool(canvas)

        let backgroundSave = Task { await model.save(.background) }
        try await Task.sleep(for: .milliseconds(80))
        model.canvasViewDidEndUsingTool(canvas)
        let finished = PKDrawing(strokes: [stroke(x: 220, y: 320)])
        canvas.drawing = finished
        model.canvasViewDrawingDidChange(canvas)

        await backgroundSave.value
        XCTAssertNil(model.error)
        let path: String = try await client.call("document_path", FileID(id: document.id))
        XCTAssertEqual(try HandwritingArchive.decode(Data(contentsOf: URL(fileURLWithPath: path))).drawing, finished)
    }

    @MainActor func testBackgroundSaveTimesOutAndKeepsInkIfToolEndIsMissing() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
        let document = try await HandwritingLayout.whiteboard.create(in: module, client: client)
        let model = HandwritingModel(document: document, client: client, directory: root, preferences: .standard)
        await model.load()
        let canvas = model.canvas
        canvas.delegate = nil
        model.canvasViewDidBeginUsingTool(canvas)
        let visible = PKDrawing(strokes: [stroke(x: 4200, y: 4200)])
        canvas.drawing = visible
        model.canvasViewDrawingDidChange(canvas)

        let started = ContinuousClock.now
        let watchdog = Task {
            do { try await Task.sleep(for: .seconds(3)) } catch { return }
            XCTFail("Background save waited for a tool-end callback that never arrived")
            model.canvasViewDidEndUsingTool(canvas)
        }
        defer { watchdog.cancel() }
        await model.save(.background)
        XCTAssertLessThan(started.duration(to: .now), .seconds(3))
        XCTAssertNil(model.error)
        let path: String = try await client.call("document_path", FileID(id: document.id))
        XCTAssertEqual(try HandwritingArchive.decode(Data(contentsOf: URL(fileURLWithPath: path))).drawing, visible)
    }

    @MainActor func testRetryAlertActionPublishesAndFinishesCloseOnlyWhenRequested() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        try await client.write("sync_enable", Account(account: "handwriting-retry-test"))
        let module: String = try await client.call("create_module", NameArgs(name: "Ink"))
        for intent in [HandwritingModel.SaveIntent.close, .background] {
            let document = try await HandwritingLayout.whiteboard.create(in: module, client: client)
            let first = HandwritingModel(document: document, client: client, directory: root, preferences: .standard)
            await first.load()
            let firstInk = PKDrawing(strokes: [stroke(x: 4120, y: 4130)])
            first.canvas.drawing = firstInk
            first.canvasViewDrawingDidChange(first.canvas)
            try await first.flush()

            let second = HandwritingModel(document: document, client: client, directory: root, preferences: .standard)
            await second.load()
            let secondInk = PKDrawing(strokes: [stroke(x: 4230, y: 4280), stroke(x: 4270, y: 4280)])
            second.canvas.drawing = secondInk
            second.canvasViewDrawingDidChange(second.canvas)
            try await second.flush()

            var dismissed = false
            await first.save(intent, dismiss: { dismissed = true })
            XCTAssertFalse(dismissed)
            XCTAssertTrue(first.error?.contains("changed elsewhere") == true)
            first.error = nil // SwiftUI dismisses the alert before running its Retry action.
            await HandwritingEditor.retryAfterSaveAlert(model: first, dismiss: { dismissed = true })
            XCTAssertEqual(dismissed, intent == .close)
            XCTAssertNil(first.error)
            XCTAssertTrue(first.recoveredCopy)
            let copy = FileID(id: first.document.id)
            let published: Revision = try await client.call("read_document_content", copy)
            XCTAssertFalse(published.dirty, "Retry must publish the recovered ink for either intent")
            let originalPath: String = try await client.call("document_path", FileID(id: document.id))
            let copyPath: String = try await client.call("document_path", copy)
            XCTAssertEqual(try HandwritingArchive.decode(Data(contentsOf: URL(fileURLWithPath: originalPath))).drawing, secondInk)
            XCTAssertEqual(try HandwritingArchive.decode(Data(contentsOf: URL(fileURLWithPath: copyPath))).drawing, firstInk)
        }
    }

    @MainActor func testBothLayoutsRoundTripThroughFilesAndRestoreViewport() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let moduleId: String = try await client.call("create_module", NameArgs(name: "Handwriting"))
        let suite = "handwriting.test.\(UUID())"
        let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { preferences.removePersistentDomain(forName: suite) }

        for layout in HandwritingLayout.allCases {
            let document = try await layout.create(in: moduleId, client: client)
            let model = HandwritingModel(document: document, client: client, directory: root, preferences: preferences)
            let canvas = model.canvas
            canvas.frame = CGRect(x: 0, y: 0, width: 1000, height: 700)
            await model.load()
            XCTAssertEqual(model.layout, layout)

            let point = layout == .continuous ? CGPoint(x: 280, y: 1_010_000) : CGPoint(x: 4150, y: 4210)
            canvas.drawing = PKDrawing(strokes: [stroke(x: point.x, y: point.y)])
            model.canvasViewDrawingDidChange(canvas)
            XCTAssertTrue(model.canUndo)
            model.undo()
            XCTAssertTrue(canvas.drawing.strokes.isEmpty)
            model.redo()
            XCTAssertEqual(canvas.drawing.strokes.count, 1)
            let paper: DrawingPaperStyle = layout == .continuous ? .grid : .blank
            model.paper = paper
            canvas.layoutIfNeeded()
            if layout == .whiteboard {
                canvas.setZoomScale(0.75, animated: false)
                canvas.contentOffset = CGPoint(x: 8, y: 1200)
                model.scrollViewDidEndDecelerating(canvas)
                // PencilKit can receive a new stroke before an in-flight
                // rebase finishes. Its older snapshot must never replace it.
                model.canvasViewDidBeginUsingTool(canvas)
                canvas.drawing.append(PKDrawing(strokes: [stroke(x: 120, y: 1710)]))
                model.canvasViewDrawingDidChange(canvas)
                model.canvasViewDidEndUsingTool(canvas)
                let deadline = ContinuousClock.now + .seconds(5)
                while canvas.contentOffset.x < 1000 && ContinuousClock.now < deadline {
                    try await Task.sleep(for: .milliseconds(10))
                }
                XCTAssertGreaterThan(canvas.contentOffset.x, 1000)
            } else {
                canvas.contentOffset = CGPoint(x: 0, y: 1_009_700 * canvas.zoomScale)
            }

            try await model.flush()
            let path: String = try await client.call("document_path", FileID(id: document.id))
            let archive = try HandwritingArchive.decode(Data(contentsOf: URL(fileURLWithPath: path)))
            XCTAssertEqual(archive.layout, layout)
            XCTAssertEqual(archive.paper, paper)
            let expectedStrokes = layout == .whiteboard ? 2 : 1
            XCTAssertEqual(archive.drawing.strokes.count, expectedStrokes)
            XCTAssertNotNil(try HandwritingArchive.readThumbnail(at: path))
            let viewport = try XCTUnwrap(archive.viewport)
            if layout == .whiteboard {
                XCTAssertLessThan(archive.origin.x, -7000, "Panning to the workspace edge must shift the world origin")
                XCTAssertEqual(try XCTUnwrap(archive.drawing.strokes.first).renderBounds.midX + archive.origin.x,
                               point.x - DrawingCanvas.whiteboardExtent / 2 + 20, accuracy: 2)
            } else {
                XCTAssertGreaterThan(viewport.y, 1_000_000)
                XCTAssertEqual(archive.drawing.bounds.midY, point.y, accuracy: 10)
            }

            let files: [LibraryDocument] = try await client.call("list_documents", Empty())
            let record = try XCTUnwrap(files.first { $0.id == document.id })
            XCTAssertEqual(record.kind, "handwriting")
            XCTAssertNotEqual(record.contentId, document.contentId)
            let reopened = HandwritingModel(document: record, client: client, directory: root, preferences: preferences)
            reopened.canvas.frame = canvas.frame
            await reopened.load()
            XCTAssertEqual(reopened.canvas.drawing.strokes.count, expectedStrokes)
            XCTAssertEqual(reopened.paper, paper)
            XCTAssertEqual(reopened.canvas.zoomScale, canvas.zoomScale, accuracy: 0.001)
            XCTAssertEqual(reopened.canvas.contentOffset.x, canvas.contentOffset.x, accuracy: 1)
            XCTAssertEqual(reopened.canvas.contentOffset.y, canvas.contentOffset.y, accuracy: 1)
        }
    }

    @MainActor func testWhiteboardFrameIntervalsWith4800Strokes() async throws {
        let deadline = ContinuousClock.now + .seconds(8)
        while UIApplication.shared.connectedScenes.isEmpty && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let previous = scene?.keyWindow
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: CGRect(x: 0, y: 0, width: 1100, height: 780))
        let host = UIViewController()
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil; previous?.makeKey() }

        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try await CoreClient.open(root)
        let strokes = (0..<4800).map { index in
            stroke(x: 420 + CGFloat(index % 120) * 41, y: 3320 + CGFloat(index / 120) * 34,
                   color: [.black, .systemBlue, .systemGreen, .systemPurple][(index / 120) % 4])
        }
        let archive = HandwritingArchive(layout: .whiteboard, paper: .blank,
                                         origin: CGPoint(x: -4096, y: -4096), drawing: PKDrawing(strokes: strokes), images: [])
        let file = root.appendingPathComponent("Dense whiteboard.memink")
        let bytes = try await Task.detached(priority: .utility) { try archive.encoded() }.value
        try bytes.write(to: file)
        let attachment = XCTAttachment(data: bytes, uniformTypeIdentifier: "public.data")
        attachment.name = "Dense whiteboard.memink"
        attachment.lifetime = .keepAlways
        add(attachment)
        let suite = "handwriting.frame-test.\(UUID())"
        let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { preferences.removePersistentDomain(forName: suite) }
        for run in 1...3 {
            let document: LibraryDocument = try await client.call("add_document", ImportFile(name: file.lastPathComponent, path: file.path))
            let model = HandwritingModel(document: document, client: client, directory: root, preferences: preferences)
            let canvas = model.canvas
            host.view.layoutIfNeeded()
            canvas.frame = host.view.bounds
            host.view.addSubview(canvas)
            defer { canvas.removeFromSuperview() }
            await model.load()
            XCTAssertEqual(model.layout, .whiteboard)
            canvas.layoutIfNeeded()
            let initial = canvas.contentOffset
            // Allow attachment and the first visible PencilKit tiles to complete.
            try await Task.sleep(for: .seconds(2))
            let warmed = FrameSamples()
            warmed.start()
            try await Task.sleep(for: .milliseconds(350))
            warmed.stop()

            let pan = FrameSamples()
            pan.start()
            for x in [initial.x + 520, initial.x - 320, initial.x - 1150, initial.x - 2200, 10] {
                canvas.setContentOffset(CGPoint(x: x, y: initial.y), animated: true)
                try await Task.sleep(for: .milliseconds(460))
            }
            let beforeShift = canvas.contentOffset
            let shiftStart = CACurrentMediaTime()
            model.scrollViewDidEndDecelerating(canvas)
            canvas.layoutIfNeeded()
            let shiftMs = (CACurrentMediaTime() - shiftStart) * 1000
            let shiftDeadline = ContinuousClock.now + .seconds(5)
            while canvas.contentOffset.x < 1500 && ContinuousClock.now < shiftDeadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            try await Task.sleep(for: .milliseconds(450))
            pan.stop()
            XCTAssertLessThan(beforeShift.x, 25)
            XCTAssertGreaterThan(canvas.contentOffset.x, 1500, "The long pan must cross an origin shift")

            let zoom = FrameSamples()
            zoom.start()
            for scale in [1.55, 0.8, 1.4, 1.0] {
                let center = CGPoint(x: canvas.bounds.midX / canvas.zoomScale, y: canvas.bounds.midY / canvas.zoomScale)
                let width = canvas.bounds.width / scale
                let height = canvas.bounds.height / scale
                canvas.zoom(to: CGRect(x: center.x - width / 2, y: center.y - height / 2, width: width, height: height), animated: true)
                try await Task.sleep(for: .milliseconds(460))
            }
            zoom.stop()

            let writing = FrameSamples()
            writing.start()
            for index in 0..<12 {
                let x = canvas.bounds.midX / canvas.zoomScale + CGFloat(index) * 8
                let y = canvas.bounds.midY / canvas.zoomScale + 120
                model.canvasViewDidBeginUsingTool(canvas)
                canvas.drawing.append(PKDrawing(strokes: [stroke(x: x, y: y)]))
                model.canvasViewDrawingDidChange(canvas)
                model.canvasViewDidEndUsingTool(canvas)
                try await Task.sleep(for: .milliseconds(100))
            }
            writing.stop()
            print("HANDWRITING FRAMES run \(run) | idle \(warmed.summary) | pan \(pan.summary) | shift submission \(String(format: "%.2f", shiftMs)) ms | zoom \(zoom.summary) | writing \(writing.summary)")
            XCTAssertGreaterThan(pan.intervals.count, 15)
            XCTAssertGreaterThan(zoom.intervals.count, 15)
            XCTAssertGreaterThan(writing.intervals.count, 10)
            try await model.flush()
        }
    }

    private func stroke(x: CGFloat, y: CGFloat, color: UIColor = .black) -> PKStroke {
        let points = (0..<6).map { step in
            PKStrokePoint(location: CGPoint(x: x + CGFloat(step) * 8, y: y + sin(CGFloat(step)) * 5),
                          timeOffset: Double(step) * 0.02, size: CGSize(width: 3, height: 3),
                          opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        return PKStroke(ink: PKInk(.monoline, color: color), path: PKStrokePath(controlPoints: points, creationDate: Date()))
    }
}

@MainActor private final class FrameSamples {
    private var link: CADisplayLink?
    private var last: CFTimeInterval?
    private(set) var intervals: [Double] = []

    func start() {
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func stop() { link?.invalidate(); link = nil }

    @objc private func tick(_ link: CADisplayLink) {
        if let last { intervals.append((link.timestamp - last) * 1000) }
        last = link.timestamp
    }

    var summary: String {
        let sorted = intervals.sorted()
        guard let max = sorted.last else { return "no samples" }
        let p50 = sorted[sorted.count / 2]
        let p95 = sorted[Int(Double(sorted.count - 1) * 0.95)]
        return String(format: "n=%d, p50=%.2f ms, p95=%.2f ms, max=%.2f ms, >20 ms=%d",
                      sorted.count, p50, p95, max, sorted.filter { $0 > 20 }.count)
    }
}
