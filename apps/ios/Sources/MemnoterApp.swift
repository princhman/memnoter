import SwiftUI
import Darwin

@main struct MemnoterApp: App {
    @State private var store = AppStore()
    @Environment(\.scenePhase) private var scenePhase
    var body: some Scene {
        WindowGroup { RootView(store: store).defaultAppStorage(store.preferences).onReceive(NotificationCenter.default.publisher(for: .syncDidApply)) { _ in
            Task { await store.refresh() }
        }.onReceive(NotificationCenter.default.publisher(for: .coreDidWrite)) { _ in
            Task { await store.refresh() }
        }.task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                do { try await store.client?.dailyBackup() }
                catch { store.error = error.localizedDescription }
                do { try await Task.sleep(for: .seconds(3600)) } catch { return }
            }
        }.task {
            await store.start()
            #if DEBUG && targetEnvironment(simulator)
            // Test the real landscape window even on simulators that ignore
            // changes to the simulated accelerometer orientation.
            if store.uiTesting, ProcessInfo.processInfo.arguments.contains("--ui-testing-landscape"),
               let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
                scene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeLeft)) { error in
                    NSLog("Landscape UI test failed: %@", error.localizedDescription)
                }
            }
            #endif
            while !Task.isCancelled {
                let midnight = Calendar.current.startOfDay(for: Date()).addingTimeInterval(24 * 60 * 60)
                let nextDay = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: Date())) ?? midnight
                do { try await Task.sleep(for: .seconds(max(0, nextDay.timeIntervalSinceNow))) } catch { return }
                await store.refresh()
            }
        } }
    }
}

@MainActor @Observable final class AppStore {
    var client: CoreClient?
    var sync: SyncClient?
    var lecture: LectureRecorder?
    var modules: [NoteModule] = []
    var savedSidebar: [SidebarItem] = []
    var sidebarItems: [SidebarItem] { SidebarLayout.items(modules: modules, saved: savedSidebar) }
    var counts: [DueCount] = []
    let preferences: UserDefaults
    /// The "Contact us" draft, which closing its sheet keeps.
    let feedback: FeedbackModel
    fileprivate let uiTesting: Bool
    /// Native UI may use this to identify the disposable, offline bank session.
    let questionBankDevelopment: Bool
    private var startupFailure: String?
    private var recentModuleIds: [String]
    init() {
        var testID: String?
        let bankRequested = ProcessInfo.processInfo.arguments.contains("--question-bank-dev")
        var bankDevelopment = false
        #if DEBUG
        bankDevelopment = bankRequested
        let arguments = ProcessInfo.processInfo.arguments
        if let index = arguments.firstIndex(of: "--ui-testing-data-id"),
           arguments.indices.contains(index + 1), let id = UUID(uuidString: arguments[index + 1]) {
            testID = id.uuidString
        }
        #endif
        questionBankDevelopment = bankDevelopment
        uiTesting = testID != nil
        if bankDevelopment {
            directory = URL.applicationSupportDirectory.appendingPathComponent("MemnoterQuestionBankDevelopment/v2", isDirectory: true)
            preferences = UserDefaults(suiteName: "com.memnoter.question-bank-development.v1")!
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-data-id") {
                startupFailure = "Question bank development and UI-test vaults cannot be combined."
            }
        } else if let testID {
            directory = URL.applicationSupportDirectory.appendingPathComponent("MemnoterUITests/\(testID)", isDirectory: true)
            preferences = UserDefaults(suiteName: "com.memnoter.uitests.\(testID)")!
        } else { preferences = .standard }
        if bankRequested && !bankDevelopment {
            startupFailure = "The isolated development vault requires a Debug app."
        }
        recentModuleIds = preferences.stringArray(forKey: "recentModuleIds") ?? []
        FeedbackFiles.removeLeftovers()
        feedback = FeedbackModel(preferences: preferences)
    }
    var recentModules: [NoteModule] {
        let byId = Dictionary(uniqueKeysWithValues: modules.map { ($0.id, $0) })
        let recent = recentModuleIds.compactMap { byId[$0] }
        let remaining = modules.filter { !recentModuleIds.contains($0.id) }
        return Array((recent + remaining).prefix(5))
    }
    func recordOpenedModule(_ id: String) {
        recentModuleIds = [id] + recentModuleIds.filter { $0 != id }.prefix(4)
        preferences.set(recentModuleIds, forKey: "recentModuleIds")
    }
    var error: String?
    var directory = URL.applicationSupportDirectory.appendingPathComponent("Memnoter", isDirectory: true)
    func start() async {
        guard client == nil else { return }
        if let startupFailure { error = startupFailure; return }
        do {
            #if DEBUG
            if questionBankDevelopment { try prepareQuestionBankVault() }
            #endif
            let opened = try await CoreClient.open(directory)
            client = opened
            let recorder = LectureRecorder(root: directory.appendingPathComponent("lecture-recording", isDirectory: true),
                                           host: .device(client: opened, directory: directory))
            lecture = recorder
            // Files a recording cut off by the app being killed.
            Task { await recorder.recover() }
            await refresh()
            if !questionBankDevelopment, let client {
                let keychain = uiTesting ? SyncKeychain(service: "com.memnoter.uitests.\(directory.lastPathComponent)") : SyncKeychain()
                let sync = SyncClient(core: client, keychain: keychain)
                self.sync = sync
                // Keep the coordinator available to the normal view lifecycle,
                // but never load a real Keychain account during an isolated UI test.
                if !uiTesting { await sync.start() }
                #if DEBUG && targetEnvironment(simulator)
                // Use the same disposable UI-test UUID on two simulators to
                // exercise the real sync client against the local test worker.
                if uiTesting, ProcessInfo.processInfo.arguments.contains("--ui-testing-local-sync") {
                    let server = "http://localhost:8787"
                    let id = directory.lastPathComponent
                    let email = "ui-\(id)@example.com"
                    let start = try await sync.api(server, SyncConfiguration.path("authStart"), method: "POST", body: ["email": email])
                    guard let code = start["devCode"] as? String else { throw SyncFailure(message: "Start the local test worker.") }
                    let (token, user, _) = try await sync.signIn(server: server, email: email, code: code)
                    try await sync.unlock(server: server, email: email, token: token, user: user, passphrase: id)
                    try keychain.delete()
                }
                #endif
            }
            try await client?.dailyBackup() }
        catch { self.error = error.localizedDescription }
    }

    #if DEBUG
    /// Only this fixed sandbox namespace is provisioned; no supplied path or
    /// desktop vault is accepted. Existing unmarked directories fail closed.
    private func prepareQuestionBankVault() throws {
        let manager = FileManager.default
        let support = URL.applicationSupportDirectory.resolvingSymlinksInPath().standardizedFileURL
        let root = support.appendingPathComponent("MemnoterQuestionBankDevelopment", isDirectory: true)
        let vault = root.appendingPathComponent("v2", isDirectory: true)
        func failure(_ message: String) -> NSError {
            NSError(domain: "QuestionBankDevelopment", code: 2, userInfo: [NSLocalizedDescriptionKey: message])
        }
        for path in [root, vault] {
            guard path.resolvingSymlinksInPath().standardizedFileURL.path == path.path else {
                throw failure("Refusing a redirected question bank development directory.")
            }
        }
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        var excludedRoot = root
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try excludedRoot.setResourceValues(values)
        let marker = vault.appendingPathComponent(".question-bank-development")
        let provenance = vault.appendingPathComponent(".ios-question-bank-development")
        let identity = "memnoter-ios-offline-question-bank-v2\n"
        if manager.fileExists(atPath: vault.path) {
            guard (try? String(contentsOf: provenance, encoding: .utf8)) == identity else {
                throw failure("Refusing an unmarked question bank development vault. The production vault will not be opened.")
            }
        } else {
            let seed = URL.documentsDirectory.appendingPathComponent("QuestionBankDevelopmentSeed", isDirectory: true)
            if manager.fileExists(atPath: seed.path) {
                guard (try? String(contentsOf: seed.appendingPathComponent(".seed-manifest"), encoding: .utf8)) == "memnoter-offline-question-bank-seed-v1\n" else {
                    throw failure("Refusing an unmarked question bank seed.")
                }
                // Only database + assets enter the disposable vault. No account,
                // preferences, backups or Keychain credentials are imported.
                for item in try manager.subpathsOfDirectory(atPath: seed.path) {
                    let source = seed.appendingPathComponent(item)
                    if try source.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == true {
                        throw failure("Refusing a redirected question bank seed.")
                    }
                }
                try manager.createDirectory(at: vault, withIntermediateDirectories: false)
                for name in ["main.db", "files", "documents"] {
                    let source = seed.appendingPathComponent(name)
                    if manager.fileExists(atPath: source.path) {
                        try manager.copyItem(at: source, to: vault.appendingPathComponent(name))
                    }
                }
            } else {
                try manager.createDirectory(at: vault, withIntermediateDirectories: false)
            }
            try identity.write(to: provenance, atomically: true, encoding: .utf8)
        }
        // Foundation normalizes /private/var to /var on iOS, while Rust's
        // canonicalize uses realpath. Bind the marker and opt-in to exactly the
        // filesystem path Rust checks. Rebind only this proven fixed sandbox
        // namespace, since iOS can relocate an app container during installation.
        guard let resolved = realpath(vault.path, nil) else {
            throw failure("Could not resolve the question bank development vault.")
        }
        let canonicalPath = String(cString: resolved)
        free(resolved)
        try (canonicalPath + "\n").write(to: marker, atomically: true, encoding: .utf8)
        guard setenv("MEMNOTER_DATA_DIR", canonicalPath, 1) == 0 else {
            throw failure("Could not configure the question bank development environment.")
        }
        directory = vault
    }
    #endif
    func refresh() async {
        guard let client else { return }
        do {
            modules = try await client.call("modules", Empty())
            savedSidebar = try await client.call("sidebar_items", Empty())
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            let end = Int64(Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: Date()))!.timeIntervalSince1970 * 1000)
            counts = try await client.call("due_counts", CountArgs(now: now, dayEnd: end, createdAtCutoff: preferences.bool(forKey: "skipCardsCreatedToday") ? Int64(Calendar.current.startOfDay(for: Date()).timeIntervalSince1970 * 1000) : nil))
        } catch { self.error = String(describing: error) }
    }
    /// Saves the rows that differ from the stored layout, showing them at once
    /// and restoring the previous layout if the write fails.
    func saveSidebar(_ next: [SidebarItem]) async {
        // Freeze computed module positions before a new row can shift their fallback order.
        let items = sidebarItems.filter { item in !next.contains { $0.id == item.id } } + next
        let changed = SidebarLayout.changed(items, from: savedSidebar)
        guard let client, !changed.isEmpty else { return }
        let previous = savedSidebar
        savedSidebar = previous.filter { item in !changed.contains { $0.id == item.id } } + changed
        do { try await client.write("save_sidebar_items", SidebarItemsArgs(items: changed)) }
        catch { savedSidebar = previous; self.error = String(describing: error) }
    }
    func perform(_ body: () async throws -> Void) async {
        do { try await body(); await refresh() } catch { self.error = String(describing: error) }
    }
}
