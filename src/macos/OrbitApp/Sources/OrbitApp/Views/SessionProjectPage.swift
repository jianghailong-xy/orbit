import SwiftUI
import OrbitKit

/// The project occupies its coordinator's place, with the same two scan lines as a session row.
/// The shared shell (`SessionListRow`) is the button, the tag, the swipes and the menu; this is the
/// row's content alone, so both a project with a coordinator and one without draw it the same.
struct SessionProjectRowView: View {
    @Environment(\.l10n) private var l10n
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif
    let row: SessionProjectRow
    #if os(macOS)
    /// The leading glyph's box, the session rows' (`StatusGlyphView`), so the two titles line up.
    private let glyphBox: CGFloat = 16
    #endif

    private var regular: Bool {
        #if os(iOS)
        SessionListPresentation.resolve(isCompactWidth: horizontalSizeClass == .compact) == .regular
        #else
        true
        #endif
    }

    var body: some View {
        layout
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
            .accessibilityValue(statusWords)
    }

    @ViewBuilder private var layout: some View {
        #if os(macOS)
        macRow
        #else
        Group {
            if regular { regularIOSRow } else { compactRow }
        }
        #endif
    }

    #if os(macOS)
    /// The Mac's row, laid out as a session row beside it is (web's `SessionProjectListRow`): the
    /// Projects glyph where a session's status glyph goes — the spinner while a member runs,
    /// otherwise the glyph with a dot for waiting on you or background jobs — then the title
    /// and time over the progress and the line.
    private var macRow: some View {
        HStack(spacing: 0) {
            HStack(spacing: OrbitTextScale.points(12)) {
                projectGlyph
                VStack(alignment: .leading, spacing: OrbitTextScale.points(4)) {
                    HStack(spacing: OrbitTextScale.points(8)) {
                        Text(row.title)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .lineLimit(1)
                            .layoutPriority(1)
                        Spacer(minLength: 8)
                        coordinatorMarks
                        if let timestamp = row.listedAt ?? row.createdAt,
                           let relative = RelativeTime.format(timestamp) {
                            Text(relative)
                                .font(.orbitMeta)
                                .foregroundStyle(OrbitTokens.Palette.text4)
                                .lineLimit(1)
                                .fixedSize()
                        }
                    }
                    secondLine
                }
            }
            .padding(.horizontal, OrbitTokens.Space.listRowH)
            .padding(.vertical, OrbitTokens.Space.listRowV)
        }
    }

    private var projectGlyph: some View {
        Group {
            if row.indicator == .running {
                SpinnerGlyph(color: .secondary, size: glyphBox)
            } else {
                Image(systemName: AppSection.projects.systemImage)
                    .font(.orbitGlyph)
                    .foregroundStyle(.secondary)
                    .overlay(alignment: .bottomTrailing) {
                        if let indicator = row.indicator {
                            let failedDot = indicator == .needsYou && row.coordinatorDown == .failed && row.line.tone == .failed
                            Circle()
                                .fill(failedDot ? OrbitTokens.Palette.errorSolid : (indicator == .needsYou ? Color.orange : Color.accentColor))
                                .frame(width: OrbitTextScale.points(6), height: OrbitTextScale.points(6))
                                .offset(x: 3, y: 3)
                        }
                    }
            }
        }
        .frame(width: glyphBox, height: glyphBox)
        .help(statusWords)
    }
    #endif

    private var compactRow: some View {
        VStack(alignment: .leading, spacing: OrbitTextScale.points(3)) {
            firstLine
            secondLine
        }
        .padding(.vertical, OrbitTextScale.points(2))
    }

    private var regularIOSRow: some View {
        VStack(alignment: .leading, spacing: OrbitTextScale.points(4)) {
            firstLine
            secondLine
        }
        .padding(.vertical, OrbitTextScale.points(5))
    }

    private var firstLine: some View {
        HStack(spacing: OrbitTextScale.points(8)) {
            Text(row.title)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .layoutPriority(1)
            Spacer(minLength: 8)
            coordinatorIcons
            liveIndicator
            coordinatorTasks
            if let timestamp = row.listedAt ?? row.createdAt,
               let relative = RelativeTime.format(timestamp) {
                Text(relative)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .fixedSize()
            }
        }
    }

    private var secondLine: some View {
        HStack(spacing: OrbitTextScale.points(7)) {
            progressChip
            if row.line.pauseGlyph {
                Image(systemName: "pause.fill").font(.caption2).foregroundStyle(lineColor)
            }
            Text(row.line.text)
                .font(.orbitListSubtitle)
                .foregroundStyle(lineColor)
                .lineLimit(1)
        }
    }

    private var progressChip: some View {
        SessionProjectProgressChip(counts: row.taskCounts, running: row.runningCount, status: row.status,
                                   paused: row.pause != nil)
    }

    /// The coordinator's title-line icons (Failed, On hold, Background, Will resume), as its session row draws them.
    private var coordinatorIcons: some View {
        SessionRowIconsView(icons: row.coordinatorIcons)
    }

    /// The tasks the coordinator started outside the project; the project's own are its progress chip
    /// (owner 2026-12-03, docs/mocks/project-row-created-tasks, option A).
    @ViewBuilder private var coordinatorTasks: some View {
        if let active = row.coordinator?.createdTasksActive {
            SessionCreatedTasksBadge(active: active)
        }
    }

    #if os(macOS)
    /// The Mac's title line has no live cue (its glyph is the leading one), so the two sit together.
    @ViewBuilder private var coordinatorMarks: some View {
        coordinatorIcons
        coordinatorTasks
    }
    #endif

    @ViewBuilder private var liveIndicator: some View {
        switch row.indicator {
        case .needsYou:
            let failedDot = row.coordinatorDown == .failed && row.line.tone == .failed
            Circle().fill(failedDot ? Color.red : Color.orange).frame(width: OrbitTextScale.points(7), height: OrbitTextScale.points(7))
        case .running:
            SpinnerGlyph(color: .secondary)
        case nil:
            EmptyView()
        }
    }

    private var lineColor: Color {
        #if os(macOS)
        switch row.line.tone {
        case .approval, .warning: return OrbitTokens.Palette.warningSolid
        case .failed:             return OrbitTokens.Palette.errorSolid
        case .running:            return OrbitTokens.Palette.brand
        case .preview:            return OrbitTokens.Palette.text2
        case .queued, .background, .watching, .review: return OrbitTokens.Palette.text3
        }
        #else
        switch row.line.tone {
        case .approval, .warning: return .orange
        case .failed: return .red
        case .running: return .blue
        case .preview, .queued, .background, .watching, .review: return .secondary
        }
        #endif
    }

    private var statusWords: String {
        switch row.indicator {
        case .needsYou: return l10n.t(OrbitL10n.Sessions.projectWaitingForYou)
        case .running: return l10n.t(OrbitL10n.Common.sessionRunning)
        case nil: return row.status.localizedLabel(l10n)
        }
    }
}

extension SessionProjectRowView: Equatable {
    static func == (lhs: SessionProjectRowView, rhs: SessionProjectRowView) -> Bool {
        lhs.row == rhs.row
    }
}

/// The project leading the second line of a member's own row, where its project has no row (owner
/// 2026-11-07, docs/mocks/project-rows-by-workspace, option A): the project row's chip, naming the project
/// by its abbreviation rather than drawing its progress (owner 2026-11-29, docs/mocks/session-row-project-abbr).
/// It is not pressed on its own (a phone's long press and the Mac's context menu have Sessions): it reads
/// as the web's hover, and shows it as a tooltip where there is a pointer.
struct SessionProjectMarkChip: View {
    @Environment(\.l10n) private var l10n
    let mark: SessionProjectMark

    var body: some View {
        let name = mark.abbreviation
        Text(name.isEmpty ? mark.status.localizedLabel(l10n) : name)
            .lineLimit(1)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(mark.status == .done ? Color.green : .secondary)
            .padding(.horizontal, OrbitTextScale.points(6))
            .padding(.vertical, OrbitTextScale.points(2))
            .background(mark.status == .done ? Color.green.opacity(0.14) : Color.secondary.opacity(0.14),
                        in: RoundedRectangle(cornerRadius: 5))
            .fixedSize(horizontal: true, vertical: false)
            .help(mark.localizedHint(l10n))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(mark.localizedHint(l10n))
    }
}

private struct SessionProjectProgressChip: View {
    @Environment(\.l10n) private var l10n
    let counts: ProjectSidebarTaskCounts?
    let running: Int
    let status: ProjectStatus
    var paused = false

    var body: some View {
        HStack(spacing: OrbitTextScale.points(4)) {
            if let counts {
                SessionProjectProgressBar(counts: counts, running: running, paused: paused)
                    .frame(width: OrbitTextScale.points(26))
                Text(SessionProjectCopy.progress(done: counts.done, total: counts.total))
            } else {
                Text(status.localizedLabel(l10n))
            }
        }
        .font(.caption2.weight(.semibold))
        .monospacedDigit()
        .foregroundStyle(status == .done ? Color.green : .secondary)
        .padding(.horizontal, OrbitTextScale.points(6))
        .padding(.vertical, OrbitTextScale.points(2))
        .background(status == .done ? Color.green.opacity(0.14) : Color.secondary.opacity(0.14),
                    in: RoundedRectangle(cornerRadius: 5))
        .fixedSize(horizontal: true, vertical: false)
    }
}

private struct SessionProjectProgressBar: View {
    let counts: ProjectSidebarTaskCounts
    let running: Int
    /// A paused project's bar draws grey: nothing is moving.
    var paused = false

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                #if os(macOS)
                OrbitTokens.Palette.text4
                if counts.total > 0 && paused {
                    OrbitTokens.Palette.text3.frame(width: proxy.size.width * CGFloat(counts.done) / CGFloat(counts.total))
                } else if counts.total > 0 {
                    HStack(spacing: 0) {
                        OrbitTokens.Palette.successSolid.frame(width: proxy.size.width * CGFloat(counts.done) / CGFloat(counts.total))
                        OrbitTokens.Palette.brand.frame(width: proxy.size.width * CGFloat(running) / CGFloat(counts.total))
                        OrbitTokens.Palette.errorSolid.frame(width: proxy.size.width * CGFloat(counts.failed) / CGFloat(counts.total))
                    }
                }
                #else
                Color.secondary.opacity(0.3)
                if counts.total > 0 && paused {
                    Color.secondary.frame(width: proxy.size.width * CGFloat(counts.done) / CGFloat(counts.total))
                } else if counts.total > 0 {
                    HStack(spacing: 0) {
                        Color.green.frame(width: proxy.size.width * CGFloat(counts.done) / CGFloat(counts.total))
                        Color.blue.frame(width: proxy.size.width * CGFloat(running) / CGFloat(counts.total))
                        Color.red.frame(width: proxy.size.width * CGFloat(counts.failed) / CGFloat(counts.total))
                    }
                }
                #endif
            }
        }
        .frame(height: OrbitTextScale.points(4))
        .clipShape(Capsule())
        .accessibilityHidden(true)
    }
}

/// A project's row as the session list draws it. With a coordinator it is the coordinator's own
/// session row — the shared shell, so it is tagged in the `List`'s selection, swipes on the Mac, and
/// drags, exactly as a plain session's row does — with this project's content, actions and open
/// target. Pin and Move affect the coordinator; an OPEN project has no completion, sharing or
/// deletion action, and a finished one in Open leads with Complete, which moves all its open
/// sessions (§4.3). A project with no coordinator has no session behind it, so it stays the small
/// button-and-menu row it has always been.
struct SessionProjectListRow: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    let row: SessionProjectRow
    let view: SessionView
    let agentID: String
    let navigation: SessionRowNavigation
    let drag: SessionDragState
    /// Whether the list offers somewhere to drop a row (folder rows, or a folder's page head).
    let dropTargets: Bool
    let onMove: (Session) -> Void
    /// When true, renders only the project row's context menu items (used inside macOS's
    /// `LazyContextMenu` so `SessionListEntryRow` stays statically unary).
    var menuOnly = false

    private var address: SessionProjectAddress {
        SessionProjectAddress(projectID: row.projectId, agentID: agentID, view: view)
    }

    private var mayDecide: Bool {
        app.accounts.mayDecide(standing: row.standing, reader: app.accounts.reader(app.user))
    }

    /// The sessions the app holds, for the row's line and its target.
    private var held: [Session] { app.sessions + (app.agents?.allSessions ?? []) }

    var body: some View {
        if menuOnly {
            menu(pin: row.coordinator.map { SessionRowAction.pin($0, in: app) })
        } else if let coordinator = row.coordinator {
            SessionListRow(
                subject: coordinator, navigation: navigation, onOpen: onTap,
                leading: row.leadingActions(in: view, mayWork: app.accounts.mayWork, mayDecide: mayDecide).map { swipeAction($0, coordinator) },
                trailing: row.trailingActions().map { swipeAction($0, coordinator) },
                leadingFullSwipe: SessionProjectRow.allowsFullSwipe,
                draggable: navigation == .selection && SessionFolderDrag.draggable(
                    projectCoordinator: coordinator, view: view, dropTargets: dropTargets),
                drag: drag, dragTitle: row.title, lit: lit,
                hoverMenuItems: { _ in
                    #if os(macOS)
                    SessionProjectListRow.menuNodes(row: row, view: view, agentID: agentID, app: app, l10n: l10n, onMove: onMove)
                    #else
                    []
                    #endif
                },
                content: { SessionProjectRowView(row: row).equatable() },
                menu: { menu(pin: SessionRowAction.pin(coordinator, in: app)) })
        } else {
            // No session to back a shell row, a swipe or a drag: the same content in a plain button,
            // with the ways into the project (Complete still applies to a finished one, §4.3).
            Button(action: onTap) {
                SessionProjectRowView(row: row).equatable()
            }
            .buttonStyle(.plain)
            .contextMenu { menu(pin: nil) }
        }
    }

    /// The iPad's row lights while its coordinator or any member is the open conversation (web's
    /// `active`); the Mac's reads that itself (`MacSessionRowHighlight`).
    private var lit: Bool {
        #if os(iOS)
        holdsOpenConversation
        #else
        false
        #endif
    }

    #if os(iOS)
    /// Whether the conversation beside this list (the column layout, `navigation == .selection`) is
    /// this project's coordinator or one of its members.
    private var holdsOpenConversation: Bool {
        guard navigation == .selection, let id = app.selectedAgentSessionID,
              let projectID = app.session(id: id)?.projectMembership?.projectId else { return false }
        return PublicID.storageKey(projectID) == PublicID.storageKey(row.projectId)
    }
    #endif

    /// One slot of a swipe, drawn from the row's own action list (`SessionProjectRow.leadingActions`).
    private func swipeAction(_ action: SessionProjectRowAction, _ coordinator: Session) -> RowSwipeAction {
        switch action {
        case .pause:
            return RowSwipeAction(title: SessionProjectCopy.Words(l10n).pause, systemImage: "pause.fill", tint: .orange) {
                app.pauseProject(row)
            }
        case .resume:
            return RowSwipeAction(title: SessionProjectCopy.Words(l10n).resume, systemImage: "play.fill", tint: .green) {
                app.resumeProject(row)
            }
        case .complete:
            return RowSwipeAction(title: SessionProjectCopy.Words(l10n).complete, systemImage: "checkmark", tint: .green) {
                app.completeProjectSessions(row)
            }
        case .pin: return SessionRowAction.pin(coordinator, in: app)
        case .move: return SessionRowAction.move(l10n: l10n) { onMove(coordinator) }
        }
    }

    /// A phone opens the coordinator's conversation, not the project's sessions page, which is the
    /// button in that conversation's navigation bar (owner 2026-11-11, board 5). The iPad follows the
    /// Mac and web desktop (`desktopRowTap`): the session list stays, the conversation opens beside
    /// it, and the project's sessions sit in a column at its right edge. A row whose line says a
    /// session is waiting on you opens that session instead, at its card, on both (owner 2026-11-14).
    private var onTap: () -> Void {
        {
            if navigation == .selection {
                switch SessionProjectSheet.desktopRowTap(row, held: held) {
                case .waiting(let session): app.openWaitingMember(session, project: address, push: false)
                case .coordinator(let coordinator):
                    app.openProjectSessions(address)
                    app.openProjectMember(coordinator, push: false)
                case .columnOnly:
                    app.openProjectSessions(address)
                    app.openProjectDefaultSession(address)
                }
                return
            }
            switch SessionProjectSheet.rowTap(row, held: held) {
            case .waitingMember(let member): app.openWaitingMember(member, project: address, push: true)
            case .coordinator(let coordinator): app.openProjectMember(coordinator, push: true)
            case .sessions: app.openProjectSessions(address)
            }
        }
    }

    /// Open Session: the grouping target — the coordinator, or the member the line names.
    private var onOpenTarget: () -> Void {
        switch row.target {
        case .session(let id):
            return {
                if let session = held.first(where: { $0.id == id }) {
                    #if os(macOS)
                    app.openMacProjectSessions(address, opening: session)
                    #else
                    if navigation == .selection {
                        app.openIPadProjectSessions(address, opening: session)
                    } else {
                        app.openProjectMember(session, push: true)
                    }
                    #endif
                }
            }
        case .project:
            return onSessions
        }
    }

    private var onSessions: () -> Void {
        {
            #if os(macOS)
            app.openMacProjectSessions(address)
            #else
            if navigation == .selection {
                app.openIPadProjectSessions(address)
            } else {
                app.openProjectSessions(address)
            }
            #endif
        }
    }
    private var onProject: () -> Void { { app.openProject(row.projectId) } }

    private var canOpenSession: Bool {
        if case .session = row.target { return true }
        return false
    }

    /// The project row's menu (§4.3). `pin` is nil for a project with no coordinator, which has
    /// nothing to pin or move.
    @ViewBuilder private func menu(pin: RowSwipeAction?) -> some View {
        if row.offersComplete(in: view) {
            Button { app.completeProjectSessions(row) } label: {
                Label(SessionProjectCopy.Words(l10n).complete, systemImage: "checkmark")
            }
            Divider()
        }
        Button(action: onOpenTarget) {
            Label(SessionProjectCopy.Words(l10n).openSession, systemImage: "bubble.left")
        }
        .disabled(!canOpenSession)
        Button(action: onSessions) { Label(SessionProjectCopy.Words(l10n).sessions, systemImage: "list.bullet") }
        Button(action: onProject) { Label(SessionProjectCopy.Words(l10n).openProject, systemImage: "square.grid.2x2") }
        if let pin, let coordinator = row.coordinator {
            Divider()
            ForEach(row.menuGroup(in: view, mayWork: app.accounts.mayWork, mayDecide: mayDecide), id: \.self) { action in
                switch action {
                case .pin: pin.menuItem
                case .move:
                    Button(action: { onMove(coordinator) }) {
                        Label(SessionProjectCopy.Words(l10n).move, systemImage: "folder")
                    }
                default: swipeAction(action, coordinator).menuItem
                }
            }
        }
    }
}

#if os(macOS)
extension SessionProjectListRow {
    @MainActor
    static func menuNodes(
        row: SessionProjectRow,
        view: SessionView,
        agentID: String,
        app: AppModel,
        l10n: OrbitL10n = OrbitL10n(.en),
        onMove: @escaping (Session) -> Void
    ) -> [OrbitMenuNode] {
        let address = SessionProjectAddress(projectID: row.projectId, agentID: agentID, view: view)
        let held = app.sessions + (app.agents?.allSessions ?? [])
        let canOpenSession: Bool
        if case .session = row.target { canOpenSession = true } else { canOpenSession = false }

        var nodes: [OrbitMenuNode] = []
        if row.offersComplete(in: view) {
            nodes.append(.section(header: nil, items: [
                .action(OrbitMenuAction(SessionProjectCopy.Words(l10n).complete, systemImage: "checkmark") {
                    app.completeProjectSessions(row)
                })
            ]))
        }
        nodes.append(.section(header: nil, items: [
            .action(OrbitMenuAction(SessionProjectCopy.Words(l10n).openSession, systemImage: "bubble.left", disabled: !canOpenSession) {
                if case .session(let id) = row.target, let session = held.first(where: { $0.id == id }) {
                    app.openMacProjectSessions(address, opening: session)
                }
            }),
            .action(OrbitMenuAction(SessionProjectCopy.Words(l10n).sessions, systemImage: "list.bullet") {
                app.openMacProjectSessions(address)
            }),
            .action(OrbitMenuAction(SessionProjectCopy.Words(l10n).openProject, systemImage: "square.grid.2x2") {
                app.openProject(row.projectId)
            }),
        ]))
        if let coordinator = row.coordinator {
            let pin = SessionRowAction.pin(coordinator, in: app)
            var tail: [OrbitMenuNode] = []
            let mayDecide = app.accounts.mayDecide(standing: row.standing, reader: app.accounts.reader(app.user))
            for action in row.menuGroup(in: view, mayWork: app.accounts.mayWork, mayDecide: mayDecide) {
                switch action {
                case .pin:
                    tail.append(.action(OrbitMenuAction(pin.title, systemImage: pin.systemImage, disabled: !pin.isEnabled, action: pin.perform)))
                case .move:
                    tail.append(.action(OrbitMenuAction(SessionProjectCopy.Words(l10n).move, systemImage: "folder") { onMove(coordinator) }))
                case .pause:
                    tail.append(.action(OrbitMenuAction(SessionProjectCopy.Words(l10n).pause, systemImage: "pause") { app.pauseProject(row) }))
                case .resume:
                    tail.append(.action(OrbitMenuAction(SessionProjectCopy.Words(l10n).resume, systemImage: "play") { app.resumeProject(row) }))
                case .complete:
                    tail.append(.action(OrbitMenuAction(SessionProjectCopy.Words(l10n).complete, systemImage: "checkmark") { app.completeProjectSessions(row) }))
                }
            }
            if !tail.isEmpty {
                nodes.append(.section(header: nil, items: tail))
            }
        }
        return nodes
    }
}
#endif

/// The same page is pushed on iPhone and replaces the session column on iPad; on iPhone it is also
/// the sheet a conversation's project sessions button puts up (board 5).
struct SessionProjectPage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let address: SessionProjectAddress
    var rowNavigation: SessionRowNavigation = .push
    /// Set while the page is that sheet: closes it, then runs what a press of the page opens, so
    /// the page it opens lands on the conversation's stack rather than under the sheet.
    var leaveSheet: ((@escaping () -> Void) -> Void)? = nil
    /// Folds the right-hand column (`✕`, web `Hide project sessions`). The iPad's column always has it
    /// (owner 2026-12-28, docs/mocks/ipad-right-sidebar); the Mac's only while it floats over a narrow
    /// conversation, where it covers the title bar's button (owner 2026-12-15).
    var onClose: (() -> Void)? = nil

    #if os(iOS)
    @State private var rowSwipe = RowSwipeState()
    /// The iPad's page in a column shell is the right-hand column beside the conversation (web's and
    /// the Mac's): it draws its own header in place of a navigation bar, and a member it opens
    /// switches only the conversation. A phone's page is pushed, or a sheet.
    private var rightColumn: Bool { rowNavigation == .selection }
    /// The column's text: the web's smaller sizes, still following the reader's own.
    private var listTypeSize: DynamicTypeSize { rightColumn ? dynamicTypeSize.sidebar : dynamicTypeSize }
    #endif
    @State private var movingSession: Session?
    @State private var taggingSession: Session?
    @State private var sharingSession: Session?
    @State private var promotionReview: PromotionReviewTarget?
    @State private var startSheet: StartSheet?
    /// A Resume on its way: its button takes no second press.
    @State private var resuming = false
    /// The project's landing into main still under way (`GET …/landings?state=active`), as web's
    /// `ProjectMergeStrip` reads it: while there is one, its card takes the merge card's place.
    @State private var activeLanding: (projectID: String, candidate: ProjectLandingCandidate?)?

    /// Which start card the start row opened over the page.
    private enum StartSheet: String, Identifiable {
        /// The coordinator's request, answered here (`RequestedStartProjectSheet`).
        case asked
        /// The owner's own start, set by the default rule (`OwnerStartProjectSheet`).
        case own

        var id: String { rawValue }
    }

    /// This page's members — never what the model still holds for another address. Its first frame
    /// comes before its load has begun, and the load opens on what the app already holds.
    private var sessions: [Session] {
        (app.projectSessionsAddress == address ? app.projectSessions : []).filter { !$0.isLanding }
    }
    /// The merge job in flight, if one is — its id, kind and the sentence where it stopped.
    private var mergeJob: ProjectIntegrationJob? {
        app.projectSessionsIntegration?.inFlightJobs?
            .first { ProjectMergeCard.mergeJobKinds.contains($0.kind) }
    }
    private var mergeJobDetail: String? {
        guard let integration = app.projectSessionsIntegration, let mergeJob else { return nil }
        return ProjectPage.landingJobLines(
            integration, now: Date(), updatedAt: app.projectSessionsIntegrationReadAt,
            refreshFailed: app.projectSessionsIntegrationReadFailed, l10n: l10n, reader: app.teamReader)
            .first { $0.jobId == mergeJob.jobId }?.detail
    }
    /// Nothing has been read for this page until its own load has begun.
    private var loading: Bool { app.projectSessionsLoading || app.projectSessionsAddress != address }
    /// This project's merge into main — never another project's, which the model still holds for
    /// the moment between an address change and its first read.
    private var merge: ProjectMergeModel? {
        app.projectSessionsMerge.flatMap { $0.projectID == address.projectID ? $0 : nil }
    }
    private var runningCount: Int {
        sessions.filter { session in
            if case .spinner = SessionStatusGlyph.make(for: session, watching: app.watches?.summary(for: session.id)).shape {
                return true
            }
            return false
        }.count
    }
    /// The project as the page's ending is drawn from, while it is done — never what the model still
    /// holds for another address, like the members above. Nil until the read answers, and on a
    /// project that is not done.
    private var doneSubject: ProjectDoneSubject? {
        app.projectSessionsAddress == address ? app.projectSessionsDone : nil
    }
    private var project: ProjectSummary? {
        app.projects?.sidebarProjects.first { $0.id == address.projectID } ?? app.projects?.project(address.projectID)
    }
    private var coordinator: Session? {
        sessions.first { $0.projectMembership?.role == .coordinator }
    }
    /// A project nobody has started, as its sidebar row says: the progress line says so.
    private var notStarted: Bool {
        project?.status == .open && project?.started == false
    }
    /// The start row (docs/mocks/project-start-sessions-page), by the project page's own rule: the
    /// coordinator's request, the owner's own Start…, or nothing — nothing, too, until the open
    /// items have answered, so the row never shows one press and then the other.
    private var startRow: StartProject.PageRow? {
        guard let project else { return nil }
        return StartProject.pageRow(status: project.status, started: project.started,
                                    openItems: app.projectSessionsOpenItems)
    }
    /// What Resume calls while the project is paused; nil while it is not, or nothing here can lift it.
    private var pausedCalls: [SessionProjectResumeCall]? {
        guard let calls = SessionProjectPause(project)?.resumeCalls, !calls.isEmpty else { return nil }
        return calls
    }
    private var titleText: String {
        project?.title ?? sessions.first?.projectMembership?.projectTitle ?? l10n.t(OrbitL10n.Sessions.projectProject)
    }
    /// The member sessions by recency. No Pinned section: the page has none; and no merges into
    /// main, which are rows of the project's Landings window (owner 2026-10-27).
    private var timeSections: [ProjectTimelineSection] {
        ProjectTimeline.sections(sessions: sessions.filter { $0.projectMembership?.role != .coordinator })
    }
    private var selection: Binding<String?>? {
        guard rowNavigation == .selection else { return nil }
        return Binding(get: { app.selectedAgentSessionID }, set: { id in
            if let id,
               let session = sessions.first(where: { $0.id == id || PublicID.storageKey($0.id) == PublicID.storageKey(id) }) {
                selectMember(session)
            }
        })
    }

    /// One recency section of the member sessions. The section is the row the page's ForEach draws,
    /// so that closure holds no second ForEach of its own.
    @ViewBuilder private func projectTimeSection(_ section: ProjectTimelineSection) -> some View {
        #if os(macOS)
        TitledListSection {
            ForEach(Array(section.sessions.enumerated()), id: \.element.id) { idx, session in
                let nextID = idx + 1 < section.sessions.count ? section.sessions[idx + 1].id : nil
                sessionRow(session, nextSessionID: nextID)
            }
        } title: {
            Text(SessionSectionL10n.title(section.title, l10n)).textCase(nil)
        }
        #else
        if rightColumn {
            // The heading is the section's first row, as in `TitledListSection`: a plain list's own
            // header stands 38pt under the rows above it.
            Section {
                Text(SessionSectionL10n.title(section.title, l10n)).projectColumnHeading()
                ForEach(section.sessions) { session in sessionRow(session) }
            }
        } else {
            Section {
                ForEach(section.sessions) { session in sessionRow(session) }
            } header: {
                Text(SessionSectionL10n.title(section.title, l10n)).textCase(nil)
            }
        }
        #endif
    }

    var body: some View {
        List(selection: selection) {
            firstCard
                .macProjectCardRow()
                .listRowSeparator(.hidden)
            if let landing = pageActiveLanding {
                InlineLandingCandidateCardView(
                    call: LandingCandidateCall(projectId: address.projectID, candidateId: landing.id,
                                               landingSessionId: landing.landingSessionId,
                                               upstreamRef: landing.upstreamRef,
                                               taskCount: max(landing.sourceTaskIds.count, landing.sourceCommits.count),
                                               initialState: landing.state),
                    showsToolHeader: false)
                    .id(landing.id)
                    .macProjectCardRow()
                    .listRowSeparator(.hidden)
            } else {
                mergeCard
                    .macProjectCardRow()
                    .listRowSeparator(.hidden)
            }
            if let detail = ProjectDone.staleRequest(app.projectSessionsOpenItems, l10n: l10n) {
                ProjectStaleDoneRow(detail: detail)
                    .macProjectCardRow()
                    .listRowSeparator(.hidden)
            } else if app.projectSessionsOpenItems?.doneRequest == nil,
               let decline = app.projectSessionsOpenItems?.latestDoneRequestDecline {
                ProjectDoneDeclineRow(decline: decline)
                    .macProjectCardRow()
                    .listRowSeparator(.hidden)
            }
            if let coordinator {
                #if os(iOS)
                // In the column the row is titled Coordinator itself (`SessionProjectColumn.title`).
                if rightColumn {
                    sessionRow(coordinator)
                } else {
                    Section(SessionProjectCopy.Words(l10n).coordinatorSection) { sessionRow(coordinator) }
                }
                #else
                TitledListSection {
                    sessionRow(coordinator)
                } title: {
                    Text(SessionProjectCopy.Words(l10n).coordinatorSection).textCase(nil)
                }
                #endif
            }
            ForEach(timeSections) { section in
                projectTimeSection(section)
            }
        }
        .listStyle(.plain)
        // The Sessions list's soft top edge, not the hard strip iOS 26 picks here: the pinned
        // section header floats on it with no line (the owner, 2026-11-12,
        // docs/mocks/ios-header-soft-edge/04-board.html).
        .softTopEdgeEffect()
        #if os(macOS)
        .orbitRevealSurface()
        .orbitListSelectionByRows()
        .environment(\.orbitListRowHorizontalInset, OrbitTokens.Space.sessionColGutter)
        .background(OrbitTokens.Palette.bgBase, ignoresSafeAreaEdges: [])
        .safeAreaInset(edge: .top, spacing: 0) {
            macColumnHeader
        }
        #endif
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .rowSwipeList(rowSwipe)
        .safeAreaInset(edge: .top, spacing: 0) {
            if rightColumn { iPadColumnHeader }
        }
        .environment(\.inProjectColumn, rightColumn)
        .transformEnvironment(\.defaultMinListRowHeight) { if rightColumn { $0 = 0 } }
        // Before the sheets below, which keep the reader's own size.
        .dynamicTypeSize(listTypeSize)
        #endif
        .refreshable {
            await withTaskGroup(of: Void.self) { group in
                group.addTask { @MainActor in await app.loadProjectSessions(address) }
                group.addTask { @MainActor in await app.loadProjectIntegration(address) }
                group.addTask { @MainActor in await app.loadProjectMerge(address, force: true) }
                group.addTask { @MainActor in await loadActiveLanding() }
                group.addTask { @MainActor in await app.loadProjectStart(address) }
                group.addTask { @MainActor in await app.loadProjectDone(address) }
            }
        }
        .overlay {
            // A failure stays up while the next poll is in flight, rather than blinking out every 4s.
            if sessions.isEmpty, app.projectSessionsAddress == address, let failure = app.projectSessionsError {
                ContentUnavailableView {
                    Label(l10n.t(OrbitL10n.Sessions.listCouldNotLoad), systemImage: "exclamationmark.bubble")
                } description: {
                    Text(CodexSignIn.sentence(failure))
                } actions: {
                    Button(l10n.t(OrbitL10n.Common.retry)) { Task { await app.loadProjectSessions(address) } }
                }
            } else if sessions.isEmpty && !loading {
                ContentUnavailableView(l10n.t(OrbitL10n.Sessions.listNoSessions), systemImage: "bubble.left.and.bubble.right")
            }
        }
        #if os(iOS)
        .toolbar {
            if leaveSheet != nil {
                ToolbarItem(placement: .topBarLeading) {
                    Button { leaveSheet?({}) } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
                }
            }
            if !rightColumn {
                ToolbarItem(placement: .principal) { title }
                ToolbarItem(placement: openPlacement) { openProjectButton }
            }
        }
        #endif
        .sheet(item: $taggingSession) { SessionTagSheet(session: $0).environment(app) }
        .sheet(item: $sharingSession) { session in
            if let baseURL = app.baseURL {
                ShareSheet(kind: .session, rootID: session.id, baseURL: baseURL, tokenStore: app.tokenStore,
                           guests: .of(session, agents: app.agents,
                                       accountDefault: app.user?.preferences?.defaultPermissionMode),
                           onAccessChange: { Task { await app.reloadSessionLists() } })
            }
        }
        .sheet(item: $movingSession) { session in
            if let agent = app.agents?.agent(session.agent?.id ?? session.agentId ?? address.agentID) {
                SessionMoveSheet(session: session, workspace: agent, listed: sessions).environment(app)
            }
        }
        // Hosted here rather than by the card or the row, so a poll redrawing either cannot dismiss
        // what the owner is reading. The review is the coordinator conversation's own sheet.
        .sheet(item: $promotionReview) { target in
            #if os(macOS)
            if let merge {
                PromotionReviewSheet(source: merge, promotionID: target.id, askReason: mergeAskReason(merge),
                                     onLetAgentPush: { openProject() },
                                     onChat: coordinator.map { coordinator in
                                         { app.chatAboutMerge($0, item: $1, coordinator: coordinator) }
                                     },
                                     onOpenCoordinator: coordinator.map { coordinator in
                                         { openMember(coordinator) }
                                     })
            }
            #else
            if let merge { PromotionReviewSheet(source: merge, promotionID: target.id) }
            #endif
        }
        // The start card over this page, from the project page's own store, read afresh as it opens:
        // this page holds none of the criteria, the plan or the line it is set from.
        .sheet(item: $startSheet) { sheet in
            if let store = app.projects?.detail(address.projectID) {
                Group {
                    switch sheet {
                    case .asked: RequestedStartProjectSheet(store: store, onViewTasks: { viewStartTasks() })
                    case .own: OwnerStartProjectSheet(store: store, onViewTasks: { viewStartTasks() })
                    }
                }
                .task { await store.load() }
            }
        }
        // Side by side, each on its own poll: the landing line, the merge card, the start row and
        // the ending never wait behind the member lists, the slowest reads the page makes, and a
        // poll of the members asks for neither list again unless something moved
        // (`pollProjectSessions`). Every poll stops while the app cannot be seen, and the ones that
        // read the server follow the control stream (`ViewPoll`, docs/list-freshness-design.md §4 R6).
        .task(id: address) {
            await withTaskGroup(of: Void.self) { group in
                group.addTask { @MainActor in
                    await app.loadProjectSessions(address)
                    await ViewPoll.run(app, every: 4, inFlight: { 4 }) { await app.pollProjectSessions(address) }
                }
                // No event reports a landing or a merge as it moves (contract §2.7a), so while one
                // runs its card is read every 4 s; otherwise on the project's hints and a minute's
                // safety read with the stream live, every 15 s without it.
                group.addTask { @MainActor in
                    await app.loadProjectIntegration(address)
                    await ViewPoll.run(app, every: 15, hints: { app.projectHints },
                                       inFlight: { app.projectSessionsLandingRunning ? 4 : nil }) {
                        await app.loadProjectIntegration(address)
                    }
                }
                // The landing candidate in flight: read on open, then every 4 s while one is live.
                group.addTask { @MainActor in
                    await loadActiveLanding()
                    await ViewPoll.run(app, every: 15, hints: { app.projectHints },
                                       inFlight: { pageActiveLanding != nil ? 4 : nil }) {
                        await loadActiveLanding()
                    }
                }
                group.addTask { @MainActor in
                    await app.loadProjectMerge(address)
                    await ViewPoll.run(app, every: 15, hints: { app.projectHints },
                                       inFlight: { app.projectSessionsMergeRunning ? 4 : nil }) {
                        await app.loadProjectMerge(address)
                    }
                }
                group.addTask { @MainActor in
                    await app.projects?.load()
                    await app.loadProjectStart(address)
                    await app.loadProjectDone(address)
                    await ViewPoll.run(app, every: 4, hints: { app.projectHints }) {
                        await app.loadProjectStart(address)
                        await app.loadProjectDone(address)
                    }
                }
            }
        }
    }

    private var openPlacement: ToolbarItemPlacement {
        #if os(iOS)
        .topBarTrailing
        #else
        .primaryAction
        #endif
    }

    private var title: some View {
        VStack(spacing: 1) {
            Text(titleText).font(.headline).lineLimit(1)
            // The count the conversation's project sessions button draws, from the same read: no
            // count until it has answered, since the app's lists alone hold only the Open members.
            Text(app.projectSessionCount(address.projectID).map { SessionProjectCopy.pageSubtitle(sessions: $0, l10n: l10n) }
                 ?? SessionProjectCopy.Words(l10n).pageSubtitleLoading)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: OrbitTextScale.points(240))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    /// The page's first cards: the project's ending once it is done — the settled card the
    /// conversation draws, "This project is done · recorded by Orbit · 6 criteria · 5 on main · 1 no
    /// code to land", where a progress card would say nothing but the word Done
    /// (docs/mocks/project-done-sessions-page, owner decision 2026-10-10) — and the progress card
    /// before that, and for a read that carries no projection to tally, with the landing's own card
    /// under it while the platform lands a task on the project branch
    /// (docs/mocks/project-landing-card, owner decision 2026-10-11).
    @ViewBuilder private var firstCard: some View {
        if let subject = doneSubject, ProjectPage.drawsEnding(subject) {
            ProjectNotDoneCard(subject: subject, confirmedAt: app.projectSessionsConfirmedAt,
                               confirmedById: app.projectSessionsConfirmedById, onReopen: {
                guard let store = app.projects?.detail(address.projectID) else { return ProjectDone.Words(l10n).notReopened }
                if let error = await store.setStatus(.open) { return error }
                await app.loadProjectDone(address)
                return nil
            }, withCoordinator: 0, askedAt: nil)
        } else {
            progressCard
        }
    }

    /// The progress line and the start under it. The landing left this card on 2026-10-11: what the
    /// platform is doing with work that is already done is a card of its own below it, and a project
    /// none of whose work is in flight keeps this card exactly as it was.
    @ViewBuilder private var progressCard: some View {
        #if os(iOS)
        if rightColumn { columnProgress } else { progressBox }
        #else
        progressBox
        #endif
    }

    #if os(iOS)
    /// The iPad column's progress, under the header's rule with no card of its own: the bar across the
    /// column, then the tally with its failures named, and the session count.
    private var columnProgress: some View {
        VStack(alignment: .leading, spacing: 7) {
            if let counts = project?.taskCounts {
                SessionProjectProgressBar(counts: counts, running: runningCount, paused: SessionProjectPause(project) != nil)
            }
            HStack(spacing: 8) {
                columnTally.lineLimit(1)
                Spacer(minLength: 0)
                if let count = app.projectSessionCount(address.projectID) {
                    Text(l10n.t(OrbitL10n.Sessions.folderSessions, ["count": .text("\(count)")]))
                        .fixedSize()
                }
            }
            .font(.orbitListSubtitle)
            .monospacedDigit()
            .foregroundStyle(.secondary)
            if startRow != nil {
                startLine
                    .padding(.top, 12)
                    .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
            }
            if pausedCalls != nil {
                pausedLine
                    .padding(.top, 12)
                    .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
            }
        }
        .padding(.top, 6)
        .padding(.bottom, 2)
    }

    private var columnTally: Text {
        guard let counts = project?.taskCounts else {
            return Text((project?.status ?? sessions.first?.projectMembership?.projectStatus)?.localizedLabel(l10n)
                        ?? l10n.t(OrbitL10n.Sessions.projectProject))
        }
        if notStarted { return Text(SessionProjectCopy.pageNotStarted(tasks: counts.total, l10n: l10n)) }
        let progress = SessionProjectColumn.progress(counts, running: runningCount, l10n: l10n)
        var tally = Text(progress.done)
        if let running = progress.running { tally = Text("\(tally) · \(running)") }
        if let failed = progress.failed { tally = Text("\(tally) · \(Text(failed).foregroundStyle(.red))") }
        return tally
    }
    #endif

    private var progressBox: some View {
        VStack(spacing: 0) {
            progressLine
            startLine
            pausedLine
        }
        #if os(macOS)
        .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
        .padding(.top, OrbitTextScale.points(4))
        .padding(.bottom, OrbitTextScale.points(10))
        #else
        .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
        .padding(.vertical, OrbitTextScale.points(4))
        #endif
    }

    private var progressLine: some View {
        HStack(spacing: OrbitTextScale.points(10)) {
            if let counts = project?.taskCounts {
                SessionProjectProgressBar(counts: counts, running: runningCount, paused: SessionProjectPause(project) != nil)
                    .frame(width: OrbitTextScale.points(66))
                Text(notStarted ? SessionProjectCopy.pageNotStarted(tasks: counts.total, l10n: l10n)
                                : SessionProjectCopy.pageProgress(done: counts.done, total: counts.total,
                                                                  running: runningCount, l10n: l10n))
                    #if os(macOS)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    #else
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    #endif
            } else {
                Text((project?.status ?? sessions.first?.projectMembership?.projectStatus)?.localizedLabel(l10n)
                     ?? l10n.t(OrbitL10n.Sessions.projectProject))
                    #if os(macOS)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    #else
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    #endif
            }
            Spacer()
        }
        #if os(macOS)
        .padding(.horizontal, OrbitTextScale.points(12))
        .padding(.vertical, OrbitTextScale.points(10))
        #else
        .padding(OrbitTextScale.points(12))
        #endif
    }

    /// The start, under the progress line, while nobody has started the project
    /// (docs/mocks/project-start-sessions-page): the coordinator's request — Ready to start, since
    /// when, what it suggests, and Review and start — or, with none, the owner's own Start…, quiet.
    /// Either opens the start card over this page, and only that card's Start the project starts
    /// anything. Not counted as needing the reader, as a start request is counted nowhere.
    @ViewBuilder private var startLine: some View {
        if let row = startRow {
            VStack(alignment: .leading, spacing: OrbitTextScale.points(10)) {
                switch row {
                case .asked(let item):
                    VStack(alignment: .leading, spacing: OrbitTextScale.points(2)) {
                        HStack(spacing: OrbitTextScale.points(7)) {
                            Circle().fill(Color.orange).frame(width: OrbitTextScale.points(8), height: OrbitTextScale.points(8))
                            Text(StartProject.Words(l10n).readyToStart).font(.orbitLabel.weight(.semibold))
                            Spacer(minLength: 8)
                            if let ago = RelativeTime.format(item.waitingSince) {
                                Text(SessionProjectCopy.startAsked(ago, l10n: l10n))
                                    .font(.orbitMeta).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }
                        if let settings = item.startRequest?.settings {
                            // Directly into the main branch the start card opens with, off the
                            // integration read the landing line under it holds.
                            Text(SessionProjectCopy.startSuggestion(settings, main: StartProject.mainBranch(
                                suggested: settings.upstreamRef, standing: app.projectSessionsIntegration),
                                folderNotGit: app.projectSessionsIntegration?.folderNotGit == true, l10n: l10n))
                                .font(.orbitMeta).foregroundStyle(.secondary)
                                .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                                .padding(.leading, OrbitTextScale.points(15))
                        }
                    }
                    .accessibilityElement(children: .combine)
                    Button { openStart(.asked) } label: {
                        Text(SessionProjectCopy.Words(l10n).startReview).font(.orbitLabel.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityHint(SessionProjectCopy.Words(l10n).startHint)
                case .own:
                    HStack(spacing: OrbitTextScale.points(7)) {
                        Circle().fill(Color.secondary.opacity(0.45)).frame(width: OrbitTextScale.points(8), height: OrbitTextScale.points(8))
                        Text(SessionProjectCopy.Words(l10n).startNotAsked).font(.orbitMeta).foregroundStyle(.secondary)
                    }
                    Button { openStart(.own) } label: {
                        Text(StartProject.PageWords(l10n).rowOwn).font(.orbitLabel.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityHint(SessionProjectCopy.Words(l10n).startHint)
                }
            }
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .tint(Color.accentColor)
            .padding(.horizontal, OrbitTextScale.points(12))
            .padding(.bottom, OrbitTextScale.points(12))
        }
    }

    /// A paused project's line and its Resume, under the progress line where the start sits while nobody
    /// has started it (web `SessionProjectPausedRow`): the row's own words and call.
    @ViewBuilder private var pausedLine: some View {
        if let project, let pause = SessionProjectPause(project), let calls = pausedCalls {
            VStack(alignment: .leading, spacing: OrbitTextScale.points(10)) {
                VStack(alignment: .leading, spacing: OrbitTextScale.points(2)) {
                    HStack(spacing: OrbitTextScale.points(7)) {
                        Image(systemName: "pause.fill").font(.caption2).foregroundStyle(.secondary)
                            .frame(width: OrbitTextScale.points(8))
                            .accessibilityHidden(true)
                        Text(pause.line(project, now: Date(), l10n: l10n).text).font(.orbitLabel.weight(.semibold))
                    }
                    // A daily-limit pause stops the coordinator only, so it does not claim this.
                    if case .owner = pause {
                        Text(SessionProjectCopy.pausedStill(running: 0, l10n: l10n))
                            .font(.orbitMeta).foregroundStyle(.secondary)
                            .padding(.leading, OrbitTextScale.points(15))
                    }
                }
                .accessibilityElement(children: .combine)
                if app.accounts.mayWork, app.accounts.mayDecide(standing: project?.standing, reader: app.accounts.reader(app.user)) {
                    Button { resume(project, calls: calls) } label: {
                        Text(SessionProjectCopy.Words(l10n).resume).font(.orbitLabel.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(resuming)
                }
            }
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .tint(Color.accentColor)
            .padding(.horizontal, OrbitTextScale.points(12))
            .padding(.bottom, OrbitTextScale.points(12))
        }
    }

    private func resume(_ project: ProjectSummary, calls: [SessionProjectResumeCall]) {
        PlatformHaptics.tap()
        resuming = true
        Task {
            await app.resumeProject(project.id, title: project.title, calls: calls)?.value
            resuming = false
        }
    }

    private func openStart(_ sheet: StartSheet) {
        PlatformHaptics.tap()
        startSheet = sheet
    }

    /// The start card's "View tasks ›": the project's page, where its task list is.
    private func viewStartTasks() {
        startSheet = nil
        openProject()
    }

    /// The merge into main, under the progress card (owner decision 2026-10-06): the candidate's
    /// card while it asks, merges or is blocked, and the merge check's live line before that. Absent
    /// otherwise — a merge already made is a row on the timeline instead.
    @ViewBuilder private var mergeCard: some View {
        if let merge, let shape = ProjectMergeCard.shape(promotion: merge.current,
                                                         integration: app.projectSessionsIntegration) {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                ProjectMergeCardView(
                    merge: merge, shape: shape,
                    landing: app.projectSessionsIntegration.flatMap {
                        ProjectMergeCard.mergeLandingLine($0, now: context.date,
                                                          updatedAt: app.projectSessionsIntegrationReadAt,
                                                          refreshFailed: app.projectSessionsIntegrationReadFailed)
                    },
                    // Why it asks — a main line, where no merge happens by itself — and the way to
                    // stop it asking: How it runs, on the project's page (owner decision 2026-11-10).
                    askReason: mergeAskReason(merge),
                    onLetAgentPush: { openProject() },
                    blockedBy: merge.current.flatMap { view in
                        app.projectSessionsIntegration.flatMap {
                            PromotionCards.blockedByLine(view, landings: $0.landTasks, l10n: l10n)
                        }
                    },
                    now: context.date,
                    mergeJobID: mergeJob?.jobId,
                    mergeJobDetail: mergeJobDetail,
                    mergeJobKind: mergeJob?.kind,
                    abandon: { jobID in
                        try await app.abandonIntegrationJob(address.projectID, jobID: jobID)
                        await app.loadProjectIntegration(address)
                    },
                    rerunCheck: { promotionID in
                        try await app.rerunPromotionCheck(address.projectID, promotionID: promotionID,
                                                          reason: PromotionCards.rerunCheckReason)
                        await app.loadProjectIntegration(address)
                    },
                    onDetails: { promotionReview = PromotionReviewTarget(id: $0) },
                    onCoordinator: coordinator.map { coordinator in
                        { openMember(coordinator) }
                    })
            }
        }
    }

    private func mergeAskReason(_ merge: ProjectMergeModel) -> String? {
        PromotionCards.askReason(merge.current, line: app.projectSessionsIntegration?.line,
                                 deliveryMode: app.projectSessionsIntegration?.deliveryMode, l10n: l10n)
    }

    /// This page's live landing — never another project's, held for the moment after an address change.
    private var pageActiveLanding: ProjectLandingCandidate? {
        activeLanding.flatMap { $0.projectID == address.projectID ? $0.candidate : nil }
    }

    /// The first landing still under way, or none. A failed read keeps what is on screen.
    private func loadActiveLanding() async {
        guard let baseURL = app.baseURL else { return }
        let api = APIClient(baseURL: baseURL, tokenStore: app.tokenStore)
        guard let resp = try? await api.projectLandingCandidates(address.projectID, state: "active") else { return }
        activeLanding = (address.projectID, resp.candidates.first { !$0.state.isTerminal })
    }

    /// On a phone the project's page is pushed over this one, so back returns here and the drawer
    /// keeps this project selected; the iPad opens it in the Projects section.
    private func openProject() {
        go { app.openProjectFromConversation(address.projectID, overConsole: rowNavigation == .push) }
    }

    /// What a press of the page opens: at once on a page, after the sheet closes on the sheet.
    private func go(_ action: @escaping () -> Void) {
        if let leaveSheet { leaveSheet(action) } else { action() }
    }

    /// A member: pushed over a phone's page, selected in the iPad's column, and in the sheet the
    /// conversation the sheet was opened over gives its place to it (`openProjectMemberFromSheet`).
    private func openMember(_ session: Session) {
        // A row that says it needs you opens at the card that does, as the session list's project row does.
        if (session.pendingApprovals ?? 0) > 0 || session.waitingKind != nil { app.focusWaitingCard(in: session) }
        #if os(iOS)
        if leaveSheet != nil {
            go { app.openProjectMemberFromSheet(session) }
            return
        }
        #endif
        if rowNavigation == .selection {
            selectMember(session)
            return
        }
        app.openProjectMember(session, push: true)
    }

    /// A member chosen in the right-hand column (the Mac's, the iPad's): only the conversation
    /// switches, never the sidebar's workspace (owner 2026-12-14).
    private func selectMember(_ session: Session) {
        app.selectProjectColumnMember(session)
    }

    private var openProjectButton: some View {
        Button { openProject() } label: {
            Image(systemName: "square.grid.2x2")
        }
        .accessibilityLabel(SessionProjectCopy.Words(l10n).openProject)
    }

    #if os(iOS)
    /// The iPad's right-hand column header, on the conversation header's line and height (`iPadHeader`,
    /// 52pt and its rule): the project's name, which opens the project, then ✕ (Hide project sessions).
    private var iPadColumnHeader: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Button { openProject() } label: {
                    HStack(spacing: 5) {
                        Text(titleText).font(.body.weight(.semibold)).lineLimit(1)
                        Image(systemName: "chevron.right")
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(titleText)
                .accessibilityHint(SessionProjectCopy.Words(l10n).openProject)
                .accessibilityAddTraits(.isHeader)
                if let onClose {
                    Button(action: onClose) {
                        Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.projectHideSessions))
                }
            }
            .padding(.leading, ProjectColumnLayout.gutter)
            .padding(.trailing, 4)
            .frame(height: 52)
            Divider()
        }
        .background(Color(uiColor: .systemBackground))
    }
    #endif

    #if os(macOS)
    /// The right-hand column's own header (web `.session-project-page-header`, owner 2026-11-27):
    /// project title and session count on the left, Open project at the top-right, then ✕ (Hide
    /// project sessions) when the column floats. Drawn inline on the same line and pane
    /// gutter as the session list and conversation headers, with no bottom divider line, matching
    /// the web column.
    private var macColumnHeader: some View {
        HStack(spacing: OrbitTextScale.points(4)) {
            VStack(alignment: .leading, spacing: 1) {
                Text(titleText)
                    .font(.orbitCardTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Text(app.projectSessionCount(address.projectID).map { SessionProjectCopy.pageSubtitle(sessions: $0, l10n: l10n) }
                     ?? SessionProjectCopy.Words(l10n).pageSubtitleLoading)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text4)
                    .lineLimit(1)
            }
            .padding(.leading, OrbitTextScale.points(2))
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            MacProjectColumnHeaderIconButton(
                systemImage: "square.grid.2x2",
                font: .orbitGlyph,
                label: SessionProjectCopy.Words(l10n).openProject,
                action: { openProject() })
            if let onClose {
                MacProjectColumnHeaderIconButton(
                    systemImage: "xmark",
                    font: .orbitMeta.weight(.semibold),
                    label: l10n.t(OrbitL10n.Sessions.projectHideSessions),
                    action: onClose)
                    .padding(.trailing, -6)
            }
        }
        .frame(height: MacChromeLayout.panelHeaderHeight)
        .padding(.top, MacChromeLayout.panelHeaderTop)
        // The web's list starts under a 40pt head, 2 inside this band.
        .padding(.bottom, -2)
        .padding(.horizontal, OrbitTokens.Space.sessionColGutter)
        .background(OrbitTokens.Palette.bgBase)
    }
    #endif

    @ViewBuilder private func sessionRow(_ session: Session, nextSessionID: String? = nil) -> some View {
        let scope: SessionView = session.effectiveLifecycleState == .completed ? .completed : .open
        // A column shell's selection opens the member; a pushed page's own press does.
        let open: (() -> Void)? = rowNavigation == .push ? { openMember(session) } : nil
        SessionRow(session: session, navigation: rowNavigation, scope: scope,
                   onTag: { taggingSession = session },
                   onShare: { sharingSession = session }, onMove: moveAction(session),
                   onOpen: open, nextSessionID: nextSessionID)
    }

    /// Move: the Move panel for this row, on every platform.
    private func moveAction(_ session: Session) -> (() -> Void)? {
        { movingSession = session }
    }
}
/// The merge into main as the project's sessions page draws it, under the progress card (owner
/// decision 2026-10-06, mocks in docs/mocks/project-merge-sessions-page). One card at four moments:
/// the merge check running, the candidate asking, merging, or blocked. Its presses are the review
/// sheet's — both ask `ProjectMergeModel` — and Details opens that sheet for the whole of it.
///
/// Only the asking card is orange: it is the one thing on the page waiting on the reader.
private struct ProjectMergeCardView: View {
    @Environment(\.l10n) private var l10n
    let merge: ProjectMergeModel
    let shape: ProjectMergeCard.Shape
    /// The merge job's live line, drawn inside the card while one is in flight.
    let landing: ProjectPage.LandingLine?
    /// Why the asking card asks on a main line (`PromotionCards.askReason`); nil draws no line.
    let askReason: String?
    /// Opens the project's How it runs, from under that line.
    let onLetAgentPush: () -> Void
    /// Who is in front of a blocked candidate (`PromotionCards.blockedByLine`), off the project's
    /// own landings; nil when the line is doing nothing on this candidate's branches.
    let blockedBy: String?
    let now: Date
    /// The merge job's own id, for the timed-out card's Abandon (J-T10).
    let mergeJobID: String?
    /// Where the timed-out runner stopped, in the job list's own sentence.
    let mergeJobDetail: String?
    /// The merge job's kind, which decides whether a timed-out check may be re-run.
    let mergeJobKind: String?
    /// One Abandon, through the page's own door; throws what the server answered.
    let abandon: (String) async throws -> Void
    /// One Re-run the check, through the page's own door.
    let rerunCheck: (String) async throws -> Void
    let onDetails: (String) -> Void
    /// Opens the coordinator, for a blocked candidate; nil when the page has no coordinator row.
    let onCoordinator: (() -> Void)?
    @State private var acting = false
    @State private var actionError: String?

    /// A merge job the server judged timed out turns the WHOLE card amber, as the landing card
    /// does (owner 2026-10-19), whichever moment it is in.
    private var timedOut: Bool { landing?.timedOut == true }

    private var tint: Color {
        if timedOut { return .orange }
        switch shape {
        case .checking: return .secondary
        case .asking, .blocked: return .orange
        case .merging: return .accentColor
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: OrbitTextScale.points(8)) {
            switch shape {
            case .checking:
                if let landing { landingRow(landing) }
                if timedOut {
                    if let mergeJobDetail {
                        Text(mergeJobDetail).font(.orbitMeta).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    timedOutDoors
                } else {
                    if let line = PromotionCards.onPassLine(merge.current, l10n: l10n) {
                        Text(line).font(.orbitMeta).foregroundStyle(.secondary)
                    }
                }
            case .asking:
                if let view = merge.current { asking(view) }
            case .merging:
                if let view = merge.current { merging(view) }
            case .blocked:
                if let view = merge.current { blocked(view) }
            }
            if let actionError {
                Text(actionError)
                    .font(.orbitMeta).foregroundStyle(.red).lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(OrbitTextScale.points(12))
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(timedOut ? Color.orange.opacity(0.08)
                    : shape == .checking ? Color.secondary.opacity(0.1) : tint.opacity(0.08),
                    in: RoundedRectangle(cornerRadius: 14))
        .overlay {
            if timedOut || shape != .checking {
                RoundedRectangle(cornerRadius: 14).strokeBorder(tint.opacity(0.3), lineWidth: 1)
            }
        }
        .padding(.vertical, OrbitTextScale.points(4))
    }

    /// The merge job's live row inside the merge card.
    @ViewBuilder private func landingRow(_ line: ProjectPage.LandingLine) -> some View {
        // A stop that has been asked for and not yet answered is the head's own clause (§3.3
        // M-T10), before any of the card's other lines.
        let shape = merge.current?.cancelRequested == true
            ? ProjectPage.LandingHead(right: line.head.right, isClock: line.head.isClock,
                                      detail: "\(line.head.detail) · \(PromotionCards.Words(l10n).stopRequestedClause)")
            : line.head
        let ink: Color = line.timedOut ? ProjectPalette.warningInk : line.running ? .accentColor : .secondary
        HStack(spacing: OrbitTextScale.points(11)) {
            Group {
                if line.timedOut {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.orbitGlyph)
                        .foregroundStyle(ink)
                        .frame(width: OrbitTextScale.points(30), height: OrbitTextScale.points(30))
                        .background(Color.orange.opacity(0.15), in: Circle())
                } else {
                    Image(systemName: "arrow.triangle.2.circlepath")
                        .resizable()
                        .scaledToFit()
                        .frame(width: OrbitTextScale.points(15), height: OrbitTextScale.points(15))
                        .foregroundStyle(ink)
                        .frame(width: OrbitTextScale.points(30), height: OrbitTextScale.points(30))
                        .background(ink.opacity(0.15), in: Circle())
                }
            }
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: OrbitTextScale.points(2)) {
                HStack(spacing: OrbitTextScale.points(8)) {
                    Text(line.word).fontWeight(.semibold)
                        .foregroundStyle(line.timedOut ? ink : Color.primary)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    Text(shape.right)
                        .font(.orbitListSubtitle.weight(.semibold).monospacedDigit())
                        .foregroundStyle(ink)
                        .lineLimit(1).fixedSize()
                }
                Text(shape.detail).font(.orbitListSubtitle).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }

    /// The two doors a TIMED-OUT round offers (board v4 04 c5, c6): a check can be run again (the
    /// candidate re-check door, J-T9 through revision 16), while a merge that stopped at the push
    /// has no retry, only the end (J-T10). Both are the owner's; neither is drawn on a live card.
    @ViewBuilder private var timedOutDoors: some View {
        HStack(spacing: OrbitTextScale.points(8)) {
            if mergeJobKind == "CHECK_PROMOTION", let view = merge.current {
                Button { act { await run(PromotionCards.Words(l10n).rerunFailed) { try await rerunCheck(view.promotionId) } } } label: {
                    Text(PromotionCards.Words(l10n).rerunTheCheck)
                }
                .font(.orbitLabel.weight(.semibold))
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(acting)
            }
            Spacer(minLength: 8)
            if let mergeJobID {
                Button(role: .destructive) {
                    act { await run(PromotionCards.Words(l10n).abandonFailed) { try await abandon(mergeJobID) } }
                } label: { Text(PromotionCards.Words(l10n).abandon) }
                    .font(.orbitLabel.weight(.semibold))
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                    .disabled(acting)
            }
        }
    }

    /// Run a page door that answers nothing, and turn its refusal into the server's own sentence.
    private func run(_ label: String, _ press: () async throws -> Void) async -> String? {
        do {
            try await press()
            return nil
        } catch {
            var reason = APIClient.failureReason(error)
            while reason.hasSuffix(".") { reason.removeLast() }
            return "\(label) — \(reason)."
        }
    }

    private func header(_ title: String, symbol: String, badge: String? = nil) -> some View {
        HStack(spacing: OrbitTextScale.points(8)) {
            Image(systemName: symbol)
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(tint)
                .frame(width: OrbitTextScale.points(26), height: OrbitTextScale.points(26))
                .background(tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 7))
            Text(title).font(.headline).foregroundStyle(shape == .asking ? Color.primary : tint)
                .lineLimit(2)
            Spacer(minLength: 6)
            if let badge {
                Text(badge)
                    .font(.caption2.weight(.semibold)).foregroundStyle(.white)
                    .padding(.horizontal, OrbitTextScale.points(8)).padding(.vertical, OrbitTextScale.points(2))
                    .background(Color.orange, in: Capsule())
            }
        }
    }

    /// A: what would land, the proof it was checked, and the two presses — the full review is a
    /// tap away for anyone who wants every row before pressing.
    @ViewBuilder private func asking(_ view: ProjectPromotionView) -> some View {
        header(PromotionCards.pageTitle(view, l10n: l10n), symbol: "arrow.triangle.merge", badge: PromotionCards.Words(l10n).needsYouBadge)
        Text(PromotionCards.branchLine(view, l10n: l10n))
            .font(.orbitMeta).foregroundStyle(.secondary)
            .lineLimit(1).truncationMode(.middle)
        Divider()
        Text(PromotionCards.pageCounts(view, l10n: l10n)).font(.orbitLabel.weight(.semibold))
        let tasks = PromotionCards.taskTitles(view)
        ForEach(Array(tasks.shown.enumerated()), id: \.offset) { _, title in
            HStack(alignment: .firstTextBaseline, spacing: OrbitTextScale.points(6)) {
                Text("•").foregroundStyle(.secondary)
                Text(title).lineLimit(1)
            }
            .font(.orbitLabel)
        }
        if let more = PromotionCards.moreTasks(tasks.more, l10n: l10n) {
            Text(more).font(.orbitMeta).foregroundStyle(.secondary)
        }
        Text("\(PromotionCards.previewChecks(view, l10n: l10n)) · \(PromotionCards.upstreamLine(view, l10n: l10n))")
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(!view.checks.isEmpty && view.checks.allSatisfy(\.passed) && view.conflicts.isEmpty
                             ? Color.green : Color.primary)
        if let met = merge.criteriaMet, let line = PromotionCards.criteriaLine(met: met.met, of: met.total, l10n: l10n) {
            Text(line).font(.orbitMeta).foregroundStyle(.secondary)
        }
        if let askReason {
            VStack(alignment: .leading, spacing: OrbitTextScale.points(4)) {
                Text(askReason)
                    .font(.orbitMeta).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button(PromotionCards.Words(l10n).letAgentPushInstead, action: onLetAgentPush)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
                    .buttonStyle(.plain)
            }
            .padding(OrbitTextScale.points(10))
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
        }
        HStack(spacing: OrbitTextScale.points(8)) {
            Button { act { await merge.confirmMergeToMain(view) } } label: {
                Text(PromotionCards.mergeTo(RunSettings.mainBranchName(view.upstreamRef), l10n: l10n))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(acting || !PromotionCards.confirmable(view))
            Button { act { await merge.declineMergeToMain(view) } } label: {
                Text(PromotionCards.Words(l10n).notNow)
            }
            .buttonStyle(.bordered)
            .disabled(acting)
        }
        .padding(.top, OrbitTextScale.points(2))
        footer(left: PromotionCards.askedLine(view, now: now, l10n: l10n), view: view)
    }

    /// B: under way, and the reader may walk away; Cancel until the push begins.
    ///
    /// The head carries the same merge mark in its tile as A and D, rather than a spinner (owner
    /// decision 2026-10-07): the card has one moving mark and it is the landing row's ring — the
    /// project page's Integrating mark, sitting beside the word `fetching`. A spinner here said
    /// "work is happening" a fourth time, in a mark neither this card nor this app uses elsewhere.
    @ViewBuilder private func merging(_ view: ProjectPromotionView) -> some View {
        // §3.3 M-T10: the owner asked a confirmed merge to stop. The ask is the server's fact
        // (`cancelRequested`), and past the push boundary it can only come too late.
        let cancelling = view.cancelRequested
        let tooLate = view.pushBoundaryPassed
        header(cancelling
               ? (tooLate ? PromotionCards.Words(l10n).tooLateToCancel : PromotionCards.Words(l10n).cancellingTheMerge)
               : PromotionCards.pageTitle(view, l10n: l10n),
               symbol: "arrow.triangle.merge")
        Text(cancelling && !tooLate
             ? PromotionCards.Words(l10n).cancelStopsSoon
             : PromotionCards.mergingStatusLine(view, l10n: l10n))
            .font(.orbitLabel)
        if let landing { landingRow(landing) }
        if timedOut {
            if let mergeJobDetail {
                Text(mergeJobDetail).font(.orbitMeta).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            timedOutDoors
        } else {
            Text(cancelling ? PromotionCards.Words(l10n).cancelMayStillMerge : PromotionCards.Words(l10n).pageNothingToDo)
                .font(.orbitMeta).foregroundStyle(.secondary)
            HStack(spacing: OrbitTextScale.points(8)) {
                Spacer(minLength: 8)
                if cancelling {
                    Text(PromotionCards.Words(l10n).cancelRequestedLabel)
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(.secondary)
                } else {
                    Button { act { await merge.cancelMergeToMain(view) } } label: {
                        Text(PromotionCards.Words(l10n).cancel)
                    }
                    .buttonStyle(.bordered)
                    .disabled(acting || view.execution?.phase == "PUSH")
                }
            }
        }
    }

    /// D: why it cannot merge, and who has it — the coordinator. Once the
    /// project's items have been read and none holds it, nobody does, and there is no press to
    /// draw (`PromotionCards.holder`).
    @ViewBuilder private func blocked(_ view: ProjectPromotionView) -> some View {
        let holder = PromotionCards.holder(of: view.promotionId, in: merge.openItems)
        header(PromotionCards.pageTitle(view, l10n: l10n), symbol: "exclamationmark.triangle.fill")
        Text(PromotionCards.blockedLine(view, l10n: l10n)).font(.orbitLabel)
        // Who is in front of it, when the project's own line is busy: the landing holding this
        // branch, and what is holding that one. Absent when the line is doing nothing here.
        if let inFront = blockedBy {
            HStack(alignment: .firstTextBaseline, spacing: OrbitTextScale.points(4)) {
                Text("\(PromotionCards.Words(l10n).blockedByLabel): ").foregroundStyle(.secondary)
                Text(inFront)
            }
            .font(.orbitMeta)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        if let resolving = PromotionCards.resolvingLine(holder, now: now, l10n: l10n) {
            HStack(spacing: OrbitTextScale.points(6)) {
                if PromotionCards.resolvingSpins(holder) { ProgressView().controlSize(.mini) }
                Text(resolving)
            }
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(PromotionCards.resolvingIsYours(holder) ? Color.orange : Color.secondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, OrbitTextScale.points(7))
            .background(Color.secondary.opacity(0.12), in: Capsule())
        }
        HStack {
            // The whole card, as the web strip's blocked card opens it: every row, and why.
            Button { onDetails(view.promotionId) } label: {
                HStack(spacing: OrbitTextScale.points(2)) {
                    Text(PromotionCards.Words(l10n).details)
                    Image(systemName: "chevron.right")
                }
            }
            .buttonStyle(.borderless)
            Spacer()
            if let onCoordinator {
                Button(action: onCoordinator) {
                    HStack(spacing: OrbitTextScale.points(2)) {
                        Text(PromotionCards.Words(l10n).openCoordinator)
                        Image(systemName: "chevron.right")
                    }
                }
                .buttonStyle(.borderless)
            }
        }
        .font(.orbitMeta.weight(.semibold))
    }

    private func footer(left: String?, view: ProjectPromotionView) -> some View {
        HStack {
            if let left { Text(left).foregroundStyle(.secondary) }
            Spacer(minLength: 8)
            Button { onDetails(view.promotionId) } label: {
                HStack(spacing: OrbitTextScale.points(2)) {
                    Text(PromotionCards.Words(l10n).details)
                    Image(systemName: "chevron.right")
                }
            }
            .buttonStyle(.borderless)
        }
        .font(.orbitMeta.weight(.semibold))
    }

    private func act(_ run: @escaping () async -> String?) {
        guard !acting else { return }
        PlatformHaptics.tap()
        acting = true
        actionError = nil
        Task {
            actionError = await run()
            acting = false
        }
    }
}

/// "Review and start" — the coordinator's request to start, opened over the project's sessions page
/// (docs/mocks/project-start-sessions-page): the card the conversation draws, from the same request
/// — its suggestion and its reason — pressed at the same door with the request named. Chat about this stays the conversation's: the coordinator's row is under this sheet.
///
/// The card keeps the request it was first drawn for, as the conversation's does, so a request that
/// stops standing is said on the card (dimmed, Start dead) rather than replaced by a blank; and a
/// press that went through holds it live while the sheet goes down, since the read the press makes
/// has already answered that nobody is asked any more.
private struct RequestedStartProjectSheet: View {
    let store: ProjectDetailModel
    /// Where the card's "View tasks ›" goes: the project's page.
    let onViewTasks: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    @State private var held: ProjectOpenItemRow?
    @State private var edited: StartSettingsDraft?
    @State private var pressed = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            // The one review surface the conversation's card opens (docs/design/start-card-system.md,
            // 1.2): the card draws its own heading, pinned header and footer; until it can be drawn,
            // the sheet's own bar closes it.
            card
                .environment(\.inApprovalReview, true)
                .environment(\.dismissApprovalReview, { dismiss() })
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ApprovalReviewCloseButton { dismiss() } }
                #else
                // A desktop sheet's one header holds the Close once the card is drawn (Esc closes
                // it), so the sheet's own bar is only for the wait before (section 6, One header).
                .toolbar { if shownRow == nil { ApprovalReviewCloseButton { dismiss() } } }
                #endif
        }
        .task { await store.loadStartCard() }
        .startReviewSheetSizing()
    }

    /// The request the card is drawn for — the one standing now, or the one it was first drawn for —
    /// once the document and the seal are read; nil while the card is not on screen.
    private var shownRow: ProjectOpenItemRow? {
        guard store.document != nil, store.confirmation != nil else { return nil }
        let live = store.document.flatMap { StartProject.live(openItems: store.openItems, started: $0.started) }
        guard let row = live ?? held, row.startRequest != nil else { return nil }
        return row
    }

    // No Chat about this: the coordinator's conversation, where a reply could be sent, is not under
    // this sheet (docs/design/start-card-system.md, section 6: asked, opened outside the conversation).
    @ViewBuilder
    private var card: some View {
        if let row = shownRow, let document = store.document, let confirmation = store.confirmation,
           let request = row.startRequest {
            let draft = edited ?? StartSettingsDraft(request.settings, standing:
                model.projectSessionsIntegration?.folderNotGit == true ? model.projectSessionsIntegration : nil)
            StartProjectCard(
                projectID: document.id,
                projectTitle: document.title,
                askedAt: row.waitingSince,
                request: request,
                criteria: document.acceptanceCriteriaItems.sorted { $0.ordinal < $1.ordinal }.map {
                    ProjectCriteriaDocument.Item(id: $0.id, ordinal: $0.ordinal, text: $0.text,
                                                 satisfied: $0.satisfied)
                },
                plan: StartProject.planView(graph: store.graph, fallbackCount: document.taskCount),
                draft: draft,
                standing: pressed ? .live : StartProject.standing(itemID: row.itemId, request: request,
                                                                  openItems: store.openItems,
                                                                  confirmation: confirmation,
                                                                  started: document.started),
                onDraft: { edited = $0 },
                onStart: { await start(request, draft, itemID: row.itemId) },
                onViewTasks: onViewTasks,
                error: error,
                graph: store.graph)
            .modifier(AnsweredByWhoeverIsInCharge(work: model.projectWork(document.id)))
            .onAppear { if held == nil { held = row } }
        } else if store.document != nil, store.confirmation != nil, store.openItems != nil {
            // The request stopped standing before this sheet could draw it: said, not drawn blank.
            Text(StartProject.Words(l10n).requestGone)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).padding()
        } else if store.confirmationUnread {
            Text(AcceptanceConfirmations.staleExplanation(nil, l10n: l10n) ?? "")
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).padding()
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// One press, one write, answering the request — and the card gives way once it went through.
    private func start(_ request: ProjectStartRequest, _ draft: StartSettingsDraft, itemID: String) async {
        guard draft.complete else { return }
        pressed = true
        if let refused = await store.startProject(StartProject.body(request: request, draft: draft,
                                                                    requestId: itemID)) {
            pressed = false
            error = refused
        } else {
            dismiss()
        }
    }
}

private extension View {
    /// macOS: aligns a top card row in `SessionProjectPage` to the 20pt pane gutter with zero
    /// default table insets, matching web's `.session-col` padding. No-op on iOS.
    @ViewBuilder func macProjectCardRow() -> some View {
        #if os(macOS)
        self
            .padding(.leading, OrbitTokens.Space.listRowPaneLeading)
            .padding(.trailing, OrbitTokens.Space.listRowPaneTrailing)
            .listRowInsets(EdgeInsets())
        #else
        modifier(ProjectColumnCardRow())
        #endif
    }

    #if os(iOS)
    /// A recency heading in the iPad's column: small and close to its rows.
    func projectColumnHeading() -> some View {
        font(.orbitListSubtitle.weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .listRowInsets(EdgeInsets(top: 14, leading: ProjectColumnLayout.gutter,
                                      bottom: 4, trailing: ProjectColumnLayout.gutter))
            .listRowSeparator(.hidden)
            .selectionDisabled()
            .accessibilityAddTraits(.isHeader)
    }
    #endif
}

#if os(iOS)
/// The iPad's right-hand project column (docs/mocks/ipad-right-sidebar, option A).
enum ProjectColumnLayout {
    /// Every line of text in the column starts and ends here, its header's included.
    static let gutter: CGFloat = 14
}

private struct ProjectColumnCardRow: ViewModifier {
    @Environment(\.inProjectColumn) private var inProjectColumn

    func body(content: Content) -> some View {
        content.listRowInsets(inProjectColumn
            ? EdgeInsets(top: 4, leading: ProjectColumnLayout.gutter, bottom: 6, trailing: ProjectColumnLayout.gutter)
            : nil)
    }
}
#endif

#if os(macOS)
private struct MacProjectColumnHeaderIconButton: View {
    let systemImage: String
    let font: Font
    let label: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(font)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .frame(width: OrbitTextScale.points(28), height: OrbitTextScale.points(28))
                .background(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                        .fill(hovering ? OrbitTokens.Palette.bgHover : Color.clear)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(label)
        .accessibilityLabel(label)
    }
}
#endif
