import SwiftUI
import UniformTypeIdentifiers

/// Files the picker accepts; core `add_document` detects the kind from the bytes.
/// A `.zip` keeps its name so core unpacks it as a LaTeX project, and a folder is
/// packed by core as a LaTeX project. Word 97-2003 `.doc` and PowerPoint 97-2003
/// `.ppt` are converted by shared-ui's desktop converters before core stores them.
enum DocumentImport {
    static let contentTypes: [UTType] = [.pdf, .zip, .folder]
        + ["docx", "pptx", "tex", "md", "markdown", "doc", "ppt", "memink"].compactMap { UTType(filenameExtension: $0) }

    /// Matches shared-ui `convertDocToDocx` and `convertPptToPptx`, checked before the
    /// bytes cross into the web view.
    private static let conversionLimits = ["doc": 32 * 1024 * 1024, "ppt": 50 * 1024 * 1024]

    static func needsEditor(_ url: URL) -> Bool { conversionLimits[url.pathExtension.lowercased()] != nil }

    /// What one picked file produced: conversion warnings shown after a successful import.
    struct Outcome { var warnings: [String] = [] }

    /// Stores one picked file or folder in the module. Call while the file's security grant is live.
    @MainActor static func store(_ url: URL, in moduleId: String?, client: CoreClient, session: WebSession?) async throws -> Outcome {
        let kind = url.pathExtension.lowercased()
        let directory = try url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true
        guard !directory, let limit = conversionLimits[kind] else {
            // Rust reads and bounds the file (or packs the folder) itself, so file
            // bytes never expand into a JSON number array.
            try await client.write("add_document", DocumentPathArgs(moduleId: moduleId, path: url.path))
            return Outcome()
        }
        let label = ".\(kind)"
        guard let session, session.ready else {
            throw ImportError("Converting \(label) files needs the editor. Wait until it has loaded, then import again.")
        }
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard size <= limit else {
            throw ImportError("This file is larger than the \(limit / 1024 / 1024) MB limit for converting \(label) files. Save it as .\(kind)x first.")
        }
        let source = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: url) }.value
        guard source.count <= limit else { throw ImportError("This file is larger than the \(limit / 1024 / 1024) MB conversion limit.") }
        let reply: Any?
        do {
            reply = try await session.callEditor(.convertLegacyDocument, ["name": url.lastPathComponent, "base64": source.base64EncodedString()], parameters: ["name", "base64"])
        } catch { throw ImportError(scriptMessage(error)) }
        guard let reply = reply as? [String: Any], let name = reply["name"] as? String,
              let encoded = reply["base64"] as? String, let converted = Data(base64Encoded: encoded) else {
            throw ImportError("The \(label) file could not be converted.")
        }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        // Keep only the last path component, so a crafted name cannot leave the folder.
        let target = folder.appendingPathComponent((name as NSString).lastPathComponent)
        try converted.write(to: target)
        try await client.write("add_document", DocumentPathArgs(moduleId: moduleId, path: target.path))
        return Outcome(warnings: reply["warnings"] as? [String] ?? [])
    }

    /// A conversion error's own message, without WebKit's generic exception text.
    private static func scriptMessage(_ error: Error) -> String {
        let message = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
        return message.hasPrefix("Error: ") ? String(message.dropFirst(7)) : message
    }

    struct ImportError: LocalizedError {
        let message: String
        init(_ message: String) { self.message = message }
        var errorDescription: String? { message }
    }
}

/// The editable kinds desktop can create, with desktop's names and templates.
enum NewDocumentKind: String, CaseIterable, Identifiable, Sendable {
    case docx, pptx, latex

    var id: String { rawValue }

    var label: String {
        switch self {
        case .docx: "New document"
        case .pptx: "New presentation"
        case .latex: "New LaTeX file"
        }
    }

    var symbol: String {
        switch self {
        case .docx: "doc.richtext"
        case .pptx: "rectangle.on.rectangle"
        case .latex: "function"
        }
    }

    fileprivate var fileName: String {
        switch self {
        case .docx: "Untitled document.docx"
        case .pptx: "Untitled presentation.pptx"
        case .latex: "Untitled article.tex"
        }
    }

    /// Word and PowerPoint reuse shared-ui's `src/assets/blank.*`, bundled by project.yml.
    /// LaTeX matches `blankProject()` in shared-ui `lib/latex/archive.ts`; core packs a loose .tex.
    fileprivate func template() throws -> Data {
        switch self {
        case .docx, .pptx:
            guard let url = Bundle.main.url(forResource: "blank", withExtension: rawValue) else {
                throw CocoaError(.fileReadNoSuchFile)
            }
            return try Data(contentsOf: url)
        case .latex:
            return Data(#"""
            \documentclass{article}
            \usepackage{graphicx}
            \title{Untitled article}
            \author{Author}
            \begin{document}
            \maketitle
            \section{Introduction}
            Write your article here.
            \begin{equation}
            E = mc^2
            \end{equation}

            \end{document}

            """#.utf8)
        }
    }

    /// Stores a blank document in the module through the same core command as an import.
    @MainActor func create(in moduleId: String?, client: CoreClient) async throws -> LibraryDocument {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent(fileName)
        try template().write(to: url)
        let document: LibraryDocument = try await client.call("add_document", DocumentPathArgs(moduleId: moduleId, path: url.path))
        NotificationCenter.default.post(name: .coreDidWrite, object: nil)
        return document
    }
}

/// An unassigned Word, PowerPoint or LaTeX file, shown by the shared viewer in its own
/// editor session so the note's session and the file's module stay untouched.
struct StandaloneDocumentReader: View {
    let client: CoreClient
    let directory: URL
    let preferences: UserDefaults
    let document: LibraryDocument
    @Environment(\.dismiss) private var dismiss
    @State private var session: WebSession?
    @State private var opened = false
    @State private var error: String?
    @State private var refreshError: String?
    @State private var saveError: String?
    @State private var closing = false

    var body: some View {
        NavigationStack {
            ZStack {
                if let session {
                    WebSurface(session: session)
                        .background(Color(uiColor: .systemBackground))
                        .opacity(opened ? 1 : 0)
                }
                if let message = error ?? session?.error {
                    ContentUnavailableView("Can't open \(document.subject)", systemImage: document.symbol, description: Text(message))
                } else if !opened {
                    ProgressView("Loading \(document.subject)…")
                }
            }
            .ignoresSafeArea(.container, edges: session?.immersivePreviewOpen == true ? .all : [])
            .toolbar(session?.immersivePreviewOpen == true ? .hidden : .automatic, for: .navigationBar)
            .statusBarHidden(session?.immersivePreviewOpen == true)
            .navigationTitle(document.displayName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close \(document.subject)", systemImage: "xmark") { close() }
                        .labelStyle(.iconOnly)
                        .disabled(closing)
                }
            }
        }
        .tint(Color("BrandAccent"))
        .alert("Couldn't save changes", isPresented: Binding(get: { saveError != nil }, set: { if !$0 { saveError = nil } })) {
            Button("Try Again") { close() }
            Button("Close Without Saving", role: .destructive) { dismiss() }
            Button("Keep Editing", role: .cancel) {}
        } message: {
            if let saveError { Text(saveError) }
        }
        .onAppear {
            guard session == nil else { return }
            session = WebSession(client: client, directory: directory, preferences: Self.isolatedPreferences(from: preferences))
        }
        // Also after a WebKit reload: the session's own restore only knows modules.
        .onChange(of: session?.ready) { _, ready in if ready == true { open() } }
        .onReceive(NotificationCenter.default.publisher(for: .syncDidApply)) { notification in
            guard let session, session.ready, let result = notification.object as? SyncApplyResult else { return }
            Task {
                do {
                    let payload = try JSONSerialization.jsonObject(with: Data(result.json.utf8))
                    _ = try await session.callEditor(.applyRemote, ["result": payload], parameters: ["result"])
                } catch { refreshError = error.localizedDescription }
            }
        }
        .alert("Couldn’t refresh file", isPresented: Binding(get: { refreshError != nil }, set: { if !$0 { refreshError = nil } })) {
            Button("OK") { refreshError = nil }
        } message: { Text(refreshError ?? "") }
        .onDisappear {
            session?.web.stopLoading()
            session?.dispose()
            session = nil
        }
    }

    private func open() {
        guard let session else { return }
        Task {
            do {
                _ = try await session.callEditor(.openDocument, ["documentId": document.id], parameters: ["documentId"])
                opened = true
                error = nil
            } catch { self.error = error.localizedDescription }
        }
    }

    /// Saves through the editor's own flush, which needs no module, before closing.
    private func close() {
        guard let session, opened else { dismiss(); return }
        closing = true
        Task {
            defer { closing = false }
            do {
                // A reloading editor may still hold edits; never treat it as saved.
                guard session.ready else { throw CocoaError(.fileWriteUnknown, userInfo: [NSLocalizedDescriptionKey: "The editor is reloading."]) }
                _ = try await session.callEditor(.flush)
                dismiss()
            } catch { saveError = error.localizedDescription }
        }
    }

    /// The main editor's saved view and PDF positions seed this session, but its
    /// own changes stay here so they never overwrite the note editor's state.
    static func isolatedPreferences(from source: UserDefaults, library: Bool = false) -> UserDefaults {
        let name = library ? "com.vladyslavnalyvaiko.memnoter.files-preview" : "com.vladyslavnalyvaiko.memnoter.standalone-document"
        let defaults = UserDefaults(suiteName: name) ?? .standard
        let savedViews = library ? defaults.dictionary(forKey: "pdfViewState") : nil
        defaults.removePersistentDomain(forName: name)
        for key in ["editorViewState", "pdfViewState", "skipCardsCreatedToday", "learnAhead", "autoCorrectPastedImages"] {
            if let value = source.object(forKey: key) { defaults.set(value, forKey: key) }
        }
        if let savedViews {
            let initial = source.dictionary(forKey: "pdfViewState") ?? [:]
            defaults.set(initial.merging(savedViews) { _, preview in preview }, forKey: "pdfViewState")
        }
        return defaults
    }
}

/// Asks where files shared from another app should go.
struct SharedFilesSheet: View {
    let names: [String]
    let modules: [NoteModule]
    let ready: Bool
    let choose: (String?) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Array(names.enumerated()), id: \.offset) { _, name in
                        Label(name, systemImage: "doc").lineLimit(1).truncationMode(.middle)
                    }
                }
                Section("Add to") {
                    ForEach(modules) { module in
                        Button { choose(module.id) } label: {
                            Label(module.name.isEmpty ? "Untitled module" : module.name, systemImage: "book.closed")
                        }
                    }
                    Button { choose(nil) } label: { Label("Unassigned", systemImage: "tray") }
                }
                .foregroundStyle(.primary)
                .disabled(!ready)
            }
            .navigationTitle(names.count == 1 ? "Add file" : "Add \(names.count) files")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
    }
}
