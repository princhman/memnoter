import Foundation

/// One row of `file_folder_items`, as the core stores and syncs it.
/// `kind` is "folder" or "placement"; the other fields follow that kind.
struct FileFolderRecord: Codable, Sendable, Equatable {
    let kind: String
    let id: String
    var name: String?
    var parent_id: String?
    var module_id: String?
    var folder_id: String?
    var sort_order: Int64
    var deleted: Bool?

    static func folder(name: String, parent: String?, module: String?) -> Self {
        Self(kind: "folder", id: "folder-\(UUID().uuidString.lowercased())", name: name, parent_id: parent,
             module_id: module, folder_id: nil, sort_order: 0, deleted: false)
    }

    static func placement(_ id: String, in folder: String?, sortOrder: Int64) -> Self {
        Self(kind: "placement", id: id, name: nil, parent_id: nil, module_id: nil, folder_id: folder,
             sort_order: sortOrder, deleted: nil)
    }
}

struct FileFolder: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    /// The module that owns the folder, or nil for a folder without one.
    let moduleId: String?
    /// The nearest live parent folder.
    let parentId: String?
}

/// Port of shared-ui `fileFolderLayout`: live folders in display order and the
/// live folder each document sits in. Deleted folders release their contents to
/// the nearest live ancestor, and an ancestor cycle is cut at its lowest ID.
struct FileFolderLayout: Sendable {
    let folders: [FileFolder]
    /// Document id to the folder it is shown in. Documents at the top level are absent.
    let locations: [String: String]
    private let byId: [String: FileFolder]

    init(items: [FileFolderRecord], documentIds: Set<String>) {
        let records = Dictionary(items.filter { $0.kind == "folder" }.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        var parents: [String: String?] = [:]
        for id in records.keys.sorted() where parents[id] == nil {
            var path: [String] = []
            var parent: String? = id
            while let current = parent, parents[current] == nil, let folder = records[current] {
                if let start = path.firstIndex(of: current) {
                    let root = path[start...].min { $0.utf16.lexicographicallyPrecedes($1.utf16) }!
                    parents[root] = .some(nil)
                    break
                }
                path.append(current)
                parent = folder.parent_id
            }
            for child in path where parents[child] == nil {
                let parent = records[child]?.parent_id
                parents[child] = .some(parent.flatMap { records[$0] == nil ? nil : $0 })
            }
        }

        var released: [String: String?] = [:]
        func liveParent(_ id: String?) -> String? {
            var path: [String] = []
            var parent = id
            while let current = parent, records[current]?.deleted == true {
                if let known = released[current] {
                    parent = known
                    break
                }
                path.append(current)
                parent = parents[current] ?? nil
            }
            if let current = parent, records[current] == nil { parent = nil }
            for deleted in path { released[deleted] = .some(parent) }
            return parent
        }

        var locations: [String: String] = [:]
        for item in items where item.kind == "placement" && documentIds.contains(item.id) {
            if let folder = liveParent(item.folder_id) { locations[item.id] = folder }
        }
        // Legacy and newly created folders have rank zero and stay alphabetical after ranked siblings.
        let live = records.values.filter { $0.deleted != true }.sorted { a, b in
            if (a.sort_order == 0) != (b.sort_order == 0) { return b.sort_order == 0 }
            if a.sort_order != b.sort_order { return a.sort_order < b.sort_order }
            let order = (a.name ?? "").localizedCompare(b.name ?? "")
            if order != .orderedSame { return order == .orderedAscending }
            return a.id < b.id
        }
        folders = live.map { record in
            FileFolder(id: record.id, name: record.name ?? "", moduleId: record.module_id.flatMap { $0.isEmpty ? nil : $0 },
                       parentId: liveParent(parents[record.id] ?? nil))
        }
        self.locations = locations
        byId = Dictionary(uniqueKeysWithValues: folders.map { ($0.id, $0) })
    }

    func folder(_ id: String) -> FileFolder? { byId[id] }

    func children(of parent: String?) -> [FileFolder] { folders.filter { $0.parentId == parent } }

    /// Folder names from the top level down to `id`.
    func path(of id: String?) -> [String] {
        var names: [String] = []
        var visited = Set<String>()
        var current = id
        while let next = current, visited.insert(next).inserted, let folder = byId[next] {
            names.append(folder.name)
            current = folder.parentId
        }
        return names.reversed()
    }

    /// Whether `id` is `ancestor` or sits anywhere below it.
    func isInside(_ id: String?, _ ancestor: String) -> Bool {
        var visited = Set<String>()
        var current = id
        while let next = current, visited.insert(next).inserted {
            if next == ancestor { return true }
            current = byId[next]?.parentId
        }
        return false
    }
}

/// Port of the scope rules in shared-ui `FileBrowser`: which folders each
/// module section shows. A scope is a module id, or "" for Unassigned, as in
/// `LibraryDocument.moduleId`.
struct FileBrowserTree: Sendable {
    let layout: FileFolderLayout
    /// Sections in display order.
    let scopes: [String]
    private let documents: [LibraryDocument]
    private let folderScopes: [String: [String]]

    init(layout: FileFolderLayout, documents all: [LibraryDocument], modules: [NoteModule], filter: String?) {
        self.layout = layout
        let moduleIds = modules.map(\.id)
        var folderScopes: [String: [String]] = [:]
        func addScope(_ parent: String?, _ scope: String) {
            var visited = Set<String>()
            var id = parent
            while let current = id, visited.insert(current).inserted {
                var scopes = folderScopes[current] ?? []
                if scopes.contains(scope) { break }
                scopes.append(scope)
                folderScopes[current] = scopes
                id = layout.folder(current)?.parentId
            }
        }
        // Keep the path to each document and each owned folder visible in its module.
        for document in all { addScope(layout.locations[document.id], document.moduleId) }
        let documents = filter.map { id in all.filter { $0.moduleId == id } } ?? all
        var present = Set(documents.map(\.moduleId))
        for folder in layout.folders {
            guard let owner = folder.moduleId, moduleIds.isEmpty || moduleIds.contains(owner) else { continue }
            addScope(folder.id, owner)
            present.insert(owner)
        }
        if filter == nil {
            for folder in layout.children(of: nil) where folder.moduleId == nil && folderScopes[folder.id] == nil {
                addScope(folder.id, "")
                present.insert("")
            }
        }
        self.documents = documents
        self.folderScopes = folderScopes
        if let filter {
            scopes = [filter]
        } else {
            scopes = (present.contains("") ? [""] : []) + moduleIds.filter { present.contains($0) }
        }
    }

    func folders(in parent: String?, scope: String) -> [FileFolder] {
        layout.children(of: parent).filter { folder in
            if let scopes = folderScopes[folder.id] { return scopes.contains(scope) }
            // Show each empty folder once, in the first section showing its parent.
            guard let parent else { return false }
            guard let first = folderScopes[parent]?.first else { return true }
            return scope == first
        }
    }

    func documents(in parent: String?, scope: String) -> [LibraryDocument] {
        documents.filter { $0.moduleId == scope && layout.locations[$0.id] == parent }
    }
}

/// What Move to… acts on.
enum FileMoveSource: Identifiable, Sendable {
    case document(LibraryDocument)
    /// A folder and the section it was picked from.
    case folder(FileFolder, scope: String)

    var id: String {
        switch self {
        case .document(let document): document.id
        case .folder(let folder, _): folder.id
        }
    }
}

/// Destinations desktop's Move to… dialog offers, for one source.
struct FileMoveOptions: Sendable {
    /// Moving to the top level of Files keeps the module.
    let toTopLevel: Bool
    /// Folders that accept the source, with their full path.
    let folders: [(folder: FileFolder, path: String)]
    /// Module ids, "" for Unassigned, whose top level accepts the source.
    let modules: [String]

    init(_ source: FileMoveSource, layout: FileFolderLayout, documents: [LibraryDocument], moduleIds: [String], canChangeOwner: Bool) {
        let current: String?
        switch source {
        case .document(let document): current = layout.locations[document.id]
        case .folder(let folder, _): current = folder.parentId
        }
        toTopLevel = current != nil
        folders = layout.folders.compactMap { folder in
            guard folder.id != current else { return nil }
            if case .folder(let moving, _) = source, layout.isInside(folder.id, moving.id) { return nil }
            return (folder, layout.path(of: folder.id).joined(separator: " / "))
        }
        let scopes = moduleIds + [""]
        switch source {
        case .document(let document):
            modules = canChangeOwner ? scopes.filter { $0 != document.moduleId } : []
        case .folder(let folder, let scope):
            let owners = Set(documents.compactMap { document -> String? in
                layout.locations[document.id].flatMap { layout.isInside($0, folder.id) ? document.moduleId : nil }
            })
            modules = scopes.filter { target in
                if folder.parentId == nil && scope == target { return false }
                // Without ownership moves, a folder only moves where its files already belong.
                return canChangeOwner || owners.allSatisfy { $0 == target }
            }
        }
    }
}

/// Where a dragged item would land in the files list.
enum FileDropTarget: Equatable, Sendable {
    case beside(document: String, after: Bool)
    case besideFolder(String, scope: String, after: Bool)
    case into(folder: String, scope: String)
    case top(scope: String)
}

/// Desktop's drop rules, for one dragged item.
struct FileDropRules: Sendable {
    let layout: FileFolderLayout
    let documents: [LibraryDocument]
    let canChangeOwner: Bool

    func accepts(_ source: FileMoveSource, at target: FileDropTarget) -> Bool {
        switch (source, target) {
        case (.document(let moving), .beside(let id, _)):
            guard moving.id != id, let anchor = documents.first(where: { $0.id == id }) else { return false }
            return canChangeOwner || moving.moduleId == anchor.moduleId
        case (.document(let moving), .into(let folder, let scope)):
            return allows(moving, in: folder, scope: scope)
        case (.document(let moving), .top(let scope)):
            return allows(moving, in: nil, scope: scope)
        case (.folder(let moving, let from), .besideFolder(let id, let scope, _)):
            guard let anchor = layout.folder(id), !layout.isInside(id, moving.id) else { return false }
            if from == scope && anchor.parentId == moving.parentId { return true }
            return canPlace(moving, in: scope)
        case (.folder(let moving, let from), .into(let folder, let scope)):
            return !layout.isInside(folder, moving.id) && allows(moving, from: from, in: folder, scope: scope)
        case (.folder(let moving, let from), .top(let scope)):
            return allows(moving, from: from, in: nil, scope: scope)
        case (.document, .besideFolder), (.folder, .beside):
            return false
        }
    }

    private func allows(_ document: LibraryDocument, in folder: String?, scope: String) -> Bool {
        if document.moduleId == scope { return layout.locations[document.id] != folder }
        return canChangeOwner
    }

    private func allows(_ folder: FileFolder, from: String, in parent: String?, scope: String) -> Bool {
        if from == scope { return folder.parentId != parent }
        return canPlace(folder, in: scope)
    }

    // place_folder also assigns every document in the subtree to the target module.
    private func canPlace(_ folder: FileFolder, in scope: String) -> Bool {
        return canChangeOwner || documents.allSatisfy { document in
            document.moduleId == scope || !(layout.locations[document.id].map { layout.isInside($0, folder.id) } ?? false)
        }
    }

    /// The folders whose saved position changes when `id` moves beside `anchor`.
    /// Siblings hidden from this section keep their places.
    func reorder(_ id: String, beside anchor: String, after: Bool, visible: [String]) -> [(id: String, order: Int64)] {
        guard let moving = layout.folder(id), visible.contains(id) else { return [] }
        var next = visible.filter { $0 != id }
        guard let index = next.firstIndex(of: anchor) else { return [] }
        next.insert(id, at: index + (after ? 1 : 0))
        guard next != visible else { return [] }
        var slots = next.makeIterator()
        let shown = Set(visible)
        return layout.children(of: moving.parentId).enumerated().map { index, folder in
            (shown.contains(folder.id) ? slots.next() ?? folder.id : folder.id, Int64(index + 1))
        }
    }
}
