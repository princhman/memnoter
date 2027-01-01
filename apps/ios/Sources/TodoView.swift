import SwiftUI

private let todoAccent = Color("BrandAccent")
// Native navigation uses the monochrome BrandAccent. Match the desktop
// Todo's semantic accent for its completion and date recognition feedback.
private let todoFeedback = Color("TodoAccent")

struct TodoDraft: Equatable {
    var text = "" {
        didSet {
            if !hasText {
                moduleId = nil
                chosenDate = nil
                overridesDate = false
                deadline = nil
            }
        }
    }
    var moduleId: String?
    var chosenDate: String?
    var overridesDate = false
    var deadline: String?

    var hasText: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    mutating func choose(_ date: String?, for kind: TodoDateKind) {
        switch kind {
        case .date:
            chosenDate = date
            overridesDate = true
        case .deadline: deadline = date
        }
    }

    func parsed(_ now: Date) -> TodoDate.Match? { overridesDate ? nil : TodoDate().parse(text, now: now) }

    func dueOn(_ now: Date) -> String? { overridesDate ? chosenDate : parsed(now)?.dueOn }

    func title(_ now: Date) -> String {
        parsed(now)?.title ?? text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

@MainActor @Observable
final class TodoComposerState {
    let scope: String?
    private(set) var draft = TodoDraft()
    private(set) var submitting = false
    private let becameAvailable: () -> Void

    init(scope: String?, becameAvailable: @escaping () -> Void) {
        self.scope = scope
        self.becameAvailable = becameAvailable
    }

    func setDraft(_ value: TodoDraft) {
        guard !submitting else { return }
        let cleared = draft.hasText && !value.hasText
        draft = value
        if cleared { becameAvailable() }
    }

    func clearMissingModule(in modules: Set<String>) {
        if let picked = draft.moduleId, !modules.contains(picked) { draft.moduleId = nil }
    }

    @discardableResult
    func add(_ text: String, store: TodoStore, client: CoreClient, deadlines: Bool = true) -> Task<Void, Never>? {
        guard !submitting else { return nil }
        let owner = store.availableComposerModule(scope ?? draft.moduleId)
        if let scope, owner != scope { return nil }
        var submitted = draft
        submitted.text = text
        guard submitted.hasText else { setDraft(submitted); return nil }
        draft = submitted
        let title = draft.title(store.today)
        let due = draft.dueOn(store.today)
        let deadline = deadlines ? draft.deadline : nil
        submitting = true
        return Task {
            defer {
                submitting = false
                becameAvailable()
            }
            if await store.add(title, module: owner, date: due, deadline: deadline, source: nil, client: client) {
                draft = TodoDraft()
            }
        }
    }
}

@MainActor @Observable
final class TodoTitleEdit {
    let placement: TodoPlacement
    var title: String
    var saving = false
    private var retryBaseline: TodoItem?
    var needsExplicitRetry: Bool { retryBaseline != nil }

    init(_ item: TodoItem, group: TodoGroup) {
        placement = TodoPlacement(item: item, group: group)
        title = item.title
    }

    func changes(now: Date) -> [TodoField] {
        let original = placement.item
        guard title != original.title else { return [] }
        let parsed = TodoDate().parse(title, now: now)
        let text = parsed?.title ?? title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return [] }
        var changes: [TodoField] = []
        if text != original.title { changes.append(.title(text)) }
        if let parsed, parsed.dueOn != original.dueOn { changes.append(.dueOn(parsed.dueOn)) }
        return changes
    }

    func expected(for changes: [TodoField]) -> [TodoField] {
        let baseline = retryBaseline ?? placement.item
        var fields: [TodoField] = [.deleted(false), .title(baseline.title)]
        let changesDate = changes.contains {
            if case .dueOn = $0 { return true }
            return false
        }
        if changesDate { fields.append(.dueOn(baseline.dueOn)) }
        return fields
    }

    func rebase(on item: TodoItem) { retryBaseline = item }
}

struct TodoView: View {
    let client: CoreClient
    let store: TodoStore
    let modules: [NoteModule]
    let moduleId: String?
    let active: Bool
    let open: (TodoItem) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.scenePhase) private var scenePhase
    @ScaledMetric(relativeTo: .body) private var titleLine: CGFloat = 21
    @AppStorage("todoDeadlines") private var deadlines = false
    @State private var doneExpanded = false
    private var editing: TodoTitleEdit? { store.titleEdit }
    @State private var calendar: TodoCalendarRequest?
    @State private var availableWidth: CGFloat = 0
    @State private var focus: String?
    @State private var composerFocused = false

    var body: some View {
        let sections = TodoGroup.sections(store.items, moduleId: moduleId,
                                          today: TodoDate().key(store.today), settling: store.settling, editing: editing?.placement,
                                          deadlines: deadlines)
        let listInset: CGFloat = 16
        let columnMargin = max(0, (availableWidth - 720) / 2)
        List {
            TodoListComposer(client: client, store: store, modules: modules,
                             focused: $composerFocused, state: store.composer(in: moduleId))
                .id(moduleId)
                .listRowInsets(EdgeInsets(top: 5, leading: listInset, bottom: 5, trailing: listInset))
                .listRowSeparator(.hidden)

            if sections.isEmpty {
                Text("No todos yet")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .listRowInsets(EdgeInsets(top: 0, leading: listInset, bottom: 0, trailing: listInset))
                    .listRowSeparator(.hidden)
            }
            ForEach(sections, id: \.0) { group, items in
                Section {
                    if group == .done {
                        Button {
                            withAnimation(reduceMotion ? nil : .smooth(duration: 0.22)) { doneExpanded.toggle() }
                        } label: {
                            HStack(spacing: 6) {
                                Text("Done")
                                Image(systemName: doneExpanded ? "chevron.down" : "chevron.right")
                                    .font(.caption2.weight(.semibold))
                            }
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(.secondary)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityValue(doneExpanded ? "Expanded" : "Collapsed")
                        .listRowInsets(EdgeInsets(top: 0, leading: listInset, bottom: 0, trailing: listInset))
                        .listRowSeparator(.hidden)
                    }
                    if group != .done || doneExpanded {
                        ForEach(items) { item in row(item, group: group, inset: listInset) }
                    }
                } header: {
                    if group != .done {
                        Text(group.rawValue)
                            .font(.subheadline.weight(.semibold))
                            .textCase(nil)
                            .accessibilityAddTraits(.isHeader)
                            // Plain list headers ignore the content margins.
                            .listRowInsets(EdgeInsets(top: 0, leading: listInset + columnMargin, bottom: 0, trailing: listInset + columnMargin))
                    }
                }
            }
        }
        .listStyle(.plain)
        // Narrow the rows themselves, so a long press lifts only the column, not the whole width.
        .contentMargins(.horizontal, columnMargin, for: .scrollContent)
        .tint(todoAccent)
        .listSectionSpacing(12)
        .scrollDismissesKeyboard(.interactively)
        .animation(reduceMotion ? nil : .smooth(duration: 0.28), value: store.settling.isEmpty)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { availableWidth = $0 }
        .onChange(of: focus) { previous, next in
            if let previous, previous != next, editing?.placement.item.id == previous { finishEditing() }
        }
        .onChange(of: moduleId) { _, _ in finishEditing(); focus = nil; composerFocused = false }
        .onChange(of: active) { _, active in
            if !active { finishEditing(); focus = nil; composerFocused = false }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { finishEditing(); focus = nil }
        }
        .onDisappear { finishEditing() }
        .toolbar {
            if focus != nil {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Hide keyboard", systemImage: "keyboard.chevron.compact.down") { focus = nil }
                        .labelStyle(.iconOnly)
                }
            }
        }
        .sheet(item: $calendar) { target in
            if let id = target.todo {
                TodoCalendarSheet(kind: target.kind, value: target.value, now: store.today) { date in
                    store.update(id, [target.kind.field(date)], client: client)
                }
            }
        }
        .overlay(alignment: .bottom) {
            if let deleted = store.deletedId {
                HStack(spacing: 12) {
                    Text("Todo deleted").font(.subheadline)
                    Button("Undo") { store.undoDelete(client: client) }
                        .fontWeight(.semibold).frame(minWidth: 44, minHeight: 44)
                    Button("Dismiss", systemImage: "xmark") { store.dismissUndo() }
                        .labelStyle(.iconOnly).foregroundStyle(.secondary).frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .padding(.leading, 16)
                .background(.regularMaterial, in: Capsule())
                .padding(.bottom, 8)
                .task(id: deleted) {
                    do { try await Task.sleep(for: .seconds(7)) } catch { return }
                    if store.deletedId == deleted { store.dismissUndo() }
                }
            }
        }
    }

    private var firstLineHeight: CGFloat { max(44, titleLine + 16) }

    // In Today for its deadline, a row still says which later day it is planned for.
    private func hidesDate(_ item: TodoItem, group: TodoGroup) -> Bool {
        let today = TodoDate().key(store.today)
        let plannedLater = deadlines && item.deadlineReached(today) && item.dueOn.map { $0 > today } ?? false
        return group == .today && !plannedLater
    }

    // What a date takes up, so a deadline can sit right beside it. Its touch area is wider
    // and runs on into the margin.
    private func dateWidth(_ date: String?) -> CGFloat {
        let font = UIFont.preferredFont(forTextStyle: .footnote)
        guard let date else {
            return UIImage(systemName: "calendar", withConfiguration: UIImage.SymbolConfiguration(font: font))?.size.width.rounded(.up) ?? 18
        }
        let digits = UIFont.monospacedDigitSystemFont(ofSize: font.pointSize, weight: .regular)
        return (TodoDate().label(date, now: store.today) as NSString).size(withAttributes: [.font: digits]).width.rounded(.up)
    }

    private func row(_ item: TodoItem, group: TodoGroup, inset: CGFloat) -> some View {
        let checked = store.isChecked(item)
        let inlineSource = availableWidth >= 600 && !typeSize.isAccessibilitySize
        let deadlineBeside = deadlines && inlineSource && item.deadlineOn != nil
        let hidesDate = hidesDate(item, group: group)
        let deadlineBelow = deadlines && !inlineSource && item.deadlineOn != nil
        let belowTitle = deadlineBelow || !inlineSource && (item.source != nil || (moduleId == nil && modules.contains { $0.id == item.moduleId }))
        return HStack(alignment: .top, spacing: 6) {
            Button {
                store.toggle(item, client: client)
            } label: {
                ZStack {
                    if checked {
                        Circle().fill(todoFeedback)
                            .environment(\.colorScheme, .light)
                        Image(systemName: "checkmark")
                            .font(.system(size: titleLine * 0.55, weight: .bold))
                            .foregroundStyle(.white)
                    } else {
                        Circle().strokeBorder(.secondary, lineWidth: 1.4)
                    }
                }
                    .frame(width: titleLine, height: titleLine)
                    .frame(width: max(44, titleLine + 8), height: firstLineHeight)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(checked ? "Mark incomplete: \(item.title)" : "Complete: \(item.title)")
            .accessibilityIdentifier("todo.check.\(item.title)")
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top, spacing: 14) {
                    title(item, group: group, checked: checked, hasSecondaryLine: belowTitle)
                    if inlineSource { metadata(item, inline: true) }
                }
                if !inlineSource {
                    let line = typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                        : AnyLayout(HStackLayout(alignment: .top, spacing: 14))
                    line {
                        if deadlineBelow { deadlineMenu(item, checked: checked, inline: false) }
                        metadata(item, inline: false)
                    }
                }
            }
            if deadlineBeside { deadlineMenu(item, checked: checked, inline: true).padding(.horizontal, 6) }
            TodoDateMenu(value: item.dueOn, now: store.today, overdue: group == .overdue && !checked,
                         hideLabel: hidesDate, height: firstLineHeight,
                         alignment: deadlineBeside ? .leading : .trailing,
                         deadline: deadlines ? dateActions(item, .deadline) : nil,
                         actions: dateActions(item, .date))
                .frame(width: deadlineBeside ? dateWidth(hidesDate ? nil : item.dueOn) : nil, alignment: .leading)
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 0, leading: inset - 8, bottom: 0, trailing: inset))
        .listRowSeparator(.hidden)
        .contextMenu {
            Button("Edit", systemImage: "pencil") { beginEditing(item, group: group) }
            Menu("Date", systemImage: "calendar") {
                dateActions(item, .date)
            }
            if deadlines {
                Menu("Deadline", systemImage: "flag") { dateActions(item, .deadline) }
            }
            Menu("Module", systemImage: "book.closed") {
                TodoModuleChoices(modules: modules, selection: item.moduleId) {
                    store.update(item.id, [.moduleId($0)], client: client)
                }
            }
            if item.source != nil {
                Button("Remove link", systemImage: "link.badge.minus") { store.update(item.id, [.source(nil)], client: client) }
            }
            Button("Delete", systemImage: "trash", role: .destructive) { store.delete(item, client: client) }
        }
        .swipeActions(edge: .trailing) {
            Button("Delete", systemImage: "trash", role: .destructive) { store.delete(item, client: client) }
        }
    }

    private func dateActions(_ item: TodoItem, _ kind: TodoDateKind) -> TodoDateActions {
        let value = kind == .date ? item.dueOn : item.deadlineOn
        return TodoDateActions(kind: kind, value: value, now: store.today,
                               choose: { store.update(item.id, [kind.field($0)], client: client) },
                               calendar: { calendar = TodoCalendarRequest(todo: item.id, kind: kind, value: value) })
    }

    @ViewBuilder private func deadlineMenu(_ item: TodoItem, checked: Bool, inline: Bool) -> some View {
        if let deadline = item.deadlineOn {
            let label = TodoDate().label(deadline, now: store.today)
            let missed = deadline < TodoDate().key(store.today) && !checked
            Menu { dateActions(item, .deadline) } label: {
                HStack(spacing: 4) {
                    Image(systemName: "flag").font(.caption)
                    Text(label).monospacedDigit().lineLimit(1)
                }
                .font(.footnote)
                .foregroundStyle(missed ? Color.red : .secondary)
                .frame(minWidth: 44, minHeight: inline ? firstLineHeight : 44, alignment: inline ? .trailing : .topLeading)
                .contentShape(Rectangle())
            }
            .fixedSize(horizontal: true, vertical: false)
            // As for a source link, the next row may use the space under the label.
            .padding(.bottom, inline || typeSize.isAccessibilitySize ? 0 : -22)
            .accessibilityLabel("Deadline")
            .accessibilityValue(label)
            .accessibilityIdentifier("todo.deadline.\(item.title)")
        }
    }

    private func title(_ item: TodoItem, group: TodoGroup, checked: Bool, hasSecondaryLine: Bool) -> some View {
        let edit = editing?.placement.item.id == item.id ? editing : nil
        let top = (firstLineHeight - titleLine) / 2
        let bottom = hasSecondaryLine ? 3 : top
        return Text(edit.map { $0.title.isEmpty ? " " : $0.title } ?? item.title)
            .strikethrough(checked && edit == nil)
            .foregroundStyle(checked ? .secondary : .primary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(edit == nil ? 1 : 0)
            .accessibilityHidden(true)
            .overlay {
                if let edit {
                    TodoTitleField(editing: edit,
                        focused: Binding(get: { focus == item.id }, set: { focused in
                            if focused { focus = item.id }
                            else if focus == item.id { focus = nil }
                        }), finish: {
                            finishEditing(explicitly: true)
                            focus = nil
                        })
                }
            }
            .padding(.top, top)
            .padding(.bottom, bottom)
            .overlay(alignment: .topLeading) {
                if edit == nil {
                    Button { beginEditing(item, group: group) } label: {
                        Color.clear
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel(item.title)
                    .accessibilityIdentifier("todo.title.\(item.title)")
                }
            }
    }

    @ViewBuilder private func metadata(_ item: TodoItem, inline: Bool) -> some View {
        if let source = item.source {
            Button { focus = nil; composerFocused = false; open(item) } label: {
                TodoSourceLabel(source: source, lineLimit: inline ? 1 : 2)
                    .frame(minWidth: 44, minHeight: inline ? firstLineHeight : 44,
                           alignment: inline ? .leading : .topLeading)
                    .contentShape(Rectangle())
            }
            .frame(maxWidth: inline ? 198 : nil, alignment: inline ? .trailing : .leading)
            // Keep the link's hit area while letting the next row use its trailing whitespace.
            .padding(.bottom, inline || typeSize.isAccessibilitySize ? 0 : -22)
            .accessibilityIdentifier("todo.source.\(item.title)")
        } else if moduleId == nil, let module = modules.first(where: { $0.id == item.moduleId }) {
            Text(module.name).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                .frame(minHeight: inline ? firstLineHeight : 0)
                .padding(.bottom, inline ? 0 : 5)
        }
    }

    private func beginEditing(_ item: TodoItem, group: TodoGroup) {
        if let editing, editing.placement.item.id != item.id {
            finishEditing()
            return
        }
        if editing == nil { store.titleEdit = TodoTitleEdit(item, group: group) }
        composerFocused = false
        focus = item.id
    }

    private func finishEditing(explicitly: Bool = false) {
        guard let editing else { return }
        Task { await store.saveTitleEdit(editing, client: client, explicitly: explicitly) }
    }
}

private struct TodoSourceLabel: View {
    let source: TodoSource
    var lineLimit = 2

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: source.icon)
                .font(.caption2)
                .accessibilityHidden(true)
            Text(source.label).lineLimit(lineLimit)
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.leading)
        .accessibilityElement(children: .combine)
    }
}

private struct TodoTitleField: UIViewRepresentable {
    @Bindable var editing: TodoTitleEdit
    @Binding var focused: Bool
    let finish: () -> Void

    func makeUIView(context: Context) -> Field {
        let view = Field()
        view.text = editing.title
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.textContainer.widthTracksTextView = true
        view.textContainer.lineBreakMode = .byWordWrapping
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.returnKeyType = .done
        view.accessibilityLabel = "Title"
        view.accessibilityIdentifier = "todo.titleEditor"
        view.delegate = context.coordinator
        return view
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Field, context: Context) -> CGSize? {
        guard let width = proposal.width, let height = proposal.height else { return nil }
        return CGSize(width: width, height: height)
    }

    func updateUIView(_ view: Field, context: Context) {
        context.coordinator.parent = self
        view.isEditable = !editing.saving
        guard view.isFirstResponder != focused else { return }
        Task { @MainActor [weak view, weak coordinator = context.coordinator] in
            guard let view, view.window != nil, let coordinator else { return }
            if coordinator.parent.focused, view.isEditable { view.becomeFirstResponder() }
            else if !coordinator.parent.focused { view.resignFirstResponder() }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Field: UITextView {
        private(set) var pasting = false
        override func paste(_ sender: Any?) {
            pasting = true
            defer { pasting = false }
            super.paste(sender)
        }
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var parent: TodoTitleField
        init(parent: TodoTitleField) { self.parent = parent }

        func textViewDidChange(_ textView: UITextView) { parent.editing.title = textView.text }
        func textViewDidBeginEditing(_ textView: UITextView) { parent.focused = true }
        func textViewDidEndEditing(_ textView: UITextView) {
            Task { @MainActor [weak self, weak textView] in
                guard let self, let textView, !textView.isFirstResponder else { return }
                parent.focused = false
            }
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard text.contains(where: \.isNewline) else { return true }
            if text == "\n", (textView as? Field)?.pasting == false {
                if textView.markedTextRange == nil { parent.finish() }
            } else {
                textView.selectedRange = range
                textView.insertText(text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
                    .joined(separator: " "))
            }
            return false
        }
    }
}

/// Keep the typing state here so the list only regroups when stored todos change.
private struct TodoListComposer: View {
    let client: CoreClient
    let store: TodoStore
    let modules: [NoteModule]
    @Binding var focused: Bool
    let state: TodoComposerState
    @State private var submission = TodoInputSubmission()
    @State private var calendar: TodoCalendarRequest?
    @AppStorage("todoDeadlines") private var deadlines = false

    private var draft: Binding<TodoDraft> {
        Binding(get: { state.draft }, set: {
            var draft = $0
            draft.moduleId = store.availableComposerModule(draft.moduleId)
            state.setDraft(draft)
        })
    }

    var body: some View {
        TodoComposer(draft: draft, modules: state.scope == nil ? modules : nil, now: store.today,
                     focused: $focused, submission: submission, isSaving: { state.submitting },
                     add: { state.add($0, store: store, client: client, deadlines: deadlines) },
                     showCalendar: { if !state.submitting { calendar = $0 } })
            .sheet(item: $calendar) { target in
                TodoCalendarSheet(kind: target.kind, value: target.value, now: store.today) {
                    var updated = state.draft
                    updated.choose($0, for: target.kind)
                    state.setDraft(updated)
                }
            }
    }
}

extension View {
    func todoCapturePanel(client: CoreClient?, store: TodoStore?, capture: Binding<TodoCapture?>) -> some View {
        modifier(TodoCapturePresentation(client: client, store: store, capture: capture))
    }
}

private struct TodoCapturePresentation: ViewModifier {
    let client: CoreClient?
    let store: TodoStore?
    @Binding var capture: TodoCapture?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.horizontalSizeClass) private var sizeClass

    func body(content: Content) -> some View {
        let presented = capture != nil
        content
            .accessibilityHidden(presented)
            .allowsHitTesting(!presented)
            .overlay {
                if let capture, let client, let store {
                    ZStack(alignment: sizeClass == .compact ? .bottom : .center) {
                        Color.black.opacity(0.22)
                            .ignoresSafeArea()
                            .accessibilityHidden(true)
                            .transition(.opacity)
                        TodoCaptureSheet(client: client, store: store, capture: capture) {
                            self.capture = nil
                        }
                        .id(capture.id)
                        .frame(maxWidth: 460)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .transition(.offset(y: reduceMotion ? 0 : 14).combined(with: .opacity))
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.20), value: capture?.id)
    }
}

private struct TodoCaptureSheet: View {
    let client: CoreClient
    let store: TodoStore
    let capture: TodoCapture
    let dismiss: () -> Void
    @State private var composerFocused = false
    @State private var draft: TodoDraft
    @State private var source: TodoSource?
    @State private var saving = false
    @AppStorage("todoDeadlines") private var deadlines = false
    @State private var calendar: TodoCalendarRequest?
    @State private var submission = TodoInputSubmission()

    init(client: CoreClient, store: TodoStore, capture: TodoCapture, dismiss: @escaping () -> Void) {
        self.client = client
        self.store = store
        self.capture = capture
        self.dismiss = dismiss
        _draft = State(initialValue: TodoDraft(text: capture.title))
        _source = State(initialValue: capture.source)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Button("Cancel", action: cancel)
                    .font(.subheadline)
                    .frame(minHeight: 44)
                    .disabled(saving)
                Text("Add to Todo")
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                    .frame(maxWidth: .infinity)
                Button("Add") { submission.submit(save) }
                    .font(.subheadline.weight(.semibold))
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityIdentifier("todo.capture.add")
                    .disabled(!draft.hasText || saving)
            }
            .padding(.horizontal, 16)
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    TodoComposer(draft: $draft, modules: nil, now: store.today, focused: $composerFocused,
                                 submission: submission, isSaving: { saving }, add: save, showsAddButton: false,
                                 showCalendar: { calendar = $0 })
                    if let source {
                        HStack(spacing: 8) {
                            TodoSourceLabel(source: source)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Button("Remove link", systemImage: "xmark") {
                                if !saving { self.source = nil }
                            }
                                .labelStyle(.iconOnly)
                                .frame(width: 44, height: 44)
                                .buttonStyle(.plain)
                        }
                    }
                    if let error = store.error {
                        Text(error).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 10)
            }
            .disabled(saving)
            .scrollBounceBehavior(.basedOnSize)
            .fixedSize(horizontal: false, vertical: true)
            .sheet(item: $calendar) { target in
                TodoCalendarSheet(kind: target.kind, value: target.value, now: store.today) {
                    draft.choose($0, for: target.kind)
                }
            }
        }
        .background {
            RoundedRectangle(cornerRadius: 24)
                .fill(Color(uiColor: .systemBackground))
                .shadow(color: .black.opacity(0.16), radius: 18, y: 5)
        }
        .tint(todoAccent)
        .accessibilityAction(.escape, cancel)
        .task {
            // A toolbar menu can still own the keyboard window as it dismisses.
            // Hand it off after its dismissal transition.
            do { try await Task.sleep(for: .milliseconds(280)) } catch { return }
            for _ in 0..<8 {
                guard !Task.isCancelled, !saving else { return }
                if let field = submission.field, field.window?.isKeyWindow == true, field.isEnabled {
                    if field.isFirstResponder || field.becomeFirstResponder() { return }
                }
                do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
            }
        }
    }

    private func cancel() {
        if !saving { dismiss() }
    }

    private func save(_ text: String) {
        guard !saving else { return }
        draft.text = text
        guard draft.hasText else { return }
        let title = draft.title(store.today)
        let due = draft.dueOn(store.today)
        let deadline = deadlines ? draft.deadline : nil
        let source = source
        saving = true
        store.error = nil
        Task {
            if await store.add(title, module: capture.moduleId, date: due, deadline: deadline, source: source, client: client) {
                dismiss()
            }
            saving = false
        }
    }
}

private struct TodoComposer: View {
    @Binding var draft: TodoDraft
    let modules: [NoteModule]?
    let now: Date
    @Binding var focused: Bool
    let submission: TodoInputSubmission
    let isSaving: () -> Bool
    let add: (String) -> Void
    var showsAddButton = true
    let showCalendar: (TodoCalendarRequest) -> Void
    @AppStorage("todoDeadlines") private var deadlines = false

    var body: some View {
        let parsed = draft.parsed(now)
        let due = draft.overridesDate ? draft.chosenDate : parsed?.dueOn
        HStack(spacing: 0) {
            if showsAddButton {
                Button { submission.submit(add) } label: {
                    Image(systemName: "plus")
                        .foregroundStyle(draft.hasText ? todoAccent : Color.secondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Add todo")
                .disabled(!draft.hasText)
                .allowsHitTesting(!isSaving())
            } else {
                Color.clear.frame(width: 8).accessibilityHidden(true)
            }
            TodoComposerField(text: $draft.text, focused: $focused, dateRange: parsed?.range,
                              submission: submission, isSaving: isSaving, submit: add)
                .frame(minHeight: 44)
                .frame(maxWidth: .infinity)
                .layoutPriority(1)
            Group {
                if draft.hasText {
                    TodoDateMenu(value: due, now: now, overdue: false, composer: true,
                                 deadline: deadlines ? dateActions(.deadline, value: draft.deadline) : nil,
                                 actions: dateActions(.date, value: due))
                } else { Color.clear.accessibilityHidden(true) }
            }
            .frame(width: 48, height: 44)
            .allowsHitTesting(!isSaving())
            if deadlines, let deadline = draft.deadline {
                Menu { dateActions(.deadline, value: deadline) } label: {
                    Image(systemName: "flag.fill")
                        .font(.footnote)
                        .foregroundStyle(todoAccent)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Deadline")
                .accessibilityValue(TodoDate().label(deadline, now: now))
                .allowsHitTesting(!isSaving())
            }
            if let modules {
                Group {
                    if draft.hasText {
                        Menu {
                            TodoModuleChoices(modules: modules, selection: draft.moduleId) { draft.moduleId = $0 }
                        } label: {
                            Image(systemName: draft.moduleId == nil ? "book.closed" : "book.closed.fill")
                                .font(.footnote)
                                .foregroundStyle(draft.moduleId == nil ? Color.secondary : todoAccent)
                                .frame(width: 44, height: 44)
                        }
                        .accessibilityLabel("Todo module")
                        .accessibilityValue(modules.first { $0.id == draft.moduleId }?.name ?? "No module")
                    } else { Color.clear.accessibilityHidden(true) }
                }
                .frame(width: 44, height: 44)
                .allowsHitTesting(!isSaving())
            }
        }
        .buttonStyle(.plain)
        .padding(.trailing, modules == nil ? 4 : 0)
        .tint(todoAccent)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
    }

    private func dateActions(_ kind: TodoDateKind, value: String?) -> TodoDateActions {
        TodoDateActions(kind: kind, value: value, now: now,
                        choose: { draft.choose($0, for: kind) },
                        calendar: { showCalendar(TodoCalendarRequest(todo: nil, kind: kind, value: value)) })
    }
}

@MainActor
final class TodoInputSubmission {
    weak var field: UITextField?

    func submit(_ add: (String) -> Void) {
        guard let field, field.isEnabled, field.markedTextRange == nil else { return }
        add(field.text ?? "")
    }
}

/// A SwiftUI TextField resigns on Return. A native delegate can submit while
/// keeping the same text input and keyboard active for the next todo.
private struct TodoComposerField: UIViewRepresentable {
    @Environment(\.isEnabled) private var isEnabled
    @Binding var text: String
    @Binding var focused: Bool
    let dateRange: NSRange?
    let submission: TodoInputSubmission
    let isSaving: () -> Bool
    let submit: (String) -> Void

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.placeholder = "Add a todo"
        field.accessibilityIdentifier = "todo.add"
        field.font = .preferredFont(forTextStyle: .body)
        field.adjustsFontForContentSizeCategory = true
        field.tintColor = UIColor(named: "BrandAccent")
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        let tools = UIToolbar()
        let hide = UIBarButtonItem(image: UIImage(systemName: "keyboard.chevron.compact.down"),
                                   style: .plain, target: context.coordinator, action: #selector(Coordinator.hideKeyboard))
        hide.accessibilityLabel = "Hide keyboard"
        tools.items = [UIBarButtonItem(systemItem: .flexibleSpace), hide]
        tools.tintColor = UIColor(named: "BrandAccent")
        tools.sizeToFit()
        field.inputAccessoryView = tools
        context.coordinator.field = field
        submission.field = field
        field.attached = { [weak coordinator = context.coordinator] in coordinator?.syncFocus() }
        field.isSaving = { [weak coordinator = context.coordinator] in coordinator?.parent.isSaving() ?? false }
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        context.coordinator.parent = self
        field.isEnabled = isEnabled
        context.coordinator.updateText()
        context.coordinator.syncFocus()
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Field: UITextField {
        var attached: (() -> Void)?
        var isSaving: (() -> Bool)?
        var dateRange: NSRange? { didSet { setNeedsLayout() } }
        private let dateLabel = UILabel()

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { attached?() }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if dateLabel.superview == nil {
                dateLabel.isAccessibilityElement = false
                dateLabel.isUserInteractionEnabled = false
                dateLabel.textColor = UIColor(named: "TodoAccent")
                dateLabel.backgroundColor = .secondarySystemBackground
                dateLabel.lineBreakMode = .byClipping
                dateLabel.layer.zPosition = 1
                addSubview(dateLabel)
                clipsToBounds = true
            }
            dateLabel.isHidden = true
            guard markedTextRange == nil, let dateRange, let text,
                  let range = Range(dateRange, in: text),
                  let start = position(from: beginningOfDocument, offset: dateRange.location),
                  let end = position(from: start, offset: dateRange.length) else { return }
            if isFirstResponder, let selection = selectedTextRange,
               compare(selection.start, to: end) == .orderedAscending,
               compare(selection.end, to: start) != .orderedAscending { return }
            guard let nativeRange = textRange(from: start, to: end) else { return }
            let rectangles = selectionRects(for: nativeRange).filter { !$0.rect.isEmpty }
            guard rectangles.count == 1, let selection = rectangles.first else { return }
            dateLabel.font = font
            dateLabel.text = String(text[range])
            dateLabel.textAlignment = selection.writingDirection == .rightToLeft ? .right : .left
            dateLabel.frame = selection.rect
            dateLabel.isHidden = false
        }

        override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
            guard isSaving?() != true else { return }
            super.setMarkedText(markedText, selectedRange: selectedRange)
        }

        override var intrinsicContentSize: CGSize {
            CGSize(width: UIView.noIntrinsicMetric, height: super.intrinsicContentSize.height)
        }
    }

    @MainActor final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: TodoComposerField
        weak var field: Field?
        init(parent: TodoComposerField) { self.parent = parent }

        func syncFocus() {
            guard let field, field.window != nil, field.isFirstResponder != parent.focused else { return }
            Task { @MainActor [weak self] in
                guard let self, let field = self.field, field.window != nil else { return }
                if parent.focused, field.isEnabled { field.becomeFirstResponder() }
                else { field.resignFirstResponder() }
            }
        }

        func updateText() {
            guard let field else { return }
            if field.markedTextRange == nil, field.text != parent.text {
                field.text = parent.text
            }
            // The accent is drawn above the native text; it never rewrites the
            // text buffer, including during composition and autocorrection.
            field.dateRange = parent.dateRange
        }

        @objc func changed(_ sender: UITextField) {
            guard !parent.isSaving() else { updateText(); return }
            parent.text = sender.text ?? ""
        }
        func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
            !parent.isSaving()
        }
        func textFieldDidChangeSelection(_ textField: UITextField) { field?.setNeedsLayout() }
        @objc func hideKeyboard() { field?.resignFirstResponder() }
        func textFieldDidBeginEditing(_ textField: UITextField) { parent.focused = true }
        func textFieldDidEndEditing(_ textField: UITextField) {
            Task { @MainActor [weak self, weak textField] in
                guard let self, let textField, !textField.isFirstResponder else { return }
                parent.focused = false
            }
        }
        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            if !parent.isSaving() { parent.submission.submit(parent.submit) }
            return false
        }
    }
}

private struct TodoModuleChoices: View {
    let modules: [NoteModule]
    let selection: String?
    let choose: (String?) -> Void

    var body: some View {
        choice("No module", id: nil)
        ForEach(modules) { choice($0.name, id: $0.id) }
    }

    private func choice(_ title: String, id: String?) -> some View {
        Button {
            choose(id)
        } label: {
            if selection == id { Label(title, systemImage: "checkmark") }
            else { Text(title) }
        }
    }
}

private struct TodoDateMenu: View {
    let value: String?
    let now: Date
    let overdue: Bool
    var hideLabel = false
    var composer = false
    var height: CGFloat = 44
    var alignment = Alignment.trailing
    /// Offered under the date's own choices, so a deadline can be set without a long press.
    var deadline: TodoDateActions?
    let actions: TodoDateActions

    var body: some View {
        Menu {
            actions
            if let deadline {
                Divider()
                Menu("Deadline", systemImage: "flag") { deadline }
            }
        } label: {
            Group {
                if let value, !hideLabel {
                    Text(TodoDate().label(value, now: now)).monospacedDigit()
                        .font(composer ? .caption2.weight(.semibold) : .footnote)
                        .lineLimit(composer ? 1 : 2)
                        .minimumScaleFactor(0.8)
                } else { Image(systemName: "calendar").font(.footnote) }
            }
            .multilineTextAlignment(.trailing)
            .frame(minWidth: 44, minHeight: height, alignment: composer ? .center : alignment)
            .contentShape(Rectangle())
            .foregroundStyle(overdue ? Color.red : (composer && value != nil ? todoFeedback : .secondary))
        }
        .accessibilityLabel("Due date")
        .accessibilityValue(value.map { TodoDate().label($0, now: now) } ?? "No date")
    }
}

enum TodoDateKind {
    case date, deadline

    var title: String { self == .date ? "Due date" : "Deadline" }

    func field(_ value: String?) -> TodoField { self == .date ? .dueOn(value) : .deadlineOn(value) }
}

private struct TodoDateActions: View {
    let kind: TodoDateKind
    let value: String?
    let now: Date
    let choose: (String?) -> Void
    let calendar: () -> Void

    var body: some View {
        let dates = TodoDate()
        Button("Today", systemImage: "sun.max") { choose(dates.key(now)) }
        Button("Tomorrow", systemImage: "sunrise") { choose(dates.adding(1, to: now).map(dates.key)) }
        Button("Next week", systemImage: "calendar.badge.clock") { choose(dates.adding(7, to: now).map(dates.key)) }
        Button("Choose date", systemImage: "calendar", action: calendar)
        Button(kind == .date ? "No date" : "No deadline", systemImage: kind == .date ? "calendar.badge.minus" : "flag.slash") { choose(nil) }
            .disabled(value == nil)
    }
}

private struct TodoCalendarRequest: Identifiable {
    /// The todo to date, or nil for the one being composed.
    let todo: String?
    let kind: TodoDateKind
    let value: String?

    var id: String { "\(kind) \(todo ?? "composer")" }
}

private struct TodoCalendarSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var date: Date
    let kind: TodoDateKind
    let save: (String) -> Void

    init(kind: TodoDateKind, value: String?, now: Date, save: @escaping (String) -> Void) {
        _date = State(initialValue: value.flatMap(TodoDate().date) ?? now)
        self.kind = kind
        self.save = save
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                DatePicker(kind.title, selection: $date, displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .padding()
            }
            .navigationTitle(kind.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { save(TodoDate().key(date)); dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
