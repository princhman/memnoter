import SwiftUI

struct SidebarSection: Decodable, Identifiable, Equatable {
    enum Target: Decodable, Equatable {
        case heading(String)
        case legacy(client: UInt32, clock: Int)

        private enum CodingKeys: String, CodingKey { case kind, id, itemId, client, clock }
        private enum Kind: String, Decodable { case heading, legacy = "legacy-heading" }

        init(from decoder: Decoder) throws {
            let value = try decoder.container(keyedBy: CodingKeys.self)
            switch try value.decode(Kind.self, forKey: .kind) {
            case .heading: self = .heading(try value.decode(String.self, forKey: .id))
            case .legacy:
                let item = try value.nestedContainer(keyedBy: CodingKeys.self, forKey: .itemId)
                self = .legacy(client: try item.decode(UInt32.self, forKey: .client), clock: try item.decode(Int.self, forKey: .clock))
            }
        }

        var arguments: [String: Any] {
            switch self {
            case .heading(let id): ["kind": "heading", "id": id]
            case .legacy(let client, let clock): ["kind": "legacy-heading", "itemId": ["client": Int(client), "clock": clock]]
            }
        }
    }

    let key: String
    let title: String
    let number: String
    let target: Target
    var id: String { key }

    func label(numbered: Bool) -> String {
        numbered && !number.isEmpty ? "\(number) \(title)" : title
    }
}

struct SidebarSectionSnapshot: Decodable, Equatable {
    let sections: [SidebarSection]
    var focusedKey: String? = nil
    var error: String? = nil

    static let readFailure = Self(sections: [], error: "Sections could not be loaded.")
}

enum SidebarNoteDestination {
    case document
    case section(SidebarSection.Target)
    case add

    var arguments: [String: Any] {
        switch self {
        case .document: ["kind": "document"]
        case .section(let target): target.arguments
        case .add: ["kind": "add"]
        }
    }
}

enum SidebarNavigationResult: String {
    case applied, unavailable
    case readOnly = "read-only"
}

struct SidebarModuleDisclosure: View {
    let name: String
    let count: Int
    let inFolder: Bool
    let compact: Bool
    let expanded: Bool
    let selected: Bool
    let open: () -> Void
    let toggle: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            Button(action: open) {
                Text(name)
                    .fontWeight(selected ? .semibold : .regular)
                    .lineLimit(compact ? 1 : nil)
                    .truncationMode(.middle)
                    .fixedSize(horizontal: false, vertical: !compact)
                    .padding(.leading, inFolder ? 20 : 0)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .accessibilityAddTraits(selected ? .isSelected : [])
            if count > 0 {
                Text(count, format: .number)
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .fixedSize()
            }
            Button(action: toggle) {
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .rotationEffect(.degrees(expanded ? 90 : 0))
                    .frame(width: 44, height: 44, alignment: .trailing)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Sections in \(name)")
            .accessibilityValue(expanded ? "Expanded" : "Collapsed")
        }
        .buttonStyle(.plain)
        .modifier(SidebarSectionRowStyle(selected: selected))
    }
}

struct SidebarSectionRows: View {
    let module: NoteModule
    let snapshot: SidebarSectionSnapshot?
    let focusedKey: String?
    let inFolder: Bool
    let open: (SidebarSection.Target) -> Void

    var body: some View {
        let inset: CGFloat = inFolder ? 40 : 20
        if let snapshot, snapshot.error == nil, !snapshot.sections.isEmpty {
            ForEach(snapshot.sections) { section in
                SidebarChapterRow(module: module, section: section, focused: focusedKey == section.key,
                                  inFolder: inFolder, open: open)
            }
        } else {
            Text(snapshot?.error ?? (snapshot == nil ? "Loading sections…" : "No level 1 headings"))
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .padding(.leading, inset)
                .frame(minHeight: 44)
                .modifier(SidebarSectionRowStyle(selected: false))
        }
    }
}

struct SidebarChapterRow: View {
    let module: NoteModule
    let section: SidebarSection
    let focused: Bool
    let inFolder: Bool
    let open: (SidebarSection.Target) -> Void

    var body: some View {
        Button { open(section.target) } label: {
            Text(section.label(numbered: module.heading_numbering))
                .font(.subheadline.weight(focused ? .semibold : .regular))
                .foregroundStyle(focused ? .primary : .secondary)
                .lineLimit(1)
                .padding(.leading, inFolder ? 40 : 20)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .modifier(SidebarSectionRowStyle(selected: focused))
        .accessibilityAddTraits(focused ? .isSelected : [])
        .accessibilityIdentifier("sidebar.section.\(module.id).\(section.key)")
    }
}

enum SidebarEditingRow: Identifiable {
    case item(SidebarRow)
    case section(NoteModule, SidebarSection, inFolder: Bool, canMove: Bool)

    var id: String {
        switch self {
        case .item(let row): row.id
        case .section(let module, let section, _, _): "sidebar.section.\(module.id).\(section.key)"
        }
    }

    var item: SidebarRow? {
        if case .item(let row) = self { return row }
        return nil
    }

    func section(in moduleId: String) -> SidebarSection? {
        if case .section(let module, let section, _, _) = self, module.id == moduleId { return section }
        return nil
    }
}

// Match the native iPad sidebar selection at every row height, including
// wrapped module names. Compact grouped lists keep their existing shapes.
@MainActor
func selectionShape(compactRadius: CGFloat) -> AnyShape {
    if UIDevice.current.userInterfaceIdiom == .pad { return AnyShape(Capsule(style: .continuous)) }
    return AnyShape(RoundedRectangle(cornerRadius: compactRadius, style: .continuous))
}

private struct SidebarSectionRowStyle: ViewModifier {
    let selected: Bool

    func body(content: Content) -> some View {
        // Keep the native horizontal margins, which vary with the sidebar width.
        Group {
            if #available(iOS 26.0, *) {
                content.listRowInsets(.vertical, 4)
            } else {
                content.listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            }
        }
            .selectionDisabled()
            // Compact lists supply a continuous grouped background. Replacing one
            // row with a capsule cuts holes in the group at its corners.
            .listRowBackground(selected && UIDevice.current.userInterfaceIdiom == .pad
                ? Capsule(style: .continuous).fill(Color(uiColor: .systemFill)).padding(.vertical, 2) : nil)
    }
}
