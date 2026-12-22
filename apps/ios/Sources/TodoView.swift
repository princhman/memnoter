import SwiftUI

private let todoAccent = Color("BrandAccent")

private struct TodoDraft {
    var text = ""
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

private enum TodoFocus: Hashable { case add, title(String) }

struct TodoView: View {
    let client: CoreClient
    let store: TodoStore
    let modules: [NoteModule]
    let moduleId: String?
    let open: (TodoItem) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var draft = TodoDraft()
    @State private var submitting = false
    @State private var doneExpanded = false
    @State private var titleDraft = ""
    @State private var editing: TodoItem?
    @State private var calendar: TodoCalendarRequest?
    @State private var availableWidth: CGFloat = 0
    @FocusState private var focus: TodoFocus?

    var body: some View {
        let sections = TodoGroup.sections(store.items, moduleId: moduleId,
                                          today: TodoDate().key(store.today), settling: store.settling)
        List {
            TodoComposer(draft: $draft, modules: moduleId == nil ? modules : nil, now: store.today,
                         focus: $focus, add: add, showCalendar: { calendar = .composer($0) })
                .listRowInsets(EdgeInsets(top: 5, leading: 16, bottom: 5, trailing: 16))
                .listRowSeparator(.hidden)

            if sections.isEmpty {
                Text("No todos yet")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .listRowSeparator(.hidden)
            }
            ForEach(sections, id: \.0) { group, items in
                Section {
                    if group == .done {
                        Button {
                            withAnimation(reduceMotion ? nil : .smooth(duration: 0.22)) { doneExpanded.toggle() }
                        } label: {
                            Label {
                                Text("Done")
                            } icon: {
                                Image(systemName: doneExpanded ? "chevron.down" : "chevron.right")
                                    .imageScale(.small)
                            }
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(.secondary)
                        .accessibilityValue(doneExpanded ? "Expanded" : "Collapsed")
                        .listRowSeparator(.hidden)
                    }
                    if group != .done || doneExpanded {
                        ForEach(items) { item in row(item, group: group) }
                    }
                } header: {
                    if group != .done {
                        Text(group.rawValue)
                            .font(.subheadline.weight(.semibold))
                            .textCase(nil)
                            .accessibilityAddTraits(.isHeader)
                    }
                }
            }
        }
        .listStyle(.plain)
        .scrollDismissesKeyboard(.interactively)
        .animation(reduceMotion ? nil : .smooth(duration: 0.28), value: store.settling.isEmpty)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { availableWidth = $0 }
        .onChange(of: focus) { previous, next in
            if case .title = previous, previous != next { finishEditing() }
        }
        .onChange(of: moduleId) { _, _ in draft.moduleId = nil }
        .toolbar {
            if case .title = focus {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Hide keyboard", systemImage: "keyboard.chevron.compact.down") { focus = nil }
                        .labelStyle(.iconOnly)
                }
            }
        }
        .sheet(item: $calendar) { target in
            TodoCalendarSheet(value: target.dueOn, now: store.today) { date in
                switch target {
                case .composer: chooseDraftDate(date)
                case .row(let id, _): store.update(id, [.dueOn(date)], client: client)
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

    private func row(_ item: TodoItem, group: TodoGroup) -> some View {
        let checked = store.isChecked(item)
        let inlineSource = availableWidth >= 600 && !typeSize.isAccessibilitySize
        return HStack(alignment: .top, spacing: 0) {
            Button {
                store.toggle(item, client: client)
            } label: {
                Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(checked ? todoAccent : Color.secondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(checked ? "Mark incomplete: \(item.title)" : "Complete: \(item.title)")
            .accessibilityIdentifier("todo.check.\(item.title)")
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 10) {
                    title(item, checked: checked)
                    if inlineSource { metadata(item, inline: true) }
                }
                if !inlineSource { metadata(item, inline: false) }
            }
            TodoDateMenu(value: item.dueOn, now: store.today, overdue: group == .overdue && !checked, showNoDateLabel: false,
                         choose: { store.update(item.id, [.dueOn($0)], client: client) },
                         calendar: { calendar = .row(item.id, item.dueOn) })
                .padding(.leading, 4)
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 0, leading: 10, bottom: 0, trailing: 16))
        .listRowSeparator(.hidden)
        .contextMenu {
            Button("Edit", systemImage: "pencil") { beginEditing(item) }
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

    @ViewBuilder private func title(_ item: TodoItem, checked: Bool) -> some View {
        if editing?.id == item.id {
            TextField("Title", text: $titleDraft, axis: .vertical)
                .focused($focus, equals: .title(item.id))
                .onSubmit { focus = nil; finishEditing() }
                .onChange(of: titleDraft) { _, value in
                    if value.contains(where: \.isNewline) {
                        titleDraft = value.split(whereSeparator: \.isNewline).joined(separator: " ")
                        focus = nil
                        finishEditing()
                    }
                }
                .accessibilityIdentifier("todo.titleEditor")
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        } else {
            Button { beginEditing(item) } label: {
                Text(item.title)
                    .strikethrough(checked)
                    .foregroundStyle(checked ? .secondary : .primary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .accessibilityIdentifier("todo.title.\(item.title)")
        }
    }

    @ViewBuilder private func metadata(_ item: TodoItem, inline: Bool) -> some View {
        if let source = item.source {
            Button { focus = nil; open(item) } label: {
                Label(source.label, systemImage: source.icon)
                    .lineLimit(inline ? 1 : 2)
                    .multilineTextAlignment(.leading)
                    .frame(minHeight: 44, alignment: inline ? .leading : .topLeading)
                    .contentShape(Rectangle())
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            .frame(maxWidth: inline ? min(availableWidth * 0.30, 280) : nil, alignment: .trailing)
            .accessibilityIdentifier("todo.source.\(item.title)")
        } else if moduleId == nil, let module = modules.first(where: { $0.id == item.moduleId }) {
            Text(module.name).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                .padding(.bottom, inline ? 0 : 9)
        }
    }

    private func beginEditing(_ item: TodoItem) {
        if editing?.id != item.id { finishEditing() }
        editing = item
        titleDraft = item.title
        focus = .title(item.id)
    }

    private func finishEditing() {
        guard let editing else { return }
        self.editing = nil
        guard titleDraft != editing.title else { return }
        let parsed = TodoDate().parse(titleDraft, now: store.today)
        let title = parsed?.title ?? titleDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        var changes: [TodoField] = []
        if title != editing.title { changes.append(.title(title)) }
        if let parsed { changes.append(.dueOn(parsed.dueOn)) }
        if !changes.isEmpty { store.update(editing.id, changes, client: client) }
    }

    private func chooseDraftDate(_ value: String?) {
        draft.chosenDate = value
        draft.overridesDate = true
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

struct TodoCaptureSheet: View {
    let client: CoreClient
    let store: TodoStore
    let capture: TodoCapture
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focus: TodoFocus?
    @State private var draft: TodoDraft
    @State private var source: TodoSource?
    @State private var saving = false
    @State private var calendar: TodoCalendarRequest?

    init(client: CoreClient, store: TodoStore, capture: TodoCapture) {
        self.client = client
        self.store = store
        self.capture = capture
        _draft = State(initialValue: TodoDraft(text: capture.title))
        _source = State(initialValue: capture.source)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    TodoComposer(draft: $draft, modules: nil, now: store.today, focus: $focus, add: save,
                                 showCalendar: { calendar = .composer($0) })
                    if let source {
                        HStack(spacing: 8) {
                            Label(source.label, systemImage: source.icon)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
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
                .padding(.horizontal, 20)
                .padding(.top, 8)
            }
            .navigationTitle("Add to Todo")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) { Button("Add", action: save).disabled(!draft.hasText || saving) }
            }
            .sheet(item: $calendar) { target in
                TodoCalendarSheet(value: target.dueOn, now: store.today) {
                    draft.chosenDate = $0
                    draft.overridesDate = true
                }
            }
        }
        .presentationDetents([.height(220), .large])
        .presentationContentInteraction(.scrolls)
        .presentationDragIndicator(.visible)
        .onAppear { focus = .add }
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
    let focus: FocusState<TodoFocus?>.Binding
    let add: () -> Void
    let showCalendar: (String?) -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button(action: add) {
                Image(systemName: "plus")
                    .foregroundStyle(draft.hasText ? todoAccent : Color.secondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Add todo")
            .disabled(!draft.hasText)
            TodoComposerField(text: $draft.text, focused: Binding(
                get: { focus.wrappedValue == .add },
                set: { focused in
                    if focused { focus.wrappedValue = .add }
                    else if focus.wrappedValue == .add { focus.wrappedValue = nil }
                }
            ), submit: add)
                .frame(minHeight: 44)
                .frame(maxWidth: .infinity)
                .layoutPriority(1)
            Group {
                if draft.hasText {
                    TodoDateMenu(value: draft.dueOn(now), now: now, overdue: false, showNoDateLabel: true,
                                 choose: { draft.chosenDate = $0; draft.overridesDate = true },
                                 calendar: { showCalendar(draft.dueOn(now)) })
                } else { Color.clear.accessibilityHidden(true) }
            }
            .frame(width: 66, height: 44)
            if let modules {
                Group {
                    if draft.hasText {
                        Menu {
                            TodoModuleChoices(modules: modules, selection: draft.moduleId) { draft.moduleId = $0 }
                        } label: {
                            Image(systemName: draft.moduleId == nil ? "book.closed" : "book.closed.fill")
                                .frame(width: 44, height: 44)
                        }
                        .accessibilityLabel("Todo module")
                        .accessibilityValue(modules.first { $0.id == draft.moduleId }?.name ?? "No module")
                        .foregroundStyle(.secondary)
                    } else { Color.clear.accessibilityHidden(true) }
                }
                .frame(width: 44, height: 44)
            }
        }
        .buttonStyle(.plain)
        .padding(.trailing, 4)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
    }
}

/// A SwiftUI TextField resigns on Return. A native delegate can submit while
/// keeping the same text input and keyboard active for the next todo.
private struct TodoComposerField: UIViewRepresentable {
    @Binding var text: String
    @Binding var focused: Bool
    let submit: () -> Void

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.placeholder = "Add a todo"
        field.accessibilityIdentifier = "todo.add"
        field.font = .preferredFont(forTextStyle: .body)
        field.adjustsFontForContentSizeCategory = true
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
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        context.coordinator.parent = self
        if field.text != text { field.text = text }
        if focused != field.isFirstResponder {
            Task { @MainActor [weak field, weak coordinator = context.coordinator] in
                guard let field, let coordinator, field.window != nil else { return }
                if coordinator.parent.focused { field.becomeFirstResponder() }
                else { field.resignFirstResponder() }
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Field: UITextField {
        override var intrinsicContentSize: CGSize {
            CGSize(width: UIView.noIntrinsicMetric, height: super.intrinsicContentSize.height)
        }
    }

    @MainActor final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: TodoComposerField
        weak var field: Field?
        init(parent: TodoComposerField) { self.parent = parent }
        @objc func changed(_ sender: UITextField) { parent.text = sender.text ?? "" }
        @objc func hideKeyboard() { field?.resignFirstResponder() }
        func textFieldDidBeginEditing(_ textField: UITextField) { parent.focused = true }
        func textFieldDidEndEditing(_ textField: UITextField) { parent.focused = false }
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
    let showNoDateLabel: Bool
    let choose: (String?) -> Void
    let calendar: () -> Void

    var body: some View {
        Menu {
            TodoDateActions(value: value, now: now, choose: choose, calendar: calendar)
        } label: {
            Group {
                if let value { Text(TodoDate().label(value, now: now)).monospacedDigit() }
                else { Image(systemName: "calendar") }
            }
            .font(.footnote)
            .lineLimit(showNoDateLabel ? 1 : 2)
            .minimumScaleFactor(0.8)
            .multilineTextAlignment(.trailing)
            .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
            .contentShape(Rectangle())
            .foregroundStyle(overdue ? Color.red : (showNoDateLabel && value != nil ? todoAccent : .secondary))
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
