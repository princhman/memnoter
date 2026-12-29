import SwiftUI

/// Shared module navigation, with an item only when it adds a distinct name.
struct TabletBreadcrumb: View {
    let modules: [NoteModule]
    let scope: String?
    let section: String
    let item: String?
    let questionsEnabled: Bool
    let maximumWidth: CGFloat
    var wrapsTitles = false
    let changeScope: (String?) -> Void
    let changeSection: (String) -> Void
    var compact: Bool = false
    var showWholeNote: (() -> Void)?
    @State private var showingModules = false
    @State private var showingSections = false

    private var moduleTitle: String { modules.first { $0.id == scope }?.name ?? "All modules" }
    private var separateMenuChrome: CGFloat { compact ? 114 : 78 }
    // The two selectors are one navigation control. Budget for the widest
    // destination so switching views or focusing a heading cannot replace it.
    private var sectionWidth: CGFloat {
        if section == "home" { return Self.textWidth("Home") }
        return ["Notes", "Files", "Questions", "Review", "Todo"].map { Self.textWidth($0) }.max() ?? 0
    }

    var combinesMenus: Bool {
        section != "home" && Self.textWidth(moduleTitle) + separateMenuChrome + sectionWidth > maximumWidth
    }

    private var distinctTitle: String? {
        guard let item else { return nil }
        let name = item.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty,
              name.localizedCaseInsensitiveCompare(moduleTitle) != .orderedSame,
              name.localizedCaseInsensitiveCompare(section) != .orderedSame else { return nil }
        return name
    }

    /// Toolbar items are laid out at their ideal size, so a cap on the row alone lets long
    /// names draw past it. Give each label a measured width that already fits the row.
    static func textWidth(_ text: String) -> CGFloat {
        ceil((text as NSString).size(withAttributes: [.font: UIFont.preferredFont(forTextStyle: .subheadline)]).width) + 1
    }
    private var combinedTitle: String { section == "todo" ? "Todo" : moduleTitle }

    var labelWidths: (module: CGFloat, section: CGFloat, item: CGFloat) {
        let module = Self.textWidth(moduleTitle)
        if combinesMenus { return (min(Self.textWidth(combinedTitle), max(40, maximumWidth - 44)), 0, 0) }
        let available = max(40, maximumWidth - separateMenuChrome - sectionWidth)
        let remaining = available - module - 24
        // Optional context only uses space left over after both menus fit.
        guard let title = distinctTitle, remaining >= min(40, Self.textWidth(title)) else {
            return (min(module, available), sectionWidth, 0)
        }
        return (module, sectionWidth, min(remaining, Self.textWidth(title)))
    }

    var body: some View {
        let widths = labelWidths
        HStack(spacing: 8) {
            Button { showingModules = true } label: {
                breadcrumbLabel(combinesMenus ? combinedTitle : moduleTitle, width: widths.module)
            }
            .accessibilityLabel(combinesMenus ? "\(moduleTitle), module and view" : "Module scope")
            .accessibilityValue(combinesMenus ? section.capitalized : "")
            .popover(isPresented: $showingModules) {
                choices(includeModules: true, includeSections: combinesMenus)
            }
            if !combinesMenus {
                Text("/").foregroundStyle(.secondary)
                    .fixedSize(horizontal: compact, vertical: false)
                Button { showingSections = true } label: {
                    breadcrumbLabel(section.capitalized, width: widths.section)
                }
                .accessibilityLabel("Select module section")
                .popover(isPresented: $showingSections) {
                    choices(includeModules: false, includeSections: true)
                }
            }
            if widths.item > 0, let item = distinctTitle {
                Text("›").foregroundStyle(.secondary)
                fittedText(item, width: widths.item, wraps: wrapsTitles)
            }
        }
        .font(.subheadline)
        .buttonStyle(.plain)
        .padding(.horizontal, 10)
        .frame(maxWidth: maximumWidth, minHeight: 44)
        .fixedSize(horizontal: true, vertical: false)
    }

    // Native Menu puts a picker checkmark in the leading icon column.
    // A popover lets both selectors share a separate trailing indicator.
    private func choices(includeModules: Bool, includeSections: Bool) -> some View {
        let moduleCount = includeModules ? modules.count + 1 : 0
        let sectionCount = includeSections ? (questionsEnabled ? 5 : 4) : 0
        let combined = includeModules && includeSections
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if includeModules {
                    choice("All modules", selected: scope == nil) { changeScope(nil) }
                        .disabled(section == "notes")
                    ForEach(modules) { module in
                        choice(module.name, selected: scope == module.id) { changeScope(module.id) }
                    }
                }
                if combined {
                    Divider().padding(.vertical, 6)
                    Text("Sections").font(.footnote.weight(.medium)).foregroundStyle(.secondary)
                        .frame(minHeight: 24).accessibilityAddTraits(.isHeader)
                }
                if includeSections {
                    if let showWholeNote {
                        choice("Whole Note", icon: "arrow.up.left.and.arrow.down.right", selected: false, action: showWholeNote)
                    } else {
                        sectionButton("notes", icon: "note.text")
                    }
                    sectionButton("files", icon: "doc.text")
                    if questionsEnabled { sectionButton("questions", icon: "questionmark.circle") }
                    sectionButton("review", icon: "rectangle.stack")
                    sectionButton("todo", icon: "checklist")
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(width: 268)
        .frame(idealHeight: min(540, CGFloat(moduleCount + sectionCount) * 44 + (combined ? 53 : 16)))
        .font(.body)
        .buttonStyle(.plain)
        .presentationCompactAdaptation(.popover)
    }

    private func sectionButton(_ destination: String, icon: String) -> some View {
        choice(destination.capitalized, icon: icon, selected: section == destination) {
            changeSection(destination)
        }
    }

    private func choice(_ title: String, icon: String? = nil, selected: Bool, action: @escaping () -> Void) -> some View {
        Button {
            showingModules = false
            showingSections = false
            action()
        } label: {
            HStack(spacing: 12) {
                if let icon { Image(systemName: icon).frame(width: 22) }
                Text(title).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 0)
                if selected { Image(systemName: "checkmark").font(.subheadline.weight(.semibold)) }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func breadcrumbLabel(_ title: String, width: CGFloat) -> some View {
        HStack(spacing: 5) {
            fittedText(title, width: width, wraps: wrapsTitles)
                .frame(minWidth: width, alignment: .leading)
            Image(systemName: "chevron.down").font(.caption)
        }.frame(minHeight: 44)
    }
}

/// A label clamps only when its measured width was actually reduced. Otherwise it keeps its
/// own size: a hard frame at the measured width truncates whenever SwiftUI's text is a hair wider.
@MainActor @ViewBuilder func fittedText(_ text: String, width: CGFloat, wraps: Bool = false) -> some View {
    if width >= TabletBreadcrumb.textWidth(text) {
        Text(text).lineLimit(1).fixedSize()
    } else {
        Text(text).lineLimit(wraps ? 2 : 1).truncationMode(.tail)
            .fixedSize(horizontal: false, vertical: wraps)
            .frame(width: width, alignment: .leading)
    }
}

/// Worksheets keep their own name without module navigation menus.
struct TabletWorksheetTitle: View {
    let title: String
    let maximumWidth: CGFloat

    var body: some View {
        fittedText(title, width: max(0, maximumWidth - 20), wraps: true)
            .font(.subheadline)
            .padding(.horizontal, 10)
            .frame(minHeight: 44)
            .layoutPriority(1)
            .accessibilityIdentifier("worksheet.title")
    }
}

/// Reserve a separate, stable trailing item for opening and closing the files pane.
struct TabletFilesToggle: View {
    @Bindable var session: WebSession
    let busy: Bool
    var closePreview: (() -> Void)? = nil
    private var open: Bool { closePreview != nil || session.filesOpen }

    var body: some View {
        // A Files preview closes like any other preview, with an X.
        Button(action: closePreview ?? session.toggleFiles) {
            Image(systemName: closePreview != nil ? "xmark" : "sidebar.right")
                .frame(width: 32, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(closePreview != nil ? "Close preview" : open ? "Hide files" : "Show files")
        .accessibilityValue(closePreview != nil ? "" : open ? "Open" : "Closed")
        .keyboardShortcut("d", modifiers: [.command, .shift])
        .disabled(busy || (closePreview == nil && !session.ready))
    }
}

/// Constrain optional tools so long titles and side panes cannot evict the close button.
struct TabletNoteTools: View {
    @Bindable var session: WebSession
    @Binding var showingContents: Bool
    let actions: AnyView
    let contents: AnyView
    let hasPdf: Bool
    var lecture: AnyView? = nil

    var body: some View {
        HStack(spacing: 16) {
            if !hasPdf {
                Button { session.exec(.undo) } label: { Image(systemName: "arrow.uturn.backward") }
                    .disabled(!session.state.canUndo).keyboardShortcut("z").accessibilityLabel("Undo")
                Button { session.exec(.redo) } label: { Image(systemName: "arrow.uturn.forward") }
                    .disabled(!session.state.canRedo).keyboardShortcut("z", modifiers: [.command, .shift]).accessibilityLabel("Redo")
                Button { showingContents.toggle() } label: { Image(systemName: "list.bullet.indent") }
                    .accessibilityLabel("Contents")
                    .popover(isPresented: $showingContents) { contents }
            }
            lecture
            Menu {
                if hasPdf {
                    Button("Undo", systemImage: "arrow.uturn.backward") { session.exec(.undo) }.disabled(!session.state.canUndo)
                    Button("Redo", systemImage: "arrow.uturn.forward") { session.exec(.redo) }.disabled(!session.state.canRedo)
                    Button("Contents", systemImage: "list.bullet.indent") { showingContents = true }
                    Divider()
                }
                actions
            } label: { Image(systemName: "ellipsis").frame(width: 28, height: 44) }
                .accessibilityLabel("Note actions").accessibilityValue(session.saveStatus)
                .popover(isPresented: Binding(get: { hasPdf && showingContents }, set: { showingContents = $0 })) { contents }
        }
        .buttonStyle(.plain)
        .frame(height: 44)
        .padding(.horizontal, 6)
        .fixedSize()
    }
}

/// Keep the close control mounted at the trailing edge while PDF tools change.
struct TabletTrailingControls: View {
    @Bindable var session: WebSession
    let busy: Bool
    let noteTools: AnyView
    let pdfTools: AnyView
    var openFullScreen: (() -> Void)? = nil
    var fullScreenDisabled = false
    var closePreview: (() -> Void)? = nil
    var showsFilesToggle = true

    var body: some View {
        TabletGlassRow {
            if closePreview == nil && (!session.questionsOpen || session.bankControls?.visible == true) {
                noteTools.modifier(TabletGlassPill())
            }
            if session.pdfReader != nil {
                pdfTools.modifier(TabletGlassPill())
                if let openFullScreen {
                    TabletRoundButton(title: "Open full screen", image: Image("Pdf-maximize-2"), action: openFullScreen)
                        .disabled(fullScreenDisabled)
                }
            }
            if showsFilesToggle && (!session.questionsOpen || session.questionsModuleId != nil) {
                TabletFilesToggle(session: session, busy: busy, closePreview: closePreview)
                    .buttonStyle(.plain)
                    .padding(.horizontal, 6)
                    .modifier(TabletGlassPill())
                    .layoutPriority(1)
            }
        }
        .fixedSize()
        .transaction { transaction in
            transaction.animation = nil
            transaction.disablesAnimations = true
        }
    }
}

/// One action in its own glass circle.
struct TabletRoundButton: View {
    let title: String
    let image: Image
    let action: () -> Void

    var body: some View {
        Button(action: action) { image.frame(width: 32, height: 44).contentShape(Rectangle()) }
            .accessibilityLabel(title)
            .buttonStyle(.plain)
            .padding(.horizontal, 6)
            .modifier(TabletGlassPill())
            .layoutPriority(1)
    }
}

/// The bar for a previewed file that isn't a PDF: a presentation's controls, full screen and close.
struct TabletPreviewControls: View {
    let session: WebSession?
    let expanded: Bool
    let openFullScreen: () -> Void
    let close: () -> Void

    var body: some View {
        TabletGlassRow {
            if let session, let state = session.presentation {
                TabletPresentationTools(session: session, state: state).modifier(TabletGlassPill())
            }
            if !expanded {
                TabletRoundButton(title: "Open full screen", image: Image("Pdf-maximize-2"), action: openFullScreen)
                TabletRoundButton(title: "Close preview", image: Image(systemName: "xmark"), action: close)
            }
        }
        .fixedSize()
        .transaction { $0.animation = nil; $0.disablesAnimations = true }
    }
}

struct TabletPresentationTools: View {
    /// Room the breadcrumb leaves for the pill at its widest zoom label.
    static let width: CGFloat = 180
    let session: WebSession
    let state: PresentationBarState

    var body: some View {
        HStack(spacing: 8) {
            Menu {
                Button("Zoom in", systemImage: "plus.magnifyingglass") { session.presentationAction("zoom-in") }.disabled(state.percent >= 400)
                Button("Zoom out", systemImage: "minus.magnifyingglass") { session.presentationAction("zoom-out") }.disabled(state.percent <= 10)
                Divider()
                choice("Fit slide", selected: state.fit) { session.presentationAction("zoom-fit") }
                ForEach([50, 75, 100, 125, 150, 200], id: \.self) { percent in
                    choice("\(percent)%", selected: !state.fit && state.percent == percent) { session.presentationAction("zoom", percent) }
                }
            } label: {
                HStack(spacing: 4) {
                    Text("\(state.percent)%").font(.subheadline).monospacedDigit()
                    Image(systemName: "chevron.down").font(.caption2.weight(.semibold))
                }
                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Zoom").accessibilityValue("\(state.percent)%")
            Button { session.presentationAction("present") } label: {
                Image(systemName: "play").frame(width: 36, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Present")
            Menu {
                Button("Present from beginning", systemImage: "play") { session.presentationAction("present-start") }
                if !state.sections.isEmpty {
                    Menu("Sections", systemImage: "folder") {
                        ForEach(Array(state.sections.enumerated()), id: \.offset) { _, section in
                            choice(section.name, selected: section.current) { session.presentationAction("section", section.slide) }
                                .disabled(section.empty)
                        }
                    }
                }
                Divider()
                Button("Find in presentation", systemImage: "magnifyingglass") { session.presentationAction("find") }
                Button("Find and replace", systemImage: "arrow.left.arrow.right") { session.presentationAction("replace") }.disabled(!state.editable)
                Divider()
                Button("Download .pptx", systemImage: "square.and.arrow.down") { session.presentationAction("download") }
                Button("Print / Save as PDF", systemImage: "printer") { session.presentationAction("print") }
                if state.hasHidden {
                    Button("Print including hidden slides", systemImage: "printer") { session.presentationAction("print-hidden") }
                }
                Divider()
                Button("Slide numbers and footer", systemImage: "rectangle.bottomthird.inset.filled") { session.presentationAction("footer") }
                    .disabled(!state.editable)
            } label: { Image(systemName: "ellipsis").frame(width: 36, height: 44).contentShape(Rectangle()) }
                .accessibilityLabel("More presentation actions")
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
        .padding(.horizontal, 10)
        .fixedSize()
        .disabled(!state.ready)
    }

    @ViewBuilder private func choice(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            if selected { Label(title, systemImage: "checkmark") } else { Text(title) }
        }
    }
}

/// The trailing pills share one container so they read like native toolbar groups without morphing.
struct TabletGlassRow<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: 8) { HStack(spacing: 8) { content } }
        } else {
            HStack(spacing: 8) { content }
        }
    }
}

struct TabletGlassPill: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content.frame(height: 44).glassEffect(.regular, in: Capsule())
        } else {
            content.frame(height: 44).background(.bar, in: Capsule())
        }
    }
}

struct BankToolbarState: Decodable, Equatable {
    let visible: Bool
    let reordering: Bool
    let reorderDisabled: Bool
    let newWorksheetVisible: Bool
    let worksheetDisabled: Bool
}

struct TabletQuestionTools: View {
    @Bindable var session: WebSession

    var body: some View {
        if let controls = session.bankControls, controls.visible {
            HStack(spacing: 16) {
                if controls.reordering {
                    // Leaving Reorder stays a labelled Done, like other edit modes.
                    Button("Done") { session.worksheetAction("bank-reorder") }
                        .font(.subheadline.weight(.semibold))
                        .disabled(controls.reorderDisabled)
                } else {
                    Button { session.worksheetAction("bank-reorder") } label: {
                        Image(systemName: "arrow.up.arrow.down").frame(width: 28, height: 44)
                    }
                    .accessibilityLabel("Reorder questions")
                    .disabled(controls.reorderDisabled)
                }
                if controls.newWorksheetVisible {
                    Button { session.worksheetAction("bank-new-worksheet") } label: {
                        Image(systemName: "doc.badge.plus").frame(width: 28, height: 44)
                    }
                    .accessibilityLabel("New worksheet")
                    .disabled(controls.worksheetDisabled)
                }
            }
            .font(.body)
            .buttonStyle(.plain)
            .padding(.horizontal, 12)
            .frame(height: 44)
            .fixedSize()
        }
    }
}
