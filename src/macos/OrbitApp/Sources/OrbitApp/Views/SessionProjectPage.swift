import SwiftUI
import OrbitKit

/// The project occupies its coordinator's place, with the same two scan lines as a session row.
/// The shared shell (`SessionListRow`) is the button, the tag, the swipes and the menu; this is the
/// row's content alone, so both a project with a coordinator and one without draw it the same.
struct SessionProjectRowView: View {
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
            HStack(spacing: 12) {
                projectGlyph
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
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
                                .frame(width: 6, height: 6)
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
        VStack(alignment: .leading, spacing: 3) {
            firstLine
            secondLine
        }
        .padding(.vertical, 2)
    }

    private var regularIOSRow: some View {
        VStack(alignment: .leading, spacing: 4) {
            firstLine
            secondLine
        }
        .padding(.vertical, 5)
    }

    private var firstLine: some View {
        HStack(spacing: 8) {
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
        HStack(spacing: 7) {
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
            Circle().fill(failedDot ? Color.red : Color.orange).frame(width: 7, height: 7)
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
        case .needsYou: return "Waiting for you"
        case .running: return "Session running"
        case nil: return row.status.label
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
    let mark: SessionProjectMark

    var body: some View {
        let name = mark.abbreviation
        Text(name.isEmpty ? mark.status.label : name)
            .lineLimit(1)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(mark.status == .done ? Color.green : .secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(mark.status == .done ? Color.green.opacity(0.14) : Color.secondary.opacity(0.14),
                        in: RoundedRectangle(cornerRadius: 5))
            .fixedSize(horizontal: true, vertical: false)
            .help(mark.hint)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(mark.hint)
    }
}

private struct SessionProjectProgressChip: View {
    let counts: ProjectSidebarTaskCounts?
    let running: Int
    let status: ProjectStatus
    var paused = false

    var body: some View {
        HStack(spacing: 4) {
            if let counts {
                SessionProjectProgressBar(counts: counts, running: running, paused: paused)
                    .frame(width: 26)
                Text(SessionProjectCopy.progress(done: counts.done, total: counts.total))
            } else {
                Text(status.label)
            }
        }
        .font(.caption2.weight(.semibold))
        .monospacedDigit()
        .foregroundStyle(status == .done ? Color.green : .secondary)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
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
        .frame(height: 4)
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

    /// The sessions the app holds, for the row's line and its target.
    private var held: [Session] { app.sessions + (app.agents?.allSessions ?? []) }

    var body: some View {
        if menuOnly {
            menu(pin: row.coordinator.map { SessionRowAction.pin($0, in: app) })
        } else if let coordinator = row.coordinator {
            SessionListRow(
                subject: coordinator, navigation: navigation, onOpen: onTap,
                leading: row.leadingActions(in: view).map { swipeAction($0, coordinator) },
                trailing: row.trailingActions().map { swipeAction($0, coordinator) },
                leadingFullSwipe: SessionProjectRow.allowsFullSwipe,
                draggable: navigation == .selection && SessionFolderDrag.draggable(
                    projectCoordinator: coordinator, view: view, dropTargets: dropTargets),
                drag: drag, dragTitle: row.title,
                hoverMenuItems: { _ in
                    #if os(macOS)
                    SessionProjectListRow.menuNodes(row: row, view: view, agentID: agentID, app: app, onMove: onMove)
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

    /// One slot of a swipe, drawn from the row's own action list (`SessionProjectRow.leadingActions`).
    private func swipeAction(_ action: SessionProjectRowAction, _ coordinator: Session) -> RowSwipeAction {
        switch action {
        case .pause:
            return RowSwipeAction(title: SessionProjectCopy.pause, systemImage: "pause.fill", tint: .orange) {
                app.pauseProject(row)
            }
        case .resume:
            return RowSwipeAction(title: SessionProjectCopy.resume, systemImage: "play.fill", tint: .green) {
                app.resumeProject(row)
            }
        case .complete:
            return RowSwipeAction(title: SessionProjectCopy.complete, systemImage: "checkmark", tint: .green) {
                app.completeProjectSessions(row)
            }
        case .pin: return SessionRowAction.pin(coordinator, in: app)
        case .move: return SessionRowAction.move { onMove(coordinator) }
        }
    }

    /// A phone opens the coordinator's conversation, not the project's sessions page, which is the
    /// button in that conversation's navigation bar (owner 2026-11-11, board 5). The iPad's column
    /// keeps the page. A row whose line says a member is waiting on you opens that member instead, at
    /// its card, on both (owner 2026-11-14).
    private var onTap: () -> Void {
        {
            switch SessionProjectSheet.rowTap(row, held: held, push: navigation == .push) {
            case .waitingMember(let member): app.openWaitingMember(member, project: address, push: navigation == .push)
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
                    app.openProjectMember(session, push: navigation == .push)
                    #endif
                }
            }
        case .project:
            return {
                #if os(macOS)
                app.openMacProjectSessions(address)
                #else
                app.openProjectSessions(address)
                #endif
            }
        }
    }

    private var onSessions: () -> Void {
        {
            #if os(macOS)
            app.openMacProjectSessions(address)
            #else
            app.openProjectSessions(address)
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
                Label(SessionProjectCopy.complete, systemImage: "checkmark")
            }
            Divider()
        }
        Button(action: onOpenTarget) {
            Label(SessionProjectCopy.openSession, systemImage: "bubble.left")
        }
        .disabled(!canOpenSession)
        Button(action: onSessions) { Label(SessionProjectCopy.sessions, systemImage: "list.bullet") }
        Button(action: onProject) { Label(SessionProjectCopy.openProject, systemImage: "square.grid.2x2") }
        if let pin, let coordinator = row.coordinator {
            Divider()
            ForEach(row.menuGroup(in: view), id: \.self) { action in
                switch action {
                case .pin: pin.menuItem
                case .move:
                    Button(action: { onMove(coordinator) }) {
                        Label(SessionProjectCopy.move, systemImage: "folder")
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
        onMove: @escaping (Session) -> Void
    ) -> [OrbitMenuNode] {
        let address = SessionProjectAddress(projectID: row.projectId, agentID: agentID, view: view)
        let held = app.sessions + (app.agents?.allSessions ?? [])
        let canOpenSession: Bool
        if case .session = row.target { canOpenSession = true } else { canOpenSession = false }

        var nodes: [OrbitMenuNode] = []
        if row.offersComplete(in: view) {
            nodes.append(.section(header: nil, items: [
                .action(OrbitMenuAction(SessionProjectCopy.complete, systemImage: "checkmark") {
                    app.completeProjectSessions(row)
                })
            ]))
        }
        nodes.append(.section(header: nil, items: [
            .action(OrbitMenuAction(SessionProjectCopy.openSession, systemImage: "bubble.left", disabled: !canOpenSession) {
                if case .session(let id) = row.target, let session = held.first(where: { $0.id == id }) {
                    app.openMacProjectSessions(address, opening: session)
                }
            }),
            .action(OrbitMenuAction(SessionProjectCopy.sessions, systemImage: "list.bullet") {
                app.openMacProjectSessions(address)
            }),
            .action(OrbitMenuAction(SessionProjectCopy.openProject, systemImage: "square.grid.2x2") {
                app.openProject(row.projectId)
            }),
        ]))
        if let coordinator = row.coordinator {
            let pin = SessionRowAction.pin(coordinator, in: app)
            var tail: [OrbitMenuNode] = []
            for action in row.menuGroup(in: view) {
                switch action {
                case .pin:
                    tail.append(.action(OrbitMenuAction(pin.title, systemImage: pin.systemImage, disabled: !pin.isEnabled, action: pin.perform)))
                case .move:
                    tail.append(.action(OrbitMenuAction(SessionProjectCopy.move, systemImage: "folder") { onMove(coordinator) }))
                case .pause:
                    tail.append(.action(OrbitMenuAction(SessionProjectCopy.pause, systemImage: "pause") { app.pauseProject(row) }))
                case .resume:
                    tail.append(.action(OrbitMenuAction(SessionProjectCopy.resume, systemImage: "play") { app.resumeProject(row) }))
                case .complete:
                    tail.append(.action(OrbitMenuAction(SessionProjectCopy.complete, systemImage: "checkmark") { app.completeProjectSessions(row) }))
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
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    #if os(macOS)
    @Environment(\.macSidebarCollapsed) private var macSidebarCollapsed
    #endif
    let address: SessionProjectAddress
    var rowNavigation: SessionRowNavigation = .push
    /// Set while the page is that sheet: closes it, then runs what a press of the page opens, so
    /// the page it opens lands on the conversation's stack rather than under the sheet.
    var leaveSheet: ((@escaping () -> Void) -> Void)? = nil
    /// Set on macOS while the page stands as the right-hand column beside a conversation: folds the
    /// column (`✕`, web `Hide project sessions`).
    var onClose: (() -> Void)? = nil

    #if os(iOS)
    @State private var rowSwipe = RowSwipeState()
    #endif
    @State private var movingSession: Session?
    @State private var taggingSession: Session?
    @State private var sharingSession: Session?
    @State private var promotionReview: PromotionReviewTarget?
    @State private var startSheet: StartSheet?
    /// The jobs a landing row counts, opened by pressing that row on a server that lists them.
    @State private var showsLandingJobs = false
    /// The project's Landings window over this page on an iPad, whose session column is this page:
    /// a phone pushes it instead.
    @State private var showsLandings = false

    /// Which start card the start row opened over the page.
    private enum StartSheet: String, Identifiable {
        /// The coordinator's request, answered here (`RequestedStartProjectSheet`).
        case asked
        /// The owner's own start, set by the default rule (`OwnerStartProjectSheet`).
        case own

        var id: String { rawValue }
    }

    /// This page's members — never what the model still holds for another address. Its first frame
    /// comes before its load has begun, and the load opens on what the app already holds. The
    /// LANDING rows the same read carries are not members: they are the Landings row's.
    private var sessions: [Session] {
        (app.projectSessionsAddress == address ? app.projectSessions : []).filter { !$0.isLanding }
    }
    /// The landings this project's page sums up in its one Landings row (§2.9 LS6, revision 28),
    /// under the coordinator and above the timeline.
    private var landingRows: [Session] {
        (app.projectSessionsAddress == address ? app.projectSessions : []).filter(\.isLanding)
    }
    /// The Landings row (owner 2026-10-27, board 01 b): the most urgent landing's mark and the day's
    /// counts, over the project's landing sessions and its merges into main. Nil for a project that
    /// has never had a landing, which draws no row.
    private var landingsSummary: LandingsRowSummary? {
        guard !ProjectPage.noLineYet(app.projectSessionsIntegration) else { return nil }
        return SessionProjectLandings.rowSummary(landingRows, merges: merge?.merged ?? [],
                                          main: RunSettings.mainBranchName(app.projectSessionsIntegration?.upstreamRef))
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
            refreshFailed: app.projectSessionsIntegrationReadFailed)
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
    private var titleText: String {
        project?.title ?? sessions.first?.projectMembership?.projectTitle ?? "Project"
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
                app.openProjectMember(session, push: false)
            }
        })
    }

    /// One recency section of the member sessions. The section is the row the page's ForEach draws,
    /// so that closure holds no second ForEach of its own.
    @ViewBuilder private func projectTimeSection(_ section: ProjectTimelineSection) -> some View {
        #if os(macOS)
        TitledListSection {
            ForEach(section.sessions) { session in sessionRow(session) }
        } title: {
            Text(section.title).textCase(nil)
        }
        #else
        Section {
            ForEach(section.sessions) { session in sessionRow(session) }
        } header: {
            Text(section.title).textCase(nil)
        }
        #endif
    }

    var body: some View {
        List(selection: selection) {
            firstCard
                .macProjectCardRow()
                .listRowSeparator(.hidden)
            mergeCard
                .macProjectCardRow()
                .listRowSeparator(.hidden)
            if let detail = ProjectDone.staleRequest(app.projectSessionsOpenItems) {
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
                Section(SessionProjectCopy.coordinatorSection) { sessionRow(coordinator) }
                #else
                TitledListSection {
                    sessionRow(coordinator)
                } title: {
                    Text(SessionProjectCopy.coordinatorSection).textCase(nil)
                }
                #endif
            }
            // The one Landings row (owner 2026-10-27, board 01 b): under the coordinator, above the
            // timeline, for a project that has had a landing; it opens the project's Landings window.
            if let landingsSummary {
                #if os(iOS)
                Section(SessionLandingsCopy.title) { landingsRow(landingsSummary) }
                #else
                TitledListSection {
                    landingsRow(landingsSummary)
                } title: {
                    Text(SessionLandingsCopy.title).textCase(nil)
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
        .environment(\.orbitListRowHorizontalInset, OrbitTokens.Space.paneGutter)
        .background(OrbitTokens.Palette.bgBase)
        .safeAreaInset(edge: .top, spacing: 0) {
            if let onClose { macColumnHeader(onClose: onClose) }
        }
        #endif
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .rowSwipeList(rowSwipe)
        #endif
        .refreshable {
            await withTaskGroup(of: Void.self) { group in
                group.addTask { @MainActor in await app.loadProjectSessions(address) }
                group.addTask { @MainActor in await app.loadProjectIntegration(address) }
                group.addTask { @MainActor in await app.loadProjectMerge(address, force: true) }
                group.addTask { @MainActor in await app.loadProjectStart(address) }
                group.addTask { @MainActor in await app.loadProjectDone(address) }
            }
        }
        .overlay {
            // A failure stays up while the next poll is in flight, rather than blinking out every 4s.
            if sessions.isEmpty, app.projectSessionsAddress == address, let failure = app.projectSessionsError {
                ContentUnavailableView {
                    Label("Couldn't load sessions", systemImage: "exclamationmark.bubble")
                } description: {
                    Text(CodexSignIn.sentence(failure))
                } actions: {
                    Button("Retry") { Task { await app.loadProjectSessions(address) } }
                }
            } else if sessions.isEmpty && !loading {
                ContentUnavailableView("No sessions", systemImage: "bubble.left.and.bubble.right")
            }
        }
        #if os(iOS)
        .toolbar {
            if leaveSheet != nil {
                ToolbarItem(placement: .topBarLeading) {
                    Button { leaveSheet?({}) } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("Close")
                }
            }
            if rowNavigation == .selection {
                ToolbarItem(placement: backPlacement) {
                    Button { app.leaveProjectSessions(address.projectID) } label: {
                        Label("Back", systemImage: "chevron.backward")
                    }
                    .accessibilityLabel("Back to the workspace's sessions")
                }
            }
            ToolbarItem(placement: .principal) { title }
            ToolbarItem(placement: openPlacement) { openProjectButton }
        }
        #endif
        .sheet(item: $taggingSession) { SessionTagSheet(session: $0).environment(app) }
        .sheet(item: $sharingSession) { session in
            if let baseURL = app.baseURL {
                ShareSheet(kind: .session, rootID: session.id, baseURL: baseURL, tokenStore: app.tokenStore,
                           guests: .of(session, agents: app.agents,
                                       accountDefault: app.user?.preferences?.defaultPermissionMode))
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
            if let merge { PromotionReviewSheet(source: merge, promotionID: target.id) }
        }
        // The window over an iPad's session column; a phone pushes it (`landingsRow`).
        .sheet(isPresented: $showsLandings) {
            NavigationStack {
                ProjectLandingsWindowView(projectID: address.projectID)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Done") { showsLandings = false }
                        }
                    }
            }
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
        // The jobs a landing row counts (docs/mocks/landing-jobs-sheet), hosted here rather than by
        // either row, so neither their clocks nor the page's poll can take it down. It reads the
        // page's own landing read at every tick; a Retry that went through reads it again at once.
        .sheet(isPresented: $showsLandingJobs) {
            ProjectLandingJobsSheet(
                lines: { now in
                    app.projectSessionsIntegration.map {
                        ProjectPage.landingJobLines($0, now: now, updatedAt: app.projectSessionsIntegrationReadAt,
                                                    refreshFailed: app.projectSessionsIntegrationReadFailed)
                    } ?? []
                },
                retry: { jobID in
                    try await app.retryIntegrationJob(address.projectID, jobID: jobID)
                    await app.loadProjectIntegration(address)
                },
                openTask: { taskID in
                    showsLandingJobs = false
                    go { app.openFromConversation(.task(taskID), overConsole: rowNavigation == .push) }
                })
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

    /// The way back to the workspace's list and the project's page, where each platform's bar puts them.
    private var backPlacement: ToolbarItemPlacement {
        #if os(iOS)
        .topBarLeading
        #else
        .navigation
        #endif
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
            Text(app.projectSessionCount(address.projectID).map { SessionProjectCopy.pageSubtitle(sessions: $0) }
                 ?? SessionProjectCopy.pageSubtitleLoading)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: 240)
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
            ProjectNotDoneCard(subject: subject, confirmedAt: app.projectSessionsConfirmedAt, onReopen: {
                guard let store = app.projects?.detail(address.projectID) else { return ProjectDone.notReopened }
                if let error = await store.setStatus(.open) { return error }
                await app.loadProjectDone(address)
                return nil
            }, withCoordinator: 0, askedAt: nil)
        } else {
            progressCard
            landingCard
        }
    }

    /// The progress line and the start under it. The landing left this card on 2026-10-11: what the
    /// platform is doing with work that is already done is a card of its own below it, and a project
    /// none of whose work is in flight keeps this card exactly as it was.
    private var progressCard: some View {
        VStack(spacing: 0) {
            progressLine
            startLine
        }
        #if os(macOS)
        .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
        .padding(.top, 4)
        .padding(.bottom, 10)
        #else
        .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
        .padding(.vertical, 4)
        #endif
    }

    private var progressLine: some View {
        HStack(spacing: 10) {
            if let counts = project?.taskCounts {
                SessionProjectProgressBar(counts: counts, running: runningCount)
                    .frame(width: 66)
                Text(notStarted ? SessionProjectCopy.pageNotStarted(tasks: counts.total)
                                : SessionProjectCopy.pageProgress(done: counts.done, total: counts.total,
                                                                  running: runningCount))
                    #if os(macOS)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    #else
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    #endif
            } else {
                Text(project?.status.label ?? sessions.first?.projectMembership?.projectStatus.label ?? "Project")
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
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        #else
        .padding(12)
        #endif
    }

    /// The start, under the progress line, while nobody has started the project
    /// (docs/mocks/project-start-sessions-page): the coordinator's request — Ready to start, since
    /// when, what it suggests, and Review and start — or, with none, the owner's own Start…, quiet.
    /// Either opens the start card over this page, and only that card's Start the project starts
    /// anything. Not counted as needing the reader, as a start request is counted nowhere.
    @ViewBuilder private var startLine: some View {
        if let row = startRow {
            VStack(alignment: .leading, spacing: 10) {
                switch row {
                case .asked(let item):
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 7) {
                            Circle().fill(Color.orange).frame(width: 8, height: 8)
                            Text(StartProject.readyToStart).font(.orbitLabel.weight(.semibold))
                            Spacer(minLength: 8)
                            if let ago = RelativeTime.format(item.waitingSince) {
                                Text(SessionProjectCopy.startAsked(ago))
                                    .font(.orbitMeta).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }
                        if let settings = item.startRequest?.settings {
                            // Directly into the main branch the start card opens with, off the
                            // integration read the landing line under it holds.
                            Text(SessionProjectCopy.startSuggestion(settings, main: StartProject.mainBranch(
                                suggested: settings.upstreamRef, standing: app.projectSessionsIntegration)))
                                .font(.orbitMeta).foregroundStyle(.secondary)
                                .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                                .padding(.leading, 15)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    Button { openStart(.asked) } label: {
                        Text(SessionProjectCopy.startReview).font(.orbitLabel.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityHint(SessionProjectCopy.startHint)
                case .own:
                    HStack(spacing: 7) {
                        Circle().fill(Color.secondary.opacity(0.45)).frame(width: 8, height: 8)
                        Text(SessionProjectCopy.startNotAsked).font(.orbitMeta).foregroundStyle(.secondary)
                    }
                    Button { openStart(.own) } label: {
                        Text(StartProject.rowOwn).font(.orbitLabel.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityHint(SessionProjectCopy.startHint)
                }
            }
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .tint(Color.accentColor)
            .padding(.horizontal, 12)
            .padding(.bottom, 12)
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

    /// The task landing on the project branch, drawn as its own card under the progress card while
    /// something is in flight (docs/mocks/project-landing-card, owner decision 2026-10-11). A tap
    /// opens the jobs it counts over this page (docs/mocks/landing-jobs-sheet) — or, from a server
    /// that does not list them, the project page, whose Work overview carries the same row. A merge
    /// job's card is the merge card's (`mergeCard`), so this one stays about tasks landing on the
    /// project branch.
    @ViewBuilder private var landingCard: some View {
        if let integration = app.projectSessionsIntegration, integration.inFlight != nil,
           !ProjectPage.noLineYet(integration) {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                if let card = ProjectMergeCard.taskLandingCard(integration, now: context.date,
                                                               updatedAt: app.projectSessionsIntegrationReadAt,
                                                               refreshFailed: app.projectSessionsIntegrationReadFailed) {
                    ProjectLandingCardView(
                        card: card,
                        onOpenJobs: integration.inFlightJobs == nil ? nil : { showsLandingJobs = true },
                        onOpenProject: { go { app.openProject(address.projectID) } },
                        // The Jobs sheet's own Retry, by the same door: the card reads the page's
                        // landing read again once it went through.
                        retry: { jobID in
                            try await app.retryIntegrationJob(address.projectID, jobID: jobID)
                            await app.loadProjectIntegration(address)
                        },
                        skipCheck: { taskID in
                            try await app.skipLandingCheck(address.projectID, taskID: taskID)
                            await app.loadProjectIntegration(address)
                        })
                }
            }
        }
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
                    askReason: PromotionCards.askReason(
                        merge.current, line: app.projectSessionsIntegration?.line,
                        deliveryMode: app.projectSessionsIntegration?.deliveryMode),
                    onLetAgentPush: { openProject() },
                    blockedBy: merge.current.flatMap { view in
                        app.projectSessionsIntegration.flatMap {
                            PromotionCards.blockedByLine(view, landings: $0.landTasks)
                        }
                    },
                    now: context.date,
                    // The merge job's row opens THIS ROUND's landing session (方案 A), or — on a
                    // server that names none — the same jobs the landing card's row opens.
                    onLanding: app.projectSessionsIntegration?.inFlightJobs == nil
                        ? nil : { showsLandingJobs = true },
                    roundLanding: ProjectMergeCard.roundLandingSessionId(
                        merge.current, app.projectSessionsIntegration),
                    mergeJobID: mergeJob?.jobId,
                    mergeJobDetail: mergeJobDetail,
                    mergeJobKind: mergeJob?.kind,
                    jobCount: app.projectSessionsIntegration.map {
                        $0.integratingCount + $0.queuedCount
                    } ?? 0,
                    abandon: { jobID in
                        try await app.abandonIntegrationJob(address.projectID, jobID: jobID)
                        await app.loadProjectIntegration(address)
                    },
                    rerunCheck: { promotionID in
                        try await app.rerunPromotionCheck(address.projectID, promotionID: promotionID,
                                                          reason: LandingPageCopy.rerunCheckReason)
                        await app.loadProjectIntegration(address)
                    },
                    onDetails: { promotionReview = PromotionReviewTarget(id: $0) },
                    onCoordinator: coordinator.map { coordinator in
                        { openMember(coordinator) }
                    })
            }
        }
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
        #if os(iOS)
        if leaveSheet != nil {
            go { app.openProjectMemberFromSheet(session) }
            return
        }
        #endif
        app.openProjectMember(session, push: rowNavigation == .push)
    }

    private var openProjectButton: some View {
        Button { openProject() } label: {
            Image(systemName: "square.grid.2x2")
        }
        .accessibilityLabel(SessionProjectCopy.openProject)
    }

    #if os(macOS)
    /// The right-hand column's own header (web `.session-project-page-header`, owner 2026-11-27):
    /// project title and session count on the left, Open project and ✕ (Hide project sessions) at
    /// the top-right. Drawn inline at the same 20pt top inset and pane gutter as the session list
    /// and conversation headers, with no bottom divider line, matching the web column.
    private func macColumnHeader(onClose: @escaping () -> Void) -> some View {
        HStack(spacing: 4) {
            VStack(alignment: .leading, spacing: 1) {
                Text(titleText)
                    .font(.orbitCardTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Text(app.projectSessionCount(address.projectID).map { SessionProjectCopy.pageSubtitle(sessions: $0) }
                     ?? SessionProjectCopy.pageSubtitleLoading)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text4)
                    .lineLimit(1)
            }
            .padding(.leading, 2)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            MacProjectColumnHeaderIconButton(
                systemImage: "square.grid.2x2",
                font: .orbitGlyph,
                label: SessionProjectCopy.openProject,
                action: { openProject() })
            MacProjectColumnHeaderIconButton(
                systemImage: "xmark",
                font: .orbitMeta.weight(.semibold),
                label: "Hide project sessions",
                action: onClose)
                .padding(.trailing, -6)
        }
        .frame(minHeight: 40)
        .padding(.horizontal, OrbitTokens.Space.paneGutter)
        .padding(.top, macSidebarCollapsed ? 38 : 30)
        .padding(.bottom, 4)
        .background(OrbitTokens.Palette.bgBase)
    }
    #endif

    /// The Landings row: the merged line's head — one circle with the most urgent landing's mark, the
    /// title, how long it has waited (or since the last one settled), and the day's counts under them,
    /// two lines at most. The whole row opens the project's Landings window, at its bottom.
    private func landingsRow(_ summary: LandingsRowSummary) -> some View {
        Button {
            PlatformHaptics.tap()
            if rowNavigation == .push {
                go { app.push(.landings(projectID: address.projectID)) }
            } else {
                showsLandings = true
            }
        } label: {
            #if os(macOS)
            HStack(alignment: .top, spacing: 10) {
                landingsMark(summary.mark)
                    .frame(width: 28, height: 28)
                    .background(landingsInk(summary.mark).opacity(0.14), in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 8) {
                        Text(SessionLandingsCopy.title)
                            .font(.orbitListTitle.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .lineLimit(1)
                        Spacer(minLength: 8)
                        if !summary.time.isEmpty {
                            Text(summary.time)
                                .font(.orbitMeta)
                                .foregroundStyle(OrbitTokens.Palette.text4)
                        }
                    }
                    Text(summary.line)
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .lineLimit(2)
                }
            }
            .padding(.horizontal, OrbitTokens.Space.listRowH)
            .padding(.vertical, 8)
            .contentShape(Rectangle())
            #else
            HStack(alignment: .top, spacing: 11) {
                landingsMark(summary.mark)
                    .frame(width: 30, height: 30)
                    .background(landingsInk(summary.mark).opacity(0.14), in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 8) {
                        Text(SessionLandingsCopy.title).fontWeight(.semibold).lineLimit(1)
                        Spacer(minLength: 8)
                        if !summary.time.isEmpty {
                            Text(summary.time)
                                .font(.orbitListSubtitle)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Text(summary.line)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            .contentShape(Rectangle())
            #endif
        }
        .buttonStyle(.plain)
        #if os(macOS)
        .padding(.horizontal, OrbitTokens.Space.paneGutter)
        .orbitListRow(selected: false)
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
        #endif
        .accessibilityIdentifier("landings-row")
    }

    /// ✕ something waits for a decision, the blue ring something is in flight, ✓ all settled.
    @ViewBuilder private func landingsMark(_ mark: LandingsRowMark) -> some View {
        switch mark {
        case .fail:
            Text("✕").font(.orbitGlyph.weight(.semibold)).foregroundStyle(.red)
        case .ok:
            Text("✓").font(.orbitGlyph.weight(.semibold)).foregroundStyle(.green)
        case .running:
            Image(systemName: "arrow.triangle.2.circlepath")
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(Color.accentColor)
        }
    }

    private func landingsInk(_ mark: LandingsRowMark) -> Color {
        switch mark {
        case .fail: return .red
        case .ok: return .green
        case .running: return .accentColor
        }
    }

    @ViewBuilder private func sessionRow(_ session: Session) -> some View {
        let scope: SessionView = session.effectiveLifecycleState == .completed ? .completed : .open
        // A column shell's selection opens the member; a pushed page's own press does.
        let open: (() -> Void)? = rowNavigation == .push ? { openMember(session) } : nil
        SessionRow(session: session, navigation: rowNavigation, scope: scope,
                   onTag: { taggingSession = session },
                   onShare: { sharingSession = session }, onMove: moveAction(session),
                   onOpen: open)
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
    /// Opens the jobs in flight from that line; nil from a server that does not list them.
    let onLanding: (() -> Void)?
    /// The round's landing session (§2.9 LS6): the whole merge row opens it (方案 A), and the
    /// CONFIRMED card's foot names it. Nil when the round recorded none — main's press then stays.
    let roundLanding: String?
    /// The merge job's own id, for the timed-out card's Abandon (J-T10).
    let mergeJobID: String?
    /// Where the timed-out runner stopped, in the job list's own sentence.
    let mergeJobDetail: String?
    /// The merge job's kind, which decides whether a timed-out check may be re-run.
    let mergeJobKind: String?
    /// Every job the round stands for, for the checking card's `+N job queued · All jobs ›`.
    let jobCount: Int
    /// One Abandon, through the page's own door; throws what the server answered.
    let abandon: (String) async throws -> Void
    /// One Re-run the check, through the page's own door.
    let rerunCheck: (String) async throws -> Void
    let onDetails: (String) -> Void
    /// Opens the coordinator, for a blocked candidate; nil when the page has no coordinator row.
    let onCoordinator: (() -> Void)?
    @State private var acting = false
    @State private var actionError: String?
    @Environment(\.openURL) private var openURL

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
        VStack(alignment: .leading, spacing: 8) {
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
                    if let line = PromotionCards.onPassLine(merge.current) {
                        Text(line).font(.orbitMeta).foregroundStyle(.secondary)
                    }
                    queuedFoot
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
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(timedOut ? Color.orange.opacity(0.08)
                    : shape == .checking ? Color.secondary.opacity(0.1) : tint.opacity(0.08),
                    in: RoundedRectangle(cornerRadius: 14))
        .overlay {
            if timedOut || shape != .checking {
                RoundedRectangle(cornerRadius: 14).strokeBorder(tint.opacity(0.3), lineWidth: 1)
            }
        }
        .padding(.vertical, 4)
    }

    /// The merge job's live row — the merged line's own anatomy, so the check and the merge it
    /// becomes are one shape (owner decision 2026-10-11, board docs/mocks/project-merge-check-row).
    /// Since 2026-10-19 (方案 A) the whole row opens THIS ROUND's landing session; a server that
    /// names none keeps main's press, the jobs list.
    @ViewBuilder private func landingRow(_ line: ProjectPage.LandingLine) -> some View {
        // A stop that has been asked for and not yet answered is the head's own clause (§3.3
        // M-T10), before any of the card's other lines.
        let shape = merge.current?.cancelRequested == true
            ? ProjectPage.LandingHead(right: line.head.right, isClock: line.head.isClock,
                                      detail: "\(line.head.detail) · \(PromotionCards.stopRequestedClause)")
            : line.head
        let head = ProjectLandingHead(title: line.word, head: shape, running: line.running,
                                      timedOut: line.timedOut)
        if let roundLanding, let url = URL(string: "orbit-session:\(PublicID.toPublic(roundLanding))") {
            Button { openURL(url) } label: { head.contentShape(Rectangle()) }
                .buttonStyle(.plain)
        } else if let onLanding {
            Button(action: onLanding) { head.contentShape(Rectangle()) }
                .buttonStyle(.plain)
        } else {
            head
        }
    }

    /// The other jobs the round stands for, kept out of sight by the card: their way in here, the
    /// same line the checking and merging cards use — `+N job queued · All jobs ›` (方案 A).
    @ViewBuilder private var queuedFoot: some View {
        if jobCount > 1, onLanding != nil {
            HStack(spacing: 8) {
                if let more = LandingPageCopy.moreJobsQueued(jobCount) {
                    Text(more).font(.orbitMeta).foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Button(action: onLanding!) {
                    HStack(spacing: 2) {
                        Text(LandingPageCopy.allJobs)
                        Image(systemName: "chevron.right")
                    }
                }
                .font(.orbitMeta.weight(.semibold))
                .buttonStyle(.plain)
                .foregroundStyle(Color.accentColor)
            }
        }
    }

    /// The two doors a TIMED-OUT round offers (board v4 04 c5, c6): a check can be run again (the
    /// candidate re-check door, J-T9 through revision 16), while a merge that stopped at the push
    /// has no retry, only the end (J-T10). Both are the owner's; neither is drawn on a live card.
    @ViewBuilder private var timedOutDoors: some View {
        HStack(spacing: 8) {
            if mergeJobKind == "CHECK_PROMOTION", let view = merge.current {
                Button { act { await run(LandingPageCopy.rerunFailed) { try await rerunCheck(view.promotionId) } } } label: {
                    Text(LandingPageCopy.rerunTheCheck)
                }
                .font(.orbitLabel.weight(.semibold))
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(acting)
            }
            Spacer(minLength: 8)
            if let mergeJobID {
                Button(role: .destructive) {
                    act { await run(LandingPageCopy.abandonFailed) { try await abandon(mergeJobID) } }
                } label: { Text(LandingPageCopy.abandon) }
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

    /// The CONFIRMED card's foot names the round's landing beside Cancel (方案 A).
    @ViewBuilder private var openLandingFoot: some View {
        if let roundLanding {
            LandingEntryLink(entry: LandingPageCopy.landingEntry(roundLanding))
        } else {
            LandingEntryLink(entry: .noPage)
        }
    }

    private func header(_ title: String, symbol: String, badge: String? = nil) -> some View {
        HStack(spacing: 8) {
            Image(systemName: symbol)
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(tint)
                .frame(width: 26, height: 26)
                .background(tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 7))
            Text(title).font(.headline).foregroundStyle(shape == .asking ? Color.primary : tint)
                .lineLimit(2)
            Spacer(minLength: 6)
            if let badge {
                Text(badge)
                    .font(.caption2.weight(.semibold)).foregroundStyle(.white)
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .background(Color.orange, in: Capsule())
            }
        }
    }

    /// A: what would land, the proof it was checked, and the two presses — the full review is a
    /// tap away for anyone who wants every row before pressing.
    @ViewBuilder private func asking(_ view: ProjectPromotionView) -> some View {
        header(PromotionCards.pageTitle(view), symbol: "arrow.triangle.merge", badge: PromotionCards.needsYouBadge)
        Text(PromotionCards.branchLine(view))
            .font(.orbitMeta).foregroundStyle(.secondary)
            .lineLimit(1).truncationMode(.middle)
        Divider()
        Text(PromotionCards.pageCounts(view)).font(.orbitLabel.weight(.semibold))
        let tasks = PromotionCards.taskTitles(view)
        ForEach(Array(tasks.shown.enumerated()), id: \.offset) { _, title in
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("•").foregroundStyle(.secondary)
                Text(title).lineLimit(1)
            }
            .font(.orbitLabel)
        }
        if let more = PromotionCards.moreTasks(tasks.more) {
            Text(more).font(.orbitMeta).foregroundStyle(.secondary)
        }
        Text("\(PromotionCards.previewChecks(view)) · \(PromotionCards.upstreamLine(view))")
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(!view.checks.isEmpty && view.checks.allSatisfy(\.passed) && view.conflicts.isEmpty
                             ? Color.green : Color.primary)
        if let met = merge.criteriaMet, let line = PromotionCards.criteriaLine(met: met.met, of: met.total) {
            Text(line).font(.orbitMeta).foregroundStyle(.secondary)
        }
        if let askReason {
            VStack(alignment: .leading, spacing: 4) {
                Text(askReason)
                    .font(.orbitMeta).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button(PromotionCards.letAgentPushInstead, action: onLetAgentPush)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
                    .buttonStyle(.plain)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
        }
        HStack(spacing: 8) {
            Button { act { await merge.confirmMergeToMain(view) } } label: {
                Text(PromotionCards.mergeTo(RunSettings.mainBranchName(view.upstreamRef)))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(acting || !PromotionCards.confirmable(view))
            Button { act { await merge.declineMergeToMain(view) } } label: {
                Text(PromotionCards.notNow)
            }
            .buttonStyle(.bordered)
            .disabled(acting)
        }
        .padding(.top, 2)
        footer(left: PromotionCards.askedLine(view, now: now), view: view)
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
               ? (tooLate ? PromotionCards.tooLateToCancel : PromotionCards.cancellingTheMerge)
               : PromotionCards.pageTitle(view),
               symbol: "arrow.triangle.merge")
        Text(cancelling && !tooLate
             ? PromotionCards.cancelStopsSoon
             : PromotionCards.mergingStatusLine(view))
            .font(.orbitLabel)
        if let landing { landingRow(landing) }
        if timedOut {
            if let mergeJobDetail {
                Text(mergeJobDetail).font(.orbitMeta).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            timedOutDoors
        } else {
            Text(cancelling ? PromotionCards.cancelMayStillMerge : PromotionCards.pageNothingToDo)
                .font(.orbitMeta).foregroundStyle(.secondary)
            if !cancelling { queuedFoot }
            HStack(spacing: 8) {
                // The round's landing, beside Cancel (方案 A): the CONFIRMED card's foot names it,
                // and a server that names none says so in grey.
                openLandingFoot
                Spacer(minLength: 8)
                if cancelling {
                    Text(PromotionCards.cancelRequestedLabel)
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(.secondary)
                } else {
                    Button { act { await merge.cancelMergeToMain(view) } } label: {
                        Text(PromotionCards.cancel)
                    }
                    .buttonStyle(.bordered)
                    .disabled(acting || view.execution?.phase == "PUSH")
                }
            }
        }
    }

    /// D: why it cannot merge, and who has it — the coordinator, until the clock hands it over. Once
    /// the project's items have been read and none holds it, nobody does, and there is no press to
    /// draw (`PromotionCards.holder`).
    @ViewBuilder private func blocked(_ view: ProjectPromotionView) -> some View {
        let holder = PromotionCards.holder(of: view.promotionId, in: merge.openItems)
        header(PromotionCards.pageTitle(view), symbol: "exclamationmark.triangle.fill")
        Text(PromotionCards.blockedLine(view)).font(.orbitLabel)
        // Who is in front of it, when the project's own line is busy: the landing holding this
        // branch, and what is holding that one. Absent when the line is doing nothing here.
        if let inFront = blockedBy {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text("\(PromotionCards.blockedByLabel): ").foregroundStyle(.secondary)
                Text(inFront)
            }
            .font(.orbitMeta)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        if let resolving = PromotionCards.resolvingLine(holder, now: now) {
            HStack(spacing: 6) {
                if PromotionCards.resolvingSpins(holder) { ProgressView().controlSize(.mini) }
                Text(resolving)
            }
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(PromotionCards.resolvingIsYours(holder) ? Color.orange : Color.secondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 7)
            .background(Color.secondary.opacity(0.12), in: Capsule())
        }
        HStack {
            // The whole card, as the web strip's blocked card opens it: every row, and why.
            Button { onDetails(view.promotionId) } label: {
                HStack(spacing: 2) {
                    Text(PromotionCards.details)
                    Image(systemName: "chevron.right")
                }
            }
            .buttonStyle(.borderless)
            Spacer()
            if let onCoordinator {
                Button(action: onCoordinator) {
                    HStack(spacing: 2) {
                        Text(PromotionCards.openCoordinator)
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
                HStack(spacing: 2) {
                    Text(PromotionCards.details)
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
    @Environment(\.dismiss) private var dismiss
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
            let draft = edited ?? StartSettingsDraft(request.settings)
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
                escalationSeconds: document.integration?.escalationSeconds
                    ?? StartProject.defaultEscalationSeconds,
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
            .onAppear { if held == nil { held = row } }
        } else if store.document != nil, store.confirmation != nil, store.openItems != nil {
            // The request stopped standing before this sheet could draw it: said, not drawn blank.
            Text(StartProject.requestGone)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).padding()
        } else if store.confirmationUnread {
            Text(AcceptanceConfirmations.staleExplanation(nil) ?? "")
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
            .padding(.horizontal, OrbitTokens.Space.paneGutter)
            .listRowInsets(EdgeInsets())
        #else
        self
        #endif
    }
}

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
                .frame(width: 28, height: 28)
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
