import SwiftUI
import OrbitKit

// The folders, as the session list draws them (docs/session-folders-move-design.md §3.3–3.4, mock
// 02): a row per folder at the very top of a workspace's Open and Completed list, and — one tap
// deeper — a folder's own page, whose title is the folder's name over its workspace's.
//
// A folder's row reports for the sessions it hides: they are drawn behind it and nowhere else, so
// it carries the one live state they have between them, by the drawer Workspace row's rule, plus
// how many of the list's sessions are filed in it (`SessionFolderGrouping` computes both — this
// file only draws them). Left as they are, they take the number of sessions in the list, so an
// empty folder still reads 0 and a folder the Completed list has nothing in is not drawn at all.
//
// The page a row opens is an ordinary session list — Pinned, then the recency sections, the same
// rows with the same swipes and long-press menus — over `SessionFolderGrouping.sessions` for the
// scope the list it was opened from was showing (§3.3). Its ✎ opens the draft whose created session
// lands in the folder (the `folderId` on the create request rides the frame), and its ⋯ (or a long
// press on the row) offers Rename… and Delete Folder….

/// A folder's row at the top of a workspace's session list (§3.3): the folder glyph, its name, and
/// the one state it reports for the sessions inside it. How many there are is read, not drawn.
struct SessionFolderRowView: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.folderRowHovered) private var folderRowHovered
    #if os(macOS)
    @Environment(\.folderRowSurface) private var ring
    #endif
    private let name: String
    private let sessionCount: Int
    private let status: WorkspaceNavigationStatus
    private let isPinned: Bool
    private let preview: SessionFolderPreview?
    /// How many sessions a full runner holds in it while nothing in it runs (0: no clock).
    private let waiting: Int
    /// A session in it has a queued turn (any reason) while nothing in it runs: the same clock, saying Queued.
    private let queued: Bool

    init(row: SessionFolderRow) {
        name = row.folder.name
        sessionCount = row.sessionCount
        status = row.status
        isPinned = row.folder.isPinned
        preview = row.preview
        waiting = row.waiting
        queued = row.queued
    }

    var body: some View {
        #if os(macOS)
        // Matches web's `.session-folder-row`: 44pt height, 8pt side inset, 16pt indigo folder glyph
        // so folder names align with session titles, a 6pt brand dot on the icon while a session runs,
        // amber needs-you pill without a raw total count. A folder with sessions in it opens in place by
        // the triangle `orbitFolderRow` lays in the leading 28pt; an empty one has a 10pt chevron instead.
        HStack(spacing: 12) {
            ZStack {
                Image(systemName: "folder")
                    .font(.orbitGlyph)
                    .foregroundStyle(OrbitTokens.Palette.folderIcon)
                    .frame(width: 16, height: 16)
                if isPinned {
                    Image(systemName: "pin.fill")
                        .font(.orbitMicroLabel)
                        .foregroundStyle(.white)
                        .scaleEffect(0.65)
                        .frame(width: 11, height: 11)
                        .background(Circle().fill(Color.indigo))
                        // The dark tint is translucent: laid over the list's colour, it hides the icon under it.
                        .overlay(Circle().stroke(OrbitTokens.Palette.bgBase, lineWidth: 1.5))
                        .overlay(Circle().stroke(ring, lineWidth: 1.5))
                        .offset(x: 7, y: -6)
                }
                if status == .running {
                    Circle()
                        .fill(OrbitTokens.Palette.brand)
                        .frame(width: 6, height: 6)
                        .background(Circle().fill(ring).background(Circle().fill(OrbitTokens.Palette.bgBase)).frame(width: 9, height: 9))
                        .offset(x: 7, y: 6)
                } else if waiting > 0 || queued {
                    // A full runner holds a session here, or any other turn is queued, and nothing runs: web's
                    // `.session-folder-waiting` clock, in the running dot's corner (board queue-on-folder-and-workspace).
                    Image(systemName: "clock")
                        .font(.orbitMicroLabel.weight(.semibold))
                        .scaleEffect(0.8)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .frame(width: 11, height: 11)
                        .background(Circle().fill(ring).background(Circle().fill(OrbitTokens.Palette.bgBase)))
                        .offset(x: 8, y: 7)
                        .help(clockHint)
                }
            }
            .frame(width: 16, height: 16)
            .accessibilityHidden(true)
            Text(name)
                .font(.orbitListTitle)
                .lineLimit(1)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .layoutPriority(2)
            Spacer(minLength: 6)
            if case .needsYou(let count) = status {
                // The ⋯ takes the count's place while it shows, as on the web, so nothing in the row shifts.
                NeedsYouCountCapsule(count: count)
                    .opacity(folderRowHovered ? 0 : 1)
            } else if sessionCount == 0 || folderRowHovered {
                // A folder with a triangle has no chevron: its slot takes no room until the ⋯ shows.
                Image(systemName: "chevron.right")
                    .font(.orbitMicroLabel.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text4)
                    .frame(width: 16)
                    .opacity(folderRowHovered ? 0 : 1)
                    .accessibilityHidden(true)
            }
        }
        .padding(.leading, OrbitTokens.ListRow.folderIndent)
        .padding(.horizontal, OrbitTokens.Space.listRowH)
        .frame(maxWidth: .infinity, minHeight: OrbitTokens.ListRow.folderHeight, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(folderStatusWords)
        #else
        HStack(spacing: 13) {
            // Style B (Apple Files standalone gradient-filled folder): blue active, amber when
            // waiting on you, muted gray when empty, with the indigo pin badge seated top-right.
            ZStack(alignment: .topTrailing) {
                Image(systemName: "folder.fill")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 30, height: 26)
                    .foregroundStyle(folderIconGradient)
                if isPinned {
                    Image(systemName: "pin.fill")
                        .font(.orbitMicroLabel)
                        .foregroundStyle(.white)
                        .scaleEffect(0.7)
                        .frame(width: 15, height: 15)
                        .background(Circle().fill(Color.indigo))
                        .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 1.5))
                        .offset(x: 5, y: -3)
                }
            }
            // A session runs here: the blue dot in the icon's corner, as on the web and the Mac (board
            // docs/mocks/ios-folder-row-trailing, 10pt on the 30pt glyph). Else a full runner holds a
            // session here, or any other turn is queued, and nothing runs: the grey clock in the same corner
            // (board docs/mocks/queue-on-folder-and-workspace ③).
            .overlay(alignment: .bottomTrailing) {
                if status == .running {
                    Circle()
                        .fill(Color.accentColor)
                        .frame(width: 10, height: 10)
                        .background(Circle().fill(Color(uiColor: .systemBackground)).frame(width: 14, height: 14))
                        .offset(x: 3, y: 3)
                } else if waiting > 0 || queued {
                    Image(systemName: "clock")
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.secondary)
                        .padding(1)
                        .background(Color(uiColor: .systemBackground), in: Circle())
                        .offset(x: 4, y: 3)
                }
            }
            .frame(width: 30, height: 26)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                    .fontWeight(.medium)
                    .lineLimit(1)
                    .foregroundStyle(.primary)
                previewLine
            }
            .layoutPriority(2)
            Spacer(minLength: 6)
            // A folder shows that it is doing something, not how much is in it (owner 2026-11-30, as on
            // the web and the Mac): the trailing slot holds only who waits on you; running is the dot
            // on the icon, and the total is in what VoiceOver reads.
            if case .needsYou(let count) = status {
                NeedsYouCountCapsule(count: count)
            }
            Image(systemName: "chevron.right")
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(.tertiary)
                .opacity(folderRowHovered ? 0 : 1)
                .accessibilityHidden(true)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(folderStatusWords)
        #endif
    }

    #if !os(macOS)
    private var waitsOnYou: Bool {
        if case .needsYou = status { return true }
        return false
    }

    private var folderIconGradient: LinearGradient {
        let colors: [Color]
        if waitsOnYou {
            colors = [Color(red: 1.0, green: 0.70, blue: 0.25), Color(red: 0.96, green: 0.62, blue: 0.04)]
        } else if sessionCount == 0 {
            colors = [Color(red: 0.68, green: 0.68, blue: 0.70), Color(red: 0.56, green: 0.56, blue: 0.58)]
        } else {
            colors = [Color(red: 0.24, green: 0.63, blue: 1.0), Color.accentColor]
        }
        return LinearGradient(colors: colors, startPoint: .top, endPoint: .bottom)
    }

    @ViewBuilder
    private var previewLine: some View {
        if let preview {
            if preview.needsYou {
                HStack(spacing: 4) {
                    Text(SessionFolderCopy.Words(l10n).needsYouPreview)
                        .fontWeight(.medium)
                        .foregroundStyle(.orange)
                        .fixedSize(horizontal: true, vertical: false)
                    Text("·")
                        .foregroundStyle(.tertiary)
                    Text(preview.title)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .font(.orbitLabel)
            } else {
                HStack(spacing: 4) {
                    Text(preview.title)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    if let time = preview.timestamp.flatMap({ RelativeTime.format($0) }) {
                        Text("·")
                            .foregroundStyle(.tertiary)
                        Text(time)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
                .font(.orbitLabel)
            }
        } else {
            Text(SessionFolderCopy.Words(l10n).emptyPreview)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
    }
    #endif

    /// What the clock says: the full-runner wait when that gate names it, else plain Queued (web's tip).
    private var clockHint: String {
        waiting > 0 ? l10n.t(OrbitL10n.Sessions.folderHeldByFullRunner, ["count": .number(waiting)])
            : SessionDisplayState.queued.localizedWord(l10n)
    }

    private var waitingWords: String {
        waiting > 0 || queued ? ", \(clockHint)" : ""
    }

    /// What VoiceOver reads for the state the trailing slot draws — the same words the session rows
    /// use for the same facts.
    private var folderStatusWords: String {
        let prefix = isPinned ? "\(l10n.t(OrbitL10n.Sessions.listSectionPinned)), " : ""
        let sessions = OrbitL10n.Argument.number(sessionCount)
        switch status {
        case .needsYou(let count): return prefix + l10n.t(OrbitL10n.Sessions.folderStateNeedsYou, ["waiting": .number(count), "count": sessions]) + waitingWords
        case .running:             return prefix + l10n.t(OrbitL10n.Sessions.folderStateRunning, ["count": sessions])
        case .idle:                return prefix + l10n.t(OrbitL10n.Sessions.folderSessions, ["count": sessions]) + waitingWords
        }
    }
}

/// A folder about to be deleted (design §3.4). Held by whichever surface raised the question.
struct SessionFolderDeletion: Equatable {
    let folder: SessionFolder
}

private struct FolderRowHoveredKey: EnvironmentKey {
    static let defaultValue = false
}

private struct SessionRowShowsHairlineKey: EnvironmentKey {
    static let defaultValue = true
}

extension EnvironmentValues {
    var folderRowHovered: Bool {
        get { self[FolderRowHoveredKey.self] }
        set { self[FolderRowHoveredKey.self] = newValue }
    }

    /// macOS: whether a session row draws the hairline under it. Off for the rows of a folder opened in place.
    var sessionRowShowsHairline: Bool {
        get { self[SessionRowShowsHairlineKey.self] }
        set { self[SessionRowShowsHairlineKey.self] = newValue }
    }
}

extension View {
    /// macOS: gives a folder row the web's hover background (`--bg-hover`), the triangle that opens it in
    /// place (`onToggle`, nil for an empty folder), and a trailing `⋯` actions menu (`New Session`,
    /// `Pin`/`Unpin`, `Rename…`, `Delete Folder…`) while hovered. No-op on iOS.
    @ViewBuilder func orbitFolderRow(folder: SessionFolder, expanded: Bool, onToggle: (() -> Void)?,
                                     onNewSession: (() -> Void)? = nil,
                                     onTogglePin: (() -> Void)? = nil,
                                     onRename: @escaping () -> Void,
                                     onDelete: @escaping () -> Void) -> some View {
        #if os(macOS)
        self.modifier(MacFolderRowHighlight(folder: folder, expanded: expanded, onToggle: onToggle,
                                            onNewSession: onNewSession,
                                            onTogglePin: onTogglePin, onRename: onRename, onDelete: onDelete))
        #else
        self
        #endif
    }
}

#if os(macOS)
private struct FolderRowSurfaceKey: EnvironmentKey {
    static let defaultValue: Color = OrbitTokens.Palette.bgBase
}

private struct FolderRowPinnedKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// The folder row is the one held under the list's head (`MacPinnedFolder`), over the list's rows.
    var folderRowPinned: Bool {
        get { self[FolderRowPinnedKey.self] }
        set { self[FolderRowPinnedKey.self] = newValue }
    }

    /// What a folder row is filled with, which the ring around its icon's marks blends into (web `--row-bg`).
    var folderRowSurface: Color {
        get { self[FolderRowSurfaceKey.self] }
        set { self[FolderRowSurfaceKey.self] = newValue }
    }
}

private struct MacFolderRowHighlight: ViewModifier {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    @Environment(\.folderRowPinned) private var pinned
    let folder: SessionFolder
    let expanded: Bool
    let onToggle: (() -> Void)?
    let onNewSession: (() -> Void)?
    let onTogglePin: (() -> Void)?
    let onRename: () -> Void
    let onDelete: () -> Void
    @State private var hovering = false
    @State private var hoveringMore = false
    @State private var hoveringToggle = false
    @State private var menuOpen = false
    @State private var hoverID = UUID()

    /// Not while the pointer is on the triangle: only its box lights there, so the row's click (the page)
    /// reads apart from the triangle's (open in place).
    private var lit: Bool { (hovering && !hoveringToggle) || menuOpen }

    /// The open conversation is in this folder, folded away: the row says so in the selection's tint.
    private var holdsOpenSession: Bool {
        guard !expanded, let id = app.selectedAgentSessionID else { return false }
        return app.session(id: id)?.folderId == folder.id
    }

    private var surface: Color {
        if holdsOpenSession { return lit ? OrbitTokens.Palette.brandTintHover : OrbitTokens.Palette.brandTint }
        return lit ? OrbitTokens.Palette.bgHover : OrbitTokens.Palette.bgBase
    }

    func body(content: Content) -> some View {
        content
            .environment(\.folderRowHovered, hovering || menuOpen)
            .environment(\.folderRowSurface, surface)
            .overlay(alignment: .leading) {
                if let onToggle {
                    toggle(onToggle)
                }
            }
            .overlay(alignment: .trailing) {
                if hovering || menuOpen {
                    OrbitMenu(align: .trailing, minWidth: 180, onOpenChange: { menuOpen = $0 }) {
                        if let onNewSession {
                            OrbitMenuAction(SessionFolderCopy.Words(l10n).newSession, systemImage: "square.and.pencil", action: onNewSession)
                        }
                        if let onTogglePin {
                            OrbitMenuAction(folder.isPinned ? SessionFolderCopy.Words(l10n).unpin : SessionFolderCopy.Words(l10n).pin,
                                            systemImage: folder.isPinned ? "pin.slash" : "pin", action: onTogglePin)
                        }
                        OrbitMenuAction(SessionFolderCopy.Words(l10n).rename, systemImage: "pencil", action: onRename)
                        OrbitMenuAction(SessionFolderCopy.Words(l10n).delete, systemImage: "trash", role: .destructive, action: onDelete)
                    } label: { isOpen in
                        Image(systemName: "ellipsis")
                            .font(.orbitGlyph)
                            .foregroundStyle((hoveringMore || isOpen) ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                            .frame(width: 24, height: 24)
                            .background(
                                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                                    .fill((hoveringMore || isOpen) ? OrbitTokens.Palette.bgHoverStrong : Color.clear)
                            )
                            .contentShape(Rectangle())
                    }
                    .onHover { hoveringMore = $0 }
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.folderActions))
                    .padding(.trailing, 4)
                }
            }
            .onHover { inside in
                hovering = inside
                if !inside { (hoveringMore, hoveringToggle) = (false, false) }
                if pinned { return OrbitExclusiveRowHover.setOnHeldRow(hoverID, hovering: inside) }
                let hovering = $hovering, hoveringMore = $hoveringMore, hoveringToggle = $hoveringToggle
                OrbitExclusiveRowHover.set(hoverID, hovering: inside) {
                    hovering.wrappedValue = false
                    hoveringMore.wrappedValue = false
                    hoveringToggle.wrappedValue = false
                }
            }
            .onDisappear {
                if pinned { OrbitExclusiveRowHover.setOnHeldRow(hoverID, hovering: false) }
            }
            .orbitListRow(selected: holdsOpenSession, hovered: lit)
            .environment(\.orbitListRowHorizontalInset, 0)
    }

    /// The web's `.session-folder-toggle`: a target 32pt wide from the row's edge and as tall as the row, its triangle
    /// centred where a session row's icon is, with hover lighting a 28pt box around the 9pt triangle.
    private func toggle(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "arrowtriangle.right.fill")
                .font(.orbitMicroLabel)
                .scaleEffect(0.8)
                .foregroundStyle(hoveringToggle ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text4)
                .rotationEffect(.degrees(expanded ? 90 : 0))
                .animation(.easeInOut(duration: 0.15), value: expanded)
                .frame(width: OrbitTextScale.points(28), height: OrbitTextScale.points(28))
                .background(RoundedRectangle(cornerRadius: OrbitTextScale.points(5), style: .continuous)
                    .fill(hoveringToggle ? OrbitTokens.Palette.bgHoverStrong : Color.clear))
                .frame(width: OrbitTextScale.points(32), height: OrbitTokens.ListRow.folderHeight)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hoveringToggle = $0 }
        .accessibilityLabel(SessionFolderCopy.toggle(folder.name, expanded: expanded, l10n: l10n))
    }
}

/// One row of the Mac list's folder block: a folder, or what stands under one opened in place. The block
/// is one array drawn by one `ForEach`, each element one row view.
struct MacFolderBlockRow: Identifiable {
    enum Kind {
        case folder
        case session(Session, project: SessionProjectRow?, mark: SessionProjectMark?)
        case loading
        case failed
        case empty
        case showAll(Int)
    }
    let folder: SessionFolderRow
    let kind: Kind
    /// The last row of an open folder, which ends in 8pt of space.
    var endsFolder = false

    /// A session's own row id, so the list scrolls to it as to any other session's.
    var id: String {
        switch kind {
        case .folder: return "folder:\(folder.id)"
        case .session(let session, _, _): return session.id
        case .loading: return "loading:\(folder.id)"
        case .failed: return "failed:\(folder.id)"
        case .empty: return "empty:\(folder.id)"
        case .showAll: return "all:\(folder.id)"
        }
    }

    /// What the list selects by, as `SessionListRow` tags it; nil for a row that is not a session's.
    var selectionID: String? {
        guard case .session(let session, let project, _) = kind else { return nil }
        return project?.coordinator?.id ?? session.id
    }
}

/// A line of an open folder that is not a session's: grey rows while its first read is out, why it
/// failed, that it holds nothing here, or Show all (web `.session-folder-note`, `.session-folder-show-all`).
struct MacFolderNoteRow: View {
    @Environment(\.l10n) private var l10n
    let kind: MacFolderBlockRow.Kind
    let onRetry: () -> Void
    let onShowAll: () -> Void
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 8) {
            switch kind {
            case .loading:
                RoundedRectangle(cornerRadius: 4)
                    .fill(OrbitTokens.Palette.bgHover)
                    .frame(width: OrbitTextScale.points(180), height: OrbitTextScale.points(8))
                    .accessibilityLabel(l10n.t(OrbitL10n.Common.loading))
            case .failed:
                Text(SessionFolderCopy.loadFailed(l10n)).foregroundStyle(OrbitTokens.Palette.error)
                Button(SessionFolderCopy.tryAgain(l10n), action: onRetry)
                    .buttonStyle(.plain)
                    .foregroundStyle(OrbitTokens.Palette.brand)
            case .empty:
                Text(SessionFolderCopy.Words(l10n).emptyPreview).foregroundStyle(OrbitTokens.Palette.text4)
            case .showAll(let count):
                Button(action: onShowAll) {
                    HStack(spacing: 4) {
                        Text(SessionFolderCopy.showAll(count, l10n: l10n))
                        Image(systemName: "chevron.right").font(.orbitMicroLabel).accessibilityHidden(true)
                    }
                    .foregroundStyle(hovering && !OrbitExclusiveRowHover.isOnHeldRow
                                     ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                    .frame(maxWidth: .infinity, minHeight: OrbitTextScale.points(32), alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .onHover { hovering = $0 }
            case .folder, .session:
                EmptyView()
            }
        }
        .font(.orbitSubtext)
        // Under the session titles: the row's 28 step, its 8 inset, the 16 icon and the 12 after it.
        .padding(.leading, OrbitTextScale.points(64))
        .frame(maxWidth: .infinity, minHeight: OrbitTextScale.points(32), alignment: .leading)
    }
}
#endif

/// One folder's page (§3.3, mock 02's middle phone): the sessions filed in it, under its name and
/// its workspace's. Both shells render this same page — the compact shell pushes it onto the
/// Agents stack (system back and the left-edge swipe come with it), and a three-column shell draws
/// it in the session column, where `rowNavigation == .selection` adds the column's own back button.
struct SessionFolderPage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    /// Which folder, whose workspace, and the scope of the list it was opened from — carried by the
    /// frame that shows it.
    let address: SessionFolderAddress
    /// How this page's rows navigate: the container's fact, exactly as it is for the workspace
    /// list, and the same one read — the column has no system back button, so it gets one here.
    var rowNavigation: SessionRowNavigation = .push
    /// The session search field's text, where the container has one: a wide shell's session column
    /// keeps its search drawer over this page, so the field goes on working here — hits stand in for
    /// the sections, as they do over the workspace's list. A phone's pushed page has no field, and
    /// passes nil.
    var searchQuery: Binding<String>? = nil

    #if os(iOS)
    @State private var rowSwipe = RowSwipeState()
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif
    /// The row whose action was tapped — the sheets below are held by the page, as the workspace
    /// list holds its own, so they present reliably from a row's swipe or long-press menu.
    @State private var taggingSession: Session?
    @State private var sharingSession: Session?
    @State private var movingSession: Session?
    /// Rename… / Delete Folder… (the ⋯ menu, or a long press on the folder row outside), presented
    /// by the shared `sessionFolderManagement`.
    @State private var renamingFolder: SessionFolder?
    @State private var deletingFolder: SessionFolderDeletion?
    /// What came back for the search field's text — the same in-place search the workspace list runs.
    @State private var hits: [SessionSearchHit] = []
    @State private var hitsQuery = ""
    @State private var contentSearched = true
    @State private var searching = false
    /// The Pinned and Needs you sections' folds, shared with the workspace list's by their storage
    /// keys: folding one on one list folds it on both, which is what "the same list" means here.
    @AppStorage("sessionList.pinnedCollapsed") private var pinnedCollapsed = false
    @AppStorage("sessionList.needsYouCollapsed") private var needsYouCollapsed = false
    /// The last grouping drawn and its inputs (see `list(agent:)`).
    @State private var listingMemo = SessionListingMemo<SessionListGrouping>()
    #if os(iOS)
    /// A page pushed over this one (a conversation opened from it) leaves it mounted under the push,
    /// and Settings' sheet does too: `liveRowCues` is false then (`AgentsStackPage`).
    @Environment(\.liveRowCues) private var liveRowCues
    /// Set while the page shows through a cover being pulled away: an interactive swipe back brings
    /// it on screen (`onAppear`) before the stack pops, while `liveRowCues` still says covered.
    @State private var uncovering = false
    /// Everything else the body reads off the models, held with the grouping while covered (see the
    /// workspace list's `Readings`).
    @State private var heldReadings = SessionListReadings<Readings>()

    /// What the body reads off the models besides the grouping. Any one read left in a covered body
    /// keeps it subscribed, and every session event would then re-diff the hidden page.
    private struct Readings {
        var agent: Agent?
        var view: SessionView
        var folder: SessionFolder?
        var tags: [SessionTag]
        var sessionsLoading: Bool
        var listEnd: SessionListEnd?
    }

    private var freshReadings: Readings {
        let scope = listScope(seededView ? app.sessionListView(for: address.agentID) : address.view)
        return Readings(agent: app.agents?.agent(address.agentID), view: scope.view,
                        folder: app.sessionFolders.first { $0.id == address.folderID },
                        tags: app.sessionTags, sessionsLoading: app.agents?.isLoading(scope) ?? false,
                        listEnd: app.agents?.listEnd(scope))
    }

    /// Whether the page is on screen. Only the phone's stack covers it: a wide shell's column never
    /// sets `liveRowCues`, and the Mac's version of it follows the window, so the Mac holds nothing.
    private var listShowing: Bool { liveRowCues || uncovering }

    /// The readings a covered page draws from. Nil while it shows: the body reads the models then.
    private var covered: Readings? { listShowing ? nil : heldReadings.current }
    #else
    private var listShowing: Bool { true }
    #endif
    private var sessionTags: [SessionTag] {
        #if os(iOS)
        if let covered { return covered.tags }
        #endif
        return app.sessionTags
    }
    private var sessionsLoading: Bool {
        #if os(iOS)
        if let covered { return covered.sessionsLoading }
        #endif
        return app.agents?.isLoading(listScope(view)) ?? false
    }
    private var listEnd: SessionListEnd? {
        #if os(iOS)
        if let covered { return covered.listEnd }
        #endif
        return app.agents?.listEnd(listScope(view))
    }
    /// A row being dragged onto the page's head, out of the folder (the Mac's shortcut for Move, see
    /// `SessionFolderDrop`).
    @State private var drag = SessionDragState()

    /// Open / Completed: the workspace list's, shared both ways (docs/mocks/ios-folder-page-scope Q2,
    /// as web's folder head does). The page's frame carries the view it was opened in, which the
    /// shared one is set to once, when the page first shows (a folder opened by a completed
    /// session's id opens in Completed, and the list behind it follows).
    private var view: SessionView {
        #if os(iOS)
        if let covered { return covered.view }
        #endif
        return seededView ? app.sessionListView(for: address.agentID) : address.view
    }
    @State private var seededView = false
    /// Filter by Tag / Group by Tag on this page: the folder's own, dropped on Back, so the folder
    /// rows outside are never hidden by a filter set in here (board Q4, web's rule).
    @State private var tagFilter: String?
    @State private var groupByTag = false
    /// The page's list in `view`, and how it is read.
    private func listScope(_ view: SessionView) -> SessionListScope {
        SessionListScope(agentID: address.agentID, view: view, folderID: address.folderID,
                         byTag: tagFilter != nil || groupByTag, whose: app.accounts.sessionScope)
    }

    private var agent: Agent? {
        #if os(iOS)
        if let covered { return covered.agent }
        #endif
        return app.agents?.agent(address.agentID)
    }
    private var folder: SessionFolder? {
        #if os(iOS)
        if let covered { return covered.folder }
        #endif
        return app.sessionFolders.first { $0.id == address.folderID }
    }
    /// What the page's grouping is computed from, read off the models each pass (see the
    /// workspace list's `listInputs`).
    private var listInputs: SessionListInputs {
        SessionListInputs(workspaceID: address.agentID, sessions: app.agents?.agentSessions ?? [],
                          pages: app.agents?.pages(listScope(view)),
                          placements: app.agents?.placements(listScope(view)) ?? [],
                          tagFilter: tagFilter, folderID: address.folderID, accountSessions: app.openProjectSessions,
                          allSessions: app.agents?.allProjectSessions ?? [], folders: app.sessionFolders,
                          projects: app.projects?.sidebarProjects ?? [], watches: app.watches?.summaries ?? [:],
                          view: view, groupByTag: groupByTag, searching: isSearching,
                          runnerOffline: app.agents?.runnerIsOffline(agent?.runnerId) ?? false,
                          recaps: app.user?.preferences?.showRecaps ?? true, language: l10n.language)
    }
    /// The whole grouping, from its inputs alone (see the workspace list's).
    private static func grouping(_ inputs: SessionListInputs, _ lines: SessionLineCache) -> SessionListGrouping {
        let projectListing = Self.projectListing(inputs, lines)
        let sessions = Self.sessions(projectListing, inputs)
        let projectRows = Dictionary(uniqueKeysWithValues: projectListing.projects.map { ($0.id, $0) })
        return SessionListGrouping(projectListing: projectListing,
                                   folderListing: SessionFolderListing(folders: [], sessions: sessions),
                                   timeSections: Self.timeSections(sessions, inputs), projectRows: projectRows)
    }
    /// The folder's sessions, in the list's order — the page's own list, and what the Move panel
    /// counts its folders over.
    private static func sessions(_ projectListing: SessionProjectListing, _ inputs: SessionListInputs) -> [Session] {
        let ungrouped = SessionFolderGrouping.sessions(inputs.shownSessions, inFolder: inputs.folderID ?? "",
                                                      view: inputs.view)
        guard SessionProjectGrouping.listShowsProjects(view: inputs.view, byTag: inputs.byTag) else { return ungrouped }
        return projectListing.entries.map(\.timeGroupingSession)
    }
    private static func projectListing(_ inputs: SessionListInputs, _ lines: SessionLineCache) -> SessionProjectListing {
        let l10n = OrbitL10n(inputs.language)
        if let paged = inputs.pagedListing(line: { lines.line(for: $0, watching: inputs.watch(for: $0.id), l10n: l10n) },
                                           l10n: l10n) { return paged }
        // The grouping reads only the coordinators out of these, so only they are copied out of the
        // account's lists — not several hundred sessions each, concatenated whole on every pass.
        let isCoordinator = { (session: Session) in session.projectMembership?.role == .coordinator }
        let coordinators = inputs.allSessions.filter(isCoordinator) + inputs.accountSessions.filter(isCoordinator)
        // Only the sessions the grouping looks a watch up for — the folder's workspace list and the
        // projects' coordinators — not every session of the account (see the workspace list's).
        let watched = inputs.shownSessions + coordinators
        return SessionProjectGrouping.listing(inputs.shownSessions,
                                      folders: inputs.workspaceFolders,
                                      projects: inputs.projects, view: inputs.view,
                                      byTag: inputs.byTag, searching: inputs.searching, folderID: inputs.folderID,
                                      workspaceID: inputs.workspaceID,
                                      runnerOffline: inputs.runnerOffline,
                                      coordinators: coordinators,
                                      contentSessions: inputs.view == .open ? inputs.accountSessions : inputs.allSessions,
                                      watching: Dictionary(watched.compactMap { session in
                                          inputs.watch(for: session.id).map { (session.id, $0) }
                                      }, uniquingKeysWith: { _, latest in latest }),
                                      line: { lines.line(for: $0, watching: inputs.watch(for: $0.id), l10n: l10n) },
                                      l10n: l10n)
    }
    private static func timeSections(_ sessions: [Session], _ inputs: SessionListInputs) -> [SessionTimeSection] {
        SessionTimeGrouping.sections(sessions, pinnedFirst: inputs.view.isDrawnAsOpen && inputs.tagFilter == nil,
                                     attention: inputs.view.isDrawnAsOpen)
    }
    private var query: String {
        searchQuery?.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }
    private var isSearching: Bool { !query.isEmpty }

    var body: some View {
        // While a page covers this one (`listShowing`), nothing is read off the models: the grouping
        // and the rest of the readings hand back what they held, and the hidden page stops
        // regrouping and re-diffing on every session event. The pass that shows it again reads and
        // regroups once. Before anything below asks for `covered`:
        #if os(iOS)
        let _ = heldReadings.value(showing: listShowing) { freshReadings }
        #endif
        Group {
            if let agent {
                list(agent: agent)
            } else {
                // The workspace itself is gone (or the list it belongs to hasn't loaded): there is
                // nothing to draw the page over, so say so rather than show an empty list.
                ContentUnavailableView(l10n.t(OrbitL10n.Common.folderUnavailable), systemImage: "folder")
            }
        }
        .toolbar {
            // The phone's back button is the stack's; the wide shell's column has no stack, so the
            // page brings its own (§3.3).
            if rowNavigation == .selection {
                ToolbarItem(placement: backPlacement) {
                    Button {
                        app.leaveFolder(address.folderID)
                    } label: {
                        Label(l10n.t(OrbitL10n.Common.back), systemImage: "chevron.backward")
                    }
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.folderBackToList))
                    .modifier(noFolderDropTarget)
                }
            }
            ToolbarItem(placement: .principal) { title }
            ToolbarItem(placement: actionPlacement) { folderMenu }
            ToolbarItem(placement: actionPlacement) {
                Button {
                    app.startComposingSession(inFolder: address.folderID, of: address.agentID)
                } label: {
                    Label(l10n.t(OrbitL10n.Common.newSession), systemImage: "square.and.pencil")
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listStartSessionIn, ["folder": .text(titleText)]))
            }
        }
        // The two management asks, in the same words the row's long-press menu asks them in.
        .sessionFolderManagement(renaming: $renamingFolder, deleting: $deletingFolder)
        .sheet(item: $taggingSession) { s in
            SessionTagSheet(session: s).environment(app)
        }
        .sheet(item: $sharingSession) { s in
            if let baseURL = app.baseURL {
                ShareSheet(kind: .session, rootID: s.id, baseURL: baseURL, tokenStore: app.tokenStore,
                           guests: .of(s, agents: app.agents),
                           onAccessChange: { Task { await app.reloadSessionLists() } })
            }
        }
        .sheet(item: $movingSession) { s in
            if let workspace = app.agents?.agent(s.agent?.id ?? s.agentId ?? address.agentID) {
                SessionMoveSheet(session: s, workspace: workspace, listed: app.agents?.allSessions ?? [],
                                 folderCounts: app.agents?.pages(SessionListScope(agentID: workspace.id, view: view))?.folderCounts)
                    .environment(app)
            }
        }
        // Keep the page's rows fresh while it is the page on screen: pushing it cancels the list
        // beneath (`AgentPanes`' own task), and in a wide shell it replaces that list outright.
        // Completed keeps its poll; Open is served by the app's shared snapshot, so one read is
        // enough there. The poll follows the control stream, as the workspace's own Completed list
        // does (`ViewPoll`, docs/list-freshness-design.md §4 R6).
        #if os(iOS)
        // A covered page starts showing before `liveRowCues` says so: an interactive swipe back
        // brings it on screen while the page above is still on the stack. It reads the models again
        // from then on, so the rows sliding in are current ones. A swipe abandoned halfway covers it
        // again (`onDisappear`), and the stack moving either way starts over from `liveRowCues`.
        .onAppear { if !liveRowCues { uncovering = true } }
        .onDisappear { uncovering = false }
        .onChange(of: liveRowCues) { _, _ in uncovering = false }
        #endif
        .onAppear {
            guard !seededView else { return }
            app.setSessionListView(address.view, for: address.agentID)
            seededView = true
        }
        .task(id: listScope(view).source) {
            await app.agents?.loadSessions(listScope(view))
            await app.projects?.load()
            guard !listScope(view).isAppOpen else { return }
            await ViewPoll.run(app, every: 4, streamDown: SessionListPage.streamDown, hints: { app.lifecycleHints }) {
                await app.agents?.loadSessions(listScope(view))
            }
        }
        .task(id: query) { await runSearch() }
    }

    private func folderSelection(projectRows: [String: SessionProjectRow]) -> Binding<String?>? {
        guard rowNavigation == .selection else { return nil }
        #if os(macOS)
        return Binding(
            get: { app.selectedAgentSessionID },
            set: { next in
                if let id = next,
                   let project = projectRows.values.first(where: { $0.coordinator?.id == id }) {
                    app.openMacProjectRowBySelection(project, agentID: address.agentID, view: view)
                } else {
                    app.selectedAgentSessionID = next
                }
            })
        #else
        @Bindable var app = app
        return $app.selectedAgentSessionID
        #endif
    }

    /// The page's list: an ordinary session list — the recency sections with their Pinned fold, the
    /// rows as every other list draws them (see `SessionListRow`), and the same pull-to-refresh.
    private func list(agent: Agent) -> some View {
        @Bindable var app = app
        // One grouping, regrouped only when its inputs change, which the list's closures and its
        // empty state share (see the workspace list's `body`).
        let grouping = listingMemo.value(for: listInputs, showing: listShowing, compute: Self.grouping)
        let sessions = grouping.folderListing.sessions
        let timeSections = grouping.timeSections
        let projectRows = grouping.projectRows
        let projectMarks = grouping.projectListing.marks
        return List(selection: folderSelection(projectRows: projectRows)) {
            if isSearching {
                searchResults
            } else if groupByTag {
                // Group by Tag is the phone's and iPad's menu entry; the Mac's list has none.
                #if os(iOS)
                ForEach(SessionTagGrouping.sections(sessions)) { section in
                    tagGroupSection(section)
                }
                #endif
            } else {
                ForEach(Array(timeSections.enumerated()), id: \.element.id) { index, section in
                    folderSection(index: index, section: section, projects: projectRows, marks: projectMarks)
                }
            }
            if !isSearching, let listEnd, let agents = app.agents {
                SessionListEndRow(agents: agents, end: listEnd).id(listEnd)
            }
        }
        .listStyle(.plain)
        // The Sessions list's soft top edge, not the hard strip iOS 26 picks here (the owner,
        // 2026-11-12, docs/mocks/ios-header-soft-edge/04-board.html).
        .softTopEdgeEffect()
        .orbitListSelectionByRows()   // macOS: the rows draw the web's brand-tint selection (`SessionListRow`)
        .sessionDragScrollHost(drag)
        #if os(iOS)
        .rowSwipeList(rowSwipe)
        // A regular iPad draws the view as the workspace list does, a segmented control over the
        // list; the ≡ menu then leaves it out, as the list's does.
        .topInsetClearOfRefresh {
            if showsPersistentScope {
                VStack(spacing: 0) {
                    Picker(l10n.t(OrbitL10n.Sessions.listScope), selection: Binding(get: { view }, set: { pick($0) })) {
                        ForEach(SessionView.pickerCases) { Text($0.localizedTitle(l10n)).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listScope))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    Divider()
                }
                .background(.bar)
            }
        }
        #endif
        .refreshable {
            await app.agents?.loadSessions(listScope(view))
        }
        .overlay {
            if isSearching {
                if hits.isEmpty && !searching && !hitsQuery.isEmpty {
                    ContentUnavailableView(l10n.t(OrbitL10n.Sessions.listNoMatches), systemImage: "magnifyingglass",
                                           description: Text(l10n.t(OrbitL10n.Sessions.listNothingMatches, ["query": .text(hitsQuery)])))
                }
            } else if sessions.isEmpty && !sessionsLoading {
                ContentUnavailableView(emptyTitle, systemImage: "folder")
            }
        }
    }

    /// Move, over the folder's name, and the workspace it belongs to under it in grey — the page's
    /// own title, as the folder page in the mock carries it.
    private var title: some View {
        VStack(spacing: 1) {
            Text(titleText)
                .font(.headline)
            if let agent {
                // Outside Open the line names the view too (board ④): a Completed page otherwise
                // reads like Open's with fewer sections.
                HStack(spacing: 3) {
                    Text(agent.name)
                        .lineLimit(1)
                    if view != .open {
                        Text("· \(view.localizedTitle(l10n))")
                            .fontWeight(.semibold)
                            .fixedSize()
                    }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: 240)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .modifier(noFolderDropTarget)
    }

    /// On a folder's page the head — its title and its back button — is where a row dragged out of
    /// the folder is dropped: No Folder, as the Move panel's first entry.
    private var noFolderDropTarget: NoFolderDropTarget {
        NoFolderDropTarget(enabled: true, workspaceID: address.agentID, drag: drag, app: app)
    }

    private var titleText: String { folder?.name ?? l10n.t(OrbitL10n.Sessions.folderFolder) }

    /// The way back to the workspace's list and the page's actions, where each platform's bar puts
    /// them (as the project's sessions page places its own).
    private var backPlacement: ToolbarItemPlacement {
        #if os(iOS)
        .topBarLeading
        #else
        .navigation
        #endif
    }
    private var actionPlacement: ToolbarItemPlacement {
        #if os(iOS)
        .topBarTrailing
        #else
        .primaryAction
        #endif
    }

    /// The workspace list's own ≡ menu (docs/mocks/ios-folder-page-scope, option A): the view, then
    /// Filter by Tag and Group by Tag, then the folder's Rename… and Delete Folder… where ⋯ held them.
    /// Trash has no folders, so it leaves for the workspace's Trash (↗), as web's does. On the Mac
    /// the view is an inline picker, as its list head's menu has it.
    private var folderMenu: some View {
        #if os(iOS)
        Menu {
            if !showsPersistentScope {
                ForEach(SessionView.pickerCases) { v in
                    Button { pick(v) } label: {
                        Label { Text(v.localizedTitle(l10n)) } icon: { tick(v == view) }
                        if v == .trash { Text(SessionFolderCopy.Words(l10n).trashLeaves) }
                    }
                    .accessibilityAddTraits(v == view ? .isSelected : [])
                }
            }
            if !sessionTags.isEmpty {
                if !showsPersistentScope { Divider() }
                tagMenu
            }
            Divider()
            folderActions
        } label: {
            Image(systemName: menuFilled ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease")
        }
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.folderMenuLabel, ["view": .text(view.localizedTitle(l10n))]))
        #else
        OrbitMenu(align: .trailing, minWidth: 200) {
            OrbitMenuSection {
                for option in SessionView.pickerCases {
                    OrbitMenuAction(option.localizedTitle(l10n), selected: view == option) {
                        pick(option)
                    }
                }
            }
            OrbitMenuSection {
                if let folder {
                    OrbitMenuAction(folder.isPinned ? SessionFolderCopy.Words(l10n).unpin : SessionFolderCopy.Words(l10n).pin,
                                    systemImage: folder.isPinned ? "pin.slash" : "pin") {
                        app.setSessionFolderPinned(folder, pinned: !folder.isPinned)
                    }
                }
                OrbitMenuAction(SessionFolderCopy.Words(l10n).rename, systemImage: "pencil") {
                    renamingFolder = folder
                }
                OrbitMenuAction(SessionFolderCopy.Words(l10n).delete, systemImage: "trash", role: .destructive, disabled: folder == nil) {
                    deletingFolder = folder.map { SessionFolderDeletion(folder: $0) }
                }
            }
        } label: { isOpen in
            MacMenuIconTrigger(
                systemImage: menuFilled ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease",
                isOpen: isOpen,
                size: 28
            )
        }
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.folderMenuLabel, ["view": .text(view.localizedTitle(l10n))]))
        #endif
    }

    /// Solid while the page shows something narrower than its Open list: another view (where this
    /// menu is what picks it) or a tag filter — the list's own rule.
    private var menuFilled: Bool {
        tagFilter != nil || (view != .open && !showsPersistentScope)
    }

    /// Open and Completed switch this page and the list behind it (they are one choice); Trash takes
    /// the workspace's Trash, leaving the folder.
    private func pick(_ next: SessionView) {
        app.setSessionListView(next, for: address.agentID)
        if next == .trash { app.leaveFolder(address.folderID) }
    }

    private var showsPersistentScope: Bool {
        #if os(iOS)
        SessionListPresentation.resolve(isCompactWidth: horizontalSizeClass == .compact).showsPersistentScope
        #else
        false
        #endif
    }

    /// What an empty page says: the folder, and the view or tag that emptied it.
    private var emptyTitle: String {
        typealias K = OrbitL10n.Sessions
        if let tag = sessionTags.first(where: { $0.id == tagFilter }) {
            let key = view.isDrawnAsOpen ? K.folderNoneTagged
                : view == .completed ? K.folderNoneCompletedTagged : K.folderNoneTrashTagged
            return l10n.t(key, ["tag": .text(tag.name)])
        }
        return l10n.t(view.isDrawnAsOpen ? K.folderNothing
                      : view == .completed ? K.folderNoneCompleted : K.folderNoneTrash)
    }

    #if os(iOS)
    /// Filter by Tag and Group by Tag, as the workspace list's menu draws them.
    @ViewBuilder
    private var tagMenu: some View {
        Menu {
            Toggle(isOn: Binding(get: { tagFilter == nil }, set: { if $0 { tagFilter = nil } })) {
                Text(l10n.t(OrbitL10n.Sessions.listAll))
            }
            ForEach(sessionTags) { tag in
                Toggle(isOn: Binding(get: { tagFilter == tag.id },
                                     set: { tagFilter = $0 ? tag.id : nil })) {
                    Text(tag.name)
                }
            }
        } label: {
            Label(l10n.t(OrbitL10n.Sessions.listFilterByTag), systemImage: "tag")
            if let active = sessionTags.first(where: { $0.id == tagFilter }) {
                Text(active.name)
            }
        }
        Button { groupByTag.toggle() } label: {
            Label { Text(l10n.t(OrbitL10n.Sessions.listGroupByTag)) } icon: { tick(groupByTag) }
        }
        .accessibilityAddTraits(groupByTag ? .isSelected : [])
    }
    #endif

    @ViewBuilder
    private var folderActions: some View {
        if let folder {
            Button {
                app.setSessionFolderPinned(folder, pinned: !folder.isPinned)
            } label: {
                Label(folder.isPinned ? SessionFolderCopy.Words(l10n).unpin : SessionFolderCopy.Words(l10n).pin,
                      systemImage: folder.isPinned ? "pin.slash" : "pin")
            }
        }
        Button {
            renamingFolder = folder
        } label: {
            Label(SessionFolderCopy.Words(l10n).rename, systemImage: "pencil")
        }
        Button(role: .destructive) {
            deletingFolder = folder.map { SessionFolderDeletion(folder: $0) }
        } label: {
            Label(SessionFolderCopy.Words(l10n).delete, systemImage: "trash")
        }
        .disabled(folder == nil)
    }

    #if os(iOS)
    private func tick(_ on: Bool) -> Image {
        on ? Image(systemName: "checkmark") : Image(uiImage: Self.clearTick)
    }

    private static let clearTick = UIImage(systemName: "checkmark")?
        .withTintColor(.clear, renderingMode: .alwaysOriginal) ?? UIImage()

    /// One tag's sessions under the tag's header band, as the workspace list's Group by Tag draws it.
    @ViewBuilder private func tagGroupSection(_ section: SessionTagSection) -> some View {
        TitledListSection {
            ForEach(section.sessions) { s in
                listRow(s, projects: [:], marks: [:])
            }
        } title: {
            if let tag = section.tag {
                HStack(spacing: 6) {
                    Circle().fill(Color(tagHex: tag.color)).frame(width: 8, height: 8)
                    Text(tag.name).textCase(nil)
                }
            } else {
                Text(l10n.t(OrbitL10n.Sessions.listUntagged)).textCase(nil)
            }
        }
    }
    #endif

    /// One recency section of the page's list. The section is the row the List's ForEach draws;
    /// which header it takes and whether its rows show is decided here, off the one grouping.
    @ViewBuilder
    private func folderSection(index: Int, section: SessionTimeSection,
                               projects: [String: SessionProjectRow],
                               marks: [String: SessionProjectMark]) -> some View {
        if index == 0, section.title == "Today" {
            // The leading "Today" keeps no title, exactly as the workspace list draws it
            // (the first row drops its top separator with the title).
            #if os(iOS)
            let usesCircleSwipe: Bool = {
                if #available(iOS 26.0, *) {
                    return SessionListPresentation.resolve(isCompactWidth: horizontalSizeClass == .compact) == .compact
                }
                return false
            }()
            ForEach(section.sessions) { session in
                listRow(session, projects: projects, marks: marks)
                    .listRowSeparator(usesCircleSwipe || session.id == section.sessions.first?.id
                                      ? .hidden : .automatic,
                                      edges: .top)
            }
            #else
            ForEach(section.sessions) { session in
                listRow(session, projects: projects, marks: marks)
            }
            #endif
        } else if let folded = sectionFold(section.title) {
            TitledListSection {
                ForEach(folded.wrappedValue ? [] : section.sessions) {
                    listRow($0, projects: projects, marks: marks)
                }
            } title: {
                foldSectionHeader(section.title, folded: folded)
            }
        } else {
            TitledListSection {
                ForEach(section.sessions) { listRow($0, projects: projects, marks: marks) }
            } title: {
                Text(SessionSectionL10n.title(section.title, l10n)).textCase(nil)
            }
        }
    }

    /// One row, through the same builder the workspace list draws every entry with, so a folder's
    /// page and the list outside behave identically.
    @ViewBuilder private func listRow(_ s: Session, projects: [String: SessionProjectRow],
                                      marks: [String: SessionProjectMark]) -> some View {
        SessionListEntryRow(
            session: s, project: projects[s.id], mark: marks[s.id], view: view, agentID: address.agentID,
            navigation: rowNavigation, drag: drag,
            // Somewhere to drop a row: the page's head, in the wide shell that draws a back button there.
            dropTargets: !isSearching,
            onTag: { taggingSession = $0 }, onShare: { sharingSession = $0 }, onMove: { movingSession = $0 })
    }

    /// A folding section's header (Pinned, Needs you): its title, and a chevron that points down
    /// while the rows show and right once they are folded away, the whole band being the button.
    private func foldSectionHeader(_ title: String, folded: Binding<Bool>) -> some View {
        let pinned = title == "Pinned"
        let shows = l10n.t(pinned ? OrbitL10n.Sessions.listPinnedShows : OrbitL10n.Sessions.listNeedsYouShows)
        let hides = l10n.t(pinned ? OrbitL10n.Sessions.listPinnedHides : OrbitL10n.Sessions.listNeedsYouHides)
        return Button {
            withAnimation { folded.wrappedValue.toggle() }
        } label: {
            HStack {
                Text(SessionSectionL10n.title(title, l10n)).textCase(nil)
                Spacer()
                Image(systemName: "chevron.right")
                    .rotationEffect(.degrees(folded.wrappedValue ? 0 : 90))
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isHeader)
        .accessibilityHint(folded.wrappedValue ? shows : hides)
    }

    /// The fold of a section that folds to its header (Pinned, Needs you); nil for one that doesn't.
    private func sectionFold(_ title: String) -> Binding<Bool>? {
        switch title {
        case "Pinned": return $pinnedCollapsed
        case "Needs you": return $needsYouCollapsed
        default: return nil
        }
    }

    /// Search hits, standing in for the sections while the field has text — the workspace list's
    /// own rows and words, since the field is the app's search wherever it is typed.
    @ViewBuilder private var searchResults: some View {
        TitledListSection {
            ForEach(hits) { hit in
                Button { app.route(to: .session(hit.id)) } label: {
                    SessionSearchRow(hit: hit, query: hitsQuery)
                }
                .buttonStyle(.plain)
            }
        } title: {
            Text(contentSearched
                 ? l10n.t(OrbitL10n.Sessions.listAllSessions)
                 : l10n.t(OrbitL10n.Sessions.listNamesOnly))
                .textCase(nil)
        }
    }

    /// Debounced server-side search behind the field. `.task(id:)` cancels the previous run on each
    /// keystroke, so the sleep *is* the debounce — a cancelled run never reaches the request.
    private func runSearch() async {
        let q = query
        guard !q.isEmpty else {
            hits = []
            hitsQuery = ""
            return
        }
        try? await Task.sleep(for: sessionSearchDebounce)
        if Task.isCancelled { return }
        searching = true
        defer { searching = false }
        guard let res = await app.searchSessions(q), !Task.isCancelled else { return }
        hits = res.hits
        contentSearched = res.contentSearched
        hitsQuery = res.q
    }
}

/// Rename… and Delete Folder… — the two management acts (§3.4) — presented from whichever surface
/// offered them: a folder row's long-press menu, or a folder page's ⋯. One modifier, so the two ask
/// the same question in the same words, and rename's refusal and delete's failure land the same way
/// wherever they were raised.
private struct SessionFolderManagement: ViewModifier {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    @Binding var renaming: SessionFolder?
    @Binding var deleting: SessionFolderDeletion?
    /// The rename prompt's draft, seeded from the folder's current name when the prompt opens and
    /// kept through a refusal, so another try starts from what was typed.
    @State private var draft = ""
    /// Why the last rename / delete didn't go through, shown as an alert.
    @State private var failure: Failure?

    private struct Failure: Identifiable {
        let id = UUID()
        let title: String
        let message: String
    }

    func body(content: Content) -> some View {
        content
            .alert(SessionFolderCopy.Words(l10n).renameTitle, isPresented: renamingPresented) {
                TextField(SessionFolderCopy.Words(l10n).namePlaceholder, text: $draft)
                // Default action, so Return in the field saves, as it creates in the Move panel.
                Button(SessionFolderCopy.Words(l10n).save) { rename() }
                    .keyboardShortcut(.defaultAction)
                Button(SessionFolderCopy.Words(l10n).cancel, role: .cancel) {}
            }
            .onChange(of: renaming) { _, folder in
                if let folder { draft = folder.name }
            }
            .orbitConfirmation(deleteTitle, isPresented: deletingPresented) {
                Button(SessionFolderCopy.Words(l10n).deleteConfirm, role: .destructive) { delete() }
                Button(SessionFolderCopy.Words(l10n).cancel, role: .cancel) {}
            } message: {
                Text(SessionFolderCopy.Words(l10n).deleteMessage)
            }
            .alert(failure?.title ?? "", isPresented: failurePresented) {
                Button(SessionFolderCopy.Words(l10n).ok, role: .cancel) {}
            } message: {
                Text(failure?.message ?? "")
            }
    }

    private var renamingPresented: Binding<Bool> {
        Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })
    }

    private var deleteTitle: String {
        deleting.map { SessionFolderCopy.deleteTitle($0.folder.name, l10n: l10n) } ?? ""
    }

    private var deletingPresented: Binding<Bool> {
        Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })
    }

    private var failurePresented: Binding<Bool> {
        Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
    }

    /// Save: the name without the space around it, ignored when that leaves nothing (the same rule
    /// the Move panel's New Folder… follows), then the server's answer.
    private func rename() {
        guard let folder = renaming,
              let name = SessionMoveLogic.folderName(draft) else { return }
        renaming = nil
        guard name != folder.name else { return }
        Task { @MainActor in
            if let refused = await app.renameSessionFolder(folder.id, to: name) {
                failure = Failure(title: SessionFolderCopy.Words(l10n).couldNotRename, message: refused)
            }
        }
    }

    private func delete() {
        guard let deletion = deleting else { return }
        deleting = nil
        Task { @MainActor in
            if let refused = await app.deleteSessionFolder(deletion.folder.id) {
                failure = Failure(title: SessionFolderCopy.Words(l10n).couldNotDelete, message: refused)
            }
        }
    }
}

extension View {
    /// Rename… and Delete Folder… for the folder a surface offered them on — see
    /// `SessionFolderManagement`.
    func sessionFolderManagement(renaming: Binding<SessionFolder?>,
                                 deleting: Binding<SessionFolderDeletion?>) -> some View {
        modifier(SessionFolderManagement(renaming: renaming, deleting: deleting))
    }
}

/// A folder page's head as the place a row dragged out of the folder is dropped (see
/// `SessionFolderPage.noFolderDropTarget`).
private struct NoFolderDropTarget: ViewModifier {
    let enabled: Bool
    let workspaceID: String
    let drag: SessionDragState
    let app: AppModel

    func body(content: Content) -> some View {
        if enabled {
            content.sessionFolderDropTarget(folderID: nil, workspaceID: workspaceID, drag: drag, app: app)
        } else {
            content
        }
    }
}
