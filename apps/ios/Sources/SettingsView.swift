import SwiftUI

extension Backup {
    var timestamp: String {
        Date(timeIntervalSince1970: Double(created_at) / 1000).formatted(date: .abbreviated, time: .standard)
    }

    @MainActor static func create(client: CoreClient, flush: @MainActor () async throws -> Void) async throws {
        try await flush()
        let _: Backup = try await client.call("backup_now", Empty())
    }
}

// Per-module choices inherit the device defaults until explicitly changed.
struct ModuleNavigation: RawRepresentable, Equatable {
    var sections: [String: Bool] = [:]
    var blocks: [String: Bool] = [:]

    init() {}
    init?(rawValue: String) {
        guard let values = try? JSONDecoder().decode([String: [String: Bool]].self, from: Data(rawValue.utf8)) else { return nil }
        sections = values["sections"] ?? [:]
        blocks = values["blocks"] ?? [:]
    }
    var rawValue: String {
        guard let data = try? JSONEncoder().encode(["sections": sections, "blocks": blocks]) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }
}

struct SettingsView: View {
    let sync: SyncClient?
    let client: CoreClient
    let modules: [NoteModule]
    let currentModule: String?
    let setChapterNumbering: (String, Bool) async throws -> Void
    let adaptExistingImages: () async throws -> Void
    let flushEditor: @MainActor () async throws -> Void
    let restored: () async -> Void
    let feedback: FeedbackModel
    @State private var contacting = false
    @AppStorage("skipCardsCreatedToday") private var skipCardsCreatedToday = false
    @AppStorage("sidebarSectionsEnabled") private var sidebarSectionsEnabled = false
    @AppStorage("learnAhead") private var learnAhead = false
    @AppStorage("autoCorrectPastedImages") private var adaptImages = false
    @AppStorage("todoDeadlines") private var todoDeadlines = false
    @AppStorage("lectureRecording") private var lectureRecording = false
    @AppStorage("foldableBlocksInOutline") private var defaultBlocks = false
    @AppStorage("moduleNavigation") private var navigation = ModuleNavigation()
    @State private var target: String?
    @State private var query = ""
    @State private var adapting = false
    @Environment(\.dismiss) private var dismiss
    @State private var backups: [Backup]?
    @State private var selected: Backup?
    @State private var error: String?
    @State private var busy = false
    /// "Memnoter 0.1.2, build 2710db3"; the stamp is written by scripts/build-ios-web.sh.
    private static let versionLine: String = {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let stamp = Bundle.main.url(forResource: "build-stamp", withExtension: "txt", subdirectory: "Web")
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) }?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return ["Memnoter \(version)", stamp.map { "build \($0)" }].compactMap { $0 }.joined(separator: ", ")
    }()
    private func matches(_ terms: String) -> Bool {
        query.split(whereSeparator: { $0.isWhitespace }).allSatisfy { terms.localizedCaseInsensitiveContains(String($0)) }
    }

    private var navigationSettings: some View {
        Section("Navigation") {
            if !modules.isEmpty {
                Picker("Module", selection: $target) {
                    Text("Defaults").tag(nil as String?)
                    ForEach(modules) { Text($0.name).tag(Optional($0.id)) }
                }
            }
            if let id = target, let module = modules.first(where: { $0.id == id }) {
                Toggle("Chapter numbering", isOn: Binding(
                    get: { module.heading_numbering },
                    set: { enabled in run { try await setChapterNumbering(id, enabled) } }
                ))
                Toggle("Sections in the sidebar", isOn: Binding(
                    get: { navigation.sections[id] ?? sidebarSectionsEnabled },
                    set: { navigation.sections[id] = $0 }
                ))
                Toggle("Foldable blocks in the outline", isOn: Binding(
                    get: { navigation.blocks[id] ?? defaultBlocks },
                    set: { navigation.blocks[id] = $0 }
                ))
                if navigation.sections[id] != nil || navigation.blocks[id] != nil {
                    Button("Use sidebar and outline defaults") {
                        navigation.sections[id] = nil
                        navigation.blocks[id] = nil
                    }
                }
            } else {
                Toggle("Sections in the sidebar", isOn: $sidebarSectionsEnabled)
                Toggle("Foldable blocks in the outline", isOn: $defaultBlocks)
            }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if matches("Navigation Module Chapter numbering Sections in the sidebar headings Foldable blocks in the outline Contents") {
                    navigationSettings
                }
                if matches("Editor Automatically adapt images to background existing pasted images") {
                    Section("Editor") {
                        Toggle("Automatically adapt images to background", isOn: $adaptImages)
                        if adaptImages {
                            Button(adapting ? "Adapting images…" : "Adapt existing images") {
                                run {
                                    adapting = true
                                    defer { adapting = false }
                                    try await adaptExistingImages()
                                }
                            }.disabled(sync?.ownershipQuarantined == true)
                            Text("Applies to saved still images in notes across all modules.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                if matches("Todo Deadlines due date task") {
                    Section("Todo") {
                        Toggle(isOn: $todoDeadlines) {
                            Text("Deadlines")
                            Text("Give a todo a deadline as well as the day you plan to do it. It appears in Today when its deadline comes.")
                        }
                    }
                }
                if matches("Review Learn ahead Skip cards added to this device today") {
                    Section("Review") {
                        Toggle(isOn: $learnAhead) {
                            Text("Learn ahead")
                            Text("When nothing is due, show a card due in the next 20 minutes.")
                        }
                        Toggle(isOn: $skipCardsCreatedToday) {
                            Text("Skip cards added to this device today")
                            Text("Wait until midnight to review newly indexed cards, including those from synced notes.")
                        }
                    }
                }
                if matches("Lecture recording record audio transcript microphone") {
                    Section("Lecture recording") {
                        Toggle(isOn: $lectureRecording) {
                            Text("Lecture recording")
                            Text("The transcript is made on your desktop.")
                        }
                    }
                }
                if matches("Sync account sign in out email passphrase cloud password"), let sync { SyncSettingsView(sync: sync) }
                if matches("Backups back up now restore") {
                    Section("Backups") {
                        Button("Back up now") { run { try await Backup.create(client: client, flush: flushEditor); try await load() } }
                        if backups?.isEmpty == true {
                            Text("No backups yet.").foregroundStyle(.secondary)
                        }
                        ForEach(backups ?? []) { backup in
                            Button { selected = backup } label: {
                                ViewThatFits(in: .horizontal) {
                                    HStack {
                                        Text(backup.timestamp).fixedSize()
                                        Spacer()
                                        Text("Restore…").fixedSize()
                                    }
                                    VStack(alignment: .leading) {
                                        Text(backup.timestamp)
                                        Text("Restore…")
                                    }
                                }
                            }.disabled(sync?.ownershipQuarantined == true)
                        }
                    }
                }
                if matches("About version build privacy policy support contact us feedback feature requests") {
                    Section("About") {
                        Text(Self.versionLine).foregroundStyle(.secondary)
                        Link("Privacy Policy", destination: URL(string: "https://memnoter.com/privacy")!)
                        Link("Support", destination: URL(string: "https://memnoter.com/support")!)
                        Button("Contact us") { contacting = true }
                        Link("Feature requests", destination: URL(string: "https://feedback.memnoter.com")!)
                    }
                }
            }.toggleStyle(SettingsSwitchStyle())
                .disabled(busy).navigationTitle("Settings")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.disabled(busy) }
                }
                .searchable(text: $query, prompt: "Search settings")
                .task {
                    target = currentModule ?? modules.first?.id
                    run { try await load() }
                }
                .confirmationDialog("Replace current notes with the backup from \(selected?.timestamp ?? "")?",
                                    isPresented: Binding(get: { selected != nil }, set: { if !$0 { selected = nil } }),
                                    titleVisibility: .visible, presenting: selected) { backup in
                    Button("Restore backup", role: .destructive) { run {
                        sync?.pause()
                        defer { sync?.resume() }
                        try await sync?.requireRecoveryClear()
                        try await flushEditor()
                        try await client.write("restore_backup", BackupArgs(id: backup.id))
                        await restored(); dismiss()
                    } }
                }
        }.interactiveDismissDisabled(busy)
            .tint(Color("BrandAccent"))
            .modifier(FeedbackPresentation(model: feedback, account: sync?.account?.email, presented: $contacting))
            .alert("Memnoter", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
                Button("OK") { error = nil }
            } message: { Text(error ?? "") }
    }
    func load() async throws { backups = try await client.call("list_backups", Empty()) as [Backup] }
    func run(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        Task { defer { busy = false }; do { try await operation() } catch { self.error = String(describing: error) } }
    }
}

/// Keep the white thumb distinct from the app's white dark-mode button tint.
private struct SettingsSwitchStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Toggle(configuration)
            .toggleStyle(.switch)
            .tint(Color(uiColor: .systemGreen))
    }
}
