import PDFKit
import SwiftUI
import UniformTypeIdentifiers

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
    /// Held back until a part deleted elsewhere is out of the audio.
    var updating: Bool? = nil
    var contentId: String? = nil

    var symbol: String {
        switch kind {
        case "pdf": "doc.fill"
        case "markdown": "number"
        case "docx": "doc.richtext.fill"
        case "pptx": "play.rectangle.fill"
        case "latex": "function"
        case "handwriting": "signature"
        case "recording": "waveform"
        default: "doc.text"
        }
    }

    var fileColor: Color {
        switch kind {
        case "pdf": .red
        case "docx": .blue
        case "pptx": .orange
        case "markdown": .secondary
        case "latex": .teal
        case "recording": .pink
        default: .secondary
        }
    }

    var typeLabel: String {
        switch kind {
        case "pdf": "PDF"
        case "docx": "Document"
        case "pptx": "Presentation"
        case "latex": "LaTeX"
        case "handwriting": "Handwriting"
        case "recording": "Recording"
        default: kind.uppercased()
        }
    }

    var subject: String {
        switch kind {
        case "docx", "pptx": typeLabel.lowercased()
        case "handwriting": "handwriting document"
        case "recording": "recording"
        default: "\(typeLabel) file"
        }
    }

    private var suffix: String {
        switch kind {
        case "latex": name.lowercased().hasSuffix(".zip") ? ".zip" : ".tex"
        case "docx", "pptx", "pdf": "." + kind
        case "handwriting": ".memink"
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
        guard available else { return updating == true ? "Updating" : "Downloading" }
        if kind == "pdf", let pageCount { return pageCount == 1 ? "1 page" : "\(pageCount) pages" }
        return typeLabel
    }
}

struct LibraryDocumentArgs: Encodable, Sendable { let id: String }
/// A module that keeps a file from being deleted, from `document_uses`.
private struct DocumentUse: Decodable, Sendable {
    let moduleName: String
    let reason: String
    let questions: [String]
    var summary: String {
        let detail = switch reason {
        case "questions" where questions.count == 1: "Question \(questions[0]) was cropped from it."
        case "questions": "Questions \(questions.joined(separator: ", ")) were cropped from it."
        case "history": "Deleted or earlier versions of questions were cropped from it."
        case "link": "Its notes mention or link to it."
        default: "It can’t be fully read (incomplete, or saved by a newer version), so it may need this file."
        }
        return "\(moduleName): \(detail)"
    }
}
private struct PendingDeletion {
    let document: LibraryDocument
    let uses: [DocumentUse]
}
private struct RenameDocumentArgs: Encodable, Sendable { let id: String; let name: String }
private struct FolderItemArgs: Encodable, Sendable { let item: FileFolderRecord }
private struct PlaceDocumentsArgs: Encodable, Sendable {
    struct Target: Encodable, Sendable { let moduleId: String?; let folderId: String?; var anchor: String? = nil; let after: Bool }
    let ids: [String]
    let target: Target
}
private struct PlaceFolderArgs: Encodable, Sendable {
    struct Target: Encodable, Sendable { let moduleId: String?; let parentId: String?; let anchor: String?; let after: Bool }
    let id: String
    let target: Target
}

private struct MoveDocumentArgs: Encodable, Sendable { let id: String; let targetId: String; let after: Bool }

private enum FolderNaming: Identifiable {
    case create(parent: String?, module: String?)
    case rename(FileFolder)

    var id: String {
        switch self {
        case .create(let parent, let module): "create:\(parent ?? ""):\(module ?? "")"
        case .rename(let folder): "rename:\(folder.id)"
        }
    }
}

struct FilesView: View {
    let client: CoreClient
    let directory: URL
    let modules: [NoteModule]
    @Binding var moduleFilter: String?
    let busy: Bool
    /// A full-screen preview keeps only its back button and name in the bar.
    var hidesCreate = false
    let open: (LibraryDocument) -> Void
    let addFiles: (String?) -> Void
    let create: (NewDocumentKind, String?) -> Void
    let createHandwriting: (HandwritingLayout, String?) -> Void
    var previewId: String? = nil
    var previewChanged: ((LibraryDocument?) -> Void)? = nil
    @State private var documents: [LibraryDocument] = []
    @State private var items: [FileFolderRecord] = []
    @State private var canChangeOwner = false
    @State private var loading = true
    @State private var error: String?
    @State private var renaming: LibraryDocument?
    @State private var name = ""
    @State private var deleting: PendingDeletion?
    @State private var naming: FolderNaming?
    @State private var folderName = ""
    @State private var deletingFolder: FileFolder?
    @State private var saving = false
    @State private var revision = 0
    private var dragged: FileMoveSource? { dropAreas.source }
    @State private var dropTarget: FileDropHover?
    @State private var dropAreas = FileDropAreas()
    /// Folded folders, kept across visits like desktop's per-folder fold state.
    @AppStorage("files.collapsedFolders") private var collapsedFolders = ""

    static func validFilter(_ filter: String?, moduleIDs: [String]) -> String? {
        filter.flatMap { moduleIDs.contains($0) ? $0 : nil }
    }

    private var layout: FileFolderLayout {
        FileFolderLayout(items: items, documentIds: Set(documents.map(\.id)))
    }

    var body: some View {
        let tree = FileBrowserTree(layout: layout, documents: documents, modules: modules, filter: moduleFilter)
        List {
            if let error { Text(error).foregroundStyle(.red) }
            if loading && documents.isEmpty { ProgressView("Loading files…") }
            ForEach(tree.scopes, id: \.self) { scope in
                if scope.isEmpty || moduleFilter != nil {
                    rows(tree, parent: nil, scope: scope)
                } else if let module = modules.first(where: { $0.id == scope }) {
                    Section { rows(tree, parent: nil, scope: scope) } header: {
                        Text(module.name)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .modifier(dropArea("module:\(scope)") { _, _ in .top(scope: scope) })
                    }
                }
            }
            if dragsFiles, let scope = tree.scopes.first, scope.isEmpty || moduleFilter != nil {
                // The top level has no header here, so the space below the files stands in for it.
                Section {
                    Color.clear.frame(height: 60)
                        .contentShape(Rectangle())
                        .modifier(dropArea("below") { _, _ in .top(scope: topScope(scope)) })
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                        .accessibilityHidden(true)
                }
            }
            if !loading && tree.scopes.allSatisfy({ tree.folders(in: nil, scope: $0).isEmpty && tree.documents(in: nil, scope: $0).isEmpty }) && error == nil {
                ContentUnavailableView {
                    Label("No files", systemImage: "doc.text")
                } description: {
                    Text(modules.isEmpty ? "Create a module to add files." : "Create a document or add files.")
                }
                .listRowBackground(Color.clear)
            }
        }
        .modifier(FileDropList(enabled: dragsFiles, areas: dropAreas, hover: $dropTarget, perform: drop))
        .disabled(busy || saving)
        .task(id: revision) { await reload() }
        .refreshable { await reload() }
        .onReceive(NotificationCenter.default.publisher(for: .coreDidWrite)) { _ in revision += 1 }
        .onReceive(NotificationCenter.default.publisher(for: .syncDidApply)) { _ in revision += 1 }
        .toolbar {
            // RootView's breadcrumb already offers module selection on both devices.
            if !modules.isEmpty && !hidesCreate {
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
            if let renaming, let path = folderPath(renaming) { Text(path) }
        }
        .alert("Delete file?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })) {
            Button(deleting?.uses.isEmpty == false ? "Delete anyway" : "Delete file", role: .destructive) {
                guard let deleting else { return }
                delete(deleting)
                deleting = nil
            }
            Button("Cancel", role: .cancel) { deleting = nil }
        } message: {
            if let deleting { Text(deletionMessage(deleting)) }
        }
        .alert(namingTitle, isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } })) {
            TextField("Name", text: $folderName)
            Button("Cancel", role: .cancel) { naming = nil }
            Button(namingAction) { saveFolderName() }
                .disabled(folderName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .alert("Delete folder?", isPresented: Binding(get: { deletingFolder != nil }, set: { if !$0 { deletingFolder = nil } })) {
            Button("Delete folder", role: .destructive) {
                if let folder = deletingFolder, var record = record(folder.id) {
                    record.deleted = true
                    mutate("save_file_folder_item", FolderItemArgs(item: record))
                }
                deletingFolder = nil
            }
            Button("Cancel", role: .cancel) { deletingFolder = nil }
        } message: {
            if let deletingFolder {
                Text("“\(layout.path(of: deletingFolder.id).joined(separator: " / "))” is removed. Its files and subfolders move up a level.")
            }
        }
    }

    /// One level of a section: its folders, then its files, as on desktop.
    private func rows(_ tree: FileBrowserTree, parent: String?, scope: String) -> AnyView {
        let files = tree.documents(in: parent, scope: scope)
        let siblings = parent == nil || !dragsFiles ? Set<String>() : Set(files.map(\.id))
        return AnyView(Group {
            ForEach(tree.folders(in: parent, scope: scope)) { folder in
                folderRow(tree, folder, scope: scope)
            }
            ForEach(files) { document in
                documentRow(document, siblings: siblings)
            }
        })
    }

    private func folderRow(_ tree: FileBrowserTree, _ folder: FileFolder, scope: String) -> some View {
        let expanded = Binding(
            get: { !collapsed.contains(folder.id) },
            set: { open in
                var ids = collapsed
                if open { ids.remove(folder.id) } else { ids.insert(folder.id) }
                collapsedFolders = ids.sorted().joined(separator: "\n")
            })
        return DisclosureGroup(isExpanded: expanded) {
            rows(tree, parent: folder.id, scope: scope)
        } label: {
            Button { withAnimation { expanded.wrappedValue.toggle() } } label: {
                HStack(spacing: 10) {
                    Image(systemName: "folder").foregroundStyle(.secondary).frame(width: 24)
                    Text(folder.name).foregroundStyle(.primary).lineLimit(2).truncationMode(.middle)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .contextMenu {
                Button("New folder", systemImage: "folder.badge.plus") { beginFolder(.create(parent: folder.id, module: scope.isEmpty ? nil : scope)) }
                Button("Rename", systemImage: "pencil") { beginFolder(.rename(folder)) }
                moveMenu(.folder(folder, scope: scope))
                Button("Delete folder", systemImage: "folder.badge.minus", role: .destructive) { deletingFolder = folder }
            }
            .swipeActions {
                Button("Delete") { deletingFolder = folder }.tint(.red)
                Button("Rename") { beginFolder(.rename(folder)) }.tint(.gray)
            }
            .accessibilityValue(expanded.wrappedValue ? "Expanded" : "Collapsed")
            .modifier(dragSource(.folder(folder, scope: scope)))
            .modifier(dropArea("folder:\(scope):\(folder.id)") { y, height in
                if case .folder = dragged {
                    let before = FileDropTarget.besideFolder(folder.id, scope: scope, after: false)
                    let after = FileDropTarget.besideFolder(folder.id, scope: scope, after: true)
                    if y < height * 0.3 { return before }
                    if y > height * 0.7 { return after }
                }
                return .into(folder: folder.id, scope: scope)
            })
        }
    }

    private func documentRow(_ document: LibraryDocument, siblings: Set<String>) -> some View {
        Button { open(document) } label: {
            HStack(spacing: 10) {
                if document.kind == "handwriting" {
                    HandwritingThumbnail(document: document, client: client)
                } else {
                    Image(systemName: document.symbol).foregroundStyle(dragsFiles ? document.fileColor : .secondary).frame(width: 24)
                }
                Text(document.displayName)
                    .foregroundStyle(.primary)
                    .lineLimit(2)
                    .truncationMode(.middle)
                Spacer(minLength: 0)
                Text(document.metadata).font(.caption).foregroundStyle(.secondary)
                    .layoutPriority(1)
            }
            .contentShape(Rectangle())
        }
        .background {
            if previewId == document.id {
                Capsule(style: .continuous)
                    .fill(Color(uiColor: .systemFill))
                    .padding(.horizontal, -10)
                    .padding(.vertical, -6)
                    .allowsHitTesting(false)
            }
        }
        .accessibilityAddTraits(previewId == document.id ? .isSelected : [])
        .contextMenu {
            Button("Open", systemImage: document.symbol) { open(document) }
            Button("Rename", systemImage: "pencil") { beginRename(document) }
            if canChangeOwner || !layout.folders.isEmpty { moveMenu(.document(document)) }
            Button("Delete", systemImage: "trash", role: .destructive) { beginDelete(document) }
        }
        .swipeActions {
            Button("Delete") { beginDelete(document) }.tint(.red)
            Button("Rename") { beginRename(document) }.tint(.gray)
        }
        .modifier(dragSource(.document(document), siblings: siblings))
        .modifier(dropArea(document.id) { y, height in .beside(document: document.id, after: y > height / 2) })
    }

    // MARK: Dragging

    private var dragsFiles: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    private func dragSource(_ source: FileMoveSource, siblings: Set<String> = []) -> FileDragSource {
        FileDragSource(enabled: dragsFiles, source: source, siblings: siblings, areas: dropAreas)
    }
    private func dropArea(_ id: String, _ resolve: @escaping (CGFloat, CGFloat) -> FileDropTarget) -> FileDropArea {
        FileDropArea(id: id, enabled: dragsFiles, areas: dropAreas, hovered: dropTarget?.area == id ? dropTarget?.target : nil) { y, height in
            let target = resolve(y, height)
            return accepts(target) ? target : nil
        }
    }
    private func accepts(_ target: FileDropTarget) -> Bool {
        guard let dragged, !busy, !saving else { return false }
        return FileDropRules(layout: layout, documents: documents, canChangeOwner: canChangeOwner).accepts(dragged, at: target)
    }
    /// Without a filter, dropping below the files keeps the item in its module.
    private func topScope(_ shown: String) -> String {
        guard moduleFilter == nil else { return shown }
        switch dragged {
        case .document(let document): return document.moduleId
        case .folder(_, let scope): return scope
        case nil: return shown
        }
    }
    private func drop(at target: FileDropTarget) {
        guard let source = dragged, accepts(target) else { return }
        switch (source, target) {
        case (.document(let moving), .beside(let id, let after)):
            guard let anchor = documents.first(where: { $0.id == id }) else { return }
            let folder = layout.locations[id] ?? nil
            if canChangeOwner {
                place(moving, scope: anchor.moduleId, folder: folder, anchor: id, after: after)
            } else {
                let placement = (layout.locations[moving.id] ?? nil) == folder ? nil
                    : FileFolderRecord.placement(moving.id, in: folder, sortOrder: record(moving.id)?.sort_order ?? 0)
                mutate {
                    try await client.write("move_document", MoveDocumentArgs(id: moving.id, targetId: id, after: after))
                    if let placement { try await client.write("save_file_folder_item", FolderItemArgs(item: placement)) }
                }
            }
        case (.document(let moving), .into(let folder, let scope)):
            if moving.moduleId == scope { move(source, into: folder) }
            else { setExpanded(folder); place(moving, scope: scope, folder: folder) }
        case (.document(let moving), .top(let scope)):
            if moving.moduleId == scope { move(source, into: nil) }
            else { place(moving, scope: scope, folder: nil) }
        case (.folder(let moving, let from), .into(let folder, let scope)):
            if from == scope { move(source, into: folder) }
            else {
                setExpanded(folder)
                mutate("place_folder", PlaceFolderArgs(id: moving.id, target: .init(moduleId: scope.isEmpty ? nil : scope, parentId: folder,
                                                                                    anchor: nil, after: true)))
            }
        case (.folder(_, let from), .top(let scope)):
            if from == scope { move(source, into: nil) } else { move(source, toModule: scope) }
        case (.folder(let moving, let from), .besideFolder(let id, let scope, let after)):
            guard let anchor = layout.folder(id) else { return }
            if from != scope || moving.parentId != anchor.parentId {
                mutate("place_folder", PlaceFolderArgs(id: moving.id, target: .init(
                    moduleId: scope.isEmpty ? nil : scope, parentId: anchor.parentId, anchor: id, after: after)))
                return
            }
            let tree = FileBrowserTree(layout: layout, documents: documents, modules: modules, filter: moduleFilter)
            let rules = FileDropRules(layout: layout, documents: documents, canChangeOwner: canChangeOwner)
            let changes = rules.reorder(moving.id, beside: id, after: after,
                                        visible: tree.folders(in: moving.parentId, scope: scope).map(\.id))
                .compactMap { change -> FileFolderRecord? in
                    guard var saved = record(change.id), saved.sort_order != change.order else { return nil }
                    saved.sort_order = change.order
                    return saved
                }
            guard !changes.isEmpty else { return }
            mutate {
                for item in changes { try await client.write("save_file_folder_item", FolderItemArgs(item: item)) }
            }
        case (.document, .besideFolder), (.folder, .beside): return
        }
    }
    private func place(_ document: LibraryDocument, scope: String, folder: String?, anchor: String? = nil, after: Bool = false) {
        mutate("place_documents", PlaceDocumentsArgs(ids: [document.id], target: .init(
            moduleId: scope.isEmpty ? nil : scope, folderId: folder, anchor: anchor, after: after)))
    }

    /// Desktop's Move to… destinations: the top level, every folder that
    /// accepts the item, then module top levels when ownership can change.
    @ViewBuilder private func moveMenu(_ source: FileMoveSource) -> some View {
        let options = FileMoveOptions(source, layout: layout, documents: documents, moduleIds: modules.map(\.id),
                                      canChangeOwner: canChangeOwner)
        if options.toTopLevel || !options.folders.isEmpty || !options.modules.isEmpty {
            Menu {
                if options.toTopLevel {
                    Button("Files", systemImage: "arrow.up.to.line") { move(source, into: nil) }
                }
                ForEach(options.folders, id: \.folder.id) { option in
                    Button(option.path, systemImage: "folder") { move(source, into: option.folder.id) }
                }
                if !options.modules.isEmpty {
                    Section("Modules") {
                        ForEach(options.modules, id: \.self) { scope in
                            Button(moduleName(scope)) { move(source, toModule: scope) }
                        }
                    }
                }
            } label: { Label("Move to…", systemImage: "folder") }
        }
    }

    /// Desktop's file menu: blank documents of each editable kind, then the picker.
    /// In all files, pick the module first, or Unassigned for a file of none.
    private var createMenu: some View {
        Menu {
            if let moduleFilter {
                createActions(moduleFilter)
            } else {
                ForEach(modules) { module in
                    Menu(module.name.isEmpty ? "Untitled module" : module.name) { createActions(module.id) }
                }
                Divider()
                Menu("Unassigned") { createActions(nil) }
            }
        } label: { Label("Create or add files", systemImage: "doc.badge.plus") }
    }
    @ViewBuilder private func createActions(_ moduleId: String?) -> some View {
        ForEach(NewDocumentKind.allCases) { kind in
            Button(kind.label, systemImage: kind.symbol) { create(kind, moduleId) }
        }
        if UIDevice.current.userInterfaceIdiom == .pad {
            Button("New handwriting document", systemImage: "signature") { createHandwriting(.continuous, moduleId) }
            Button("New whiteboard", systemImage: "square.on.circle") { createHandwriting(.whiteboard, moduleId) }
        }
        Button("Add files…", systemImage: "square.and.arrow.down") { addFiles(moduleId) }
        Button("New folder", systemImage: "folder.badge.plus") { beginFolder(.create(parent: nil, module: moduleId)) }
    }

    private var collapsed: Set<String> {
        Set(collapsedFolders.split(separator: "\n").map(String.init))
    }
    private var namingTitle: String {
        if case .rename = naming { return "Rename folder" }
        return "New folder"
    }
    private var namingAction: String {
        if case .rename = naming { return "Rename" }
        return "Create"
    }
    private func moduleName(_ scope: String) -> String {
        scope.isEmpty ? "Unassigned" : modules.first { $0.id == scope }.map { $0.name.isEmpty ? "Untitled module" : $0.name } ?? ""
    }
    private func folderPath(_ document: LibraryDocument) -> String? {
        let names = layout.path(of: layout.locations[document.id])
        return names.isEmpty ? nil : names.joined(separator: " / ")
    }
    private func record(_ id: String) -> FileFolderRecord? {
        items.first { $0.id == id }
    }
    private func beginRename(_ document: LibraryDocument) {
        name = document.displayName
        renaming = document
    }
    private func beginFolder(_ next: FolderNaming) {
        if case .rename(let folder) = next { folderName = folder.name } else { folderName = "" }
        naming = next
    }
    private func saveFolderName() {
        let trimmed = folderName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let current = naming, !trimmed.isEmpty else { return }
        naming = nil
        switch current {
        case .create(let parent, let module):
            if let parent { setExpanded(parent) }
            mutate("save_file_folder_item", FolderItemArgs(item: .folder(name: trimmed, parent: parent, module: module)))
        case .rename(let folder):
            guard var saved = record(folder.id) else { return }
            saved.name = trimmed
            mutate("save_file_folder_item", FolderItemArgs(item: saved))
        }
    }
    private func setExpanded(_ id: String) {
        var ids = collapsed
        if ids.remove(id) != nil { collapsedFolders = ids.sorted().joined(separator: "\n") }
    }
    /// Within Files: only the folder placement changes, never the module.
    private func move(_ source: FileMoveSource, into folder: String?) {
        if let folder { setExpanded(folder) }
        switch source {
        case .document(let document):
            let sortOrder = record(document.id)?.sort_order ?? 0
            mutate("save_file_folder_item", FolderItemArgs(item: .placement(document.id, in: folder, sortOrder: sortOrder)))
        case .folder(let moving, _):
            guard var saved = record(moving.id) else { return }
            saved.parent_id = folder
            saved.sort_order = 0
            mutate("save_file_folder_item", FolderItemArgs(item: saved))
        }
    }
    /// To a module's top level, changing ownership of the item and everything in it.
    private func move(_ source: FileMoveSource, toModule scope: String) {
        let owner = scope.isEmpty ? nil : scope
        switch source {
        case .document(let document):
            mutate("place_documents", PlaceDocumentsArgs(ids: [document.id], target: .init(moduleId: owner, folderId: nil, after: false)))
        case .folder(let moving, _):
            let tree = FileBrowserTree(layout: layout, documents: documents, modules: modules, filter: nil)
            let anchor = tree.folders(in: nil, scope: scope).last { $0.id != moving.id }?.id
            mutate("place_folder", PlaceFolderArgs(id: moving.id, target: .init(moduleId: owner, parentId: nil, anchor: anchor, after: true)))
        }
    }
    private func reload() async {
        do {
            var recoveryError: String?
            do { try await HandwritingRecovery.restore(in: directory, client: client) }
            catch { recoveryError = "Couldn't restore unsaved handwriting: \(error.localizedDescription)" }
            let result: [LibraryDocument] = try await client.call("list_documents", Empty())
            let folders: [FileFolderRecord] = try await client.call("file_folder_items", Empty())
            let ownership = (try? await client.call("document_ownership_moves_enabled", Empty(), as: Bool.self)) ?? false
            try Task.checkCancellation()
            items = folders
            documents = result
            if let previewId { previewChanged?(result.first { $0.id == previewId }) }
            canChangeOwner = ownership
            error = recoveryError
        } catch is CancellationError { return }
        catch { self.error = error.localizedDescription }
        loading = false
    }
    private func beginDelete(_ document: LibraryDocument) {
        Task {
            // If the check fails, plain delete still refuses to remove a file in use.
            let uses = (try? await client.call("document_uses", LibraryDocumentArgs(id: document.id), as: [DocumentUse].self)) ?? []
            deleting = PendingDeletion(document: document, uses: uses)
        }
    }
    private func deletionMessage(_ deletion: PendingDeletion) -> String {
        let path = [folderPath(deletion.document), deletion.document.name].compactMap { $0 }.joined(separator: " / ")
        var lines = ["“\(path)” will be removed from every device. This cannot be undone."]
        guard !deletion.uses.isEmpty else { return lines[0] }
        lines += ["", "It is still used here:"] + deletion.uses.map(\.summary)
        if deletion.uses.contains(where: { $0.reason == "questions" || $0.reason == "history" }) {
            lines += ["", "Questions keep their pictures, but can no longer open the source page."]
        }
        if deletion.uses.contains(where: { $0.reason == "link" }) { lines += ["", "Links to it will stop working."] }
        return lines.joined(separator: "\n")
    }
    private func delete(_ deletion: PendingDeletion) {
        let document = deletion.document
        let command = deletion.uses.isEmpty ? "delete_document" : "force_delete_document"
        let args = LibraryDocumentArgs(id: document.id)
        guard document.kind == "handwriting" else { return mutate(command, args) }
        mutate {
            try await HandwritingRecovery.deletingDraft(of: document, in: directory) {
                try await client.write(command, args)
            }
        }
    }
    private func mutate<A: Encodable & Sendable>(_ command: String, _ args: A) {
        mutate { try await client.write(command, args) }
    }
    private func mutate(_ change: @escaping () async throws -> Void) {
        saving = true
        Task {
            defer { saving = false }
            do {
                try await change()
                await reload()
            } catch { self.error = error.localizedDescription }
        }
    }
}

private struct FileDragSource: ViewModifier {
    static let type = UTType(exportedAs: "com.memnoter.file-row")
    let enabled: Bool
    let source: FileMoveSource
    let siblings: Set<String>
    let areas: FileDropAreas

    func body(content: Content) -> some View {
        if enabled {
            content.id(source.id).background {
                FileRowPress { areas.register(source, siblings: siblings) }
            }.onDrag {
                let provider = NSItemProvider()
                provider.registerDataRepresentation(forTypeIdentifier: Self.type.identifier, visibility: .ownProcess) { done in
                    done(Data([1]), nil)
                    return nil
                }
                return provider
            } preview: {
                // UIKit anchors the snapshot to the lift point within the full
                // row. The drop layer draws the name at the live touch instead.
                Color.clear.frame(width: 1, height: 1)
            }
        } else { content }
    }
}

/// A context menu can ask another row for a drag provider after the list
/// scrolls. Capture the actual cell that received the initial press instead.
private struct FileRowPress: UIViewRepresentable {
    let pressed: () -> Void

    func makeUIView(context: Context) -> Marker { Marker() }
    func updateUIView(_ view: Marker, context: Context) { view.observer.pressed = pressed }

    final class Marker: UIView {
        let observer = PressObserver()

        override func didMoveToWindow() {
            super.didMoveToWindow()
            observer.view?.removeGestureRecognizer(observer)
            guard window != nil else { return }
            var ancestor = superview
            while let view = ancestor {
                if let cell = view as? UICollectionViewCell {
                    cell.addGestureRecognizer(observer)
                    return
                }
                ancestor = view.superview
            }
        }
    }

    final class PressObserver: UIGestureRecognizer {
        var pressed: (() -> Void)?

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            // Never compete with scrolling, native drag, context menus or taps.
            pressed?()
            state = .failed
        }
    }
}

private struct FileDropHover: Equatable {
    let area: String
    let target: FileDropTarget
}

/// Where the visible rows are. List doesn't deliver drops to its rows, so the
/// list takes the drop and finds the row under the finger here.
@MainActor private final class FileDropAreas {
    // UIKit can ask for another provider during a drag. Keep the lifted
    // source stable until the local session ends, without loading a payload.
    private var pending: (source: FileMoveSource, siblings: Set<String>)?
    private weak var activeSession: UIDragSession?
    private(set) var source: FileMoveSource?
    private var siblings: Set<String> = []

    func register(_ source: FileMoveSource, siblings: Set<String>) {
        pending = (source, siblings)
    }

    func matches(_ session: UIDropSession) -> Bool {
        guard let local = session.localDragSession, session.items.count == 1,
              session.hasItemsConforming(toTypeIdentifiers: [FileDragSource.type.identifier]) else { return false }
        if let activeSession { return activeSession === local }
        guard let pending else { return false }
        activeSession = local
        source = pending.source
        siblings = pending.siblings
        self.pending = nil
        return true
    }

    func end(_ session: UIDropSession) {
        guard activeSession === session.localDragSession else { return }
        activeSession = nil
        source = nil
        siblings = []
    }

    struct Area {
        var frame: CGRect
        var resolve: (CGFloat, CGFloat) -> FileDropTarget?
    }
    /// The space a list row adds above and below its content.
    static let rowPadding: CGFloat = 11
    var areas: [String: Area] = [:]
    var list = CGRect.zero

    func hover(at location: CGPoint) -> FileDropHover? {
        let y = location.y + list.minY
        func distance(_ frame: CGRect) -> CGFloat { max(frame.minY - y, y - frame.maxY, 0) }
        // Both sides of a separator should reorder within the folder.
        // Otherwise the folder header rejects a drop just above its first
        // file, or the next row takes the last file out of the folder.
        func priority(_ entry: (key: String, value: Area)) -> CGFloat {
            let gap = distance(entry.value.frame)
            return siblings.contains(entry.key) ? gap - Self.rowPadding * 2 : gap
        }
        guard let (id, area) = areas.min(by: { priority($0) < priority($1) }),
              distance(area.frame) <= Self.rowPadding * 2 else { return nil }
        let frame = area.frame.insetBy(dx: 0, dy: -Self.rowPadding)
        return area.resolve(y - frame.minY, frame.height).map { FileDropHover(area: id, target: $0) }
    }
}

/// Registers a row and shows where the item would land: a line between rows, or a filled row.
private struct FileDropArea: ViewModifier {
    let id: String
    let enabled: Bool
    let areas: FileDropAreas
    let hovered: FileDropTarget?
    let resolve: (CGFloat, CGFloat) -> FileDropTarget?

    func body(content: Content) -> some View {
        if enabled {
            let _ = areas.areas[id]?.resolve = resolve
            content
                .background {
                    if let hovered, line(hovered) == nil {
                        RoundedRectangle(cornerRadius: 10).fill(Color("BrandAccent").opacity(0.18))
                            .padding(.horizontal, -10).padding(.vertical, 2 - FileDropAreas.rowPadding)
                    }
                }
                .overlay(alignment: hovered.flatMap(line) ?? .top) {
                    if let hovered, let edge = line(hovered) {
                        Capsule().fill(Color("BrandAccent")).frame(height: 3)
                            .offset(y: edge == .top ? -FileDropAreas.rowPadding : FileDropAreas.rowPadding)
                            .allowsHitTesting(false)
                    }
                }
                .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) {
                    areas.areas[id] = .init(frame: $0, resolve: resolve)
                }
                .onDisappear { areas.areas[id] = nil }
        } else { content }
    }

    private func line(_ target: FileDropTarget) -> Alignment? {
        switch target {
        case .beside(_, let after), .besideFolder(_, _, let after): after ? .bottom : .top
        case .into, .top: nil
        }
    }
}

private struct FileDropList: ViewModifier {
    let enabled: Bool
    let areas: FileDropAreas
    @Binding var hover: FileDropHover?
    let perform: (FileDropTarget) -> Void

    func body(content: Content) -> some View {
        if enabled {
            content
                .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { areas.list = $0 }
                .overlay { FileDropLayer(areas: areas, hover: $hover, perform: perform).accessibilityHidden(true) }
        } else { content }
    }
}

/// List keeps drags that start in its rows to itself, so this clear layer above
/// it takes the drop. Touches pass through to the list.
private struct FileDropLayer: UIViewRepresentable {
    let areas: FileDropAreas
    @Binding var hover: FileDropHover?
    let perform: (FileDropTarget) -> Void

    func makeUIView(context: Context) -> LayerView { LayerView() }
    func updateUIView(_ view: LayerView, context: Context) { view.layerState = self }

    final class LayerView: UIView, UIDropInteractionDelegate {
        var layerState: FileDropLayer?
        private let preview = UILabel()
        private var proposed: FileDropHover?
        private var y: CGFloat = 0
        private var scrolling: CADisplayLink?

        override init(frame: CGRect) {
            super.init(frame: frame)
            addInteraction(UIDropInteraction(delegate: self))
            preview.isHidden = true
            preview.font = .preferredFont(forTextStyle: .body)
            preview.textAlignment = .center
            preview.lineBreakMode = .byTruncatingMiddle
            preview.textColor = .systemBackground
            preview.backgroundColor = .label
            preview.layer.cornerRadius = 12
            preview.clipsToBounds = true
            addSubview(preview)
        }
        required init?(coder: NSCoder) { nil }

        override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
            switch event?.type {
            case .touches, .motion, .remoteControl, .presses, .scroll, .hover, .transform: nil
            default: bounds.contains(point) ? self : nil
            }
        }

        func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
            layerState?.areas.matches(session) == true
        }
        func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
            guard layerState?.areas.matches(session) == true else {
                finish()
                return UIDropProposal(operation: .cancel)
            }
            let touch = session.location(in: self)
            y = touch.y
            if preview.isHidden {
                switch layerState?.areas.source {
                case .document(let file): preview.text = file.displayName
                case .folder(let folder, _): preview.text = folder.name
                case nil: return UIDropProposal(operation: .cancel)
                }
                preview.sizeToFit()
                preview.bounds.size.width = min(preview.bounds.width + 32, bounds.width * 0.8)
                preview.bounds.size.height += 20
                preview.isHidden = false
            }
            let half = preview.bounds.width / 2
            preview.center = CGPoint(x: min(max(touch.x, half), bounds.width - half),
                                     y: max(preview.bounds.height / 2, y - preview.bounds.height / 2 - 8))
            updateScrolling()
            return UIDropProposal(operation: updateHover() == nil ? .cancel : .move)
        }
        func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession) { finish() }
        func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession) {
            finish()
            layerState?.areas.end(session)
        }
        func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
            // Adjacent rows can describe the same gap with different anchors.
            // Commit the last proposal instead of hit-testing again on release.
            guard let layerState, layerState.areas.matches(session),
                  let shown = proposed else { return finish() }
            finish()
            layerState.perform(shown.target)
        }

        @discardableResult private func updateHover() -> FileDropHover? {
            guard let layerState else { return nil }
            let next = layerState.areas.hover(at: CGPoint(x: 0, y: y))
            proposed = next
            if layerState.hover != next { layerState.hover = next }
            return next
        }
        private func finish() {
            preview.isHidden = true
            proposed = nil
            scrolling?.invalidate()
            scrolling = nil
            if layerState?.hover != nil { layerState?.hover = nil }
        }

        // MARK: Scrolling near the edges

        private var speed: CGFloat {
            let edge: CGFloat = 70
            let top = safeAreaInsets.top + edge, bottom = bounds.height - safeAreaInsets.bottom - edge
            if y < top { return -min((top - y) / edge, 1) * 600 }
            if y > bottom { return min((y - bottom) / edge, 1) * 600 }
            return 0
        }
        private func updateScrolling() {
            if speed == 0 { scrolling?.invalidate(); scrolling = nil }
            else if scrolling == nil {
                scrolling = CADisplayLink(target: self, selector: #selector(scroll))
                scrolling?.add(to: .main, forMode: .common)
            }
        }
        @objc private func scroll(_ link: CADisplayLink) {
            guard let list = listView() else { return }
            let top = -list.adjustedContentInset.top
            let bottom = max(top, list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height)
            let next = min(max(list.contentOffset.y + speed * link.duration, top), bottom)
            guard next != list.contentOffset.y else { return }
            list.contentOffset.y = next
            updateHover()
        }
        private func listView() -> UICollectionView? {
            func find(in view: UIView) -> UICollectionView? {
                if let list = view as? UICollectionView, list.convert(list.bounds, to: nil).intersects(convert(bounds, to: nil)) { return list }
                for child in view.subviews { if let list = find(in: child) { return list } }
                return nil
            }
            var parent = superview
            while let current = parent {
                if let list = find(in: current) { return list }
                parent = current.superview
            }
            return nil
        }
    }
}

private struct HandwritingThumbnail: View {
    let document: LibraryDocument
    let client: CoreClient
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
                    .background(Color.white, in: RoundedRectangle(cornerRadius: 4))
                    .clipShape(RoundedRectangle(cornerRadius: 4))
            } else {
                Image(systemName: document.symbol).foregroundStyle(.secondary)
            }
        }
        .frame(width: 32, height: 28)
        .accessibilityHidden(true)
        .task(id: document.available ? document.contentId : nil) {
            image = nil
            guard document.available else { return }
            do {
                let path: String = try await client.call("document_path", LibraryDocumentArgs(id: document.id))
                let bytes = try await Task.detached(priority: .utility) { try HandwritingArchive.readThumbnail(at: path) }.value
                if !Task.isCancelled, let bytes { image = UIImage(data: bytes) }
            } catch {
                // A synced revision can advance before its replacement bytes arrive.
            }
        }
    }
}

struct StandalonePdfReader: View {
    let client: CoreClient
    let document: LibraryDocument
    var todos: TodoStore? = nil
    var initialPage: Int? = nil
    @State private var currentPage = 1
    @State private var todoCapture: TodoCapture?
    @Environment(\.dismiss) private var dismiss
    @State private var pdf: PDFDocument?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Group {
                if let pdf {
                    StandalonePdfSurface(document: pdf, documentID: document.id, initialPage: initialPage, currentPage: $currentPage)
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
                    Button(initialPage == nil ? "Close PDF" : "Back to Todo",
                           systemImage: initialPage == nil ? "xmark" : "chevron.backward") { dismiss() }
                        .labelStyle(.iconOnly)
                }
                if todos != nil, pdf != nil {
                    ToolbarItem(placement: .primaryAction) {
                        Menu("PDF actions", systemImage: "ellipsis.circle") {
                            Button("Add to Todo", systemImage: "checklist") {
                                let module = document.moduleId.isEmpty ? nil : document.moduleId
                                let source = TodoSource(type: .pdf, label: "\(document.displayName), page \(currentPage)",
                                                        moduleId: module, documentId: document.id, page: currentPage)
                                todoCapture = TodoCapture(moduleId: module, source: source)
                            }
                        }
                    }
                }
            }
        }
        .todoCapturePanel(client: client, store: todos, capture: $todoCapture)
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
    let documentID: String
    let initialPage: Int?
    @Binding var currentPage: Int

    func makeCoordinator() -> Coordinator { Coordinator() }

    @MainActor final class Coordinator: NSObject {
        var currentPage: Binding<Int>?

        @objc func pageChanged(_ notification: Notification) {
            guard let view = notification.object as? PDFView, let page = view.currentPage,
                  let index = view.document?.index(for: page), index != NSNotFound else { return }
            Task { currentPage?.wrappedValue = index + 1 }
        }
    }

    func makeUIView(context: Context) -> StandalonePageView {
        let view = StandalonePageView()
        view.zoomKey = "standalonePdfZoom." + documentID
        view.displayMode = .singlePageContinuous
        view.initialPage = initialPage
        context.coordinator.currentPage = $currentPage
        NotificationCenter.default.addObserver(context.coordinator, selector: #selector(Coordinator.pageChanged(_:)),
                                               name: .PDFViewPageChanged, object: view)
        view.document = document
        view.autoScales = true
        return view
    }

    func updateUIView(_ view: StandalonePageView, context: Context) {
        if view.document !== document { view.document = document }
    }

    static func dismantleUIView(_ view: StandalonePageView, coordinator: Coordinator) {
        NotificationCenter.default.removeObserver(coordinator)
        if view.didOpen && view.scaleFactor.isFinite && view.scaleFactor > 0 {
            UserDefaults.standard.set(Double(view.scaleFactor), forKey: view.zoomKey)
        }
    }
}

private final class StandalonePageView: PDFView {
    var zoomKey = ""
    var initialPage: Int?
    private(set) var didOpen = false

    override func layoutSubviews() {
        super.layoutSubviews()
        guard !didOpen, bounds.width > 0, let page = document?.page(at: max(0, (initialPage ?? 1) - 1)) ?? document?.page(at: 0) else { return }
        let rect = page.bounds(for: displayBox)
        let width = page.rotation % 180 == 0 ? rect.width : rect.height
        guard width > 0 else { return }
        didOpen = true
        let saved = UserDefaults.standard.double(forKey: zoomKey)
        autoScales = false
        scaleFactor = saved.isFinite && saved > 0 ? CGFloat(saved) : bounds.width / width
        go(to: page)
    }
}

/// Keep both views mounted when expanding the preview so the list retains its
/// position and the document keeps its editor, zoom and current page.
struct LibrarySplit<Preview: View>: View {
    let expanded: Bool
    let hasPreview: Bool
    let list: FilesView
    @ViewBuilder let preview: () -> Preview
    @AppStorage("files.listFraction") private var fraction = 0.35
    @GestureState private var drag: CGFloat = 0

    var body: some View {
        GeometryReader { geometry in
            let width = max(1, geometry.size.width)
            let hidden = expanded || (hasPreview && width < 520)
            let minimum = min(240, width * 0.4)
            let maximum = max(minimum, width - 320)
            let initial = min(maximum, max(minimum, width * fraction))
            let left = min(maximum, max(minimum, initial + drag))
            HStack(spacing: 0) {
                list.frame(width: hidden ? 0 : hasPreview ? left : width)
                    .clipped().accessibilityHidden(hidden)
                if hasPreview {
                    if !hidden {
                        Divider()
                            .overlay {
                                Capsule().fill(.secondary).frame(width: 4, height: 36)
                                    .frame(width: 32, height: geometry.size.height)
                                    .contentShape(Rectangle())
                                    .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .global)
                                        .updating($drag) { value, state, _ in state = value.translation.width }
                                        .onEnded { value in
                                            fraction = min(maximum, max(minimum, initial + value.translation.width)) / width
                                        })
                                    .accessibilityLabel("Resize file preview")
                                    .accessibilityAdjustableAction { direction in
                                        fraction = min(maximum, max(minimum, initial + (direction == .increment ? -40 : 40))) / width
                                    }
                            }.zIndex(1)
                    }
                    preview()
                }
            }
        }
    }
}
