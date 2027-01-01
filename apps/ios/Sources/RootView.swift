import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

struct RootView: View {
    @Bindable var store: AppStore
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var session: WebSession?
    @State private var backgroundWork: Task<Void, Never>?
    @State private var previewColumnVisibility: NavigationSplitViewVisibility?
    @State private var phoneColumn: NavigationSplitViewColumn = .sidebar
    private let isPhone = UIDevice.current.userInterfaceIdiom == .phone
    private var phoneSplitLayout: Bool { isPhone && horizontalSizeClass == .regular }
    private var showCompactSidebarButton: Bool {
        isPhone && horizontalSizeClass == .compact && !returnToFiles
            && !returningToTodo
            && !(selected == "questions" && session?.worksheetChrome != nil)
    }
    private var canToggleSidebar: Bool { !isPhone || horizontalSizeClass == .regular }
    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    /// Whether the sidebar column is really on screen; overlay and swipe presentation don't always update `columnVisibility`.
    @State private var sidebarOnScreen = true
    @AppStorage("selectedDestination") private var savedDestination = "home"
    private var selected: String? {
        // The sidebar has no Home row: on iPad, Home's place opens Review, as on the computer.
        get { savedDestination == "home" && !isPhone && !store.modules.isEmpty ? "review" : savedDestination }
        nonmutating set {
            if selected == "todo", newValue != "todo" { todoSourceRequest.cancel() }
            savedDestination = newValue ?? "home"
        }
    }
    @AppStorage("skipCardsCreatedToday") private var skipCardsCreatedToday = false
    @AppStorage("sidebarVisible") private var sidebarVisible = true
    @AppStorage("questionsModuleScope") private var savedQuestionsScope = ""
    private var questionsModule: String? {
        get { savedQuestionsScope.isEmpty ? nil : savedQuestionsScope }
        nonmutating set { savedQuestionsScope = newValue ?? "" }
    }
    @State private var reviewModule: String?
    @AppStorage("todoModuleScope") private var savedTodoScope = ""
    private var todoScope: String? {
        get { store.modules.contains { $0.id == savedTodoScope } ? savedTodoScope : nil }
        nonmutating set {
            if newValue != todoScope { todoSourceRequest.cancel() }
            savedTodoScope = newValue ?? ""
        }
    }
    private var todoListActive: Bool { selected == "todo" && (!isPhone || phoneSplitLayout || phoneColumn == .detail) }
    @State private var todos = TodoStore()
    @AppStorage("todoDeadlines") private var todoDeadlines = false
    @State private var todoCapture: TodoCapture?
    @State private var returningToTodo = false
    @State private var todoSourceRequest = TodoSourceRequest()
    @State private var todoPdf: TodoPdfDestination?
    @State private var search = ""
    @State private var hits: [SearchHit] = []
    /// The review bar's own back button replaces the breadcrumb: in a study, Statistics or Cards.
    @State private var reviewHidesBreadcrumb = false
    @State private var showSettings = false
    @State private var editingName = false
    @State private var rename: NoteModule?
    @State private var name = ""
    @State private var busy = false
    @State private var image: PhotosPickerItem?
    @State private var drawingRequest: DrawingRequest?
    @State private var prototypeDrawingAvailable = false
    @State private var showingPdfImporter = false
    @State private var pdfImportModuleId: String?
    /// Copies iOS made of files shared to Memnoter, waiting for the user to pick a module.
    @State private var sharedFiles: [URL] = []
    @State private var importWarning: String?
    @State private var filesModuleFilter: String?
    @State private var librarySession: WebSession?
    @State private var previewFile: LibraryDocument?
    @State private var previewExpanded = false
    @State private var previewLoaded = false
    // Switching Files previews keeps the bar, list and old page as they are.
    @State private var previewSwitching = false
    @State private var previewCover: UIView?
    private var immersive: Bool { (librarySession ?? session)?.immersivePreviewOpen == true }
    @State private var find = ""
    @State private var showingContents = false
    @State private var showingFind = false
    @FocusState private var findFocused: Bool
    @State private var keyboardDocked = false
    @State private var keyboardFrame: CGRect = .null
    @State private var deleting: NoteModule?
    @State private var editingFolder = false
    @State private var folder: SidebarItem?
    @State private var folderName = ""
    @State private var deletingFolder: SidebarItem?
    @AppStorage("sidebarSectionsEnabled") private var defaultSections = false
    @AppStorage("foldableBlocksInOutline") private var defaultBlocks = false
    @AppStorage("moduleNavigation") private var moduleNavigation = ModuleNavigation()
    @AppStorage("learnAhead") private var learnAhead = false
    @AppStorage("autoCorrectPastedImages") private var adaptImages = false
    @AppStorage("lectureRecording") private var lectureRecording = false
    private func sectionsEnabled(_ id: String) -> Bool { moduleNavigation.sections[id] ?? defaultSections }
    private var sidebarSectionsEnabled: Bool { store.modules.contains { sectionsEnabled($0.id) } }
    @State private var expandedSidebarModules: Set<String> = []
    @State private var savedSidebarSections: [String: SidebarSectionSnapshot] = [:]
    @State private var sidebarSectionRevisions: [String: Int] = [:]
    @State private var movingSidebarSection = false
    @State private var sidebarEditMode: EditMode = .inactive
    @State private var detailWidth: CGFloat = 0
    @State private var inkAnchor: CGRect?
    @State private var pdfToolsContentWidth: CGFloat = 0
    // Rebuilds the trailing bar item once a PDF's tools have grown in, so the
    // bar measures them again instead of pushing them off screen.
    @State private var trailingRelayout = 0
    @State private var primaryLibraryDocumentId: String?
    @State private var standaloneLibraryDocument: LibraryDocument?
    var module: NoteModule? { store.modules.first { $0.id == selected } }
    private var sectionScope: String? {
        switch selected {
        case "questions": questionsModule
        case "files": filesModuleFilter
        case "review": reviewModule
        case "todo": todoScope
        default: module?.id
        }
    }
    // A PDF beside the note does not become the primary navigation destination.
    private var primaryFileContent: Bool {
        if isPhone { return session?.pdfReader != nil }
        guard let reader = session?.pdfReader else { return false }
        return reader.fullscreen || session?.pdfCoveringNote == true
    }
    private var libraryPdf: Bool { selected == "files" && previewFile?.kind == "pdf" }
    private var tabletBreadcrumbWidth: CGFloat {
        let leading: CGFloat = (tabletShowsSidebarButton ? 56 : 0) + (tabletBackAction != nil ? 56 : 0) + 36
        let trailing: CGFloat
        // A previewed PDF reserves room for its tools once they show, so the
        // breadcrumb keeps its width while the file is switching.
        if (libraryPdf && librarySession?.pdfReader != nil) || session?.pdfReader != nil {
            trailing = min(pdfToolsContentWidth > 0 ? pdfToolsContentWidth : tabletPdfToolsWidth, tabletPdfToolsWidth) + (primaryFileContent ? 24 : 132) + lectureInNoteTools + fullScreenButtonWidth
        } else if selected == "questions" {
            trailing = 180
        } else if selected == "files", previewFile != nil {
            trailing = 156 + presentationToolsWidth
        } else {
            trailing = module == nil ? 48 : 250
        }
        return max(100, detailWidth - leading - trailing)
    }
    /// A recording lecture joins the note's tool group, so the bar leaves room for it.
    private var lectureInNoteTools: CGFloat {
        store.lecture != nil && showsLectureControl && lectureJoinsNoteTools ? 52 : 0
    }
    private var presentationToolsWidth: CGFloat { librarySession?.presentation == nil ? 0 : TabletPresentationTools.width }
    /// A Files PDF has its full-screen button in a pill beside the X.
    private var fullScreenButtonWidth: CGFloat { libraryPdf && !previewExpanded ? 52 : 0 }
    private var tabletPdfToolsWidth: CGFloat {
        // Leave room for the breadcrumb, sidebar and the pane toggle in the navigation bar.
        return max(88, detailWidth - (primaryFileContent ? 320 : 410) - lectureInNoteTools - fullScreenButtonWidth - (tabletShowsSidebarButton && tabletBackAction != nil ? 48 : 0))
    }
    private var currentSection: String {
        if selected == "questions" { return primaryFileContent ? "files" : "questions" }
        if module != nil { return primaryFileContent ? "files" : "notes" }
        return selected ?? "home"
    }
    private var breadcrumbItem: String? {
        // A previewed file names itself in the breadcrumb, so it needs no title row.
        if selected == "files", !isPhone, let previewFile { return previewFile.displayName }
        guard module != nil || selected == "questions" else { return nil }
        if primaryFileContent { return session?.pdfReader?.activeId != nil ? session?.pdfReader?.title : nil }
        if selected == "questions" { return session?.worksheetChrome?.title }
        guard let session, let crumb = session.state.focusedSectionPath.last else { return module?.name }
        // The full outline carries the same numbering as Contents, including folded ancestors.
        if let number = session.allHeadings.first(where: { $0.id == crumb.id })?.number {
            return "\(number) \(crumb.title)"
        }
        return crumb.title
    }
    private var sectionTitle: String {
        if selected == "questions" { return "Questions" }
        if selected == "todo" { return "Todo" }
        return module?.name ?? (selected == "review" ? "Review" : selected == "files" ? "Files" : "Home")
    }
    private var sidebarDestination: String? {
        if ["questions", "files", "review", "todo"].contains(selected ?? ""), let sectionScope { return sectionScope }
        return selected
    }
    private var navigationWithPresentations: AnyView {
        navigation
        .onReceive(NotificationCenter.default.publisher(for: .syncDidApply)) { notification in
            guard let result = notification.object as? SyncApplyResult else { return }
            Task {
                do {
                    let payload = try JSONSerialization.jsonObject(with: Data(result.json.utf8))
                    if let session, session.ready {
                        _ = try await session.callEditor(.applyRemote, ["result": payload], parameters: ["result"])
                    }
                    if let librarySession, librarySession.ready {
                        _ = try await librarySession.callEditor(.applyRemote, ["result": payload], parameters: ["result"])
                    }
                    if sidebarSectionsEnabled, let updates = (payload as? [String: Any])?["updates"] as? [[String: Any]] {
                        let updated = Set(updates.compactMap { $0["moduleId"] as? String })
                        for id in updated.intersection(expandedSidebarModules) { sidebarSectionRevisions[id, default: 0] += 1 }
                    }
                    await store.refresh()
                    if let selected, !isDestination(selected) { self.selected = "home"; returningToTodo = false }
                } catch { store.error = error.localizedDescription }
            }
        }
        .task(id: store.client != nil) {
            if let client = store.client, session == nil {
                await store.refresh()
                columnVisibility = sidebarVisible ? .all : .detailOnly
                if isPhone, selected != "home" { phoneColumn = .detail }
                let restored = WebSession(client: client, directory: store.directory, preferences: store.preferences)
                if let questionsModule, !store.modules.contains(where: { $0.id == questionsModule }) { self.questionsModule = nil }
                session = restored
                store.sync?.onFile = { module, json in
                    NotificationCenter.default.post(name: .reviewFileArrived, object: client)
                    if let session, session.ready {
                        _ = try await session.callEditor(.fileStored, ["module": module, "file": try JSONSerialization.jsonObject(with: Data(json.utf8))], parameters: ["module", "file"])
                    }
                    await store.refresh()
                    NotificationCenter.default.post(name: .coreDidWrite, object: nil)
                }
                let restoreNavigation: () -> Void = { [weak restored] in
                    guard let restored else { return }
                    Task {
                        do {
                            if selected == "questions" { try await restored.openQuestions(questionsModule) }
                            else if let selected, store.modules.contains(where: { $0.id == selected }) { try await restored.open(selected) }
                        } catch { store.error = String(describing: error) }
                    }
                }
                if restored.ready { restoreNavigation() }
                else { restored.onReady = restoreNavigation }
            }
        }
        .task(id: store.client != nil) { await refreshTodos() }
        .onReceive(NotificationCenter.default.publisher(for: .syncDidApply)) { _ in Task { await refreshTodos() } }
        .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in todos.today = Date() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in todos.today = Date() }
        .task(id: SidebarTrackingRequest(generation: session?.generation, ready: session?.ready == true, enabled: sidebarSectionsEnabled)) {
            if !sidebarSectionsEnabled {
                expandedSidebarModules.removeAll()
                savedSidebarSections.removeAll()
                sidebarSectionRevisions.removeAll()
            }
            guard let session, session.ready else { return }
            await session.trackSidebarSections(sidebarSectionsEnabled)
        }
        .alert(rename == nil ? "New module" : "Rename module", isPresented: $editingName) {
            TextField("Name", text: $name)
            Button("Save") {
                Task { await store.perform {
                    guard let client = store.client else { return }
                    if let rename { try await client.write("rename_module", RenameArgs(moduleId: rename.id, name: name)) }
                    else { let id: String = try await client.call("create_module", NameArgs(name: name)); await store.refresh(); navigate(id) }
                } }
            }.disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) {}
        }
        .alert(folder == nil ? "New folder" : "Rename folder", isPresented: $editingFolder) {
            TextField("Name", text: $folderName)
            Button("Save") {
                let trimmed = folderName.trimmingCharacters(in: .whitespacesAndNewlines)
                let items = store.sidebarItems
                let next = folder.map { [SidebarItem(id: $0.id, name: trimmed, folder_id: nil, sort_order: $0.sort_order, collapsed: $0.collapsed, deleted: false)] }
                    ?? [SidebarItem(id: "folder-\(UUID().uuidString.lowercased())", name: trimmed, folder_id: nil,
                                    sort_order: (items.map(\.sort_order).max() ?? -1) + 1, collapsed: false, deleted: false)]
                Task { await store.saveSidebar(next) }
            }.disabled(folderName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) {}
        }
        .alert("Delete folder?", isPresented: Binding(get: { deletingFolder != nil }, set: { if !$0 { deletingFolder = nil } })) {
            Button("Delete folder", role: .destructive) {
                if var item = deletingFolder { item.deleted = true; Task { await store.saveSidebar([item]) } }
                deletingFolder = nil
            }
            Button("Cancel", role: .cancel) { deletingFolder = nil }
        } message: { Text("Its modules move to the top level. No notes are deleted.") }
        // Keep phone Contents presentation above the title's Button/Menu
        // branches so it has a stable presenter across focus changes.
        .sheet(isPresented: Binding(get: { isPhone && showingContents }, set: { if isPhone { showingContents = $0 } })) {
            if let session {
                ContentsSheet(session: session, moduleName: module?.name ?? "Note", showBlocks: module.flatMap { moduleNavigation.blocks[$0.id] } ?? defaultBlocks) { showingContents = false }
            }
        }
        .rootViewBoundary()
        .fullScreenCover(item: $drawingRequest) { target in
            if let client = store.client {
                DrawingEditor(request: target, directory: store.directory, client: client, preferences: store.preferences) { imageId, sourceId, previewId, expected, asCopy in
                    guard selected == target.module.id, let session,
                          store.modules.contains(where: { $0.id == target.module.id }) else { throw CocoaError(.userCancelled) }
                    if asCopy {
                        guard try await session.execute(.beginDrawing, ["imageId": imageId]) as? Bool == true else { throw CocoaError(.fileWriteUnknown) }
                    }
                    guard try await session.execute(.commitDrawing, ["imageId": imageId, "sourceId": sourceId, "previewId": previewId,
                                                                    "expectedSourceId": expected as Any? ?? NSNull()]) as? Bool == true else { throw DrawingFailure.changed }
                    try await session.flush()
                } discard: {
                    guard selected == target.module.id, let session else { return }
                    _ = try await session.execute(.discardEmptyDrawing, ["imageId": target.imageId])
                    try await session.flush()
                }
            }
        }
        .task(id: module?.id) {
            prototypeDrawingAvailable = false
            guard let id = module?.id else { return }
            let draft = try? await DrawingDraftStore(directory: store.directory, moduleId: id).load()
            if module?.id == id { prototypeDrawingAvailable = draft != nil }
        }
        .onChange(of: session?.drawingToEdit) { _, event in
            guard let event, let target = module, event.moduleId == target.id, drawingRequest == nil else { return }
            session?.drawingToEdit = nil
            Task {
                do {
                    try await session?.worksheetDrawing.cancel()
                    try await session?.flush()
                    guard selected == target.id, let session else { return }
                    session.web.endEditing(true)
                    _ = try await session.execute(.clearImageSelection)
                    guard selected == target.id else { return }
                    drawingRequest = DrawingRequest(module: target, imageId: event.imageId, sourceId: event.sourceId)
                } catch { store.error = error.localizedDescription }
            }
        }
        .sheet(isPresented: $showSettings) { if let client = store.client { SettingsView(sync: store.sync, client: client, modules: store.modules, currentModule: module?.id, setChapterNumbering: setChapterNumbering,
            adaptExistingImages: {
                guard let session, session.ready else { throw URLError(.cannotConnectToHost) }
                _ = try await session.callEditor(.adaptExistingImages)
            }, flushEditor: { try await librarySession?.flushForBackup(); try await session?.flushForBackup() }, restored: { discardLibraryPreview(); session?.dispose(); session = WebSession(client: client, directory: store.directory, preferences: store.preferences); selected = "home"; await store.refresh(); await store.sync?.start() }, feedback: store.feedback) } }
        .fileImporter(isPresented: $showingPdfImporter, allowedContentTypes: DocumentImport.contentTypes, allowsMultipleSelection: true) { importPdfs($0) }
        .onOpenURL { url in if url.isFileURL { sharedFiles.append(url) } }
        .sheet(isPresented: Binding(get: { store.client != nil && !sharedFiles.isEmpty },
                                    set: { if !$0 { discardSharedFiles(sharedFiles); sharedFiles = [] } })) {
            SharedFilesSheet(names: sharedFiles.map(\.lastPathComponent), modules: store.modules,
                             ready: !busy && (session?.ready == true || !sharedFiles.contains(where: DocumentImport.needsEditor)),
                             choose: importSharedFiles)
        }
        .alert("Some presentation content could not be converted", isPresented: Binding(get: { importWarning != nil }, set: { if !$0 { importWarning = nil } })) {
            Button("OK") { importWarning = nil }
        } message: { Text(importWarning ?? "") }
        .rootViewBoundary()
    }

    private var navigationWithAlerts: AnyView {
        navigationWithPresentations
            .background { UpdateNoticeView(required: store.sync?.updateRequired == true) }
        .todoCapturePanel(client: store.client, store: todos, capture: $todoCapture)
        .modifier(LectureNotices(store: store))
        .alert("Todo", isPresented: Binding(get: { todos.error != nil && todoCapture == nil },
                                           set: { if !$0 { todos.error = nil } })) {
            Button("OK") { todos.error = nil }
        } message: { Text(todos.error ?? "") }
        .alert("Memnoter", isPresented: Binding(get: { store.error != nil || session?.error != nil }, set: { if !$0 { store.error = nil; session?.error = nil } })) { Button("OK") { store.error = nil; session?.error = nil } } message: { Text(store.error ?? session?.error ?? "") }
        .rootViewBoundary()
    }

    private var navigationWithRequests: AnyView {
        navigationWithAlerts
        .onChange(of: session?.questionsOpen) { _, _ in synchronizeQuestions() }
        .onChange(of: session?.questionsModuleId) { _, _ in synchronizeQuestions() }
        .onChange(of: session?.requestedModule) { _, _ in handleModuleRequest() }
        .onChange(of: session?.generation, initial: true) { _, _ in
            session?.noteTodoAction = { [weak session] in
                if let session { captureNoteTodo(session) }
            }
        }
        .onChange(of: session?.requestedTodoCapture?.id) { _, _ in
            guard selected == "questions", let capture = session?.requestedTodoCapture,
                  store.modules.contains(where: { $0.id == capture.moduleId }) else { return }
            session?.requestedTodoCapture = nil
            todoCapture = capture
        }
        .onChange(of: librarySession?.requestedModule) { _, destination in
            guard let destination, let viewer = librarySession else { return }
            viewer.requestedModule = nil
            guard !busy, destination == previewFile?.moduleId, previewLoaded else { return }
            navigate(destination, transferringQuote: true)
        }
        .onChange(of: session?.requestedPdfImport) { _, _ in handlePdfImportRequest() }
        .onChange(of: showingPdfImporter) { _, shown in
            if !shown { handleModuleRequest(); handlePdfImportRequest() }
        }
        .onChange(of: busy) { _, value in
            if !value { handleModuleRequest(); handlePdfImportRequest() }
        }
        .rootViewBoundary()
    }

    var body: AnyView {
        navigationWithRequests
        .overlay {
            if let session = librarySession ?? session {
                PdfInkOverlay(session: session, anchor: $inkAnchor)
                    .disabled(librarySession != nil && (busy || !previewLoaded))
            }
        }
        .tint(Color("BrandAccent"))
        .onChange(of: phoneSplitLayout && primaryFileContent) { _, editing in
            if editing { columnVisibility = .detailOnly }
        }
        .onChange(of: immersive || previewExpanded) { _, open in
            if open {
                previewColumnVisibility = columnVisibility
                columnVisibility = .detailOnly
            } else if let previous = previewColumnVisibility {
                columnVisibility = previous
                previewColumnVisibility = nil
            }
        }
        .onChange(of: columnVisibility) { _, visibility in
            if isPhone || immersive || previewExpanded { return }
            if visibility == .all { sidebarVisible = true }
            else if visibility == .detailOnly { sidebarVisible = false }
        }
        .onChange(of: session?.pdfReader != nil) { _, open in
            guard open, !isPhone else { return }
            Task { try? await Task.sleep(for: .milliseconds(300)); trailingRelayout += 1 }
        }
        .onChange(of: showingFind) { _, shown in findFocused = shown }
        .onChange(of: store.modules.map(\.id), initial: true) { previous, ids in
            if previous != ids { filesModuleFilter = FilesView.validFilter(filesModuleFilter, moduleIDs: ids) }
            todos.updateComposerModules(Set(ids))
        }
        .onChange(of: selected) { _, _ in
            showingFind = false
            find = ""
        }
        .onChange(of: todoListActive) { _, active in
            if !active { todoSourceRequest.cancel() }
        }
        .onChange(of: sidebarOnScreen) { _, visible in
            if visible, isPhone, !phoneSplitLayout { todoSourceRequest.cancel() }
        }
        .onChange(of: image) { _, item in
            guard let item else { return }
            guard let session, session.state.editable,
                  let id = session.questionsOpen ? session.worksheetAnswerModule : module?.id,
                  let client = store.client else { image = nil; return }
            let answerTarget = session.worksheetAnswerID
            busy = true
            Task {
                defer { busy = false; image = nil }
                do {
                    guard let data = try await item.loadTransferable(type: Data.self) else { throw URLError(.cannotDecodeContentData) }
                    if let capacity = try? store.directory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage,
                       capacity < Int64(data.count) {
                        throw CocoaError(.fileWriteOutOfSpace)
                    }
                    @MainActor func canInsertPhoto() -> Bool {
                        self.session === session && session.state.editable && answerTarget == session.worksheetAnswerID &&
                            (answerTarget != nil ? session.worksheetAnswerModule == id && session.questionsOpen : !session.questionsOpen && module?.id == id)
                    }
                    guard canInsertPhoto() else { store.error = "The photo could not be inserted because the editor changed."; return }
                    let file: SavedFile = try await client.call("save_file", FileArgs(moduleId: id, bytes: Array(data), mimeType: item.supportedContentTypes.first?.preferredMIMEType ?? "image/jpeg"))
                    guard canInsertPhoto() else { store.error = "The photo could not be inserted because the editor changed."; return }
                    let inserted = try await session.execute(.insertImage, ["fileId": file.id, "alt": "Photo"]) as? Bool
                    if inserted != true { throw URLError(.cannotCreateFile) }
                    try await session.flush()
                } catch { store.error = String(describing: error) }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { updateKeyboard($0) }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { updateKeyboard($0) }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { updateKeyboard($0, hiding: true) }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidChangeFrameNotification)) { updateKeyboard($0) }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { updateKeyboard($0, hiding: true) }
        .onReceive(NotificationCenter.default.publisher(for: .cardsDidChange)) { _ in Task { await store.refresh() } }
        .onReceive(NotificationCenter.default.publisher(for: .coreDidWrite)) { _ in store.sync?.nudge() }
        .onChange(of: learnAhead) { _, _ in Task { await session?.updatePreferences() } }
        .onChange(of: adaptImages) { _, _ in Task { await session?.updatePreferences() } }
        .onChange(of: skipCardsCreatedToday) { _, _ in Task { await store.refresh(); await session?.updatePreferences() } }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                backgroundWork?.cancel()
                let task = UIApplication.shared.beginBackgroundTask(withName: "Save note") {
                    Task { @MainActor in
                        guard scenePhase != .active else { return }
                        backgroundWork?.cancel(); store.sync?.pause()
                    }
                }
                backgroundWork = Task {
                    defer {
                        if scenePhase != .active { store.sync?.pause() }
                        UIApplication.shared.endBackgroundTask(task)
                    }
                    do {
                        try await librarySession?.flush()
                        try await session?.worksheetDrawing.cancel()
                        try await session?.flush()
                        _ = try await store.sync?.pushAndWait()
                    } catch is CancellationError { }
                    catch { store.error = String(describing: error) }
                }
            } else {
                todos.today = Date()
                todos.settleExpiredChecks()
                backgroundWork?.cancel(); store.sync?.resume(); Task { await store.refresh(); await refreshTodos() }
            }
        }
        .rootViewBoundary()
    }
    @ViewBuilder private var navigation: some View {
        if isPhone {
            NavigationSplitView(columnVisibility: $columnVisibility, preferredCompactColumn: $phoneColumn) {
                sidebar
            } detail: {
                detail
            }
            .onChange(of: horizontalSizeClass) { previous, current in
                // Keep the selected destination visible when the two-column phone layout
                // collapses. Do not rebuild the split view or the editor on rotation.
                if isPhone, previous == .regular, current == .compact,
                   selected != "home" || columnVisibility == .detailOnly {
                    phoneColumn = .detail
                }
            }
        } else {
            NavigationSplitView(columnVisibility: $columnVisibility) {
                sidebar
            } detail: {
                detail
            }
            // Keep one native sidebar and let the split view preserve the detail
            // width while presenting it, so WebKit needn't reflow mid-slide.
            .navigationSplitViewStyle(.prominentDetail)
        }
    }

    private var sidebar: AnyView {
        RootSidebarList(selection: Binding(get: { sidebarDestination }, set: { if let destination = $0, isDestination(destination) { selectSidebarDestination(destination) } }), destinations: sidebarDestinations, modules: sidebarModules, results: sidebarResults)
        .listStyle(.sidebar)
        .background { SidebarPresenceProbe(onScreen: $sidebarOnScreen) }
        .refreshable { await manualSync() }
        .environment(\.editMode, $sidebarEditMode)
        .background {
            Button("New module", action: newModule).keyboardShortcut("n").hidden().accessibilityHidden(true)
        }
        .rootViewBoundary()
        .navigationTitle("Memnoter")
        .navigationBarTitleDisplayMode(isPhone ? .inline : .automatic)
        .toolbar(removing: .sidebarToggle)
        .toolbar {
            if isPhone, let recorder = store.lecture, recorder.active != nil {
                ToolbarItem(placement: .topBarLeading) { LectureControl(recorder: recorder) }
            }
            // Keep separate native items for sidebar transitions. Inset the glyphs toward
            // each other because the system toolbar retains its minimum item spacing.
            ToolbarItemGroup(placement: .topBarTrailing) {
                Menu {
                    Button("New module", systemImage: "doc.badge.plus", action: newModule)
                    Button("New folder", systemImage: "folder.badge.plus") { folder = nil; folderName = ""; editingFolder = true }
                } label: { Image(systemName: "plus").offset(x: isPhone ? 0 : 6) }
                    .accessibilityLabel("Add")
                if canToggleSidebar {
                    Button {
                        withAnimation {
                            if isPhone { phoneColumn = .detail }
                            columnVisibility = .detailOnly
                        }
                    } label: { Image(systemName: "sidebar.left").offset(x: -6) }
                    .accessibilityLabel("Hide Sidebar")
                }
            }
            if !phoneSplitLayout {
                ToolbarItemGroup(placement: .bottomBar) {
                    Spacer()
                    sidebarBottomControls
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if phoneSplitLayout {
                // The short, regular-width phone sidebar lets the floating native
                // toolbar cover rows. Reserve a footer outside the scrollable list.
                HStack {
                    Spacer()
                    HStack(spacing: 20) { sidebarBottomControls }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.plain)
                        .padding(.horizontal, 20)
                        .frame(height: 44)
                        .background(.regularMaterial, in: Capsule())
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Color(uiColor: .secondarySystemBackground))
            }
        }
        .disabled(busy)
        .rootViewBoundary()
    }

    private func selectSidebarDestination(_ destination: String) {
        if destination == "review" { reviewModule = nil }
        if destination == "files" { filesModuleFilter = nil }
        if destination == "todo" { todoScope = nil }
        navigate(destination)
    }

    private var sidebarDestinations: AnyView {
        AnyView(Group {
            destinationLink("files") { Label("Files", systemImage: "doc.text") }
            if session != nil {
                destinationLink("questions") { Label("Questions", systemImage: "questionmark.circle") }
            }
            destinationLink("review") {
                HStack {
                    Label("Review", systemImage: "rectangle.stack")
                    Spacer()
                    ReviewCountLabel(learning: store.counts.reduce(0) { $0 + $1.learning },
                                     due: store.counts.reduce(0) { $0 + $1.review },
                                     new: store.counts.reduce(0) { $0 + $1.new })
                        .font(.subheadline)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
            }
            destinationLink("todo") {
                HStack {
                    Label("Todo", systemImage: "checklist")
                    Spacer()
                    if todos.dueCount(deadlines: todoDeadlines) > 0 {
                        Text(todos.dueCount(deadlines: todoDeadlines).formatted()).font(.subheadline).monospacedDigit().foregroundStyle(.secondary)
                            .accessibilityLabel("\(todos.dueCount(deadlines: todoDeadlines)) due")
                    }
                }
                .accessibilityIdentifier("sidebar.todo")
            }
        })
    }
    private var sidebarModules: AnyView {
        AnyView(Group {
            Section {
                let rows = SidebarLayout.rows(items: store.sidebarItems, modules: store.modules)
                if sidebarSectionsEnabled && sidebarEditMode.isEditing && UIDevice.current.userInterfaceIdiom == .pad {
                    tabletSidebarEditingRows(rows)
                } else if sidebarSectionsEnabled && !sidebarEditMode.isEditing {
                    ForEach(rows) { row in
                        switch row {
                        case .folder(let item): folderRow(item)
                        case .module(let item, let module):
                            let enabled = sectionsEnabled(module.id)
                            moduleRow(module, inFolder: item.folder_id != nil, showsSections: enabled)
                            if enabled && expandedSidebarModules.contains(module.id) {
                                sidebarSectionRows(module, inFolder: item.folder_id != nil)
                            }
                        }
                    }
                } else {
                    ForEach(rows) { row in
                        switch row {
                        case .folder(let item): folderRow(item)
                        case .module(let item, let module): moduleRow(module, inFolder: item.folder_id != nil)
                        }
                    }
                    .onMove { source, destination in
                        let items = store.sidebarItems
                        Task { await store.saveSidebar(SidebarLayout.move(items: items, rows: rows, from: source, to: destination)) }
                    }
                }
            } header: {
                HStack {
                    Text("Modules")
                    Spacer()
                    Button {
                        withAnimation { sidebarEditMode = sidebarEditMode.isEditing ? .inactive : .active }
                    } label: {
                        Image(systemName: sidebarEditMode.isEditing ? "checkmark" : "pencil")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            // Trailing-aligned so the glyph lines up with the row badges and chevrons.
                            .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(sidebarEditMode.isEditing ? "Done editing" : "Edit modules")
                    .disabled(store.modules.isEmpty)
                }
            }
        })
    }

    private func tabletSidebarEditingRows(_ rows: [SidebarRow]) -> some View {
        // Keep one List row per element so onMove offsets include the expanded chapters.
        let editingRows = rows.flatMap { row -> [SidebarEditingRow] in
            guard case .module(let item, let module) = row, sectionsEnabled(module.id),
                  expandedSidebarModules.contains(module.id),
                  let snapshot = session?.sidebarSections(for: module.id) ?? savedSidebarSections[module.id],
                  snapshot.error == nil else { return [.item(row)] }
            let canMove = snapshot.sections.count > 1 && session?.ready == true && !movingSidebarSection
            return [.item(row)] + snapshot.sections.map {
                .section(module, $0, inFolder: item.folder_id != nil, canMove: canMove)
            }
        }
        return ForEach(editingRows) { row in
            switch row {
            case .item(.folder(let item)):
                folderRow(item)
            case .item(.module(let item, let module)):
                moduleRow(module, inFolder: item.folder_id != nil, showsSections: sectionsEnabled(module.id))
            case .section(let module, let section, let inFolder, let canMove):
                SidebarChapterRow(
                    module: module, section: section,
                    focused: selected == module.id && session?.sidebarSections(for: module.id)?.focusedKey == section.key,
                    inFolder: inFolder
                ) { target in
                    navigate(module.id, sidebarTarget: .section(target))
                }
                .moveDisabled(!canMove)
            }
        }
        .onMove { source, destination in
            guard let first = source.first, editingRows.indices.contains(first),
                  (0...editingRows.count).contains(destination) else { return }
            switch editingRows[first] {
            case .item:
                guard source.allSatisfy({ editingRows[$0].item != nil }) else { return }
                let itemSource = IndexSet(source.map { editingRows.prefix($0).compactMap(\.item).count })
                let itemDestination = editingRows.prefix(destination).compactMap(\.item).count
                let items = store.sidebarItems
                Task { await store.saveSidebar(SidebarLayout.move(items: items, rows: rows, from: itemSource, to: itemDestination)) }
            case .section(let module, let heading, _, let canMove):
                guard canMove, !movingSidebarSection, source.count == 1,
                      destination != first, destination != first + 1, let session, session.ready else { return }
                let movingDown = destination > first
                let anchorIndex = movingDown ? destination - 1 : destination
                guard let anchor = editingRows[anchorIndex].section(in: module.id) else { return }
                movingSidebarSection = true
                Task {
                    defer {
                        movingSidebarSection = false
                        sidebarSectionRevisions[module.id, default: 0] += 1
                    }
                    do {
                        try await session.reorderSidebarSection(module.id, heading: heading.key, anchor: anchor.key,
                                                                after: movingDown)
                    } catch { store.error = error.localizedDescription }
                }
            }
        }
    }

    private var sidebarResults: AnyView {
        AnyView(Group {
            if !search.isEmpty {
                Section("Search results") {
                    ForEach(hits, id: \.module_id) { hit in
                        destinationLink(hit.module_id) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(hit.name).lineLimit(isPhone ? 1 : 2).truncationMode(.middle)
                                Text(hit.snippet.filter { !$0.isASCII || !$0.isNewline && !$0.unicodeScalars.contains(where: { $0.value < 32 }) })
                                    .font(.caption).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }
                    }
                }
            }
        })
    }

    @ViewBuilder private var sidebarBottomControls: some View {
        if let sync = store.sync, sync.account != nil {
            Button { Task { await manualSync() } } label: {
                Label("Sync now", systemImage: "arrow.triangle.2.circlepath")
                    .opacity(sync.isSyncingNow ? 0 : 1)
                    .overlay { if sync.isSyncingNow { ProgressView().controlSize(.small) } }
                    .offset(x: phoneSplitLayout ? 0 : 6)
            }
            .disabled(sync.isSyncingNow)
            .accessibilityLabel("Sync now")
            .accessibilityValue(sync.accessibilityStatus)
        }
        Button { showSettings = true } label: {
            Label("Settings", systemImage: "gear").offset(x: !phoneSplitLayout && store.sync?.account != nil ? -6 : 0)
        }.disabled(busy)
    }

    @AppStorage("worksheet.drawing.height") private var worksheetDrawingHeight = 0.55

    private var detail: AnyView {
        let preparingTodoHeading = todoSourceRequest.isOpeningHeading
        return ZStack {
          VStack(spacing: 0) {
            if selected == "todo" && !preparingTodoHeading {
                Color(uiColor: .systemBackground)
            } else if selected == "review", let client = store.client {
                ReviewView(client: client, directory: store.directory, moduleId: reviewModule,
                           preferences: store.preferences,
                           compactBreadcrumb: usesCompactReviewToolbar ? { width in AnyView(compactReviewBreadcrumb(width)) } : nil,
                           editCard: editReviewCard, openNote: { destination in
                               guard selected == "review" else { return }
                               guard store.modules.contains(where: { $0.id == destination }) else {
                                   store.error = "This note is no longer available."
                                   return
                               }
                               navigate(destination)
                           }, hidesBreadcrumb: $reviewHidesBreadcrumb)
                    .id(reviewModule ?? "all")
            } else if selected == "files", let client = store.client {
                library(client)
                    .fullScreenCover(item: $standaloneLibraryDocument) { document in
                        if document.kind == "pdf" {
                            StandalonePdfReader(client: client, document: document, todos: todos)
                        } else if document.kind == "handwriting" {
                            if isPhone {
                                NavigationStack {
                                    ContentUnavailableView("Open on iPad", systemImage: "signature")
                                        .navigationTitle(document.displayName)
                                        .toolbar {
                                            ToolbarItem(placement: .cancellationAction) {
                                                Button("Close handwriting", systemImage: "xmark") { standaloneLibraryDocument = nil }
                                                    .labelStyle(.iconOnly)
                                            }
                                        }
                                }
                            } else {
                                HandwritingEditor(document: document, client: client, directory: store.directory, preferences: store.preferences)
                            }
                        } else {
                            StandaloneDocumentReader(client: client, directory: store.directory, preferences: store.preferences, document: document)
                        }
                    }
            } else if (module != nil || selected == "questions" || preparingTodoHeading), let session {
                if showingFind && selected != "questions" {
                    HStack {
                        TextField("Find in note", text: $find).focused($findFocused).textFieldStyle(.roundedBorder)
                            .onChange(of: find) { _, value in session.exec(.find, ["text": value]) }
                        Button("Done") { closeFind() }
                    }.padding()
                }
                GeometryReader { available in
                    ZStack(alignment: .bottom) {
                        WebSurface(session: session)
                            .background(Color(uiColor: .systemBackground))
                            .overlay {
                                GeometryReader { geometry in
                                // WebKit can hide the keyboard while selecting text. Keep
                                // formatting available for the retained selection, also
                                // when an iPad hardware keyboard has no onscreen frame.
                                let editorFrame = geometry.frame(in: .global)
                                // A hardware keyboard can focus the editor without sending a frame notification.
                                let hardwareFocus = session.state.hasFocus && !editorFrame.intersects(keyboardFrame)
                                let showBar = ((selected != "questions" && !session.questionsOpen) || session.worksheetAnswerFocused) && session.worksheetDrawing.request == nil && (keyboardDocked || hardwareFocus || session.state.hasSelection) && session.state.suppressKeyboard != true && !session.pdfCoveringNote && !session.pdfFocused
                                // Also keep the caret above an undocked/floating keyboard
                                // when it overlaps this editor column.
                                let keyboardInset = editorFrame.intersects(keyboardFrame) ? max(0, editorFrame.maxY - keyboardFrame.minY) : 0
                                Color.clear
                                    .onChange(of: keyboardInset + (showBar && session.formattingTopInset == 0 ? 76 : 0) + (session.worksheetDrawing.request != nil ? available.size.height * min(worksheetDrawerMaximum(available.size.height) / max(1, available.size.height), max(max(0.18, 420 / max(1, available.size.height)), worksheetDrawingHeight)) : 0), initial: true) { _, overlap in
                                        if !session.drawerGestureActive { session.bottomInset = overlap }
                                    }
                                if showBar {
                                    FormattingBar(session: session, maximumWidth: max(0, geometry.size.width - 32), image: $image,
                                                  busy: busy, insertNoteDrawing: isPhone && module != nil ? { newDrawing() } : nil)
                                        .padding(16)
                                        .padding(.bottom, keyboardInset)
                                        .disabled(!session.state.editable || todoCapture != nil)
                                        .opacity(todoCapture == nil ? 1 : 0)
                                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                                }
                                }
                            }
                        if session.worksheetDrawing.request != nil {
                            let maximum = worksheetDrawerMaximum(available.size.height)
                            let minimum = min(worksheetDrawerMaximum(available.size.height) / max(1, available.size.height), max(0.18, 420 / max(1, available.size.height)))
                            let settled = available.size.height * min(worksheetDrawerMaximum(available.size.height) / max(1, available.size.height), max(minimum, worksheetDrawingHeight))
                            WorksheetDrawerHost(fraction: $worksheetDrawingHeight, session: session,
                                content: AnyView(WorksheetDrawingPane(bridge: session.worksheetDrawing, paletteOffset: maximum - settled)))

                        }
                    }.clipped()
                }
                .allowsHitTesting(selected != "todo")
                .accessibilityHidden(selected == "todo")
                .ignoresSafeArea(.container, edges: questionsUnderBar ? .top : [])

            } else {
                HomeView(modules: store.modules, recentModules: store.recentModules, newModule: newModule, openModule: { navigate($0) })
                    .disabled(busy)
            }
        }
          if let client = store.client, selected == "todo" || returningToTodo {
              TodoView(client: client, store: todos, modules: store.modules, moduleId: todoScope,
                       active: todoListActive,
                       open: openTodoSource)
                  .background(Color(uiColor: .systemBackground))
                  .opacity(selected == "todo" ? 1 : 0)
                  .allowsHitTesting(selected == "todo")
                  .accessibilityHidden(selected != "todo")
                  .fullScreenCover(item: $todoPdf) { target in
                      StandalonePdfReader(client: client, document: target.document, todos: todos,
                                          initialPage: target.page)
                  }
          }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { detailWidth = $0 }
        .onChange(of: session?.filesOpen) { _, open in
            if open != true { primaryLibraryDocumentId = nil }
        }
        .ignoresSafeArea(selected == "todo" ? [] : .keyboard)
        .ignoresSafeArea(.container, edges: immersive ? .all : (questionsUnderBar ? .top : []))
        .toolbar(immersive ? .hidden : .automatic, for: .navigationBar)
        .statusBarHidden(immersive)
        .toolbar(removing: .sidebarToggle)
        // In portrait the sidebar is the previous column. Keep its icon the
        // same as in landscape, reserving chevrons for in-content navigation.
        .navigationBarBackButtonHidden(isPhone && (horizontalSizeClass == .compact || returnToFiles || returningToTodo || (selected == "questions" && session?.worksheetChrome != nil)))
        // PDF controls own the iPad bar; a competing title can collapse to just an ellipsis.
        .modifier(QuestionScrollEdge(hidden: questionsUnderBar))
        .toolbarBackground(questionsUnderBar ? .hidden : .automatic, for: .navigationBar)
        .navigationTitle(!isPhone || selected == "questions" || phoneSplitLayout || module != nil || ["files", "review", "todo"].contains(selected ?? "") ? "" : sectionTitle)
        .navigationBarTitleDisplayMode(.inline)
        .rootViewBoundary()
        .toolbar {
            if showCompactSidebarButton {
                ToolbarItem(placement: .topBarLeading) {
                    CompactSidebarButton { todoSourceRequest.cancel() }
                }
                if #available(iOS 26.0, *) { ToolbarSpacer(.fixed, placement: .topBarLeading) }
            }
            if isPhone && returningToTodo && session?.pdfReader == nil {
                ToolbarItem(placement: .topBarLeading) {
                    Button(action: backToTodo) { Image(systemName: "chevron.backward") }
                        .accessibilityLabel("Back to Todo")
                }
                if #available(iOS 26.0, *) { ToolbarSpacer(.fixed, placement: .topBarLeading) }
            }
            if !isPhone {
                if tabletShowsSidebarButton {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            if columnVisibility == .detailOnly {
                                withAnimation { columnVisibility = .all }
                            } else {
                                columnVisibility = .detailOnly
                                DispatchQueue.main.async { withAnimation { columnVisibility = .all } }
                            }
                        } label: { Image(systemName: "sidebar.left") }
                        .accessibilityLabel("Toggle Sidebar")
                    }
                    if #available(iOS 26.0, *) { ToolbarSpacer(.fixed, placement: .topBarLeading) }
                }
                if let back = tabletBackAction {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(action: back) { Image(systemName: "chevron.backward") }
                            .accessibilityLabel(fileBackLabel)
                    }
                    if #available(iOS 26.0, *) { ToolbarSpacer(.fixed, placement: .topBarLeading) }
                }
                // A study, Statistics and Cards have their own bar, led by back.
                if !(selected == "review" && reviewHidesBreadcrumb) {
                    ToolbarItem(placement: .topBarLeading) { tabletBreadcrumb }
                }
            }
            // While recording, the stop button follows you around the app.
            if let recorder = store.lecture, showsLectureControl, !lectureJoinsNoteMenu, !lectureJoinsNoteTools {
                ToolbarItem(placement: .topBarTrailing) { LectureControl(recorder: recorder, moduleId: module?.id) }
                if #available(iOS 26.0, *) { ToolbarSpacer(.fixed, placement: .topBarTrailing) }
            }
            if selected == "questions" {
                if !isPhone, session?.pdfReader == nil, let chrome = session?.worksheetChrome {
                    if session?.worksheetAnswerFocused == true, session?.worksheetDrawing.request == nil {
                        ToolbarItemGroup(placement: .topBarLeading) {
                            Button { session?.exec(.undo) } label: { Image(systemName: "arrow.uturn.backward") }.disabled(session?.state.canUndo != true).accessibilityLabel("Undo")
                            Button { session?.exec(.redo) } label: { Image(systemName: "arrow.uturn.forward") }.disabled(session?.state.canRedo != true).accessibilityLabel("Redo")
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        HStack(spacing: 8) {
                            Button { session?.worksheetQuestion(chrome.index - 1) } label: { Image(systemName: "chevron.left") }
                                .disabled(chrome.index <= 0).accessibilityLabel("Previous question")
                            if chrome.count <= 3 && detailWidth >= 650 {
                                ForEach(0..<chrome.count, id: \.self) { index in
                                    Button { session?.worksheetQuestion(index) } label: {
                                        fittedText(chrome.label(index), width: questionLabelWidth(chrome, index: index))
                                            .font(.subheadline.weight(.medium)).padding(.horizontal, 6).frame(minWidth: 30, minHeight: 30)
                                            .foregroundStyle(index == chrome.index ? DrawingStyle.onAccent : Color.primary)
                                            .background(index == chrome.index ? DrawingStyle.accent : .clear, in: selectionShape(compactRadius: 8))
                                    }.buttonStyle(.plain).accessibilityLabel("Question \(chrome.label(index))")
                                }
                            } else {
                                Menu {
                                    ForEach(0..<chrome.count, id: \.self) { index in
                                        Button("Question \(chrome.label(index))") { session?.worksheetQuestion(index) }
                                    }
                                } label: {
                                    questionMenuLabel(chrome, tablet: true)
                                }
                                .accessibilityLabel("Question \(chrome.label(chrome.index)), \(chrome.index + 1) of \(chrome.count)")
                            }
                            Button { session?.worksheetQuestion(chrome.index + 1) } label: { Image(systemName: "chevron.right") }
                                .disabled(chrome.index + 1 >= chrome.count).accessibilityLabel("Next question")
                            if chrome.status == "Save failed" {
                                Button { session?.worksheetAction("worksheet-retry") } label: { Image(systemName: "exclamationmark.triangle") }.accessibilityLabel("Save failed. Retry")
                            }
                        }.padding(.horizontal, 6).fixedSize()
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        HStack(spacing: 4) {
                            if chrome.finished != true {
                                Button("Finish") { session?.worksheetAction("worksheet-finish") }
                                    .buttonStyle(.plain).font(.subheadline.weight(.semibold)).foregroundStyle(DrawingStyle.onAccent)
                                    .padding(.horizontal, 14).frame(height: 34)
                                    .background(DrawingStyle.accent, in: Capsule())
                            }
                            worksheetScore(chrome)
                            worksheetOpenBesideButton()
                        }.fixedSize()
                    }

                }
            }
            // Compact Home already has a centered navigation title.
            if isPhone && !usesCompactReviewToolbar && (selected != "home" || phoneSplitLayout)
                && (selected != "questions" || session?.worksheetChrome == nil) {
                ToolbarItem(placement: session?.pdfReader == nil ? .topBarLeading : .principal) {
                    if module != nil || selected == "questions", let reader = session?.pdfReader {
                        Text(reader.title).lineLimit(1).truncationMode(.middle)
                            .accessibilityIdentifier("module.title")
                    } else if module != nil || ["files", "review", "questions", "todo"].contains(selected ?? "") {
                        phoneBreadcrumb
                    } else {
                        Text(sectionTitle)
                            .lineLimit(1).truncationMode(.tail)
                            .accessibilityIdentifier("module.title")
                    }
                }
            }
        }
        .rootViewBoundary()
        .toolbar {
            if isPhone && canToggleSidebar && columnVisibility == .detailOnly && (selected != "review" || horizontalSizeClass != .compact) {
                ToolbarItem(placement: .topBarLeading) {
                    Button { withAnimation { columnVisibility = .all } } label: { Image(systemName: "sidebar.left") }
                        .accessibilityLabel("Show Sidebar")
                }
            }
            if libraryPdf, let viewer = librarySession {
                tabletPaneToolbar(viewer)
            } else if !isPhone, selected == "files", previewFile != nil, !immersive, !previewFullScreen || librarySession?.presentation != nil {
                // As for a PDF: the preview's own buttons sit in the bar, not in a row above it.
                if #available(iOS 26.0, *) {
                    ToolbarItem(placement: .primaryAction) { previewControls }.sharedBackgroundVisibility(.hidden)
                } else {
                    ToolbarItem(placement: .primaryAction) { previewControls }
                }
            }
            if let session, module != nil || selected == "questions",
               !session.questionsOpen || session.questionsModuleId != nil || session.pdfReader != nil
                   || (isPhone && selected == "questions" && session.worksheetChrome != nil),
               session.worksheetDrawing.request == nil {
                // The open PDF's tools sit in their own glass group, above the pane.
                if isPhone, let reader = session.pdfReader {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(action: leaveFile) {
                            Label(returningToTodo ? "Todo" : returnToFiles ? "Files" : selected == "questions" ? "Questions" : "Note", systemImage: returningToTodo || returnToFiles ? "chevron.backward" : "xmark")
                        }
                        .labelStyle(.titleAndIcon)
                        .accessibilityLabel(fileBackLabel)
                    }
                    if reader.supportsReaderTools {
                        ToolbarItem(placement: .topBarTrailing) {
                            PdfPageButton(session: session, reader: reader)
                                .font(.subheadline)
                                .fixedSize()
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            compactPdfActions(session, reader: reader)
                        } label: { Label(reader.supportsReaderTools ? "PDF actions" : "File actions", systemImage: "ellipsis.circle") }
                    }
                } else if primaryFileContent, let reader = session.pdfReader {
                    ToolbarItem(placement: .primaryAction) {
                        TabletPdfTools(session: session, reader: reader, inkAnchor: $inkAnchor, maximumWidth: tabletPdfToolsWidth,
                                       measuredWidth: { pdfToolsContentWidth = $0 }, addPdf: { beginPdfImport(reader.moduleId) },
                                       addTodo: { capturePdfTodo(reader) })
                    }

                }

                if !isPhone && !primaryFileContent && session.worksheetChrome == nil {
                    tabletPaneToolbar(session)
                } else if isPhone && session.pdfReader == nil {
                    if selected == "questions", let chrome = session.worksheetChrome {
                        // Worksheet: the same native controls as iPad, so the web header stays hidden.
                        ToolbarItem(placement: .topBarLeading) {
                            Button { session.worksheetAction() } label: { Image(systemName: "chevron.left") }
                                .accessibilityLabel("Back to questions")
                        }
                        ToolbarItem(placement: .principal) {
                            Menu {
                                ForEach(0..<chrome.count, id: \.self) { index in
                                    Button("Question \(chrome.label(index))") { session.worksheetQuestion(index) }
                                }
                            } label: {
                                questionMenuLabel(chrome, tablet: false)
                            }
                            .accessibilityLabel("Question \(chrome.label(chrome.index)), \(chrome.index + 1) of \(chrome.count)")
                        }
                        if session.worksheetAnswerFocused, session.worksheetDrawing.request == nil {
                            ToolbarItemGroup(placement: .topBarTrailing) {
                                Button { session.exec(.undo) } label: { Image(systemName: "arrow.uturn.backward") }.disabled(!session.state.canUndo).keyboardShortcut("z")
                                    .accessibilityLabel("Undo")
                                Button { session.exec(.redo) } label: { Image(systemName: "arrow.uturn.forward") }.disabled(!session.state.canRedo).keyboardShortcut("z", modifiers: [.command, .shift])
                                    .accessibilityLabel("Redo")
                            }
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            HStack(spacing: 4) {
                                if chrome.status == "Save failed" {
                                    Button { session.worksheetAction("worksheet-retry") } label: { Image(systemName: "exclamationmark.triangle") }
                                        .accessibilityLabel("Save failed. Retry")
                                } else if chrome.finished != true {
                                    Button("Finish") { session.worksheetAction("worksheet-finish") }
                                        .font(.subheadline.weight(.semibold))
                                }
                                worksheetScore(chrome)
                                worksheetOpenBesideButton()
                            }.fixedSize()
                        }
                    } else if selected == "questions" {
                        ToolbarItem(placement: .topBarTrailing) { phoneFilesToggle(session) }
                    } else {
                        // One menu beside the breadcrumb instead of a row the system folds into its own "…".
                        ToolbarItem(placement: .topBarTrailing) {
                            // One item, or the system folds the pair into its own "…".
                            HStack(spacing: 16) {
                                if let recorder = store.lecture, showsLectureControl {
                                    LectureControl(recorder: recorder, moduleId: module?.id)
                                }
                                Menu { phoneNoteMenu(session) } label: { Image(systemName: "ellipsis") }
                                    .accessibilityLabel("Note actions")
                                    .accessibilityValue(session.saveStatus)
                            }.fixedSize().padding(.horizontal, showsLectureControl ? 8 : 0)
                        }
                    }
                }
            }
        }
        .rootViewBoundary()
    }

    @ViewBuilder private func worksheetScore(_ chrome: WorksheetChrome) -> some View {
        if let score = chrome.score, !score.isEmpty {
            Text(score).font(.subheadline.weight(.semibold)).monospacedDigit().padding(.leading, 10)
                .accessibilityIdentifier("worksheet.score")
        }
    }

    private func worksheetOpenBesideButton() -> some View {
        Button { session?.worksheetAction("worksheet-open-beside") } label: {
            Image(systemName: "sidebar.right")
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(isPhone ? "Open beside" : "Show or hide files")
    }

    @ToolbarContentBuilder private func tabletPaneToolbar(_ session: WebSession) -> some ToolbarContent {
        // One stable item prevents native glass groups from morphing when a PDF opens.
        if #available(iOS 26.0, *) {
            ToolbarItem(placement: session.pdfReader != nil ? .primaryAction : .topBarTrailing) { tabletTrailingControls(session).id(trailingRelayout) }
                .sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: session.pdfReader != nil ? .primaryAction : .topBarTrailing) { tabletTrailingControls(session).id(trailingRelayout) }
        }
    }

    private var previewControls: some View {
        TabletPreviewControls(session: librarySession, expanded: previewFullScreen,
                              openFullScreen: { previewExpanded = true }, close: closeLibraryPreview)
            .disabled(shownBusy)
            // The bar doesn't follow a group that grows, so rebuild it when the controls arrive.
            .id(librarySession?.presentation != nil)
    }

    private func tabletTrailingControls(_ session: WebSession) -> some View {
        let preview = libraryPdf ? LibraryPdfActions(expanded: previewExpanded, toggle: { previewExpanded.toggle() },
                                                   close: closeLibraryPreview, open: switchLibraryPreview) : nil
        return TabletTrailingControls(session: session, busy: shownBusy,
            noteTools: AnyView(Group {
                if session.questionsOpen { TabletQuestionTools(session: session) }
                else { tabletNoteTools(session) }
            }),
            pdfTools: AnyView(Group {
                if let reader = session.pdfReader {
                    TabletPdfTools(session: session, reader: reader, inkAnchor: $inkAnchor, maximumWidth: tabletPdfToolsWidth, measuredWidth: { pdfToolsContentWidth = $0 },
                                   addPdf: { beginPdfImport(reader.moduleId) }, library: preview, addTodo: { capturePdfTodo(reader) })
                    .padding(.horizontal, 4)
                    .disabled(preview != nil && (shownBusy || !previewLoaded))
                }
            }), openFullScreen: preview == nil || previewExpanded ? nil : preview?.toggle,
            fullScreenDisabled: shownBusy || !previewLoaded,
            closePreview: previewExpanded ? nil : preview?.close, showsFilesToggle: preview == nil || !previewExpanded)
    }

    private func tabletNoteTools(_ session: WebSession) -> some View {
        TabletNoteTools(session: session,
                        showingContents: $showingContents,
                        actions: AnyView(noteActions(session)),
                        contents: AnyView(ContentsPopover(session: session, moduleName: module?.name ?? "Note", showBlocks: module.flatMap { moduleNavigation.blocks[$0.id] } ?? defaultBlocks) { showingContents = false }),
                        hasPdf: session.pdfReader != nil,
                        lecture: store.lecture.flatMap { recorder in
                            showsLectureControl && lectureJoinsNoteTools
                                ? AnyView(LectureControl(recorder: recorder, moduleId: module?.id, inGroup: true)) : nil
                        })
    }

    /// UIKit moves the sidebar column without SwiftUI geometry always noticing, so trust either signal that says hidden.
    /// Questions scroll under the glass bar, except beside a PDF: the pane starts below the bar,
    /// so the list does too and no column edge shows behind the buttons.
    private var questionsUnderBar: Bool {
        !isPhone && selected == "questions" && session?.pdfReader == nil && !(session?.filesOpen == true && session?.worksheetChrome == nil)
    }
    private var tabletShowsSidebarButton: Bool {
        // The iPad sidebar lies over the page, so the button stays put and the
        // bar doesn't shift when it opens.
        canToggleSidebar && !previewFullScreen && (!isPhone || columnVisibility == .detailOnly || !sidebarOnScreen)
    }
    /// A full-screen Files preview shows only a back button, its name and a PDF's tools.
    private var shownBusy: Bool { busy && !previewSwitching }
    private var previewFullScreen: Bool {
        !isPhone && selected == "files" && previewFile != nil && previewExpanded && !immersive
    }
    private var returnToFiles: Bool { primaryLibraryDocumentId != nil && primaryFileContent }
    private var fileBackLabel: String {
        returningToTodo ? "Back to Todo" : previewFullScreen ? "Exit full screen" : returnToFiles ? "Back to files" : selected == "questions" ? "Back to questions" : "Back to note"
    }
    private func leaveFile() {
        if returningToTodo { backToTodo() }
        else if returnToFiles { navigate("files") }
        else { session?.pdfCommand(.backToNote) }
    }
    private var tabletBackAction: (() -> Void)? {
        if returningToTodo { return backToTodo }
        if previewFullScreen { return { previewExpanded = false } }
        if selected == "files" { return nil }
        if primaryFileContent, let reader = session?.pdfReader,
           returnToFiles || selected == "questions" || !reader.fullscreen || !reader.supportsReaderTools {
            return leaveFile
        }
        guard selected == "questions" else { return nil }
        if session?.worksheetChrome != nil { return { session?.worksheetAction() } }
        return nil
    }
    private func questionLabelWidth(_ chrome: WorksheetChrome, index: Int) -> CGFloat {
        min(TabletBreadcrumb.textWidth(chrome.label(index)), detailWidth * 0.3 / CGFloat(max(1, chrome.count)))
    }

    private func questionMenuWidth(_ chrome: WorksheetChrome) -> CGFloat {
        let label = "\(chrome.label(chrome.index)) (\(chrome.index + 1)/\(chrome.count))"
        return min(TabletBreadcrumb.textWidth(label) + 6, max(100, detailWidth * 0.2))
    }

    private func questionMenuLabel(_ chrome: WorksheetChrome, tablet: Bool) -> some View {
        HStack(spacing: 4) {
            Text(chrome.label(chrome.index)).lineLimit(1)
            Text("(\(chrome.index + 1)/\(chrome.count))").fixedSize()
        }
        .font(.subheadline.weight(.medium))
        .frame(width: tablet ? questionMenuWidth(chrome) : nil)
    }

    @ViewBuilder private var tabletBreadcrumb: some View {
        if previewFullScreen, let previewFile {
            TabletWorksheetTitle(title: previewFile.displayName, maximumWidth: max(100, detailWidth - 160 - (libraryPdf ? pdfToolsContentWidth : presentationToolsWidth)))
        } else if selected == "questions", !primaryFileContent, let worksheet = session?.worksheetChrome {
            let leading: CGFloat = tabletShowsSidebarButton ? 130 : 80
            let history: CGFloat = session?.worksheetAnswerFocused == true && session?.worksheetDrawing.request == nil ? 88 : 0
            let navigation: CGFloat = worksheet.count <= 3 && detailWidth >= 650
                ? (0..<worksheet.count).reduce(CGFloat(92)) { width, index in
                    width + max(30, questionLabelWidth(worksheet, index: index) + 12) + 8
                }
                : 92 + questionMenuWidth(worksheet)
            let finishAndOpenBeside: CGFloat = (worksheet.finished == true && worksheet.score?.isEmpty != false ? 60 : 140) + (worksheet.status == "Save failed" ? 40 : 0)
            TabletWorksheetTitle(title: worksheet.title ?? "Worksheet",
                                 maximumWidth: max(100, detailWidth - leading - history - navigation - finishAndOpenBeside))
        } else {
            TabletBreadcrumb(modules: store.modules, scope: sectionScope, section: currentSection,
                             item: breadcrumbItem,
                             questionsEnabled: session != nil,
                             maximumWidth: tabletBreadcrumbWidth, wrapsTitles: !libraryPdf && session?.pdfReader == nil,
                             changeScope: changeSectionScope, changeSection: selectSection,
                             showWholeNote: showWholeNoteFromBreadcrumb)
                .disabled(shownBusy)
        }
    }
    /// Room the trailing bar item needs, so the breadcrumb truncates instead of evicting it.
    private var phoneBarTrailingWidth: CGFloat {
        if selected == "review" { return 230 }
        if selected == "todo" { return 80 }
        // Notes, Files and Questions each have one trailing action.
        guard showsLectureControl else { return 165 }
        return store.lecture?.active == nil ? 195 : 255
    }
    private var showsLectureControl: Bool {
        store.lecture?.active != nil || lectureRecording && module != nil && session?.questionsOpen != true
            && !(isPhone && session?.pdfReader != nil)
    }
    /// The iPhone note bar's own trailing item, which then holds the lecture button.
    private var lectureJoinsNoteMenu: Bool {
        isPhone && session.map { $0.pdfReader == nil } == true && selected != "questions" && module != nil
            && session?.worksheetDrawing.request == nil
    }
    /// The same for iPad, whose note bar is one group of note tools.
    private var lectureJoinsNoteTools: Bool {
        !isPhone && module != nil && !libraryPdf && !primaryFileContent && session.map {
            !$0.questionsOpen && $0.worksheetChrome == nil && $0.worksheetDrawing.request == nil
        } == true
    }
    private var showWholeNoteFromBreadcrumb: (() -> Void)? {
        guard currentSection == "notes", let session, session.state.focusedSectionId != nil else { return nil }
        return { session.exec(.showDocument) }
    }
    private var phoneBreadcrumb: some View {
        TabletBreadcrumb(modules: store.modules, scope: sectionScope, section: currentSection,
                         item: breadcrumbItem,
                         questionsEnabled: session != nil,
                         maximumWidth: max(120, detailWidth - phoneBarTrailingWidth),
                         changeScope: changeSectionScope, changeSection: selectSection, compact: true,
                         showWholeNote: showWholeNoteFromBreadcrumb)
            .disabled(busy)
    }
    private var usesCompactReviewToolbar: Bool {
        isPhone && horizontalSizeClass == .compact && selected == "review"
    }
    private func compactReviewBreadcrumb(_ width: CGFloat) -> some View {
        TabletBreadcrumb(modules: store.modules, scope: sectionScope, section: "review",
                         item: nil, questionsEnabled: session != nil, maximumWidth: width,
                         changeScope: changeSectionScope, changeSection: selectSection,
                         compact: true)
            .disabled(busy)
    }
    private var sectionNavigation: some View {
        HStack {
            Menu {
                Picker("Module section", selection: Binding(get: { currentSection }, set: { selectSection($0) })) {
                    Text("Notes").tag("notes")
                    Text("Files").tag("files")
                    if session != nil { Text("Questions").tag("questions") }
                    Text("Review").tag("review")
                    Text("Todo").tag("todo")
                }
            } label: {
                Label(currentSection.capitalized, systemImage: "chevron.down")
            }
            .accessibilityLabel("Select module section")
            Spacer()
            if module == nil {
                Menu {
                    Picker("Module", selection: Binding(get: { sectionScope ?? "" }, set: { changeSectionScope($0.isEmpty ? nil : $0) })) {
                        Text("All modules").tag("")
                        ForEach(store.modules) { Text($0.name).tag($0.id) }
                    }
                } label: {
                    Label(store.modules.first { $0.id == sectionScope }?.name ?? "All modules", systemImage: "line.3.horizontal.decrease")
                        .lineLimit(1)
                }
                .accessibilityLabel("Module scope")
            }
        }
        .font(.subheadline)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(.bar)
        .disabled(busy)
    }
    private func selectSection(_ section: String) {
        guard !busy else { return }
        let scope = sectionScope
        switch section {
        case "notes":
            if let showWholeNoteFromBreadcrumb { showWholeNoteFromBreadcrumb(); return }
            if let id = scope ?? store.recentModules.first?.id ?? store.modules.first?.id { navigate(id) }
            else { navigate("home") }
        case "questions": navigate("questions", questionScope: scope)
        case "files": filesModuleFilter = scope; navigate("files")
        case "review": reviewModule = scope; navigate("review")
        case "todo": todoScope = scope; navigate("todo")
        default: break
        }
    }
    private func changeSectionScope(_ scope: String?) {
        guard !busy else { return }
        if (module != nil || selected == "questions"), primaryFileContent {
            filesModuleFilter = scope
            navigate("files")
            return
        }
        switch selected {
        case "questions": navigate("questions", questionScope: scope)
        case "files": filesModuleFilter = scope
        case "review": reviewModule = scope
        case "todo": todoScope = scope
        default:
            if let scope { navigate(scope) } else { navigate("home") }
        }
    }
    private func closeFind() {
        guard showingFind else { return }
        showingFind = false
        find = ""
        if session?.ready == true { session?.exec(.find, ["text": ""]) }
    }
    private func synchronizeQuestions() {
        guard !busy, let session, session.ready, module != nil || selected == "questions" else { return }
        if session.questionsOpen {
            questionsModule = session.questionsModuleId
            selected = "questions"
            showingFind = false
            showingContents = false
        } else if selected == "questions" {
            let scope = questionsModule
            selected = scope.flatMap { id in store.modules.contains { $0.id == id } ? id : nil } ?? "home"
        }
    }

    private func manualSync() async {
        guard let sync = store.sync, sync.account != nil else { return }
        do { try await session?.flush(); try await sync.syncNow(); await store.refresh() }
        catch { store.error = error.localizedDescription }
    }

    @ViewBuilder private func compactPdfActions(_ session: WebSession, reader: PdfReaderState) -> some View {
        Section("Document") {
            PdfFileMenu(session: session, reader: reader, addPdf: { beginPdfImport(reader.moduleId) },
                        addTodo: { capturePdfTodo(reader) }).actions
        }
        if reader.supportsReaderTools {
            Section("Tools") {
                Button { session.pdfCommand(.toggleSelect) } label: {
                    Label("Quote region", image: "Pdf-square-dashed-mouse-pointer")
                }.disabled(!reader.canSelect && !reader.selecting)
                PdfQuestionCropToggle(session: session, reader: reader)
                Button { session.pdfCommand(.toggleAnnotate) } label: {
                    Label("Annotate area", image: "Pdf-highlighter")
                }.disabled(!reader.canAnnotate && !reader.annotating)
            }
            PdfViewMenu(session: session, reader: reader).actions
        }
        // With a file open, the menu is only about that file; "× Note" leads back to the note.
        if reader.activeId == nil {
            Menu {
                Button { session.exec(.undo) } label: { Label("Undo", systemImage: "arrow.uturn.backward") }.disabled(!session.state.canUndo)
                Button { session.exec(.redo) } label: { Label("Redo", systemImage: "arrow.uturn.forward") }.disabled(!session.state.canRedo)
                noteActions(session, includePdf: false)
            } label: { Label("Note actions", systemImage: "square.and.pencil") }
            Button { session.toggleFiles() } label: { Label("Files", systemImage: "sidebar.right") }
                .accessibilityLabel(session.filesOpen ? "Hide files" : "Show files")
                .disabled(busy || !session.ready)
        }
    }

    private func phoneFilesToggle(_ session: WebSession) -> some View {
        Button { session.toggleFiles() } label: { Label("Files", systemImage: "sidebar.right") }
            .accessibilityLabel(session.filesOpen ? "Hide files" : "Show files")
            .accessibilityValue(session.filesOpen ? "Open" : "Closed")
            .keyboardShortcut("d", modifiers: [.command, .shift])
            .disabled(busy || !session.ready)
    }

    /// iPhone note menu: edit history, capture and navigation, then the PDF pane.
    @ViewBuilder private func phoneNoteMenu(_ session: WebSession) -> some View {
        Section {
            Button { session.exec(.undo) } label: { Label("Undo", systemImage: "arrow.uturn.backward") }
                .disabled(!session.state.canUndo).menuActionDismissBehavior(.disabled)
            Button { session.exec(.redo) } label: { Label("Redo", systemImage: "arrow.uturn.forward") }
                .disabled(!session.state.canRedo).menuActionDismissBehavior(.disabled)
        }
        Section {
            addNoteTodoButton(session)
            Button { showingContents = true } label: { Label("Contents", systemImage: "list.bullet.indent") }
            Button { showingFind = true; findFocused = true } label: { Label("Find in note", systemImage: "magnifyingglass") }
        }
        if session.state.inTable || prototypeDrawingAvailable {
            Section {
                if session.state.inTable {
                    Menu { TableEditingActions(session: session) } label: { Label("Table actions", systemImage: "tablecells") }
                        .disabled(!session.state.editable)
                }
                if prototypeDrawingAvailable {
                    Button { newDrawing(importPrototype: true) } label: { Label("Import scratchpad", systemImage: "square.and.arrow.down") }
                        .disabled(busy || !session.state.editable)
                }
            }
        }
        Section {
            Button { session.toggleFiles() } label: { Label(session.filesOpen ? "Hide files" : "Show files", systemImage: "sidebar.right") }
                .disabled(busy || !session.ready)
        }
        if !session.saveStatus.isEmpty { Section { Text(session.saveStatus) } }
    }

    @ViewBuilder private func noteActions(_ session: WebSession, includePdf: Bool = true) -> some View {
        addNoteTodoButton(session)
        if session.state.inTable {
            Menu {
                TableEditingActions(session: session)
            } label: { Label("Table actions", systemImage: "tablecells") }
            .disabled(!session.state.editable)
        }
        Button { newDrawing() } label: { Label("Insert drawing", systemImage: "pencil.tip.crop.circle") }
            .disabled(busy || !session.state.editable)
        if prototypeDrawingAvailable {
            Button { newDrawing(importPrototype: true) } label: { Label("Import scratchpad", systemImage: "square.and.arrow.down") }
                .disabled(busy || !session.state.editable)
        }
        PhotosPicker(selection: $image, matching: .images) { Label("Insert photo", systemImage: "photo.badge.plus") }.disabled(busy || !session.state.editable)
        if includePdf {
            Button { if let id = module?.id { beginPdfImport(id) } } label: { Label("Add files", systemImage: "doc.badge.plus") }.disabled(busy || !session.ready)
        }
        Button { showingFind = true; findFocused = true } label: { Label("Find in note", systemImage: "magnifyingglass") }.keyboardShortcut("f")
        Button { reviewModule = selected; navigate("review") } label: { Label("Review", systemImage: "rectangle.stack") }
        if !session.saveStatus.isEmpty { Text(session.saveStatus) }
    }

    // Phone rows commit navigation only after the shared save/open barrier succeeds.
    // iPad keeps its existing selection-driven NavigationLinks.
    @ViewBuilder private func destinationLink<Content: View>(_ destination: String, @ViewBuilder label: () -> Content) -> some View {
        if isPhone {
            Button { selectSidebarDestination(destination) } label: { label() }
                .foregroundStyle(.primary)
        } else {
            NavigationLink(value: destination, label: label)
        }
    }

    private func newDrawing(importPrototype: Bool = false) {
        guard let target = module, let session else { return }
        let imageId = UUID().uuidString
        Task {
            do {
                guard try await session.execute(.beginDrawing, ["imageId": imageId]) as? Bool == true else { throw CocoaError(.fileWriteUnknown) }
                try await session.flush()
                guard selected == target.id else { return }
                session.web.endEditing(true)
                drawingRequest = DrawingRequest(module: target, imageId: imageId, sourceId: nil, importPrototype: importPrototype, isNew: true)
            } catch { store.error = error.localizedDescription }
        }
    }

    private func handleModuleRequest() {
        guard !busy, !showingPdfImporter, let session, let destination = session.requestedModule else { return }
        let reference = session.requestedModuleReference
        session.requestedModule = nil
        session.requestedModuleReference = nil
        // A request from a web surface that is no longer displayed must not
        // navigate away from Home or Review after an asynchronous source lookup.
        guard module != nil || selected == "questions" else { return }
        guard store.modules.contains(where: { $0.id == destination }) else {
            store.error = "This note is no longer available."
            return
        }
        if reference?.kind == .question || reference?.kind == .worksheet {
            navigate("questions", questionScope: destination, mentionReference: reference)
        } else {
            navigate(destination, mentionReference: reference)
        }
    }
    private func handlePdfImportRequest() {
        guard !busy, !showingPdfImporter, let destination = session?.requestedPdfImport else { return }
        session?.requestedPdfImport = nil
        guard module?.id == destination else { return }
        beginPdfImport(destination)
    }
    /// A nil module imports unassigned files; "" marks that while the picker is open.
    private func beginPdfImport(_ moduleId: String?) {
        guard !busy, moduleId.map({ id in store.modules.contains { $0.id == id } }) ?? true else { return }
        pdfImportModuleId = moduleId ?? ""
        showingPdfImporter = true
    }
    private func importSharedFiles(into moduleId: String?) {
        guard !busy else { return }
        let files = sharedFiles
        sharedFiles = []
        pdfImportModuleId = moduleId ?? ""
        importPdfs(.success(files), shared: true)
    }
    private func discardSharedFiles(_ files: [URL]) {
        for file in files { try? FileManager.default.removeItem(at: file) }
    }
    private func importPdfs(_ result: Result<[URL], Error>, shared: Bool = false) {
        let destination = pdfImportModuleId
        pdfImportModuleId = nil
        switch result {
        case .failure(let error):
            if let cancellation = error as? CocoaError, cancellation.code == .userCancelled { return }
            store.error = String(describing: error)
        case .success(let urls):
            guard !urls.isEmpty, let scope = destination, let client = store.client else { return }
            let destination = scope.isEmpty ? nil : scope
            busy = true
            Task {
                var failures: [String] = []
                var warnings: [String] = []
                var imported = false
                defer {
                    busy = false
                    if shared {
                        discardSharedFiles(urls)
                        // Show where the files went.
                        if imported {
                            filesModuleFilter = destination
                            if selected != "files" { navigate("files") }
                        }
                    }
                }
                for url in urls {
                    do {
                        guard url.isFileURL else { throw URLError(.badURL) }
                        let scoped = url.startAccessingSecurityScopedResource()
                        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                        let outcome = try await DocumentImport.store(url, in: destination, client: client, session: session)
                        if !outcome.warnings.isEmpty { warnings.append("\(url.lastPathComponent): \(outcome.warnings.joined(separator: " "))") }
                        imported = true
                    } catch {
                        // Conversion errors are written for people; core errors keep their full text.
                        let message = (error as? DocumentImport.ImportError)?.message ?? String(describing: error)
                        failures.append("\(url.lastPathComponent): \(message)")
                    }
                }
                if imported, let destination, let session, session.ready {
                    do { _ = try await session.callEditor(.refreshDocuments, ["moduleId": destination], parameters: ["moduleId"]) }
                    catch { failures.append("Files were imported, but the files list could not be refreshed: \(error)") }
                }
                await store.refresh()
                if imported { NotificationCenter.default.post(name: .coreDidWrite, object: nil) }
                if !failures.isEmpty {
                    let converted = warnings.isEmpty ? [] : ["Some presentation content could not be converted:"] + warnings
                    store.error = (failures + converted).joined(separator: "\n")
                } else if !warnings.isEmpty { importWarning = warnings.joined(separator: "\n") }
            }
        }
    }
    private func updateKeyboard(_ notification: Notification, hiding: Bool = false) {
        guard let window = session?.web.window,
              let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let localFrame = window.convert(frame, from: window.screen.coordinateSpace)
        let duration = notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
        let curve = notification.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? Int ?? 0
        let animation: Animation = switch curve {
        case 1: .easeIn(duration: duration)
        case 2: .easeOut(duration: duration)
        case 3: .linear(duration: duration)
        default: .timingCurve(0.42, 0, 0.58, 1, duration: duration)
        }
        if !hiding { session?.hideEditorInputAssistant() }
        // One destination frame drives visibility and placement, including the
        // hardware shortcut strip, with a separate occlusion frame for floating keyboards.
        withAnimation(animation) {
            let docked = localFrame.minY < window.bounds.maxY
                && localFrame.maxY >= window.bounds.maxY && localFrame.width >= window.bounds.width * 0.9
            // Without the hardware assistant, its frame can be below the window.
            // Keep our row at the bottom while the editor is first responder.
            let hardware = localFrame.minY >= window.bounds.maxY && session?.editorFirstResponder != nil
            keyboardDocked = !hiding && (docked || hardware)
            keyboardFrame = hiding ? .null : localFrame
        }
    }
    func newModule() {
        rename = nil
        name = ""
        editingName = true
    }
    /// Folder rows are tagged by the List's ForEach too; only pages and modules navigate.
    private func isDestination(_ id: String) -> Bool {
        ["home", "review", "files", "questions", "todo"].contains(id) || store.modules.contains { $0.id == id }
    }
    @ViewBuilder private func folderRow(_ item: SidebarItem) -> some View {
        Button {
            var next = item
            next.collapsed.toggle()
            Task { await store.saveSidebar([next]) }
        } label: {
            Label {
                Text(item.name ?? "")
                    .lineLimit(isPhone ? 1 : nil)
                    .truncationMode(.middle)
                    .fixedSize(horizontal: false, vertical: !isPhone)
                    .padding(.trailing, 16)
            } icon: {
                Image(systemName: item.collapsed ? "folder" : "folder.fill")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .trailing) {
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    .rotationEffect(.degrees(item.collapsed ? 0 : 90))
            }
            .contentShape(Rectangle())
        }
        .foregroundStyle(.primary)
        .accessibilityValue(item.collapsed ? "Collapsed" : "Expanded")
        .selectionDisabled()
        .contextMenu {
            Button("Rename") { folder = item; folderName = item.name ?? ""; editingFolder = true }.tint(.gray)
            Button("Delete folder", role: .destructive) { deletingFolder = item }
        }
        .swipeActions {
            Button("Delete") { deletingFolder = item }.tint(.red)
            Button("Rename") { folder = item; folderName = item.name ?? ""; editingFolder = true }.tint(.gray)
        }
    }
    @ViewBuilder private func moduleRow(_ module: NoteModule, inFolder: Bool, showsSections: Bool = false) -> some View {
        Group {
            if showsSections {
                sidebarModuleWithDisclosure(module, inFolder: inFolder)
            } else {
                destinationLink(module.id) {
                    Text(module.name)
                        .lineLimit(isPhone ? 1 : nil)
                        .truncationMode(.middle)
                        .fixedSize(horizontal: false, vertical: !isPhone)
                        .badge(store.counts.first { $0.moduleId == module.id }?.count ?? 0)
                        .padding(.leading, inFolder ? 20 : 0)
                }
            }
        }
        .contextMenu { moduleActions(module) }
        // A destructive swipe removes the row before confirmation, losing its presenter.
        .swipeActions { Button("Delete") { deleting = module }.tint(.red); Button("Rename") { rename = module; name = module.name; editingName = true }.tint(.gray) }
        .alert("Delete module and its notes?", isPresented: Binding(get: { isPhone && deleting?.id == module.id }, set: { if !$0 && deleting?.id == module.id { deleting = nil } })) {
            Button("Delete", role: .destructive) { deleteModule(module) }
            Button("Cancel", role: .cancel) { deleting = nil }
        }
        .confirmationDialog("Delete module and its notes?", isPresented: Binding(get: { !isPhone && deleting?.id == module.id }, set: { if !$0 && deleting?.id == module.id { deleting = nil } })) {
            Button("Delete", role: .destructive) { deleteModule(module) }
        }
    }
    private func sidebarModuleWithDisclosure(_ module: NoteModule, inFolder: Bool) -> some View {
        let expanded = expandedSidebarModules.contains(module.id)
        let live = session?.sidebarSections(for: module.id)
        let selected = sidebarDestination == module.id && (!expanded || self.selected != module.id || live?.focusedKey == nil)
        let count = store.counts.first { $0.moduleId == module.id }?.count ?? 0
        let request = SidebarReadRequest(
            generation: session?.generation, ready: session?.ready == true,
            expanded: expanded, live: live != nil, revision: sidebarSectionRevisions[module.id, default: 0]
        )
        return SidebarModuleDisclosure(
            name: module.name, count: count, inFolder: inFolder, compact: isPhone,
            expanded: expanded, selected: selected,
            open: { navigate(module.id, sidebarTarget: .document) },
            toggle: {
                if expanded {
                    expandedSidebarModules.remove(module.id)
                    savedSidebarSections.removeValue(forKey: module.id)
                } else {
                    expandedSidebarModules.insert(module.id)
                }
            }
        )
        .task(id: request) {
            guard request.expanded, request.ready, !request.live, let session else { return }
            let result = (try? await session.readSidebarSections(module.id)) ?? .readFailure
            guard !Task.isCancelled, session.generation == request.generation,
                  sectionsEnabled(module.id), expandedSidebarModules.contains(module.id),
                  sidebarSectionRevisions[module.id, default: 0] == request.revision else { return }
            savedSidebarSections[module.id] = result
        }
    }

    private func sidebarSectionRows(_ module: NoteModule, inFolder: Bool) -> some View {
        let live = session?.sidebarSections(for: module.id)
        return SidebarSectionRows(
            module: module, snapshot: live ?? savedSidebarSections[module.id],
            focusedKey: selected == module.id ? live?.focusedKey : nil, inFolder: inFolder
        ) { target in
            navigate(module.id, sidebarTarget: .section(target))
        }
    }

    private func deleteModule(_ module: NoteModule) {
        Task {
            await store.perform {
                try await session?.flush()
                if selected == module.id { selected = "home" }
                if let client = store.client {
                    try await client.write("delete_module", ModuleArgs(moduleId: module.id))
                    NotificationCenter.default.post(name: .cardsDidChange, object: client)
                }
            }
            deleting = nil
        }
    }
    @ViewBuilder func moduleActions(_ module: NoteModule) -> some View {
        if sectionsEnabled(module.id) {
            Button("Add section", systemImage: "text.badge.plus") { navigate(module.id, sidebarTarget: .add) }
                .disabled(session?.ready != true)
        }
        Button("Rename") { rename = module; name = module.name; editingName = true }
        Button("Files", systemImage: "doc.text") { filesModuleFilter = module.id; navigate("files") }
        if session != nil {
            Button("Questions", systemImage: "questionmark.circle") { navigate("questions", questionScope: module.id) }
        }
        Button("Review", systemImage: "rectangle.stack") { reviewModule = module.id; navigate("review") }
        Button("Todo", systemImage: "checklist") { todoScope = module.id; navigate("todo") }
        Button("Add files", systemImage: "doc.badge.plus") { beginPdfImport(module.id) }
        let items = store.sidebarItems
        let folders = items.filter(\.isFolder)
        let current = items.first { $0.id == module.id }?.folder_id
        if !folders.isEmpty {
            Menu("Move to") {
                if current != nil {
                    Button("Top level", systemImage: "arrow.up.to.line") {
                        Task { await store.saveSidebar(SidebarLayout.move(items: items, module: module.id, into: nil)) }
                    }
                }
                ForEach(folders.filter { $0.id != current }) { folder in
                    Button(folder.name ?? "", systemImage: "folder") {
                        Task { await store.saveSidebar(SidebarLayout.move(items: items, module: module.id, into: folder.id)) }
                    }
                }
            }
        }
        Button("Delete", role: .destructive) { deleting = module }
    }
    private func setChapterNumbering(_ moduleId: String, _ enabled: Bool) async throws {
        guard let client = store.client else { throw URLError(.cannotConnectToHost) }
        try await session?.flush()
        do {
            try await client.write("set_module_numbering", NumberingArgs(moduleId: moduleId, enabled: enabled))
            store.modules = try await client.call("modules", Empty())
            _ = try await session?.callEditor(.refreshModules)
        } catch {
            // A write may have succeeded before a refresh failed; show persisted state on retry.
            do { store.modules = try await client.call("modules", Empty()) }
            catch { NSLog("Reloading modules after numbering failure: %@", String(describing: error)) }
            throw error
        }
    }
    func editReviewCard(_ moduleId: String, _ cardId: String) {
        guard !busy, let session else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await session.flush()
                // Queue the shared reveal before opening, so it waits for note restoration.
                _ = try await session.callEditor(.revealCard, ["moduleId": moduleId, "cardId": cardId], parameters: ["moduleId", "cardId"])
                try await session.open(moduleId)
                store.recordOpenedModule(moduleId)
                selected = moduleId
                if isPhone { phoneColumn = .detail }
            } catch { store.error = String(describing: error) }
        }
    }
    private func library(_ client: CoreClient) -> some View {
        let list = FilesView(client: client, directory: store.directory, modules: store.modules, moduleFilter: $filesModuleFilter,
                             busy: shownBusy, hidesCreate: previewFullScreen, open: openLibraryDocument, addFiles: beginPdfImport,
                             create: createLibraryDocument, createHandwriting: createLibraryHandwriting,
                             previewId: previewFile?.id,
                             previewChanged: { file in
            if let file {
                let changed = file.moduleId != previewFile?.moduleId || file.name != previewFile?.name
                previewFile = file
                if changed, let viewer = librarySession, viewer.ready {
                    Task {
                        do { _ = try await viewer.callEditor(.refreshDocuments, ["moduleId": file.moduleId], parameters: ["moduleId"]) }
                        catch { store.error = error.localizedDescription }
                    }
                }
            }
            else { discardLibraryPreview() }
        })
        return Group {
            if isPhone { list }
            else {
                LibrarySplit(expanded: previewExpanded || immersive, hasPreview: previewFile != nil, list: list) {
                    if let previewFile, let librarySession {
                        libraryPane(previewFile, librarySession)
                    }
                }
                .onChange(of: filesModuleFilter) { _, filter in
                    if let filter, let previewFile, previewFile.moduleId != filter { closeLibraryPreview() }
                }
            }
        }
    }

    private func switchLibraryPreview(_ id: String) {
        guard let client = store.client, let previous = previewFile?.id, previous != id else { return }
        Task {
            do {
                let files: [LibraryDocument] = try await client.call("list_documents", Empty())
                guard previewFile?.id == previous, let file = files.first(where: { $0.id == id }) else { return }
                openLibraryDocument(file)
            } catch { store.error = error.localizedDescription }
        }
    }

    private func libraryPane(_ file: LibraryDocument, _ viewer: WebSession) -> some View {
        GeometryReader { _ in
            VStack(spacing: 0) {
                WebSurface(session: viewer)
                    .opacity(previewLoaded ? 1 : 0)
                    .overlay {
                        if let error = viewer.error {
                            ContentUnavailableView("Can’t open file", systemImage: file.symbol, description: Text(error))
                        } else if !previewLoaded { ProgressView() }
                    }
            }
        }
        .clipped()
        .task(id: viewer.ready ? file.id : nil) {
            guard viewer.ready else { previewLoaded = false; return }
            do {
                _ = try await viewer.callEditor(.openDocument, ["documentId": file.id], parameters: ["documentId"])
                if !Task.isCancelled { viewer.web.isUserInteractionEnabled = true; previewLoaded = true }
                // Fade the old page's snapshot once the next file shows: a PDF says
                // so through its reader; other files get a moment to paint.
                if previewCover != nil {
                    for _ in 0..<14 where !(file.kind == "pdf" && viewer.pdfReader?.activeId == file.id && (viewer.pdfReader?.page ?? 0) > 0) {
                        try? await Task.sleep(for: .milliseconds(50))
                    }
                }
                if !Task.isCancelled { removePreviewCover() }
            } catch { if !Task.isCancelled { viewer.error = error.localizedDescription; removePreviewCover() } }
        }
    }

    private func removePreviewCover() {
        guard let cover = previewCover else { return }
        previewCover = nil
        UIView.animate(withDuration: 0.15, animations: { cover.alpha = 0 }) { _ in cover.removeFromSuperview() }
    }

    private func discardLibraryPreview() {
        previewCover?.removeFromSuperview()
        previewCover = nil
        inkAnchor = nil
        previewExpanded = false
        previewLoaded = false
        previewFile = nil
        librarySession?.dispose()
        librarySession = nil
    }

    // Freeze the outgoing editor through the last save and the synchronous
    // transition. A failed save leaves the same editor available for retry.
    private func flushLibraryPreview() async throws {
        guard previewLoaded, let viewer = librarySession else { return }
        viewer.web.isUserInteractionEnabled = false
        viewer.web.endEditing(true)
        do { try await viewer.flushForBackup() }
        catch { viewer.web.isUserInteractionEnabled = true; throw error }
    }

    private func closeLibraryPreview() {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await flushLibraryPreview()
                discardLibraryPreview()
            } catch { store.error = error.localizedDescription }
        }
    }

    private func openLibraryDocument(_ document: LibraryDocument) {
        guard !busy else { return }
        if document.kind == "handwriting" {
            standaloneLibraryDocument = document
            return
        }
        if !isPhone, let client = store.client {
            guard selected == "files", previewFile?.id != document.id else { return }
            busy = true
            let switching = librarySession != nil && previewLoaded
            previewSwitching = switching
            if switching, let web = librarySession?.web, let cover = web.snapshotView(afterScreenUpdates: false) {
                previewCover?.removeFromSuperview()
                cover.frame = web.bounds
                web.addSubview(cover)
                previewCover = cover
            }
            Task {
                defer { busy = false; previewSwitching = false }
                do {
                    try await flushLibraryPreview()
                    let viewer = librarySession ?? WebSession(client: client, directory: store.directory,
                        preferences: StandaloneDocumentReader.isolatedPreferences(from: store.preferences, library: true))
                    // Switching keeps the current file on screen until the next one opens.
                    viewer.libraryPreviewId = document.id
                    if !(switching && previewFile?.kind == "pdf" && document.kind == "pdf") { viewer.pdfReader = nil }
                    viewer.error = nil
                    librarySession = viewer
                    if !switching { previewLoaded = false }
                    previewFile = document
                } catch { store.error = error.localizedDescription; removePreviewCover() }
            }
            return
        }
        // An unassigned file opens on its own and stays unassigned.
        if document.moduleId.isEmpty {
            standaloneLibraryDocument = document
            return
        }
        guard let session, store.modules.contains(where: { $0.id == document.moduleId }) else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await session.flush()
                if session.ready {
                    try await revealLibraryDocument(document, in: session)
                } else {
                    session.onReady = { [weak session] in
                        guard let session else { return }
                        Task {
                            do { try await revealLibraryDocument(document, in: session) }
                            catch { store.error = error.localizedDescription }
                        }
                    }
                }
                store.recordOpenedModule(document.moduleId)
                selected = document.moduleId
                primaryLibraryDocumentId = document.id
                if isPhone { phoneColumn = .detail }
            } catch { store.error = error.localizedDescription }
        }
    }
    /// Like desktop, a new blank document opens as soon as it is stored.
    private func createLibraryDocument(_ kind: NewDocumentKind, in moduleId: String?) {
        guard !busy, let client = store.client, moduleId.map({ id in store.modules.contains { $0.id == id } }) ?? true else { return }
        busy = true
        Task {
            let document: LibraryDocument
            do { document = try await kind.create(in: moduleId, client: client) }
            catch {
                busy = false
                store.error = error.localizedDescription
                return
            }
            busy = false
            openLibraryDocument(document)
        }
    }
    private func createLibraryHandwriting(_ layout: HandwritingLayout, in moduleId: String?) {
        guard !busy, !isPhone, let client = store.client, moduleId.map({ id in store.modules.contains { $0.id == id } }) ?? true else { return }
        busy = true
        Task {
            defer { busy = false }
            do { standaloneLibraryDocument = try await layout.create(in: moduleId, client: client) }
            catch { store.error = error.localizedDescription }
        }
    }

    private func revealLibraryDocument(_ document: LibraryDocument, in session: WebSession) async throws {
        try await session.open(document.moduleId)
        _ = try await session.callEditor(.openDocument, ["documentId": document.id], parameters: ["documentId"])
    }
    func navigate(_ destination: String, questionScope: String? = nil, sidebarTarget: SidebarNoteDestination? = nil, transferringQuote: Bool = false, mentionReference: NoteMentionReference? = nil, todoRequest: UUID? = nil) {
        let fromTodo = todoRequest != nil
        guard !busy, todoRequest.map(canOpenTodoSource) ?? true,
              (sidebarTarget == nil && mentionReference == nil) || session?.ready == true else {
            if let todoRequest { todoSourceRequest.finish(todoRequest) }
            return
        }
        if !fromTodo {
            todoSourceRequest.cancel()
            busy = true
        }
        let generation = session?.generation
        func canContinue() -> Bool {
            guard let todoRequest else { return true }
            return canOpenTodoSource(todoRequest) && session?.generation == generation
        }
        Task {
            defer {
                if let todoRequest { todoSourceRequest.finish(todoRequest) }
                else { busy = false }
            }
            do {
                guard canContinue() else { return }
                let preview = destination == "files" ? nil : librarySession
                preview?.web.isUserInteractionEnabled = false
                preview?.web.endEditing(true)
                defer { if let preview, preview === librarySession { preview.web.isUserInteractionEnabled = true } }
                if previewLoaded { try await preview?.flushForBackup() }
                guard canContinue() else { return }
                if transferringQuote {
                    guard let preview, let session, session.ready, destination == previewFile?.moduleId,
                          store.modules.contains(where: { $0.id == destination }),
                          let payload = try await preview.callEditor(.exportPdfDraft, ["moduleId": destination],
                                                                     parameters: ["moduleId"]) as? String else {
                        throw CocoaError(.fileReadUnknown)
                    }
                    try await session.flush()
                    try await session.open(destination)
                    _ = try await session.callEditor(.importPdfDraft, ["moduleId": destination, "payload": payload],
                                                     parameters: ["moduleId", "payload"])
                    discardLibraryPreview()
                    store.recordOpenedModule(destination)
                    selected = destination
                    await store.refresh()
                    return
                }
                if preview != nil { discardLibraryPreview() }
                try await session?.worksheetDrawing.cancel()
                try await session?.flush()
                guard canContinue() else { return }
                if sidebarTarget != nil {
                    guard sectionsEnabled(destination), session?.ready == true, session?.generation == generation,
                          store.modules.contains(where: { $0.id == destination }) else { return }
                }
                if mentionReference != nil, session?.generation != generation { return }
                closeFind()
                showingContents = false
                if destination == "files", returnToFiles {
                    _ = try await session?.callEditor(.pdfCommand, ["command": PdfCommand.backToNote.rawValue], parameters: ["command"])
                }
                primaryLibraryDocumentId = nil
                if destination == "questions", let session {
                    if session.ready { try await session.openQuestions(questionScope, reference: mentionReference) }
                    else {
                        session.onReady = { [weak session] in
                            guard let session else { return }
                            Task {
                                do { try await session.openQuestions(questionScope) }
                                catch is CancellationError { return }
                                catch { store.error = String(describing: error) }
                            }
                        }
                    }
                    guard canContinue() else { return }
                    questionsModule = questionScope
                } else {
                    try await session?.closeQuestions()
                    guard canContinue() else { return }
                    // A deferred Questions open must not replace a newer destination.
                    session?.onReady = nil
                }
                if sidebarTarget != nil {
                    guard let session, session.ready, session.generation == generation else { return }
                    try await session.open(destination)
                } else if store.modules.contains(where: { $0.id == destination }), let session {
                    if session.ready { try await session.open(destination) }
                    else {
                        session.onReady = { [weak session] in
                            guard let session else { return }
                            Task {
                                do { try await session.open(destination) }
                                catch is CancellationError { return }
                                catch { store.error = String(describing: error) }
                            }
                        }
                    }
                }
                guard canContinue() else { return }
                let moduleExists = store.modules.contains { $0.id == destination }
                if sidebarTarget != nil {
                    guard moduleExists, sectionsEnabled(destination), session?.ready == true,
                          session?.generation == generation else { return }
                }
                var missingHeading = false
                if fromTodo, destination != "questions", let mentionReference, let session, session.generation == generation {
                    // Keep the list visible while the linked heading lays out in
                    // the attached editor.
                    let applied = try await session.navigateMention(destination, to: mentionReference)
                    guard canContinue() else { return }
                    missingHeading = !applied
                    await session.waitForNoteFrame()
                }
                guard canContinue() else { return }
                if missingHeading { store.error = "This reference is no longer available." }
                if moduleExists { store.recordOpenedModule(destination) }
                selected = destination
                returningToTodo = fromTodo
                if isPhone { phoneColumn = .detail }
                if let sidebarTarget, let session, session.generation == generation {
                    try await applySidebarDestination(sidebarTarget, to: destination, in: session)
                }
                if !fromTodo, destination != "questions", let mentionReference, let session, session.generation == generation {
                    let applied = try await session.navigateMention(destination, to: mentionReference)
                    if !applied { store.error = "This reference is no longer available." }
                }
                await store.refresh()
            } catch is CancellationError {
                return
            } catch {
                if canContinue() { store.error = String(describing: error) }
            }
        }
    }

    private func refreshTodos() async {
        guard let client = store.client else { return }
        await todos.refresh(client)
    }

    private func backToTodo() { navigate("todo") }

    private func canOpenTodoSource(_ request: UUID) -> Bool {
        todoListActive && !busy && todoSourceRequest.isCurrent(request)
    }

    private func failTodoSource(_ request: UUID, _ message: String) {
        if canOpenTodoSource(request) { store.error = message }
        todoSourceRequest.finish(request)
    }

    private func openTodoSource(_ item: TodoItem) {
        guard todoListActive, todoPdf == nil, !busy, let source = item.source, let client = store.client,
              let request = todoSourceRequest.begin(source.type) else { return }
        switch source.type {
        case .heading, .question:
            guard let owner = source.moduleId, store.modules.contains(where: { $0.id == owner }) else {
                failTodoSource(request, "The linked module is no longer available.")
                return
            }
            guard session?.ready == true else {
                failTodoSource(request, "The editor is loading. Try again.")
                return
            }
            if source.type == .heading, let id = source.headingId {
                navigate(owner, mentionReference: NoteMentionReference(kind: .heading, nodeId: id), todoRequest: request)
            } else if source.type == .question, let id = source.questionId {
                Task {
                    do {
                        struct QuestionIndex: Decodable, Sendable {
                            struct Question: Decodable, Sendable { let id: String }
                            let questions: [Question]
                        }
                        let index: QuestionIndex? = try await client.call("question_bank_index", ModuleArgs(moduleId: owner))
                        guard canOpenTodoSource(request) else {
                            todoSourceRequest.finish(request)
                            return
                        }
                        guard index?.questions.contains(where: { $0.id == id }) == true else {
                            failTodoSource(request, "This reference is no longer available.")
                            return
                        }
                        navigate("questions", questionScope: owner,
                                 mentionReference: NoteMentionReference(kind: .question, nodeId: id), todoRequest: request)
                    } catch { failTodoSource(request, error.localizedDescription) }
                }
            } else {
                failTodoSource(request, "This reference is no longer available.")
            }
        case .pdf:
            guard let id = source.documentId, let page = source.page else {
                failTodoSource(request, "The linked PDF page is no longer available.")
                return
            }
            Task {
                defer { todoSourceRequest.finish(request) }
                do {
                    let documents: [LibraryDocument] = try await client.call("list_documents", Empty())
                    guard canOpenTodoSource(request) else { return }
                    guard let document = documents.first(where: { $0.id == id && $0.kind == "pdf" }),
                          page > 0, document.pageCount.map({ page <= $0 }) ?? true else {
                        store.error = "The linked PDF page is no longer available."
                        return
                    }
                    todoPdf = TodoPdfDestination(document: document, page: page)
                } catch {
                    if canOpenTodoSource(request) { store.error = error.localizedDescription }
                }
            }
        }
    }

    private func addNoteTodoButton(_ session: WebSession) -> some View {
        Button("Add to Todo", systemImage: "checklist") { captureNoteTodo(session) }
            .disabled(busy || !session.ready)
    }

    private func captureNoteTodo(_ session: WebSession) {
        guard let module, session.ready, !busy, !session.questionsOpen else { return }
        Task {
            do {
                let capture = try await session.readTodoCapture(module)
                guard selected == module.id, self.session === session else { return }
                todoCapture = capture
            } catch { store.error = error.localizedDescription }
        }
    }

    private func capturePdfTodo(_ reader: PdfReaderState) {
        guard let id = reader.activeId, reader.supportsReaderTools, reader.page > 0 else { return }
        let module = reader.moduleId.isEmpty ? nil : reader.moduleId
        let source = TodoSource(type: .pdf, label: "\(reader.title), page \(reader.page)",
                                moduleId: module, documentId: id, page: reader.page)
        todoCapture = TodoCapture(moduleId: module, source: source)
    }

    private func applySidebarDestination(_ target: SidebarNoteDestination, to id: String, in session: WebSession) async throws {
        let generation = session.generation
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(2))
        // A sheet or compact split transition can leave the editor offscreen
        // even after the bridge opened the note. Commit while it can take focus.
        while clock.now < deadline {
            guard sectionsEnabled(id), scenePhase == .active, selected == id, self.session === session,
                  session.ready, session.generation == generation,
                  !isPhone || phoneColumn == .detail else { return }
            if session.web.window != nil && (!isPhone || phoneSplitLayout || !sidebarOnScreen) {
                switch try await session.navigateSidebar(id, to: target) {
                case .applied: break
                case .unavailable: store.error = "This section is no longer available."
                case .readOnly: store.error = "This note is read-only. A section could not be added."
                }
                return
            }
            try await Task.sleep(for: .milliseconds(20))
        }
        store.error = "The editor isn't ready."
    }
}

private struct TodoPdfDestination: Identifiable {
    let document: LibraryDocument
    let page: Int
    var id: String { document.id }
}

struct NoteMentionReference {
    enum Kind: String { case heading, image, question, worksheet }
    let kind: Kind
    let nodeId: String

    init(kind: Kind, nodeId: String) {
        self.kind = kind
        self.nodeId = nodeId
    }

    init?(_ payload: [String: Any]?) {
        guard let rawKind = payload?["kind"] as? String, let kind = Kind(rawValue: rawKind),
              let nodeId = payload?["nodeId"] as? String, !nodeId.isEmpty else { return nil }
        self.kind = kind
        self.nodeId = nodeId
    }

    var arguments: [String: Any] { ["kind": kind.rawValue, "nodeId": nodeId] }
}

private struct SidebarTrackingRequest: Equatable {
    let generation: UUID?
    let ready: Bool
    let enabled: Bool
}

private struct SidebarReadRequest: Equatable {
    let generation: UUID?
    let ready: Bool
    let expanded: Bool
    let live: Bool
    let revision: Int
}

/// The PDF's name; its menu switches files, returns to the list or adds one.
private struct LibraryPdfActions {
    let expanded: Bool
    let toggle: () -> Void
    let close: () -> Void
    let open: (String) -> Void
}

private struct PdfFileMenu: View {
    let session: WebSession
    let reader: PdfReaderState
    var iconOnly = false
    let addPdf: () -> Void
    var library: LibraryPdfActions? = nil
    var addTodo: (() -> Void)? = nil

    var body: some View {
        Menu {
            actions
        } label: {
            HStack(spacing: 6) {
                Image("Pdf-file-text")
                if !iconOnly {
                    Text(reader.title).lineLimit(1).truncationMode(.middle).frame(maxWidth: 180)
                }
                Image("Pdf-chevron-down").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 4)
            .frame(maxWidth: iconOnly ? nil : 220)
            .accessibilityHidden(true)
        }
        .accessibilityLabel(reader.supportsReaderTools ? "PDF file" : "Files")
        .accessibilityValue(reader.title)
    }
    @ViewBuilder var actions: some View {
            if let addTodo, reader.supportsReaderTools, reader.activeId != nil, reader.page > 0 {
                Button("Add to Todo", systemImage: "checklist", action: addTodo)
            }
            if library == nil && reader.fullscreen {
                Button { session.pdfCommand(.backToNote) } label: {
                    Label(session.questionsOpen ? "Back to questions" : "Back to note", systemImage: "chevron.backward")
                }
            }
            Section {
                ForEach(reader.files) { file in
                    Button {
                        if let library { library.open(file.id) }
                        else { session.pdfCommand(.openFile, file.id) }
                    } label: {
                        Label(file.name, systemImage: file.id == reader.activeId ? "checkmark" : "doc.text")
                    }
                }
            }
            if reader.activeId != nil {
                if iconOnly && !reader.supportsReaderTools {
                    if reader.fullscreen {
                        Button { session.pdfCommand(.openBeside) } label: { Label("Open beside", systemImage: "sidebar.right") }
                    } else {
                        Button { session.pdfCommand(.openFullscreen) } label: { Label("Open full screen", systemImage: "arrow.up.left.and.arrow.down.right") }
                    }
                }
                Button {
                    if let library { library.close() }
                    else { session.pdfCommand(.showFiles) }
                } label: { Label("All files", systemImage: "list.bullet") }
            }
            if !reader.moduleId.isEmpty { Button(action: addPdf) { Label("Add files", systemImage: "doc.badge.plus") } }
    }
}

/// "3 / 12"; tapping asks for a page to jump to.
private struct PdfPageButton: View {
    let session: WebSession
    let reader: PdfReaderState
    var compact = false
    @State private var asking = false
    @State private var text = ""

    private var requestedPage: Int? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value.allSatisfy({ $0.isASCII && $0.isNumber }), let page = Int(value),
              page >= 1, page <= reader.pageCount else { return nil }
        return page
    }

    var body: some View {
        Button {
            text = ""
            asking = true
        } label: {
            if compact {
                Label("Go to page (\(reader.page) of \(reader.pageCount))", image: "Pdf-file-text")
            } else {
                HStack(spacing: 3) {
                    Text("\(reader.page)").fontWeight(.semibold)
                    Text("/ \(reader.pageCount)").foregroundStyle(.secondary)
                }
                .monospacedDigit()
                .padding(.horizontal, 4)
                .accessibilityHidden(true)
            }
        }
        .disabled(reader.pageCount == 0)
        .accessibilityLabel("Page \(reader.page) of \(reader.pageCount)")
        .accessibilityValue("\(reader.page) of \(reader.pageCount)")
        .accessibilityHint("Go to page")
        .alert("Go to Page", isPresented: $asking) {
            TextField("Page", text: $text).keyboardType(.numberPad)
            Button("Cancel", role: .cancel) { }
            Button("Go") {
                guard let page = requestedPage else { return }
                session.pdfCommand(.goToPage, page)
            }
            .disabled(requestedPage == nil)
            .keyboardShortcut(.defaultAction)
        } message: {
            Text("1 to \(reader.pageCount)")
        }
    }
}

private struct PdfQuestionCropToggle: View {
    let session: WebSession
    let reader: PdfReaderState

    var body: some View {
        Button { session.pdfCommand(.toggleQuestionCrop) } label: {
            Label("Crop question", image: "Pdf-question-crop")
        }
        .foregroundStyle(reader.questionCropping ? Color("BrandAccent") : Color.primary)
        .padding(6)
        .background(reader.questionCropping ? Color("BrandAccent").opacity(0.18) : .clear, in: selectionShape(compactRadius: 8))
        .accessibilityLabel("Crop question")
        .accessibilityValue(reader.questionCropping ? "On" : "Off")
        .disabled(!reader.canCropQuestion && !reader.questionCropping)
        .help("Crop question")
    }
}

/// Zoom and where the PDF is shown; pinching still zooms too.
private struct PdfViewMenu: View {
    var library: LibraryPdfActions? = nil
    let session: WebSession
    let reader: PdfReaderState

    var body: some View {
        Menu {
            actions
        } label: {
            Label("More PDF actions", image: "Pdf-ellipsis")
        }
        .accessibilityLabel("More PDF actions")
        .accessibilityValue("Zoom \(reader.zoom)%")
    }
    @ViewBuilder var actions: some View {
            Section("Zoom \(reader.zoom)%") {
                Button { session.pdfCommand(.zoomIn) } label: { Label("Zoom in", image: "Pdf-zoom-in") }
                    .disabled(!reader.canZoomIn)
                    .menuActionDismissBehavior(.disabled)
                Button { session.pdfCommand(.zoomOut) } label: { Label("Zoom out", image: "Pdf-zoom-out") }
                    .disabled(!reader.canZoomOut)
                    .menuActionDismissBehavior(.disabled)
            }
            if library != nil {
            } else if UIDevice.current.userInterfaceIdiom != .phone, !reader.fullscreen {
                Button { session.pdfCommand(.openFullscreen) } label: { Label("Open full screen", image: "Pdf-maximize-2") }
            }
    }
}

private struct QuestionScrollEdge: ViewModifier {
    let hidden: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 26.0, *) { content.scrollEdgeEffectHidden(hidden, for: .top) }
        else { content }
    }
}

// Stable type boundaries keep Debug metadata instantiation within the device's
// main-thread stack. Parent navigation never embeds the complete list type.
private struct RootSidebarList: View {
    let selection: Binding<String?>
    let destinations: AnyView
    let modules: AnyView
    let results: AnyView
    var body: some View {
        List(selection: selection) {
            destinations
            modules
            results
        }
    }
}
private extension View {
    func rootViewBoundary() -> AnyView { AnyView(self) }
}

/// Reports whether the sidebar column is inside the window, however it was shown or hidden.
private struct SidebarPresenceProbe: View {
    @Binding var onScreen: Bool
    var body: some View {
        GeometryReader { proxy in
            let visible = Self.visible(proxy.frame(in: .global))
            Color.clear
                .onAppear { onScreen = visible }
                .onChange(of: visible) { _, value in onScreen = value }
                .onDisappear { onScreen = false }
        }
    }
    private static func visible(_ frame: CGRect) -> Bool { frame.width > 0 && frame.maxX > frame.width / 2 }
}


private struct PdfInk {
    let hex: String
    var preset: DrawingInk? { DrawingInk.allCases.first { $0.hex == hex } }
    var color: Color {
        guard let rgb = UInt32(hex.dropFirst(), radix: 16) else { return .black }
        return Color(.sRGB, red: Double(rgb >> 16 & 255) / 255,
                     green: Double(rgb >> 8 & 255) / 255, blue: Double(rgb & 255) / 255)
    }

    static func custom(_ color: Color, in environment: EnvironmentValues) -> PdfInk {
        let rgb = color.resolve(in: environment)
        func byte(_ component: Float) -> Int { Int((min(1, max(0, component)) * 255).rounded()) }
        return PdfInk(hex: String(format: "#%02X%02X%02X", byte(rgb.red), byte(rgb.green), byte(rgb.blue)))
    }
}

private struct PdfInkChoices: View {
    @Environment(\.self) private var environment
    @State var ink: PdfInk
    @State var width: CGFloat
    let change: (PdfCommand, Any) -> Void

    private func select(_ newInk: PdfInk) {
        guard ink.hex != newInk.hex else { return }
        ink = newInk
        change(.setDrawingColor, ink.hex)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            InkColourChoices(selected: ink.preset) { select(PdfInk(hex: $0.hex)) }
            ColorPicker("Custom colour", selection: Binding(
                get: { ink.color },
                set: { select(.custom($0, in: environment)) }
            ), supportsOpacity: false)
            .frame(minHeight: 44)
            HStack {
                Text("Stroke width").font(.headline)
                Spacer()
                Capsule().frame(width: 36, height: width).frame(height: 16)
                Text("\(width.formatted()) pt").monospacedDigit().foregroundStyle(.secondary)
                    .frame(width: 66, alignment: .trailing)
            }
            Slider(value: $width, in: 1...10, step: 0.5)
                .tint(.primary)
                .accessibilityLabel("Stroke width")
                .accessibilityValue("\(width.formatted()) points")
                .onChange(of: width) { _, value in change(.setDrawingWidth, Int(value * 2)) }
        }
        .padding(16).frame(width: 320).fixedSize(horizontal: false, vertical: true)
    }
}

// Keep the transition in the window rather than inside the scrolling toolbar.
private struct PdfInkOverlay: View {
    let session: WebSession
    @Binding var anchor: CGRect?

    var body: some View {
        GeometryReader { proxy in
            if let anchor, let reader = session.pdfReader {
                let frame = proxy.frame(in: .global)
                let x = max(8, min(frame.width - 328, anchor.midX - frame.minX - 160))
                let y = max(8, anchor.maxY - frame.minY + 8)
                Color.clear.contentShape(Rectangle()).ignoresSafeArea()
                    .onTapGesture { self.anchor = nil }
                    .accessibilityHidden(true)
                PdfInkChoices(ink: PdfInk(hex: reader.drawingColor.uppercased()),
                              width: CGFloat(max(2, reader.drawingWidthHalfPoints)) / 2) { command, value in
                    session.pdfCommand(command, value)
                    if reader.drawingTool != "pen" { session.pdfCommand(.setDrawingTool, "pen") }
                }
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24))
                .shadow(color: .black.opacity(0.18), radius: 16, y: 5)
                .accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape) { self.anchor = nil }
                .transition(.identity)
                .offset(x: x, y: y)
            }
        }
        .animation(nil, value: anchor != nil)
        .onChange(of: session.pdfReader?.activeId) { _, _ in anchor = nil }
    }
}

/// One native row for the workspace, Files and full-screen readers.
private struct TabletPdfTools: View {
    let session: WebSession
    let reader: PdfReaderState
    @Binding var inkAnchor: CGRect?
    let maximumWidth: CGFloat
    let measuredWidth: (CGFloat) -> Void
    let addPdf: () -> Void
    var library: LibraryPdfActions? = nil
    var addTodo: (() -> Void)? = nil
    private var expanded: Bool { library?.expanded ?? reader.fullscreen }
    // A full-screen Files preview leaves full screen with its back button.
    private var exitButton: Bool { reader.supportsReaderTools && expanded && library == nil }
    // Stay compact until first measured so the system doesn't overflow the whole group
    // first; later, start at the last width, since the bar doesn't follow a group that grows.
    @MainActor private static var lastControlsWidth: CGFloat = 36
    @State private var controlsWidth: CGFloat = TabletPdfTools.lastControlsWidth

    var body: some View {
        HStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView(.horizontal) {
                    controls.fixedSize(horizontal: true, vertical: false)
                        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { controlsWidth = $0; TabletPdfTools.lastControlsWidth = $0 }
                }
                    .frame(width: min(controlsWidth, max(0, maximumWidth - (exitButton ? 44 : 0))))
                    .scrollIndicators(.hidden)
                    .onChange(of: reader.drawingTool) { _, tool in
                        if !stableTools && (tool == "pen" || tool == "eraser" || tool == "text") {
                            proxy.scrollTo("drawing-controls", anchor: .trailing)
                        }
                    }
            }
            if exitButton {
                PdfModeButton(title: "Exit full screen", image: "Pdf-open-beside", active: false, enabled: true) {
                    if let library { library.toggle() }
                    else { session.pdfCommand(.openBeside) }
                }
                .frame(minWidth: 36)
            }
        }
        .frame(height: 44)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { measuredWidth($0) }
        .labelStyle(.iconOnly)
        .buttonStyle(.plain)
    }

    @State private var inkButtonFrame = CGRect.zero
    private var stableTools: Bool { expanded || session.pdfCoveringNote }
    private var drawing: Bool { reader.drawingTool == "pen" || reader.drawingTool == "eraser" }
    private var selectedInk: PdfInk { PdfInk(hex: reader.drawingColor.uppercased()) }
    private var toolDivider: some View {
        Rectangle().fill(Color.primary.opacity(0.15)).frame(width: 1, height: 22).padding(.horizontal, 4)
            .accessibilityHidden(true)
    }
    private var historyButtons: some View {
        Group {
            PdfModeButton(title: "Undo", image: "Pdf-undo-2", active: false, enabled: reader.canUndo) { session.pdfCommand(.undo) }
                .accessibilityValue(reader.canUndo ? "Available" : "Unavailable")
            PdfModeButton(title: "Redo", image: "Pdf-redo-2", active: false, enabled: reader.canRedo) { session.pdfCommand(.redo) }
                .accessibilityValue(reader.canRedo ? "Available" : "Unavailable")
        }
    }
    private var inkButton: some View {
        let width = CGFloat(max(2, reader.drawingWidthHalfPoints)) / 2
        return Button { inkAnchor = inkButtonFrame } label: {
            HStack(spacing: 4) {
                Circle().fill(selectedInk.color)
                    .frame(width: 16, height: 16)
                    .overlay(Circle().stroke(.primary.opacity(0.4), lineWidth: 1))
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold))
            }
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Colour and thickness")
        .accessibilityValue("\(selectedInk.preset?.title ?? selectedInk.hex), \(width.formatted()) points")
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
            inkButtonFrame = frame
            if inkAnchor != nil { inkAnchor = frame }
        }
        .onDisappear { inkAnchor = nil }
    }

    @ViewBuilder private var selectionTools: some View {
        PdfModeButton(title: "Quote region", image: "Pdf-square-dashed-mouse-pointer", active: reader.selecting,
                      enabled: reader.canSelect || reader.selecting) { session.pdfCommand(.toggleSelect) }
        PdfQuestionCropToggle(session: session, reader: reader)
            .frame(minWidth: 36, minHeight: 44)
        PdfModeButton(title: "Annotate area", image: "Pdf-highlighter", active: reader.annotating,
                      enabled: reader.canAnnotate || reader.annotating) { session.pdfCommand(.toggleAnnotate) }
    }

    private var controls: some View {
        HStack(spacing: 4) {
            // The list beside a Files preview switches files.
            if library == nil {
                PdfFileMenu(session: session, reader: reader, iconOnly: true, addPdf: addPdf, library: library, addTodo: addTodo)
                    .frame(minWidth: 36, minHeight: 44)
            }
            if reader.supportsReaderTools {
                if reader.pageCount > 1 {
                    PdfPageButton(session: session, reader: reader)
                        .frame(minWidth: 36, minHeight: 44)
                }
                if !stableTools { selectionTools }
                PdfModeButton(title: "Draw", image: "Pdf-pen", active: reader.drawingTool == "pen",
                              enabled: reader.canDraw || drawing) {
                    session.pdfCommand(.setDrawingTool, reader.drawingTool == "pen" ? "read" : "pen")
                }
                if stableTools || drawing {
                    PdfModeButton(title: "Eraser", image: "Pdf-eraser", active: reader.drawingTool == "eraser", enabled: reader.canDraw || drawing) {
                        session.pdfCommand(.setDrawingTool, reader.drawingTool == "eraser" ? "pen" : "eraser")
                    }
                    toolDivider
                    inkButton
                    historyButtons
                    toolDivider
                }
                PdfModeButton(title: "Text box", image: "Pdf-type", active: reader.drawingTool == "text",
                              enabled: reader.canDraw || reader.drawingTool == "text") {
                    session.pdfCommand(.setDrawingTool, reader.drawingTool == "text" ? "read" : "text")
                }
                if !stableTools && reader.drawingTool == "text" {
                    toolDivider
                    historyButtons
                    toolDivider
                }
                if stableTools { selectionTools }
                Color.clear.frame(width: 0, height: 1).id("drawing-controls")
                PdfModeButton(title: "Find in PDF", image: "Pdf-search", active: false, enabled: true) { session.pdfCommand(.toggleFind) }
                PdfViewMenu(library: library, session: session, reader: reader)
                    .frame(minWidth: 36, minHeight: 44)
            }
        }
        .padding(.horizontal, 6)
    }
}

/// Tap to turn a reader mode on or off; the on state is a tinted highlight, as on desktop.
private struct PdfModeButton: View {
    let title: String
    let image: String
    let active: Bool
    let enabled: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(title, image: image)
                .padding(6)
                .background(active ? Color("BrandAccent").opacity(0.18) : .clear, in: selectionShape(compactRadius: 8))
                .frame(minWidth: 36, minHeight: 44)
                .contentShape(Rectangle())
        }
            .foregroundStyle(active ? Color("BrandAccent") : Color.primary)
            .accessibilityLabel(title)
            .accessibilityValue(active ? "On" : "Off")
            .opacity(enabled ? 1 : 0.35)
            .disabled(!enabled)
    }
}

// Read dismiss inside the collapsed detail column, where it pops back to
// the sidebar without clearing the current module selection.
private struct CompactSidebarButton: View {
    @Environment(\.dismiss) private var dismiss
    let onDismiss: () -> Void

    var body: some View {
        Button {
            onDismiss()
            dismiss()
        } label: { Image(systemName: "sidebar.left") }
            .accessibilityLabel("Show Sidebar")
    }
}
