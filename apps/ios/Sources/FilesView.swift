import PDFKit
import SwiftUI

struct LibraryDocument: Decodable, Identifiable, Sendable {
    let id: String
    let moduleId: String
    let moduleName: String
    let name: String
    let kind: String
    let size: Int64
    let pageCount: Int?
    let createdAt: Int64
    let available: Bool

    var symbol: String {
        switch kind {
        case "docx": "doc.richtext"
        case "pptx": "rectangle.on.rectangle"
        case "latex": "function"
        default: "doc.text"
        }
    }

    var typeLabel: String {
        switch kind {
        case "pdf": "PDF"
        case "docx": "Word"
        case "pptx": "PowerPoint"
        case "latex": "LaTeX"
        default: kind.uppercased()
        }
    }

    private var suffix: String {
        switch kind {
        case "latex": name.lowercased().hasSuffix(".zip") ? ".zip" : ".tex"
        case "docx", "pptx", "pdf": "." + kind
        default: ""
        }
    }

    var displayName: String {
        name.lowercased().hasSuffix(suffix) ? String(name.dropLast(suffix.count)) : name
    }

    func renamed(_ input: String) -> String? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = trimmed.lowercased().hasSuffix(suffix) ? String(trimmed.dropLast(suffix.count)) : trimmed
        return base.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : base + suffix
    }

    var metadata: String {
        guard available else { return "Downloading" }
        if kind == "pdf", let pageCount { return pageCount == 1 ? "1 page" : "\(pageCount) pages" }
        return typeLabel
    }
}

private struct LibraryFolderItem: Decodable, Sendable {
    let kind: String
    let id: String
    let name: String?
    let parent_id: String?
    let folder_id: String?
    let deleted: Bool?

    static func paths(_ items: [Self]) -> [String: String] {
        let folders = Dictionary(uniqueKeysWithValues: items.filter { $0.kind == "folder" }.map { ($0.id, $0) })
        var paths: [String: String] = [:]
        for item in items where item.kind == "placement" {
            var parent = item.folder_id
            var names: [String] = []
            var visited = Set<String>()
            // A deleted parent releases its contents to the nearest live ancestor.
            while let id = parent, visited.insert(id).inserted, let folder = folders[id] {
                if folder.deleted != true, let name = folder.name { names.append(name) }
                parent = folder.parent_id
            }
            if !names.isEmpty { paths[item.id] = names.reversed().joined(separator: " / ") }
        }
        return paths
    }
}

private struct LibraryDocumentArgs: Encodable, Sendable { let id: String }
private struct RenameDocumentArgs: Encodable, Sendable { let id: String; let name: String }

struct FilesView: View {
    let client: CoreClient
    let modules: [NoteModule]
    @Binding var moduleFilter: String?
    let busy: Bool
    let open: (LibraryDocument) -> Void
    let addFiles: (String) -> Void
    let create: (NewDocumentKind, String) -> Void
    @State private var documents: [LibraryDocument] = []
    @State private var folderPaths: [String: String] = [:]
    @State private var loading = true
    @State private var error: String?
    @State private var renaming: LibraryDocument?
    @State private var name = ""
    @State private var deleting: LibraryDocument?
    @State private var saving = false
    @State private var revision = 0

    static func validFilter(_ filter: String?, moduleIDs: [String]) -> String? {
        filter.flatMap { moduleIDs.contains($0) ? $0 : nil }
    }

    private var visible: [LibraryDocument] {
        documents.filter { moduleFilter == nil || $0.moduleId == moduleFilter }
    }

    var body: some View {
        List {
            if let error { Text(error).foregroundStyle(.red) }
            if loading && documents.isEmpty { ProgressView("Loading files…") }
            ForEach(visible.filter { $0.moduleId.isEmpty }) { document in
                documentRow(document)
            }
            ForEach(modules.filter { moduleFilter == nil || $0.id == moduleFilter }) { module in
                let files = visible.filter { $0.moduleId == module.id }
                if !files.isEmpty {
                    Section {
                        ForEach(files) { document in
                            documentRow(document)
                        }
                    } header: {
                        if moduleFilter == nil { Text(module.name) }
                    }
                }
            }
            if !loading && visible.isEmpty && error == nil {
                ContentUnavailableView {
                    Label("No files", systemImage: "doc.text")
                } description: {
                    Text(modules.isEmpty ? "Create a module to add files." : "Create a document or add files.")
                }
                .listRowBackground(Color.clear)
            }
        }
        .disabled(busy || saving)
        .task(id: revision) { await reload() }
        .refreshable { await reload() }
        .onReceive(NotificationCenter.default.publisher(for: .coreDidWrite)) { _ in revision += 1 }
        .onReceive(NotificationCenter.default.publisher(for: .syncDidApply)) { _ in revision += 1 }
        .toolbar {
            // RootView's breadcrumb already offers module selection on both devices.
            if !modules.isEmpty {
                ToolbarItem(placement: .topBarTrailing) { createMenu.disabled(busy || saving) }
            }
        }
        .alert("Rename file", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) { renaming = nil }
            Button("Rename") {
                guard let document = renaming, let newName = document.renamed(name) else { return }
                mutate("rename_document", RenameDocumentArgs(id: document.id, name: newName))
                renaming = nil
            }.disabled(renaming?.renamed(name) == nil)
        } message: {
            if let renaming, let path = folderPaths[renaming.id] { Text(path) }
        }
        .alert("Delete file?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })) {
            Button("Delete file", role: .destructive) {
                guard let document = deleting else { return }
                mutate("delete_document", LibraryDocumentArgs(id: document.id))
                deleting = nil
            }
            Button("Cancel", role: .cancel) { deleting = nil }
        } message: {
            if let deleting {
                let path = [folderPaths[deleting.id], deleting.name].compactMap { $0 }.joined(separator: " / ")
                Text("“\(path)” will be removed from every device. This cannot be undone.")
            }
        }
    }

    private func documentRow(_ document: LibraryDocument) -> some View {
        Button { open(document) } label: {
            HStack(spacing: 10) {
                Image(systemName: document.symbol).foregroundStyle(.secondary).frame(width: 24)
                VStack(alignment: .leading, spacing: 2) {
                    Text(document.displayName)
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                        .truncationMode(.middle)
                    if let path = folderPaths[document.id] {
                        Text(path).font(.caption).foregroundStyle(.secondary)
                            .lineLimit(2).truncationMode(.middle)
                    }
                }
                Spacer(minLength: 0)
                Text(document.metadata).font(.caption).foregroundStyle(.secondary)
                    .layoutPriority(1)
            }
            .contentShape(Rectangle())
        }
        .contextMenu {
            Button("Open", systemImage: document.symbol) { open(document) }
            Button("Rename", systemImage: "pencil") { beginRename(document) }
            Button("Delete", systemImage: "trash", role: .destructive) { deleting = document }
        }
        .swipeActions {
            Button("Delete") { deleting = document }.tint(.red)
            Button("Rename") { beginRename(document) }
        }
    }

    /// Desktop's file menu: blank documents of each editable kind, then the picker.
    /// New files always belong to a module, as on desktop.
    private var createMenu: some View {
        Menu {
            if let id = moduleFilter ?? (modules.count == 1 ? modules.first?.id : nil) {
                createActions(id)
            } else {
                ForEach(modules) { module in Menu(module.name) { createActions(module.id) } }
            }
        } label: { Label("Create or add files", systemImage: "doc.badge.plus") }
    }
    @ViewBuilder private func createActions(_ moduleId: String) -> some View {
        ForEach(NewDocumentKind.allCases) { kind in
            Button(kind.label, systemImage: kind.symbol) { create(kind, moduleId) }
        }
        Button("Add files…", systemImage: "square.and.arrow.down") { addFiles(moduleId) }
    }
    private func beginRename(_ document: LibraryDocument) {
        name = document.displayName
        renaming = document
    }
    private func reload() async {
        do {
            let result: [LibraryDocument] = try await client.call("list_documents", Empty())
            let items: [LibraryFolderItem] = try await client.call("file_folder_items", Empty())
            try Task.checkCancellation()
            folderPaths = LibraryFolderItem.paths(items)
            documents = result
            error = nil
        } catch is CancellationError { return }
        catch { self.error = error.localizedDescription }
        loading = false
    }
    private func mutate<A: Encodable & Sendable>(_ command: String, _ args: A) {
        saving = true
        Task {
            defer { saving = false }
            do {
                try await client.write(command, args)
                await reload()
            } catch { self.error = error.localizedDescription }
        }
    }
}

struct StandalonePdfReader: View {
    let client: CoreClient
    let document: LibraryDocument
    @Environment(\.dismiss) private var dismiss
    @State private var pdf: PDFDocument?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Group {
                if let pdf {
                    StandalonePdfSurface(document: pdf)
                } else if let error {
                    ContentUnavailableView("Can't open PDF", systemImage: "doc.text", description: Text(error))
                } else {
                    ProgressView("Loading PDF…")
                }
            }
            .navigationTitle(document.displayName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close PDF", systemImage: "xmark") { dismiss() }
                        .labelStyle(.iconOnly)
                }
            }
        }
        .tint(Color("BrandAccent"))
        .task {
            do {
                let path: String = try await client.call("document_path", LibraryDocumentArgs(id: document.id))
                try Task.checkCancellation()
                guard let loaded = PDFDocument(url: URL(fileURLWithPath: path)) else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                pdf = loaded
            } catch is CancellationError {
                return
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

private struct StandalonePdfSurface: UIViewRepresentable {
    let document: PDFDocument

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.displayMode = .singlePageContinuous
        view.document = document
        view.autoScales = true
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== document { view.document = document }
    }
}
