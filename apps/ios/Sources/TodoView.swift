import SwiftUI

private let todoAccent = Color("BrandAccent")
// Native navigation uses the monochrome BrandAccent. Match the desktop
// Todo's semantic accent for its completion and date recognition feedback.
private let todoFeedback = Color("TodoAccent")

struct TodoDraft {
    var text = "" {
        didSet {
            if !hasText {
                moduleId = nil
                chosenDate = nil
                overridesDate = false
            }
        }
    }
    var moduleId: String?
    var chosenDate: String?
    var overridesDate = false

    var hasText: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    func parsed(_ now: Date) -> TodoDate.Match? { overridesDate ? nil : TodoDate().parse(text, now: now) }

    func dueOn(_ now: Date) -> String? { overridesDate ? chosenDate : parsed(now)?.dueOn }

    func title(_ now: Date) -> String {
        parsed(now)?.title ?? text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

@MainActor @Observable
final class TodoTitleEdit {
    let placement: TodoPlacement
    var title: String

    init(_ item: TodoItem, group: TodoGroup) {
        placement = TodoPlacement(item: item, group: group)
        title = item.title
    }

    func changes(now: Date) -> [TodoField] {
        guard title != placement.item.title else { return [] }
        let parsed = TodoDate().parse(title, now: now)
        let text = parsed?.title ?? title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return [] }
        var changes: [TodoField] = []
        if text != placement.item.title { changes.append(.title(text)) }
        if let parsed { changes.append(.dueOn(parsed.dueOn)) }
        return changes
    }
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
    @State private var doneExpanded = false
    @State private var editing: TodoTitleEdit?
    @State private var calendar: TodoCalendarRequest?
    @State private var availableWidth: CGFloat = 0
    @FocusState private var focus: String?
    @State private var composerFocused = false

    var body: some View {
        let sections = TodoGroup.sections(store.items, moduleId: moduleId,
                                          today: TodoDate().key(store.today), settling: store.settling, editing: editing?.placement)
        let listInset: CGFloat = 16 + max(0, (availableWidth - 720) / 2)
        List {
            TodoListComposer(client: client, store: store, modules: modules, moduleId: moduleId,
                             focused: $composerFocused)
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
                            .listRowInsets(EdgeInsets(top: 0, leading: listInset, bottom: 0, trailing: listInset))
                    }
                }
            }
        }
        .listStyle(.plain)
        .tint(todoAccent)
        .listSectionSpacing(12)
        .scrollDismissesKeyboard(.interactively)
        .animation(reduceMotion ? nil : .smooth(duration: 0.28), value: store.settling.isEmpty)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { availableWidth = $0 }
        .onChange(of: focus) { previous, next in
            if let previous, previous != next, editing?.placement.item.id == previous { finishEditing() }
        }
        .onChange(of: moduleId) { _, _ in finishEditing(); focus = nil }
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
            if case .row(let id, let date) = target {
                TodoCalendarSheet(value: date, now: store.today) { date in
                    store.update(id, [.dueOn(date)], client: client)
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

    private func row(_ item: TodoItem, group: TodoGroup, inset: CGFloat) -> some View {
        let checked = store.isChecked(item)
        let inlineSource = availableWidth >= 600 && !typeSize.isAccessibilitySize
        let belowTitle = !inlineSource && (item.source != nil || (moduleId == nil && modules.contains { $0.id == item.moduleId }))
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
                if !inlineSource { metadata(item, inline: false) }
            }
            TodoDateMenu(value: item.dueOn, now: store.today, overdue: group == .overdue && !checked, hideLabel: group == .today,
                         height: firstLineHeight,
                         choose: { store.update(item.id, [.dueOn($0)], client: client) },
                         calendar: { calendar = .row(item.id, item.dueOn) })
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 0, leading: inset - 8, bottom: 0, trailing: inset))
        .listRowSeparator(.hidden)
        .contextMenu {
            Button("Edit", systemImage: "pencil") { beginEditing(item, group: group) }
            Menu("Date", systemImage: "calendar") {
                TodoDateActions(value: item.dueOn, now: store.today, choose: {
                    store.update(item.id, [.dueOn($0)], client: client)
                }, calendar: { calendar = .row(item.id, item.dueOn) })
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

    @ViewBuilder private func title(_ item: TodoItem, group: TodoGroup, checked: Bool, hasSecondaryLine: Bool) -> some View {
        if let editing, editing.placement.item.id == item.id {
            TodoTitleField(editing: editing, focus: $focus) { focus = nil; finishEditing() }
        } else {
            Button { beginEditing(item, group: group) } label: {
                Text(item.title)
                    .strikethrough(checked)
                    .foregroundStyle(checked ? .secondary : .primary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, (firstLineHeight - titleLine) / 2)
                    .padding(.bottom, hasSecondaryLine ? 3 : (firstLineHeight - titleLine) / 2)
                    .frame(maxWidth: .infinity, alignment: .topLeading)
                    .contentShape(Rectangle())
            }
            .accessibilityIdentifier("todo.title.\(item.title)")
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
        guard editing?.placement.item.id != item.id else { return }
        finishEditing()
        editing = TodoTitleEdit(item, group: group)
        composerFocused = false
        focus = item.id
    }

    private func finishEditing() {
        guard let editing else { return }
        self.editing = nil
        let changes = editing.changes(now: store.today)
        if !changes.isEmpty { store.update(editing.placement.item.id, changes, client: client) }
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

private struct TodoTitleField: View {
    @Bindable var editing: TodoTitleEdit
    let focus: FocusState<String?>.Binding
    let finish: () -> Void

    var body: some View {
        TextField("Title", text: $editing.title, axis: .vertical)
            .focused(focus, equals: editing.placement.item.id)
            .onSubmit(finish)
            .onChange(of: editing.title) { _, value in
                if value.contains(where: \.isNewline) {
                    editing.title = value.split(whereSeparator: \.isNewline).joined(separator: " ")
                    finish()
                }
            }
            .accessibilityIdentifier("todo.titleEditor")
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    }
}

/// Keep the typing state here so the list only regroups when stored todos change.
private struct TodoListComposer: View {
    let client: CoreClient
    let store: TodoStore
    let modules: [NoteModule]
    let moduleId: String?
    @Binding var focused: Bool
    @State private var draft = TodoDraft()
    @State private var submitting = false
    @State private var calendar: TodoCalendarRequest?

    var body: some View {
        TodoComposer(draft: $draft, modules: moduleId == nil ? modules : nil, now: store.today,
                     focused: $focused, add: add, showCalendar: { calendar = .composer($0) })
            .onChange(of: moduleId) { _, _ in draft.moduleId = nil }
            .sheet(item: $calendar) { target in
                TodoCalendarSheet(value: target.dueOn, now: store.today) {
                    draft.chosenDate = $0
                    draft.overridesDate = true
                }
            }
    }

    private func add() {
        guard draft.hasText, !submitting else { return }
        let text = draft.text
        let title = draft.title(store.today)
        let due = draft.dueOn(store.today)
        let owner = moduleId ?? draft.moduleId
        submitting = true
        Task {
            defer { submitting = false }
            if await store.add(title, module: owner, date: due, source: nil, client: client), draft.text == text {
                draft = TodoDraft()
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
    @State private var calendar: TodoCalendarRequest?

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
                Button("Cancel", action: dismiss)
                    .font(.subheadline)
                    .frame(minHeight: 44)
                    .disabled(saving)
                Text("Add to Todo")
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                    .frame(maxWidth: .infinity)
                Button("Add", action: save)
                    .font(.subheadline.weight(.semibold))
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityIdentifier("todo.capture.add")
                    .disabled(!draft.hasText || saving)
            }
            .padding(.horizontal, 16)
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    TodoComposer(draft: $draft, modules: nil, now: store.today, focused: $composerFocused, add: save, showsAddButton: false,
                                 showCalendar: { calendar = .composer($0) })
                    if let source {
                        HStack(spacing: 8) {
                            TodoSourceLabel(source: source)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Button("Remove link", systemImage: "xmark") { self.source = nil }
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
            .scrollBounceBehavior(.basedOnSize)
            .fixedSize(horizontal: false, vertical: true)
            .sheet(item: $calendar) { target in
                TodoCalendarSheet(value: target.dueOn, now: store.today) {
                    draft.chosenDate = $0
                    draft.overridesDate = true
                }
            }
        }
        .background {
            RoundedRectangle(cornerRadius: 24)
                .fill(Color(uiColor: .systemBackground))
                .shadow(color: .black.opacity(0.16), radius: 18, y: 5)
        }
        .tint(todoAccent)
        .accessibilityAction(.escape, dismiss)
        .task {
            // A toolbar menu can still own the keyboard window as it dismisses.
            // Hand it off after its dismissal transition.
            do { try await Task.sleep(for: .milliseconds(280)) } catch { return }
            composerFocused = true
        }
    }

    private func save() {
        guard draft.hasText, !saving else { return }
        saving = true
        store.error = nil
        Task {
            if await store.add(draft.title(store.today), module: capture.moduleId,
                               date: draft.dueOn(store.today), source: source, client: client) {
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
    let add: () -> Void
    var showsAddButton = true
    let showCalendar: (String?) -> Void

    var body: some View {
        let parsed = draft.parsed(now)
        let due = draft.overridesDate ? draft.chosenDate : parsed?.dueOn
        HStack(spacing: 0) {
            if showsAddButton {
                Button(action: add) {
                    Image(systemName: "plus")
                        .foregroundStyle(draft.hasText ? todoAccent : Color.secondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Add todo")
                .disabled(!draft.hasText)
            } else {
                Color.clear.frame(width: 8).accessibilityHidden(true)
            }
            TodoComposerField(text: $draft.text, focused: $focused, dateRange: parsed?.range, submit: add)
                .frame(minHeight: 44)
                .frame(maxWidth: .infinity)
                .layoutPriority(1)
            Group {
                if draft.hasText {
                    TodoDateMenu(value: due, now: now, overdue: false, composer: true,
                                 choose: { draft.chosenDate = $0; draft.overridesDate = true },
                                 calendar: { showCalendar(due) })
                } else { Color.clear.accessibilityHidden(true) }
            }
            .frame(width: 48, height: 44)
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
            }
        }
        .buttonStyle(.plain)
        .padding(.trailing, modules == nil ? 4 : 0)
        .tint(todoAccent)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
    }
}

/// A SwiftUI TextField resigns on Return. A native delegate can submit while
/// keeping the same text input and keyboard active for the next todo.
private struct TodoComposerField: UIViewRepresentable {
    @Binding var text: String
    @Binding var focused: Bool
    let dateRange: NSRange?
    let submit: () -> Void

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
        field.attached = { [weak coordinator = context.coordinator] in coordinator?.syncFocus() }
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        context.coordinator.parent = self
        context.coordinator.updateText()
        context.coordinator.syncFocus()
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Field: UITextField {
        var attached: (() -> Void)?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { attached?() }
        }

        override var intrinsicContentSize: CGSize {
            CGSize(width: UIView.noIntrinsicMetric, height: super.intrinsicContentSize.height)
        }
    }

    @MainActor final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: TodoComposerField
        weak var field: Field?
        private var styleTask: Task<Void, Never>?
        private var styledRange: NSRange?
        private var styledText = ""
        init(parent: TodoComposerField) { self.parent = parent }

        func syncFocus() {
            guard let field, field.window != nil, field.isFirstResponder != parent.focused else { return }
            Task { @MainActor [weak self] in
                guard let self, let field = self.field, field.window != nil else { return }
                if parent.focused { field.becomeFirstResponder() }
                else { field.resignFirstResponder() }
            }
        }

        func updateText() {
            guard let field, field.markedTextRange == nil else { return }
            let text = parent.text
            let range = parent.dateRange
            if field.text != text {
                field.text = text
                styledRange = nil
            }
            styleTask?.cancel()
            guard (range != nil || styledRange != nil), text != styledText || range != styledRange else { return }
            // Updating attributedText replaces UIKit's editing buffer. Wait for
            // a pause and keep plain typing entirely in the native field.
            styleTask = Task { @MainActor [weak self, weak field] in
                do { try await Task.sleep(for: .milliseconds(85)) } catch { return }
                guard let self, let field, field.text == text, field.markedTextRange == nil else { return }
                applyStyle(text, range: range, field: field)
            }
        }

        private func applyStyle(_ text: String, range: NSRange?, field: Field) {
            let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: field.traitCollection)
            let selection = field.selectedTextRange.map {
                (field.offset(from: field.beginningOfDocument, to: $0.start),
                 field.offset(from: field.beginningOfDocument, to: $0.end))
            }
            let normal: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor.label]
            let attributed = NSMutableAttributedString(string: text, attributes: normal)
            if let range, NSMaxRange(range) <= attributed.length {
                attributed.addAttributes([
                    .font: UIFont.systemFont(ofSize: font.pointSize, weight: .semibold),
                    .foregroundColor: UIColor(named: "TodoAccent") ?? UIColor.label,
                ], range: range)
            }
            field.defaultTextAttributes = normal
            field.attributedText = attributed
            if let (start, end) = selection,
               let from = field.position(from: field.beginningOfDocument, offset: start),
               let to = field.position(from: field.beginningOfDocument, offset: end) {
                field.selectedTextRange = field.textRange(from: from, to: to)
            }
            styledText = text
            styledRange = range
        }

        @objc func changed(_ sender: UITextField) {
            styleTask?.cancel()
            parent.text = sender.text ?? ""
        }
        @objc func hideKeyboard() { field?.resignFirstResponder() }
        func textFieldDidBeginEditing(_ textField: UITextField) { parent.focused = true }
        func textFieldDidEndEditing(_ textField: UITextField) {
            Task { @MainActor [weak self, weak textField] in
                guard let self, let textField, !textField.isFirstResponder else { return }
                parent.focused = false
            }
        }
        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            if textField.markedTextRange == nil { parent.submit() }
            return false
        }
    }
}

private struct TodoModuleChoices: View {
    let modules: [NoteModule]
    let selection: String?
    let choose: (String?) -> Void

    var body: some View {
        Picker("Module", selection: Binding(get: { selection ?? "" }, set: { choose($0.isEmpty ? nil : $0) })) {
            Text("No module").tag("")
            ForEach(modules) { Text($0.name).tag($0.id) }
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
    let choose: (String?) -> Void
    let calendar: () -> Void

    var body: some View {
        Menu {
            TodoDateActions(value: value, now: now, choose: choose, calendar: calendar)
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
            .frame(minWidth: 44, minHeight: height, alignment: composer ? .center : .trailing)
            .contentShape(Rectangle())
            .foregroundStyle(overdue ? Color.red : (composer && value != nil ? todoFeedback : .secondary))
        }
        .accessibilityLabel("Due date")
        .accessibilityValue(value.map { TodoDate().label($0, now: now) } ?? "No date")
    }
}

private struct TodoDateActions: View {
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
        Button("No date", systemImage: "calendar.badge.minus") { choose(nil) }
            .disabled(value == nil)
    }
}

private enum TodoCalendarRequest: Identifiable {
    case composer(String?)
    case row(String, String?)

    var id: String {
        switch self {
        case .composer: "composer"
        case .row(let id, _): id
        }
    }

    var dueOn: String? {
        switch self {
        case .composer(let date), .row(_, let date): date
        }
    }
}

private struct TodoCalendarSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var date: Date
    let save: (String) -> Void

    init(value: String?, now: Date, save: @escaping (String) -> Void) {
        _date = State(initialValue: value.flatMap(TodoDate().date) ?? now)
        self.save = save
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                DatePicker("Due date", selection: $date, displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .padding()
            }
            .navigationTitle("Due date")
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
