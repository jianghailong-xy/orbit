import SwiftUI
import OrbitKit

/// Trigger pill + searchable picker for where a new session runs (`NewSessionView.placePill`).
/// Replaces the unbounded native `Menu` (which overflowed long workspace lists, dropped icons and
/// checkmarks on macOS, glued folder counts onto workspace names, and had no search) with:
/// - macOS: an anchored, bounded popover with a pinned search bar and a stable workspace/folder split.
/// - iOS: a native searchable sheet with workspace drill-in, matching `EngineSwitchSheet` and `SessionMoveSheet`.
struct NewSessionPlacePill: View {
    let currentAgent: Agent
    let currentFolderID: String?
    let allAgents: [Agent]
    let sessionFolders: [SessionFolder]
    let runnerNames: [String: String]
    let onPick: (_ workspaceID: String, _ folderID: String?) -> Void

    @State private var isOpen = false
    @State private var hoveringPill = false

    private var currentFolder: SessionFolder? {
        sessionFolders.first { $0.workspaceId == currentAgent.id && $0.id == currentFolderID }
    }

    private var accessibilityLabelText: String {
        currentFolder.map { "\(currentAgent.name) / \($0.name)" } ?? currentAgent.name
    }

    private var orderedWorkspaces: [NewSessionPlaceWorkspace] {
        NewSessionPlaceLogic.orderedWorkspaces(
            current: currentAgent,
            all: allAgents,
            folders: sessionFolders,
            runnerNames: runnerNames
        )
    }

    var body: some View {
        Button {
            isOpen.toggle()
        } label: {
            pillLabel
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Runs in: \(accessibilityLabelText)")
        #if os(macOS)
        .onHover { hoveringPill = $0 }
        .help(accessibilityLabelText)
        .popover(isPresented: $isOpen, arrowEdge: .bottom) {
            MacPlacePickerPopover(
                workspaces: orderedWorkspaces,
                currentWorkspaceID: currentAgent.id,
                currentFolderID: currentFolder?.id,
                onPick: { workspaceID, folderID in
                    isOpen = false
                    onPick(workspaceID, folderID)
                },
                onClose: { isOpen = false }
            )
        }
        #else
        .sheet(isPresented: $isOpen) {
            IOSPlacePickerSheet(
                workspaces: orderedWorkspaces,
                currentWorkspaceID: currentAgent.id,
                currentFolderID: currentFolder?.id,
                onPick: { workspaceID, folderID in
                    isOpen = false
                    onPick(workspaceID, folderID)
                }
            )
        }
        #endif
    }

    @ViewBuilder
    private var pillLabel: some View {
        #if os(macOS)
        let iconColor = isOpen ? OrbitTokens.Palette.brandStrong : OrbitTokens.Palette.text3
        HStack(spacing: 6) {
            Image(systemName: "terminal")
                .font(.orbitListSubtitle)
                .foregroundStyle(iconColor)
            Text(currentAgent.name)
                .font(.orbitListSubtitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: 200)
            if let folder = currentFolder {
                Text("/")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text4)
                Image(systemName: "folder")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(iconColor)
                Text(folder.name)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: 200)
            }
            Image(systemName: "chevron.down")
                .font(.orbitChevron)
                .foregroundStyle(iconColor)
        }
        .padding(.horizontal, 12)
        .frame(height: 30)
        .background(
            Capsule().fill(
                isOpen ? OrbitTokens.Palette.brandTint
                    : hoveringPill ? OrbitTokens.Palette.bgHover
                    : OrbitTokens.Palette.bgBase
            )
        )
        .overlay(
            Capsule().strokeBorder(
                isOpen ? OrbitTokens.Palette.brand : OrbitTokens.Palette.border,
                lineWidth: 1
            )
        )
        .overlay(
            Capsule()
                .stroke(isOpen ? OrbitTokens.Palette.brandTint : Color.clear, lineWidth: 3)
                .padding(-2)
        )
        .contentShape(Capsule())
        .fixedSize()
        #else
        HStack(spacing: 6) {
            Image(systemName: "terminal").foregroundStyle(isOpen ? Color.accentColor : .secondary)
            Text(currentAgent.name).lineLimit(1).frame(maxWidth: 160)
            if let folder = currentFolder {
                Text("/").foregroundStyle(.tertiary)
                Image(systemName: "folder").foregroundStyle(isOpen ? Color.accentColor : .secondary)
                Text(folder.name).lineLimit(1).frame(maxWidth: 140)
            }
            Image(systemName: "chevron.down")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(isOpen ? Color.accentColor : .secondary)
        }
        .font(.callout)
        .foregroundStyle(.primary)
        .padding(.horizontal, 12)
        .frame(height: 32)
        .background(
            Capsule().fill(isOpen ? Color.accentColor.opacity(0.12) : Color.clear)
        )
        .overlay(
            Capsule().strokeBorder(isOpen ? Color.accentColor : Color.secondary.opacity(0.35), lineWidth: 1)
        )
        .contentShape(Capsule())
        .fixedSize()
        #endif
    }
}

#if os(macOS)
/// Bounded, searchable macOS popover for picking a workspace and optional folder in one step.
/// Shows a single column when no workspace has folders, or a stable two-column split (workspaces on
/// the left, the inspected workspace's folders on the right) when any workspace has folders.
struct MacPlacePickerPopover: View {
    let workspaces: [NewSessionPlaceWorkspace]
    let currentWorkspaceID: String
    let currentFolderID: String?
    let onPick: (_ workspaceID: String, _ folderID: String?) -> Void
    let onClose: () -> Void

    @State private var query: String
    @State private var inspectedWorkspaceID: String
    @State private var hoveredWorkspaceID: String?
    @FocusState private var searchFocused: Bool

    init(
        workspaces: [NewSessionPlaceWorkspace],
        currentWorkspaceID: String,
        currentFolderID: String?,
        initialQuery: String = "",
        initialInspectedWorkspaceID: String? = nil,
        onPick: @escaping (_ workspaceID: String, _ folderID: String?) -> Void,
        onClose: @escaping () -> Void
    ) {
        self.workspaces = workspaces
        self.currentWorkspaceID = currentWorkspaceID
        self.currentFolderID = currentFolderID
        self.onPick = onPick
        self.onClose = onClose
        _query = State(initialValue: initialQuery)
        _inspectedWorkspaceID = State(initialValue: initialInspectedWorkspaceID ?? currentWorkspaceID)
    }

    private var showsFolderColumn: Bool {
        NewSessionPlaceLogic.hasAnyFolders(workspaces)
    }

    private var isSearching: Bool {
        !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var searchResults: NewSessionPlaceSearchResults {
        NewSessionPlaceLogic.search(
            query: query,
            workspaces: workspaces,
            currentWorkspaceID: currentWorkspaceID,
            currentFolderID: currentFolderID
        )
    }

    private var inspectedWorkspace: NewSessionPlaceWorkspace? {
        workspaces.first { $0.id == inspectedWorkspaceID } ?? workspaces.first
    }

    private var popoverWidth: CGFloat {
        showsFolderColumn ? 496 : 296
    }

    private var bodyHeight: CGFloat {
        let wsRowsHeight = workspaces.reduce(CGFloat(34)) { sum, ws in
            sum + (ws.showMachineName ? 46 : 34)
        }
        let maxFolderRows = workspaces.map { $0.folders.count }.max() ?? 0
        let folderRowsHeight = CGFloat(34 + 34 + 8 + maxFolderRows * 34)
        let ideal = max(wsRowsHeight, showsFolderColumn ? folderRowsHeight : 0)
        return min(max(ideal, 152), 340)
    }

    var body: some View {
        VStack(spacing: 0) {
            searchBar
            Rectangle()
                .fill(OrbitTokens.Palette.borderSubtle)
                .frame(height: 1)
            if isSearching {
                searchResultsList
                    .frame(height: bodyHeight)
            } else if showsFolderColumn {
                HStack(alignment: .top, spacing: 0) {
                    workspacesColumn
                        .frame(width: 274)
                    Rectangle()
                        .fill(OrbitTokens.Palette.borderSubtle)
                        .frame(width: 1)
                    foldersColumn
                        .frame(width: 221)
                }
                .frame(height: bodyHeight)
            } else {
                workspacesColumn
                    .frame(height: bodyHeight)
            }
        }
        .frame(width: popoverWidth)
        .background(OrbitTokens.Palette.bgBase)
        .task {
            // Yield one main-actor hop so NSPopover finishes making its window key before focus lands.
            await Task.yield()
            searchFocused = true
        }
        .onExitCommand {
            if !query.isEmpty {
                query = ""
            } else {
                onClose()
            }
        }
    }

    private var searchBar: some View {
        HStack(spacing: 7) {
            Image(systemName: "magnifyingglass")
                .font(.orbitListSubtitle)
                .foregroundStyle(OrbitTokens.Palette.text3)
            TextField("Find a workspace or folder", text: $query)
                .textFieldStyle(.plain)
                .font(.orbitListTitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .focused($searchFocused)
                .onSubmit {
                    if let hit = searchResults.firstPick {
                        onPick(hit.workspaceID, hit.folderID)
                    }
                }
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 32)
        .background(
            RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
                .fill(OrbitTokens.Palette.bgHover)
        )
        .overlay(
            RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
                .strokeBorder(searchFocused ? OrbitTokens.Palette.brandBorder : OrbitTokens.Palette.borderSubtle, lineWidth: 1)
        )
        .padding(8)
    }

    private var workspacesColumn: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Text("WORKSPACES")
                    .font(.orbitCaps)
                    .tracking(0.4)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                Spacer(minLength: 4)
                Text("\(workspaces.count)")
                    .font(.orbitBadge)
                    .monospacedDigit()
                    .foregroundStyle(OrbitTokens.Palette.text4)
            }
            .padding(.horizontal, 14)
            .padding(.top, 8)
            .padding(.bottom, 4)

            ScrollView(.vertical) {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(workspaces) { ws in
                        MacPlaceWorkspaceRow(
                            workspace: ws,
                            isInspected: showsFolderColumn && inspectedWorkspace?.id == ws.id,
                            isHovered: hoveredWorkspaceID == ws.id,
                            showsChevron: !ws.folders.isEmpty
                        ) {
                            onPick(ws.id, nil)
                        }
                        .onHover { inside in
                            if inside {
                                hoveredWorkspaceID = ws.id
                                inspectedWorkspaceID = NewSessionPlaceLogic.hoveredInspectedWorkspaceID(
                                    current: inspectedWorkspaceID,
                                    hovering: ws
                                )
                            } else if hoveredWorkspaceID == ws.id {
                                hoveredWorkspaceID = nil
                            }
                        }
                    }
                }
                .padding(.horizontal, 6)
                .padding(.bottom, 6)
            }
        }
    }

    private var foldersColumn: some View {
        let inspected = inspectedWorkspace
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Text("FOLDERS")
                    .font(.orbitCaps)
                    .tracking(0.4)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                Spacer(minLength: 4)
                if let inspected {
                    Text(inspected.name)
                        .font(.orbitFine)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
            .padding(.bottom, 4)

            if let inspected, !inspected.folders.isEmpty {
                ScrollView(.vertical) {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        MacPlaceFolderRow(
                            title: "None",
                            systemImage: nil,
                            isSelected: inspected.isCurrent && currentFolderID == nil,
                            isMuted: true
                        ) {
                            onPick(inspected.id, nil)
                        }
                        Rectangle()
                            .fill(OrbitTokens.Palette.borderSubtle)
                            .frame(height: 1)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                        ForEach(inspected.folders) { folder in
                            MacPlaceFolderRow(
                                title: folder.name,
                                systemImage: "folder",
                                isSelected: inspected.isCurrent && currentFolderID == folder.id,
                                isMuted: false
                            ) {
                                onPick(inspected.id, folder.id)
                            }
                        }
                    }
                    .padding(.horizontal, 6)
                    .padding(.bottom, 6)
                }
            } else {
                VStack(spacing: 6) {
                    Image(systemName: "folder")
                        .font(.orbitHeader)
                        .foregroundStyle(OrbitTokens.Palette.text4)
                    Text("No folders")
                        .font(.orbitNote.weight(.medium))
                        .foregroundStyle(OrbitTokens.Palette.text2)
                    Text("Sessions run at the workspace root.")
                        .font(.orbitFine)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .multilineTextAlignment(.center)
                }
                .padding(.horizontal, 16)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(OrbitTokens.Palette.bgSunken.opacity(0.45))
    }

    private var searchResultsList: some View {
        let results = searchResults
        return Group {
            if results.isEmpty {
                VStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.orbitHeader)
                        .foregroundStyle(OrbitTokens.Palette.text4)
                    Text("No matches")
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView(.vertical) {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        if !results.workspaces.isEmpty {
                            searchSectionHeader("WORKSPACES")
                            ForEach(results.workspaces) { ws in
                                MacPlaceWorkspaceRow(
                                    workspace: ws,
                                    isInspected: false,
                                    isHovered: hoveredWorkspaceID == ws.id,
                                    showsChevron: false
                                ) {
                                    onPick(ws.id, nil)
                                }
                                .onHover { inside in
                                    if inside { hoveredWorkspaceID = ws.id }
                                    else if hoveredWorkspaceID == ws.id { hoveredWorkspaceID = nil }
                                }
                            }
                        }
                        if !results.folders.isEmpty {
                            searchSectionHeader("FOLDERS")
                                .padding(.top, results.workspaces.isEmpty ? 0 : 6)
                            ForEach(results.folders) { hit in
                                MacPlaceSearchFolderRow(hit: hit) {
                                    onPick(hit.workspaceID, hit.folder.id)
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 6)
                }
            }
        }
    }

    private func searchSectionHeader(_ title: String) -> some View {
        Text(title)
            .font(.orbitCaps)
            .tracking(0.4)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .padding(.horizontal, 8)
            .padding(.top, 4)
            .padding(.bottom, 2)
    }
}

private struct MacPlaceWorkspaceRow: View {
    let workspace: NewSessionPlaceWorkspace
    let isInspected: Bool
    let isHovered: Bool
    let showsChevron: Bool
    let action: () -> Void

    private var backgroundFill: Color {
        if workspace.isCurrent { return OrbitTokens.Palette.brandTint }
        if isHovered { return OrbitTokens.Palette.bgHover }
        if isInspected { return OrbitTokens.Palette.bgHover.opacity(0.65) }
        return .clear
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: "terminal")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(workspace.isCurrent ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                    .frame(width: 16)
                VStack(alignment: .leading, spacing: 1) {
                    Text(workspace.name)
                        .font(.orbitListTitle)
                        .fontWeight(workspace.isCurrent ? .semibold : .regular)
                        .foregroundStyle(workspace.isCurrent ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if let machine = workspace.disambiguator {
                        Text(machine)
                            .font(.orbitFine)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                Spacer(minLength: 6)
                if workspace.isCurrent {
                    Image(systemName: "checkmark")
                        .font(.orbitBadge.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.brand)
                }
                if !workspace.folders.isEmpty {
                    Text("\(workspace.folders.count)")
                        .font(.orbitBadge)
                        .monospacedDigit()
                        .foregroundStyle(
                            workspace.isCurrent ? OrbitTokens.Palette.brand
                                : isInspected ? OrbitTokens.Palette.text2
                                : OrbitTokens.Palette.text3
                        )
                        .padding(.horizontal, 5)
                        .frame(minWidth: 18, minHeight: 16)
                        .background(
                            workspace.isCurrent ? OrbitTokens.Palette.brand.opacity(0.14) : OrbitTokens.Palette.fillMuted,
                            in: Capsule()
                        )
                }
                if showsChevron {
                    Image(systemName: "chevron.right")
                        .font(.orbitChevronFine)
                        .foregroundStyle(isInspected || isHovered ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text4)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, workspace.showMachineName ? 5 : 6)
            .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .fill(backgroundFill)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(workspace.isCurrent ? .isSelected : [])
    }
}

private struct MacPlaceFolderRow: View {
    let title: String
    let systemImage: String?
    let isSelected: Bool
    let isMuted: Bool
    let action: () -> Void
    @State private var hovering = false

    private var titleColor: Color {
        if isSelected { return OrbitTokens.Palette.brand }
        return isMuted ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text1
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if let systemImage {
                    Image(systemName: systemImage)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(isSelected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                        .frame(width: 16)
                }
                Text(title)
                    .font(.orbitListTitle)
                    .fontWeight(isSelected ? .semibold : .regular)
                    .foregroundStyle(titleColor)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 6)
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.orbitBadge.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.brand)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .fill(isSelected ? OrbitTokens.Palette.brandTint : hovering ? OrbitTokens.Palette.bgHover : .clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

private struct MacPlaceSearchFolderRow: View {
    let hit: NewSessionPlaceFolderHit
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: "folder")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(hit.isCurrent ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                    .frame(width: 16)
                Text(hit.folder.name)
                    .font(.orbitListTitle)
                    .fontWeight(hit.isCurrent ? .semibold : .regular)
                    .foregroundStyle(hit.isCurrent ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 8)
                Text(hit.locationCaption)
                    .font(.orbitFine)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
                    .truncationMode(.tail)
                if hit.isCurrent {
                    Image(systemName: "checkmark")
                        .font(.orbitBadge.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.brand)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .fill(hit.isCurrent ? OrbitTokens.Palette.brandTint : hovering ? OrbitTokens.Palette.bgHover : .clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityAddTraits(hit.isCurrent ? .isSelected : [])
    }
}
#else
/// Native searchable sheet for iOS/iPadOS, matching `EngineSwitchSheet` and `SessionMoveSheet`:
/// workspaces at the root (with search across workspaces and folders) and folder drill-in on tap.
private struct IOSPlacePickerSheet: View {
    let workspaces: [NewSessionPlaceWorkspace]
    let currentWorkspaceID: String
    let currentFolderID: String?
    let onPick: (_ workspaceID: String, _ folderID: String?) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var isSearching: Bool {
        !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var searchResults: NewSessionPlaceSearchResults {
        NewSessionPlaceLogic.search(
            query: query,
            workspaces: workspaces,
            currentWorkspaceID: currentWorkspaceID,
            currentFolderID: currentFolderID
        )
    }

    var body: some View {
        NavigationStack {
            List {
                if isSearching {
                    if searchResults.isEmpty {
                        Text("No matches")
                            .foregroundStyle(.secondary)
                    } else {
                        if !searchResults.workspaces.isEmpty {
                            Section("Workspaces") {
                                ForEach(searchResults.workspaces) { ws in
                                    Button { onPick(ws.id, nil) } label: {
                                        workspaceRowLabel(ws, showsCount: false)
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                        if !searchResults.folders.isEmpty {
                            Section("Folders") {
                                ForEach(searchResults.folders) { hit in
                                    Button { onPick(hit.workspaceID, hit.folder.id) } label: {
                                        folderSearchRowLabel(hit)
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                } else {
                    Section {
                        ForEach(workspaces) { ws in
                            if ws.folders.isEmpty {
                                Button { onPick(ws.id, nil) } label: {
                                    workspaceRowLabel(ws, showsCount: false)
                                }
                                .buttonStyle(.plain)
                            } else {
                                NavigationLink(value: ws) {
                                    workspaceRowLabel(ws, showsCount: true)
                                }
                            }
                        }
                    }
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: "Find a workspace or folder")
            .navigationTitle("Runs in")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
            .navigationDestination(for: NewSessionPlaceWorkspace.self) { ws in
                IOSPlaceFoldersPage(
                    workspace: ws,
                    currentFolderID: ws.isCurrent ? currentFolderID : nil,
                    onPick: onPick,
                    onDone: { dismiss() }
                )
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func workspaceRowLabel(_ ws: NewSessionPlaceWorkspace, showsCount: Bool) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "terminal")
                .foregroundStyle(ws.isCurrent ? Color.accentColor : .secondary)
                .frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(ws.name)
                    .fontWeight(ws.isCurrent ? .semibold : .regular)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                if let machine = ws.disambiguator {
                    Text(machine)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if ws.isCurrent {
                Image(systemName: "checkmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
            }
            if showsCount && !ws.folders.isEmpty {
                Text("\(ws.folders.count)")
                    .font(.orbitLabel)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
    }

    private func folderSearchRowLabel(_ hit: NewSessionPlaceFolderHit) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "folder")
                .foregroundStyle(hit.isCurrent ? Color.accentColor : .secondary)
                .frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(hit.folder.name)
                    .fontWeight(hit.isCurrent ? .semibold : .regular)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Text(hit.locationCaption)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            if hit.isCurrent {
                Image(systemName: "checkmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
            }
        }
        .contentShape(Rectangle())
    }
}

private struct IOSPlaceFoldersPage: View {
    let workspace: NewSessionPlaceWorkspace
    let currentFolderID: String?
    let onPick: (_ workspaceID: String, _ folderID: String?) -> Void
    let onDone: () -> Void

    var body: some View {
        List {
            Section("Folders in \(workspace.name)") {
                Button { onPick(workspace.id, nil) } label: {
                    HStack(spacing: 12) {
                        Text("None")
                            .fontWeight(workspace.isCurrent && currentFolderID == nil ? .semibold : .regular)
                            .foregroundStyle(workspace.isCurrent && currentFolderID == nil ? .primary : .secondary)
                        Spacer(minLength: 8)
                        if workspace.isCurrent && currentFolderID == nil {
                            Image(systemName: "checkmark")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(Color.accentColor)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                ForEach(workspace.folders) { folder in
                    let isSelected = workspace.isCurrent && currentFolderID == folder.id
                    Button { onPick(workspace.id, folder.id) } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "folder")
                                .foregroundStyle(isSelected ? Color.accentColor : .secondary)
                                .frame(width: 22)
                            Text(folder.name)
                                .fontWeight(isSelected ? .semibold : .regular)
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            Spacer(minLength: 8)
                            if isSelected {
                                Image(systemName: "checkmark")
                                    .font(.body.weight(.semibold))
                                    .foregroundStyle(Color.accentColor)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .navigationTitle(workspace.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Done") { onDone() }
            }
        }
    }
}
#endif
