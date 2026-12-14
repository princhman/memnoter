import SwiftUI
import UniformTypeIdentifiers

/// Files the picker accepts; core `add_document` detects the kind from the bytes.
/// A `.zip` keeps its name so core unpacks it as a LaTeX project.
enum DocumentImport {
    static let contentTypes: [UTType] = [.pdf, .zip] + ["docx", "pptx", "tex"].compactMap { UTType(filenameExtension: $0) }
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
    @MainActor func create(in moduleId: String, client: CoreClient) async throws -> LibraryDocument {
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
                    ContentUnavailableView("Can't open \(document.typeLabel) file", systemImage: document.symbol, description: Text(message))
                } else if !opened {
                    ProgressView("Loading \(document.typeLabel)…")
                }
            }
            .navigationTitle(document.displayName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close \(document.typeLabel) file", systemImage: "xmark") { close() }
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
    private static func isolatedPreferences(from source: UserDefaults) -> UserDefaults {
        let name = "com.vladyslavnalyvaiko.memnoter.standalone-document"
        let defaults = UserDefaults(suiteName: name) ?? .standard
        defaults.removePersistentDomain(forName: name)
        for key in ["editorViewState", "pdfViewState", "skipCardsCreatedToday"] {
            if let value = source.object(forKey: key) { defaults.set(value, forKey: key) }
        }
        return defaults
    }
}
