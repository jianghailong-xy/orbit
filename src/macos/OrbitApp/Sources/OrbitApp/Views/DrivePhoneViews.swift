#if os(iOS)
import SwiftUI
import UIKit
import AVKit
import Combine
import UniformTypeIdentifiers
import CoreTransferable
import OrbitKit

extension UTType {
    /// A Drive row in flight: the app's own type, so a text drag or a file drop never reads one.
    static let orbitDriveRow = UTType(exportedAs: "app.orbit.drive-row", conformingTo: .data)
}

/// What a Drive row carries when dragged: the ids of the rows it moves.
struct DriveRowDrag: Codable, Transferable {
    let ids: [String]

    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: .orbitDriveRow)
    }
}

/// The compact card a dragged row shows under the finger, as a dragged session row does on the Mac.
struct DriveDragCard: View {
    let title: String

    var body: some View {
        Text(title)
            .font(.orbitListSubtitle)
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(maxWidth: 200, alignment: .leading)
            .background(Color(.secondarySystemBackground), in: Capsule())
            .overlay { Capsule().strokeBorder(Color(.separator), lineWidth: 1) }
            .shadow(color: .black.opacity(0.18), radius: 3, x: 0, y: 1)
    }
}

// Drive on the iPhone (board docs/mocks/drive/01-ios.png, the reference design for every client; its folder lists
// behave like Files since docs/mocks/drive-ios-files-native): the drive's top level, a page per folder pushed on the
// section's stack, a file's page with its preview and who last wrote it, the Move sheet, the share-link sheet with the
// secret warning, Trash with earlier versions and Storage (both opened from Settings → Storage), and the uploads sheet
// with the agents' directory syncs. The words are OrbitKit's
// (`DriveLogic`); the reads and writes are `DriveModel`'s, shared with the Mac.

/// The pages Drive pushes on its section's stack (`NavNode`), one switch for the phone's shell and the iPad's
/// column.
struct DriveDestination: View {
    let node: NavNode

    var body: some View {
        switch node {
        case .driveFolder(let id, let name): DriveFolderPage(folderID: id, name: name)
        case .driveFile(let id): DriveFilePage(entryID: id)
        case .driveVersions(let id): DriveVersionsPage(entryID: id)
        case .driveTrash: DriveTrashPage()
        case .driveStorage: DriveStoragePage()
        case .taskDetail(let taskID): TaskDetailPage(taskID: taskID)
        case .projectDetail(let projectID, _): ProjectDetailView(projectID: projectID)
        default: EmptyView()
        }
    }
}

// MARK: - a folder (frames 2-3, 6, 8)

/// The drive's top level (`folderID == nil`) or one folder pushed over it.
struct DriveFolderPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let folderID: String?
    let name: String

    @State private var listing: DriveListing?
    @State private var loadError: String?
    @State private var counts: [String: Int] = [:]
    @State private var searchText = ""
    @State private var found: [DriveEntry]?
    @State private var actions = DriveRowActions()
    /// Files' sort, one choice for the whole drive, kept between launches.
    @AppStorage("drive.sort") private var sortRaw = DriveLogic.Sort.byName.rawValue
    /// The rows ticked while Select is on.
    @State private var selected: Set<String> = []
    /// A failed sync's Details, opened from the amber mark on its folder's row.
    @State private var syncDetails: DriveSync?

    private var isRoot: Bool { folderID == nil }
    private var model: DriveModel? { app.drive }

    var body: some View {
        if let model {
            list(model)
        } else {
            ContentUnavailableView(DriveLogic.title(l10n), systemImage: AppSection.drive.systemImage)
        }
    }

    // Files' list (docs/mocks/drive-ios-files-native): no banner over it, no More rows under it. A folder's own row says
    // what goes on in it, a grey summary ends the list, and the search field scrolls away with the large title.
    private func list(_ model: DriveModel) -> some View {
        let searching = !searchText.trimmingCharacters(in: .whitespaces).isEmpty
        let rows = searching ? (found ?? []) : DriveLogic.sorted(listing?.entries ?? [], by: DriveLogic.Sort(rawValue: sortRaw))
        let markScope = folderID ?? "root"
        let visibleMarkKeys = searching ? [] : (app.driveChat?.markedKeys(for: rows.map(\.id)) ?? [])
        let here = model.folderPath(of: folderID)
        let selecting = model.selecting
        return List(selection: selecting ? $selected : nil) {
            Section {
                ForEach(rows) { entry in
                    // What a Drive chat made, moved in or renamed, until the row is opened (board drive-chat 02 ⑤).
                    let mark = app.driveChat?.mark(entry.id)
                    let path = entry.isFolder && !searching ? here.map { ($0 == "/" ? "" : $0) + "/" + entry.name } : nil
                    DriveEntryRow(model: model, entry: entry, count: counts[entry.id],
                                      folderTrail: searching ? DriveLogic.searchFolder(entry.folderPath, l10n: l10n) : nil,
                                      mark: mark, activity: path.flatMap(model.activity(atPath:)),
                                      selecting: selecting,
                                      showActivity: { showActivity(model, path: path) }) {
                        open(entry)
                    }
                    .driveRowActions(entry, model: model, actions: $actions, l10n: l10n)
                    .driveDragAndDrop(entry: entry, model: model, enabled: !searching && !selecting)
                    .listRowBackground(mark != nil ? Color.driveMarkedRow : nil)
                }
            } footer: {
                if !searching, let listing, isRoot || !listing.entries.isEmpty {
                    DriveFolderFoot(model: model, entries: listing.entries, top: isRoot)
                }
            }
        }
        .listStyle(.insetGrouped)
        .environment(\.editMode, .constant(selecting ? .active : .inactive))
        .driveHardTopEdge()
        .overlay { overlay(model, rows: rows, searching: searching) }
        .navigationTitle(isRoot ? DriveLogic.title(l10n) : (listing.map { DriveLogic.folderTitle($0.folder, l10n: l10n) } ?? name))
        .navigationBarTitleDisplayMode(.large)
        .modifier(DriveSearchable(enabled: isRoot, text: $searchText))
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if selecting {
                    Button(l10n.t(OrbitL10n.Common.done)) {
                        selected = []
                        model.selecting = false
                    }
                    .fontWeight(.semibold)
                    .accessibilityIdentifier("drive-select-done")
                } else {
                    DriveMoreMenu(model: model, folder: listing?.folder, actions: $actions, sortRaw: $sortRaw) {
                        selected = []
                        model.selecting = true
                    }
                    DriveChatToolbarButton()
                }
            }
            ToolbarItemGroup(placement: .bottomBar) {
                Button { actions.moving = rows.filter { selected.contains($0.id) } } label: {
                    Image(systemName: "folder")
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Drive.moveEllipsis))
                .disabled(selected.isEmpty)
                Spacer()
                Text(DriveLogic.selectedCount(selected.count, l10n: l10n)).font(.orbitSubtext.weight(.semibold)).fixedSize()
                Spacer()
                Button(role: .destructive) {
                    let picked = rows.filter { selected.contains($0.id) }
                    selected = []
                    model.selecting = false
                    Task { await model.moveToTrash(entries: picked) }
                } label: {
                    Image(systemName: "trash")
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Drive.moveToTrash))
                .disabled(selected.isEmpty)
            }
        }
        .toolbar(selecting ? .visible : .hidden, for: .bottomBar)
        .onChange(of: model.selecting) { _, on in if !on { selected = [] } }
        .onChange(of: actions.moving == nil) { _, closed in
            if closed && model.selecting {
                selected = []
                model.selecting = false
            }
        }
        .onChange(of: visibleMarkKeys, initial: true) { _, keys in
            app.driveChat?.shown(in: markScope, keys: keys)
        }
        .onDisappear {
            selected = []
            model.selecting = false
            app.driveChat?.commitShown(in: markScope)
        }
        .task(id: model.changes) { await load(model) }
        .task(id: searchText) { await search(model) }
        .refreshable { await load(model) }
        .driveActionSheets(model: model, actions: $actions, here: listing?.folder)
        .sheet(item: $syncDetails) { sync in DriveSyncDetailsSheet(model: model, sync: sync) }
    }

    /// The progress circle opens the uploads sheet; the amber mark opens the failed sync's Details.
    private func showActivity(_ model: DriveModel, path: String?) {
        guard let path else { return }
        if case .failed = model.activity(atPath: path), let sync = model.syncNeedingHandling(atPath: path) {
            syncDetails = sync
        } else {
            actions.uploadsShown = true
        }
    }

    @ViewBuilder
    private func overlay(_ model: DriveModel, rows: [DriveEntry], searching: Bool) -> some View {
        if let loadError, listing == nil {
            ContentUnavailableView(l10n.t(OrbitL10n.Drive.readFolderFailed), systemImage: "exclamationmark.triangle",
                                   description: Text(loadError))
        } else if listing == nil && !searching {
            ProgressView()
        } else if rows.isEmpty && !searching && !isRoot {
            ContentUnavailableView(DriveLogic.emptyFolder(l10n), systemImage: "folder",
                                   description: Text(DriveLogic.emptyFolderNote(l10n)))
        } else if searching && found?.isEmpty == true {
            ContentUnavailableView.search(text: searchText)
        }
    }

    private func open(_ entry: DriveEntry) {
        app.driveChat?.opened(entry.id)
        if entry.isFolder {
            app.push(.driveFolder(entryID: entry.id, name: entry.name))
        } else {
            app.push(.driveFile(entryID: entry.id))
        }
    }

    private func load(_ model: DriveModel) async {
        do {
            let read = try await model.read(folder: folderID)
            listing = read
            loadError = nil
            for folder in read.entries.filter(\.isFolder).prefix(60) {
                if let count = await model.count(of: folder) { counts[folder.id] = count }
            }
        } catch {
            loadError = APIClient.failureReason(error)
        }
        // The summary's figure: what the account uses.
        if isRoot { await model.loadUsage() }
    }

    private func search(_ model: DriveModel) async {
        let words = searchText.trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty else {
            found = nil
            return
        }
        try? await Task.sleep(nanoseconds: 250_000_000)
        guard !Task.isCancelled else { return }
        found = (try? await model.search(words)) ?? []
    }
}

/// The drive's search field, on the top level only.
private struct DriveSearchable: ViewModifier {
    @Environment(\.l10n) private var l10n
    let enabled: Bool
    @Binding var text: String

    func body(content: Content) -> some View {
        if enabled {
            // As Files: the field scrolls away with the large title, and pulling down brings it back.
            content.searchable(text: $text, placement: .navigationBarDrawer(displayMode: .automatic),
                               prompt: DriveLogic.searchPrompt(l10n))
        } else {
            content
        }
    }
}

/// One row: the icon, the name, and its second line — a folder's count and time, a file's writer and time (rule 6)
/// with its size on the right.
struct DriveEntryRow: View {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let entry: DriveEntry
    var count: Int?
    /// A search result's folder, which replaces the writer line.
    var folderTrail: String?
    /// What a Drive chat did to it, shown after its name until it is opened.
    var mark: DriveChatLogic.Mark?
    /// A folder's sync or uploads under way, or a sync into it that left files behind: its second line and a mark.
    var activity: DriveLogic.FolderActivity?
    /// Select is on: the list ticks the row, so a tap does not open it.
    var selecting = false
    /// The mark's tap: the uploads sheet, or the failed sync's Details.
    var showActivity: () -> Void = {}
    let open: () -> Void

    var body: some View {
        if selecting {
            content
        } else if let activity {
            HStack(spacing: 12) {
                Button(action: open) {
                    HStack(spacing: 12) {
                        DriveEntryIcon(entry: entry, model: model)
                        titleAndSecondLine
                        Spacer(minLength: 8)
                    }
                }
                .accessibilityIdentifier("drive-row-\(entry.name)")
                Button(action: showActivity) { DriveActivityMark(activity: activity) }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("drive-activity-\(entry.name)")
                trailingAccessory
            }
            .alignmentGuide(.listRowSeparatorLeading) { _ in 42 }
        } else {
            Button(action: open) { content }
                .accessibilityIdentifier("drive-row-\(entry.name)")
        }
    }

    private var content: some View {
        HStack(spacing: 12) {
            DriveEntryIcon(entry: entry, model: model)
            titleAndSecondLine
            Spacer(minLength: 8)
            if let activity {
                Button(action: showActivity) { DriveActivityMark(activity: activity) }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("drive-activity-\(entry.name)")
            }
            trailingAccessory
        }
        .contentShape(Rectangle())
    }

    private var titleAndSecondLine: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Text(entry.name).lineLimit(1).truncationMode(.middle).foregroundStyle(Color.primary)
                if let mark { DriveMarkPill(mark: mark) }
                if model.link(of: entry) != nil {
                    Image(systemName: "link").font(.orbitMeta).foregroundStyle(Color.secondary)
                        .accessibilityLabel(l10n.t(OrbitL10n.Drive.shared))
                }
            }
            secondLine.font(.orbitListSubtitle).lineLimit(1)
        }
    }

    @ViewBuilder
    private var trailingAccessory: some View {
        if entry.isFile {
            Text(DriveLogic.formatSize(entry.sizeBytes)).font(.orbitSubtext).foregroundStyle(Color.secondary)
                .monospacedDigit()
        } else if !selecting {
            Image(systemName: "chevron.right").font(.orbitLabel.weight(.semibold)).foregroundStyle(Color(uiColor: .tertiaryLabel))
        }
    }

    private var secondLine: Text {
        if let folderTrail { return Text(folderTrail).foregroundStyle(Color.secondary) }
        switch activity {
        case .running(let line, _)?: return Text(line).foregroundStyle(Color.secondary)
        case .failed(let line)?: return Text(line).foregroundStyle(.red)
        case nil: break
        }
        if entry.isFolder {
            return Text(DriveLogic.folderLine(count: count, mtime: entry.mtime, l10n: l10n)).foregroundStyle(Color.secondary)
        }
        return DriveWriterText.of(model, entry.lastWriter, l10n: l10n) + Text(DriveLogic.fileLineWhen(entry.mtime, l10n: l10n))
            .foregroundStyle(Color.secondary)
    }
}

/// Files' mark for work under way on a row: a ring that fills as the bytes go up (a spinner while the total is not
/// known), or an amber warning for a sync that left files behind.
struct DriveActivityMark: View {
    @Environment(\.l10n) private var l10n
    let activity: DriveLogic.FolderActivity

    var body: some View {
        switch activity {
        case .running(_, let fraction?):
            ZStack {
                Circle().stroke(Color.secondary.opacity(0.25), lineWidth: 2.5)
                Circle().trim(from: 0, to: max(0.03, fraction))
                    .stroke(Color.accentColor, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: 22, height: 22)
            .accessibilityLabel(l10n.t(OrbitL10n.Drive.uploadingPercentAria, ["percent": .number(Int(fraction * 100))]))
        case .running(_, nil):
            ProgressView().controlSize(.small).frame(width: 22, height: 22)
                .accessibilityLabel(l10n.t(OrbitL10n.Drive.transferUploading))
        case .failed:
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                .frame(width: 22, height: 22)
                .accessibilityLabel(DriveLogic.activityDetails(l10n))
        }
    }
}

/// The grey lines that end a folder's list, as Files ends its own: how many items, and on the top level what the
/// account uses and where agents see the drive. From 90% of a limit the figure gives way to the web's warning, which
/// opens Settings → Storage.
struct DriveFolderFoot: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let entries: [DriveEntry]
    let top: Bool

    var body: some View {
        VStack(spacing: 6) {
            if top, let alert = DriveLogic.storageAlert(model.usage, l10n: l10n) {
                Text(DriveLogic.folderSummary(entries, l10n: l10n))
                Button(alert.text) { app.nav.openSettings(at: .storage) }
                    .font(.orbitListSubtitle.weight(.semibold))
                    .foregroundStyle(alert.full ? Color.red : Color.orange)
                    .accessibilityIdentifier("drive-storage-alert")
            } else {
                Text(DriveLogic.folderSummary(entries, usage: top ? model.usage : nil, l10n: l10n))
                    .accessibilityIdentifier("drive-summary")
            }
            if top {
                Text(DriveLogic.driveFoot(l10n))
            }
        }
        .font(.orbitListSubtitle)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.top, 8)
        // The chat button floats over the list's end, and the host's inset does not reach a List inside the stack:
        // the lines end above it.
        .padding(.bottom, app.driveChat == nil ? 0 : CGFloat(WikiChatLogic.Fab.footClearance))
    }
}

extension View {
    /// The drive's lists keep a frosted bar once rows pass under the title (docs/mocks/drive-ios-files-native ④): with
    /// the soft edge a folder's name read through the title.
    @ViewBuilder func driveHardTopEdge() -> some View {
        if #available(iOS 26.0, *) { scrollEdgeEffectStyle(.hard, for: .top) } else { self }
    }
}

/// "You", "An agent on Orbit Cloud", or "Agent in" with the session's title in the accent colour (rule 6).
@MainActor
enum DriveWriterText {
    static func of(_ model: DriveModel, _ writer: DriveWriter, l10n: OrbitL10n = OrbitL10n(.en)) -> Text {
        let name = model.writerName(writer)
        guard let session = DriveLogic.writerSession(writer),
              let title = model.sessionTitles[session], !title.isEmpty,
              let range = name.range(of: title) else {
            return Text(name).foregroundStyle(Color.secondary)
        }
        return Text(String(name[..<range.lowerBound])).foregroundStyle(Color.secondary)
            + Text(String(name[range])).foregroundStyle(Color.accentColor)
            + Text(String(name[range.upperBound...])).foregroundStyle(Color.secondary)
    }
}

/// A row's icon: a blue folder, a picture's own thumbnail once it is read (given the `model` to read it with; an
/// earlier version's when the row draws that `version`), or the file kind's symbol.
struct DriveEntryIcon: View {
    let entry: DriveEntry
    var size: CGFloat = 30
    var model: DriveModel?
    var version: DriveModel.ThumbnailVersion?
    @Environment(\.displayScale) private var scale

    var body: some View {
        if let image = model?.thumbnail(for: entry, version: version) {
            // Cropped from the top, where a screenshot's title is, and edged so a white picture is seen on a
            // white row.
            Image(uiImage: image)
                .resizable()
                .scaledToFill()
                .frame(width: size, height: size, alignment: .top)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Color(.separator), lineWidth: 0.5))
        } else {
            Image(systemName: DriveLogic.systemImage(entry))
                .font(.orbitGlyph)
                .imageScale(.large)
                .foregroundStyle(entry.isFolder ? Color.accentColor : Color.secondary)
                .frame(width: size, height: size)
                .task(id: "\(entry.id):\(version?.id ?? entry.currentVersionId ?? "")") {
                    await model?.loadThumbnail(entry, version: version, pixels: Int((size * scale).rounded(.up)))
                }
        }
    }
}

// MARK: - the + and ⋯ menus, and what a row's long press offers (frame 6)

/// What a row action asked for, held by the page so its sheets and alerts can answer it.
struct DriveRowActions {
    var renaming: DriveEntry?
    var renameText = ""
    var moving: [DriveEntry]?
    var sharing: DriveEntry?
    var newFolder = false
    var newFolderText = ""
    var importing: DriveImport?
    var pickingPhotos = false
    var uploadsShown = false
    var shareFile: DriveSharedFile?
}

/// Which system picker the menu opened.
enum DriveImport: Identifiable {
    case files, folder
    var id: Self { self }
    var types: [UTType] { self == .files ? [.item] : [.folder] }
}

/// A downloaded file handed to the share sheet.
struct DriveSharedFile: Identifiable {
    let url: URL
    var id: String { url.path }
}

/// The title bar's ⋯ menu: upload files, photos or a folder, New folder, Select, the sort, and the uploads
/// sheet while something is going up or a sync left files behind. Trash and Storage are in Settings → Storage.
struct DriveMoreMenu: View {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let folder: DriveEntry?
    @Binding var actions: DriveRowActions
    @Binding var sortRaw: String
    let select: () -> Void

    private var sort: DriveLogic.Sort { DriveLogic.Sort(rawValue: sortRaw) }

    private var uploadsWorthShowing: Bool {
        model.uploads.contains { $0.state != .done } || model.syncs.contains { $0.running || $0.needsHandling }
    }

    var body: some View {
        Menu {
            Section {
                Button { actions.importing = .files } label: {
                    Label(DriveLogic.uploadFiles(l10n), systemImage: "square.and.arrow.up")
                }
                .disabled(folder == nil)
                Button { actions.pickingPhotos = true } label: {
                    Label(DriveLogic.uploadPhotos(l10n), systemImage: "photo")
                }
                .disabled(folder == nil)
                Button { actions.importing = .folder } label: {
                    Label(DriveLogic.uploadFolder(l10n), systemImage: "folder")
                }
                .disabled(folder == nil)
                Button {
                    actions.newFolderText = DriveLogic.newFolderName(l10n)
                    actions.newFolder = true
                } label: {
                    Label(DriveLogic.newFolderTitle(l10n), systemImage: "folder.badge.plus")
                }
                .disabled(folder == nil)
            }
            Section {
                Button(action: select) { Label(DriveLogic.select(l10n), systemImage: "checkmark.circle") }
            }
            Section(DriveLogic.sortBy(l10n)) {
                ForEach(DriveLogic.SortKey.allCases, id: \.self) { key in
                    Button { sortRaw = sort.picking(key).rawValue } label: { sortLabel(key) }
                }
            }
            if uploadsWorthShowing {
                Section {
                    Button { actions.uploadsShown = true } label: {
                        Label(DriveLogic.uploadsTitle(l10n), systemImage: "arrow.up.circle")
                    }
                }
            }
        } label: {
            Image(systemName: "ellipsis")
        }
        .accessibilityLabel(l10n.t(OrbitL10n.Drive.more))
        .accessibilityIdentifier("drive-more")
    }

    /// The current key carries its direction, as Files' menu does.
    @ViewBuilder
    private func sortLabel(_ key: DriveLogic.SortKey) -> some View {
        if key == sort.key {
            Label(key.title(l10n), systemImage: sort.ascending ? "chevron.up" : "chevron.down")
        } else {
            Text(key.title(l10n))
        }
    }
}

extension View {
    /// A row's long-press menu and its swipe to Trash. A folder has the same menu without Download and Share link.
    func driveRowActions(_ entry: DriveEntry, model: DriveModel,
                             actions: Binding<DriveRowActions>,
                             l10n: OrbitL10n = OrbitL10n(.en)) -> some View {
        self
            .contextMenu {
                Button {
                    actions.wrappedValue.renameText = entry.name
                    actions.wrappedValue.renaming = entry
                } label: { Label(DriveLogic.renameTitle(l10n), systemImage: "pencil") }
                Button { actions.wrappedValue.moving = [entry] } label: { Label(l10n.t(OrbitL10n.Drive.moveEllipsis), systemImage: "folder") }
                if entry.isFile {
                    Button {
                        Task {
                            if let url = await model.downloadForSharing(entry) {
                                actions.wrappedValue.shareFile = DriveSharedFile(url: url)
                            }
                        }
                    } label: { Label(l10n.t(OrbitL10n.Drive.download), systemImage: "arrow.down.circle") }
                    Button { actions.wrappedValue.sharing = entry } label: { Label(l10n.t(OrbitL10n.Drive.shareLink), systemImage: "link") }
                }
                Divider()
                Button(role: .destructive) {
                    Task { await model.moveToTrash(entries: [entry]) }
                } label: { Label(l10n.t(OrbitL10n.Drive.moveToTrash), systemImage: "trash") }
            }
            .swipeActions(edge: .trailing) {
                Button(role: .destructive) {
                    Task { await model.moveToTrash(entries: [entry]) }
                } label: { Label(l10n.t(OrbitL10n.Drive.moveToTrash), systemImage: "trash") }
            }
    }

    /// A row that can be dragged onto a folder row (long-press, then move): the compact card follows the
    /// finger, and dropping it on a folder moves the row there. A search result has no fixed folder of its
    /// own to drop onto, so search turns it off. The Move sheet stays the complete way to move.
    @ViewBuilder
    func driveDragAndDrop(entry: DriveEntry, model: DriveModel, enabled: Bool) -> some View {
        if enabled {
            self
                .draggable(DriveRowDrag(ids: [entry.id])) { DriveDragCard(title: entry.name) }
                .dropDestination(for: DriveRowDrag.self) { items, _ in
                    guard entry.isFolder else { return false }
                    let ids = items.flatMap(\.ids).filter { $0 != entry.id }
                    guard !ids.isEmpty else { return false }
                    Task { await model.move(ids, into: entry.id, folderName: DriveLogic.folderTitle(entry, l10n: model.l10n)) }
                    return true
                }
        } else {
            self
        }
    }

    /// The sheets and alerts a page's row actions and + menu open. `here` is the folder new things go into.
    func driveActionSheets(model: DriveModel, actions: Binding<DriveRowActions>,
                               here: DriveEntry?) -> some View {
        modifier(DriveActionSheets(model: model, actions: actions, here: here))
    }
}

private struct DriveActionSheets: ViewModifier {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    @Binding var actions: DriveRowActions
    let here: DriveEntry?

    func body(content: Content) -> some View {
        content
            .alert(DriveLogic.renameTitle(l10n), isPresented: Binding(get: { actions.renaming != nil },
                                                                     set: { if !$0 { actions.renaming = nil } })) {
                TextField(l10n.t(OrbitL10n.Drive.colName), text: $actions.renameText)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { actions.renaming = nil }
                Button(l10n.t(OrbitL10n.Drive.rename)) {
                    if let entry = actions.renaming {
                        let name = actions.renameText
                        Task { await model.rename(entry, to: name) }
                    }
                    actions.renaming = nil
                }
            }
            .alert(DriveLogic.newFolderTitle(l10n), isPresented: $actions.newFolder) {
                TextField(l10n.t(OrbitL10n.Drive.colName), text: $actions.newFolderText)
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                Button(l10n.t(OrbitL10n.Drive.create)) {
                    let name = actions.newFolderText
                    Task { _ = await model.createFolder(named: name, in: here) }
                }
            }
            .sheet(item: Binding(get: { actions.moving.map(DriveMoveRequest.init) },
                                 set: { actions.moving = $0?.entries })) { request in
                DrivePhoneMoveSheet(model: model, entries: request.entries)
            }
            .sheet(item: $actions.sharing) { entry in
                DrivePhoneShareSheet(model: model, entry: entry)
            }
            .sheet(isPresented: $actions.uploadsShown) {
                DriveUploadsSheet(model: model)
            }
            .sheet(item: $actions.shareFile) { file in
                DriveActivityView(items: [file.url]).ignoresSafeArea()
            }
            .fileImporter(isPresented: Binding(get: { actions.importing != nil },
                                               set: { if !$0 { actions.importing = nil } }),
                          allowedContentTypes: actions.importing?.types ?? [.item],
                          allowsMultipleSelection: true) { result in
                if case .success(let urls) = result {
                    model.uploadPicked(urls, into: here)
                    actions.uploadsShown = true
                }
            }
            .orbitPhotoPicker(isPresented: $actions.pickingPhotos, limit: 0, videos: true) { items in
                Task {
                    var staged: [URL] = []
                    for item in items {
                        if let file = try? await item.stagedForDrive() { staged.append(file) }
                    }
                    guard !staged.isEmpty else { return }
                    model.upload(staged, into: here)
                    actions.uploadsShown = true
                }
            }
    }
}

private struct DriveMoveRequest: Identifiable {
    let entries: [DriveEntry]
    var id: String { entries.map(\.id).joined(separator: ",") }
}

/// The system share sheet over a downloaded file: Save to Files, AirDrop, another app.
struct DriveActivityView: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

// MARK: - the uploads sheet (frames 16-18), opened from a row's progress circle and the ⋯ menu

/// The phone's form of the web's upload tray: the owner's uploads and the agents' syncs, one row each.
struct DriveUploadsSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    @State private var details: DriveSync?

    var body: some View {
        NavigationStack {
            List {
                if !model.uploads.isEmpty {
                    Section {
                        ForEach(model.uploads) { upload in uploadRow(upload) }
                    } footer: {
                        Text(DriveLogic.uploadsFoot(l10n))
                    }
                }
                if !model.syncs.isEmpty {
                    Section {
                        ForEach(model.syncs) { sync in syncRow(sync) }
                    } footer: {
                        Text(DriveLogic.syncFoot(l10n))
                    }
                }
            }
            .listStyle(.insetGrouped)
            .overlay {
                if !model.trayShown {
                    ContentUnavailableView(DriveLogic.uploadsTitle(l10n), systemImage: "arrow.up.circle")
                }
            }
            .navigationTitle(DriveLogic.uploadsTitle(l10n))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if DriveLogic.trayTotals(model.uploads, model.syncs).finished > 0 {
                        Button(DriveLogic.clearFinishedPhone(l10n)) { model.clearFinished() }
                    }
                }
                ToolbarItem(placement: .confirmationAction) { Button(l10n.t(OrbitL10n.Common.done)) { dismiss() } }
            }
            .sheet(item: $details) { sync in DriveSyncDetailsSheet(model: model, sync: sync) }
        }
        .presentationDetents([.medium, .large])
        .task { await model.loadSyncs() }
    }

    private func uploadRow(_ upload: DriveUploadItem) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: DriveLogic.systemImage(DriveEntry(id: upload.id, parentId: nil, kind: "FILE",
                                                                        name: upload.name)))
                .foregroundStyle(.secondary).frame(width: 28)
            VStack(alignment: .leading, spacing: 4) {
                Text("\(upload.name) → \(DriveLogic.uploadDestination(upload))")
                    .font(.orbitSubtext.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                Text(DriveLogic.uploadStatus(upload, l10n: l10n)).font(.orbitListSubtitle)
                    .foregroundStyle(upload.state == .failed ? Color.red : .secondary)
                if upload.state != .done && upload.state != .failed {
                    ProgressView(value: Double(upload.percent), total: 100)
                        .tint(upload.state == .paused ? .orange : .accentColor)
                }
            }
            Spacer(minLength: 4)
            switch upload.state {
            case .uploading, .queued:
                Button { model.pauseUpload(upload.id) } label: { Image(systemName: "pause.fill") }
                    .buttonStyle(.borderless).foregroundStyle(.secondary).accessibilityLabel(l10n.t(OrbitL10n.Drive.uploadPause))
            case .paused:
                Button(l10n.t(OrbitL10n.Drive.uploadResume)) { model.resumeUpload(upload.id) }.buttonStyle(.borderless)
            case .failed:
                Button(l10n.t(OrbitL10n.Drive.remove)) { model.cancelUpload(upload.id) }.buttonStyle(.borderless)
            case .done:
                Image(systemName: "checkmark").foregroundStyle(.green).accessibilityLabel(l10n.t(OrbitL10n.Drive.uploadStatusUploaded))
            }
        }
        .swipeActions {
            if upload.state != .done {
                Button(l10n.t(OrbitL10n.Common.cancel), role: .destructive) { model.cancelUpload(upload.id) }
            }
        }
    }

    private func syncRow(_ sync: DriveSync) -> some View {
        let title = DriveLogic.syncTitle(sync)
        return HStack(alignment: .top, spacing: 12) {
            Image(systemName: "folder.fill").foregroundStyle(Color.accentColor).frame(width: 28)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text("\(title.source) → \(title.destination)").font(.orbitSubtext.weight(.semibold)).lineLimit(1)
                    Spacer(minLength: 4)
                    if sync.running {
                        Label(DriveLogic.agentSync(l10n), systemImage: "cloud")
                            .font(.orbitMeta)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Color.accentColor.opacity(0.12), in: Capsule())
                            .foregroundStyle(Color.accentColor)
                    } else if sync.status == "STOPPED" {
                        Text(l10n.t(OrbitL10n.Drive.syncStopped)).font(.orbitMeta).foregroundStyle(.secondary)
                    } else if DriveLogic.syncHasFailures(sync) {
                        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                            .accessibilityLabel(l10n.t(OrbitL10n.Drive.syncWithFailuresAria))
                    } else {
                        Image(systemName: "checkmark").foregroundStyle(.green).accessibilityLabel(l10n.t(OrbitL10n.Drive.syncSyncedLabel))
                    }
                }
                HStack(spacing: 4) {
                    Text(DriveLogic.syncStatus(sync, rate: model.syncRates[sync.id], l10n: l10n))
                        .foregroundStyle(DriveLogic.syncHasFailures(sync) ? Color.red : .secondary)
                    if DriveLogic.syncHasFailures(sync) {
                        Button(l10n.t(OrbitL10n.Drive.details)) { details = sync }.buttonStyle(.borderless)
                    }
                }
                .font(.orbitListSubtitle)
                if sync.running || sync.status == "STOPPED" {
                    if let fraction = DriveLogic.syncFraction(sync) {
                        ProgressView(value: fraction).tint(sync.running ? .accentColor : .gray)
                    } else {
                        ProgressView().progressViewStyle(.linear)
                    }
                }
                if (sync.running && sync.currentPath != nil) || sync.session != nil {
                    HStack(spacing: 4) {
                        if sync.running, let path = sync.currentPath {
                            Text(path).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                        }
                        if let session = sync.session {
                            Button(session.title) {
                                dismiss()
                                model.openSession?(session.id)
                            }
                            .buttonStyle(.borderless)
                        }
                    }
                    .font(.orbitListSubtitle)
                }
            }
        }
        .contentShape(Rectangle())
        .onTapGesture {
            guard !sync.running, let id = sync.destEntryId else { return }
            dismiss()
            app.push(.driveFolder(entryID: id, name: DriveLogic.folderLabel(sync.destPath, l10n: l10n)))
        }
    }
}

/// What an agent's sync could not send: each path with its error, and the way to the folder it wrote (frame 18).
struct DriveSyncDetailsSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let sync: DriveSync

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(DriveLogic.syncDetailsSummary(sync, l10n: l10n)).font(.orbitSubtext)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                }
                Section {
                    ForEach(sync.failed, id: \.self) { failure in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(failure.path).font(.orbitMono)
                            Text(failure.error).font(.orbitListSubtitle).foregroundStyle(.red)
                        }
                    }
                    if let more = DriveLogic.syncMoreFailures(sync, l10n: l10n) {
                        Text(more).font(.orbitListSubtitle).foregroundStyle(.secondary)
                    }
                } header: {
                    Text(DriveLogic.didntUpload(l10n))
                }
                if let id = sync.destEntryId {
                    Section {
                        Button(DriveLogic.openFolder(sync, l10n: l10n)) {
                            dismiss()
                            app.push(.driveFolder(entryID: id, name: DriveLogic.folderLabel(sync.destPath, l10n: l10n)))
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle(DriveLogic.syncDetailsTitle(sync))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(l10n.t(OrbitL10n.Common.close)) { dismiss() } }
            }
        }
    }
}

// MARK: - a file's page (frames 4-5)

struct DriveFilePage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    let entryID: String
    @State private var actions = DriveRowActions()
    @State private var gone = false
    /// The picture swiped to, when it is not the one the page opened on (05-ios-picture-viewer, option B).
    @State private var shownID: String?
    /// The folder's pictures this one pages through, in the folder's order; empty until they are read.
    @State private var pictures: [DriveEntry] = []
    /// A picture's details, behind ⓘ.
    @State private var infoShown = false

    private var currentID: String { shownID ?? entryID }

    var body: some View {
        if let model = app.drive, let entry = model.known[currentID] ?? model.known[entryID] {
            page(model, entry)
        } else if gone {
            ContentUnavailableView(DriveLogic.cardGone(trashed: false, l10n: l10n), systemImage: "doc")
        } else {
            ProgressView().task { if await app.drive?.entry(entryID) == nil { gone = true } }
        }
    }

    private func page(_ model: DriveModel, _ entry: DriveEntry) -> some View {
        let kind = DriveLogic.preview(name: entry.name, size: entry.sizeBytes)
        return Group {
            if kind == .picture {
                pictureViewer(model, entry)
            } else if kind == .video {
                videoViewer(model, entry)
            } else {
                filePage(model, entry)
            }
        }
        .task(id: "\(model.changes):\(entry.id):\(entry.currentVersionId ?? "")") {
            if let fresh = await model.entry(entry.id) { await model.inspect(fresh) } else { gone = true }
        }
        .task(id: "\(model.changes):\(entry.parentId ?? "")") {
            guard kind == .picture, let read = try? await model.read(folder: entry.parentId) else { return }
            let found = DriveLogic.pagedPictures(read.entries)
            pictures = found.contains { $0.id == entry.id } ? found : []
        }
    }

    /// A picture opens full screen (05-ios-picture-viewer, option B, owner 12-02): its name, who wrote it, versions
    /// and the buttons are behind ⓘ.
    private func pictureViewer(_ model: DriveModel, _ entry: DriveEntry) -> some View {
        DrivePictureViewer(model: model, pictures: pictures.isEmpty ? [entry] : pictures,
                           current: Binding(get: { currentID }, set: { if let id = $0 { shownID = id } }),
                           close: { dismiss() }, info: { infoShown = true })
            .toolbar(.hidden, for: .navigationBar)
            .sheet(isPresented: $infoShown) { infoSheet(model, entry) }
    }

    /// A video plays full screen on black, as a picture opens (board drive-video-player 02 ②): its details are behind ⓘ.
    private func videoViewer(_ model: DriveModel, _ entry: DriveEntry) -> some View {
        DriveVideoViewer(model: model, entry: entry, close: { dismiss() }, info: { infoShown = true })
            .toolbar(.hidden, for: .navigationBar)
            .sheet(isPresented: $infoShown) { infoSheet(model, entry) }
    }

    /// A picture's or a video's details, in the sheet ⓘ opens.
    private func infoSheet(_ model: DriveModel, _ entry: DriveEntry) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(entry.name).font(.title3.weight(.bold)).textSelection(.enabled)
                        Spacer(minLength: 8)
                        moreMenu(model, entry)
                    }
                    Text(facts(model, entry)).font(.orbitSubtext).foregroundStyle(.secondary)
                }
                details(model, entry)
            }
            .padding(16)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .driveActionSheets(model: model, actions: $actions, here: nil)
        .accessibilityIdentifier("drive-picture-info")
    }

    /// Any other file's page (frames 4-5): its preview, then its details.
    private func filePage(_ model: DriveModel, _ entry: DriveEntry) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                DrivePreview(model: model, entry: entry)
                    .padding(.horizontal, 16)
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(entry.name).font(.title2.weight(.bold)).textSelection(.enabled)
                        Text(facts(model, entry)).font(.orbitSubtext).foregroundStyle(.secondary)
                    }
                    details(model, entry)
                }
                .padding(.horizontal, 16)
            }
            .padding(.bottom, 24)
        }
        .background(Color(.systemGroupedBackground))
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { download(model, entry) } label: { Image(systemName: "square.and.arrow.up") }
                    .accessibilityLabel(l10n.t(OrbitL10n.Drive.share))
                moreMenu(model, entry)
                DriveChatToolbarButton()
            }
        }
        .driveActionSheets(model: model, actions: $actions, here: nil)
    }

    /// Under the name and its facts: who last wrote it, its earlier versions, its link, Download and Share link.
    @ViewBuilder
    private func details(_ model: DriveModel, _ entry: DriveEntry) -> some View {
        VStack(spacing: 0) {
            writerCard(model, entry)
            if !model.earlierVersions(of: entry).isEmpty {
                Divider().padding(.leading, 44)
                earlierRow(model, entry)
            }
        }
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
        if let link = model.link(of: entry) {
            Label(DriveLogic.sharedLine(link, l10n: l10n), systemImage: "link")
                .font(.orbitListSubtitle).foregroundStyle(.secondary)
        }
        HStack(spacing: 10) {
            Button { download(model, entry) } label: {
                Text(l10n.t(OrbitL10n.Drive.download)).frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("drive-download")
            Button { actions.sharing = entry } label: {
                Text(l10n.t(OrbitL10n.Drive.shareLink)).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("drive-share-link")
        }
        .controlSize(.large)
    }

    private func moreMenu(_ model: DriveModel, _ entry: DriveEntry) -> some View {
        Menu {
            Button {
                actions.renameText = entry.name
                actions.renaming = entry
            } label: { Label(DriveLogic.renameTitle(l10n), systemImage: "pencil") }
            Button { actions.moving = [entry] } label: { Label(l10n.t(OrbitL10n.Drive.moveEllipsis), systemImage: "folder") }
            Divider()
            Button(role: .destructive) {
                Task {
                    await model.moveToTrash(entries: [entry])
                    infoShown = false
                    dismiss()
                }
            } label: { Label(l10n.t(OrbitL10n.Drive.moveToTrash), systemImage: "trash") }
        } label: { Image(systemName: "ellipsis") }
        .accessibilityLabel(l10n.t(OrbitL10n.Drive.more))
        .accessibilityIdentifier("drive-file-more")
    }

    private func facts(_ model: DriveModel, _ entry: DriveEntry) -> String {
        var pixels: (Int, Int)?
        if DriveLogic.preview(name: entry.name, size: entry.sizeBytes) == .picture,
           let image = model.pictureImage(for: entry)?.cgImage {
            pixels = (image.width, image.height)
        }
        let folder = model.entryDetails[entry.id]?.path.map { DriveLogic.cardTrail($0, l10n: l10n) }
            .flatMap { $0.split(separator: "›").last.map { $0.trimmingCharacters(in: .whitespaces) } }
        return DriveLogic.fileFacts(entry, pixels: pixels, folder: folder,
                                    position: DriveLogic.pagePosition(of: entry.id, in: pictures, l10n: l10n), l10n: l10n)
    }

    @ViewBuilder
    private func writerCard(_ model: DriveModel, _ entry: DriveEntry) -> some View {
        let session = DriveLogic.writerSession(entry.lastWriter)
        let card = HStack(spacing: 12) {
            Image(systemName: entry.lastWriter.isOwner ? "person.crop.circle.fill"
                  : (session != nil ? "c.circle.fill" : "cloud.circle.fill"))
                .font(.title2)
                .foregroundStyle(session != nil ? Color.primary : .secondary)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(DriveLogic.lastWrittenBy(entry.lastWriter.at ?? entry.mtime, l10n: l10n))
                    .font(.orbitListSubtitle).foregroundStyle(.secondary)
                Text(model.writerName(entry.lastWriter)).font(.body.weight(.semibold)).foregroundStyle(.primary)
            }
            Spacer(minLength: 8)
            if session != nil {
                Image(systemName: "chevron.right").font(.orbitLabel.weight(.semibold)).foregroundStyle(.tertiary)
            }
        }
        .padding(12)
        .contentShape(Rectangle())
        if let session {
            Button {
                infoShown = false
                model.openSession?(session)
            } label: { card }.buttonStyle(.plain)
        } else {
            card
        }
    }

    private func earlierRow(_ model: DriveModel, _ entry: DriveEntry) -> some View {
        Button {
            infoShown = false
            app.push(.driveVersions(entryID: entry.id))
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "clock.arrow.circlepath").foregroundStyle(.secondary).frame(width: 28)
                Text(DriveLogic.earlierVersionsTitle(l10n)).foregroundStyle(.primary)
                Spacer(minLength: 8)
                if let count = DriveLogic.earlierVersionsCount(model.earlierVersions(of: entry).count, l10n: l10n) {
                    Text(count).foregroundStyle(.secondary)
                }
                Image(systemName: "chevron.right").font(.orbitLabel.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .padding(12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("drive-earlier-versions")
    }

    private func download(_ model: DriveModel, _ entry: DriveEntry) {
        Task {
            if let url = await model.downloadForSharing(entry) { actions.shareFile = DriveSharedFile(url: url) }
        }
    }
}

/// A picture drawn on black edge to edge, Markdown rendered as the Wiki renders it (read-only), text as written, and
/// any other file its icon (frames 4-5).
struct DrivePreview: View {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let entry: DriveEntry

    var body: some View {
        let kind = DriveLogic.preview(name: entry.name, size: entry.sizeBytes)
        Group {
            switch model.preview(for: entry) {
            case .data(let data)?:
                content(kind, data)
            case .failed?:
                icon(note: l10n.t(OrbitL10n.Drive.viewerPreviewFailed))
            case .loading?:
                ProgressView().frame(maxWidth: .infinity, minHeight: 200)
            case nil:
                if kind == .none { icon(note: nil) } else { ProgressView().frame(maxWidth: .infinity, minHeight: 200) }
            }
        }
        .accessibilityIdentifier("drive-preview")
    }

    @ViewBuilder
    private func content(_ kind: DriveLogic.Preview, _ data: Data) -> some View {
        switch kind {
        case .picture:
            if let image = UIImage(data: data) {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .padding(.vertical, 20)
                    .frame(maxWidth: .infinity, maxHeight: 420)
                    .background(Color.black)
            } else {
                icon(note: l10n.t(OrbitL10n.Drive.viewerPreviewFailed))
            }
        case .markdown:
            MarkdownView(source: String(decoding: data, as: UTF8.self))
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
        case .html:
            HTMLPreviewWebView(html: String(decoding: data, as: UTF8.self), allowsScripts: false)
                .frame(maxWidth: .infinity, minHeight: 360, maxHeight: 420)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color(.separator)))
        case .text:
            ScrollView([.horizontal, .vertical]) {
                Text(model.previewText(for: entry, data: data))
                    .font(.orbitMono)
                    .textSelection(.enabled)
                    .padding(12)
            }
            .frame(maxWidth: .infinity, maxHeight: 420, alignment: .topLeading)
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
        case .pdf, .video, .none:
            icon(note: nil)
        }
    }

    private func icon(note: String?) -> some View {
        VStack(spacing: 8) {
            Image(systemName: DriveLogic.systemImage(entry)).font(.orbitHeroGlyph).foregroundStyle(.secondary)
            if let note { Text(note).font(.orbitLabel).foregroundStyle(.secondary) }
        }
        .frame(maxWidth: .infinity, minHeight: 160)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
    }
}

// MARK: - a picture full screen (05-ios-picture-viewer, option B)

/// Pages sideways through a folder's pictures, one page each, keeping `current` on the one in view. `locked` stops
/// the paging (a zoomed picture pans instead).
private struct DrivePicturePager<Page: View>: View {
    let pictures: [DriveEntry]
    @Binding var current: String?
    var locked = false
    @ViewBuilder let page: (DriveEntry) -> Page
    /// Where the scroll view is. It reports back only once it has been put on `current`, so laying out from the
    /// first picture never moves the page.
    @State private var position: String?
    @State private var settled = false

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    ForEach(pictures) { picture in
                        page(picture).containerRelativeFrame(.horizontal).id(picture.id)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: $position)
            .scrollIndicators(.hidden)
            .scrollDisabled(locked || pictures.count < 2)
            .onAppear {
                position = current
                if let current { proxy.scrollTo(current) }
                Task { settled = true }
            }
            .onChange(of: position) { _, id in
                if settled, let id, id != current { current = id }
            }
            .onChange(of: current) { _, id in
                guard let id, id != position else { return }
                position = id
                proxy.scrollTo(id)
            }
        }
        // A new list (the folder read, a picture added) starts a new scroll view on `current`.
        .id(pictures.map(\.id))
    }
}

/// A picture's page: the folder's pictures full screen on black (05-ios-picture-viewer, option B): pinch or double-tap
/// zooms up to the picture's own pixels, a tap hides the bars, pulling down closes, pushing up (or ⓘ) shows its
/// details, and sideways swipes page while the picture is not zoomed in.
struct DrivePictureViewer: View {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let pictures: [DriveEntry]
    @Binding var current: String?
    let close: () -> Void
    let info: () -> Void
    @State private var barsShown = true
    @State private var zoomed = false
    @State private var pull: CGFloat = 0
    @State private var shareFile: DriveSharedFile?

    private var entry: DriveEntry { pictures.first { $0.id == current } ?? pictures[0] }

    var body: some View {
        ZStack(alignment: .top) {
            Color.black.opacity(1 - min(0.7, pull / 400)).ignoresSafeArea()
            DrivePicturePager(pictures: pictures, current: $current, locked: zoomed) { picture in
                DriveViewerPage(model: model, entry: picture,
                                tap: { withAnimation(.easeInOut(duration: 0.2)) { barsShown.toggle() } },
                                zoom: { zoomed = $0 }, pull: { pull = $0 }, dismiss: close, info: info)
            }
            .ignoresSafeArea()
            if barsShown && pull == 0 {
                // A shade under the bar, so its white words read over a white picture.
                // Dark down past the bar's second line ("2 of 6"), then fading out.
                LinearGradient(stops: [.init(color: .black.opacity(0.6), location: 0),
                                       .init(color: .black.opacity(0.45), location: 0.6),
                                       .init(color: .black.opacity(0), location: 1)],
                               startPoint: .top, endPoint: .bottom)
                    .frame(height: 170)
                    .ignoresSafeArea(edges: .top)
                    .allowsHitTesting(false)
                    .transition(.opacity)
                bar.transition(.opacity)
            }
        }
        // No status bar over the picture: its black words would vanish on a dark one, its white on a light one.
        .statusBarHidden(true)
        .persistentSystemOverlays(barsShown ? .automatic : .hidden)
        .environment(\.colorScheme, .dark)
        .sheet(item: $shareFile) { file in DriveActivityView(items: [file.url]).ignoresSafeArea() }
        .accessibilityIdentifier("drive-picture-viewer")
    }

    /// ✕ at the top left, the name and "2 of 5", and Share and ⓘ at the top right (owner, 12-02).
    private var bar: some View {
        HStack(spacing: 12) {
            Button(action: close) {
                Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 44, height: 44)
            }
            .background(.ultraThinMaterial, in: Circle())
            .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
            .accessibilityIdentifier("drive-viewer-close")
            VStack(spacing: 1) {
                Text(entry.name).font(.orbitSubtext.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                if let position = DriveLogic.pagePosition(of: entry.id, in: pictures, l10n: l10n) {
                    Text(position).font(.orbitMeta).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity)
            .shadow(color: .black.opacity(0.5), radius: 2, y: 1)
            HStack(spacing: 0) {
                Button {
                    let shown = entry
                    Task { if let url = await model.downloadForSharing(shown) { shareFile = DriveSharedFile(url: url) } }
                } label: {
                    Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44)
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Drive.share))
                Button(action: info) {
                    Image(systemName: "info.circle").frame(width: 44, height: 44)
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Drive.details))
                .accessibilityIdentifier("drive-viewer-info")
            }
            .background(.ultraThinMaterial, in: Capsule())
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 16)
        .padding(.top, 4)
    }
}

/// A video full screen on black, in AVKit's own player (board drive-video-player 02 ②): streamed from a play URL in
/// ranges, so nothing is read whole and a seek fetches from where it lands. Sound plays with the silent switch on and
/// stops when the page goes. One AVPlayer can't open (an .mkv or .webm) says so at once, with Open in… (the share sheet
/// hands a player app the play URL, which it streams) and Download (Q1 A).
struct DriveVideoViewer: View {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let entry: DriveEntry
    let close: () -> Void
    let info: () -> Void
    @State private var url: URL?
    @State private var player: AVPlayer?
    @State private var failed = false
    @State private var attempt = 0
    @State private var shareFile: DriveSharedFile?

    var body: some View {
        ZStack(alignment: .top) {
            Color.black.ignoresSafeArea()
            // The player starts under the bar, not beneath it: AVKit draws its own full-screen and AirPlay buttons at
            // the player's top leading corner, and under the bar they sat behind ✕ where no tap reached them.
            VStack(spacing: 8) {
                bar
                Group {
                    if !DriveLogic.playsHere(entry.name) {
                        card(title: DriveLogic.videoUnplayable(on: UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone", l10n: l10n),
                             note: DriveLogic.videoUnplayableNote(entry.name, l10n: l10n), retry: false)
                    } else if failed {
                        card(title: DriveLogic.videoFailed(l10n), note: DriveLogic.videoFailedNote(l10n), retry: true)
                    } else if let player {
                        DrivePlayerController(player: player).ignoresSafeArea(edges: [.horizontal, .bottom])
                    } else {
                        ProgressView().tint(.white)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .statusBarHidden(true)
        .environment(\.colorScheme, .dark)
        .sheet(item: $shareFile) { file in DriveActivityView(items: [file.url]).ignoresSafeArea() }
        .task(id: "\(entry.id):\(entry.currentVersionId ?? ""):\(attempt)") { await load() }
        .onAppear { DriveVideoKeeper.viewers += 1 }
        .onDisappear { DriveVideoKeeper.left() }
        // Contain, so the close, ⓘ and card buttons keep their own identifiers under the viewer's.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("drive-video-viewer")
    }

    private func load() async {
        failed = false
        let key = "\(entry.id):\(entry.currentVersionId ?? "")"
        // The page rebuilt (the phone turned): the same player, at the same moment.
        if let kept = DriveVideoKeeper.kept, kept.key == key, let item = kept.player.currentItem, item.status != .failed {
            url = kept.url
            player = kept.player
            if DriveVideoKeeper.resume { kept.player.play() }
            DriveVideoKeeper.resume = false
            await watch(item)
            return
        }
        DriveVideoKeeper.release()
        url = await model.playURL(entry)
        guard DriveLogic.playsHere(entry.name) else { return }
        guard let url else { failed = true; return }
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        let item = AVPlayerItem(url: url)
        let next = AVPlayer(playerItem: item)
        DriveVideoKeeper.kept = (key, url, next)
        player = next
        next.play()
        await watch(item)
    }

    /// A file AVPlayer can't decode, or bytes that never came, end the item as failed.
    private func watch(_ item: AVPlayerItem) async {
        for await status in item.publisher(for: \.status).values where status == .failed {
            failed = true
            player = nil
            DriveVideoKeeper.release()
            return
        }
    }

    private func card(title: String, note: String, retry: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.headline)
            Text(note).font(.orbitSubtext).foregroundStyle(.secondary)
            if retry {
                Button(DriveLogic.tryAgain(l10n)) { DriveVideoKeeper.release(); attempt += 1 }
                    .buttonStyle(.borderedProminent).frame(maxWidth: .infinity)
            }
            if let url {
                ShareLink(item: url) { Text(DriveLogic.openIn(l10n)).frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("drive-video-open-in")
            }
            Button {
                Task { if let file = await model.downloadForSharing(entry) { shareFile = DriveSharedFile(url: file) } }
            } label: {
                Text(DriveLogic.downloadSized(entry.sizeBytes, l10n: l10n)).frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("drive-video-download")
        }
        .controlSize(.large)
        .padding(18)
        .background(Color(white: 0.11), in: RoundedRectangle(cornerRadius: 18))
        .padding(.horizontal, 20)
        .accessibilityIdentifier("drive-video-card")
    }

    /// ✕ at the top left, the name, and Share and ⓘ at the top right, as on a picture.
    private var bar: some View {
        HStack(spacing: 12) {
            Button(action: close) {
                Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 44, height: 44)
            }
            .background(.ultraThinMaterial, in: Circle())
            .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
            .accessibilityIdentifier("drive-viewer-close")
            Text(entry.name).font(.orbitSubtext.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                .frame(maxWidth: .infinity)
            HStack(spacing: 0) {
                Button {
                    Task { if let file = await model.downloadForSharing(entry) { shareFile = DriveSharedFile(url: file) } }
                } label: {
                    Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44)
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Drive.share))
                Button(action: info) {
                    Image(systemName: "info.circle").frame(width: 44, height: 44)
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Drive.details))
                .accessibilityIdentifier("drive-viewer-info")
            }
            .background(.ultraThinMaterial, in: Capsule())
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 16)
        .padding(.top, 4)
    }
}

/// The one video playing, kept outside its page. SwiftUI can rebuild the page as the phone turns (an iPhone 17 Pro Max
/// on 2026-12-04 started the video again from 0), and a player that lived in the page's state went with it; the
/// rebuilt page finds this one where it was. The sound stops as soon as no viewer shows it, and the player goes a
/// second later unless one has come back for it.
@MainActor
private enum DriveVideoKeeper {
    static var kept: (key: String, url: URL, player: AVPlayer)?
    /// Viewers on screen: a rebuilt page can appear before the old one has gone.
    static var viewers = 0
    /// It was playing when the last viewer went, so the one that comes back plays on.
    static var resume = false

    static func left() {
        viewers = max(0, viewers - 1)
        guard viewers == 0, let player = kept?.player else { return }
        resume = player.rate > 0
        player.pause()
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            if viewers == 0, kept?.player === player { release() }
        }
    }

    static func release() {
        kept?.player.pause()
        kept = nil
        resume = false
    }
}

/// AVKit's own player: seek, AirPlay, picture in picture and full rotation.
private struct DrivePlayerController: UIViewControllerRepresentable {
    let player: AVPlayer

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.player = player
        controller.allowsPictureInPicturePlayback = true
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
        if controller.player !== player { controller.player = player }
    }
}

/// One picture of the viewer, read if the page had not read it yet.
private struct DriveViewerPage: View {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let entry: DriveEntry
    let tap: () -> Void
    let zoom: (Bool) -> Void
    let pull: (CGFloat) -> Void
    let dismiss: () -> Void
    let info: () -> Void

    var body: some View {
        Group {
            if let image = model.pictureImage(for: entry) {
                DriveZoomableImage(image: image, tap: tap, zoom: zoom, pull: pull, dismiss: dismiss, info: info)
            } else if case .failed? = model.preview(for: entry) {
                Text(l10n.t(OrbitL10n.Drive.viewerPreviewFailed)).font(.orbitLabel).foregroundStyle(.secondary)
            } else {
                ProgressView().tint(.white)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: "\(entry.id):\(entry.currentVersionId ?? "")") { await model.loadPreview(entry) }
    }
}

/// A picture in a UIScrollView, for the zoom SwiftUI has no control for: fitted at first, pinch or double-tap up to
/// its own pixels, a single tap passed on, a pull down past 110 pt (or a quick flick) passed on as `dismiss`, and a
/// push up past 80 pt as `info`.
private struct DriveZoomableImage: UIViewRepresentable {
    let image: UIImage
    let tap: () -> Void
    let zoom: (Bool) -> Void
    let pull: (CGFloat) -> Void
    let dismiss: () -> Void
    let info: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> FittingScrollView {
        let scroll = FittingScrollView()
        scroll.delegate = context.coordinator
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.alwaysBounceVertical = true
        scroll.decelerationRate = .fast
        scroll.addSubview(context.coordinator.imageView)
        scroll.relayout = { [weak coordinator = context.coordinator, weak scroll] in
            if let coordinator, let scroll { coordinator.fit(scroll) }
        }
        let double = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.doubleTapped(_:)))
        double.numberOfTapsRequired = 2
        scroll.addGestureRecognizer(double)
        let single = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped))
        single.require(toFail: double)
        scroll.addGestureRecognizer(single)
        return scroll
    }

    func updateUIView(_ scroll: FittingScrollView, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.imageView.image !== image {
            context.coordinator.imageView.image = image
            context.coordinator.fittedFor = .zero
            scroll.setNeedsLayout()
        }
    }

    /// Tells the coordinator when its size changes, so the picture is fitted again (a rotation, the first layout).
    final class FittingScrollView: UIScrollView {
        var relayout: (() -> Void)?
        override func layoutSubviews() {
            super.layoutSubviews()
            relayout?()
        }
    }

    final class Coordinator: NSObject, UIScrollViewDelegate {
        var parent: DriveZoomableImage
        let imageView = UIImageView()
        var fittedFor: CGSize = .zero
        private var zoomed = false

        init(_ parent: DriveZoomableImage) {
            self.parent = parent
            imageView.contentMode = .scaleAspectFit
        }

        func fit(_ scroll: UIScrollView) {
            guard scroll.bounds.size != fittedFor, scroll.bounds.width > 0, let image = imageView.image,
                  image.size.width > 0, image.size.height > 0 else { return }
            fittedFor = scroll.bounds.size
            scroll.minimumZoomScale = 1
            scroll.zoomScale = 1
            let pixels = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
            let screen = scroll.traitCollection.displayScale
            // Fitted to the screen, but never past its own pixels.
            let fit = min(scroll.bounds.width / pixels.width * screen, scroll.bounds.height / pixels.height * screen, 1)
            let size = CGSize(width: pixels.width / screen * fit, height: pixels.height / screen * fit)
            imageView.frame = CGRect(origin: .zero, size: size)
            scroll.contentSize = size
            scroll.maximumZoomScale = max(1, 1 / fit)
            center(scroll)
        }

        private func center(_ scroll: UIScrollView) {
            let dx = max(0, (scroll.bounds.width - scroll.contentSize.width) / 2)
            let dy = max(0, (scroll.bounds.height - scroll.contentSize.height) / 2)
            scroll.contentInset = UIEdgeInsets(top: dy, left: dx, bottom: dy, right: dx)
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }

        func scrollViewDidZoom(_ scroll: UIScrollView) {
            center(scroll)
            let now = scroll.zoomScale > scroll.minimumZoomScale + 0.01
            if now != zoomed {
                zoomed = now
                parent.zoom(now)
            }
        }

        /// How far the fitted picture is pulled down past its resting place.
        private func pulled(_ scroll: UIScrollView) -> CGFloat {
            guard !zoomed else { return 0 }
            return max(0, -(scroll.contentOffset.y + scroll.contentInset.top))
        }

        func scrollViewDidScroll(_ scroll: UIScrollView) {
            if scroll.isTracking || scroll.isDecelerating { parent.pull(pulled(scroll)) }
        }

        func scrollViewWillEndDragging(_ scroll: UIScrollView, withVelocity velocity: CGPoint,
                                       targetContentOffset: UnsafeMutablePointer<CGPoint>) {
            let distance = pulled(scroll)
            let pushed = zoomed ? 0 : max(0, scroll.contentOffset.y + scroll.contentInset.top)
            parent.pull(0)
            if distance > 110 || (distance > 20 && velocity.y < -1.2) {
                parent.dismiss()
            } else if pushed > 80 || (pushed > 20 && velocity.y > 1.2) {
                parent.info()
            }
        }

        @objc func tapped() { parent.tap() }

        @objc func doubleTapped(_ recognizer: UITapGestureRecognizer) {
            guard let scroll = recognizer.view as? UIScrollView else { return }
            if zoomed {
                scroll.setZoomScale(scroll.minimumZoomScale, animated: true)
                return
            }
            guard scroll.maximumZoomScale > 1 else { return }
            let scale = min(scroll.maximumZoomScale, max(2, scroll.maximumZoomScale / 2))
            let point = recognizer.location(in: imageView)
            let size = CGSize(width: scroll.bounds.width / scale, height: scroll.bounds.height / scale)
            scroll.zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2,
                                   width: size.width, height: size.height), animated: true)
        }
    }
}

// MARK: - earlier versions (frame 12, D17)

struct DriveVersionsPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let entryID: String
    @State private var shareFile: DriveSharedFile?

    var body: some View {
        let model = app.drive
        let entry = model?.known[entryID]
        List {
            if let model, let entry {
                Section {
                    ForEach(model.earlierVersions(of: entry)) { version in
                        DriveVersionRow(model: model, entry: entry, version: version,
                                            folder: folder(model, entry), shareFile: $shareFile)
                    }
                } footer: {
                    Text(DriveLogic.trashFoot(l10n))
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(DriveLogic.earlierVersionsTitle(l10n))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: model?.changes) {
            if let model, let fresh = await model.entry(entryID) { await model.inspect(fresh) }
        }
        .sheet(item: $shareFile) { file in DriveActivityView(items: [file.url]).ignoresSafeArea() }
    }

    private func folder(_ model: DriveModel, _ entry: DriveEntry) -> String {
        DriveLogic.cardTrail(model.entryDetails[entry.id]?.path, l10n: l10n).split(separator: "›").last
            .map { $0.trimmingCharacters(in: .whitespaces) } ?? DriveLogic.title(l10n)
    }
}

/// One earlier version; a tap offers frame 12's choices.
private struct DriveVersionRow: View {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let entry: DriveEntry
    let version: DriveVersion
    let folder: String
    @Binding var shareFile: DriveSharedFile?

    var body: some View {
        Menu {
            Text(DriveLogic.versionWhereNow(entry.name, folder: folder, l10n: l10n))
            Button(DriveLogic.restoreAsCurrent(l10n)) { Task { await model.restoreVersion(version, asCopy: false) } }
            Button(DriveLogic.restoreAsCopy(l10n)) { Task { await model.restoreVersion(version, asCopy: true) } }
            Button(l10n.t(OrbitL10n.Drive.download)) { Task { await download() } }
        } label: {
            HStack(spacing: 12) {
                DriveEntryIcon(entry: entry, model: model,
                               version: DriveModel.ThumbnailVersion(id: version.id, sizeBytes: version.sizeBytes))
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.name).foregroundStyle(.primary)
                    Text(DriveLogic.versionLine(version, writer: model.writerName(version.writer), l10n: l10n))
                        .font(.orbitListSubtitle).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func download() async {
        guard let url = await model.downloadForSharing(entry, version: version) else { return }
        shareFile = DriveSharedFile(url: url)
    }
}

// MARK: - Move (frame 7)

struct DrivePhoneMoveSheet: View {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let entries: [DriveEntry]
    @Environment(\.dismiss) private var dismiss
    /// The folders opened in the sheet, the root first.
    @State private var trail: [DriveEntry] = []
    @State private var children: [DriveEntry] = []
    @State private var loading = true
    /// A folder made from the sheet's New folder row: selected straight away.
    @State private var made: DriveEntry?
    @State private var naming = false
    @State private var newName = ""

    private var target: DriveEntry? { made ?? trail.last }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if trail.count > 1 {
                        Button { Task { await open(trail[trail.count - 2].id, back: true) } } label: {
                            Label(DriveLogic.folderTitle(trail[trail.count - 2], l10n: l10n), systemImage: "chevron.left")
                        }
                    }
                    ForEach(children) { folder in
                        DriveMoveFolderRow(folder: folder, made: made?.id == folder.id,
                                               moving: entries.contains { $0.id == folder.id }) {
                            made = nil
                            Task { await open(folder.id, back: false) }
                        }
                    }
                    Button {
                        newName = DriveLogic.newFolderName(l10n)
                        naming = true
                    } label: {
                        Label(DriveLogic.newFolderTitle(l10n), systemImage: "folder.badge.plus")
                    }
                    .accessibilityIdentifier("drive-move-new-folder")
                } header: {
                    Text(DriveLogic.trail(trail.map { DriveLogic.folderTitle($0, l10n: l10n) })).textCase(nil)
                } footer: {
                    Text(DriveLogic.moveFoot(l10n))
                }
            }
            .listStyle(.insetGrouped)
            .overlay { if loading { ProgressView() } }
            .safeAreaInset(edge: .bottom) {
                Button {
                    let to = target
                    dismiss()
                    Task { await model.move(entries: entries, to: to?.parentId == nil ? nil : to) }
                } label: {
                    Text(DriveLogic.moveHere(target.map { DriveLogic.folderTitle($0, l10n: l10n) } ?? DriveLogic.title(l10n), l10n: l10n))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(!canMoveHere)
                .padding(16)
                .background(.bar)
                .accessibilityIdentifier("drive-move-here")
            }
            .navigationTitle(DriveLogic.moveTitle(entries.map(\.name), l10n: l10n))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() } }
            }
            .alert(DriveLogic.newFolderTitle(l10n), isPresented: $naming) {
                TextField(l10n.t(OrbitL10n.Drive.colName), text: $newName)
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                Button(l10n.t(OrbitL10n.Drive.create)) {
                    let name = newName
                    Task {
                        guard let folder = await model.createFolder(named: name, in: trail.last) else { return }
                        await open(trail.last?.parentId == nil ? nil : trail.last?.id, back: false)
                        made = folder
                    }
                }
            }
        }
        .task { await open(nil, back: false) }
    }

    private var canMoveHere: Bool {
        guard let here = target else { return false }
        let ancestors = trail.map(\.id) + (made.map { [$0.id] } ?? [])
        return entries.contains { DriveLogic.canMove($0, into: here.id, ancestorsOfTarget: ancestors) }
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

/// A folder in the Move sheet: a tap opens it; the one just made from the sheet is drawn selected (frame 7 ①).
private struct DriveMoveFolderRow: View {
    @Environment(\.l10n) private var l10n
    let folder: DriveEntry
    let made: Bool
    let moving: Bool
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                Image(systemName: made ? "folder.badge.plus" : "folder.fill")
                    .foregroundStyle(made ? Color.green : Color.accentColor).frame(width: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text(folder.name).foregroundStyle(.primary)
                    Text(made ? DriveLogic.newFolderTitle(l10n) : "").font(.orbitListSubtitle).foregroundStyle(.secondary)
                        .opacity(made ? 1 : 0)
                        .frame(height: made ? nil : 0)
                }
                Spacer(minLength: 8)
                Image(systemName: made ? "checkmark" : "chevron.right")
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(made ? Color.green : Color.secondary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(made ? Color.green.opacity(0.12) : nil)
        .disabled(moving)
    }
}

// MARK: - share link (frames 9-10, D18)

struct DrivePhoneShareSheet: View {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let entry: DriveEntry
    @Environment(\.dismiss) private var dismiss
    @State private var phase: Phase = .checking

    enum Phase {
        case checking
        case warn(DriveShareCheck)
        case sharing
        case shared(DriveShareLink, clean: Bool, partialBytes: Int?)
        case failed(String)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 12) {
                    DriveEntryIcon(entry: entry, size: 36, model: model)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(entry.name).font(.headline)
                        Text(DriveLogic.formatSize(entry.sizeBytes)).font(.orbitListSubtitle).foregroundStyle(.secondary)
                    }
                }
                content
            }
            .padding(20)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .task { await start() }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .checking, .sharing:
            Text(DriveLogic.shareDescriptionLong(l10n)).font(.body)
            HStack(spacing: 8) {
                ProgressView()
                Text(phaseIsChecking ? DriveLogic.checking(l10n) : DriveLogic.making(l10n))
            }
            .font(.orbitSubtext).foregroundStyle(.secondary)
            Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() }.frame(maxWidth: .infinity).buttonStyle(.bordered).controlSize(.large)
        case .warn(let check):
            warning(check)
        case .shared(let link, let clean, let partial):
            shared(link, clean: clean, partial: partial)
        case .failed(let message):
            Text(l10n.t(OrbitL10n.Drive.failedShareFile, ["reason": .text(message)])).font(.orbitSubtext).foregroundStyle(.red)
            Button(l10n.t(OrbitL10n.Common.close)) { dismiss() }.frame(maxWidth: .infinity).buttonStyle(.bordered).controlSize(.large)
        }
    }

    private var phaseIsChecking: Bool {
        if case .checking = phase { return true }
        return false
    }

    private func warning(_ check: DriveShareCheck) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 8) {
                Label(DriveLogic.secretsHeading(l10n), systemImage: "exclamationmark.triangle.fill")
                    .font(.orbitSubtext.weight(.semibold))
                    .foregroundStyle(Color.orange)
                Text(DriveLogic.shareSecretsLead(l10n)).font(.orbitSubtext)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(check.warnings, id: \.self) { warning in
                        HStack {
                            Text(DriveLogic.shapeLabel(warning.kind)).font(.orbitSubtext)
                            Spacer(minLength: 8)
                            Text(DriveLogic.warningLine(warning, l10n: l10n)).font(.orbitMono).foregroundStyle(.secondary)
                        }
                    }
                }
                .padding(12)
                .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 8))
                if check.partial {
                    Text(DriveLogic.partialNote(check.checkedBytes, l10n: l10n)).font(.orbitListSubtitle).foregroundStyle(.secondary)
                }
            }
            .padding(14)
            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("drive-share-warning")
            Text(DriveLogic.shareSecretsFoot(l10n)).font(.orbitListSubtitle).foregroundStyle(.secondary)
            HStack(spacing: 10) {
                Button { dismiss() } label: { Text(l10n.t(OrbitL10n.Common.cancel)).frame(maxWidth: .infinity) }
                    .buttonStyle(.bordered)
                Button { Task { await share(after: check) } } label: {
                    Text(l10n.t(OrbitL10n.Drive.shareAnyway)).frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
                .accessibilityIdentifier("drive-share-anyway")
            }
            .controlSize(.large)
        }
    }

    private func shared(_ link: DriveShareLink, clean: Bool, partial: Int?) -> some View {
        let url = model.publicURL(link).absoluteString
        return VStack(alignment: .leading, spacing: 12) {
            Text(DriveLogic.shareDescriptionLong(l10n)).font(.body)
            if clean {
                Label(DriveLogic.nothingFound(l10n), systemImage: "checkmark")
                    .font(.orbitSubtext)
                    .foregroundStyle(Color.green)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.green.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
            }
            if let partial {
                Text(DriveLogic.partialNote(partial, l10n: l10n)).font(.orbitListSubtitle).foregroundStyle(.secondary)
            }
            HStack(spacing: 8) {
                Image(systemName: "link").foregroundStyle(Color.accentColor)
                Text(url).font(.orbitMono).lineLimit(1).truncationMode(.tail).textSelection(.enabled)
                    .accessibilityIdentifier("drive-share-url")
                Spacer(minLength: 8)
                Button(DriveLogic.copyLink(l10n)) {
                    UIPasteboard.general.string = url
                    model.onToast?(DriveLogic.linkCopied(l10n), entry.name, .success, nil)
                }
                .font(.body.weight(.semibold))
            }
            .padding(12)
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10))
            HStack(spacing: 10) {
                Button(role: .destructive) {
                    Task {
                        await model.stopSharing(link, name: entry.name)
                        dismiss()
                    }
                } label: { Text(l10n.t(OrbitL10n.Drive.stopSharing)).frame(maxWidth: .infinity) }
                    .buttonStyle(.bordered)
                Button { dismiss() } label: { Text(l10n.t(OrbitL10n.Common.done)).frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent)
            }
            .controlSize(.large)
            Text(DriveLogic.sharedLinksFoot(l10n)).font(.orbitListSubtitle).foregroundStyle(.secondary)
        }
    }

    private func start() async {
        if let link = model.link(of: entry), link.root.pinnedIsCurrent {
            phase = .shared(link, clean: false, partialBytes: nil)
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
            phase = .shared(answer.link, clean: check.warnings.isEmpty && answer.warnings.isEmpty, partialBytes: partial)
        } catch {
            phase = .failed(APIClient.failureReason(error))
        }
    }
}

// MARK: - Trash (frames 11-12, D6, D11, D17, rule 3)

struct DriveTrashPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @State private var deleting: DriveTrashGroup?
    @State private var emptying = false

    var body: some View {
        if let model = app.drive { page(model) }
    }

    private func page(_ model: DriveModel) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if let groups = model.trash, !groups.isEmpty {
                    Text(DriveLogic.trashSummary(groups, size: DriveLogic.storageSize, l10n: l10n)).font(.orbitSubtext).foregroundStyle(.secondary)
                        .padding(.horizontal, 20).padding(.bottom, 6)
                }
                ForEach(model.trash ?? []) { group in
                    DriveTrashGroupCard(model: model, group: group, deleting: $deleting)
                }
                if model.trash?.isEmpty == false {
                    Text(DriveLogic.trashFoot(l10n)).font(.orbitListSubtitle).foregroundStyle(.secondary)
                        .padding(.horizontal, 20).padding(.top, 10)
                }
                // What stands in for the groups, in the scroll itself: an overlay on an emptied scroll was not drawn.
                Group {
                    if let error = model.trashError, model.trash == nil {
                        ContentUnavailableView(l10n.t(OrbitL10n.Drive.failedReadTrash), systemImage: "exclamationmark.triangle",
                                               description: Text(error))
                    } else if model.trash == nil {
                        ProgressView()
                    } else if model.trash?.isEmpty == true {
                        ContentUnavailableView(DriveLogic.trashEmpty(l10n), systemImage: "trash",
                                               description: Text(DriveLogic.trashFoot(l10n)))
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 80)
            }
            .padding(.vertical, 8)
        }
        .background(Color(.systemGroupedBackground))
        .navigationTitle(DriveLogic.trash(l10n))
        .navigationBarTitleDisplayMode(.large)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(DriveLogic.emptyTrash(l10n), role: .destructive) { emptying = true }
                    .foregroundStyle(.red)
                    .disabled(model.trash?.isEmpty ?? true)
            }
        }
        .task(id: model.changes) { await model.loadTrash() }
        .refreshable { await model.loadTrash() }
        .orbitConfirmation({ _ in l10n.t(OrbitL10n.Drive.deleteForGoodTitle) }, isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                           presenting: deleting) { group in
            Button(DriveLogic.deleteForGood(l10n), role: .destructive) { Task { await model.deleteForGood(group) } }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { group in
            Text(DriveLogic.deleteForGoodMessage(group, l10n: l10n) + (model.endsALink(group) ? " " + DriveLogic.endsAShareLink(l10n) : ""))
        }
        .orbitConfirmation(l10n.t(OrbitL10n.Drive.emptyTrashTitle), isPresented: $emptying) {
            Button(l10n.t(OrbitL10n.Drive.emptyTrash), role: .destructive) { Task { await model.emptyTrash() } }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            let groups = model.trash ?? []
            Text(DriveLogic.emptyTrashMessage(groups, size: DriveLogic.storageSize, l10n: l10n)
                 + (groups.contains(where: model.endsALink) ? " " + DriveLogic.endsAShareLink(l10n) : ""))
        }
    }
}

/// One Trash group: the folder it was deleted from and when, Restore all, and its rows (rule 3); tapping a row offers
/// what can be done with it (frame 12's three choices).
private struct DriveTrashGroupCard: View {
    @Environment(\.l10n) private var l10n
    let model: DriveModel
    let group: DriveTrashGroup
    @Binding var deleting: DriveTrashGroup?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(DriveLogic.trashHeading(group, l10n: l10n).uppercased())
                    .font(.orbitListSubtitle).foregroundStyle(.secondary)
                Spacer(minLength: 8)
                Button(DriveLogic.restoreAll(l10n)) {
                    Task {
                        if group.version != nil {
                            await model.restoreVersion(of: group, asCopy: false)
                        } else {
                            await model.restore(group)
                        }
                    }
                }
                .font(.orbitSubtext)
                .accessibilityIdentifier("drive-restore-all")
            }
            .padding(.horizontal, 20)
            VStack(spacing: 0) {
                ForEach(rows, id: \.entry.id) { row in
                    if row.entry.id != rows.first?.entry.id { Divider().padding(.leading, 58) }
                    menu(row)
                }
            }
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
            .padding(.horizontal, 16)
        }
        .padding(.top, 14)
    }

    private struct Row {
        let entry: DriveEntry
        let version: Bool
    }

    private var rows: [Row] {
        (group.version.map { [Row(entry: $0.entry, version: true)] } ?? []) + group.items.map { Row(entry: $0, version: false) }
    }

    private func menu(_ row: Row) -> some View {
        Menu {
            if row.version {
                Text(DriveLogic.versionWhereNow(row.entry.name, folder: DriveLogic.groupTitle(group, l10n: l10n), l10n: l10n))
                Button(DriveLogic.restoreAsCurrent(l10n)) { Task { await model.restoreVersion(of: group, asCopy: false) } }
                Button(DriveLogic.restoreAsCopy(l10n)) { Task { await model.restoreVersion(of: group, asCopy: true) } }
            } else {
                Button(l10n.t(OrbitL10n.Drive.restore)) { Task { await model.restore(row.entry, of: group) } }
            }
            Divider()
            Button(DriveLogic.deleteForGood(l10n), role: .destructive) { deleting = group }
        } label: {
            label(row)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("drive-trash-row-\(row.entry.name)")
    }

    private func label(_ row: Row) -> some View {
        let writer = model.writerName(group.actor)
        let line = row.version
            ? DriveLogic.trashVersionLine(group, writer: writer, l10n: l10n)
            : DriveLogic.trashLine(row.entry, in: group, writer: writer,
                                       // A group's count includes the folder itself (rm -rf is one row).
                                       folderCount: row.entry.isFolder && group.items.count == 1 ? max(0, group.itemCount - 1) : nil,
                                       l10n: l10n)
        let size = row.version ? DriveLogic.storageSize(group.version?.sizeBytes ?? 0)
            : (row.entry.isFile ? DriveLogic.storageSize(row.entry.sizeBytes) : "")
        return HStack(spacing: 12) {
            // Frame 11: an earlier version shows its own picture; a deleted file keeps its icon.
            if row.version, let version = group.version {
                DriveEntryIcon(entry: row.entry, model: model,
                               version: DriveModel.ThumbnailVersion(id: version.id, sizeBytes: version.sizeBytes))
            } else {
                DriveEntryIcon(entry: row.entry)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(row.entry.name).foregroundStyle(.primary).lineLimit(1).truncationMode(.middle)
                Text(line).font(.orbitListSubtitle).foregroundStyle(.secondary).multilineTextAlignment(.leading)
            }
            Spacer(minLength: 8)
            Text(size).font(.orbitSubtext).foregroundStyle(.secondary).monospacedDigit()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

// MARK: - Storage (frame 13, D13, D19)

/// Settings → Storage: one card, what the Drive keeps of its quota. The card opens the Drive's page, where Trash is.
struct DriveStoragePage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n

    var body: some View {
        if let model = app.drive { page(model) }
    }

    private func page(_ model: DriveModel) -> some View {
        List {
            if let usage = model.usage {
                Section { card(usage, refreshFailed: model.usageError != nil) }
            } else if model.usageError != nil {
                Section {
                    DriveStorageReadFailed()
                    Button(l10n.t(OrbitL10n.Common.retry)) { Task { await model.loadUsage() } }
                }
                // With no card to open, Trash stays reachable from here.
                Section { DriveTrashRow(model: model) }
            }
        }
        .listStyle(.insetGrouped)
        .overlay { if model.usage == nil && model.usageError == nil { ProgressView() } }
        .navigationTitle(DriveLogic.storage(l10n))
        .navigationBarTitleDisplayMode(.large)
        .task(id: model.changes) { await model.loadUsage() }
        .task(id: model.usage?.stale) { await model.refreshStaleUsage() }
        .refreshable { await model.loadUsage() }
    }

    private func card(_ usage: DriveUsage, refreshFailed: Bool) -> some View {
        let quota = DriveLogic.driveQuota(usage, l10n: l10n)
        let color = DriveSpaceBar.color(quota)
        let legend = DriveLogic.storageLegend(usage, l10n: l10n)
        return Button { app.push(.driveSpace) } label: {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    Text(DriveLogic.drive(l10n))
                    Spacer(minLength: 8)
                    if let tag = quota?.tag {
                        Text(tag).font(.orbitMeta).foregroundStyle(color)
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
                    }
                    Image(systemName: "chevron.right").font(.orbitLabel.weight(.semibold)).foregroundStyle(.tertiary)
                }
                // Redrawn by the minute, as a figure turns 10 minutes old while the page is open.
                TimelineView(.everyMinute) { _ in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(DriveLogic.storageSize(usage.driveBytes)).font(.orbitFigure)
                        if let capacity = DriveLogic.capacity(usage, l10n: l10n) {
                            Text(capacity).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 8)
                        if let note = DriveLogic.storageFreshness(usage, now: Date(), refreshFailed: refreshFailed, l10n: l10n) {
                            DriveStorageFreshness(note: note, updating: usage.stale == true)
                        }
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                DriveSpaceBar(usage: usage).frame(height: 10)
                HStack(spacing: 12) {
                    legendItem(legend[0], color)
                    legendItem(legend[1], color.opacity(DriveSpaceBar.trashOpacity))
                }
                if let note = quota?.note {
                    Text(note).font(.orbitLabel).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
                }
                if let warning = DriveLogic.storeWarning(usage, l10n: l10n) {
                    Text(warning).font(.orbitListSubtitle).foregroundStyle(.orange)
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("drive-quota")
    }

    private func legendItem(_ text: String, _ color: Color) -> some View {
        HStack(spacing: 4) {
            RoundedRectangle(cornerRadius: 2).fill(color).frame(width: 8, height: 8)
            Text(text).font(.orbitMeta).foregroundStyle(.secondary)
        }
    }
}

/// The Drive's page under Storage: what it uses, its files and its Trash.
struct DriveSpacePage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app

    var body: some View {
        if let model = app.drive { page(model) }
    }

    private func page(_ model: DriveModel) -> some View {
        Form {
            if let usage = model.usage {
                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text(l10n.t(OrbitL10n.Drive.spaceUsed))
                            Spacer(minLength: 8)
                            Text(DriveLogic.driveQuota(usage, l10n: l10n)?.value ?? DriveLogic.storageSize(usage.driveBytes))
                                .foregroundStyle(.secondary).monospacedDigit()
                        }
                        DriveSpaceBar(usage: usage).frame(height: 6)
                    }
                    .padding(.vertical, 6)
                    .accessibilityElement(children: .combine)
                }
            }
            Section {
                if let usage = model.usage {
                    HStack(spacing: 12) {
                        RoundedRectangle(cornerRadius: 4).fill(DriveSpaceBar.color(DriveLogic.driveQuota(usage)))
                            .frame(width: 14, height: 14).frame(width: 24)
                        Text(l10n.t(OrbitL10n.Drive.spaceFiles))
                        Spacer(minLength: 8)
                        Text(DriveLogic.filesSize(usage)).foregroundStyle(.secondary).monospacedDigit()
                    }
                    .accessibilityElement(children: .combine)
                }
                DriveTrashRow(model: model)
            } footer: {
                Text(l10n.t(OrbitL10n.Drive.spaceFoot))
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(.compact)
        .navigationTitle(DriveLogic.drive(l10n))
        .navigationBarTitleDisplayMode(.large)
        // Emptying Trash changes both figures, and this page is the one it returns to.
        .task(id: model.changes) { await model.loadUsage() }
        .refreshable {
            await model.loadUsage()
            await model.loadTrash()
        }
    }
}

/// The Drive's bar: its files, then its Trash lighter; blue below 90% of the quota, orange from 90%, red when full.
private struct DriveSpaceBar: View {
    static let trashOpacity = 0.45
    let usage: DriveUsage

    static func color(_ quota: DriveLogic.DriveQuotaState?) -> Color {
        switch quota?.level {
        case .near: return .orange
        case .full: return .red
        case .under, nil: return .accentColor
        }
    }

    var body: some View {
        let bar = DriveLogic.spaceBar(usage)
        let color = Self.color(DriveLogic.driveQuota(usage))
        GeometryReader { proxy in
            HStack(spacing: 0) {
                Rectangle().fill(color).frame(width: proxy.size.width * bar.files)
                Rectangle().fill(color.opacity(Self.trashOpacity)).frame(width: proxy.size.width * bar.trash)
                Spacer(minLength: 0)
            }
            .background(Color.secondary.opacity(0.15))
            .clipShape(Capsule())
        }
        .accessibilityHidden(true)
    }
}

/// Trash's row, with how much it holds: Drive's own list has none (docs/mocks/drive-ios-files-native ⑥).
private struct DriveTrashRow: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    let model: DriveModel

    var body: some View {
        Button { app.push(.driveTrash) } label: {
            HStack(spacing: 12) {
                Image(systemName: DrivePlace.trash.systemImage).foregroundStyle(.secondary).frame(width: 24)
                Text(DriveLogic.trash(l10n)).foregroundStyle(.primary)
                Spacer(minLength: 8)
                Text(DriveLogic.trashValue(count: model.trash.map { $0.reduce(0) { $0 + $1.itemCount } }, usage: model.usage, l10n: l10n))
                    .foregroundStyle(.secondary).monospacedDigit()
                Image(systemName: "chevron.right").font(.orbitLabel.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("drive-trash")
        .task(id: model.changes) { await model.loadTrash() }
    }
}

// MARK: - the composer's picker (frame 14, D21, D22)

/// Add from Drive: browse the drive (opening on the session's project folder when there is one) and pick files;
/// what goes into the message is each file's path on the agent's mount.
struct DrivePickerSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    /// The session's project, whose folder the picker opens on.
    let project: (id: String, title: String)?
    let pick: ([String]) -> Void

    /// The folders opened, the root first.
    @State private var trail: [DriveEntry] = []
    @State private var entries: [DriveEntry] = []
    @State private var picked: [String: String] = [:]
    @State private var order: [String] = []
    @State private var searchText = ""
    @State private var found: [DriveEntry]?
    @State private var loading = true

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if trail.count > 1 && !searching {
                        Button { Task { await open(trail[trail.count - 2], back: true) } } label: {
                            Label(DriveLogic.folderTitle(trail[trail.count - 2], l10n: l10n), systemImage: "chevron.left")
                        }
                    }
                    ForEach(rows) { entry in row(entry) }
                } header: {
                    if !searching {
                        Text(DriveLogic.trail(trail.map { DriveLogic.folderTitle($0, l10n: l10n) })).textCase(nil)
                    }
                } footer: {
                    Text(DriveLogic.pickerFoot(l10n))
                }
            }
            .listStyle(.insetGrouped)
            .overlay { if loading { ProgressView() } }
            .searchable(text: $searchText, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: DriveLogic.searchPrompt(l10n))
            .navigationTitle(DriveLogic.pickerTitle(l10n))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(DriveLogic.pickerAdd(order.count, l10n: l10n)) {
                        pick(order.compactMap { picked[$0] })
                        dismiss()
                    }
                    .disabled(order.isEmpty)
                    .accessibilityIdentifier("drive-picker-add")
                }
            }
            .task { await start() }
            .task(id: searchText) { await search() }
        }
    }

    private var searching: Bool { !searchText.trimmingCharacters(in: .whitespaces).isEmpty }

    private var rows: [DriveEntry] { searching ? (found ?? []).filter(\.isFile) : entries }

    @ViewBuilder
    private func row(_ entry: DriveEntry) -> some View {
        if let model = app.drive {
            let chosen = picked[entry.id] != nil
            Button {
                if entry.isFolder {
                    Task { await open(entry, back: false) }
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
                HStack(spacing: 12) {
                    DriveEntryIcon(entry: entry, model: model)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(entry.name).foregroundStyle(.primary).lineLimit(1).truncationMode(.middle)
                        if entry.isFile {
                            (searching ? Text(DriveLogic.searchFolder(entry.folderPath, l10n: l10n)).foregroundStyle(.secondary)
                             : DriveWriterText.of(model, entry.lastWriter, l10n: l10n) + Text(DriveLogic.fileLineWhen(entry.mtime, l10n: l10n))
                                .foregroundStyle(.secondary))
                                .font(.orbitListSubtitle).lineLimit(1)
                        }
                    }
                    Spacer(minLength: 8)
                    if entry.isFolder {
                        Image(systemName: "chevron.right").font(.orbitLabel.weight(.semibold)).foregroundStyle(.tertiary)
                    } else if chosen {
                        Image(systemName: "checkmark").foregroundStyle(Color.accentColor)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .listRowBackground(chosen ? Color.accentColor.opacity(0.1) : nil)
        }
    }

    private func start() async {
        guard let model = app.drive, let root = try? await model.read(folder: nil) else {
            loading = false
            return
        }
        trail = [root.folder]
        entries = DriveLogic.sorted(root.entries)
        loading = false
        if let project, let folder = DriveLogic.projectFolder(root.entries, projectID: project.id, title: project.title) {
            await open(folder, back: false)
        }
    }

    private func open(_ folder: DriveEntry, back: Bool) async {
        guard let model = app.drive else { return }
        loading = true
        defer { loading = false }
        guard let read = try? await model.read(folder: folder.parentId == nil ? nil : folder.id) else { return }
        if back {
            trail.removeLast()
        } else {
            searchText = ""
            trail.append(read.folder)
        }
        entries = DriveLogic.sorted(read.entries)
    }

    private func search() async {
        let words = searchText.trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty, let model = app.drive else {
            found = nil
            return
        }
        try? await Task.sleep(nanoseconds: 250_000_000)
        guard !Task.isCancelled else { return }
        found = (try? await model.search(words)) ?? []
    }
}
#endif
