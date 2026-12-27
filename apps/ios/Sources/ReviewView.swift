import SwiftUI

extension Notification.Name {
    static let reviewFileArrived = Notification.Name("memnoter.reviewFileArrived")
}

struct ReviewView: View {
    let client: CoreClient
    let directory: URL
    let moduleId: String?
    let preferences: UserDefaults
    let compactBreadcrumb: ((CGFloat) -> AnyView)?
    let editCard: (String, String) -> Void
    let openNote: (String) -> Void
    /// Set while a study, Statistics or Cards is open, so the app bar can drop its breadcrumb.
    var hidesBreadcrumb: Binding<Bool>? = nil
    private var onPanel: Bool { state.home && (state.statistics || state.cards) }
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var toolbarWidth: CGFloat = 0
    @State private var compactActionsWidth: CGFloat = 0
    @State private var controlsWidth: CGFloat = 0
    @AppStorage("learnAhead") private var learnAhead = false
    @AppStorage("skipCardsCreatedToday") private var skipCardsCreatedToday = false
    @State private var session: WebSession?
    private var state: ReviewState { session?.reviewState ?? ReviewState() }
    private var revealed: Bool { state.revealed }
    private var busy: Bool { state.busy || state.loading }
    private var intervals: [String] { state.intervals }
    var body: some View {
        VStack {
            if let error = session?.error { Text(error).foregroundStyle(.red).padding() }
            if let session {
                WebSurface(session: session)
                if state.home {}
                else if state.hasCard && state.cardReady { ratingControls }
                else if !state.hasCard && state.canShowNow {
                    Button("Show now") { command(.showNow) }.keyboardShortcut(.space, modifiers: [])
                }
            }

        }
        .background(Color(uiColor: .systemBackground))
        .overlay {
            if session?.ready != true, session?.error == nil {
                ProgressView("Loading review…")
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { toolbarWidth = $0 }
        .toolbar {
            // Break the shared glass background after RootView's sidebar control.
            if #available(iOS 26.0, *), horizontalSizeClass != .compact {
                ToolbarSpacer(.fixed, placement: .topBarLeading)
            }
            if onPanel {
                ToolbarItem(placement: .topBarLeading) { homeAction }
                if state.statistics && !state.periods.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) { periodMenu }
                }
            } else if state.home {
                if let compactBreadcrumb {
                    ToolbarItem(placement: .principal) { compactBreadcrumb(max(0, toolbarWidth - 92)).modifier(TabletGlassPill()) }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Cards", systemImage: "rectangle.stack") { command(.openCards) }
                        .disabled(session?.ready != true)
                }
            } else if let compactBreadcrumb {
                // The principal item stays in the bar instead of participating
                // in SwiftUI's automatic overflow for leading and trailing items.
                ToolbarItem(placement: .principal) { compactToolbar(compactBreadcrumb) }
            } else if horizontalSizeClass == .compact {
                countsToolbar
                if #available(iOS 26.0, *) {
                    ToolbarSpacer(.fixed, placement: .topBarTrailing)
                }
                ToolbarItem(placement: .topBarTrailing) { reviewActions() }
            } else {
                // Back on its own, then the history; the card's own action ends the bar.
                ToolbarItem(placement: .topBarLeading) { homeAction }
                if #available(iOS 26.0, *) { ToolbarSpacer(.fixed, placement: .topBarLeading) }
                ToolbarItemGroup(placement: .topBarLeading) { historyActions }
                countsToolbar
                if #available(iOS 26.0, *) { ToolbarSpacer(.fixed, placement: .topBarTrailing) }
                ToolbarItem(placement: .topBarTrailing) { cardActions }
            }
        }
        .onAppear {
            guard session == nil else { return }
            let web = WebSession(client: client, directory: directory, entry: BridgeProtocol.reviewEntry, preferences: preferences)
            web.onReady = { showHome() }
            session = web
        }
        .onChange(of: session?.requestedCard) { _, request in
            guard let request else { return }
            session?.requestedCard = nil
            editCard(request.moduleId, request.cardId)
        }
        .onChange(of: session?.requestedModule) { _, destination in
            guard let destination else { return }
            session?.requestedModule = nil
            openNote(destination)
        }
        .onChange(of: learnAhead) { _, _ in Task { await session?.updatePreferences() } }
        .onChange(of: skipCardsCreatedToday) { _, _ in Task { await session?.updatePreferences() } }
        .onChange(of: moduleId) { _, _ in showHome() }
        .onChange(of: !state.home || onPanel, initial: true) { _, hides in hidesBreadcrumb?.wrappedValue = session != nil && hides }
        .onReceive(NotificationCenter.default.publisher(for: .reviewFileArrived)) { notification in
            guard let changedClient = notification.object as? CoreClient, changedClient === client else { return }
            command(.fileArrived)
        }
        .onReceive(NotificationCenter.default.publisher(for: .cardsDidChange)) { notification in
            guard let changedClient = notification.object as? CoreClient, changedClient === client else { return }
            if state.home { showHome() } else { command(.load, ["scope": moduleId as Any? ?? NSNull()], parameters: ["scope"]) }
        }
        .onDisappear {
            hidesBreadcrumb?.wrappedValue = false
            session?.web.stopLoading()
            session?.dispose()
            session = nil
        }
    }
    private func compactToolbar(_ breadcrumb: (CGFloat) -> AnyView) -> some View {
        // Leave room for native Back and the navigation bar margins. Only the
        // breadcrumb gives up width as the queue counts grow.
        let trailingMargin: CGFloat = toolbarWidth >= 414 ? 20 : 16
        let rowWidth = max(0, toolbarWidth - 72 - trailingMargin)
        let breadcrumbWidth = max(112, rowWidth - 8 - max(92, compactActionsWidth))
        return TabletGlassRow {
            breadcrumb(breadcrumbWidth).modifier(TabletGlassPill())
            HStack(spacing: 0) {
                Spacer(minLength: 0)
                HStack(alignment: .center, spacing: 8) {
                    countsLabel
                    reviewActions(fillsPill: true)
                        .buttonStyle(.plain)
                        .modifier(TabletGlassPill())
                }
                .fixedSize()
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { compactActionsWidth = $0 }
            }
        }
        .frame(width: rowWidth > 0 ? rowWidth : nil, alignment: .leading)
    }
    private func reviewActions(fillsPill: Bool = false) -> some View {
        Menu {
            homeAction
            historyActions
            cardActions
        } label: {
            if fillsPill {
                Image(systemName: "ellipsis")
                    .frame(width: 44, height: 44)
                    .contentShape(Capsule())
            } else {
                Image(systemName: "ellipsis")
            }
        }
        .accessibilityLabel("Review actions")
    }
    @ToolbarContentBuilder private var countsToolbar: some ToolbarContent {
        if #available(iOS 26.0, *) {
            // Plain numbers, without the glass capsule toolbar items get by default.
            ToolbarItem(placement: .topBarTrailing) { countsLabel }
                .sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .topBarTrailing) { countsLabel }
        }
    }
    private var legacyToolbarSpacing: CGFloat {
        if #available(iOS 26.0, *) { return 0 }
        return 16 // Older navigation bars have no shared glass; leave a visible gap.
    }
    private var periodMenu: some View {
        Menu {
            Picker("Period", selection: Binding(get: { state.period }, set: { period in
                command(.setStatisticsPeriod, ["period": period], parameters: ["period"])
            })) {
                ForEach(state.periods, id: \.id) { Text($0.name).tag($0.id) }
            }
        } label: {
            HStack(spacing: 4) {
                Text(state.periods.first { $0.id == state.period }?.name ?? "Period")
                Image(systemName: "chevron.down").font(.caption)
            }
        }
        .accessibilityLabel("Statistics period")
    }
    private var homeAction: some View {
        Button("Review home", systemImage: "chevron.backward") { showHome() }
            .keyboardShortcut(.escape, modifiers: [])
    }
    @ViewBuilder private var historyActions: some View {
        Button("Undo", systemImage: "arrow.uturn.backward") { undo() }
            .disabled(!state.canUndo || busy).keyboardShortcut("z")
            .padding(.leading, legacyToolbarSpacing)
        Button("Redo", systemImage: "arrow.uturn.forward") { redo() }
            .disabled(!state.canRedo || busy).keyboardShortcut("z", modifiers: [.command, .shift])
    }
    @ViewBuilder private var cardActions: some View {
        Button("Go to card in note", systemImage: "scope", action: editCurrentCard).disabled(!state.hasCard || busy)
    }
    private func editCurrentCard() {
        if let moduleId = state.moduleId, let cardId = state.cardId { editCard(moduleId, cardId) }
    }
    private var countsLabel: some View {
        ReviewCountLabel(learning: state.counts.learning, due: state.counts.review, new: state.counts.new,
                         laterLearning: state.laterToday.learning, laterDue: state.laterToday.review, currentKind: state.currentKind)
        .font(.system(size: 14)).monospacedDigit()
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(state.countsLabel)
        .accessibilityIdentifier("review.counts")
    }
    private let gradeTitles = ["Again", "Hard", "Good", "Easy"]
    private func color(_ rgb: Int) -> Color {
        Color(red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }
    private func gradeText(_ index: Int) -> Color {
        color((colorScheme == .dark ? ReviewPalette.gradesDark : ReviewPalette.gradesLight)[index])
    }
    private var ratingControls: some View {
        GeometryReader { geometry in
            let columns = geometry.size.width < 640 ? 2 : 4
            if revealed {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: columns), spacing: 8) {
                    ForEach(0..<4) { index in
                        Button { rate(index + 1) } label: {
                            HStack(spacing: 6) {
                                Text(gradeTitles[index])
                                if intervals.count == 4 { Text("(\(intervals[index]))").fontWeight(.regular).monospacedDigit() }
                            }
                            .font(.system(size: 14, weight: .medium))
                            .frame(maxWidth: .infinity).frame(height: 48)
                            .foregroundStyle(gradeText(index))
                            .background(color(ReviewPalette.gradesTint[index]).opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
                            .contentShape(RoundedRectangle(cornerRadius: 12))
                        }
                        .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: [])
                    }
                }
            } else {
                Button { reveal() } label: {
                    Text("Show answer").font(.system(size: 14, weight: .medium))
                        .frame(maxWidth: .infinity).frame(height: 48)
                        .foregroundStyle(Color(uiColor: .systemBackground))
                        .background(Color.primary, in: RoundedRectangle(cornerRadius: 12))
                }.keyboardShortcut(.space, modifiers: [])
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { controlsWidth = $0 }
        .frame(height: revealed && controlsWidth < 640 ? 104 : 48)
        .buttonStyle(.plain).disabled(busy)
        .padding(.horizontal, 16).padding(.vertical, 8)
    }
    func showHome() { command(.showHome, ["scope": moduleId as Any? ?? NSNull()], parameters: ["scope"]) }
    func reveal() { command(.reveal) }
    func rate(_ rating: Int) { command(.rate, ["grade": rating], parameters: ["grade"]) }
    func undo() { command(.undo) }
    func redo() { command(.redo) }
    private func command(_ method: ReviewApiMethod, _ args: [String: Any] = [:], parameters: [String] = []) {
        guard let session, session.ready else { return }
        Task {
            do { _ = try await session.callReview(method, args, parameters: parameters) }
            catch { session.error = String(describing: error) }
        }
    }
}

struct ReviewCountLabel: View {
    let learning: Int
    let due: Int
    let new: Int
    var laterLearning = 0
    var laterDue = 0
    var currentKind: String?
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            countLabel(learning, later: laterLearning, current: currentKind == "learning", index: 0)
            countLabel(due, later: laterDue, current: currentKind == "review", index: 1)
            countLabel(new, later: 0, current: currentKind == "new", index: 2)
        }
        .monospacedDigit()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(learning) learn, \(due) due, \(new) new")
    }

    private func countLabel(_ count: Int, later: Int, current: Bool, index: Int) -> some View {
        let rgb = (colorScheme == .dark ? ReviewPalette.countsDark : ReviewPalette.countsLight)[index]
        return HStack(alignment: .firstTextBaseline, spacing: 1) {
            Text(count.formatted(.number.grouping(.never)))
                .fontWeight(current ? .bold : .regular).underline(current)
            if later > 0 {
                Text("+\(later)").font(.system(size: 9)).baselineOffset(5)
            }
        }
        .foregroundStyle(Color(red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255))
    }
}
