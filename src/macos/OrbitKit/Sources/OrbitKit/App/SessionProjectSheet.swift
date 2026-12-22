import Foundation

/// The phone's way into a project's sessions (owner 2026-11-11, docs/mocks/project-sessions-column
/// board 5): a project row opens its coordinator's conversation, and the navigation bar of that
/// conversation and of every member's carries a button that puts the project's sessions page up as
/// a sheet. Web: the title-bar button of `WorkspaceView`.
public enum SessionProjectSheet {
    /// The button's accessibility label (the web's tooltip).
    public static let buttonLabel = "Project sessions"
    /// The project glyph the button draws beside its count.
    public static let glyph = "square.grid.2x2"

    /// What a tap on a project row opens on a phone. A column shell (the iPad, the Mac) follows
    /// `desktopRowTap` instead.
    public enum RowTap: Equatable, Sendable {
        /// The member whose card the row's line says is waiting on you (owner 2026-11-14), pushed
        /// over the list.
        case waitingMember(Session)
        /// The coordinator's conversation, pushed over the list.
        case coordinator(Session)
        /// The project's sessions page: a row whose coordinator the app does not hold.
        case sessions
    }

    /// A row whose line says a member is waiting on you (the approval tone, aimed at a session
    /// other than the coordinator — the oldest waiting member, `SessionProjectGrouping`) opens that
    /// member, found among the row's members or the sessions the app holds; the row's own words
    /// and the card are both in it. Every other row opens the coordinator (owner 2026-11-11, board 5).
    public static func rowTap(_ row: SessionProjectRow, held: [Session] = []) -> RowTap {
        if let member = waitingMember(row, held: held) { return .waitingMember(member) }
        return row.coordinator.map(RowTap.coordinator) ?? .sessions
    }

    private static func waitingMember(_ row: SessionProjectRow, held: [Session]) -> Session? {
        guard row.line.tone == .approval, case .session(let id) = row.target,
              id != row.coordinator?.id else { return nil }
        return (row.members + held).first { $0.id == id }
    }

    /// What a click on a project row opens in a column shell (the Mac and the iPad), matching web desktop
    /// (`WorkspaceView.openProjectRow`, owner 2026-11-11 / 2026-11-14 / 2026-11-16): the workspace's
    /// session list stays put, the conversation opens beside it, and the project's sessions sit in a
    /// column at the conversation's right edge.
    public enum DesktopRowTap: Equatable, Sendable {
        /// A waiting member or waiting coordinator: open its conversation at its waiting card, with
        /// the project's right-hand column attached.
        case waiting(Session)
        /// Open the coordinator's conversation, with the project's right-hand column attached.
        case coordinator(Session)
        /// No coordinator held: attach the project's right-hand column and open a member once loaded.
        case columnOnly
    }

    /// Desktop row click rule (web `openProjectRow`): if the row's second line names a waiting
    /// session (approval tone, member or coordinator), open that session at its waiting card; else
    /// open the coordinator; else attach the column alone.
    public static func desktopRowTap(_ row: SessionProjectRow, held: [Session] = []) -> DesktopRowTap {
        if row.line.tone == .approval, case .session(let id) = row.target {
            let candidates = (row.coordinator.map { [$0] } ?? []) + row.members + held
            if let waiting = candidates.first(where: { $0.id == id }) {
                return .waiting(waiting)
            }
        }
        if let coordinator = row.coordinator {
            return .coordinator(coordinator)
        }
        return .columnOnly
    }

    /// How the Mac's right-hand project column follows a conversation selection change (web
    /// `WorkspaceView`, owner 2026-11-11 board 3 / 2026-11-13):
    /// - A session in no project (or a landing) closes an open column.
    /// - A member of the same project keeps the current column.
    /// - A member of another project switches the column to that project.
    /// - When no column is open, a project's coordinator brings its project's column back (leaving
    ///   for a plain session and returning must not lose it); any other selection leaves it closed
    ///   (project rows and the header button open it explicitly).
    public static func columnFollowingSelection(current: SessionProjectAddress?,
                                                session: Session?,
                                                fallbackAgentID: String,
                                                view: SessionView) -> SessionProjectAddress? {
        guard let current else {
            guard let session, session.projectMembership?.role == .coordinator,
                  let projectID = projectID(of: session) else { return nil }
            return SessionProjectAddress(projectID: projectID,
                                         agentID: session.agent?.id ?? session.agentId ?? fallbackAgentID,
                                         view: view)
        }
        // Wait until the session record is known before closing the column on a cold selection.
        guard let session else { return current }
        guard let projectID = projectID(of: session) else { return nil }
        if PublicID.storageKey(projectID) == PublicID.storageKey(current.projectID) {
            return current
        }
        return SessionProjectAddress(projectID: projectID,
                                     agentID: session.agent?.id ?? session.agentId ?? fallbackAgentID,
                                     view: view)
    }

    /// Minimum conversation width the Mac keeps beside the right-hand project sessions column
    /// before auto-folding it (docs/mocks/project-sessions-column, board 4; web
    /// `PROJECT_COLUMN_MIN_CONVERSATION`).
    public static let minConversationWidthForColumn: Double = 480

    /// Drag range of the docked project sessions column: from 240 pt up to half the window, but
    /// never so wide that the conversation in a `detailWidth` (conversation + column) pane drops under
    /// `minConversationWidthForColumn`, and never capped below 480 pt; 240...480 before it is measured.
    public static func columnDragRange(detailWidth: Double?, windowWidth: Double?) -> ClosedRange<Double> {
        let room = (detailWidth ?? 0) - minConversationWidthForColumn - 1
        let half = (windowWidth ?? 0) / 2
        return 240...Swift.max(480, Swift.min(room, half).rounded(.down))
    }

    /// The window frame that gives a crowded conversation room to dock the project column beside it
    /// (owner 2026-12-09: opening the column widens the window rather than floating over the
    /// conversation). Grows by the shortfall to the right, sliding left where the screen ends; nil
    /// when no frame within `visible` and `maxWidth` is wide enough, so the column floats instead.
    public static func widenedWindowFrame(window: CGRect, visible: CGRect, maxWidth: CGFloat,
                                          detailWidth: Double, columnWidth: Double) -> CGRect? {
        let shortfall = CGFloat((minConversationWidthForColumn + columnWidth + 1 - detailWidth).rounded(.up)) + 1
        guard shortfall > 0 else { return window }
        let width = window.width + shortfall
        guard width <= visible.width, width <= maxWidth else { return nil }
        var frame = window
        frame.size.width = width
        if frame.maxX > visible.maxX { frame.origin.x = visible.maxX - width }
        if frame.minX < visible.minX { frame.origin.x = visible.minX }
        return frame
    }

    /// Layout state of the Mac's right-hand project sessions column (board 2–4).
    public struct DesktopColumnVisibility: Equatable, Sendable {
        /// Whether the column is currently drawn.
        public let open: Bool
        /// Whether docking it side-by-side would squeeze the conversation below 480 pt.
        public let crowds: Bool
        /// Whether the open column floats over the conversation's right edge rather than squeezing it.
        public let overlay: Bool

        public init(open: Bool, crowds: Bool, overlay: Bool) {
            self.open = open
            self.crowds = crowds
            self.overlay = overlay
        }
    }

    /// Whether the Mac's right-hand project sessions column is open, auto-folded for narrow windows,
    /// or floating on demand over the conversation's right edge (board 4; web `WorkspaceView`).
    public static func desktopColumnVisibility(
        hasProject: Bool,
        handFolded: Bool,
        detailWidth: Double?,
        columnWidth: Double,
        onDemand: Bool
    ) -> DesktopColumnVisibility {
        let crowds = detailWidth.map { $0 > 0 && ($0 - columnWidth - 1) < minConversationWidthForColumn } ?? false
        guard hasProject else {
            return DesktopColumnVisibility(open: false, crowds: crowds, overlay: false)
        }
        let open = !handFolded && (!crowds || onDemand)
        return DesktopColumnVisibility(open: open, crowds: crowds, overlay: open && crowds && onDemand)
    }

    /// The row a conversation opened from such a row lands on: the top of the card waiting on you,
    /// not the transcript's end, so a card taller than the screen shows its header and title. The
    /// first such row the transcript DRAWS (`TranscriptRows.build`): a pending approval, or a
    /// delivered card that is still open (`ConsoleModel.openBelowRows`), or the call a landing card
    /// waiting on the owner is drawn under (`ConsoleModel.waitingLandingRows`). Nil until one is drawn — a
    /// card read before the page it belongs in has nowhere to be placed yet, and a scroll aimed at a
    /// row nothing draws is a scroll nobody makes.
    public static func waitingCardRowID(rows: [TranscriptRow], openCards: [BelowRow]) -> String? {
        let open = Set(openCards.map(\.rowID))
        return rows.first { row in
            switch row {
            case .approval: return true
            case .decisionCard(let card): return open.contains(card.id)
            case .item(let item): return open.contains(item.id)
            default: return false
            }
        }?.id
    }

    /// The project whose button a conversation's navigation bar carries: the one it is a member of,
    /// coordinator or not. A landing session is platform work, not a member, and carries none.
    public static func projectID(of session: Session?) -> String? {
        guard let session, !session.isLanding else { return nil }
        return session.projectMembership?.projectId
    }

    /// The project's session count, one number for the button beside the glyph and for the sessions
    /// page's "Project · N sessions": the page's own read of the project's Open and Completed members,
    /// landings left out. Nil until that read has answered for this project, because the app's lists
    /// alone hold only the Open members. A count shown before the read would change when the sheet
    /// opened, so the button draws its glyph alone until the read answers.
    public static func sessionCount(projectID: String, page: (projectID: String, sessions: [Session])?,
                                    answered: Bool) -> Int? {
        guard answered, let page, PublicID.storageKey(page.projectID) == PublicID.storageKey(projectID)
        else { return nil }
        return page.sessions.filter { !$0.isLanding }.count
    }

    /// The page a conversation's button reads and opens. It is the one the app already holds for this
    /// project, if any: a new address would drop that page's read, and the page under a phone's
    /// conversation would lose its members. Otherwise it is a new one, from the conversation's
    /// workspace.
    public static func address(projectID: String, shown: SessionProjectAddress?,
                               agentID: String) -> SessionProjectAddress {
        if let shown, PublicID.storageKey(shown.projectID) == PublicID.storageKey(projectID) { return shown }
        return SessionProjectAddress(projectID: projectID, agentID: agentID, view: .open)
    }
}
