import PDFKit
import SwiftUI

struct LibraryDocument: Decodable, Identifiable, Sendable {
    let id: String
    let moduleId: String
    let moduleName: String
    let name: String
    let size: Int64
    let pageCount: Int?
    let createdAt: Int64
    let available: Bool

    var displayName: String {
        name.lowercased().hasSuffix(".docx") ? String(name.dropLast(5)) : name.lowercased().hasSuffix(".pdf") ? String(name.dropLast(4)) : name
    }
    var metadata: String {
        guard available else { return "Downloading" }
        return pageCount.map { "\($0) pages" } ?? (name.lowercased().hasSuffix(".docx") ? "Word" : "PDF")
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
    let addPdf: (String) -> Void
    @State private var documents: [LibraryDocument] = []
    @State private var loading = true
    @State private var error: String?
    @State private var renaming: LibraryDocument?
    @State private var name = ""
    @State private var deleting: LibraryDocument?
    @State private var saving = false
    @State private var revision = 0

    private var visible: [LibraryDocument] {
        documents.filter { moduleFilter == nil || $0.moduleId == moduleFilter }
    }

    var body: some View {
        List {
            if let error { Text(error).foregroundStyle(.red) }
            if loading && documents.isEmpty { ProgressView("Loading PDFs…") }
            ForEach(visible.filter { $0.moduleId.isEmpty }) { document in
                documentRow(document)
            }
            ForEach(modules.filter { moduleFilter == nil || $0.id == moduleFilter }) { module in
                let files = visible.filter { $0.moduleId == module.id }
                if !files.isEmpty {
                    Section(module.name) {
                        ForEach(files) { document in
                            documentRow(document)
                        }
                    }
                }
            }
            if !loading && visible.isEmpty && error == nil {
                ContentUnavailableView {
                    Label("No PDFs", systemImage: "doc.text")
                } description: {
                    Text(modules.isEmpty ? "Create a module to add PDFs." : "Choose PDFs to add to your library.")
                } actions: {
                    importButton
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
            ToolbarItemGroup(placement: .topBarTrailing) {
                if UIDevice.current.userInterfaceIdiom == .phone {
                Menu {
                    Button("All modules") { moduleFilter = nil }
                    ForEach(modules) { module in
                        Button { moduleFilter = module.id } label: {
                            if moduleFilter == module.id { Label(module.name, systemImage: "checkmark") }
                            else { Text(module.name) }
                        }
                    }
                } label: {
                    Label(moduleFilter.flatMap { id in modules.first { $0.id == id }?.name } ?? "All modules", systemImage: "line.3.horizontal.decrease")
                }
                }
                importButton
            }
        }
        .alert("Rename PDF", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) { renaming = nil }
            Button("Rename") {
                guard let document = renaming else { return }
                let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
                let suffix = document.name.lowercased().hasSuffix(".docx") ? ".docx" : ".pdf"
                let base = trimmed.lowercased().hasSuffix(suffix) ? String(trimmed.dropLast(suffix.count)) : trimmed
                mutate("rename_document", RenameDocumentArgs(id: document.id, name: base + suffix))
                renaming = nil
            }.disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .alert("Delete PDF?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })) {
            Button("Delete PDF", role: .destructive) {
                guard let document = deleting else { return }
                mutate("delete_document", LibraryDocumentArgs(id: document.id))
                deleting = nil
            }
            Button("Cancel", role: .cancel) { deleting = nil }
        } message: {
            Text("“\(deleting?.displayName ?? "PDF")” will be removed from every device. This cannot be undone.")
        }
    }

    private func documentRow(_ document: LibraryDocument) -> some View {
        Button { open(document) } label: {
            HStack(spacing: 10) {
                Image(systemName: "doc.text").foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 3) {
                    Text(document.displayName).foregroundStyle(.primary).lineLimit(2)
                    if !document.moduleId.isEmpty {
                        Text(document.moduleName).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Text(document.metadata).font(.caption).foregroundStyle(.secondary)
            }
            .contentShape(Rectangle())
        }
        .contextMenu {
            Button("Open", systemImage: "doc.text") { open(document) }
            Button("Rename", systemImage: "pencil") { beginRename(document) }
            Button("Delete", systemImage: "trash", role: .destructive) { deleting = document }
        }
        .swipeActions {
            Button("Delete") { deleting = document }.tint(.red)
            Button("Rename") { beginRename(document) }
        }
    }

    @ViewBuilder private var importButton: some View {
        if let id = moduleFilter ?? (modules.count == 1 ? modules.first?.id : nil) {
            Button("Add PDF", systemImage: "doc.badge.plus") { addPdf(id) }
        } else {
            Menu {
                ForEach(modules) { module in Button(module.name) { addPdf(module.id) } }
            } label: { Label("Add PDF", systemImage: "doc.badge.plus") }
            .disabled(modules.isEmpty)
        }
    }
    private func beginRename(_ document: LibraryDocument) {
        name = document.displayName
        renaming = document
    }
    private func reload() async {
        do {
            let result: [LibraryDocument] = try await client.call("list_documents", Empty())
            try Task.checkCancellation()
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
