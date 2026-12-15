#if os(macOS)
import SwiftUI
import AppKit
import AVKit
import PDFKit
import Combine
import UniformTypeIdentifiers
import OrbitKit

// Drive on the Mac (board docs/mocks/drive/03-mac.png; 01-ios.png for what it does not draw): a Finder-like
// list with an inspector, the Share Link sheet with the secret warning, and the toolbar's uploads ring and popover
// with the agents' directory syncs. Storage and Trash are Settings → Storage's (docs/mocks/drive-mac-android-files-native
// ③): the web's pill beside the title opens it from 90% full. The words are OrbitKit's `DriveLogic`; the reads and
// writes are `DriveModel`'s.

/// The middle column: the folder's list.
struct DriveContentColumn: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Group {
            if let model = app.drive {
                DriveListColumn(model: model)
            } else {
                ContentUnavailableView(DriveLogic.title, systemImage: AppSection.drive.systemImage)
            }
        }
        .driveChatMacLive()
    }
}

/// The right column: the inspector.
struct DriveDetailColumn: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        if let model = app.drive {
            DriveInspector(model: model)
        } else {
            Color.clear
        }
    }
}

// MARK: - the list

private struct DriveListColumn: View {
    @Environment(AppModel.self) private var app
    @Environment(\.macSidebarCollapsed) private var macSidebarCollapsed
    @Environment(\.macWindowFullScreen) private var macWindowFullScreen
    @Bindable var model: DriveModel
    /// The details overlaid on the list were closed (✕ or Esc) for this selection; the selection stays.
    @State private var overlayClosedFor: Set<String>?
    @State private var renaming: String?
    @State private var renameText = ""
    @State private var moving: [String]?
    @State private var sharing: DriveEntry?
    @State private var dropTargeted = false
    @State private var showTray = false
    /// The sync whose failures a row's amber mark opened.
    @State private var syncDetails: DriveSync?
    /// The row drag in flight: what it carries, and the folder under the pointer that would take it.
    @State private var rowDrag = DriveDragState()
    /// The Folder and Last written by columns' visibility: Folder while searching, as the web's search list adds it;
    /// Last written by by `DriveLogic.showsWriterColumn`.
    @State private var columns = TableColumnCustomization<DriveEntry>()
    /// The list's width, for whether Last written by fits (board drive-mac-web-list ②).
    @State private var listWidth: CGFloat = 0
    /// The whole pane's width (tree and list), for the tree's.
    @State private var paneWidth: CGFloat = 0
    /// The pane's right edge in the window: the window's width while no chat column stands beside it.
    @State private var paneMaxX: CGFloat = 0
    /// The row under the pointer: its Download and ⋯ show (board ①②).
    @State private var hoveredRow: String?
    /// The rows whose Download is under way: their button turns to a spinner.
    @State private var downloading: Set<String> = []
    @FocusState private var renameFocused: Bool
    /// The head's search field: a press anywhere in its box puts the caret in it, as the web's input does.
    @FocusState private var searchFocused: Bool
    @State private var clickToPlay = DriveClickToPlay()

    var body: some View {
        VStack(spacing: 0) {
            header
            HStack(spacing: 0) {
                // The tree gives way as the web's does (≤ 1500 narrower, ≤ 960 gone): a narrow pane keeps the list.
                if treeWidth > 0 {
                    DriveTreeColumn(model: model, leading: webNarrowTree ? 16 : 24, drag: rowDrag)
                        .frame(width: treeWidth)
                    Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(width: 1)
                }
                VStack(spacing: 0) {
                    // 3 under the head, so the rows land on the web's lines (its column head is taller than the table's).
                    table.padding(.top, 3)
                    if dropTargeted { dropBand }
                }
            }
        }
        // The pane's width as offered, not as its content would make it: what the tree's width follows.
        .frame(minWidth: 0, maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { paneWidth = $0 }
        .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).maxX }) { paneMaxX = $0 }
        // While the Drive chat holds the third column, a file's details overlay the list's right side (board
        // drive-chat 02 ③): 280 wide, with a shadow, closed by ✕ or Esc with the selection kept; never for a
        // multiple selection, and at 1760 or wider they stand beside the chat instead (`DriveChatColumn`).
        .overlay(alignment: .trailing) {
            if overlaysDetails {
                MacRightSidebarOverlay(width: 280, onDismiss: { overlayClosedFor = model.selection }) {
                    DriveInspector(model: model)
                        .overlay(alignment: .topTrailing) {
                            Button { overlayClosedFor = model.selection } label: {
                                Image(systemName: "xmark").font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
                                    .frame(width: 22, height: 22)
                            }
                            .buttonStyle(.plain)
                            // Esc closes the video viewer first while it is open over this.
                            .keyboardShortcut(model.viewing == nil ? .cancelAction : nil)
                            .help("Close")
                            .padding(6)
                        }
                }
                .padding(OrbitTokens.Space.panelGap)
                .transition(.move(edge: .trailing).combined(with: .opacity))
                .accessibilityIdentifier("drive-details-overlay")
            }
        }
        .onChange(of: model.selection) { _, selection in
            if overlayClosedFor != selection { overlayClosedFor = nil }
            // A plain click opens a folder, or a file with a preview in the viewer, as the web's; a drag, a ⇧ or ⌘
            // click, or the arrow keys only select.
            if selection.count == 1, let id = selection.first,
               let entry = model.rows.first(where: { $0.id == id }) {
                if entry.isFolder {
                    clickToPlay.armed { model.open(folder: entry.id) }
                } else if DriveLogic.isViewable(entry) {
                    clickToPlay.armed { model.view(entry) }
                }
            }
            // A row's details open: its mark is seen.
            if selection.count == 1, let id = selection.first { app.driveChat?.opened(id) }
        }
        .onChange(of: visibleMarkKeys, initial: true) { _, keys in
            app.driveChat?.shown(in: markScope, keys: keys)
        }
        .onChange(of: model.folderID) { old, _ in
            app.driveChat?.commitShown(in: old ?? "root")
        }
        .onDisappear { app.driveChat?.commitShown(in: markScope) }
        .overlay {
            if let error = model.loadError, model.listing == nil {
                ContentUnavailableView("Couldn't read this folder", systemImage: "exclamationmark.triangle",
                                       description: Text(error))
            } else if model.listing != nil && model.rows.isEmpty && !model.searching {
                ContentUnavailableView("Nothing here yet", systemImage: "folder",
                                       description: Text("Drop files or folders here, or press Upload."))
            } else if model.loading {
                ProgressView()
            }
        }
        .onDrop(of: [.fileURL], isTargeted: $dropTargeted) { providers in
            Self.loadFileURLs(providers) { urls in model.upload(urls) }
            return true
        }
        .onChange(of: model.searchText) { _, _ in model.searchChanged() }
        .task(id: model.folderID) {
            if model.listing == nil { await model.reload() }
        }
        .sheet(item: Binding(get: { moving.map(MoveRequest.init) }, set: { moving = $0?.ids })) { request in
            DriveMoveSheet(model: model, ids: request.ids)
        }
        .sheet(item: $sharing) { entry in
            DriveShareSheet(model: model, entry: entry, moveToCurrent: false)
        }
        .sheet(item: $syncDetails) { sync in DriveSyncDetailsSheet(model: model, sync: sync) }
        .task { await model.loadUsage() }
        .accessibilityIdentifier("drive-list")
    }

    private struct MoveRequest: Identifiable {
        let ids: [String]
        var id: String { ids.joined(separator: ",") }
    }

    private var selectedEntries: [DriveEntry] { model.rows.filter { model.selection.contains($0.id) } }

    private var markScope: String { model.folderID ?? "root" }

    private var visibleMarkKeys: [String] {
        model.searching ? [] : (app.driveChat?.markedKeys(for: model.rows.map(\.id)) ?? [])
    }

    /// A row a Drive chat left a mark on: light green across the row, shown once (board drive-chat 02 ②).
    private func marked(_ entry: DriveEntry) -> Bool {
        app.driveChat?.mark(entry.id) != nil && !model.selection.contains(entry.id)
    }

    /// A file's details are on screen: the inspector column beside the list, or the details beside or over it while the
    /// chat is open. The list then leaves Last written by to them, as the web's `no-writer`.
    private var detailsShown: Bool {
        guard model.inspected != nil else { return false }
        guard let chat = app.driveChat, chat.presented else { return true }
        if chat.asSheet { return false }
        return overlaysDetails || !DriveChatLogic.detailsOverlay(chatOpen: true, windowWidth: Double(chat.windowWidth))
    }

    private var treeWidth: CGFloat {
        let width = paneWidth > 0 ? CGFloat(DriveLogic.treeWidth(paneWidth: Double(paneWidth))) : 220
        return width == 220 && webNarrowTree ? 196 : width
    }

    /// The web's tree in a window up to 1500 wide (DrivePage.css `@media (max-width: 1500px)`): 196 wide with 16 at
    /// its left, where a wider window's is 220 with 24. The window's width is the Drive chat column's right edge
    /// (`WikiChatModel.windowWidth`), or this pane's while no such column is laid out.
    private var webNarrowTree: Bool {
        let window = max(app.driveChat?.windowWidth ?? 0, paneMaxX)
        return window > 0 && window <= 1500
    }

    private var showsWriter: Bool {
        DriveLogic.showsWriterColumn(listWidth: Double(listWidth), detailsShown: detailsShown, searching: model.searching)
    }

    /// The pointer's row, kept by every cell of it: a table row has no hover of its own.
    private func hoverRow(_ entry: DriveEntry) -> some View {
        Color.clear.contentShape(Rectangle()).onHover { inside in
            if inside { hoveredRow = entry.id } else if hoveredRow == entry.id { hoveredRow = nil }
        }
    }

    private var overlaysDetails: Bool {
        guard let chat = app.driveChat, chat.presented, !chat.asSheet, model.selection.count == 1,
              overlayClosedFor != model.selection else { return false }
        return DriveChatLogic.detailsOverlay(chatOpen: true, windowWidth: Double(chat.windowWidth))
    }

    /// The web's file row is 48 tall; the table adds its own padding around the cell.
    private static let rowHeight: CGFloat = 40

    /// The rows a drag from this row carries: the whole pick when it is one of them, else just it.
    private func dragIDs(_ entry: DriveEntry) -> [String] {
        model.selection.contains(entry.id) ? Array(model.selection) : [entry.id]
    }

    private func dragTitle(_ entry: DriveEntry) -> String {
        let count = dragIDs(entry).count
        return count == 1 ? entry.name : DriveLogic.items(count)
    }

    /// A row a drag carries dims in place; each cell does it, as a table row has no opacity of its own.
    private func dragDim(_ entry: DriveEntry) -> Double {
        rowDrag.ids.contains(entry.id) ? 0.5 : 1
    }

    private var table: some View {
        Table(of: DriveEntry.self, selection: $model.selection, columnCustomization: $columns) {
            // A TableRow is TableRowContent, not a View, so the drag lives on its cells: the name picks the
            // row up (with the compact card), and a folder's name takes the drop.
            TableColumn("Name") { entry in
                nameCell(entry).frame(minHeight: Self.rowHeight).modifier(MarkedCell(marked: marked(entry)))
                    .background { hoverRow(entry) }
                    .driveDragSource(rowID: entry.id, title: dragTitle(entry), ids: dragIDs(entry),
                                     drag: model.searching ? nil : rowDrag)
                    .driveDropTarget(folderID: entry.isFolder ? entry.id : nil,
                                     enabled: !model.searching && entry.isFolder,
                                     folderName: entry.name, drag: rowDrag, model: model)
            }
            .width(min: 120, ideal: 320)
            // Who last wrote it, as the web's (board drive-mac-web-list ①): it gives way first.
            TableColumn("Last written by") { entry in
                writerCell(entry)
                    .font(.orbitListTitle)
                    .frame(minHeight: Self.rowHeight)
                    .modifier(MarkedCell(marked: marked(entry)))
                    .background { hoverRow(entry) }
                    .opacity(dragDim(entry))
                    .driveDropTarget(folderID: entry.isFolder ? entry.id : nil,
                                     enabled: !model.searching && entry.isFolder,
                                     folderName: entry.name, drag: rowDrag, model: model)
            }
            .width(min: 160, ideal: 240, max: 340)
            .customizationID("writer")
            .disabledCustomizationBehavior(.all)
            // The web's list has Name, Size and Modified; a search adds the folder each hit is in. The column is
            // hidden, not zero wide, outside a search: a zero-wide column still drew its dividers and pushed the
            // table past its width.
            TableColumn("Folder") { entry in
                Text(DriveLogic.searchFolder(entry.folderPath))
                    .font(.orbitListTitle)
                    .foregroundStyle(.secondary)
                    .frame(minHeight: Self.rowHeight)
                    .modifier(MarkedCell(marked: marked(entry)))
                    .opacity(dragDim(entry))
            }
            .width(min: 110, ideal: 170)
            .customizationID("folder")
            .disabledCustomizationBehavior(.all)
            // Size and Modified keep the web's widths (96, 120) with their values to the right; Name takes the rest. Their
            // minimums stay low: the table's minimum is the window's, and a narrow pane with details must still fit.
            TableColumn("Size") { entry in
                Text(DriveLogic.sizeColumn(entry, folderCount: model.folderCounts[entry.id]))
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .monospacedDigit()
                    .frame(maxWidth: .infinity, minHeight: Self.rowHeight, alignment: .trailing)
                    .modifier(MarkedCell(marked: marked(entry)))
                    .background { hoverRow(entry) }
                    .opacity(dragDim(entry))
                    .driveDropTarget(folderID: entry.isFolder ? entry.id : nil,
                                     enabled: !model.searching && entry.isFolder,
                                     folderName: entry.name, drag: rowDrag, model: model)
            }
            .width(min: 56, ideal: 96, max: 96)
            TableColumn("Modified") { entry in
                Text(DriveLogic.formatWhen(DriveLogic.modifiedAt(entry)))
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .frame(maxWidth: .infinity, minHeight: Self.rowHeight, alignment: .trailing)
                    .modifier(MarkedCell(marked: marked(entry)))
                    .background { hoverRow(entry) }
                    .opacity(dragDim(entry))
                    .driveDropTarget(folderID: entry.isFolder ? entry.id : nil,
                                     enabled: !model.searching && entry.isFolder,
                                     folderName: entry.name, drag: rowDrag, model: model)
            }
            .width(min: 64, ideal: 120, max: 120)
            // The web's row end (board ②): Download on a file and ⋯, shown on the pointer's row and the selected ones.
            TableColumn("") { entry in
                rowActions(entry)
                    .frame(maxWidth: .infinity, minHeight: Self.rowHeight, alignment: .trailing)
                    .modifier(MarkedCell(marked: marked(entry)))
                    .background { hoverRow(entry) }
                    .opacity(dragDim(entry))
            }
            .width(56)
        } rows: {
            ForEach(model.rows) { entry in
                TableRow(entry)
            }
        }
        // No zebra stripes, as the web's list.
        .alternatingRowBackgrounds(.disabled)
        .onChange(of: model.searching, initial: true) { _, searching in
            columns[visibility: "folder"] = searching ? .visible : .hidden
        }
        .onChange(of: showsWriter, initial: true) { _, shows in
            columns[visibility: "writer"] = shows ? .visible : .hidden
        }
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { listWidth = $0 }
        // The columns fit the pane: SwiftUI's table kept Name at its first width and scrolled sideways.
        .background(DriveTableFit(key: "\(Int(listWidth))-\(showsWriter)-\(model.searching)"))
        .contextMenu(forSelectionType: String.self) { ids in
            rowMenu(ids)
        } primaryAction: { ids in
            guard ids.count == 1, let entry = model.rows.first(where: { $0.id == ids.first }) else { return }
            app.driveChat?.opened(entry.id)
            if entry.isFolder {
                model.open(folder: entry.id)
            } else if DriveLogic.isViewable(entry) {
                model.view(entry)
            } else if model.searching {
                model.reveal(entry)
            }
        }
        // Space plays the selected video, as Quick Look would show it.
        .onKeyPress(.space) {
            guard renaming == nil, selectedEntries.count == 1, let entry = selectedEntries.first, entry.isFile,
                  DriveLogic.isVideo(entry.name) else { return .ignored }
            model.view(entry)
            return .handled
        }
        .onKeyPress(.return) {
            guard renaming == nil, let entry = selectedEntries.first, selectedEntries.count == 1 else { return .ignored }
            beginRename(entry)
            return .handled
        }
        .onDeleteCommand {
            let ids = Array(model.selection)
            guard !ids.isEmpty else { return }
            Task { await model.moveToTrash(ids) }
        }
    }

    @ViewBuilder
    private func nameCell(_ entry: DriveEntry) -> some View {
        HStack(spacing: 6) {
            Image(systemName: DriveLogic.systemImage(entry))
                .font(.orbitSidebarIcon)
                .foregroundStyle(entry.isFolder ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                .frame(width: 22)
            if renaming == entry.id {
                TextField("Name", text: $renameText)
                    .textFieldStyle(.plain)
                    .focused($renameFocused)
                    .onSubmit { commitRename(entry) }
                    .onExitCommand { renaming = nil }
            } else {
                Text(entry.name).font(.orbitListTitle).lineLimit(1).truncationMode(.middle).layoutPriority(1)
                // What a Drive chat made, moved in or renamed, until the row is opened (board drive-chat 02 ②).
                if let mark = app.driveChat?.mark(entry.id) { DriveMarkPill(mark: mark) }
                if model.link(of: entry) != nil {
                    Image(systemName: "link").font(.orbitMeta).foregroundStyle(.secondary)
                        .accessibilityLabel("Shared")
                }
            }
            if let upload = model.uploads.first(where: { $0.entryID == nil && $0.state != .done && $0.parentID == model.folderID
                && $0.relativePath == nil && $0.name == entry.name }) {
                ProgressView(value: Double(upload.percent), total: 100).frame(width: 60)
            }
            if let path = activityPath(entry), let activity = model.activity(atPath: path) {
                Spacer(minLength: 8)
                activityMark(activity, path: path)
            }
        }
    }

    /// The Last written by cell: "You", the agent glyph and the session's title (opening it), or "An agent on Orbit Cloud".
    @ViewBuilder
    private func writerCell(_ entry: DriveEntry) -> some View {
        let cell = model.writerCell(entry.lastWriter)
        if cell.agentGlyph, let session = DriveLogic.writerSession(entry.lastWriter) {
            Button { model.openSession?(session) } label: {
                HStack(spacing: 6) {
                    Image(systemName: "sparkle").font(.orbitMeta)
                    Text(cell.text).lineLimit(1).truncationMode(.tail)
                }
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Open the session")
            .accessibilityLabel(model.writerName(entry.lastWriter))
        } else {
            Text(cell.text).lineLimit(1).foregroundStyle(.secondary)
        }
    }

    /// The rows a row's ⋯ acts on: the whole pick when the row is one of them, else just it (the web's `multiRowMenu`).
    private func menuIDs(_ entry: DriveEntry) -> Set<String> {
        model.selection.contains(entry.id) ? model.selection : [entry.id]
    }

    @ViewBuilder
    private func rowActions(_ entry: DriveEntry) -> some View {
        let busy = downloading.contains(entry.id)
        let shown = hoveredRow == entry.id || model.selection.contains(entry.id) || busy
        HStack(spacing: 2) {
            if entry.isFile {
                Button { download([entry]) } label: {
                    Group {
                        if busy { ProgressView().controlSize(.mini) } else { Image(systemName: "arrow.down.to.line") }
                    }
                    .frame(width: 26, height: 26)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(busy)
                .help("Download")
                .accessibilityLabel("Download \(entry.name)")
            }
            Menu { rowMenu(menuIDs(entry)) } label: {
                Image(systemName: "ellipsis")
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .frame(width: 26, height: 26)
            .help("More")
            .accessibilityLabel("More for \(entry.name)")
        }
        .foregroundStyle(.secondary)
        .opacity(shown ? 1 : 0)
        .allowsHitTesting(shown)
    }

    private func download(_ entries: [DriveEntry]) {
        for entry in entries where !downloading.contains(entry.id) {
            downloading.insert(entry.id)
            Task {
                await model.download(entry)
                downloading.remove(entry.id)
            }
        }
    }

    /// A folder row's path, for what goes on in it; none while searching (docs/mocks/drive-mac-android-files-native ⑤).
    private func activityPath(_ entry: DriveEntry) -> String? {
        guard entry.isFolder, !model.searching, let here = model.folderPath(of: model.folderID) else { return nil }
        return (here == "/" ? "" : here) + "/" + entry.name
    }

    /// The end of a folder's Name cell: the iPhone's line and a pie that fills while a sync or upload runs, or the
    /// red line and an amber ▲ that opens the sync's details while its failures wait (⑤ ⑥).
    @ViewBuilder
    private func activityMark(_ activity: DriveLogic.FolderActivity, path: String) -> some View {
        switch activity {
        // A narrow column keeps the folder's name whole: the line goes, its pie or ▲ stays (and carries it as help).
        case .running(let line, let fraction):
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    Text(line).font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text3).lineLimit(1).fixedSize()
                    runningMark(fraction)
                }
                runningMark(fraction)
            }
            .help(line)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(line)
        case .failed(let line):
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    Text(line).font(.orbitMeta).foregroundStyle(.red).lineLimit(1).fixedSize()
                    failedMark(line, path: path)
                }
                failedMark(line, path: path)
            }
        }
    }

    @ViewBuilder
    private func runningMark(_ fraction: Double?) -> some View {
        if let fraction {
            ZStack {
                Circle().fill(Color.secondary.opacity(0.2))
                DrivePie(fraction: max(0.03, fraction)).fill(OrbitTokens.Palette.brand)
            }
            .frame(width: 14, height: 14)
        } else {
            ProgressView().controlSize(.mini)
        }
    }

    private func failedMark(_ line: String, path: String) -> some View {
        Button { syncDetails = model.syncNeedingHandling(atPath: path) } label: {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        }
        .buttonStyle(.plain)
        .help("\(line) · \(DriveLogic.activityDetails)")
        .accessibilityLabel(DriveLogic.activityDetails)
        .accessibilityIdentifier("drive-activity-\(path)")
    }

    /// The right-click and ⋯ menu, the web's items in the web's order (board drive-mac-web-list ②): Open, Download,
    /// Share Link… | Rename, Move to…, New Folder Here | Move to Trash; a search's row has no Rename or New Folder Here,
    /// and its Open shows it where it lives. Several rows: Download N files, Move N items to… | Move N items to Trash.
    @ViewBuilder
    private func rowMenu(_ ids: Set<String>) -> some View {
        let entries = model.rows.filter { ids.contains($0.id) }
        if entries.count == 1, let entry = entries.first {
            Button("Open") { openFromMenu(entry) }
            if entry.isFile {
                Button("Download") { download([entry]) }
                Button("Share Link…") { sharing = entry }
            }
            Divider()
            if !model.searching { Button("Rename") { beginRename(entry) } }
            Button("Move to…") { moving = [entry.id] }
            if !model.searching { Button("New Folder Here") { Task { await newFolder() } } }
            Divider()
            Button("Move to Trash", role: .destructive) { Task { await model.moveToTrash([entry.id]) } }
        } else if entries.count > 1 {
            let files = entries.filter(\.isFile)
            if !files.isEmpty {
                Button("Download \(DriveLogic.files(files.count))") { download(files) }
            }
            Button("Move \(DriveLogic.items(entries.count)) to…") { moving = entries.map(\.id) }
            Divider()
            Button("Move \(DriveLogic.items(entries.count)) to Trash", role: .destructive) {
                Task { await model.moveToTrash(entries.map(\.id)) }
            }
        } else if !model.searching {
            Button("New Folder") { Task { await newFolder() } }
        }
    }

    /// The menu's Open: a folder opens; a video plays in the viewer; another file shows its details (the preview is there), or, from a search, where it lives.
    private func openFromMenu(_ entry: DriveEntry) {
        app.driveChat?.opened(entry.id)
        if entry.isFolder {
            model.open(folder: entry.id)
        } else if DriveLogic.isViewable(entry) {
            model.view(entry)
        } else if model.searching {
            model.reveal(entry)
        } else {
            overlayClosedFor = nil
            model.selection = [entry.id]
        }
    }

    /// The page's head, as the web's: "Drive" at 20 semibold with the storage pill from 90% full, the search field,
    /// New folder, Upload and the brand Agents button that opens the chat. The keyboard
    /// shortcuts ride on these buttons; Share Link and Move to Trash stay in a row's menu (⌘⌫ deletes the selection).
    private var header: some View {
        HStack(spacing: 8) {
            title
                .layoutPriority(1)
            storagePill.fixedSize()
            Spacer(minLength: 12)
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                TextField("Search Drive", text: $model.searchText)
                    .textFieldStyle(.plain)
                    .font(.orbitListTitle)
                    .focused($searchFocused)
            }
            .padding(.horizontal, 10)
            .frame(minWidth: 120, maxWidth: 280)
            .frame(height: 32)
            // The text field is one line tall in a 32pt box; a plain button behind it puts the caret in it from the
            // box's left end (the magnifier) too. Over the field's own width, the box's top and bottom rows (y 38.25 and
            // 69.5 in the press probe, runs 47229670410 and 47245376517) still take no press: the field's AppKit host
            // drops it, and buttons in front, SwiftUI or AppKit, did not change that (owner ruling E, 2026-12-03).
            .background(
                Button { searchFocused = true } label: { Color.clear.contentShape(Rectangle()) }
                    .buttonStyle(.plain)
                    .accessibilityHidden(true)
            )
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
            if model.trayShown {
                Button { showTray.toggle() } label: {
                    DriveProgressRing(fraction: DriveLogic.trayTotals(model.uploads, model.syncs).fraction,
                                      finished: DriveLogic.trayTotals(model.uploads, model.syncs).allFinished)
                }
                .buttonStyle(.plain)
                .help("Uploads")
                .accessibilityLabel("Uploads")
                .accessibilityIdentifier("drive-uploads")
                .popover(isPresented: $showTray, arrowEdge: .bottom) {
                    DriveUploadsPopover(model: model)
                }
            }
            // A narrow column (the chat open) keeps the buttons' glyphs and drops their words. Measured before the
            // search field, which gives way first, as the web's does: beside the storage pill the words still fit.
            ViewThatFits(in: .horizontal) {
                headButtons(compact: false)
                headButtons(compact: true)
            }
            .layoutPriority(1)
        }
        // The 44pt band centred on this 32pt head row, which starts 5 under the web's page top
        // (`MacChromeLayout.webPageTop`): 4 lower than the web's 34pt row, as owner ruling E (2026-12-03) accepted.
        // The 12 under it keeps the list on the web's line.
        .frame(height: MacChromeLayout.panelHeaderHeight)
        .padding(.vertical, -MacChromeLayout.bandOverhang(onRow: 32))
        .padding(.leading, MacChromeLayout.headerLeading(collapsed: macSidebarCollapsed,
                                                         fullScreen: macWindowFullScreen))
        .padding(.trailing, OrbitTokens.Space.paneGutter)
        .padding(.top, MacChromeLayout.webPageTop + 5)
        .padding(.bottom, 12)
        // The selection's trash shortcut, without a toolbar button to carry it.
        .background {
            Button("") { Task { await model.moveToTrash(Array(model.selection)) } }
                .keyboardShortcut(.delete, modifiers: .command)
                .disabled(model.selection.isEmpty)
                .opacity(0)
                .accessibilityHidden(true)
        }
    }

    /// The title's path, as the web's (board drive-mac-web-list ③); before the path is known, the folder's name.
    private var crumbs: [DriveLogic.TitleCrumb] {
        if model.folderID != nil, model.shownFolderPath == nil {
            return [DriveLogic.TitleCrumb(text: model.folderTitle, target: .none, current: true)]
        }
        return DriveLogic.titleCrumbs(model.shownFolderPath)
    }

    /// "Drive / Video / MP4"; where it does not fit, "Drive / … / Show / MP4", then the folder's name cut short.
    private var title: some View {
        let whole = crumbs
        let short = DriveLogic.shortTitleCrumbs(whole)
        return ViewThatFits(in: .horizontal) {
            crumbRow(whole, cut: false)
            crumbRow(short, cut: false)
            crumbRow(short, cut: true)
            // A narrow pane: the folder's name alone, cut short.
            crumbRow(Array(whole.suffix(1)), cut: true)
        }
        .font(.orbitPageTitle)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("drive-title")
    }

    private func crumbRow(_ crumbs: [DriveLogic.TitleCrumb], cut: Bool) -> some View {
        HStack(spacing: 0) {
            ForEach(Array(crumbs.enumerated()), id: \.offset) { i, crumb in
                if i > 0 { Text(" / ").foregroundStyle(OrbitTokens.Palette.text3).fixedSize() }
                crumbView(crumb, cut: cut)
            }
        }
        .lineLimit(1)
    }

    @ViewBuilder
    private func crumbView(_ crumb: DriveLogic.TitleCrumb, cut: Bool) -> some View {
        let text = Text(crumb.text)
            .foregroundStyle(crumb.current ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
        switch crumb.target {
        case .root:
            Button { model.open(folder: nil) } label: { text }
                .buttonStyle(.plain).fixedSize().help("Open Drive")
        case .parent:
            Button { model.open(folder: model.listing?.folder.parentId) } label: { text }
                .buttonStyle(.plain).fixedSize().help("Open \(crumb.text)")
        case .none:
            if crumb.current && cut { text.truncationMode(.tail) } else { text.fixedSize() }
        }
    }

    /// The web's pill beside the title (docs/mocks/drive-mac-android-files-native ③): amber "Drive N% full", red "Drive full ·
    /// uploads stopped"; nothing below 90%. It opens Settings → Storage.
    @ViewBuilder private var storagePill: some View {
        if let alert = DriveLogic.storageAlert(model.usage) {
            let tint: Color = alert.full ? .red : .orange
            Button { app.openSettings(page: .storage) } label: {
                Text(alert.text)
                    .font(.orbitMeta.weight(.medium))
                    .foregroundStyle(tint)
                    .padding(.horizontal, 10)
                    .frame(height: 24)
                    .background(tint.opacity(0.1), in: Capsule())
                    .overlay(Capsule().strokeBorder(tint.opacity(0.45), lineWidth: 1))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("drive-storage-pill")
        }
    }

    private func headButtons(compact: Bool) -> some View {
        HStack(spacing: 8) {
            headButton("New folder", glyph: "folder.badge.plus", compact: compact) { Task { await newFolder() } }
                .keyboardShortcut("n", modifiers: [.command, .shift])
                .help("New Folder (⇧⌘N)")
                .disabled(model.searching)
            headButton("Upload", glyph: "square.and.arrow.up", compact: compact) { pickUploads() }
                .keyboardShortcut("u", modifiers: .command)
                .help("Upload (⌘U)")
            agentsButton(compact: compact)
        }
        .fixedSize()
    }

    private func headButton(_ title: String, glyph: String, compact: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: glyph).font(.orbitSubtext)
                if !compact { Text(title).font(.orbitSidebarLabel) }
            }
            .foregroundStyle(OrbitTokens.Palette.text1)
            .padding(.horizontal, 12)
            .frame(height: 32)
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }

    /// The brand "Agents" button: opens the Drive chat's column, or folds it away again.
    @ViewBuilder private func agentsButton(compact: Bool) -> some View {
        if let chat = app.driveChat {
            Button {
                if chat.presented { chat.closeByOwner() } else { chat.openFromButton(spaceID: DriveChatLogic.scope) }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "ellipsis.bubble").font(.orbitSubtext)
                    if !compact { Text("Agents").font(.orbitSidebarLabel.weight(.medium)) }
                }
                .foregroundStyle(Color.white)
                .padding(.horizontal, 14)
                .frame(height: 32)
                .background(OrbitTokens.Palette.brand, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Agents")
            .accessibilityLabel("Agents")
            .accessibilityIdentifier("drive-chat-fab")
        }
    }

    private var dropBand: some View {
        Text("Drop to upload to \(model.folderTitle)")
            .font(.orbitSubtext.weight(.medium))
            .foregroundStyle(Color.accentColor)
            .frame(maxWidth: .infinity, minHeight: 72)
            .background(Color.accentColor.opacity(0.06))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.accentColor, style: StrokeStyle(lineWidth: 1.5, dash: [5, 4])))
            .padding(8)
    }

    private func beginRename(_ entry: DriveEntry) {
        renameText = entry.name
        renaming = entry.id
        DispatchQueue.main.async { renameFocused = true }
    }

    private func commitRename(_ entry: DriveEntry) {
        let name = renameText
        renaming = nil
        Task { await model.rename(entry, to: name) }
    }

    private func newFolder() async {
        if let made = await model.newFolder() { beginRename(made) }
    }

    /// The Upload button: files and folders, any size.
    private func pickUploads() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        panel.prompt = "Upload"
        panel.message = "Files or folders, any size, to \(model.folderTitle)"
        guard panel.runModal() == .OK else { return }
        model.upload(panel.urls)
    }

    /// The file URLs a Finder drop carries.
    static func loadFileURLs(_ providers: [NSItemProvider], _ done: @escaping ([URL]) -> Void) {
        var urls: [URL] = []
        let group = DispatchGroup()
        let lock = NSLock()
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            group.enter()
            _ = provider.loadObject(ofClass: URL.self) { url, _ in
                if let url {
                    lock.lock()
                    urls.append(url)
                    lock.unlock()
                }
                group.leave()
            }
        }
        group.notify(queue: .main) { if !urls.isEmpty { done(urls) } }
    }
}

/// The web's folder tree, left of the list: Drive and the folders under it, each opening on its chevron, the folder on
/// show lit in the brand tint. Children are read when a node opens (`DriveModel.folders(in:)`) and again when a write
/// changes something.
private struct DriveTreeColumn: View {
    let model: DriveModel
    /// `.files-tree`'s left padding: 16 in a window up to 1500 wide, else 24.
    let leading: CGFloat
    let drag: DriveDragState

    var body: some View {
        ScrollView {
            // Its first row level with the web's (`.files-tree`), right under the head; 6 at its right, as the web's.
            DriveTreeNode(model: model, id: nil, name: DriveLogic.title, depth: 0, startsOpen: true, drag: drag)
                .padding(.leading, leading)
                .padding(.trailing, 6)
                .padding(.bottom, 8)
        }
        .accessibilityIdentifier("drive-tree")
    }
}

private struct DriveTreeNode: View {
    let model: DriveModel
    /// The folder's id; nil is the root.
    let id: String?
    let name: String
    let depth: Int
    var startsOpen = false
    let drag: DriveDragState

    @State private var open: Bool?
    @State private var children: [DriveEntry]?

    private var isOpen: Bool { open ?? startsOpen }
    private var lit: Bool { model.folderID == id }

    var body: some View {
        // The web's 34pt rows, touching: 6 + 14 a level, the chevron's 16 (kept, unseen, on a folder without subfolders,
        // as the web's `.files-tree-toggle[hidden]` keeps it), 8, the 16 pt icon, 8, the name.
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Button { open = !isOpen } label: {
                    Image(systemName: isOpen ? "chevron.down" : "chevron.right")
                        .font(.orbitChevronFine)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .frame(width: 16, height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .opacity(children?.isEmpty == true ? 0 : 1)
                .accessibilityLabel(isOpen ? "Collapse" : "Expand")
                Button { model.open(folder: id) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "folder")
                            .font(.orbitSidebarIcon)
                            .foregroundStyle(lit ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                            .frame(width: 16)
                        Text(name)
                            .font(.orbitListTitle)
                            .foregroundStyle(lit ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .padding(.trailing, 8)
                    .frame(height: 34)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.leading, CGFloat(depth) * 14 + 6)
            .background(lit ? OrbitTokens.Palette.brandTint : Color.clear,
                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
            // The root is the drive itself and never moves; every other folder can be dragged onto another.
            .driveDragSource(rowID: id ?? "", title: name, ids: [id].compactMap { $0 }, drag: drag)
            .driveDropTarget(folderID: id, enabled: true, folderName: name, drag: drag, model: model)
            if isOpen, let children {
                ForEach(children) { folder in
                    DriveTreeNode(model: model, id: folder.id, name: folder.name, depth: depth + 1, drag: drag)
                }
            }
        }
        // The children are read once the node is shown, then again after each write the app made.
        .task(id: model.changes) {
            children = await model.folders(in: id)?.children
        }
    }
}

/// Fits the Drive table's columns to its width whenever `key` changes (the pane's width, a column shown or hidden):
/// the AppKit table under SwiftUI's `Table` left its columns at their first widths, so a narrower pane or a column
/// coming back pushed Size and Modified out of sight behind a sideways scroller.
private struct DriveTableFit: NSViewRepresentable {
    let key: String

    func makeNSView(context: Context) -> NSView { NSView(frame: .zero) }

    func updateNSView(_ view: NSView, context: Context) {
        guard context.coordinator.key != key else { return }
        context.coordinator.key = key
        DispatchQueue.main.async {
            guard let table = Self.nearestTable(from: view) else { return }
            // Name takes what the other columns leave, as the web's list; the list never scrolls sideways.
            table.columnAutoresizingStyle = .firstColumnOnlyAutoresizingStyle
            table.enclosingScrollView?.hasHorizontalScroller = false
            let clip = table.enclosingScrollView?.contentView.bounds.width ?? table.frame.width
            // The columns after Name start at the web's widths (Size 96, Modified 120; Last written by
            // clamp(160px, 100cqw - 528px, 340px)); SwiftUI left them at their minimums.
            for column in table.tableColumns.dropFirst() where !column.isHidden && column.maxWidth < 10_000 {
                column.width = column.title == "Last written by"
                    ? min(column.maxWidth, max(column.minWidth, clip - 528)) : column.maxWidth
            }
            table.sizeToFit()
            // Name stops at its minimum; the columns after it then give way, so nothing scrolls sideways.
            var over = table.frame.width - clip
            for column in table.tableColumns.dropFirst() where !column.isHidden && over > 0 {
                let cut = min(over, column.width - column.minWidth)
                column.width -= cut
                over -= cut
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator {
        var key = ""
    }

    /// The table this view sits behind: of the window's tables, the one whose scroll view covers most of this view's
    /// frame (the sidebar's list is a table too, so the first one found is not enough).
    private static func nearestTable(from view: NSView) -> NSTableView? {
        guard let root = view.window?.contentView else { return nil }
        let mine = view.convert(view.bounds, to: nil)
        var best: (table: NSTableView, area: CGFloat)?
        func walk(_ node: NSView) {
            if let table = node as? NSTableView {
                let frame = (table.enclosingScrollView ?? table).convert((table.enclosingScrollView ?? table).bounds, to: nil)
                let overlap = frame.intersection(mine)
                let area = overlap.isNull ? 0 : overlap.width * overlap.height
                if area > (best?.area ?? 0) { best = (table, area) }
            }
            for sub in node.subviews { walk(sub) }
        }
        walk(root)
        return best?.table
    }
}

/// A marked row's cell: the light green ground runs under the whole row, past the cell's own insets.
private struct MarkedCell: ViewModifier {
    let marked: Bool

    func body(content: Content) -> some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                if marked { Color.driveMarkedRow.padding(.horizontal, -8).padding(.vertical, -6) }
            }
    }
}

extension UTType {
    /// A Drive row in flight: the app's own type, so a text drag or a file drop never reads one.
    static let orbitDriveRow = UTType(exportedAs: "app.orbit.drive-row", conformingTo: .data)
}

/// What a Drive row carries when dragged: the ids of the rows it moves (the selection when it is one of them).
enum DriveDrag {
    static func data(_ ids: [String]) -> Data { (try? JSONEncoder().encode(ids)) ?? Data() }
    static func ids(_ data: Data) -> [String] { (try? JSONDecoder().decode([String].self, from: data)) ?? [] }

    /// The ids a drop carries, read from its first provider.
    static func ids(_ providers: [NSItemProvider]) async -> [String] {
        guard let provider = providers.first else { return [] }
        let data: Data? = await withCheckedContinuation { done in
            provider.loadDataRepresentation(forTypeIdentifier: UTType.orbitDriveRow.identifier) { data, _ in
                done.resume(returning: data)
            }
        }
        return data.map(ids) ?? []
    }
}

/// The row drag in flight: what it carries, and the folder under the pointer that would take it. A drag
/// session tells its source nothing while it runs, so the button is polled; a drop, or the button going up
/// anywhere, ends it and undims the rows (SessionDragState's own way of ending a drag).
@Observable
@MainActor
final class DriveDragState {
    struct Target: Equatable {
        let folderID: String?
    }

    private(set) var ids: [String] = []
    /// The target under the pointer, while it would take the drop — the one that lights up.
    var hover: Target?

    @ObservationIgnored private var timer: Timer?

    func begin(_ ids: [String]) {
        self.ids = ids
        hover = nil
        timer?.invalidate()
        let timer = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard NSEvent.pressedMouseButtons & 1 != 0 else {
                    self?.end()
                    return
                }
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    func end() {
        ids = []
        hover = nil
        timer?.invalidate()
        timer = nil
    }
}

/// A folder row — in the list or the tree — as a place to drop a Drive row.
private struct DriveDropDelegate: DropDelegate {
    let target: DriveDragState.Target
    let folderName: String
    let drag: DriveDragState
    let model: DriveModel

    private func takes(_ info: DropInfo) -> Bool {
        info.hasItemsConforming(to: [.orbitDriveRow]) && !drag.ids.isEmpty
    }

    func validateDrop(info: DropInfo) -> Bool { takes(info) }

    func dropEntered(info: DropInfo) {
        if takes(info) { drag.hover = target }
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: takes(info) ? .move : .forbidden)
    }

    func dropExited(info: DropInfo) {
        if drag.hover == target { drag.hover = nil }
    }

    func performDrop(info: DropInfo) -> Bool {
        guard takes(info) else { return false }
        let ids = drag.ids
        let providers = info.itemProviders(for: [.orbitDriveRow])
        drag.end()
        Task { @MainActor in
            let carried = providers.isEmpty ? ids : await DriveDrag.ids(providers)
            await model.move(carried.isEmpty ? ids : carried, into: target.folderID, folderName: folderName)
        }
        return true
    }
}

extension View {
    /// A Drive row that can be picked up and dropped on a folder: the compact card follows the pointer and
    /// the rows it carries dim in place, as a dragged session row does.
    @ViewBuilder
    func driveDragSource(rowID: String, title: String, ids: [String], drag: DriveDragState?) -> some View {
        if let drag, !ids.isEmpty {
            self
                .onDrag {
                    drag.begin(ids)
                    let provider = NSItemProvider()
                    provider.registerDataRepresentation(forTypeIdentifier: UTType.orbitDriveRow.identifier,
                                                        visibility: .ownProcess) { done in
                        done(DriveDrag.data(ids), nil)
                        return nil
                    }
                    return provider
                } preview: {
                    SessionDragPreview(title: title)
                }
                .opacity(drag.ids.contains(rowID) ? 0.5 : 1)
        } else {
            self
        }
    }

    /// A folder row, or the tree's Drive row, as a place to drop a Drive row.
    @ViewBuilder
    func driveDropTarget(folderID: String?, enabled: Bool, folderName: String, drag: DriveDragState,
                         model: DriveModel) -> some View {
        let target = DriveDragState.Target(folderID: folderID)
        if enabled {
            self
                .background {
                    if drag.hover == target {
                        RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                            .fill(OrbitTokens.Palette.brandTint)
                            .overlay {
                                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                                    .strokeBorder(OrbitTokens.Palette.brand, lineWidth: 1.5)
                            }
                    }
                }
                .onDrop(of: [.orbitDriveRow],
                        delegate: DriveDropDelegate(target: target, folderName: folderName, drag: drag, model: model))
        } else {
            self
        }
    }
}

/// "You", "An agent on Orbit Cloud", or "Agent in <session>" as a link to that session (rule 6).
struct DriveWriterLabel: View {
    let model: DriveModel
    let writer: DriveWriter

    var body: some View {
        let name = model.writerName(writer)
        if let session = DriveLogic.writerSession(writer) {
            Button(name) { model.openSession?(session) }
                .buttonStyle(.link)
                .lineLimit(1)
                .help("Open the session")
        } else {
            Text(name).foregroundStyle(.secondary).lineLimit(1)
        }
    }
}

/// A pie filled to `fraction`, from twelve o'clock: a folder row's sync or upload (docs/mocks/drive-mac-android-files-native ⑤).
struct DrivePie: Shape {
    var fraction: Double

    func path(in rect: CGRect) -> Path {
        var path = Path()
        let centre = CGPoint(x: rect.midX, y: rect.midY)
        path.move(to: centre)
        path.addArc(center: centre, radius: min(rect.width, rect.height) / 2, startAngle: .degrees(-90),
                    endAngle: .degrees(-90 + 360 * min(1, fraction)), clockwise: false)
        path.closeSubpath()
        return path
    }
}

/// The toolbar's ring: how much of every upload and sync is in.
struct DriveProgressRing: View {
    let fraction: Double
    let finished: Bool

    var body: some View {
        ZStack {
            Circle().stroke(Color.secondary.opacity(0.3), lineWidth: 2.5)
            Circle()
                .trim(from: 0, to: finished ? 1 : max(0.02, fraction))
                .stroke(finished ? Color.green : Color.accentColor, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                .rotationEffect(.degrees(-90))
            if finished {
                Image(systemName: "checkmark").font(.orbitMeta.weight(.bold)).foregroundStyle(.green)
            }
        }
        .frame(width: 16, height: 16)
    }
}

// MARK: - the inspector

private struct DriveInspector: View {
    let model: DriveModel
    /// Off in the video viewer's details, where the video plays beside them.
    var showsPreview = true
    @State private var sharing: (entry: DriveEntry, moveToCurrent: Bool)?

    var body: some View {
        Group {
            if let entry = model.inspected {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if entry.isFile && showsPreview { DrivePreviewBox(model: model, entry: entry) }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(entry.name).font(.headline).textSelection(.enabled)
                            Text(kindLine(entry)).font(.orbitLabel).foregroundStyle(.secondary)
                        }
                        facts(entry)
                        actions(entry)
                    }
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .task(id: "\(entry.id):\(entry.currentVersionId ?? ""):\(entry.seq)") { await model.inspect(entry) }
            } else {
                ContentUnavailableView(model.selection.count > 1 ? DriveLogic.items(model.selection.count) : "No selection",
                                       systemImage: "doc.text.magnifyingglass",
                                       description: Text(model.selection.count > 1 ? "" : "Select a file to see it here."))
            }
        }
        .sheet(item: Binding(get: { sharing.map { ShareRequest(entry: $0.entry, moveToCurrent: $0.moveToCurrent) } },
                             set: { sharing = $0.map { ($0.entry, $0.moveToCurrent) } })) { request in
            DriveShareSheet(model: model, entry: request.entry, moveToCurrent: request.moveToCurrent)
        }
        .accessibilityIdentifier("drive-inspector")
    }

    private struct ShareRequest: Identifiable {
        let entry: DriveEntry
        let moveToCurrent: Bool
        var id: String { entry.id }
    }

    private func kindLine(_ entry: DriveEntry) -> String {
        var line = DriveLogic.kindLine(entry)
        if case .data(let data)? = model.preview(for: entry),
           DriveLogic.preview(name: entry.name, size: entry.sizeBytes) == .picture,
           let rep = NSBitmapImageRep(data: data) {
            line += " · \(rep.pixelsWide) × \(rep.pixelsHigh)"
        }
        return line
    }

    @ViewBuilder
    private func facts(_ entry: DriveEntry) -> some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 10, verticalSpacing: 6) {
            GridRow {
                label("Last written")
                Text(DriveLogic.formatWhenLong(entry.lastWriter.at ?? entry.mtime))
            }
            GridRow {
                label("By")
                DriveWriterLabel(model: model, writer: entry.lastWriter)
            }
            GridRow {
                label("Path")
                Text(DriveLogic.displayPath(model.entryDetails[entry.id]?.path) ?? "…")
                    .textSelection(.enabled)
                    .foregroundStyle(.secondary)
            }
            if entry.isFile {
                GridRow {
                    label("Earlier")
                    earlier(entry)
                }
            }
            if let link = model.link(of: entry) {
                GridRow {
                    label("Shared")
                    HStack(spacing: 6) {
                        Text(DriveLogic.sharedLine(link))
                        if !link.root.pinnedIsCurrent {
                            Button("Share This Version") { sharing = (entry, true) }.buttonStyle(.link)
                        }
                    }
                }
            }
        }
        .font(.orbitLabel)
    }

    private func label(_ text: String) -> some View {
        Text(text).foregroundStyle(.secondary).gridColumnAlignment(.leading)
    }

    @ViewBuilder
    private func earlier(_ entry: DriveEntry) -> some View {
        let versions = model.earlierVersions(of: entry)
        if versions.isEmpty {
            Text(DriveLogic.earlierVersions(0))
        } else {
            Menu(DriveLogic.earlierVersions(versions.count)) {
                ForEach(versions) { version in
                    Menu("\(DriveLogic.formatWhenLong(version.createdAt)) · \(DriveLogic.formatSize(version.sizeBytes)) · \(model.writerName(version.writer))") {
                        Button("Restore as Current") { Task { await model.restoreVersion(version, asCopy: false) } }
                        Button("Restore as Copy") { Task { await model.restoreVersion(version, asCopy: true) } }
                        Button("Download") { Task { await model.download(entry, version: version) } }
                    }
                }
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
        }
    }

    @ViewBuilder
    private func actions(_ entry: DriveEntry) -> some View {
        HStack {
            if entry.isFile {
                Button("Download") { Task { await model.download(entry) } }
                Button("Share Link…") { sharing = (entry, false) }
                    .buttonStyle(.borderedProminent)
            } else {
                Button("Open") { model.open(folder: entry.id) }
            }
        }
        .controlSize(.small)
    }
}

/// A picture drawn, a Markdown file rendered as the phone renders it (01-ios frame 5), text as it is written.
private struct DrivePreviewBox: View {
    let model: DriveModel
    let entry: DriveEntry

    var body: some View {
        let kind = DriveLogic.preview(name: entry.name, size: entry.sizeBytes)
        Group {
            if kind == .video, DriveLogic.playsHere(entry.name) {
                // The video plays in the full-window viewer; here, the button that opens it.
                Button { model.view(entry) } label: {
                    Image(systemName: "play.circle.fill")
                        .font(.system(size: 44))
                        .foregroundStyle(.white.opacity(0.9))
                        .frame(maxWidth: .infinity)
                        .frame(height: 140)
                        .background(Color.black, in: RoundedRectangle(cornerRadius: 8))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("Play")
                .accessibilityLabel("Play")
                .accessibilityIdentifier("drive-video-play")
            } else if kind == .video {
                DriveVideoBox(model: model, entry: entry).id("\(entry.id):\(entry.currentVersionId ?? "")")
            } else {
            switch model.preview(for: entry) {
            case .data(let data)?:
                content(kind, data)
            case .failed?:
                placeholder("Couldn't load the preview.")
            case .loading?:
                ProgressView().frame(maxWidth: .infinity, minHeight: 120)
            case nil:
                if kind == .none { icon } else { ProgressView().frame(maxWidth: .infinity, minHeight: 120) }
            }
            }
        }
        .accessibilityIdentifier("drive-preview")
    }

    @ViewBuilder
    private func content(_ kind: DriveLogic.Preview, _ data: Data) -> some View {
        switch kind {
        case .picture:
            if let image = NSImage(data: data) {
                Image(nsImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity, maxHeight: 240)
                    .background(Color.black.opacity(0.85), in: RoundedRectangle(cornerRadius: 8))
                    .clipShape(RoundedRectangle(cornerRadius: 8))
            } else {
                placeholder("Couldn't load the preview.")
            }
        case .markdown:
            ScrollView {
                MarkdownView(source: String(decoding: data, as: UTF8.self))
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxHeight: 420)
            .background(.background, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.separator))
        case .html:
            HTMLPreviewWebView(html: String(decoding: data, as: UTF8.self), allowsScripts: false)
                .frame(maxWidth: .infinity, minHeight: 280, maxHeight: 360)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.separator))
        case .text:
            ScrollView {
                Text(model.previewText(for: entry, data: data))
                    .font(.orbitMono)
                    .textSelection(.enabled)
                    .multilineTextAlignment(.leading)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .topLeading)
            }
            .frame(maxHeight: 320)
            .background(.background, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.separator))
        case .pdf, .video, .none:
            icon
        }
    }

    private var icon: some View {
        Image(systemName: DriveLogic.systemImage(entry))
            .font(.orbitHeroGlyph)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, minHeight: 120)
            .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
    }

    private func placeholder(_ text: String) -> some View {
        Text(text).font(.orbitLabel).foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 80)
    }
}

/// A video where the inspector draws a picture (board drive-video-player 02 ③, Q3 A): AVKit's own player, streamed
/// from a play URL in ranges, with its button to fill the screen. One AVPlayer can't open (an .mkv or .webm) says so,
/// with Open in… listing the apps that open it (IINA, VLC), which stream the same URL, and Download.
private struct DriveVideoBox: View {
    let model: DriveModel
    let entry: DriveEntry
    /// In the full-window viewer: it plays at once, fills the stage, and its card sits light on the dark.
    var inViewer = false
    @State private var url: URL?
    @State private var player: AVPlayer?
    @State private var failed = false
    @State private var attempt = 0
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Group {
            if !DriveLogic.playsHere(entry.name) {
                card(DriveLogic.videoUnplayable(on: "This Mac"), DriveLogic.videoUnplayableNote(entry.name), retry: false)
            } else if failed {
                card(DriveLogic.videoFailed, DriveLogic.videoFailedNote, retry: true)
            } else if let player {
                DrivePlayerView(player: player, focused: inViewer)
                    .aspectRatio(16 / 9, contentMode: .fit)
                    .frame(maxWidth: .infinity, maxHeight: inViewer ? .infinity : nil)
                    .background(Color.black, in: RoundedRectangle(cornerRadius: 8))
                    .clipShape(RoundedRectangle(cornerRadius: 8))
            } else {
                ProgressView().controlSize(inViewer ? .large : .regular)
                    .frame(maxWidth: .infinity, minHeight: 120)
            }
        }
        .task(id: attempt) { await load() }
        .onDisappear { player?.pause(); player = nil }
        .accessibilityIdentifier("drive-video")
    }

    private func load() async {
        failed = false
        url = await model.playURL(entry)
        guard DriveLogic.playsHere(entry.name) else { return }
        guard let url else { failed = true; return }
        let item = AVPlayerItem(url: url)
        player = AVPlayer(playerItem: item)
        if inViewer { player?.play() }
        // Nothing plays until asked; a file AVPlayer can't decode, or bytes that never came, end the item as failed.
        for await status in item.publisher(for: \.status).values where status == .failed {
            failed = true
            player = nil
            return
        }
    }

    private func card(_ title: String, _ note: String, retry: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline)
            Text(note).font(.orbitLabel).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                if retry { Button(DriveLogic.tryAgain) { attempt += 1 } }
                if let url { openIn(url) }
                Button(DriveLogic.downloadSized(entry.sizeBytes)) { Task { await model.download(entry) } }
                    .accessibilityIdentifier("drive-video-download")
            }
            .controlSize(.small)
        }
        // The viewer's words are white on the dark; the card's own are the page's, light or dark.
        .foregroundStyle(inViewer ? AnyShapeStyle(Color.black) : AnyShapeStyle(.primary))
        .padding(inViewer ? 20 : 12)
        .frame(maxWidth: inViewer ? 460 : .infinity, alignment: .leading)
        .background(inViewer ? AnyShapeStyle(Color.white) : AnyShapeStyle(.quaternary.opacity(0.4)),
                    in: RoundedRectangle(cornerRadius: inViewer ? 12 : 8))
        .environment(\.colorScheme, inViewer ? .light : colorScheme)
        .accessibilityIdentifier("drive-video-card")
    }

    /// The apps that say they open this kind of video, each handed the play URL, which it streams.
    private func openIn(_ url: URL) -> some View {
        let type = UTType(filenameExtension: (entry.name as NSString).pathExtension) ?? .movie
        let apps = NSWorkspace.shared.urlsForApplications(toOpen: type)
        return Menu(DriveLogic.openIn) {
            ForEach(apps, id: \.self) { app in
                Button(FileManager.default.displayName(atPath: app.path)) {
                    NSWorkspace.shared.open([url], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration())
                }
            }
            if apps.isEmpty { Text("No app on this Mac opens it") }
        }
        .fixedSize()
        .accessibilityIdentifier("drive-video-open-in")
    }
}

/// Tells a plain click on a folder's or a previewable file's row from a drag or a ⇧ or ⌘ click. The table selects on
/// the press, so the row opens when that press lets go without moving; a selection by the keyboard or a modified click
/// opens nothing.
@MainActor
final class DriveClickToPlay {
    private var monitor: Any?

    func armed(_ open: @escaping @MainActor () -> Void) {
        disarm()
        // The type first: AppKit raises on `clickCount` for any event but a mouse one (a key press, the arrow keys).
        guard let event = NSApp.currentEvent, event.type == .leftMouseDown || event.type == .leftMouseUp,
              event.clickCount == 1,
              event.modifierFlags.intersection([.shift, .command, .control, .option]).isEmpty else { return }
        if event.type == .leftMouseUp { open(); return }
        let start = event.locationInWindow
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseUp, .leftMouseDragged]) { [weak self] next in
            MainActor.assumeIsolated {
                if next.type == .leftMouseDragged {
                    if hypot(next.locationInWindow.x - start.x, next.locationInWindow.y - start.y) > 4 { self?.disarm() }
                } else {
                    self?.disarm()
                    open()
                }
            }
            return next
        }
    }

    func disarm() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }
}

/// A video opened from the list (board drive-mac-video-play, Q2 A): the whole window, as the web's `DriveViewer`. The
/// player plays at once; ‹ › (and ← →) step through every file of the folder the viewer can show, as the web's do, and
/// the counter counts them all; under it, the name and who wrote it; the pill holds Download, Share Link… and the
/// details. Esc or ✕ closes it and the row stays selected. A video this Mac's player can't open (.mkv, .webm) shows its
/// card here: the owner's 12-12 ruling keeps the Mac to the formats it plays itself.
struct DriveFileViewer: View {
    let model: DriveModel
    @State private var details = false
    @State private var sharing: DriveEntry?

    var body: some View {
        let files = DriveLogic.viewerFiles(model.rows)
        let index = files.firstIndex { $0.id == model.viewing }
        HStack(spacing: 0) {
            VStack(spacing: 0) {
                HStack {
                    Spacer()
                    Button { model.viewing = nil } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 15, weight: .semibold))
                            .frame(width: 34, height: 34)
                            .overlay(Circle().strokeBorder(.white.opacity(0.85), lineWidth: 2))
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .keyboardShortcut(.cancelAction)
                    .help("Close")
                    .accessibilityLabel("Close")
                    .accessibilityIdentifier("drive-viewer-close")
                }
                .padding(.horizontal, 16)
                .padding(.top, 14)
                if let index {
                    let entry = files[index]
                    ZStack {
                        Group {
                            if DriveLogic.isVideo(entry.name) {
                                DriveVideoBox(model: model, entry: entry, inViewer: true)
                            } else {
                                DriveViewerPage(model: model, entry: entry)
                            }
                        }
                        .id("\(entry.id):\(entry.currentVersionId ?? "")")
                        .padding(.horizontal, 72)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        HStack {
                            step(-1, from: index, in: files)
                            Spacer()
                            step(1, from: index, in: files)
                        }
                        .padding(.horizontal, 16)
                    }
                    .padding(.top, 8)
                    VStack(spacing: 4) {
                        Text(DriveLogic.viewerCounter(index: index, total: files.count))
                            .font(.orbitLabel)
                            .foregroundStyle(.white.opacity(0.7))
                        Text(entry.name)
                            .font(.orbitListTitle.weight(.semibold))
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Text(DriveLogic.viewerMeta(entry, writer: model.writerName(entry.lastWriter)))
                            .font(.orbitLabel)
                            .foregroundStyle(.white.opacity(0.75))
                    }
                    .padding(.horizontal, 40)
                    .padding(.top, 14)
                    pill(entry)
                        .padding(.top, 12)
                        .padding(.bottom, 24)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .foregroundStyle(.white)
            if details, index != nil {
                DriveInspector(model: model, showsPreview: false)
                    .frame(width: 300)
                    .frame(maxHeight: .infinity)
                    .background(Color.white)
                    .environment(\.colorScheme, .light)
            }
        }
        .background(Color(red: 17 / 255, green: 17 / 255, blue: 20 / 255).opacity(0.96))
        .contentShape(Rectangle())
        // The file left the list (moved, deleted, another folder opened): the viewer closes.
        .onChange(of: index == nil, initial: true) { _, gone in if gone { model.viewing = nil } }
        .sheet(item: $sharing) { entry in DriveShareSheet(model: model, entry: entry, moveToCurrent: false) }
        .accessibilityIdentifier("drive-viewer")
    }

    private func step(_ by: Int, from index: Int, in files: [DriveEntry]) -> some View {
        let target = index + by
        let possible = files.indices.contains(target)
        return Button { if possible { model.view(files[target]) } } label: {
            Image(systemName: by < 0 ? "chevron.left" : "chevron.right")
                .font(.system(size: 16, weight: .semibold))
                .frame(width: 36, height: 36)
                .background(.white.opacity(0.14), in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(!possible)
        .opacity(possible ? 1 : 0.3)
        .keyboardShortcut(by < 0 ? .leftArrow : .rightArrow, modifiers: [])
        .help(by < 0 ? "Previous" : "Next")
        .accessibilityLabel(by < 0 ? "Previous" : "Next")
    }

    private func pill(_ entry: DriveEntry) -> some View {
        HStack(spacing: 4) {
            pillButton("arrow.down.to.line", "Download") { Task { await model.download(entry) } }
            pillButton("link", "Share Link…") { sharing = entry }
            pillButton("info.circle", details ? "Hide Details" : "Details") { details.toggle() }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(.white.opacity(0.12), in: Capsule())
    }

    private func pillButton(_ icon: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 15))
                .frame(width: 36, height: 30)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(label)
        .accessibilityLabel(label)
    }
}

/// A file other than a video in the full-window viewer, as the web's `DocumentPage`: a picture fills the stage, a
/// Markdown, text or web page reads on a white page, a PDF in PDFKit. One too large to draw says so, as on the web.
private struct DriveViewerPage: View {
    let model: DriveModel
    let entry: DriveEntry

    var body: some View {
        let kind = DriveLogic.preview(name: entry.name, size: entry.sizeBytes)
        Group {
            if kind == .none {
                note("Too large to preview (\(DriveLogic.formatSize(entry.sizeBytes))). Download it to open.")
            } else {
                switch model.preview(for: entry) {
                case .data(let data)?:
                    content(kind, data)
                case .failed?:
                    note("Couldn't load the preview.")
                case .loading?, nil:
                    ProgressView().controlSize(.large).tint(.white)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task { await model.loadPreview(entry) }
    }

    @ViewBuilder
    private func content(_ kind: DriveLogic.Preview, _ data: Data) -> some View {
        switch kind {
        case .picture:
            if let image = NSImage(data: data) {
                Image(nsImage: image).resizable().scaledToFit()
            } else {
                note("Couldn't load the picture.")
            }
        case .pdf:
            if let document = PDFDocument(data: data) {
                MacPdfKitRepresentable(document: document).clipShape(RoundedRectangle(cornerRadius: 6))
            } else {
                note("Couldn't load the preview.")
            }
        case .html:
            HTMLPreviewWebView(html: String(decoding: data, as: UTF8.self), allowsScripts: false)
                .frame(maxWidth: 960)
                .clipShape(RoundedRectangle(cornerRadius: 6))
        case .markdown, .text:
            ScrollView {
                Group {
                    if kind == .markdown {
                        MarkdownView(source: String(decoding: data, as: UTF8.self))
                    } else {
                        Text(String(decoding: data, as: UTF8.self))
                            .font(.orbitMono)
                            .textSelection(.enabled)
                            .multilineTextAlignment(.leading)
                    }
                }
                .padding(.horizontal, 40)
                .padding(.vertical, 32)
                .frame(maxWidth: .infinity, alignment: .topLeading)
            }
            .frame(maxWidth: 860)
            .background(Color.white, in: RoundedRectangle(cornerRadius: 6))
            .foregroundStyle(Color.black)
            .environment(\.colorScheme, .light)
        case .video, .none:
            EmptyView()
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.orbitLabel).foregroundStyle(.white.opacity(0.75))
    }
}

/// AVKit's player view: play, seek, volume, and the button to fill the screen.
private struct DrivePlayerView: NSViewRepresentable {
    let player: AVPlayer
    /// Takes the keyboard (the viewer's): Space plays and pauses. ← → stay the viewer's, which steps through videos.
    var focused = false

    func makeNSView(context: Context) -> AVPlayerView {
        let view = AVPlayerView()
        view.player = player
        view.controlsStyle = .inline
        view.showsFullScreenToggleButton = true
        if focused { DispatchQueue.main.async { view.window?.makeFirstResponder(view) } }
        return view
    }

    func updateNSView(_ view: AVPlayerView, context: Context) {
        if view.player !== player { view.player = player }
    }
}

// MARK: - Move

struct DriveMoveSheet: View {
    let model: DriveModel
    let ids: [String]
    @Environment(\.dismiss) private var dismiss
    /// The folders opened in the sheet, the root first.
    @State private var trail: [DriveEntry] = []
    @State private var children: [DriveEntry] = []
    @State private var loading = true

    private var moving: [DriveEntry] { model.rows.filter { ids.contains($0.id) } }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(moving.count == 1 ? "Move “\(moving[0].name)” to…" : "Move \(DriveLogic.items(ids.count)) to…")
                .font(.headline)
            HStack(spacing: 4) {
                Button { Task { await open(trail.count > 1 ? trail[trail.count - 2].id : nil, back: true) } } label: {
                    Image(systemName: "chevron.left")
                }
                .buttonStyle(.borderless)
                .disabled(trail.count <= 1)
                Text(trail.map { DriveLogic.folderTitle($0) }.joined(separator: " › "))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.head)
            }
            List {
                ForEach(children) { folder in
                    Button { Task { await open(folder.id, back: false) } } label: {
                        Label(folder.name, systemImage: "folder.fill")
                    }
                    .buttonStyle(.plain)
                    .disabled(ids.contains(folder.id))
                }
            }
            .frame(minHeight: 220)
            .overlay { if loading { ProgressView() } }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button("Move Here") {
                    let target = trail.last
                    dismiss()
                    Task { await model.move(ids, to: target) }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(!canMoveHere)
            }
        }
        .padding(20)
        .frame(width: 440)
        .task { await open(nil, back: false) }
    }

    private var canMoveHere: Bool {
        guard let here = trail.last else { return false }
        let ancestors = trail.map(\.id)
        return moving.contains { DriveLogic.canMove($0, into: here.id, ancestorsOfTarget: ancestors) }
    }

    private func open(_ id: String?, back: Bool) async {
        loading = true
        defer { loading = false }
        guard let read = await model.folders(in: id) else { return }
        if back {
            trail.removeLast()
        } else if trail.last?.id != read.folder.id {
            trail.append(read.folder)
        }
        children = read.children
    }
}

// MARK: - Share Link (D18, §9)

struct DriveShareSheet: View {
    let model: DriveModel
    let entry: DriveEntry
    let moveToCurrent: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var phase: Phase = .checking

    enum Phase {
        case checking
        case warn(DriveShareCheck)
        case sharing
        case shared(DriveShareLink, partialBytes: Int?)
        case failed(String)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(moveToCurrent ? DriveLogic.shareThisVersionTitle(entry.name) : DriveLogic.shareTitle(entry.name))
                .font(.headline)
            Text(DriveLogic.shareDescription).font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            content
            HStack {
                Spacer()
                buttons
            }
        }
        .padding(20)
        .frame(width: 460)
        .task { await start() }
        .accessibilityIdentifier("drive-share-sheet")
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .checking:
            HStack(spacing: 8) { ProgressView().controlSize(.small); Text(DriveLogic.checking) }
                .font(.orbitLabel).foregroundStyle(.secondary)
        case .sharing:
            HStack(spacing: 8) { ProgressView().controlSize(.small); Text(DriveLogic.making) }
                .font(.orbitLabel).foregroundStyle(.secondary)
        case .warn(let check):
            VStack(alignment: .leading, spacing: 8) {
                Label(DriveLogic.secretsHeading, systemImage: "exclamationmark.triangle.fill")
                    .font(.orbitSubtext.weight(.semibold))
                    .foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(check.warnings, id: \.self) { warning in
                        HStack {
                            Text(DriveLogic.shapeLabel(warning.kind))
                            Spacer()
                            Text("line \(warning.line)").font(.orbitMono).foregroundStyle(.secondary)
                        }
                    }
                }
                .padding(10)
                .background(.background, in: RoundedRectangle(cornerRadius: 6))
                if check.partial {
                    Text(DriveLogic.partialNote(check.checkedBytes)).font(.orbitLabel).foregroundStyle(.secondary)
                }
                Text(DriveLogic.secretsFoot).font(.orbitLabel).foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
            .accessibilityIdentifier("drive-share-warning")
        case .shared(let link, let partial):
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    TextField("Share link", text: .constant(model.publicURL(link).absoluteString))
                        .textFieldStyle(.roundedBorder)
                    Button(DriveLogic.copyLink) {
                        PlatformPasteboard.copyString(model.publicURL(link).absoluteString)
                        model.onToast?(DriveLogic.linkCopied, entry.name, .success, nil)
                    }
                }
                Text(DriveLogic.shareVersionNote).font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let partial {
                    Text(DriveLogic.partialNote(partial)).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
        case .failed(let message):
            Text("Couldn't share the file: \(message)").font(.orbitLabel).foregroundStyle(.red)
        }
    }

    @ViewBuilder
    private var buttons: some View {
        switch phase {
        case .warn(let check):
            // Share Anyway is not the default: Return cancels (board 03-mac ② 2).
            Button("Cancel", role: .cancel) { dismiss() }
                .keyboardShortcut(.defaultAction)
            Button(DriveLogic.shareAnyway) { Task { await share(after: check) } }
                .tint(.orange)
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("drive-share-anyway")
        case .shared(let link, _):
            Button(DriveLogic.stopSharing, role: .destructive) {
                Task {
                    await model.stopSharing(link, name: entry.name)
                    dismiss()
                }
            }
            Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
        case .failed:
            Button("Close") { dismiss() }.keyboardShortcut(.defaultAction)
        case .checking, .sharing:
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
        }
    }

    private func start() async {
        if !moveToCurrent, let link = model.link(of: entry), link.root.pinnedIsCurrent {
            phase = .shared(link, partialBytes: nil)
            return
        }
        do {
            let check = try await model.shareCheck(entry)
            if check.warnings.isEmpty {
                await share(after: check)
            } else {
                phase = .warn(check)
            }
        } catch {
            phase = .failed(APIClient.failureReason(error))
        }
    }

    private func share(after check: DriveShareCheck) async {
        phase = .sharing
        do {
            let answer = try await model.share(entry)
            let partial = answer.partial ? answer.checkedBytes : (check.partial ? check.checkedBytes : nil)
            phase = .shared(answer.link, partialBytes: partial)
        } catch {
            phase = .failed(APIClient.failureReason(error))
        }
    }
}

// MARK: - the uploads popover (03-mac ④, 01-ios 16-18)

struct DriveUploadsPopover: View {
    let model: DriveModel
    @State private var details: DriveSync?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(DriveLogic.trayTitle(model.uploads, model.syncs)).font(.orbitSubtext.weight(.semibold))
                Spacer()
                if DriveLogic.trayTotals(model.uploads, model.syncs).finished > 0 {
                    Button(DriveLogic.clearFinished) { model.clearFinished() }.buttonStyle(.link)
                }
            }
            .padding(12)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(model.syncs) { sync in
                        syncRow(sync)
                        Divider()
                    }
                    ForEach(model.uploads) { upload in
                        uploadRow(upload)
                        Divider()
                    }
                }
            }
            .frame(height: min(380, CGFloat(model.syncs.count + model.uploads.count) * 78))
        }
        .frame(width: 320)
        .sheet(item: $details) { sync in DriveSyncDetailsSheet(model: model, sync: sync) }
        .accessibilityIdentifier("drive-uploads-popover")
    }

    private func uploadRow(_ upload: DriveUploadItem) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Text(upload.name).font(.orbitLabel.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                Text("→ \(DriveLogic.uploadDestination(upload))").font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
                Spacer()
                switch upload.state {
                case .uploading, .queued:
                    Button("Pause") { model.pauseUpload(upload.id) }.buttonStyle(.link)
                case .paused:
                    Button("Resume") { model.resumeUpload(upload.id) }.buttonStyle(.link)
                case .failed:
                    Button("Remove") { model.cancelUpload(upload.id) }.buttonStyle(.link)
                case .done:
                    Image(systemName: "checkmark").foregroundStyle(.green).accessibilityLabel("Uploaded")
                }
            }
            if upload.state != .done && upload.state != .failed {
                ProgressView(value: Double(upload.percent), total: 100)
            }
            Text(DriveLogic.uploadStatus(upload)).font(.orbitMeta)
                .foregroundStyle(upload.state == .failed ? Color.red : .secondary)
            if upload.state == .paused {
                Button("Cancel Upload") { model.cancelUpload(upload.id) }.buttonStyle(.link).font(.orbitMeta)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private func syncRow(_ sync: DriveSync) -> some View {
        let title = DriveLogic.syncTitle(sync)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Text(title.source).font(.orbitLabel.weight(.semibold))
                Text("→ \(title.destination)").font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
                Spacer()
                if sync.running {
                    Label(DriveLogic.agentSync, systemImage: "cloud")
                        .font(.orbitMeta)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Color.accentColor.opacity(0.12), in: Capsule())
                        .foregroundStyle(Color.accentColor)
                } else if sync.status == "STOPPED" {
                    Text("Stopped").font(.orbitMeta).foregroundStyle(.secondary)
                } else if DriveLogic.syncHasFailures(sync) {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                        .accessibilityLabel("Synced with failures")
                } else {
                    Image(systemName: "checkmark").foregroundStyle(.green).accessibilityLabel("Synced")
                }
            }
            if sync.running || sync.status == "STOPPED" {
                if let fraction = DriveLogic.syncFraction(sync) {
                    ProgressView(value: fraction)
                } else {
                    ProgressView().progressViewStyle(.linear)
                }
            }
            HStack(spacing: 4) {
                Text(DriveLogic.syncStatus(sync, rate: model.syncRates[sync.id])).font(.orbitMeta)
                    .foregroundStyle(.secondary)
                if DriveLogic.syncHasFailures(sync) && (!sync.failed.isEmpty || sync.failedCount > 0) {
                    Button("Details…") { details = sync }.buttonStyle(.link).font(.orbitMeta)
                }
            }
            if (sync.running && sync.currentPath != nil) || sync.session != nil {
                HStack(spacing: 4) {
                    if sync.running, let path = sync.currentPath {
                        Text(path).font(.orbitMeta).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                    }
                    if let session = sync.session {
                        Button(session.title) { model.openSession?(session.id) }.buttonStyle(.link).font(.orbitMeta)
                    }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
        .onTapGesture { model.openSyncFolder(sync) }
    }
}

/// What an agent's sync could not send: each path with its error, and what to do next (01-ios frame 18).
private struct DriveSyncDetailsSheet: View {
    let model: DriveModel
    let sync: DriveSync
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(DriveLogic.syncDetailsTitle(sync)).font(.headline)
            Text(DriveLogic.syncDetailsSummary(sync)).font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            List {
                ForEach(sync.failed, id: \.self) { failure in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(failure.path).font(.orbitMono)
                        Text(failure.error).font(.orbitMeta).foregroundStyle(.secondary)
                    }
                }
            }
            .frame(minHeight: 140)
            if let more = DriveLogic.syncMoreFailures(sync) {
                Text(more).font(.orbitMeta).foregroundStyle(.secondary)
            }
            HStack {
                Spacer()
                if sync.destEntryId != nil {
                    Button(DriveLogic.openFolder(sync)) {
                        model.openSyncFolder(sync)
                        dismiss()
                    }
                }
                Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 480)
    }
}

// MARK: - Trash (inside Settings → Storage)

/// Trash as the web's `/drive/trash` draws it (docs/mocks/trash-redesign 01): "Storage / Trash" and Empty Trash, a line
/// under them, then the list under day headings (Name, Was in, By, Size, Deleted), one row per deletion, with the picked
/// row's facts beside it. The Mac opens it inside Settings → Storage (owner ruling 2026-12-04,
/// docs/mocks/drive-mac-android-files-native ⑨).
struct DriveTrashPane: View {
    let model: DriveModel
    let back: () -> Void
    @State private var deleting: DriveTrashGroup?
    @State private var emptying = false
    @State private var picked: Pick?
    @State private var open: Set<String> = []
    @State private var hovered: String?

    /// Which row is picked: a group, or one top item of a group of several.
    private struct Pick: Equatable {
        let groupID: String
        var itemID: String?
        var key: String { itemID.map { "\(groupID)/\($0)" } ?? groupID }
    }

    /// The Storage page's side padding, so going a step in and back keeps one left edge, as the web's two pages do.
    private static let inset = SettingsMacColumn.inset

    private var groups: [DriveTrashGroup] { model.trash ?? [] }
    private var pickedGroup: DriveTrashGroup? { groups.first { $0.id == picked?.groupID } }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            head
            if let error = model.trashError, model.trash == nil {
                Text("Couldn't read Trash: \(error)")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.error)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 72)
                Spacer(minLength: 0)
            } else if model.trash?.isEmpty == true {
                emptyState
                Spacer(minLength: 0)
            } else if model.trash != nil {
                HStack(spacing: 0) {
                    list
                    if let group = pickedGroup {
                        detail(group, item: group.items.first { $0.id == picked?.itemID })
                    }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task { await model.loadTrash() }
        .orbitConfirmation({ _ in "Delete for good?" }, isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                           presenting: deleting) { group in
            Button("Delete for good", role: .destructive) {
                if picked?.groupID == group.id { picked = nil }
                Task { await model.deleteForGood(group) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { group in
            Text(DriveLogic.deleteForGoodMessage(group) + (model.endsALink(group) ? " " + DriveLogic.endsAShareLink : ""))
        }
        .orbitConfirmation("Empty Trash?", isPresented: $emptying) {
            Button("Empty Trash", role: .destructive) {
                picked = nil
                Task { await model.emptyTrash() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(DriveLogic.emptyTrashMessage(groups)
                 + (groups.contains(where: model.endsALink) ? " " + DriveLogic.endsAShareLink : ""))
        }
        .accessibilityIdentifier("drive-trash")
    }

    /// As the Drive's head: 32 tall from the page's top, so its buttons sit under the title bar's band.
    private var head: some View {
        HStack(spacing: 12) {
            HStack(spacing: 0) {
                Button(action: back) { Text(DriveLogic.storage).foregroundStyle(OrbitTokens.Palette.text3) }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("drive-trash-back")
                Text(" / ").foregroundStyle(OrbitTokens.Palette.text3)
                Text(DriveLogic.trash).foregroundStyle(OrbitTokens.Palette.text1).accessibilityAddTraits(.isHeader)
                if !groups.isEmpty {
                    Text(DriveLogic.trashSummary(groups))
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(.leading, 11)
                }
            }
            .font(.orbitPageTitle)
            .lineLimit(1)
            Spacer(minLength: 0)
            Button { emptying = true } label: {
                HStack(spacing: 6) {
                    Image(systemName: "trash").font(.orbitSubtext)
                    Text("Empty Trash…").font(.orbitListTitle)
                }
                .foregroundStyle(groups.isEmpty ? OrbitTokens.Palette.text4 : OrbitTokens.Palette.text1)
                .padding(.horizontal, 12)
                .frame(height: 32)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(groups.isEmpty)
        }
        .frame(height: 32)
        .padding(.horizontal, Self.inset)
        .padding(.bottom, 12)
    }

    private var emptyState: some View {
        VStack(spacing: 4) {
            Image(systemName: "trash").font(.orbitEmptyGlyph).foregroundStyle(OrbitTokens.Palette.text3)
            Text("Trash is empty").font(.orbitCardTitle).foregroundStyle(OrbitTokens.Palette.text1).padding(.top, 8)
            Text("Deleted and overwritten Drive files land here.")
                .font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text2)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 72)
    }

    // MARK: the list

    private struct Columns {
        let was: CGFloat
        /// nil while the details pane is open, which says who.
        let by: CGFloat?
        static let size: CGFloat = 96
        static let last: CGFloat = 168

        init(width: CGFloat, paneOpen: Bool) {
            was = (width * 0.18).rounded()
            by = paneOpen ? nil : min(240, max(140, width - 680))
        }
    }

    private struct Day: Identifiable {
        let label: String
        var groups: [DriveTrashGroup]
        var id: String { label }
    }

    /// A day's groups, newest first, under "Today", "Yesterday" or the date.
    private var days: [Day] {
        var days: [Day] = []
        for group in groups {
            let when = DriveLogic.formatWhen(group.createdAt)
            let label = when.contains(":") ? "Today" : when
            if days.last?.label == label {
                days[days.count - 1].groups.append(group)
            } else {
                days.append(Day(label: label, groups: [group]))
            }
        }
        return days
    }

    private var list: some View {
        GeometryReader { proxy in
            let columns = Columns(width: proxy.size.width - 2 * Self.inset, paneOpen: pickedGroup != nil)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Text("Only you see Trash; agents can't. It counts toward Storage until you empty it.")
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .frame(minHeight: 20, alignment: .leading)
                        .padding(.bottom, 8)
                    columnHeads(columns)
                    ForEach(days) { day in
                        Text(day.label)
                            .font(.orbitNote.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .padding(.horizontal, 10)
                            .frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
                            .background(OrbitTokens.Palette.bgSubtle)
                            .modifier(BottomRule())
                        ForEach(day.groups) { group in
                            groupRow(group, columns)
                            if open.contains(group.id), group.version == nil, group.items.count > 1 {
                                ForEach(group.items) { item in itemRow(item, of: group, columns) }
                                // The list carries a group's first 20 top items; Restore on the row above brings back all.
                                if group.items.count >= 20 {
                                    Text("Only the first \(group.items.count) are listed. Restore on the row above brings back all \(DriveLogic.items(group.itemCount)).")
                                        .font(.orbitNote)
                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                        .padding(.leading, 46)
                                        .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                                        .modifier(BottomRule())
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, Self.inset)
                .padding(.bottom, 48)
            }
        }
    }

    private func columnHeads(_ columns: Columns) -> some View {
        HStack(spacing: 0) {
            cell("Name", width: nil)
            cell("Was in", width: columns.was)
            if let by = columns.by { cell("By", width: by) }
            cell("Size", width: Columns.size, alignment: .trailing)
            cell("Deleted", width: Columns.last, alignment: .trailing)
        }
        .font(.orbitListSubtitle.weight(.medium))
        .foregroundStyle(OrbitTokens.Palette.text3)
        .frame(height: 36)
        .modifier(BottomRule())
    }

    private func cell(_ text: String, width: CGFloat?, alignment: Alignment = .leading) -> some View {
        Text(text).lineLimit(1).truncationMode(.middle).modifier(Cell(width: width, alignment: alignment))
    }

    private struct Cell: ViewModifier {
        let width: CGFloat?
        var alignment: Alignment = .leading

        func body(content: Content) -> some View {
            if let width {
                content.padding(.horizontal, 10).frame(width: width, alignment: alignment)
            } else {
                content.padding(.horizontal, 10).frame(maxWidth: .infinity, alignment: alignment)
            }
        }
    }

    private struct BottomRule: ViewModifier {
        func body(content: Content) -> some View {
            content.overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
        }
    }

    /// What a group's row is called: its replaced file, its one item, or "N items".
    private func name(_ group: DriveTrashGroup) -> String {
        group.version?.entry.name ?? (group.items.count == 1 ? group.items[0].name : DriveLogic.items(group.itemCount))
    }

    private func groupRow(_ group: DriveTrashGroup, _ columns: Columns) -> some View {
        let one = group.items.count == 1 ? group.items.first : nil
        let several = group.version == nil && group.items.count > 1
        let folder = group.version == nil && one?.isFolder == true
        let pick = Pick(groupID: group.id)
        return row(pick, height: 48, columns) {
            HStack(spacing: 10) {
                Group {
                    if several {
                        Button {
                            if open.contains(group.id) { open.remove(group.id) } else { open.insert(group.id) }
                        } label: {
                            Image(systemName: open.contains(group.id) ? "chevron.down" : "chevron.right")
                                .font(.orbitDisclosure).foregroundStyle(OrbitTokens.Palette.text3)
                                .frame(width: 16, height: 16).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(open.contains(group.id) ? "Hide the items" : "Show the items")
                    } else {
                        Color.clear.frame(width: 16, height: 16)
                    }
                }
                .padding(.trailing, -4)
                glyph(folder: folder)
                Text(name(group)).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1).truncationMode(.tail).layoutPriority(1)
                if group.version != nil { tag("Earlier version") }
                if folder, group.itemCount > 1 { tag(DriveLogic.items(group.itemCount - 1)) }
            }
        } was: {
            DriveLogic.folderLabel(group.folderPath)
        } writer: {
            group.actor
        } size: {
            DriveLogic.formatSize(group.version?.sizeBytes ?? group.sizeBytes)
        } last: {
            let shown = hovered == pick.key || picked == pick
            if shown {
                HStack(spacing: 4) {
                    if group.version != nil {
                        Menu { versionChoices(group) } label: { restoreLabel }
                            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                    } else {
                        Button { Task { await model.restore(group) } } label: { restoreLabel }.buttonStyle(.plain)
                    }
                    Menu { groupMenu(group) } label: {
                        Image(systemName: "ellipsis").foregroundStyle(OrbitTokens.Palette.text3)
                            .frame(width: 24, height: 22).contentShape(Rectangle())
                    }
                    .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                    .accessibilityLabel("More for \(name(group))")
                }
            } else {
                Text(DriveLogic.formatWhen(group.createdAt))
            }
        }
        .contextMenu { groupMenu(group) }
    }

    private func itemRow(_ item: DriveEntry, of group: DriveTrashGroup, _ columns: Columns) -> some View {
        let pick = Pick(groupID: group.id, itemID: item.id)
        return row(pick, height: 40, columns) {
            HStack(spacing: 10) {
                glyph(folder: item.isFolder)
                Text(item.name).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1).lineLimit(1)
            }
            .padding(.leading, 36)
        } was: {
            ""
        } writer: {
            nil
        } size: {
            item.isFile ? DriveLogic.formatSize(item.sizeBytes) : ""
        } last: {
            if hovered == pick.key || picked == pick {
                Button { Task { await model.restore(item, of: group) } } label: { restoreLabel }.buttonStyle(.plain)
            } else {
                Text("")
            }
        }
        .contextMenu {
            Button("Restore") { Task { await model.restore(item, of: group) } }
        }
    }

    private func row<Name: View, Last: View>(_ pick: Pick, height: CGFloat, _ columns: Columns,
                                             @ViewBuilder name: () -> Name, was: () -> String,
                                             writer: () -> DriveWriter?, size: () -> String,
                                             @ViewBuilder last: () -> Last) -> some View {
        HStack(spacing: 0) {
            name().modifier(Cell(width: nil))
            cell(was(), width: columns.was).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
            if let by = columns.by {
                Group {
                    if let writer = writer() { who(writer) } else { Text("") }
                }
                .modifier(Cell(width: by))
                .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
            }
            cell(size(), width: Columns.size, alignment: .trailing)
                .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3).monospacedDigit()
            last().modifier(Cell(width: Columns.last, alignment: .trailing))
                .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3).monospacedDigit()
        }
        .frame(height: height)
        .background(picked == pick ? OrbitTokens.Palette.brandTint : hovered == pick.key ? OrbitTokens.Palette.bgHover : .clear)
        .modifier(BottomRule())
        .contentShape(Rectangle())
        .onHover { inside in
            if inside { hovered = pick.key } else if hovered == pick.key { hovered = nil }
        }
        .onTapGesture { picked = picked == pick ? nil : pick }
    }

    private func glyph(folder: Bool) -> some View {
        Image(systemName: folder ? "folder.fill" : "doc")
            .font(.orbitFileGlyph)
            .foregroundStyle(folder ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
            .frame(width: 18)
    }

    /// A tag gives way before the name does, down to a letter and its ellipsis, as the web's does.
    private func tag(_ text: String) -> some View {
        Text(text)
            .font(.orbitFine.weight(.medium))
            .foregroundStyle(OrbitTokens.Palette.text2)
            .lineLimit(1)
            .frame(minWidth: 18)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(OrbitTokens.Palette.bgSubtle, in: RoundedRectangle(cornerRadius: 4))
    }

    /// "You", "An agent on Orbit Cloud", or the agent's session by its title behind a small agent glyph.
    @ViewBuilder private func who(_ writer: DriveWriter) -> some View {
        if let session = DriveLogic.writerSession(writer), let title = model.sessionTitles[session] {
            HStack(spacing: 6) {
                Image(systemName: "bubble.left").font(.orbitLabel)
                Text(title).lineLimit(1).truncationMode(.tail)
            }
        } else {
            Text(model.writerName(writer)).lineLimit(1).truncationMode(.tail)
        }
    }

    private var restoreLabel: some View {
        Text("Restore")
            .font(.orbitNote)
            .foregroundStyle(OrbitTokens.Palette.text1)
            .padding(.horizontal, 10)
            .frame(height: 26)
            .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: 6))
            .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
            .contentShape(Rectangle())
    }

    /// An earlier version's two ways back: its Restore asks rather than overwriting on one click.
    @ViewBuilder private func versionChoices(_ group: DriveTrashGroup) -> some View {
        Button("Make it the current version") { Task { await model.restoreVersion(of: group, asCopy: false) } }
            .disabled(group.version?.entry.trashedAt != nil)
        Button("Restore as a copy") { Task { await model.restoreVersion(of: group, asCopy: true) } }
    }

    @ViewBuilder private func groupMenu(_ group: DriveTrashGroup) -> some View {
        if group.version != nil {
            versionChoices(group)
        } else {
            Button("Restore") { Task { await model.restore(group) } }
        }
        Divider()
        Button("Delete for good…", role: .destructive) { deleting = group }
    }

    // MARK: the picked row's facts

    private func detail(_ group: DriveTrashGroup, item: DriveEntry?) -> some View {
        let one = item ?? (group.items.count == 1 ? group.items.first : nil)
        let title = group.version?.entry.name ?? one?.name ?? DriveLogic.items(group.itemCount)
        let kind: String
        if let version = group.version {
            kind = "Earlier version · \(DriveLogic.formatSize(version.sizeBytes))"
        } else if let item {
            kind = item.isFolder ? "Folder" : DriveLogic.formatSize(item.sizeBytes)
        } else if one?.isFolder == true {
            kind = "Folder · \(DriveLogic.items(group.itemCount - 1)) · \(DriveLogic.formatSize(group.sizeBytes))"
        } else if one != nil {
            kind = DriveLogic.formatSize(group.sizeBytes)
        } else {
            kind = "\(DriveLogic.items(group.itemCount)) · \(DriveLogic.formatSize(group.sizeBytes))"
        }
        let folder = DriveLogic.folderLabel(group.folderPath)
        let fullFolder = folder == DriveLogic.drive ? folder : "\(DriveLogic.drive)/\(folder)"
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top) {
                    Text(title).font(.orbitProjectCardTitle).foregroundStyle(OrbitTokens.Palette.text1)
                    Spacer(minLength: 8)
                    Button { picked = nil } label: { Image(systemName: "xmark").foregroundStyle(OrbitTokens.Palette.text3) }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Close details")
                }
                Text(kind).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3).padding(.top, 2).padding(.bottom, 12)
                HStack(spacing: 8) {
                    if let version = group.version {
                        Button("Make it current") { Task { await model.restoreVersion(of: group, asCopy: false) } }
                            .buttonStyle(.borderedProminent)
                            .disabled(version.entry.trashedAt != nil)
                        Button("Restore as a copy") { Task { await model.restoreVersion(of: group, asCopy: true) } }
                    } else {
                        Button(one != nil ? "Restore" : "Restore all") {
                            Task {
                                if let item { await model.restore(item, of: group) } else { await model.restore(group) }
                            }
                        }
                        .buttonStyle(.borderedProminent)
                    }
                }
                .controlSize(.small)
                .padding(.bottom, 16)
                Grid(alignment: .topLeading, horizontalSpacing: 8, verticalSpacing: 6) {
                    fact("Was in", fullFolder)
                    if let version = group.version {
                        fact("Written", "\(Self.fullWhen(version.createdAt)) by \(model.writerName(version.writer))")
                        fact("Replaced", "\(Self.fullWhen(group.createdAt)) by \(model.writerName(group.actor))")
                        fact("The file now", version.entry.trashedAt == nil
                             ? "\(DriveLogic.formatSize(version.entry.sizeBytes)), still in \(folder)" : "In Trash too")
                    } else {
                        fact("Deleted", "\(Self.fullWhen(group.createdAt)) by \(model.writerName(group.actor))")
                    }
                }
                .padding(.bottom, 14)
                Button(item != nil ? "Delete all \(DriveLogic.items(group.itemCount)) for good…" : "Delete for good…") { deleting = group }
                    .buttonStyle(.plain)
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.error)
            }
            .padding(16)
        }
        .frame(width: 336)
        .overlay(alignment: .leading) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(width: 1) }
        .accessibilityIdentifier("drive-trash-details")
    }

    private func fact(_ label: String, _ value: String) -> some View {
        GridRow {
            Text(label).foregroundStyle(OrbitTokens.Palette.text3).frame(width: 96, alignment: .leading)
            Text(value).foregroundStyle(OrbitTokens.Palette.text1).fixedSize(horizontal: false, vertical: true)
        }
        .font(.orbitSubtext)
    }

    /// "Dec 2, 10:52".
    private static func fullWhen(_ iso: String) -> String {
        guard let at = DriveLogic.date(iso) else { return "" }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "MMM d, HH:mm"
        return formatter.string(from: at)
    }
}

// MARK: - Storage (D13, D19)

/// Settings → Storage on the Mac, drawn as the web's page (`StoragePage.tsx`, docs/mocks/storage-page-rethink): one
/// total, each file once, split in a bar into the Drive's files, its Trash and everything else; then a card for the Drive,
/// with Open Trash in it (docs/mocks/drive-mac-android-files-native ⑨), and one for everything else.
struct DriveStoragePane: View {
    let model: DriveModel
    let openTrash: () -> Void

    var body: some View {
        SettingsMacPageBody(head: AnyView(SettingsMacHead(title: DriveLogic.storage, subtitle: ""))) {
            VStack(alignment: .leading, spacing: 0) {
                if let usage = model.usage { total(usage).padding(.bottom, 20) }
                SettingsMacCard {
                    if let usage = model.usage {
                        driveBlock(usage)
                        if let warning = DriveLogic.storeWarning(usage) { storeRow(warning) }
                    } else {
                        unread
                    }
                }
                if let other = model.usage?.otherBytes ?? model.storage?.totalBytes {
                    SettingsMacCard { everythingElse(other) }.padding(.top, 12)
                }
                if model.storage == nil, let error = model.storageError {
                    Text("Couldn't read this: \(error)").font(.orbitNote).foregroundStyle(OrbitTokens.Palette.error)
                        .padding(.top, 12)
                }
            }
            // The web's header leaves 28 under its title; the head and the page body leave 19.
            .padding(.top, 9)
        }
        .task { await model.loadStorage() }
        .task(id: model.usage?.stale) { await model.refreshStaleUsage() }
        .accessibilityIdentifier("drive-storage")
    }

    /// One of the total's parts.
    private struct Part: Identifiable {
        let label: String
        let bytes: Int
        let color: Color
        var id: String { label }
    }

    private func total(_ usage: DriveUsage) -> some View {
        let files = max(0, usage.driveBytes - usage.trashBytes)
        let whole = Double(max(usage.totalBytes, 1))
        let parts = [Part(label: "Drive files", bytes: files, color: OrbitTokens.Palette.brand),
                     Part(label: "Trash", bytes: usage.trashBytes, color: OrbitTokens.Palette.text3),
                     Part(label: DriveLogic.everythingElse, bytes: usage.otherBytes, color: OrbitTokens.Palette.successSolid)]
        return VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(DriveLogic.storageSize(usage.totalBytes))
                    .font(.orbitFigure).foregroundStyle(OrbitTokens.Palette.text1).monospacedDigit()
                Text("kept in this account, each file once")
                    .font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text2)
            }
            .frame(minHeight: 44)
            if usage.totalBytes > 0 {
                bar(parts.map { (Double($0.bytes) / whole, $0.color) }, height: 8)
                    .padding(.top, 13).padding(.bottom, 8)
                HStack(spacing: 18) {
                    ForEach(parts) { part in
                        HStack(spacing: 6) {
                            Circle().fill(part.color).frame(width: 8, height: 8)
                            Text("\(part.label) \(DriveLogic.storageSize(part.bytes))")
                                .font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text2)
                        }
                    }
                }
                .frame(minHeight: 20)
            }
        }
    }

    /// A bar of parts, 2 apart, each a share of the whole width; what they leave is the muted track.
    private func bar(_ parts: [(share: Double, color: Color)], height: CGFloat, rounded: Bool = false) -> some View {
        let shown = parts.filter { $0.share > 0 }
        return GeometryReader { proxy in
            let room = max(0, proxy.size.width - CGFloat(max(shown.count - 1, 0)) * 2)
            HStack(spacing: 2) {
                ForEach(Array(shown.enumerated()), id: \.offset) { _, part in
                    RoundedRectangle(cornerRadius: rounded ? height / 2 : 0)
                        .fill(part.color)
                        .frame(width: room * min(1, part.share))
                }
            }
            .frame(width: proxy.size.width, alignment: .leading)
            .background(OrbitTokens.Palette.fillMuted)
            .clipShape(RoundedRectangle(cornerRadius: height / 2))
        }
        .frame(height: height)
    }

    /// The web's `DriveBlock`: what the Drive keeps, against its quota where it has one, over a bar blue below 90%,
    /// amber with the percent from 90% and red with Full at or past it, then what it is made of and, from 90%, what
    /// happens; Open Trash at its end.
    private func driveBlock(_ usage: DriveUsage) -> some View {
        let quota = DriveLogic.driveQuota(usage)
        let files = max(0, usage.driveBytes - usage.trashBytes)
        let tint: Color = quota?.level == .full ? OrbitTokens.Palette.error : OrbitTokens.Palette.warning
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 16) {
                Text(DriveLogic.drive).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
                Spacer(minLength: 0)
                // Redrawn by the minute: a figure turns 10 minutes old while the page is open.
                TimelineView(.everyMinute) { _ in
                    if let note = DriveLogic.storageFreshness(usage, now: Date(), refreshFailed: model.usageError != nil) {
                        DriveStorageFreshness(note: note, updating: usage.stale == true)
                    }
                }
                .fixedSize()
                HStack(spacing: 6) {
                    (Text(DriveLogic.storageSize(usage.driveBytes))
                        .font(.orbitListSubtitle.weight(.medium))
                        .foregroundColor(quota?.level == .full ? OrbitTokens.Palette.error : OrbitTokens.Palette.text1)
                     + Text(usage.quotaBytes.map { " of \(DriveLogic.storageSize($0))" } ?? "")
                        .font(.orbitListSubtitle)
                        .foregroundColor(OrbitTokens.Palette.text2))
                        .monospacedDigit()
                    if let tag = quota?.tag { badge(tag, full: quota?.level == .full) }
                }
            }
            .frame(minHeight: 22)
            if let quota, let limit = usage.quotaBytes {
                let filled = min(files, limit)
                bar([(Double(filled) / Double(limit), quotaColor(quota.level)),
                     (files < limit ? Double(min(usage.trashBytes, limit - files)) / Double(limit) : 0, OrbitTokens.Palette.text3)],
                    height: 6, rounded: true)
                    .padding(.top, 8).padding(.bottom, 6)
            }
            Text("Files \(DriveLogic.storageSize(files)) · Trash \(DriveLogic.storageSize(usage.trashBytes)), older versions included. Stays until you delete it.")
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(minHeight: 20)
                .padding(.top, quota == nil ? 2 : 0)
            if let note = quota?.note {
                Text(note)
                    .font(.orbitNote)
                    .foregroundStyle(tint)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 18)
                    .padding(.top, 4)
            }
            Button(action: openTrash) {
                HStack(spacing: 4) {
                    Text("Open Trash").font(.orbitListSubtitle)
                    Image(systemName: "chevron.right").font(.orbitDisclosure)
                }
                .foregroundStyle(OrbitTokens.Palette.brand)
                .frame(minHeight: 20)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.top, 8)
            .accessibilityIdentifier("drive-open-trash")
        }
        .padding(.vertical, 12)
        .accessibilityIdentifier("drive-quota")
    }

    private func quotaColor(_ level: DriveLogic.DriveQuotaState.Level) -> Color {
        switch level {
        case .under: return OrbitTokens.Palette.brand
        case .near: return OrbitTokens.Palette.warningSolid
        case .full: return OrbitTokens.Palette.error
        }
    }

    /// The web's `Badge`, warning or error (components/ui/foundation.css).
    private func badge(_ text: String, full: Bool) -> some View {
        Text(text)
            .font(.orbitLabel)
            .foregroundStyle(full ? OrbitTokens.Palette.error : OrbitTokens.Palette.badgeWarning)
            .padding(.horizontal, 7)
            .frame(height: 20)
            .background(full ? OrbitTokens.Palette.error.opacity(0.1) : OrbitTokens.Palette.badgeWarningBg,
                        in: RoundedRectangle(cornerRadius: 4))
    }

    private func storeRow(_ warning: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("Drive storage").font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
            Text(warning).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.warning)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 12)
        .overlay(alignment: .top) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
    }

    /// The Drive's card while there is no figure to show: the first read on its way, or failed.
    private var unread: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(DriveLogic.drive).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
            if model.usageError != nil {
                DriveStorageReadFailed()
                Button(DriveLogic.retry) { Task { await model.loadStorage() } }.controlSize(.small)
            } else {
                Text("Reading storage…").font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 12)
    }

    private func everythingElse(_ bytes: Int) -> some View {
        let limited = model.usage?.quotaBytes != nil ? " Not counted against the Drive's quota." : ""
        let count = model.storage.map { " · \($0.fileCount.formatted()) \($0.fileCount == 1 ? "file" : "files")" } ?? ""
        return HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 2) {
                Text(DriveLogic.everythingElse).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
                    .frame(minHeight: 22)
                Text("Conversation pictures, attachments, evidence files and earlier uploads.\(limited) Files agents upload expire after 14 days unless evidence keeps them or they are pinned.")
                    .font(.orbitNote)
                    .lineSpacing(4.5)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .frame(maxWidth: 600, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, 3)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text("\(DriveLogic.storageSize(bytes))\(count)")
                .font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text2).monospacedDigit()
        }
        .padding(.vertical, 12)
    }
}

// MARK: - composer Drive picker popover (web parity: DriveFilePicker.tsx)

/// Add from Drive: popover anchored to the composer's `+` button. Opens on the session's project
/// folder when one exists (`DriveLogic.projectFolder`), browses or searches Drive, and inserts the
/// picked `/home/orbit/Drive/…` paths into the composer without re-uploading.
struct DrivePickerPopover: View {
    @Environment(AppModel.self) private var app
    let project: (id: String, title: String)?
    let onClose: () -> Void
    let onPick: ([String]) -> Void

    @State private var trail: [DriveEntry] = []
    @State private var entries: [DriveEntry] = []
    @State private var picked: [String: String] = [:]
    @State private var order: [String] = []
    @State private var searchText = ""
    @State private var found: [DriveEntry]?
    @State private var loading = true
    @State private var searchingPending = false
    @State private var loadError: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                Text(DriveLogic.pickerTitle)
                    .font(.orbitSubtext.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.orbitLabel)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                    TextField(DriveLogic.searchPrompt, text: $searchText)
                        .textFieldStyle(.plain)
                        .font(.orbitListSubtitle)
                    if !searchText.isEmpty {
                        Button { searchText = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.orbitLabel)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Clear search")
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(OrbitTokens.Palette.borderSubtle))
            }
            .padding(12)

            if !searching && !trail.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        ForEach(Array(trail.enumerated()), id: \.element.id) { index, crumb in
                            if index > 0 {
                                Text("›")
                                    .font(.orbitLabel)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                            }
                            let isCurrent = index == trail.count - 1
                            Button(DriveLogic.folderTitle(crumb)) {
                                Task { await jump(to: index) }
                            }
                            .buttonStyle(.plain)
                            .font(.orbitLabel.weight(isCurrent ? .semibold : .regular))
                            .foregroundStyle(isCurrent ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2)
                            .disabled(isCurrent)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
                }
            }

            Divider()

            ZStack {
                if let loadError {
                    Text(loadError)
                        .font(.orbitLabel)
                        .foregroundStyle(OrbitTokens.Palette.errorSolid)
                        .padding(16)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if loading || (searching && searchingPending) {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if rows.isEmpty {
                    Text(searching ? "Nothing matches." : "This folder is empty.")
                        .font(.orbitLabel)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 2) {
                            ForEach(rows) { entry in
                                pickerRow(entry)
                            }
                        }
                        .padding(6)
                    }
                }
            }
            .frame(height: 240)

            Divider()

            VStack(alignment: .leading, spacing: 8) {
                Text(DriveLogic.pickerFoot)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    Spacer()
                    Button("Cancel", action: onClose)
                        .keyboardShortcut(.cancelAction)
                    Button(DriveLogic.pickerAdd(order.count)) {
                        onPick(order.compactMap { picked[$0] })
                        onClose()
                    }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(order.isEmpty)
                    .accessibilityIdentifier("drive-picker-add")
                }
            }
            .padding(12)
        }
        .frame(width: 360)
        .task { await start() }
        .task(id: searchText) { await search() }
        .accessibilityIdentifier("drive-picker-popover")
    }

    private var searching: Bool { !searchText.trimmingCharacters(in: .whitespaces).isEmpty }

    private var rows: [DriveEntry] { searching ? (found ?? []).filter(\.isFile) : entries }

    private func pickerRow(_ entry: DriveEntry) -> some View {
        let chosen = picked[entry.id] != nil
        return Button {
            if entry.isFolder {
                Task { await open(entry) }
            } else if chosen {
                picked[entry.id] = nil
                order.removeAll { $0 == entry.id }
            } else {
                picked[entry.id] = searching
                    ? DriveLogic.agentPath(entryPath: entry.path, name: entry.name)
                    : DriveLogic.agentPath(folders: trail.dropFirst().map(\.name), name: entry.name)
                order.append(entry.id)
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: chosen ? "checkmark" : DriveLogic.systemImage(entry))
                    .font(.orbitListTitle)
                    .foregroundStyle(chosen ? Color.accentColor : (entry.isFolder ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2))
                    .frame(width: 18)
                VStack(alignment: .leading, spacing: 1) {
                    Text(entry.name)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if searching && entry.isFile {
                        Text(DriveLogic.searchFolder(entry.folderPath))
                            .font(.orbitMeta)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
                Spacer(minLength: 8)
                if entry.isFolder {
                    Image(systemName: "chevron.right")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text3)
                } else {
                    Text(DriveLogic.sizeColumn(entry, folderCount: nil))
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .monospacedDigit()
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(chosen ? OrbitTokens.Palette.brandTint : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func start() async {
        guard let model = app.drive else {
            loading = false
            return
        }
        do {
            let root = try await model.read(folder: nil)
            trail = [root.folder]
            entries = DriveLogic.sorted(root.entries)
            loadError = nil
            loading = false
            if let project, let folder = DriveLogic.projectFolder(root.entries, projectID: project.id, title: project.title) {
                await open(folder)
            }
        } catch {
            loadError = APIClient.failureReason(error)
            loading = false
        }
    }

    private func open(_ folder: DriveEntry) async {
        guard let model = app.drive else { return }
        loading = true
        loadError = nil
        defer { loading = false }
        do {
            let read = try await model.read(folder: folder.parentId == nil ? nil : folder.id)
            searchText = ""
            trail.append(read.folder)
            entries = DriveLogic.sorted(read.entries)
        } catch {
            loadError = APIClient.failureReason(error)
        }
    }

    private func jump(to index: Int) async {
        guard let model = app.drive, trail.indices.contains(index) else { return }
        let target = trail[index]
        loading = true
        loadError = nil
        defer { loading = false }
        do {
            let read = try await model.read(folder: target.parentId == nil ? nil : target.id)
            trail = Array(trail.prefix(index)) + [read.folder]
            entries = DriveLogic.sorted(read.entries)
        } catch {
            loadError = APIClient.failureReason(error)
        }
    }

    private func search() async {
        let words = searchText.trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty, let model = app.drive else {
            found = nil
            searchingPending = false
            return
        }
        searchingPending = true
        try? await Task.sleep(nanoseconds: 250_000_000)
        guard !Task.isCancelled else { return }
        do {
            found = try await model.search(words)
            loadError = nil
        } catch {
            loadError = APIClient.failureReason(error)
        }
        searchingPending = false
    }
}

#endif
