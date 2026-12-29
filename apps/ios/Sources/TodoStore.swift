import Foundation
import Observation

struct TodoSource: Codable, Equatable, Sendable {
    enum Kind: String, Codable, Sendable { case heading, pdf, question }
    let type: Kind
    let label: String
    var moduleId: String? = nil
    var headingId: String? = nil
    var documentId: String? = nil
    var page: Int? = nil
    var questionId: String? = nil

    enum CodingKeys: String, CodingKey {
        case type, label, page
        case moduleId = "module_id", headingId = "heading_id", documentId = "document_id", questionId = "question_id"
    }

    var icon: String {
        switch type {
        case .heading: "book.closed"
        case .pdf: "doc.text"
        case .question: "questionmark.circle"
        }
    }
}

struct TodoSourceRequest {
    private var pending: (id: UUID, kind: TodoSource.Kind)?

    var isOpeningHeading: Bool { pending?.kind == .heading }

    mutating func begin(_ kind: TodoSource.Kind) -> UUID? {
        guard pending == nil else { return nil }
        let id = UUID()
        pending = (id, kind)
        return id
    }

    func isCurrent(_ id: UUID) -> Bool { pending?.id == id }

    mutating func finish(_ id: UUID) {
        if isCurrent(id) { cancel() }
    }

    mutating func cancel() { pending = nil }
}

struct TodoCapture: Identifiable, Decodable {
    var id: UUID { token }
    private let token = UUID()
    let moduleId: String?
    var source: TodoSource?
    var title = ""

    enum CodingKeys: String, CodingKey {
        case moduleId = "module_id"
        case source, title
    }
}

struct TodoItem: Codable, Identifiable, Sendable {
    let id: String
    var title: String
    var moduleId: String?
    var source: TodoSource?
    /// The day it is planned for.
    var dueOn: String?
    /// The last day it can be done, shown while the Deadlines setting is on.
    var deadlineOn: String? = nil
    let createdAt: Int64
    var completedAt: Int64? = nil
    var deleted = false

    enum CodingKeys: String, CodingKey {
        case id, title, source, deleted
        case moduleId = "module_id", dueOn = "due_on", deadlineOn = "deadline_on", createdAt = "created_at", completedAt = "completed_at"
    }

    /// A deadline that has come brings its todo into Today, whatever day it is planned for.
    func deadlineReached(_ today: String) -> Bool { deadlineOn.map { $0 <= today } ?? false }

    static var timestamp: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
}

enum TodoGroup: String, CaseIterable {
    case overdue = "Overdue", today = "Today", upcoming = "Upcoming", none = "No date", done = "Done"

    static func sections(_ items: [TodoItem], moduleId: String?, today: String,
                         settling: Set<String> = [], editing: TodoPlacement? = nil,
                         deadlines: Bool = false) -> [(TodoGroup, [TodoItem])] {
        var groups: [Self: [(item: TodoItem, placement: TodoItem)]] = [:]
        for item in items {
            let pin = editing.flatMap { $0.item.id == item.id ? $0 : nil }
            let placement = pin?.item ?? item
            guard !item.deleted, moduleId == nil || placement.moduleId == moduleId else { continue }
            let group = pin?.group ?? group(for: placement, today: today, settling: settling, deadlines: deadlines)
            groups[group, default: []].append((item, placement))
        }
        return allCases.compactMap { group in
            guard let rows = groups[group] else { return nil }
            let sorted = rows.sorted { left, right in
                let a = left.placement
                let b = right.placement
                switch group {
                case .done: return (a.completedAt ?? 0, a.id) > (b.completedAt ?? 0, b.id)
                case .none: return (a.createdAt, a.id) > (b.createdAt, b.id)
                case .today: return (a.createdAt, a.id) < (b.createdAt, b.id)
                default: return (a.dueOn ?? "", a.createdAt, a.id) < (b.dueOn ?? "", b.createdAt, b.id)
                }
            }
            guard group == .done, sorted.count > 100 else { return (group, sorted.map(\.item)) }
            var recent = Array(sorted.prefix(100).map(\.item))
            if let editing, editing.group == .done, !recent.contains(where: { $0.id == editing.item.id }),
               let pinned = sorted.first(where: { $0.item.id == editing.item.id })?.item {
                recent[recent.count - 1] = pinned
            }
            return (group, recent)
        }
    }

    static func group(for item: TodoItem, today: String, settling: Set<String>, deadlines: Bool) -> TodoGroup {
        if item.completedAt != nil && !settling.contains(item.id) { return .done }
        if let due = item.dueOn, due < today { return .overdue }
        if item.dueOn == today || (deadlines && item.deadlineReached(today)) { return .today }
        return item.dueOn == nil ? .none : .upcoming
    }
}

struct TodoPlacement {
    let item: TodoItem
    let group: TodoGroup
}

enum TodoField: Encodable, Sendable {
    case title(String), dueOn(String?), deadlineOn(String?), completedAt(Int64?), moduleId(String?), source(TodoSource?), deleted(Bool)
    static func encode(_ fields: [Self], to encoder: Encoder) throws {
        var box = encoder.container(keyedBy: TodoItem.CodingKeys.self)
        for field in fields {
            switch field {
            case .title(let value): try box.encode(value, forKey: .title)
            case .dueOn(let value): try box.encode(value, forKey: .dueOn)
            case .deadlineOn(let value): try box.encode(value, forKey: .deadlineOn)
            case .completedAt(let value): try box.encode(value, forKey: .completedAt)
            case .moduleId(let value): try box.encode(value, forKey: .moduleId)
            case .source(let value): try box.encode(value, forKey: .source)
            case .deleted(let value): try box.encode(value, forKey: .deleted)
            }
        }
    }

    func encode(to encoder: Encoder) throws { try Self.encode([self], to: encoder) }
}

struct TodoWrite: Encodable, Sendable {
    struct Fields: Encodable, Sendable {
        let values: [TodoField]
        func encode(to encoder: Encoder) throws { try TodoField.encode(values, to: encoder) }
    }

    struct Patch: Encodable, Sendable {
        let id: String
        let change: Fields
        let expected: Fields?
    }

    var todo: TodoItem? = nil
    var patch: Patch? = nil
}

@MainActor @Observable
final class TodoStore {
    private(set) var items: [TodoItem] = []
    private var completionBatch = TodoCompletionBatch()
    var settling: Set<String> { completionBatch.ids }
    @ObservationIgnored private var composers: [String?: TodoComposerState] = [:]
    @ObservationIgnored private var composerModuleIds: Set<String>?
    var titleEdit: TodoTitleEdit?
    private(set) var deletedId: String?
    private var checkOverrides: [String: Check] = [:]
    private var settleTask: Task<Void, Never>?
    private var writeTail: Task<Bool, Never>?
    private var refreshGeneration = 0
    var today = Date()
    var error: String?

    private struct Check {
        let token = UUID()
        let checked: Bool
    }

    func dueCount(deadlines: Bool) -> Int {
        let key = TodoDate().key(today)
        return items.filter { !$0.deleted && !isChecked($0) && (($0.dueOn.map { $0 <= key } ?? false) || (deadlines && $0.deadlineReached(key))) }.count
    }

    func isChecked(_ item: TodoItem) -> Bool {
        checkOverrides[item.id]?.checked ?? (item.completedAt != nil)
    }

    func composer(in scope: String?) -> TodoComposerState {
        if let composer = composers[scope] { return composer }
        let composer = TodoComposerState(scope: scope) { [weak self] in self?.restoreOrphanedDraft() }
        composers[scope] = composer
        return composer
    }

    func availableComposerModule(_ id: String?) -> String? {
        guard let id, composerModuleIds?.contains(id) != false else { return nil }
        return id
    }

    func updateComposerModules(_ ids: Set<String>) {
        composerModuleIds = ids
        composers[nil]?.clearMissingModule(in: ids)
        restoreOrphanedDraft()
    }

    private func restoreOrphanedDraft() {
        guard let ids = composerModuleIds else { return }
        if let all = composers[nil], all.draft.hasText || all.submitting { return }
        for id in composers.keys.compactMap({ $0 }).sorted() where !ids.contains(id) {
            guard let orphan = composers[id], !orphan.submitting else { continue }
            composers[id] = nil
            guard orphan.draft.hasText else { continue }
            var draft = orphan.draft
            draft.moduleId = nil
            composer(in: nil).setDraft(draft)
            break
        }
    }

    func refresh(_ client: CoreClient) async {
        refreshGeneration += 1
        let generation = refreshGeneration
        do {
            let records: [TodoItem] = try await client.call("todos", Empty())
            guard generation == refreshGeneration else { return }
            items = records
            if let editing = titleEdit,
               !records.contains(where: { $0.id == editing.placement.item.id && !$0.deleted }) {
                titleEdit = nil
            }
        } catch {
            if generation == refreshGeneration { self.error = error.localizedDescription }
        }
    }

    @discardableResult
    private func write(_ args: TodoWrite, with client: CoreClient, onConflict: (() -> Void)? = nil) -> Task<Bool, Never> {
        let previous = writeTail
        let task = Task {
            _ = await previous?.value
            do {
                let applied: Bool = try await client.call("save_todo", args)
                await refresh(client)
                if !applied { onConflict?() }
                return applied
            } catch {
                self.error = error.localizedDescription
                return false
            }
        }
        writeTail = task
        return task
    }

    func add(_ title: String, module: String?, date: String?, deadline: String? = nil, source: TodoSource?, client: CoreClient) async -> Bool {
        let item = TodoItem(id: UUID().uuidString.lowercased(), title: title, moduleId: module, source: source,
                            dueOn: date, deadlineOn: deadline, createdAt: TodoItem.timestamp)
        return await write(TodoWrite(todo: item), with: client).value
    }

    @discardableResult
    func update(_ id: String, _ changes: [TodoField], client: CoreClient, expected: [TodoField] = [.deleted(false)],
                onConflict: (() -> Void)? = nil) -> Task<Bool, Never> {
        write(TodoWrite(patch: .init(id: id, change: .init(values: changes),
                                     expected: .init(values: expected))), with: client, onConflict: onConflict)
    }

    func saveTitleEdit(_ editing: TodoTitleEdit, client: CoreClient, explicitly: Bool = false) async {
        guard titleEdit === editing, !editing.saving, explicitly || !editing.needsExplicitRetry else { return }
        let changes = editing.changes(now: today)
        guard !changes.isEmpty else { titleEdit = nil; return }
        let id = editing.placement.item.id
        editing.saving = true
        defer { editing.saving = false }
        let saved = await update(id, changes, client: client, expected: editing.expected(for: changes)) {
            guard self.titleEdit === editing, let current = self.items.first(where: { $0.id == id && !$0.deleted }) else { return }
            editing.rebase(on: current)
            self.error = "This todo changed elsewhere. Press Return again to save your draft."
        }.value
        if saved, titleEdit === editing {
            titleEdit = nil
        }
    }

    func toggle(_ item: TodoItem, client: CoreClient) {
        let check = Check(checked: !isChecked(item))
        checkOverrides[item.id] = check
        completionBatch.record(item.id, checked: check.checked, now: .now)
        if check.checked, let deadline = completionBatch.deadline {
            settleTask?.cancel()
            settleTask = Task {
                do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
                settleExpiredChecks()
            }
        }
        let write = update(item.id, [.completedAt(check.checked ? TodoItem.timestamp : nil)], client: client)
        Task {
            let applied = await write.value
            guard checkOverrides[item.id]?.token == check.token else { return }
            checkOverrides[item.id] = nil
            completionBatch.finished(item.id, applied: applied)
            settleExpiredChecks()
        }
    }

    func settleExpiredChecks() {
        completionBatch.settle(now: .now)
    }

    func delete(_ item: TodoItem, client: CoreClient) {
        let write = update(item.id, [.deleted(true)], client: client)
        Task { if await write.value { deletedId = item.id } }
    }

    func undoDelete(client: CoreClient) {
        guard let id = deletedId else { return }
        deletedId = nil
        update(id, [.deleted(false)], client: client, expected: [.deleted(true)])
    }

    func dismissUndo() { deletedId = nil }
}

struct TodoCompletionBatch {
    private(set) var ids: Set<String> = []
    private(set) var deadline: ContinuousClock.Instant?
    private var writing: Set<String> = []

    mutating func record(_ id: String, checked: Bool, now: ContinuousClock.Instant) {
        if checked {
            ids.insert(id)
            deadline = now + .milliseconds(1500)
        }
        if ids.contains(id) { writing.insert(id) }
    }

    mutating func finished(_ id: String, applied: Bool) {
        writing.remove(id)
        if !applied { ids.remove(id) }
    }

    mutating func settle(now: ContinuousClock.Instant) {
        guard let deadline, now >= deadline, writing.isEmpty else { return }
        ids.removeAll()
        self.deadline = nil
    }
}
