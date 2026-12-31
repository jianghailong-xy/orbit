import SwiftUI
import OrbitKit

/// Projects: the index (`ProjectsListView`) and one project's page (`ProjectDetailView`), drawn
/// from the same reads as the web's `/projects` and `/projects/:id`. Which lane a project sits in,
/// the order inside it, and every chip and sentence come from OrbitKit (`ProjectAttention`,
/// `ProjectPage`), which ports the web's rules and holds their words to the web sources.

// MARK: - Palette

/// One colour per work lane, and a shape beside every colour: the lanes are told apart without
/// reading hue (Orbit's status colours do not separate under colour-vision deficiency).
enum ProjectPalette {
    static let running = Color.accentColor
    static let ready = Color.orange
    static let waiting = Color.gray
    static let done = Color.green
    static let failed = Color.red
    static let cancelled = Color.secondary.opacity(0.5)
    /// A warning chip's words: the effect mock's amber ink (#B35A00) on light, where system orange
    /// on its own 14% wash reads at about 2:1; system orange on dark, where the ink would sink.
    static let warningInk = Color(light: Color(red: 0.702, green: 0.353, blue: 0), dark: .orange)

    static func color(_ glyph: ProjectPage.Glyph) -> Color {
        switch glyph {
        case .disc, .spinner, .hourglass: return running
        case .triangle: return ready
        case .square: return waiting
        case .check, .branch: return done
        case .cross: return failed
        case .slash: return cancelled
        }
    }

    static func tone(_ tone: ProjectPage.TagTone) -> Color {
        switch tone {
        case .neutral: return .secondary
        case .brand, .verification: return .accentColor
        case .warning: return .orange
        case .danger: return .red
        case .success: return .green
        }
    }
}

/// A lane's shape, drawn small beside its count.
struct ProjectGlyphMark: View {
    let glyph: ProjectPage.Glyph
    var size: CGFloat = 8
    var tint: Color? = nil

    var body: some View {
        let color = tint ?? ProjectPalette.color(glyph)
        Group {
            switch glyph {
            case .disc:
                Circle().fill(color)
            case .triangle:
                ProjectTriangle().fill(color)
            case .square:
                RoundedRectangle(cornerRadius: 1.5).stroke(color, lineWidth: 1.5)
            case .check:
                Image(systemName: "checkmark").resizable().scaledToFit().foregroundStyle(color)
                    .fontWeight(.bold)
            case .cross:
                Image(systemName: "xmark").resizable().scaledToFit().foregroundStyle(color)
                    .fontWeight(.bold)
            case .slash:
                Image(systemName: "line.diagonal").resizable().scaledToFit().foregroundStyle(color)
            case .hourglass:
                Image(systemName: "hourglass").resizable().scaledToFit().foregroundStyle(color)
            case .spinner:
                Image(systemName: "arrow.triangle.2.circlepath")
                    .resizable()
                    .scaledToFit()
                    .frame(width: size, height: size)
                    .foregroundStyle(color)
            case .branch:
                Image(systemName: "arrow.triangle.branch").resizable().scaledToFit().foregroundStyle(color)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

private struct ProjectTriangle: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        #if os(iOS)
        path.move(to: CGPoint(x: rect.midX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        #else
        // The web's Ready mark points along: a play triangle.
        path.move(to: CGPoint(x: rect.minX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        #endif
        path.closeSubpath()
        return path
    }
}

/// A stacked bar of lanes, each segment as long as its share.
struct ProjectMeter: View {
    let segments: [(value: Int, color: Color)]
    var height: CGFloat = 5

    var body: some View {
        // Only the lanes that have work are drawn, so only the gaps between them come off the width:
        // counting every lane's gap left the bar short of its track by a gap per empty lane.
        let drawn = segments.filter { $0.value > 0 }
        let total = max(1, drawn.reduce(0) { $0 + $1.value })
        let gaps = CGFloat(max(0, drawn.count - 1)) * 1.5
        GeometryReader { geo in
            HStack(spacing: 1.5) {
                ForEach(Array(drawn.enumerated()), id: \.offset) { _, segment in
                    segment.color
                        .frame(width: max(2, (geo.size.width - gaps) * CGFloat(segment.value) / CGFloat(total)))
                }
            }
        }
        .frame(height: height)
        .background(Color.secondary.opacity(0.12))
        .clipShape(Capsule())
        .accessibilityHidden(true)
    }
}

// MARK: - The index

/// The projects index: the web's lanes — Needs attention, Running, Ready, Waiting, Needs
/// definition, Completed (folded) — each in its own order, searchable by title and goal.
struct ProjectsListView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    /// How rows navigate: the three-column shells select, the compact stack pushes.
    var rowNavigation: SessionRowNavigation = .selection
    @State private var query = ""
    @State private var showsCompleted = false
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var hSize
    /// The Projects section's two views: the Brief (the default) and All projects (contract §13).
    private enum Tab: Hashable { case brief, all }
    @State private var tab = Tab.brief
    /// The Brief's rest line pressed: All projects shows only that kind of project.
    @State private var restFilter: BriefRestFilter?
    #endif

    var body: some View {
        #if os(macOS)
        // The web's `/projects` page, over the whole panel: an open project takes the panel instead (`MacPagePanel`).
        if let store = model.projects {
            MacProjectsPage(store: store)
        } else {
            ProgressView()
        }
        #else
        index
        #endif
    }

    #if os(iOS)
    @ViewBuilder private var index: some View {
        @Bindable var model = model
        if let store = model.projects {
            // Waits and "no activity" are relative to now: redraw between fetches.
            TimelineView(.periodic(from: .now, by: 60)) { context in
                if tab == .brief {
                    ScrollView {
                        if store.loadState.hasLoaded {
                            ProjectsBriefView(store: store, now: context.date, compact: hSize == .compact,
                                              rowNavigation: rowNavigation) { filter in
                                restFilter = filter
                                tab = .all
                            }
                            .padding(.horizontal, 16)
                            .padding(.vertical, 12)
                        }
                    }
                    .refreshable { await store.load() }
                    .softTopEdgeEffect()
                } else {
                    let groups = ProjectAttention.sections(filtered(store.listed, now: context.date),
                                                           now: context.date)
                        .filter { !$0.projects.isEmpty }
                    List(selection: rowNavigation == .selection ? $model.selectedProjectID : nil) {
                        ForEach(groups) { group in
                            ProjectGroupSection(group: group, showsCompleted: $showsCompleted,
                                                query: query, now: context.date, rowNavigation: rowNavigation)
                        }
                    }
                    .orbitRevealSurface()
                    .orbitListSelectionByRows()
                    // Plain, like the sessions list: light section headers over full-width rows, not
                    // boxed inset-grouped cards.
                    .listStyle(.plain)
                    .softTopEdgeEffect()
                }
            }
            .environment(\.workScope, store.workScope)
            .topInsetClearOfRefresh {
                if model.accounts.team != nil {
                    ProjectScopeBar(store: store).padding(.horizontal, 16).padding(.vertical, 6).background(.bar)
                }
            }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { PageAccountChip() } }
            .safeAreaInset(edge: .top, spacing: 0) { tabs(store) }
            // The sessions list's arrangement too: the field held under an inline title, where the
            // system lays it out, rather than floating at the bottom of the phone.
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: l10n.t(OrbitL10n.Projects.projectSearchLabel))
            .overlay {
                if tab == .all || !store.loadState.hasLoaded {
                    ProjectsPlaceholder(store: store,
                                        noMatch: !query.isEmpty && filtered(store.listed, now: Date()).isEmpty)
                }
            }
            .navigationTitle(l10n.t(OrbitL10n.Common.navProjects))
            .navigationBarTitleDisplayMode(.inline)
            .task { await store.load() }
            // A search is over every project: it reads All projects.
            .onChange(of: query) { if !query.isEmpty { tab = .all } }
        } else {
            ProgressView()
        }
    }

    /// Brief / All projects <n>, under the title; and, while All projects is filtered from the
    /// Brief's rest line, that filter with the way to drop it.
    private func tabs(_ store: ProjectsModel) -> some View {
        let open = store.projects.filter { $0.status == .open }.count
        return VStack(alignment: .leading, spacing: 8) {
            Picker(l10n.t(OrbitL10n.Projects.briefViewSwitchLabel), selection: Binding(get: { tab }, set: { tab = $0; if $0 == .brief { restFilter = nil } })) {
                Text(l10n.t(OrbitL10n.Projects.briefTab)).tag(Tab.brief)
                Text("\(l10n.t(OrbitL10n.Projects.briefAllProjectsTab)) \(open.formatted())").tag(Tab.all)
            }
            .pickerStyle(.segmented)
            if tab == .all, let restFilter {
                Button { self.restFilter = nil } label: {
                    HStack(spacing: 6) {
                        Text(l10n.t(restFilter == .movedToday ? OrbitL10n.Projects.briefRestMovedChip : OrbitL10n.Projects.briefRestQuietChip))
                        Image(systemName: "xmark")
                    }
                    .font(.orbitLabel.weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Color.accentColor.opacity(0.12), in: Capsule())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(l10n.t(restFilter == .movedToday ? OrbitL10n.Projects.briefRestMovedClearLabel
                                                                     : OrbitL10n.Projects.briefRestQuietClearLabel))
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private func filtered(_ projects: [ProjectSummary], now: Date) -> [ProjectSummary] {
        var projects = projects
        if let restFilter, let store = model.projects {
            let ids = BriefRestLogic.projectIDs(store.briefInput(now: now, language: nil), restFilter)
            projects = projects.filter { ids.contains($0.id) }
        }
        let needle = query.trimmingCharacters(in: .whitespaces)
        guard !needle.isEmpty else { return projects }
        return projects.filter {
            $0.title.localizedCaseInsensitiveContains(needle)
                || ($0.goal ?? "").localizedCaseInsensitiveContains(needle)
        }
    }
    #endif
}

/// Mine | Team over the projects, each with its open ones counted.
struct ProjectScopeBar: View {
    let store: ProjectsModel

    var body: some View {
        WorkScopeBar(scope: store.workScope, mine: open(store.projects), team: open(store.teamProjects)) { store.workScope = $0 }
    }

    private func open(_ projects: [ProjectSummary]) -> Int { projects.filter { $0.status == .open }.count }
}

/// One lane of the projects index: its header and, unless crowded shut, its projects. A child view
/// so the index's ForEach draws one lane per row and no second ForEach sits under it.
private struct ProjectGroupSection: View {
    let group: ProjectAttentionGroup
    @Binding var showsCompleted: Bool
    let query: String
    let now: Date
    let rowNavigation: SessionRowNavigation
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    var body: some View {
        Section {
            if !group.section.defaultCollapsed || showsCompleted || !query.isEmpty {
                ForEach(group.projects) { project in
                    row(project)
                }
            }
        } header: {
            header
        }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            // `Color`s rather than the hierarchical styles, for the same reason as the rows below.
            Text(group.section.title)
                .font(.orbitSubtext.weight(.bold))
                .foregroundStyle(Color.primary)
            Text("\(group.projects.count)")
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(Color.secondary)
            Spacer(minLength: 0)
            if group.section.defaultCollapsed, query.isEmpty {
                Button(l10n.t(showsCompleted ? OrbitL10n.Projects.projectNativeLaneHide
                                             : OrbitL10n.Projects.projectNativeLaneShow)) { showsCompleted.toggle() }
                    .font(.orbitSubtext)
                    .buttonStyle(.borderless)
            }
        }
        .textCase(nil)
    }

    @ViewBuilder private func row(_ project: ProjectSummary) -> some View {
        let row = ProjectRow(project: project, now: now)
        switch rowNavigation {
        case .selection:
            row.tag(project.id)
        case .push:
            // A `Button`, not a `NavigationLink(value:)` — see `AppModel.push`. `Color.primary`, not
            // the hierarchical `.primary`: inside a button that resolves against the button's tint,
            // which drew every title in the accent colour (and its grey words at half of it) on a
            // phone.
            Button { model.push(.projectDetail(projectID: project.id)) } label: {
                row.foregroundStyle(Color.primary)
            }
        }
    }
}

/// One project on the index: title and last activity; the chip that says who has to act; the
/// lanes as a meter with their counts; and the line its work lands on.
struct ProjectRow: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    let project: ProjectSummary
    let now: Date

    var body: some View {
        TeamRow(standing: project.standing) { row }
    }

    private var row: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(project.title)
                    .lineLimit(1)
                    .foregroundStyle(project.status == .open ? .primary : .secondary)
                Spacer(minLength: 4)
                if let at = project.lastActivityAt, let elapsed = RelativeTime.elapsed(at, now: now) {
                    Text(elapsed).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            TeamRowLine(standing: project.standing)
            // A done project says who recorded it — the owner, with the gaps they accepted, or Orbit
            // (web's `doneProvenance` on the list).
            if let provenance = project.doneProvenance(reader: app?.teamReader, l10n: l10n) {
                Text(provenance)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            if let chip = ProjectAttention.chip(of: project, now: now, l10n: l10n) {
                let warning = chip.tone == .warning
                Text(chip.text)
                    .font(.orbitLabel.weight(.semibold))
                    .lineLimit(1)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .foregroundStyle(warning ? ProjectPalette.warningInk : Color.accentColor)
                    .background((warning ? Color.orange : Color.accentColor).opacity(warning ? 0.14 : 0.12),
                                in: RoundedRectangle(cornerRadius: 7))
            }
            HStack(spacing: 10) {
                ProjectMeter(segments: meterSegments).frame(maxWidth: 110)
                counts
                Spacer(minLength: 0)
                if let line = ProjectAttention.integrationChip(of: project) {
                    Label(line.text, systemImage: line.isBranch ? "arrow.triangle.branch" : "arrow.down.to.line")
                        .labelStyle(.titleAndIcon)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            .padding(.top, 2)
        }
        .padding(.vertical, 3)
    }

    private var meterSegments: [(value: Int, color: Color)] {
        let b = project.buckets
        return [(value: b.running, color: ProjectPalette.running),
                (value: b.ready, color: ProjectPalette.ready),
                (value: b.blocked + b.awaitingVerification, color: ProjectPalette.waiting),
                (value: ProjectAttention.failedTaskCount(project), color: ProjectPalette.failed),
                (value: b.done, color: ProjectPalette.done),
                (value: b.cancelled, color: ProjectPalette.cancelled)]
    }

    private var counts: some View {
        let b = project.buckets
        let lanes: [(ProjectPage.Glyph, Int)] = [
            (.disc, b.running), (.triangle, b.ready), (.square, b.blocked + b.awaitingVerification),
            (.cross, ProjectAttention.failedTaskCount(project)), (.check, b.done),
        ]
        return HStack(spacing: 8) {
            ForEach(Array(lanes.enumerated()), id: \.offset) { _, lane in
                if lane.1 > 0 {
                    HStack(spacing: 3) {
                        ProjectGlyphMark(glyph: lane.0, size: 8)
                        Text(lane.1.formatted()).monospacedDigit()
                    }
                }
            }
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
        .lineLimit(1)
    }
}

/// What stands where the rows would be. Only a fetch that succeeded may say there are none.
private struct ProjectsPlaceholder: View {
    @Environment(AppModel.self) private var model
    let store: ProjectsModel
    /// A search is on and matched nothing.
    let noMatch: Bool
    @Environment(\.l10n) private var l10n

    var body: some View {
        switch LoadFailureLogic.presentation(store.loadState, isEmpty: store.listed.isEmpty) {
        case .loading:
            ProgressView()
        case .failed:
            ContentUnavailableView {
                Label(l10n.t(OrbitL10n.Projects.projectNativeListLoadFailed), systemImage: "square.grid.2x2")
            } description: {
                Text(l10n.t(OrbitL10n.Projects.projectNativeListLoadFailedDetail))
            } actions: {
                Button(l10n.t(OrbitL10n.Common.retry)) { Task { await store.load() } }
            }
        case .empty:
            ContentUnavailableView(model.accounts.nothingShared("project", in: store.workScope) ?? l10n.t(OrbitL10n.Projects.projectNativeNoProjects), systemImage: "square.grid.2x2",
                                   description: Text(l10n.t(OrbitL10n.Projects.projectNativeNoProjectsDetail)))
        case .content:
            if noMatch {
                ContentUnavailableView.search
            }
        }
    }
}

// MARK: - One project

/// The Projects section's detail: the page for whichever project is on top of the section's stack —
/// or, over it, the task one of its rows opened (the pair the phone pushes), with the way back to it.
struct ProjectDetailPane: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    var body: some View {
        if let taskID = model.nav.taskDetailOnTop, model.nav.projectBeneathTask != nil {
            TaskDetailPage(taskID: taskID)
                .id(taskID)
                .toolbar {
                    ToolbarItem(placement: .navigation) {
                        Button { model.nav.pop() } label: {
                            Label(l10n.t(OrbitL10n.Projects.projectNativeBackToProject), systemImage: "chevron.backward")
                        }
                    }
                }
        } else if let id = model.selectedProjectID {
            ProjectDetailView(projectID: id).id(id)
        } else {
            ContentUnavailableView(l10n.t(OrbitL10n.Common.navProjects), systemImage: "square.grid.2x2",
                                   description: Text(l10n.t(OrbitL10n.Projects.projectNativeSelectProject)))
        }
    }
}

/// One project's progress and plan. Open items live behind the toolbar, with a reminder on the
/// page only when something needs the reader.
struct ProjectDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var hSize
    #else
    #endif
    let projectID: String

    @State private var notice: String?
    @State private var confirmingStatus: ProjectStatus?
    @State private var confirmingDelete = false
    @State private var confirmingReplace = false
    #if os(iOS)
    @State private var showingCoordinatorMenu = false
    #endif
    /// Change workspace's pick, while its confirmation is up: the row, and the `move-targets` answer
    /// it was read from (nil when there is no conversation to bring).
    @State private var changingTo: CoordinatorChangePick?
    /// Move conversation's step while it runs (an End first can take a while).
    @State private var changeMoving = false
    /// Delivery's press to the agent's way while a merge into main is live: asked first, then
    /// written (owner decision 2026-11-10). Nil while nothing is being asked.
    @State private var confirmingAgentPush: ProjectIntegrationView?
    @State private var goalExpanded = false
    @State private var instructionsExpanded = false
    @State private var criteriaExpanded = false
    /// Settings › Translation: the criteria list flipped back to the words they were written in.
    @State private var criteriaShowOriginal = false
    /// Criteria whose "How it's checked" is open.
    @State private var openMethods: Set<String> = []
    /// Folds of the task graph the reader opened.
    @State private var expandedFolds: Set<String> = []
    @State private var blockerToResolve: ProjectBlocker?
    @State private var resolveReason = ""
    @State private var listToResume: ProjectReadyToRun.Item?
    /// The page's own header carries the whole title; the bar takes it once that header scrolls
    /// away, so one title is never drawn twice.
    @State private var headerOnScreen = true
    /// The Share panel, and whether the project has a public link open — what the menu's Share…
    /// says under itself. Read when the page opens; the panel hands back every change made in it.
    @State private var sharing = false
    @State private var shareRead: ShareLinkRead?
    /// The page's open items, the owner's own start card, or the merge check's editor.
    @State private var pageSheet: ProjectPageSheet?
    /// A criterion's Confirm sheet, opened from its row.
    @State private var confirmingCriterion: ConfirmCriterionSubject?
    /// Stale rows whose What changed is open.
    @State private var comparing: Set<String> = []
    /// The server's notice when it held a change of mode for a decision, by criterion.
    @State private var modeNotices: [String: String] = [:]
    /// The crossing whose second press is showing, and the answer it would give. One at a time:
    /// opening another question closes this one.
    @State private var crossingAsk: ProjectCrossingAsk?
    /// The door's refusal of that answer, on the row it was given on.
    @State private var crossingRefusal: ProjectCrossingRefusal?

    /// A phone's width: four criteria before "View all" — the web's narrow page.
    private var compact: Bool {
        #if os(iOS)
        return hSize == .compact
        #else
        return false
        #endif
    }

    var body: some View {
        if let store = model.projects?.detail(projectID) {
            content(store)
        } else {
            ProgressView()
        }
    }

    @ViewBuilder
    private func content(_ store: ProjectDetailModel) -> some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            Group {
                if store.missing {
                    ContentUnavailableView(l10n.t(OrbitL10n.Projects.projectNativeGone), systemImage: "square.grid.2x2",
                                           description: Text(l10n.t(OrbitL10n.Projects.projectNativeGoneDetail)))
                } else if let document = store.document {
                    page(store, document, now: context.date)
                } else if store.loadState.lastLoadFailed {
                    ContentUnavailableView {
                        Label(l10n.t(OrbitL10n.Projects.projectNativeLoadFailed), systemImage: "exclamationmark.triangle")
                    } actions: {
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await store.load() } }
                    }
                } else {
                    ProgressView().controlSize(.large).frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        #if os(iOS)
        // The session page's bar: nothing while the page's own header shows the title, then the
        // title over a status line, centred, once it has scrolled away.
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        #else
        .navigationTitle(headerOnScreen && store.document != nil
                         ? "" : (store.document?.title ?? model.projects?.project(projectID)?.title
                                 ?? l10n.t(OrbitL10n.Common.project)))
        #endif
        #if os(iOS)
        .toolbar {
            if !headerOnScreen, let document = store.document {
                ToolbarItem(placement: .principal) { ProjectNavTitle(document: document) }
            }
            if let document = store.document {
                ToolbarItem(placement: .primaryAction) { openItemsEntry(store, document) }
                ToolbarItem(placement: .primaryAction) { menu(store, document) }
            }
        }
        #endif
        .task {
            store.isVisible = true
            await store.load()
            shareRead = await readShareLink()
        }
        .onDisappear { store.isVisible = false }
        .sheet(isPresented: $sharing) {
            if let baseURL = model.baseURL {
                ShareSheet(kind: .project, rootID: projectID, baseURL: baseURL, tokenStore: model.tokenStore) {
                    shareRead = $0
                }
            }
        }
        .refreshable { await store.load() }
        .alert(l10n.t(OrbitL10n.Projects.projectNativeNoticeTitle), isPresented: Binding(get: { notice != nil },
                                                          set: { if !$0 { notice = nil } })) {
            Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { notice = nil }
        } message: {
            Text(notice ?? "")
        }
    }

    // MARK: page

    private func page(_ store: ProjectDetailModel, _ document: ProjectDocument, now: Date) -> some View {
        ScrollViewReader { proxy in
            pageScroll(store, document, now: now, proxy: proxy)
            .onAppear { landOnBriefAnchor(store, proxy) }
            .onChange(of: store.openItems) { landOnBriefAnchor(store, proxy) }
            .onChange(of: store.refreshing) { landOnBriefAnchor(store, proxy) }
            .sheet(item: $pageSheet) { sheet in
                switch sheet {
                case .openItems:
                    openItemsSheet(store)
                case .start:
                    // The card's "View tasks ›": the page's own task list, under the card.
                    OwnerStartProjectSheet(store: store) {
                        pageSheet = nil
                        let anchor = ProjectDetailView.tasksAnchor(ProjectPage.taskGroups(store.tasks, l10n: l10n))
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                            withAnimation { proxy.scrollTo(anchor, anchor: .top) }
                        }
                    }
                case .done:
                    ProjectDoneSheet(store: store, openTask: { taskID in
                        pageSheet = nil
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { openTask(taskID) }
                    })
                case .mainBranch:
                    // Written the moment it is picked: updates ProjectLandingPolicy.upstreamRef (L6).
                    let currentTarget = store.landingPolicy.map { InlineLandingCopy.shortBranch($0.upstreamRef) }
                        ?? store.integration.flatMap(RunSettings.storedMainBranch)
                        ?? RunSettings.defaultMainBranch
                    MainBranchPicker(current: currentTarget, branches: store.integration?.branches,
                                     remembered: store.integration?.lastMainBranch?.branch) { name in
                        Task {
                            if store.landingPolicy != nil {
                                notice = await store.updateLandingPolicy(
                                    UpdateProjectLandingPolicyBody(upstreamRef: RunSettings.mainBranchRef(name)))
                            } else if let view = store.integration {
                                notice = await store.updateIntegration(RunSettings.mainBranchWrite(view, to: name))
                            }
                        }
                    }
                case .coordinatorChange:
                    CoordinatorChangeSheet(projectTitle: document.title,
                                           sessionID: CoordinatorChangeLogic.conversationID(store.coordinator),
                                           currentWorkspaceID: store.coordinator?.coordination.workspaceId
                                               ?? store.coordinator?.openability.landing?.workspaceId,
                                           currentWorkspaceName: store.coordinator?.coordination.workspaceName
                                               ?? store.coordinator?.openability.landing?.workspaceName) { row, targets in
                        pageSheet = nil
                        // The question goes up once the sheet is down: one panel at a time.
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                            changingTo = CoordinatorChangePick(row: row, targets: targets)
                        }
                    }
                }
            }
        }
        .sheet(item: $confirmingCriterion) { subject in
            ConfirmCriterionSheet(subject: subject,
                                  confirm: { id, body in await store.confirmCriterion(id, body) },
                                  upload: { data, name, mime in
                                      try await store.uploadConfirmationShot(data, filename: name, mimeType: mime)
                                  })
        }
        // Held on the list rather than beside the page's own alert: one view, one alert.
        .alert(blockerToResolve.map { ProjectPage.resolveBlockerTitle($0, l10n: l10n) } ?? "",
               isPresented: Binding(get: { blockerToResolve != nil },
                                    set: { if !$0 { blockerToResolve = nil } }),
               presenting: blockerToResolve) { blocker in
            TextField(ProjectPage.resolveBlockerQuestion(blocker, l10n: l10n), text: $resolveReason)
            Button(ProjectPage.resolveBlockerKeep(blocker, l10n: l10n), role: .cancel) { blockerToResolve = nil }
            Button(ProjectPage.resolveBlockerConfirm(blocker, l10n: l10n)) {
                let reason = String(resolveReason.trimmingCharacters(in: .whitespacesAndNewlines)
                    .prefix(ProjectPage.blockerReasonLimit))
                Task { notice = await store.resolveBlocker(blocker.id, reason: reason) }
            }
            .disabled(resolveReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } message: { blocker in
            Text(ProjectPage.resolveBlockerMessage(blocker, l10n: l10n))
        }
        // Change workspace's one question (04-change): Move conversation or Start a new one there
        // where both work, only the new start — saying why — where the conversation cannot come.
        .orbitConfirmation({ CoordinatorChangeCopy.Words(l10n).title(project: document.title, to: $0.row.name) },
                           isPresented: Binding(get: { changingTo != nil }, set: { if !$0 { changingTo = nil } }),
                           presenting: changingTo) { pick in
            if pick.row.way == .move, let targets = pick.targets {
                Button(CoordinatorChangeCopy.Words(l10n).move) { moveCoordinatorConversation(store, to: pick.row, targets: targets) }
                    .keyboardShortcut(.defaultAction)
                Button(CoordinatorChangeCopy.Words(l10n).startThere) { replaceCoordinator(store, inWorkspace: pick.row.workspaceId) }
                Button(CoordinatorChangeCopy.Words(l10n).cancel, role: .cancel) {}
            } else {
                let outgoing = OutgoingCoordinator(store.coordinator)
                Button(CoordinatorChangeCopy.Words(l10n).newAction(pick.row.name, outgoing: outgoing),
                       role: outgoing == .open ? .destructive : nil) {
                    replaceCoordinator(store, inWorkspace: pick.row.workspaceId)
                }
                Button(CoordinatorChangeCopy.Words(l10n).cancel, role: .cancel) {}
            }
        } message: { pick in
            Text(changeParagraphs(pick, store).joined(separator: "\n\n"))
        }
    }

    @ViewBuilder
    private func pageBlock(_ row: ProjectPageListRow, _ store: ProjectDetailModel, _ document: ProjectDocument,
                           now: Date, proxy: ScrollViewProxy) -> some View {
        switch row {
        case .header:
            #if os(iOS)
            Section {
                projectReopenRows(document)
                header(store, document)
                    .onAppear { headerOnScreen = true }
                    .onDisappear { headerOnScreen = false }
            }
            .listRowBackground(Color.clear)
            #else
            projectReopenRows(document)
            macHeader(store, document)
            #endif
        case .goal:            goalSection(document)
        case .overview:        overviewSection(store, document)
        case .coordinator:     coordinatorSection(store, now: now)
        case .openItems:       openItemsPageSection(store, document, now: now)
        case .blockers:        blockersSection(store, document, now: now)
        case .crossings:       crossingsSection(store)
        case .criteria:        criteriaSection(store, document)
        case .graph:           graphSection(store)
        case .runQueue:        runQueueSection(store)
        case .details:         detailsSection(store, document, proxy: proxy)
        case .integrationLine: integrationLineSection(store, document, now: now)
        case .runSettings:     runSettingsSection(store, document, now: now)
        case .instructions:    instructionsSection(document)
        case .tasks:           tasksSection(store, document)
        }
    }

    /// The page's blocks in `ProjectPageListLogic`'s order: the phone's inset list, and on the Mac the web page's
    /// column of cards.
    @ViewBuilder
    private func pageScroll(_ store: ProjectDetailModel, _ document: ProjectDocument, now: Date,
                            proxy: ScrollViewProxy) -> some View {
        #if os(iOS)
        List {
            ForEach(ProjectPageListLogic.rows) { row in
                pageBlock(row, store, document, now: now, proxy: proxy)
            }
        }
        .projectPageListStyle()
        #else
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                ForEach(ProjectPageListLogic.rows) { row in
                    pageBlock(row, store, document, now: now, proxy: proxy)
                }
            }
            // `.buttonStyle` here, not on the scroll view, so the page's sheets keep the system's buttons.
            .buttonStyle(.plain)
            .labeledContentStyle(MacTrailingValueStyle())
            .frame(maxWidth: 1040, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            .padding(.bottom, 24)
        }
        #endif
    }

    /// A Brief row's press (contract §13.5): once the page has drawn the row it names, scroll to it —
    /// or, for a done request, open "Is this project done?" over the page — and forget it.
    private func landOnBriefAnchor(_ store: ProjectDetailModel, _ proxy: ScrollViewProxy) {
        guard let pending = model.projectPageAnchor,
              PublicID.storageKey(pending.projectID) == PublicID.storageKey(projectID) else { return }
        let anchor = pending.anchor
        if anchor == ProjectsBrief.doneRequestAnchor {
            model.projectPageAnchor = nil
            pageSheet = .done
            return
        }
        // An open item's row is drawn once the open items are read; a blocker's with the document.
        guard anchor.hasPrefix("blocker-") || store.openItems != nil else { return }
        #if os(macOS)
        // The Mac's page is a plain ScrollView that keeps its offset, not its row: the overview,
        // coordinator and open-items cards the other reads draw above would push the row back out
        // of view after the scroll. Land once the page's reads have all answered.
        guard !store.refreshing else { return }
        #endif
        model.projectPageAnchor = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            withAnimation { proxy.scrollTo(anchor, anchor: .top) }
        }
    }

    /// One block of the page: a list section on the phone, a card on the Mac.
    @ViewBuilder
    private func pageSection<Content: View, Header: View>(@ViewBuilder content: () -> Content,
                                                          @ViewBuilder header: () -> Header) -> some View {
        #if os(iOS)
        Section(content: content, header: header)
        #else
        MacCard {
            header()
                .font(.orbitProjectCardTitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
            content()
        }
        #endif
    }

    @ViewBuilder
    private func pageSection<Content: View, Header: View, Footer: View>(@ViewBuilder content: () -> Content,
                                                                        @ViewBuilder header: () -> Header,
                                                                        @ViewBuilder footer: () -> Footer) -> some View {
        #if os(iOS)
        Section(content: content, header: header, footer: footer)
        #else
        MacCard {
            header()
                .font(.orbitProjectCardTitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
            content()
            footer()
                .font(.orbitLabel)
                .foregroundStyle(OrbitTokens.Palette.text3)
        }
        #endif
    }

    #if os(macOS)
    /// The web's page head (`.project-detail-identity`): `← Back`, the title at 33, then one row — the status, who
    /// recorded it done, and at its far end Share, Copy link and the ⋯ menu that holds the project's own actions.
    @ViewBuilder
    private func macHeader(_ store: ProjectDetailModel, _ document: ProjectDocument) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { model.selectedProjectID = nil } label: {
                Label(l10n.t(OrbitL10n.Common.back), systemImage: "arrow.left")
                    .labelStyle(.titleAndIcon)
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.brand)
                    .contentShape(Rectangle())
            }
            // The 44pt band centred on the 17pt Back row, 5 under the web's page top so the whole button sits under
            // the title bar's band (owner ruling E, 2026-12-03); 14 under it puts the title on the web's line (the
            // web's grows from 33 to 34px between 1100 and 1600, so it is within 1pt at both).
            .frame(height: MacChromeLayout.panelHeaderHeight, alignment: .leading)
            .padding(.vertical, -(MacChromeLayout.panelHeaderHeight - 17) / 2)
            .padding(.top, 25 + 5)
            .padding(.bottom, 14)
            Text(document.title)
                .font(.orbitProjectTitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .padding(.bottom, 6)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 9) {
                    macFacts(store, document)
                    Spacer(minLength: 9)
                    macPresses(store, document)
                }
                // Wrapped, the presses keep to the row's far end, as the web's wrapped meta line does.
                VStack(alignment: .leading, spacing: 9) {
                    HStack(spacing: 9) {
                        macFacts(store, document)
                    }
                    HStack(spacing: 9) {
                        Spacer(minLength: 0)
                        macPresses(store, document)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func macFacts(_ store: ProjectDetailModel, _ document: ProjectDocument) -> some View {
        statusBadges(store, document)
        doneProvenance(document)
    }

    /// Share, Copy link and the ⋯ menu (web's `ProjectShareControls`): the project's own actions are the
    /// menu's, under its share items, so the row has one menu and no status presses of its own.
    @ViewBuilder
    private func macPresses(_ store: ProjectDetailModel, _ document: ProjectDocument) -> some View {
        Button { sharing = true } label: { Label(l10n.t(OrbitL10n.Projects.projectShare), systemImage: "globe") }
            .buttonStyle(MacWebButtonStyle(small: true))
        if let url = model.projectWebURL(document.id) {
            Button {
                PlatformPasteboard.copyString(url.absoluteString)
                model.showToast(l10n.t(OrbitL10n.Settings.sharedLinksLinkCopied))
            } label: {
                Label(l10n.t(OrbitL10n.Projects.projectCopyLinkAction), systemImage: "link")
            }
            .buttonStyle(MacWebButtonStyle(small: true))
        }
        menu(store, document)
            .menuStyle(.button)
            .buttonStyle(.plain)
            .menuIndicator(.hidden)
            .fixedSize()
    }

    /// The web's never-opened coordinator card: what the conversation is for, and where it would open.
    @ViewBuilder
    private func macNeverOpened(_ status: ProjectCoordinatorStatus) -> some View {
        boldTagged(OrbitL10n.Projects.projectCoordinatorPurpose)
            .font(.orbitSubtext)
            .foregroundStyle(OrbitTokens.Palette.text2)
            .fixedSize(horizontal: false, vertical: true)
        if let name = status.openability.landing?.workspaceName ?? status.coordination.workspaceName {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Text(l10n.t(OrbitL10n.Projects.projectCoordinatorOpensIn)).foregroundStyle(OrbitTokens.Palette.text2)
                    Text(name).fontWeight(.semibold).lineLimit(1)
                    Spacer(minLength: 8)
                    Button(l10n.t(OrbitL10n.Projects.projectChangeLink)) { pageSheet = .coordinatorChange }
                        .foregroundStyle(OrbitTokens.Palette.brand)
                }
                Text(l10n.t(OrbitL10n.Projects.projectCoordinatorMoveLater))
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }
            .font(.orbitNote)
            .padding(.horizontal, 12)
            .padding(.vertical, 11)
            .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
        }
    }
    #else
    /// The web's never-opened coordinator card on iOS: what the conversation is for, and a 1-tap
    /// disclosure row to choose another workspace before starting (or the no-landing explanation
    /// when no task names a workspace yet).
    @ViewBuilder
    private func iosNeverOpened(_ store: ProjectDetailModel, _ status: ProjectCoordinatorStatus) -> some View {
        let landingName = status.openability.landing?.workspaceName ?? status.coordination.workspaceName
        let noLanding = status.openability.refusalCode == "NO_LANDING_WORKSPACE" || landingName == nil
        boldTagged(OrbitL10n.Projects.projectCoordinatorPurpose)
            .font(.orbitSubtext)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        if noLanding {
            let prompt = status.openability.refusalDetail == "NO_TASK_ASSIGNEE"
                ? l10n.t(OrbitL10n.Projects.projectCoordinatorNoAssignee)
                : (status.openability.requiredAction ?? l10n.t(OrbitL10n.Projects.projectCoordinatorNoWorkspace))
            Text(prompt)
                .font(.orbitSubtext)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        } else if let name = landingName {
            Button { pageSheet = .coordinatorChange } label: {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(l10n.t(OrbitL10n.Projects.projectCoordinatorOpensIn))
                            .foregroundStyle(Color.primary)
                        Spacer(minLength: 8)
                        Text(name)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Image(systemName: "chevron.forward")
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                    Text(l10n.t(OrbitL10n.Projects.projectCoordinatorMoveLater))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(store.busy || changeMoving)
            .accessibilityIdentifier("coordinator-workspace-row")
        }
    }

    /// The iOS coordinator options popover: system `Menu` caps its width to ~220pt on iPhone, which
    /// wraps "Change workspace…" and truncates the consequence note under "Start a new coordinator".
    /// A 296pt `.popover` with `.presentationCompactAdaptation(.popover)` (the same pattern
    /// `ComposerView.modeMenuPopover` uses) keeps native iOS glass chrome with single-line titles
    /// and the full note.
    private func iosCoordinatorMenuPopover(_ store: ProjectDetailModel, finished: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                showingCoordinatorMenu = false
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                    pageSheet = .coordinatorChange
                }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 11) {
                    Image(systemName: "folder")
                        .frame(width: 20)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(CoordinatorChangeCopy.Words(l10n).button)
                            .lineLimit(1)
                        Text(CoordinatorChangeCopy.Words(l10n).foot)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Color.primary)
                .padding(.horizontal, 16)
                .padding(.vertical, 13)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            Divider().padding(.leading, 16)

            Button {
                showingCoordinatorMenu = false
                if store.coordinator?.coordination.workspaceId != nil {
                    startNewCoordinator(store, finished: finished)
                } else if finished {
                    replaceCoordinator(store)
                } else {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                        confirmingReplace = true
                    }
                }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 11) {
                    Image(systemName: "arrow.triangle.2.circlepath")
                        .frame(width: 20)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(ProjectPage.Words(l10n).startNewCoordinator)
                            .lineLimit(1)
                        Text(ProjectPage.startNewCoordinatorDetail(finished: finished, l10n: l10n))
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Color.primary)
                .padding(.horizontal, 16)
                .padding(.vertical, 13)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .frame(width: 296)
        .fixedSize(horizontal: false, vertical: true)
    }
    #endif

    /// Whether the coordinator card says its run facts (workspace, wake-ups, today's budget). Both
    /// Apple shells, like the web, show none for a project whose coordinator has never been opened.
    private func showsRunFacts(_ status: ProjectCoordinatorStatus) -> Bool {
        status.state != .neverOpened
    }

    /// Above the DONE header: one row for each agent request to reopen this project, with Reopen and Chat about this
    /// (docs/project-reopen-request-design.md §6.2). The same card the conversation draws; it is not drawn twice here.
    @ViewBuilder
    private func projectReopenRows(_ document: ProjectDocument) -> some View {
        if let requests = model.ownerRequests, document.status != .open {
            ForEach(OwnerRequests.pendingReopens(requests.known, projectID: document.id)) { request in
                ProjectReopenCardView(model: requests, request: request, onProjectPage: true)
                    .answeredBy(request.decider, work: model.projectWork(document.id))
            }
        }
    }

    /// The title, its status and who recorded it done (web's `project-detail-meta`); the project's own actions are
    /// the bar's ⋯ menu's.
    private func header(_ store: ProjectDetailModel, _ document: ProjectDocument) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(document.title)
                .font(.title2.weight(.bold))
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            HStack(spacing: 8) {
                statusBadges(store, document)
            }
            doneProvenance(document)
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 4))
    }

    /// The project's status, and the marks beside it.
    @ViewBuilder
    private func statusBadges(_ store: ProjectDetailModel, _ document: ProjectDocument) -> some View {
        // An open project nobody has started says so, in grey, rather than reading like one
        // that runs.
        let running = document.status == .open && document.started != false
        Text(projectStatusLabel(document, l10n: l10n))
            .font(.orbitLabel.weight(.semibold))
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .foregroundStyle(running ? Color.accentColor : Color.secondary)
            .background((running ? Color.accentColor : Color.secondary).opacity(0.13),
                        in: RoundedRectangle(cornerRadius: 6))
        // The coordinator asked to record it done: the same words its session row says.
        if ProjectDone.readyToClose(status: document.status, openItems: store.openItems) {
            Text(ProjectDone.Words(l10n).readyToClose)
                .font(.orbitLabel.weight(.semibold))
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .foregroundStyle(ProjectPalette.warningInk)
                .background(Color.orange.opacity(0.14), in: RoundedRectangle(cornerRadius: 6))
        }
    }

    /// Who recorded it done — the owner, with the gaps they accepted, or Orbit — beside the status.
    @ViewBuilder
    private func doneProvenance(_ document: ProjectDocument) -> some View {
        if document.status == .done {
            Text(ProjectDone.provenance(doneBy: document.doneBy,
                                        acceptedGaps: document.acceptedGaps.count, l10n: l10n,
                                        doneById: document.doneById, reader: model.teamReader))
                #if os(macOS)
                .font(.orbitSubtext)
                .foregroundStyle(OrbitTokens.Palette.text2)
                #else
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                #endif
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// Where this project's finished work goes (web's `ProjectIntegrationLine`), under the Details links and over
    /// the How it runs block that decides it: the line's facts, or — on a project nobody has started — that the
    /// start decides it. A started project with no line draws nothing here.
    @ViewBuilder
    private func integrationLineSection(_ store: ProjectDetailModel, _ document: ProjectDocument,
                                        now: Date) -> some View {
        if let line = integrationLine(store, document, now: now) {
            #if os(iOS)
            Section {
                integrationLineLabel(line)
            }
            #else
            integrationLineLabel(line)
                // The web's `.project-integration` box: 35pt tall for one line.
                .padding(.horizontal, 12)
                .padding(.top, 10)
                .padding(.bottom, 11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(OrbitTokens.Palette.bgHover, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
            #endif
        }
    }

    /// The integration line's words and whether they are about a project branch; nil when there is no line to name.
    private func integrationLine(_ store: ProjectDetailModel, _ document: ProjectDocument,
                                 now: Date) -> (text: String, branch: Bool)? {
        guard let view = store.integration else { return nil }
        if let facts = ProjectPage.integrationFacts(view, now: now, l10n: l10n) {
            return (facts.joined(separator: " · "), view.line == .projectBranch)
        }
        guard view.line == nil, !view.folderNotGit, document.started == false else { return nil }
        // A project nobody has started: the start decides where its tasks land — and, once its
        // coordinator has asked, which line the coordinator suggests.
        let suggestion = store.openItems?.startRequest?.startRequest?.settings
        let text = RunSettings.undecidedLine(
            suggested: suggestion?.line,
            main: StartProject.mainBranch(suggested: suggestion?.upstreamRef, standing: view), l10n: l10n)
        return (text, true)
    }

    private func integrationLineLabel(_ line: (text: String, branch: Bool)) -> some View {
        Label {
            Text(line.text)
        } icon: {
            Image(systemName: line.branch ? "arrow.triangle.branch" : "arrow.down.to.line")
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }

    // MARK: details

    /// Everything below is detail the owner opens when they need it (web's `project-details-nav`): each block stays
    /// drawn where links into it land, and these jump to them.
    @ViewBuilder
    private func detailsSection(_ store: ProjectDetailModel, _ document: ProjectDocument,
                                proxy: ScrollViewProxy) -> some View {
        let links = ProjectPage.detailsLinks(started: document.started)
        #if os(iOS)
        Section {
            ForEach(links) { link in
                Button(link.label(l10n)) { jump(to: link, store: store, proxy: proxy) }
            }
        } header: {
            sectionHeader(ProjectPage.Words(l10n).detailsTitle, detail: nil)
        }
        #else
        VStack(alignment: .leading, spacing: 0) {
            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
            HStack(spacing: 6) {
                Text(ProjectPage.Words(l10n).detailsTitle)
                    .fontWeight(.semibold)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .padding(.trailing, 6)
                ForEach(links) { link in
                    Button { jump(to: link, store: store, proxy: proxy) } label: {
                        Text(link.label(l10n))
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 3)
                            .background(OrbitTokens.Palette.bgRaised, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
                            .contentShape(Rectangle())
                    }
                }
            }
            .font(.orbitSubtext)
            .padding(.top, 12)
        }
        // The web's 22 over the rule, less the column's 14 between blocks.
        .padding(.top, 8)
        #endif
    }

    private func jump(to link: ProjectPage.DetailsLink, store: ProjectDetailModel, proxy: ScrollViewProxy) {
        let anchor: String
        switch link {
        case .tasks: anchor = Self.tasksAnchor(ProjectPage.taskGroups(store.tasks, l10n: l10n))
        case .howItRuns: anchor = Self.howItRunsAnchor
        case .instructions: anchor = Self.instructionsAnchor
        }
        withAnimation { proxy.scrollTo(anchor, anchor: .top) }
    }

    // MARK: open items

    private func openItemsEntry(_ store: ProjectDetailModel, _ document: ProjectDocument) -> some View {
        let summary = ProjectPage.openItemsSummary(status: document.status, started: document.started,
                                                  items: store.openItems)
        return Button { pageSheet = .openItems } label: {
            HStack(spacing: 6) {
                Text(ProjectPage.Words(l10n).openItemsHeading)
                if let summary, summary.count > 0 {
                    Text(summary.count.formatted())
                        .font(.orbitMeta.weight(.semibold))
                        .monospacedDigit()
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                        .foregroundStyle(summary.needsYou > 0 ? Color.white : Color.secondary)
                        .background(summary.needsYou > 0 ? Color.orange : Color.secondary.opacity(0.15),
                                    in: Capsule())
                }
            }
            .font(.orbitLabel.weight(.semibold))
        }
        .tint(Color.primary)
        .accessibilityLabel(ProjectPage.Words(l10n).openItemsHeading)
        .accessibilityValue(summary?.subtitle(l10n)
            ?? l10n.t(store.openItemsUnread ? OrbitL10n.Projects.projectNativeOpenItemsCantLoad
                                            : OrbitL10n.Projects.projectNativeOpenItemsLoading))
    }

    /// Open items on the page itself (web's `ProjectOpenItems` with `sayWhenEmpty`), under the coordinator row: the
    /// header's "N need you · oldest first", then the Needs you rows — the coordinator's requests to start and to
    /// record the project done among them. A read that found nothing says "Nothing needs you."; a read that failed
    /// says it couldn't check, with Retry, and never that nothing does. The toolbar's Open items stays, a way here
    /// from anywhere.
    @ViewBuilder
    private func openItemsPageSection(_ store: ProjectDetailModel, _ document: ProjectDocument,
                                      now: Date) -> some View {
        switch ProjectPage.openItemsBlock(status: document.status, started: document.started,
                                          derivedDone: document.derivedDone, items: store.openItems,
                                          readFailed: store.openItemsReadFailed, l10n: l10n) {
        case .items(let section)?:
            pageSection {
                if section.drawsNeedsYou {
                    #if os(macOS)
                    // The web's rows (`.project-open-item-row`): the group's 10 over the first, a rule between rows
                    // with 10 over and under it, and the card's 12 under the last, measured by ink.
                    groupLabel(ProjectPage.Words(l10n).needsYouGroup).padding(.top, 5)
                    VStack(alignment: .leading, spacing: 0) {
                        if let start = section.start { startItem(start, store: store, now: now) }
                        if let done = section.done {
                            if section.start != nil { openItemRule }
                            doneItem(done, store: store, now: now)
                        }
                        ForEach(section.needsYou, id: \.briefAnchor) { row in
                            if section.start != nil || section.done != nil || row.id != section.needsYou.first?.id {
                                openItemRule
                            }
                            openItem(row, store: store, now: now)
                        }
                    }
                    .padding(.bottom, 7)
                    #else
                    groupLabel(ProjectPage.Words(l10n).needsYouGroup)
                    if let start = section.start { startItem(start, store: store, now: now) }
                    if let done = section.done { doneItem(done, store: store, now: now) }
                    ForEach(section.needsYou, id: \.briefAnchor) { row in openItem(row, store: store, now: now) }
                    #endif
                }
                beingFixedGroup(section.beingFixed, store: store, now: now)
            } header: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(ProjectPage.Words(l10n).openItemsHeading)
                    Text(section.hint)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .textCase(nil)
            }
            .id(ProjectPage.openItemsHeading)
        case .nothingNeedsYou?:
            openItemsLine {
                Image(systemName: "checkmark")
                    #if os(macOS)
                    .foregroundStyle(OrbitTokens.Palette.successSolid)
                    #else
                    .foregroundStyle(Color.green)
                    #endif
                Text(ProjectPage.Words(l10n).nothingNeedsYou)
            }
        case .unreadable?:
            openItemsLine {
                Text(ProjectPage.Words(l10n).openItemsUnreadable)
                    #if os(macOS)
                    .foregroundStyle(OrbitTokens.Palette.error)
                    #else
                    .foregroundStyle(Color.red)
                    #endif
                Button(ProjectPage.Words(l10n).retry) { Task { await store.load(refreshGraph: false) } }
                    .buttonStyle(.borderless)
                    .disabled(store.loadState.loading)
            }
        case nil:
            EmptyView()
        }
    }

    /// The block's one line when there is no card to draw (web's `project-open-items-calm`).
    @ViewBuilder
    private func openItemsLine<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        #if os(iOS)
        Section {
            HStack(spacing: 8) { content() }
                .font(.orbitSubtext)
                .foregroundStyle(.secondary)
        }
        #else
        HStack(spacing: 8) { content() }
            .font(.orbitSubtext)
            .foregroundStyle(OrbitTokens.Palette.text2)
            .padding(.horizontal, 2)
        #endif
    }

    #if os(macOS)
    /// The 1pt rule between two open items, as the web's row border, with the room around it the web's rows have.
    private var openItemRule: some View {
        Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
            .padding(.top, 14).padding(.bottom, 11)
    }
    #endif

    private func openItemsSheet(_ store: ProjectDetailModel) -> some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text(ProjectPage.Words(l10n).openItemsHeading).font(.title2.weight(.bold))
                    Spacer()
                    Button { pageSheet = nil } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.title2)
                            .foregroundStyle(.secondary)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(l10n.t(OrbitL10n.Projects.projectNativeCloseOpenItems))
                    .keyboardShortcut(.cancelAction)
                }
                .padding([.horizontal, .top], 20)
                if let document = store.document,
                   let summary = ProjectPage.openItemsSummary(status: document.status, started: document.started,
                                                              items: store.openItems) {
                    Text(summary.subtitle(l10n))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 20)
                        .padding(.top, 8)
                    List {
                        ForEach(ProjectOpenItemsListLogic.rows(
                            summaryCount: summary.count,
                            hasStartRow: StartProject.pageRow(status: document.status, started: document.started,
                                                              openItems: store.openItems)?.request != nil,
                            hasDoneRow: ProjectDone.pageRow(status: document.status,
                                                            derivedDone: document.derivedDone,
                                                            openItems: store.openItems)?.request != nil)) { row in
                            switch row {
                            case .openItems:
                                openItemsSection(store, document, now: context.date)
                            case .empty:
                                Text(l10n.t(OrbitL10n.Projects.projectNativeNothingWaiting))
                                    .font(.orbitSubtext)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    #if os(iOS)
                    .listStyle(.insetGrouped)
                    #else
                    .listStyle(.inset)
                    #endif
                    .refreshable { await store.load(refreshGraph: false) }
                } else if store.openItemsUnread {
                    ContentUnavailableView {
                        Label(l10n.t(OrbitL10n.Projects.projectNativeOpenItemsUnread), systemImage: "exclamationmark.triangle")
                    } actions: {
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await store.load(refreshGraph: false) } }
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        #if os(iOS)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #else
        .frame(minWidth: 420, idealWidth: 520, minHeight: 420, idealHeight: 560)
        #endif
    }

    @ViewBuilder
    private func openItemsSection(_ store: ProjectDetailModel, _ document: ProjectDocument,
                                  now: Date) -> some View {
        let start = StartProject.pageRow(status: document.status, started: document.started,
                                         openItems: store.openItems)?.request
        let done = ProjectDone.pageRow(status: document.status, derivedDone: document.derivedDone,
                                       openItems: store.openItems)?.request
        let needsYou = store.openItems.map(ProjectPage.needsYouRows) ?? []
        if !needsYou.isEmpty || start != nil || done != nil {
            Section {
                if let start { startItem(start, store: store, now: now) }
                if let done { doneItem(done, store: store, now: now) }
                ForEach(needsYou) { row in openItem(row, store: store, now: now) }
            } header: {
                groupLabel(ProjectPage.Words(l10n).needsYouGroup)
            }
        }
        if let beingFixed = store.openItems?.withWorkSession, !beingFixed.isEmpty {
            Section {
                beingFixedGroup(beingFixed, store: store, now: now, labelled: false)
            } header: {
                beingFixedLabel(beingFixed.count)
            }
        }
    }

    /// "Being fixed by its session · N" (revision 42, §12.7; web board landing-fix-own-session 06 d):
    /// landing failures in their task's own session's hands, under Needs you and counted in nobody's.
    @ViewBuilder
    private func beingFixedGroup(_ rows: [ProjectOpenItemRow], store: ProjectDetailModel, now: Date,
                                 labelled: Bool = true) -> some View {
        if !rows.isEmpty {
            if labelled {
                beingFixedLabel(rows.count)
            }
            ForEach(rows) { row in
                BeingFixedItemRow(row: row, taskTitle: row.taskId.flatMap { id in
                    store.tasks.first { $0.id == id }?.title
                }, now: now)
            }
        }
    }

    /// The coordinator's request to start: "Start this project?" over what it suggests, and Review goes to the one
    /// place it is answered — the card in the coordinator conversation, by Answer's own door — rather than drawing a
    /// second copy here. The owner's own Start project… is the header's ⋯ menu's.
    private func startItem(_ row: ProjectOpenItemRow, store: ProjectDetailModel, now: Date) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Circle().fill(Color.orange).frame(width: 8, height: 8)
                Text(StartProject.Words(l10n).title).font(.orbitSubtext.weight(.semibold))
            }
            VStack(alignment: .leading, spacing: 4) {
                // Directly into the main branch the start card opens with.
                Text(row.startRequest.map {
                    StartProject.requestSummary($0.settings, main: StartProject.mainBranch(
                        suggested: $0.settings.upstreamRef, standing: store.integration), l10n: l10n)
                } ?? row.detailLine)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                Text("\(ProjectPage.who(row, l10n: l10n)) · \(ProjectPage.waitingLabel(row, now: now, l10n: l10n))")
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            Button { reviewStart(store) } label: {
                Text(ProjectPage.actionLabel(.review, l10n: l10n) ?? "").frame(maxWidth: .infinity)
            }
            .font(.orbitLabel.weight(.semibold))
            .buttonStyle(.borderedProminent)
            .tint(Color.accentColor)
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .disabled(store.busy)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .onTapGesture { reviewStart(store) }
    }

    /// The coordinator's request to record the project done — Ready to close, with Review, which opens the card
    /// over the page (web's `ProjectDoneDialog`). The owner's own Record as done… is the header's ⋯ menu's.
    private func doneItem(_ row: ProjectOpenItemRow, store: ProjectDetailModel, now: Date) -> some View {
        ProjectDoneRequestRow(row: row, now: now, busy: store.busy) { pageSheet = .done }
    }

    /// Review on the coordinator's request to start: into its conversation, onto the start card —
    /// Answer's own door, with the start card as what it lands on.
    private func reviewStart(_ store: ProjectDetailModel) {
        openCoordinator(store, focus: nil, startCard: true)
    }

    /// The group's heading in the board's violet: `BEING FIXED BY ITS SESSION · 1`.
    private func beingFixedLabel(_ count: Int) -> some View {
        Text(ProjectPage.beingFixedHeading(count, l10n: l10n).uppercased())
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(Color.purple)
            .accessibilityIdentifier("being-fixed-heading")
    }

    private func groupLabel(_ text: String) -> some View {
        Text(text.uppercased())
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(.secondary)
    }

    @ViewBuilder
    private func openItem(_ row: ProjectOpenItemRow, store: ProjectDetailModel, now: Date) -> some View {
        // Work that reached the branch without the owner's confirmation is decided here, on the same
        // card the conversation draws, rather than only by going there.
        if ExceptionCards.landedCardHere(row) {
            landedItem(row, store: store)
        } else {
            openItemRow(row, store: store, now: now)
        }
    }

    private func landedItem(_ row: ProjectOpenItemRow, store: ProjectDetailModel) -> some View {
        LandedItemCard(row: row,
                       sessionLink: ExceptionCards.landedSessionLink(row),
                       canAccept: ExceptionCards.landedAcceptable(row),
                       sending: store.busy,
                       accept: {
                           PlatformHaptics.tap()
                           Task { notice = await store.acceptOpenItem(row) }
                       },
                       chat: { openCoordinator(store, focus: row) })
            #if os(iOS)
            .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0))
            .listRowBackground(Color.clear)
            #else
            // The Mac page is a card column, not a List: a little air around the card, matching
            // the open-item rows. The Open items sheet is a List, where the row modifiers apply.
            .padding(.vertical, 4)
            .listRowInsets(EdgeInsets(top: 6, leading: 8, bottom: 6, trailing: 8))
            .listRowBackground(Color.clear)
            #endif
            // Where a Brief row's press lands (contract §13.5).
            .id(ProjectsBrief.anchor(of: row) ?? row.itemId)
    }

    private func openItemRow(_ row: ProjectOpenItemRow, store: ProjectDetailModel, now: Date) -> some View {
        let owner = row.assignee != .coordinator
        // In the owner's language while a usable translation exists; the card it opens offers Show original.
        let language = OwnerCardTranslations.ownerLanguage(model.user)
        let detailLine = row.listDetailLine(owner: language)
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Circle().fill(owner ? Color.orange : Color.accentColor).frame(width: 8, height: 8)
                Text(ProjectPage.who(row, l10n: l10n)).font(.orbitMeta).foregroundStyle(.secondary)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(row.baseline == nil ? row.listTitle(owner: language) : ExceptionCards.headingLine(row, l10n: l10n)).font(.orbitSubtext.weight(.semibold))
                if row.baseline != nil {
                    if case .rows(let block) = ExceptionCards.facts(row, l10n: l10n) {
                        ForEach(Array(block.rows.enumerated()), id: \.offset) { _, fact in
                            Text(fact.label.isEmpty ? fact.value : fact.label + ": " + fact.value).font(.orbitLabel)
                        }
                    }
                    DisclosureGroup(LandingCheckCopy.Words(l10n).viewHeld) {
                        ForEach(row.heldTaskIds, id: \.self) { id in
                            Link(id, destination: URL(string: "orbit-task:\(id)")!).font(.orbitLabel)
                        }
                    }
                }
                if !detailLine.isEmpty {
                    Text(detailLine).font(.orbitLabel).foregroundStyle(.secondary)
                }
                // §4.7 H1 / §10.8: the rerun or observation handling it, while that is in flight —
                // the row is still open, and says so rather than "handled", as the web's row does.
                if let handling = row.handling {
                    (Text(ExceptionCards.Words(l10n).handlingLabel).fontWeight(.semibold).foregroundColor(.accentColor)
                     + Text(" " + ExceptionCards.handlingLine(
                        row, handling, now: now,
                        main: store.integration.flatMap(RunSettings.storedMainBranch) ?? RunSettings.defaultMainBranch,
                        l10n: l10n)))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Text(ProjectPage.waitingLabel(row, now: now, l10n: l10n))
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let action = ProjectPage.primaryAction(row, mayWork: model.accounts.mayWork), let label = ProjectPage.actionLabel(action, l10n: l10n) {
                Button { perform(action, on: row, store: store) } label: {
                    Text(label).frame(maxWidth: .infinity)
                }
                .font(.orbitLabel.weight(.semibold))
                .buttonStyle(.borderedProminent)
                .tint(Color.accentColor)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .disabled(store.busy)
            }
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        // The whole card, with every press the item offers, lives in the coordinator conversation.
        .onTapGesture { openCoordinator(store, focus: owner ? row : nil) }
        // Where a Brief row's press lands (contract §13.5).
        .id(ProjectsBrief.anchor(of: row) ?? row.itemId)
    }

    private func perform(_ action: ProjectOpenItemAction, on row: ProjectOpenItemRow,
                         store: ProjectDetailModel) {
        pageSheet = nil
        switch action {
        case .resume:
            guard let episode = row.fuseEpisodeId else { return }
            Task { notice = await store.resumeFuse(episodeID: episode) }
        case .openTaskSession:
            if let session = row.sessionId {
                model.route(to: .session(session))
            } else if let task = row.taskId {
                openTask(task)
            }
        case .review, .answer:
            openCoordinator(store, focus: row)
        case .openCoordinator:
            if let session = row.delivery?.sessionId {
                model.openProjectCoordinator(sessionID: session,
                                             agentID: store.coordinator?.coordination.workspaceId)
            } else {
                openCoordinator(store, focus: nil)
            }
        default:
            openCoordinator(store, focus: row.assignee == .coordinator ? nil : row)
        }
    }

    /// Open (or find) the coordinator conversation, and — for one of the owner's items, or for the
    /// coordinator's request to start the project — land on its card there: the same press the
    /// needs-you banner makes.
    private func openCoordinator(_ store: ProjectDetailModel, focus row: ProjectOpenItemRow?,
                                 startCard: Bool = false) {
        pageSheet = nil
        let item = row.map {
            SessionOwnerItem(itemId: $0.itemId, kind: ProjectPage.ownerItemKind($0), title: $0.title,
                             since: $0.waitingSince)
        }
        Task {
            switch await store.openCoordinator() {
            case .success(let opened):
                model.openProjectCoordinator(sessionID: opened.sessionId,
                                             agentID: opened.workspaceId
                                                ?? store.coordinator?.coordination.workspaceId,
                                             focus: item, focusStartCard: startCard)
            case .failure(let error):
                notice = error.message
            }
        }
    }

    /// Start a new coordinator (board coordinator-replace-model ⑦): the New Session draft in the workspace the
    /// project is coordinated from, where the owner picks what the next one runs on and its first instruction, and
    /// whose Send replaces it. A project bound to no workspace keeps the replace here, asked first when open.
    private func startNewCoordinator(_ store: ProjectDetailModel, finished: Bool) {
        if let workspaceID = store.coordinator?.coordination.workspaceId {
            model.startNewCoordinatorDraft(projectID: projectID,
                                           title: store.document?.title ?? model.projects?.project(projectID)?.title ?? "",
                                           workspaceID: workspaceID)
        } else if finished {
            replaceCoordinator(store)
        } else {
            confirmingReplace = true
        }
    }

    /// Start the next coordinator and go to it, empty — where the project is coordinated now, or in
    /// the workspace Change workspace picked.
    private func replaceCoordinator(_ store: ProjectDetailModel, inWorkspace workspaceID: String? = nil) {
        Task {
            switch await store.replaceCoordinator(inWorkspace: workspaceID) {
            case .success(let opened):
                model.openProjectCoordinator(sessionID: opened.sessionId,
                                             agentID: opened.workspaceId
                                                ?? store.coordinator?.coordination.workspaceId)
            case .failure(let error):
                notice = error.message
            }
        }
    }

    /// The confirmation's words for a pick: both ways when the conversation can come along, else the
    /// new start with why.
    private func changeParagraphs(_ pick: CoordinatorChangePick, _ store: ProjectDetailModel) -> [String] {
        let from = store.coordinator?.coordination.workspaceName
        if pick.row.way == .move, let targets = pick.targets {
            return CoordinatorChangeCopy.Words(l10n).moveParagraphs(
                to: pick.row.name, from: from ?? "",
                files: SessionMoveCopy.filesSentence(targets, from: from ?? "", l10n: l10n))
        }
        return CoordinatorChangeCopy.Words(l10n).newParagraphs(to: pick.row.name, from: from,
                                                   outgoing: OutgoingCoordinator(store.coordinator),
                                                   reason: pick.row.reason)
    }

    /// Move conversation: into the picked workspace's No Folder (the project page files nothing); the
    /// project's coordination goes with it on the server, which lets a held conversation go first. The
    /// page is read again either way, since a move that stopped waiting may have left it released.
    private func moveCoordinatorConversation(_ store: ProjectDetailModel, to row: CoordinatorChangeRow,
                                             targets: SessionMoveTargets) {
        guard let sessionID = CoordinatorChangeLogic.conversationID(store.coordinator),
              let target = targets.targets.first(where: { $0.workspaceId == row.workspaceId }) else { return }
        changeMoving = true
        Task {
            let refused = await model.moveSession(sessionID, to: target, folder: nil)
            changeMoving = false
            await store.load()
            if let refused { notice = refused }
        }
    }

    // MARK: work overview

    /// Where the work stands, as one line (web's `ProjectPanoramaCard`): the task count, then every lane that holds
    /// something — ready work waiting on the start or a pause says so — over the meter, with the manual-start and
    /// wrap-up banners under it.
    @ViewBuilder
    private func overviewSection(_ store: ProjectDetailModel, _ document: ProjectDocument) -> some View {
        if let panorama = store.panorama {
            let buckets = panorama.buckets
            let manual = buckets.ready > 0 ? ProjectPage.manualReady(
                store.readyQueueUnread ? nil : store.readyQueue, status: document.status,
                started: document.started, paused: document.pausedAt != nil) : nil
            // Ready work on a project nobody has started is waiting for the start, and says so.
            // The lanes about the project's main branch name it, off the integration read the page
            // holds; main until it answers.
            let cells = ProjectPage.overviewCells(buckets, taskCount: panorama.shape.taskCount,
                                                  line: document.integration?.line, started: document.started,
                                                  paused: document.pausedAt != nil,
                                                  manualReadyCount: manual?.count ?? 0,
                                                  main: RunSettings.mainBranchName(store.integration?.upstreamRef),
                                                  l10n: l10n)
            let line = ProjectPage.statusLine(cells, taskCount: panorama.shape.taskCount,
                                              started: document.started, paused: document.pausedAt != nil,
                                              l10n: l10n)
            #if os(iOS)
            Section {
                overviewBody(store, document, line: line, cells: cells, buckets: buckets, manual: manual)
            }
            #else
            // The web's card is padded 12 by 14, lighter than the page's other cards.
            MacCard(padding: 13) {
                overviewBody(store, document, line: line, cells: cells, buckets: buckets, manual: manual)
            }
            #endif
        }
    }

    @ViewBuilder
    private func overviewBody(_ store: ProjectDetailModel, _ document: ProjectDocument, line: ProjectPage.StatusLine,
                              cells: [ProjectPage.OverviewCell], buckets: ProjectPanoramaBuckets,
                              manual: ProjectReadyToRun.ManualReady?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            FlowLayout(spacing: 14, lineSpacing: 4) {
                Text(line.total)
                    .fontWeight(.semibold)
                    #if os(macOS)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    #else
                    .foregroundStyle(Color.primary)
                    #endif
                ForEach(line.counts) { count in
                    HStack(spacing: 6) {
                        ProjectGlyphMark(glyph: count.cell.glyph, size: 8, tint: overviewColor(count.cell))
                        Text(count.text).monospacedDigit()
                    }
                }
            }
            #if os(macOS)
            .font(.orbitProse)
            .foregroundStyle(OrbitTokens.Palette.text2)
            #else
            .font(.orbitSubtext)
            .foregroundStyle(.secondary)
            #endif
            ProjectMeter(segments: cells.map { (value: $0.value, color: overviewColor($0)) },
                         height: 6)
        }
        .padding(.vertical, 2)
        if let manual {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "play.circle").foregroundStyle(.secondary).padding(.top, 3)
                VStack(alignment: .leading, spacing: 8) {
                    Text(ProjectPage.Words(l10n).manualReadyTitle).font(.orbitSubtext.weight(.semibold))
                    Text(ProjectPage.manualReadySentence(manual.count, l10n: l10n))
                        .font(.orbitLabel).foregroundStyle(.secondary)
                    Button { openTask(manual.taskId) } label: {
                        HStack {
                            Text(manual.title).font(.orbitMeta).lineLimit(2)
                            Spacer(minLength: 8)
                            Image(systemName: "chevron.forward").font(.orbitMeta)
                        }
                        .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    Button(ProjectPage.Words(l10n).manualReadyPress) { openTask(manual.taskId) }
                        .font(.orbitLabel.weight(.semibold))
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                        .controlSize(.small)
                }
            }
            .padding(.vertical, 4)
            .listRowBackground(Color.secondary.opacity(0.04))
        }
        if ProjectPage.wrappingUp(status: document.status, buckets, inFlight: store.integration?.inFlight) {
            banner(glyph: .check, title: ProjectPage.Words(l10n).wrapUpTitle,
                   text: ProjectPage.wrapUpSentence(settled: buckets.done + buckets.cancelled, l10n: l10n)) {
                EmptyView()
            }
            .listRowBackground(Color.accentColor.opacity(0.08))
        }
    }

    private func overviewColor(_ cell: ProjectPage.OverviewCell) -> Color {
        cell.key == "ready" || cell.key == "integrating" ? .secondary : ProjectPalette.color(cell.glyph)
    }

    /// A banner under the meter: a shape, what is going on, and — when there is one — the press.
    private func banner<Action: View>(glyph: ProjectPage.Glyph, title: String, text: String,
                                      @ViewBuilder action: () -> Action) -> some View {
        HStack(alignment: .top, spacing: 10) {
            ProjectGlyphMark(glyph: glyph, size: 11).padding(.top, 3)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.orbitSubtext.weight(.semibold))
                Text(text).font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                action()
            }
        }
        .padding(.vertical, 4)
    }

    // MARK: coordinator

    /// A conversation that exists is one row under the status line (web's `LiveRow`); every other state — never
    /// opened, in Trash, cannot be opened — keeps the whole card, because each is a fix the owner has to make and the
    /// card is where its sentence and its button are.
    @ViewBuilder
    private func coordinatorSection(_ store: ProjectDetailModel, now: Date) -> some View {
        if let status = store.coordinator, ProjectPage.coordinatorRow(status) {
            coordinatorRow(store, status)
        } else if let status = store.coordinator {
            let pill = ProjectPage.coordinatorPill(status, l10n: l10n)
            let coordination = status.coordination
            pageSection {
                if let session = coordination.session {
                    Text(session.title ?? l10n.t(OrbitL10n.Projects.projectCoordinator)).font(.orbitSubtext.weight(.semibold))
                }
                #if os(macOS)
                if status.state == .neverOpened { macNeverOpened(status) }
                #else
                if status.state == .neverOpened { iosNeverOpened(store, status) }
                #endif
                if showsRunFacts(status), let workspace = coordination.workspaceName {
                    #if os(iOS)
                    Button { pageSheet = .coordinatorChange } label: {
                        HStack(spacing: 8) {
                            Text(l10n.t(OrbitL10n.Common.workspace))
                                .foregroundStyle(Color.primary)
                            Spacer(minLength: 8)
                            if changeMoving {
                                ProgressView().controlSize(.small)
                                Text(SessionMoveCopy.Words(l10n).moving)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            } else {
                                Text(workspace)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Image(systemName: "chevron.forward")
                                    .font(.orbitMeta.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(store.busy || changeMoving)
                    .accessibilityIdentifier("coordinator-workspace-row")
                    #else
                    LabeledContent(l10n.t(OrbitL10n.Common.workspace), value: workspace)
                    #endif
                }
                if showsRunFacts(status), let wakeups = coordination.wakeups {
                    LabeledContent(l10n.t(OrbitL10n.Projects.projectWakeups),
                                   value: ProjectPage.wakeupsLine(wakeups, now: now, l10n: l10n))
                }
                if showsRunFacts(status), let fuse = coordination.fuse {
                    VStack(alignment: .leading, spacing: 6) {
                        LabeledContent(l10n.t(OrbitL10n.Projects.projectSelfStarted),
                                       value: ProjectPage.selfStartedLine(fuse, l10n: l10n))
                        if let fraction = ProjectPage.selfStartedFraction(fuse) {
                            ProgressView(value: fraction).tint(fuse.paused ? .orange : .accentColor)
                        }
                    }
                }
                if status.state == .unavailable, let action = status.openability.requiredAction {
                    Text(action).font(.orbitLabel).foregroundStyle(.red)
                }
                // The way out of a workspace that broke, or of a conversation in Trash: the next
                // coordinator, somewhere it can open.
                if status.state == .unavailable || status.state == .trashed {
                    Button(CoordinatorChangeCopy.Words(l10n).button) { pageSheet = .coordinatorChange }
                        .disabled(store.busy || changeMoving)
                }
                if changeMoving {
                    #if os(iOS)
                    let inlineMoving = showsRunFacts(status) && coordination.workspaceName != nil
                    #else
                    let inlineMoving = false
                    #endif
                    if !inlineMoving {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(SessionMoveCopy.Words(l10n).moving).font(.orbitLabel).foregroundStyle(.secondary)
                        }
                    }
                }
                if status.openability.canOpen {
                    Button { openCoordinator(store, focus: nil) } label: {
                        Text(l10n.t(status.state == .neverOpened ? OrbitL10n.Projects.projectStartCoordinator
                                                                 : OrbitL10n.Sessions.composerNewCoordinator))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(store.busy || changeMoving)
                } else if status.state == .neverOpened {
                    #if os(iOS)
                    Button { pageSheet = .coordinatorChange } label: {
                        Text(l10n.t(OrbitL10n.Projects.projectChooseWorkspace))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(store.busy || changeMoving)
                    #endif
                }
            } header: {
                HStack(spacing: 8) {
                    Text(l10n.t(OrbitL10n.Projects.projectCoordinator))
                    #if os(macOS)
                    Spacer(minLength: 8)
                    #endif
                    Text(pill.label)
                        .font(.orbitLabel.weight(.semibold))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .foregroundStyle(color(pill.tone))
                        .background(color(pill.tone).opacity(0.13), in: Capsule())
                }
                .textCase(nil)
            }
        }
    }

    /// The coordinator as one row (web's `LiveRow`): "Coordinator", the workspace it runs in, its state, the
    /// conversation's title, and the split button. On a phone the row wraps where the web's does: the title and the
    /// button under the rest.
    @ViewBuilder
    private func coordinatorRow(_ store: ProjectDetailModel, _ status: ProjectCoordinatorStatus) -> some View {
        let pill = ProjectPage.coordinatorPill(status, l10n: l10n)
        let finished = ProjectPage.coordinatorFinished(status)
        let waiting = status.coordination.session?.pendingApprovals ?? 0
        let title = status.coordination.session?.title ?? ""
        #if os(iOS)
        Section {
            VStack(alignment: .leading, spacing: 10) {
                coordinatorRowFacts(status, pill: pill)
                HStack(spacing: 10) {
                    coordinatorRowTitle(title)
                    coordinatorSplit(store, finished: finished, waiting: waiting)
                }
            }
            .padding(.vertical, 2)
        }
        #else
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) {
                coordinatorRowFacts(status, pill: pill)
                coordinatorRowTitle(title)
                coordinatorSplit(store, finished: finished, waiting: waiting)
            }
            VStack(alignment: .leading, spacing: 8) {
                coordinatorRowFacts(status, pill: pill)
                HStack(spacing: 10) {
                    coordinatorRowTitle(title)
                    coordinatorSplit(store, finished: finished, waiting: waiting)
                }
            }
        }
        .padding(.vertical, 7)
        .padding(.leading, 12)
        .padding(.trailing, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.bgRaised)
        // While it works or waits on the reader, a slim mark of the pill's colour down its leading edge.
        .overlay(alignment: .leading) {
            if pill.tone != .neutral {
                Rectangle().fill(color(pill.tone)).frame(width: 3)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
        #endif
    }

    /// "Coordinator", the workspace it runs in, and its state.
    private func coordinatorRowFacts(_ status: ProjectCoordinatorStatus, pill: ProjectPage.Pill) -> some View {
        HStack(spacing: 10) {
            Text(ProjectPage.Words(l10n).coordinatorRowLabel)
                .font(.orbitSubtext)
                .foregroundStyle(.secondary)
                .fixedSize()
            if let workspace = status.coordination.workspaceName {
                HStack(spacing: 5) {
                    RoundedRectangle(cornerRadius: 2.5).fill(Color.secondary).frame(width: 9, height: 9)
                    Text(workspace).fontWeight(.semibold).lineLimit(1).truncationMode(.middle)
                }
                .font(.orbitLabel)
            }
            Text(pill.label)
                .font(.orbitLabel.weight(.semibold))
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .foregroundStyle(color(pill.tone))
                .background(color(pill.tone).opacity(0.13), in: Capsule())
                .fixedSize()
        }
    }

    /// The conversation's title, cut short rather than wrapped; it gives way to everything else on the row.
    private func coordinatorRowTitle(_ title: String) -> some View {
        Text(title)
            .font(.orbitSubtext)
            #if os(macOS)
            .foregroundStyle(OrbitTokens.Palette.text3)
            #else
            .foregroundStyle(.tertiary)
            #endif
            .lineLimit(1)
            .truncationMode(.tail)
            .frame(minWidth: 0, idealWidth: 120, maxWidth: .infinity, alignment: .leading)
            .help(title)
    }

    /// The coordinator's one control (web's `CoordinatorSplit`). The lead press is the safe one — go to the
    /// conversation, or review what it waits on. Change workspace… and Start a new coordinator sit behind the caret,
    /// each saying what it does: starting the next coordinator is a one-way door, chosen there rather than hit.
    private func coordinatorSplit(_ store: ProjectDetailModel, finished: Bool, waiting: Int) -> some View {
        Group {
            #if os(macOS)
            HStack(spacing: 0) {
                Button {
                    openCoordinator(store, focus: nil)
                } label: {
                    Text(ProjectPage.coordinatorPress(finished: finished, waiting: waiting, l10n: l10n))
                        .font(.orbitListTitle.weight(.medium))
                        .foregroundStyle(Color.white)
                        .lineLimit(1)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 30)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                Rectangle()
                    .fill(Color.white.opacity(0.24))
                    .frame(width: 1, height: 18)
                OrbitMenu(align: .trailing, minWidth: 300, wrapLabels: true) {
                    OrbitMenuAction(CoordinatorChangeCopy.Words(l10n).button, subtitle: CoordinatorChangeCopy.Words(l10n).foot,
                                    systemImage: "folder") {
                        pageSheet = .coordinatorChange
                    }
                    OrbitMenuAction(
                        ProjectPage.Words(l10n).startNewCoordinator,
                        subtitle: ProjectPage.startNewCoordinatorDetail(finished: finished, l10n: l10n),
                        systemImage: "arrow.triangle.2.circlepath"
                    ) {
                        startNewCoordinator(store, finished: finished)
                    }
                } label: { isOpen in
                    Image(systemName: "chevron.down")
                        .font(.orbitChevron)
                        .foregroundStyle(Color.white)
                        .frame(width: 30, height: 30)
                        .background(isOpen ? Color.black.opacity(0.12) : Color.clear)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Projects.projectNativeCoordinatorOptions))
            }
            .background(OrbitTokens.Palette.brand, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
            .fixedSize()
            .opacity((store.busy || changeMoving) ? 0.5 : 1)
            .disabled(store.busy || changeMoving)
            #else
            HStack(spacing: 6) {
                Button {
                    openCoordinator(store, focus: nil)
                } label: {
                    Text(ProjectPage.coordinatorPress(finished: finished, waiting: waiting, l10n: l10n))
                        .lineLimit(1)
                }
                .buttonStyle(.borderedProminent)

                Button {
                    showingCoordinatorMenu = true
                } label: {
                    Image(systemName: "ellipsis")
                        .frame(minWidth: 22, minHeight: 22)
                }
                .buttonStyle(.bordered)
                .popover(isPresented: $showingCoordinatorMenu, arrowEdge: .bottom) {
                    iosCoordinatorMenuPopover(store, finished: finished)
                        .presentationCompactAdaptation(.popover)
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Projects.projectNativeCoordinatorOptions))
                .accessibilityIdentifier("coordinator-options-menu")
            }
            .fixedSize()
            .disabled(store.busy || changeMoving)
            #endif
        }
        // On the menu that asks, so the panel opens against it rather than at the top of the page.
        .orbitConfirmation(ProjectPage.Words(l10n).replaceCoordinatorQuestion, isPresented: $confirmingReplace) {
            Button(ProjectPage.Words(l10n).replaceCoordinatorConfirm, role: .destructive) { replaceCoordinator(store) }
            Button(ProjectPage.Words(l10n).replaceCoordinatorKeep, role: .cancel) {}
        } message: {
            Text(ProjectPage.Words(l10n).replaceCoordinatorDetail)
        }
    }

    private func color(_ tone: ProjectPage.Tone) -> Color {
        switch tone {
        case .neutral: return .secondary
        case .brand: return .accentColor
        case .warning: return .orange
        case .error: return .red
        }
    }

    // MARK: how it runs

    /// How it runs (mock board3 ③): every setting the start card set, in one block, once the project
    /// is started — where its tasks land (until the first landing locks it), what the coordinator
    /// does, how many run at once, the merge check, how long an exception waits on the coordinator,
    /// and Pause project. A question the start card answered is changed here afterwards, and nowhere
    /// else.
    ///
    /// Each control writes as it is changed, the way a settings row does — the line, the merge check
    /// and the escalation window at the integration door, the limit at the project's own (fenced on
    /// the revision read) — and a write the door refuses says so over its own words,
    /// with the page read again to show where things stand.
    @ViewBuilder
    private func runSettingsSection(_ store: ProjectDetailModel, _ document: ProjectDocument,
                                    now: Date) -> some View {
        if RunSettings.shown(started: document.started), let view = store.integration, view.folderNotGit {
            notGitSettingsSection(store, view, document: document, now: now)
        } else if RunSettings.shown(started: document.started) {
            pageSection {
                if store.landingPolicy != nil || store.integration != nil {
                    ProjectLandingSettingsView(
                        policy: store.landingPolicy,
                        integration: store.integration,
                        busy: store.busy,
                        now: now,
                        onPickTarget: { pageSheet = .mainBranch },
                        onUpdatePolicy: { body in await store.updateLandingPolicy(body) },
                        onNotice: { err in if let err { notice = err } })
                    .id(Self.howItRunsAnchor)
                } else if store.landingPolicyUnread && store.integrationUnread {
                    Text(LandingSettingsCopy.Words(l10n).policyNotLoaded).font(.orbitLabel).foregroundStyle(.red)
                        .id(Self.howItRunsAnchor)
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                        .id(Self.howItRunsAnchor)
                }
            } header: {
                sectionHeader(LandingSettingsCopy.Words(l10n).sectionTitle, detail: nil)
            }

            pageSection {
                if let view = store.integration {
                    atMostSetting(store, document: document)
                    pauseSetting(store, document: document,
                                 main: store.landingPolicy.map { InlineLandingCopy.shortBranch($0.upstreamRef) }
                                    ?? RunSettings.storedMainBranch(view) ?? RunSettings.defaultMainBranch,
                                 now: now)
                } else if store.integrationUnread {
                    Text(RunSettings.notLoaded).font(.orbitLabel).foregroundStyle(.red)
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            } header: {
                sectionHeader(StartProject.Words(l10n).howItRuns, detail: RunSettings.HowItRunsWords(l10n).appliesFromNextTask)
            }
        }
    }

    /// How it runs opens with web's one-line summary (`project-run-settings-summary`): where the work
    /// lands — the line and its branch — over how many tasks run at once
    /// (docs/mocks/all-projects-automatic ②).
    private func runSettingsSummary(_ store: ProjectDetailModel, _ view: ProjectIntegrationView,
                                    document: ProjectDocument) -> some View {
        let summary = RunSettings.summary(view, projectID: document.id,
                                          maxConcurrentTasks: store.pendingConcurrency ?? document.maxConcurrentTasks, l10n: l10n)
        return HStack(alignment: .firstTextBaseline, spacing: 10) {
            Circle().fill(Color.accentColor).frame(width: 8, height: 8)
            VStack(alignment: .leading, spacing: 2) {
                Text(summary.title).font(.orbitSubtext.weight(.semibold))
                if !summary.line.isEmpty {
                    Text(summary.line)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("project-run-settings-summary")
    }

    /// How it runs for a project whose folder is not a git repository: nothing lands there, so the
    /// block says why and keeps what is left to set — how many run at once, and Pause.
    private func notGitSettingsSection(_ store: ProjectDetailModel, _ view: ProjectIntegrationView,
                                       document: ProjectDocument, now: Date) -> some View {
        pageSection {
            runSettingsSummary(store, view, document: document)
                .id(Self.howItRunsAnchor)
            VStack(alignment: .leading, spacing: 4) {
                Text(RunSettings.Words(l10n).coordinator)
                Text(l10n.t(OrbitL10n.Projects.startRunNotGitCoordinator))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            atMostSetting(store, document: document)
            pauseSetting(store, document: document, main: RunSettings.defaultMainBranch, folderNotGit: true, now: now)
        } header: {
            sectionHeader(StartProject.Words(l10n).howItRuns, detail: RunSettings.HowItRunsWords(l10n).appliesFromNextTask)
        }
    }

    /// Tasks land on: while nothing has landed, the two lines to choose from, each with what choosing
    /// it means; once something has, the line it is on, locked, and why it can no longer move — said
    /// here only on a project with no Main branch row: one that has the row says it under that row,
    /// since the two lock together.
    @ViewBuilder
    private func lineSetting(_ store: ProjectDetailModel, _ view: ProjectIntegrationView,
                             document: ProjectDocument, now: Date) -> some View {
        let branch = view.projectBranchName(projectID: document.id)
        let main = RunSettings.storedMainBranch(view) ?? RunSettings.defaultMainBranch
        if view.locked {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Text(RunSettings.Words(l10n).tasksLandOn)
                    Spacer(minLength: 8)
                    Label(view.line == .main ? RunSettings.lineMain(main, l10n: l10n) : RunSettings.shortBranch(branch),
                          systemImage: "lock.fill")
                        .labelStyle(.titleAndIcon)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                if RunSettings.storedMainBranch(view) == nil {
                    Text(RunSettings.lineLocked(since: view.startedAt.flatMap { RelativeTime.ago($0, now: now) }, l10n: l10n))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text(RunSettings.Words(l10n).tasksLandOn)
                lineOption(store, view, .projectBranch, title: RunSettings.Words(l10n).lineProjectBranch,
                           branch: RunSettings.shortBranch(branch), hint: RunSettings.Words(l10n).lineProjectBranchHint)
                // While the agent pushes, no merge into main asks anybody (§10.5 O-L2): its own words.
                lineOption(store, view, .main, title: RunSettings.lineMain(main, l10n: l10n), branch: nil,
                           hint: RunSettings.lineMainHint(view, main: main, l10n: l10n))
            }
        }
    }

    /// One of the two lines, ticked when it is the one — a line nobody has decided ticks neither.
    private func lineOption(_ store: ProjectDetailModel, _ view: ProjectIntegrationView,
                            _ line: IntegrationLine, title: String, branch: String?,
                            hint: String) -> some View {
        let chosen = view.line == line
        return Button {
            Task { notice = await store.updateIntegration(RunSettings.lineWrite(view, to: line)) }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(chosen ? Color.accentColor : Color.secondary)
                VStack(alignment: .leading, spacing: 2) {
                    (Text(title).fontWeight(.semibold)
                     + Text(branch.map { " · \($0)" } ?? "").font(.orbitMono).foregroundColor(.secondary))
                    Text(hint)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(store.busy)
    }

    /// Main branch (board ③ ⑧ ⑩): which branch "main" is for this project — where its tasks start
    /// from and its work ends up — picked on the start card's sheet and written the moment it is
    /// picked, as Tasks land on is (How it runs has no Save). It locks with the line once anything
    /// has integrated, and the sentence saying why moves under it. A project with no repository has
    /// no branch to name, and no row.
    @ViewBuilder
    private func mainBranchSetting(_ store: ProjectDetailModel, _ view: ProjectIntegrationView,
                                   now: Date) -> some View {
        if let main = RunSettings.storedMainBranch(view),
           let note = RunSettings.mainBranchNote(view, since: view.startedAt.flatMap { RelativeTime.ago($0, now: now) }, l10n: l10n) {
            VStack(alignment: .leading, spacing: 4) {
                if view.locked {
                    HStack(spacing: 8) {
                        Text(RunSettings.Words(l10n).mainBranch)
                        Spacer(minLength: 8)
                        Label(main, systemImage: "lock.fill")
                            .labelStyle(.titleAndIcon)
                            .font(.orbitProse.monospaced())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                } else {
                    Button { pageSheet = .mainBranch } label: {
                        HStack(spacing: 8) {
                            Text(RunSettings.Words(l10n).mainBranch).foregroundStyle(Color.primary)
                            Spacer(minLength: 8)
                            Text(main)
                                .font(.orbitProse.monospaced())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Image(systemName: "chevron.forward")
                                .font(.orbitMeta.weight(.semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(store.busy)
                }
                Text(note)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// Delivery (§10.5 O-L1): how a finished task's work reaches main — Orbit lands it, or the agent
    /// pushes it there itself. It does not lock, and only a main line offers the agent's way: on a
    /// project branch, or a line nobody decided, it is drawn but not offered, with the reason in
    /// place of what it means. A press writes at once, as Tasks land on does; a line moved off main
    /// takes the delivery back to Orbit's in its own write (`RunSettings.lineWrite`). A server that
    /// predates it reports no mode, and draws no row.
    @ViewBuilder
    private func deliverySetting(_ store: ProjectDetailModel, _ view: ProjectIntegrationView) -> some View {
        if RunSettings.deliveryShown(view) {
            let main = RunSettings.storedMainBranch(view) ?? RunSettings.defaultMainBranch
            let current = RunSettings.delivery(of: view)
            VStack(alignment: .leading, spacing: 8) {
                Text(RunSettings.Words(l10n).delivery)
                ForEach(RunSettings.deliveryChoices(line: view.line, main: main, l10n: l10n)) { choice in
                    deliveryOption(store, view, choice, chosen: choice.mode == current)
                }
            }
            // Moving to the agent's way while a merge into main is live asks first: the waiting card
            // stays, and the reader is told so. Cancel writes nothing.
            .orbitConfirmation(RunSettings.agentPushConfirmTitle(main, l10n: l10n),
                               isPresented: Binding(get: { confirmingAgentPush != nil },
                                                    set: { if !$0 { confirmingAgentPush = nil } })) {
                Button(RunSettings.Words(l10n).agentPushConfirm) {
                    let asked = confirmingAgentPush
                    confirmingAgentPush = nil
                    if let asked {
                        Task { notice = await store.updateIntegration(RunSettings.deliveryWrite(asked, to: .agentPush)) }
                    }
                }
                Button(RunSettings.Words(l10n).agentPushCancel, role: .cancel) { confirmingAgentPush = nil }
            } message: {
                Text(RunSettings.agentPushConfirmBody(main, l10n: l10n))
            }
        }
    }

    /// One of Delivery's two ways, ticked when it is the one — and, where the line does not allow
    /// it, drawn faded and closed, saying why.
    private func deliveryOption(_ store: ProjectDetailModel, _ view: ProjectIntegrationView,
                                _ choice: RunSettings.DeliveryChoice, chosen: Bool) -> some View {
        Button {
            Task {
                if RunSettings.deliveryMayAsk(view, to: choice.mode),
                   RunSettings.mergeLive(await store.currentPromotion()) {
                    confirmingAgentPush = view
                    return
                }
                notice = await store.updateIntegration(RunSettings.deliveryWrite(view, to: choice.mode))
            }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(chosen ? Color.accentColor : Color.secondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(choice.label).fontWeight(.semibold)
                    Text(choice.hint)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
            .opacity(choice.offered ? 1 : 0.55)
        }
        .buttonStyle(.plain)
        .disabled(store.busy || !choice.offered)
    }

    /// What the coordinator does, with the start card's sentence for the line the project is on — or
    /// a project branch while none is — and for who delivers the work. Every project is Automatic, so
    /// the row has no switch: it is the one place the page says what the coordinator does
    /// (docs/mocks/all-projects-automatic ①).
    private func coordinatorSetting(_ view: ProjectIntegrationView) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(RunSettings.Words(l10n).coordinator)
            Text(RunSettings.automaticHint(view,
                                           main: RunSettings.storedMainBranch(view) ?? RunSettings.defaultMainBranch,
                                           l10n: l10n))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// At most: the number moves with each press, and one write carries where the presses stopped.
    private func atMostSetting(_ store: ProjectDetailModel, document: ProjectDocument) -> some View {
        let count = store.pendingConcurrency ?? document.maxConcurrentTasks ?? 1
        return HStack(spacing: 8) {
            Text(RunSettings.Words(l10n).atMost)
            Spacer(minLength: 8)
            Text(RunSettings.countAtATime(count, l10n: l10n))
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Stepper(RunSettings.Words(l10n).atMost, value: Binding(
                get: { count },
                set: { next in store.stepConcurrency(to: next) { notice = $0 } }),
                    in: 1...StartProject.maxConcurrentTasks)
                .labelsHidden()
                .fixedSize()
                .disabled(document.maxConcurrentTasks == nil || document.configRevision == nil)
        }
    }

    /// Pause project, or Resume project: a press, not a setting — it stops the project moving at
    /// once, and says since when it has been paused, and that it stops merges into the main branch
    /// the project stands on.
    private func pauseSetting(_ store: ProjectDetailModel, document: ProjectDocument, main: String,
                              folderNotGit: Bool = false, now: Date) -> some View {
        let paused = document.pausedAt != nil
        return VStack(alignment: .leading, spacing: 4) {
            if !paused || model.accounts.mayWork {
                Button(paused ? RunSettings.resume : RunSettings.pause) {
                    Task { notice = await store.setPaused(!paused) }
                }
                .buttonStyle(.borderless)
                .disabled(store.busy)
            }
            Text(RunSettings.pauseFootnote(pausedAt: document.pausedAt, now: now, main: main,
                                           folderNotGit: folderNotGit, l10n: l10n))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: goal

    /// The goal the owner handed over leads the page, under the title (web's `ProjectGoalCard` with `folded`): its
    /// first two lines, the last fading, and Show full goal for the rest — every block below reports on it.
    private func goalSection(_ document: ProjectDocument) -> some View {
        let goal = document.goal?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return pageSection {
            if goal.isEmpty {
                Text(ProjectPage.Words(l10n).noGoal).font(.orbitLabel).foregroundStyle(.secondary)
            } else {
                ProjectGoalText(source: goal, expanded: $goalExpanded)
            }
        } header: {
            HStack(spacing: 9) {
                Image(systemName: "scope")
                    #if os(macOS)
                    .foregroundStyle(OrbitTokens.Palette.brand)
                    #else
                    .foregroundStyle(Color.accentColor)
                    #endif
                Text(ProjectPage.Words(l10n).goalHeading)
            }
            .textCase(nil)
        }
    }

    /// Markdown held to a few lines until More, which is what a long brief costs a phone otherwise.
    private func folded(_ source: String, expanded: Binding<Bool>, height: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            MarkdownView(source: source)
                .font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(maxHeight: expanded.wrappedValue ? nil : height, alignment: .top)
                .clipped()
            Button(l10n.t(expanded.wrappedValue ? OrbitL10n.Projects.startLess : OrbitL10n.Projects.startMore)) {
                expanded.wrappedValue.toggle()
            }
                .font(.orbitLabel)
                .buttonStyle(.borderless)
        }
    }

    // MARK: task graph

    @ViewBuilder
    private func graphSection(_ store: ProjectDetailModel) -> some View {
        if let graph = store.graph.map(ProjectGraph.linked), let section = ProjectGraph.section(graph) {
            pageSection {
                switch section {
                case .card:
                    ProjectGraphCard(graph: graph, expanded: $expandedFolds, onOpenTask: openTask)
                case .empty:
                    Text(ProjectGraph.emptyNotice(l10n))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                }
            } header: {
                sectionHeader(l10n.t(OrbitL10n.Projects.projectTaskGraph),
                              detail: l10n.t(OrbitL10n.Projects.depGraphDirection))
            }
        }
    }

    // MARK: blockers

    @ViewBuilder
    private func blockersSection(_ store: ProjectDetailModel, _ document: ProjectDocument,
                                 now: Date) -> some View {
        if let blockers = document.blockers, !blockers.open.isEmpty {
            pageSection {
                ForEach(blockers.open, id: \.briefAnchor) { blocker in blockerRow(blocker, store: store, now: now) }
                if let summary = ProjectPage.blockersResolvedSummary(blockers, l10n: l10n, reader: model.teamReader) {
                    DisclosureGroup {
                        ForEach(blockers.resolved) { blocker in
                            Text(ProjectPage.blockerResolvedLine(blocker, l10n: l10n, reader: model.teamReader))
                                .font(.orbitLabel)
                                .foregroundStyle(.secondary)
                        }
                    } label: {
                        Text(summary).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                }
            } header: {
                sectionHeader(ProjectPage.Words(l10n).blockersTitle, detail: ProjectPage.blockersOpen(blockers.open.count, l10n: l10n))
            }
        }
    }

    private func blockerRow(_ blocker: ProjectBlocker, store: ProjectDetailModel, now: Date) -> some View {
        let headline = ProjectPage.blockerHeadline(blocker, l10n: l10n)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(headline.tag)
                    .font(.orbitMeta.weight(.semibold))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .foregroundStyle(headline.tone == .warning ? ProjectPalette.warningInk : ProjectPalette.tone(headline.tone))
                    .background(ProjectPalette.tone(headline.tone).opacity(0.14), in: RoundedRectangle(cornerRadius: 5))
                Text(headline.title).font(.orbitLabel.weight(.semibold)).lineLimit(1)
                Spacer(minLength: 4)
                Text(ProjectPage.blockerSince(blocker.firstSeenAt, now: now, l10n: l10n))
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            }
            HStack(alignment: .center, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    if let subject = ProjectPage.blockerSubjectLine(blocker, l10n: l10n) {
                        Text(subject).font(.orbitSubtext).lineLimit(2)
                    }
                    if let decision = ProjectPage.blockerDecision(blocker, l10n: l10n) {
                        Text(decision.question)
                            .font(.orbitSubtext.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Text(blocker.requiredAction)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if let paths = ProjectPage.blockerPathsLine(blocker.detail.paths) {
                        Text(paths).font(.orbitMeta.monospaced()).foregroundStyle(.secondary).lineLimit(1)
                    }
                    // A refused SOURCE names the code and the ref that could not be resolved, then
                    // one line per task whose runs are refused while it stands — the tasks the
                    // page already holds, named by title.
                    ForEach(ProjectPage.blockerSourceLines(blocker, titleFor: { id in
                        store.tasks.first { $0.id == id }?.title
                    }), id: \.self) { line in
                        Text(line).font(.orbitMeta).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 6)
                Button(ProjectPage.resolveBlockerPress(blocker, l10n: l10n)) {
                    resolveReason = ""
                    blockerToResolve = blocker
                }
                .font(.orbitLabel.weight(.semibold))
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
                .disabled(store.busy)
            }
        }
        .padding(.vertical, 2)
        .id(ProjectsBrief.anchor(of: blocker))
    }

    // MARK: run queue

    @ViewBuilder
    private func runQueueSection(_ store: ProjectDetailModel) -> some View {
        if let queue = store.readyQueue {
            pageSection {
                if let truncated = queue.impactTruncated {
                    let notice = ProjectPage.queueImpactTruncated(maxTasks: truncated.maxTasks, l10n: l10n)
                    Label {
                        Text("\(notice.title). \(notice.detail)")
                    } icon: {
                        Image(systemName: "exclamationmark.triangle")
                    }
                    .font(.orbitLabel)
                    .foregroundStyle(.orange)
                }
                if queue.items.isEmpty {
                    Text(ProjectPage.Words(l10n).queueEmpty).font(.orbitLabel).foregroundStyle(.secondary)
                } else {
                    ForEach(queue.items) { item in queueRow(item, store: store) }
                }
            } header: {
                sectionHeader(ProjectPage.Words(l10n).runQueueTitle, detail: ProjectPage.queueSummary(queue, l10n: l10n))
            } footer: {
                if !queue.items.isEmpty {
                    Text(ProjectPage.queueHelp(queue, l10n: l10n))
                }
            }
        }
    }

    private func queueRow(_ item: ProjectReadyToRun.Item, store: ProjectDetailModel) -> some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(item.title).font(.orbitSubtext).lineLimit(1)
                HStack(spacing: 5) {
                    queueStateMark(item.runState)
                    Text(ProjectPage.queueRowState(item, l10n: l10n))
                }
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                Text(ProjectPage.queueImpact(item, l10n: l10n))
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
            Spacer(minLength: 6)
            queueAction(item, store: store)
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private func queueStateMark(_ state: ProjectReadyToRun.RunState) -> some View {
        switch state {
        case .ready:
            Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        case .running:
            ProgressView().controlSize(.mini)
        case .queued:
            Image(systemName: "clock").foregroundStyle(Color.accentColor)
        case .paused:
            Image(systemName: "pause.circle").foregroundStyle(.orange)
        }
    }

    @ViewBuilder
    private func queueAction(_ item: ProjectReadyToRun.Item, store: ProjectDetailModel) -> some View {
        switch item.runState {
        case .ready:
            Button {
                Task { notice = await store.run(item.taskId) }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "play.fill")
                        .font(.orbitMeta.weight(.semibold))
                    Text(store.starting.contains(item.taskId) ? ProjectPage.Words(l10n).runPressStarting : ProjectPage.Words(l10n).runPress)
                }
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(Color.accentColor)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minWidth: 72, minHeight: 34)
                .background(Color.accentColor.opacity(0.08),
                            in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .fixedSize()
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .opacity(store.busy ? 0.5 : 1)
            .disabled(store.busy)
            .accessibilityLabel(l10n.t(OrbitL10n.Projects.projectRunTask, ["title": .text(item.title)]))
        case .paused where item.pausedList != nil:
            Button(ProjectPage.Words(l10n).resumeListPress) { listToResume = item }
                .font(.orbitLabel.weight(.semibold))
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
                .disabled(store.busy)
                // On the row's own button, so the panel opens against it rather than at the top of
                // the page.
                .orbitConfirmation({ $0.pausedList.map { ProjectPage.resumeListQuestion($0, l10n: l10n) } ?? "" },
                                    isPresented: Binding(get: { listToResume != nil },
                                                         set: { if !$0 { listToResume = nil } }),
                                    presenting: listToResume) { item in
                    if let list = item.pausedList {
                        Button(ProjectPage.Words(l10n).resumeListPress) {
                            Task { notice = await store.resumeList(list.id) }
                        }
                    }
                    // An alert carries no way out but its buttons — the panel this question used to
                    // be could be dismissed by tapping outside, so every alert says Cancel.
                    Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                } message: { item in
                    Text(ProjectPage.resumeListDetail(item, l10n: l10n))
                }
        case .running where item.sessionId != nil, .queued where item.sessionId != nil:
            Button(ProjectPage.Words(l10n).openRunSession) {
                if let session = item.sessionId { model.route(to: .session(session)) }
            }
            .font(.orbitLabel.weight(.semibold))
            .buttonStyle(.borderless)
        default:
            Text(ProjectPage.queueRowTag(item.runState, l10n: l10n))
                .font(.orbitMeta.weight(.semibold))
                .padding(.horizontal, 6)
                .padding(.vertical, 1)
                .foregroundStyle(.secondary)
                .background(Color.secondary.opacity(0.13), in: RoundedRectangle(cornerRadius: 5))
        }
    }

    // MARK: criteria

    private var criteriaLimit: Int {
        compact ? ProjectPage.criteriaPreviewCompact : ProjectPage.criteriaPreviewRegular
    }

    private func criteriaSection(_ store: ProjectDetailModel, _ document: ProjectDocument) -> some View {
        let criteria = document.acceptanceCriteriaItems
        let shown = criteriaExpanded ? criteria : Array(criteria.prefix(criteriaLimit))
        let confirmed = criteria.filter { $0.satisfiedBy == .confirmation }.count
        let owner = OwnerCardTranslations.ownerLanguage(model.user)
        return pageSection {
            if criteria.isEmpty {
                Text(ProjectPage.Words(l10n).noCriteria).font(.orbitLabel).foregroundStyle(.secondary)
            } else {
                Text(confirmed > 0 ? ProjectDone.acceptanceStanding(total: criteria.count, confirmed: confirmed, l10n: l10n)
                                   : ProjectPage.criteriaStanding(count: criteria.count, l10n: l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(shown) { criterion in
                    criterionRow(store, criterion,
                                 text: document.criterionText(criterion, owner: owner, showOriginal: criteriaShowOriginal),
                                 ref: document.integration?.ref,
                                 main: RunSettings.mainBranchName(document.integration?.upstreamRef))
                }
                TranslationFootView(parts: document.criteriaTranslationFoot(owner: owner,
                                                                            showOriginal: criteriaShowOriginal)) { _ in
                    criteriaShowOriginal.toggle()
                }
                if let disclosure = ProjectPage.criteriaDisclosure(total: criteria.count, limit: criteriaLimit,
                                                                   expanded: criteriaExpanded, compact: compact,
                                                                   l10n: l10n) {
                    VStack(spacing: 4) {
                        Button {
                            withAnimation { criteriaExpanded.toggle() }
                        } label: {
                            HStack(spacing: 6) {
                                Text(disclosure.press)
                                Image(systemName: criteriaExpanded ? "chevron.up" : "chevron.down")
                                    .font(.orbitMeta.weight(.semibold))
                            }
                            .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                        Text(disclosure.meta).font(.orbitMeta).foregroundStyle(.secondary)
                    }
                }
            }
            if !document.followUps.criteriaMovedOut.isEmpty {
                MovedOutLines(movedOut: document.followUps.criteriaMovedOut,
                              openProject: { model.openProject($0) })
            }
        } header: {
            sectionHeader(l10n.t(OrbitL10n.Projects.projectAcceptanceCriteria), detail: nil)
        } footer: {
            if !criteria.isEmpty {
                Text(confirmed > 0 ? ProjectDone.Words(l10n).acceptanceNoteMixed : ProjectPage.Words(l10n).criteriaOutcomeNote)
            }
        }
    }

    /// `main` is the project's main branch by name, which where met work landed says. `text` is the
    /// criterion's words as drawn (`ProjectDocument.criterionText`); everything pressed reads `criterion`.
    private func criterionRow(_ store: ProjectDetailModel, _ criterion: ProjectCriterion, text: String, ref: String?,
                              main: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            ordinalMark(criterion)
            VStack(alignment: .leading, spacing: 4) {
                Text(text).font(.orbitSubtext).fixedSize(horizontal: false, vertical: true)
                if let moved = criterion.movedFrom {
                    // Board 02 I: where it came from.
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(ProjectDone.Words(l10n).movedFrom).foregroundStyle(.secondary)
                        Button(moved.fromProjectTitle) { model.openProject(moved.fromProjectId) }.linkButtonStyle()
                        Text(ProjectDone.movedByLine(moved.movedAt, withTime: false, l10n: l10n,
                                                          movedByUserId: moved.movedByUserId, reader: model.teamReader)).foregroundStyle(.secondary)
                    }
                    .font(.orbitLabel)
                }
                if criterion.satisfiedBy == .confirmation {
                    confirmationWork(store, criterion)
                } else if let work = ProjectPage.criterionWork(criterion, integrationRef: ref, main: main, l10n: l10n) {
                    (Text(work.state).fontWeight(.semibold)
                        .foregroundColor(criterion.satisfied == true ? .green : .primary)
                     + Text(work.landing.map { " · \($0)" } ?? "")
                        .foregroundColor(work.landingFlagged ? .primary : .secondary)
                     + Text(work.landingWarning.map { " · \($0)" } ?? "").foregroundColor(.orange))
                        .font(.orbitLabel)
                    ForEach(Array(work.reasons.enumerated()), id: \.offset) { _, reason in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(reason.sentence).font(.orbitLabel).foregroundStyle(.secondary)
                            ForEach(Array(reason.heldUpBy.enumerated()), id: \.offset) { _, held in
                                Button { openTask(held.taskId) } label: {
                                    (Text(held.title).foregroundColor(.accentColor)
                                     + Text(" — \(held.action)").foregroundColor(.secondary))
                                        .font(.orbitLabel)
                                        .multilineTextAlignment(.leading)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
                if let method = criterion.verificationMethod, !method.isEmpty {
                    let open = openMethods.contains(criterion.id)
                    Button {
                        if open { openMethods.remove(criterion.id) } else { openMethods.insert(criterion.id) }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: open ? "chevron.down" : "chevron.right")
                                .font(.orbitMeta.weight(.semibold))
                            Text(ProjectPage.Words(l10n).howItsChecked)
                        }
                        .font(.orbitLabel)
                    }
                    .buttonStyle(.borderless)
                    if open {
                        Text(method)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                modeMenu(store, criterion)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("criterion-\(criterion.ordinal)")
    }

    /// A criterion met by confirmation (board 03 ⑤): its state in one sentence — who confirmed it
    /// and when, an Agent check's verdict, a check still running, a confirmation of an earlier
    /// wording, or nobody yet — what they said under it, and the owner's presses.
    @ViewBuilder
    private func confirmationWork(_ store: ProjectDetailModel, _ criterion: ProjectCriterion) -> some View {
        let row = ProjectDone.confirmationRow(criterion.confirmation, l10n: l10n, reader: model.teamReader)
        (Text(row.sentence).fontWeight(.semibold)
            .foregroundColor(row.met ? .green : row.failed || row.stale ? .red : .primary)
         + Text(row.when.map { " · \($0)" } ?? "").foregroundColor(.secondary))
            .font(.orbitLabel)
            .fixedSize(horizontal: false, vertical: true)
        if let note = row.note {
            Text(note)
                .font(.orbitLabel)
                .foregroundStyle(row.failed ? Color.red : Color.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let shots = ProjectDone.screenshotCount(row.screenshots.count, l10n: l10n) {
            Label(shots, systemImage: "photo").font(.orbitLabel).foregroundStyle(.secondary)
        }
        if row.stale, comparing.contains(criterion.id), let then = row.staleConfirmation {
            whatChanged(criterion, then: then)
        }
        HStack(spacing: 8) {
            if row.met {
                Button(ProjectDone.Words(l10n).criterionWithdraw) {
                    Task { if let refused = await store.withdrawConfirmation(criterion.id) {
                        notice = "\(ProjectDone.Words(l10n).criterionActionFailed) — \(refused)"
                    } }
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("criterion-withdraw-\(criterion.ordinal)")
            } else {
                Button(ProjectDone.confirmLabel(criterion.confirmation, l10n: l10n)) {
                    confirmingCriterion = ConfirmCriterionSubject(
                        criterionID: criterion.id, ordinal: criterion.ordinal, text: criterion.text,
                        verificationMethod: criterion.verificationMethod, revision: criterion.revision)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("criterion-confirm-\(criterion.ordinal)")
                if !row.running {
                    Button(ProjectDone.runCheckLabel(criterion.confirmation, l10n: l10n)) {
                        Task { if let refused = await store.startCriterionCheck(criterion.id) {
                            notice = "\(ProjectDone.Words(l10n).criterionActionFailed) — \(refused)"
                        } }
                    }
                    .buttonStyle(.bordered)
                }
                if row.stale {
                    let open = comparing.contains(criterion.id)
                    Button(open ? ProjectDone.Words(l10n).criterionHideChanges : ProjectDone.Words(l10n).criterionWhatChanged) {
                        if open { comparing.remove(criterion.id) } else { comparing.insert(criterion.id) }
                    }
                    .buttonStyle(.bordered)
                }
            }
            if let run = row.viewRun {
                Button(ProjectDone.Words(l10n).criterionViewRun) { model.pushConsole(run) }.buttonStyle(.bordered)
            }
            if let conversation = row.openConversation, row.met {
                Button(ProjectDone.Words(l10n).criterionOpenConversation) { model.pushConsole(conversation) }
                    .buttonStyle(.bordered)
            }
        }
        .font(.orbitLabel)
        .controlSize(.small)
        .disabled(store.busy)
    }

    /// Board 03 J's What changed: the wording that was confirmed beside the wording now.
    private func whatChanged(_ criterion: ProjectCriterion, then: CriterionConfirmationView) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 2) {
                Text(ProjectDone.criterionWordingConfirmed(then.revision, l10n: l10n))
                    .font(.orbitMeta.weight(.semibold)).foregroundStyle(.secondary)
                Text(then.criterionText ?? ProjectDone.Words(l10n).criterionWordingNotKept)
                    .strikethrough(then.criterionText != nil)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(ProjectDone.criterionWordingNow(criterion.revision ?? 0, l10n: l10n))
                    .font(.orbitMeta.weight(.semibold)).foregroundStyle(.secondary)
                Text(criterion.text)
            }
        }
        .font(.orbitLabel)
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
    }

    /// "Met by: its tasks ▾" (board 03 ③): the owner sets how a criterion is met. A change of mode
    /// is a criteria change, so the server may hold it for a decision, and then says so.
    @ViewBuilder
    private func modeMenu(_ store: ProjectDetailModel, _ criterion: ProjectCriterion) -> some View {
        OrbitMenu(align: .leading, minWidth: 260, wrapLabels: true) {
            modeOptionNode(store, criterion, .tasks, ProjectDone.Words(l10n).criterionModeTasks, ProjectDone.Words(l10n).criterionModeTasksHint)
            modeOptionNode(store, criterion, .confirmation, ProjectDone.Words(l10n).criterionModeConfirmation,
                           ProjectDone.Words(l10n).criterionModeConfirmationHint)
        } label: { _ in
            HStack(spacing: 3) {
                Text(ProjectDone.metByLabel(criterion.satisfiedBy, l10n: l10n))
                Image(systemName: "chevron.down").font(.orbitMeta.weight(.semibold))
            }
            .font(.orbitLabel)
            #if os(macOS)
            .foregroundStyle(OrbitTokens.Palette.text2)
            #endif
        }
        .fixedSize()
        .disabled(store.busy)
        .accessibilityIdentifier("criterion-mode-\(criterion.ordinal)")
        if let held = modeNotices[criterion.id] {
            Text(held).font(.orbitLabel).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func modeOptionNode(_ store: ProjectDetailModel, _ criterion: ProjectCriterion, _ mode: CriterionSatisfiedBy,
                                _ title: String, _ hint: String) -> OrbitMenuNode {
        .action(OrbitMenuAction(title, subtitle: hint, selected: mode == criterion.satisfiedBy) {
            guard mode != criterion.satisfiedBy else { return }
            Task {
                let answer = await store.setCriterionMode(criterion.id, mode)
                if let refused = answer.error { notice = "\(ProjectDone.Words(l10n).criterionModeNotChanged) — \(refused)" }
                modeNotices[criterion.id] = answer.notice
            }
        })
    }

    /// The ordinal is the row's one mark: a filled disc for met, a ring for unmet, a dashed ring for
    /// a criterion the read did not answer. Never red — a criterion nothing has met yet has failed
    /// nothing.
    private func ordinalMark(_ criterion: ProjectCriterion) -> some View {
        let mark = ProjectPage.criterionMark(criterion)
        return ZStack {
            switch mark {
            case .met:
                Circle().fill(Color.green)
            case .unmet:
                Circle().stroke(Color.primary.opacity(0.7), lineWidth: 1.5)
            case .unanswered:
                Circle().stroke(Color.secondary, style: StrokeStyle(lineWidth: 1.2, dash: [2.5, 2]))
            }
            Text("\(criterion.ordinal)")
                .font(.orbitMeta.weight(.bold))
                .foregroundStyle(mark == .met ? Color.white : Color.primary)
        }
        .frame(width: 22, height: 22)
    }

    // MARK: instructions

    private func instructionsSection(_ document: ProjectDocument) -> some View {
        pageSection {
            if let text = document.instructions?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
                folded(text, expanded: $instructionsExpanded, height: 180)
                    .id(Self.instructionsAnchor)
            } else {
                Text(ProjectPage.Words(l10n).noInstructions).font(.orbitLabel).foregroundStyle(.secondary)
                    .id(Self.instructionsAnchor)
            }
        } header: {
            sectionHeader(ProjectPage.Words(l10n).instructionsHeading, detail: nil)
        }
    }

    // MARK: tasks

    @ViewBuilder
    private func tasksSection(_ store: ProjectDetailModel, _ document: ProjectDocument) -> some View {
        let groups = ProjectPage.taskGroups(store.tasks, l10n: l10n)
        pageSection {
            if groups.isEmpty {
                Text(l10n.t(OrbitL10n.Projects.listEmpty)).font(.orbitLabel).foregroundStyle(.secondary)
                    .id(Self.tasksAnchor([]))
            }
            ForEach(groups) { group in
                groupLabel(group.heading).id(Self.tasksAnchor([group]))
                ForEach(group.tasks) { task in
                    taskRow(task, document: document, group: group)
                }
            }
            if store.nextTaskCursor != nil {
                Button {
                    Task { await store.loadMoreTasks() }
                } label: {
                    if store.loadingMoreTasks { ProgressView() } else { Text(l10n.t(OrbitL10n.Projects.projectNativeLoadMoreTasks)) }
                }
                .font(.orbitLabel)
            }
        } header: {
            sectionHeader(l10n.t(OrbitL10n.Projects.projectTasks), detail: "\(document.taskCount)")
        }
    }

    private func taskRow(_ task: ProjectTaskRow, document: ProjectDocument,
                         group: ProjectPage.TaskGroup) -> some View {
        let tags = ProjectPage.rowTags(task, heading: group.heading, ref: document.integration?.ref,
                                       upstreamRef: document.integration?.upstreamRef, l10n: l10n)
        return Button {
            // `Landing · fixing` (revision 42, §12.7): the row opens the task's own session, which has it.
            if let session = ProjectPage.fixingSessionID(task) {
                model.route(to: .session(session))
            } else {
                openTask(task.id)
            }
        } label: {
            HStack(spacing: 10) {
                ProjectGlyphMark(glyph: ProjectPage.taskGlyph(task), size: 9)
                VStack(alignment: .leading, spacing: 3) {
                    Text(task.title)
                        .font(.orbitSubtext)
                        .lineLimit(2)
                        .foregroundStyle(group.settled ? .secondary : .primary)
                    if TaskAccountHoldCopy.showsOnRow(task.accountHold, signInHold: task.hold,
                                                      running: task.workState == "RUNNING", queued: false),
                       let hold = task.accountHold {
                        TaskAccountHoldLine(hold: hold).workspace(task.assignee?.id)
                    }
                    if !tags.isEmpty || task.unmetCount > 0 || task.blocksCount > 0 {
                        HStack(spacing: 6) {
                            ForEach(Array(tags.enumerated()), id: \.offset) { _, tag in
                                Text(tag.text)
                                    .font(.orbitMeta.weight(.semibold))
                                    .lineLimit(1)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1)
                                    .foregroundStyle(ProjectPalette.tone(tag.tone))
                                    .background(ProjectPalette.tone(tag.tone).opacity(0.13),
                                                in: RoundedRectangle(cornerRadius: 5))
                            }
                            if task.unmetCount > 0 {
                                Text(l10n.t(OrbitL10n.Projects.projectRowWaits, ["count": .number(task.unmetCount)])).font(.orbitMeta).foregroundStyle(.orange)
                            }
                            if task.blocksCount > 0 {
                                Text(l10n.t(OrbitL10n.Projects.projectRowBlocks, ["count": .number(task.blocksCount)])).font(.orbitMeta).foregroundStyle(Color.accentColor)
                            }
                        }
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.forward")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// A task opens over this page: pushed on the stack the page is on, so back — the phone's swipe,
    /// the wide shells' pane — returns here. Not in Tasks, whose every-task scope is the tasks
    /// outside projects: a project's task opened there sat over a list it is not in, and back landed
    /// on that list instead of on this page.
    private func openTask(_ taskID: String) {
        model.push(.taskDetail(taskID: taskID))
    }

    // MARK: crossings

    /// Work asked across this project's line, in either direction — the account owner's to answer,
    /// and nobody else's (web's `ProjectCrossingsCard.tsx`). After the blockers, where the web draws it; drawn once
    /// the project is an end of a crossing no coordinator conversation answers, or when the read
    /// failed with nothing to show.
    @ViewBuilder
    private func crossingsSection(_ store: ProjectDetailModel) -> some View {
        if let rows = store.crossings.map(ProjectCrossings.shownOnProjectPage), !rows.isEmpty {
            pageSection {
                ForEach(ProjectCrossings.ordered(rows)) { row in
                    let asking = crossingAsk?.id == row.id
                    ProjectCrossingRow(
                        source: row,
                        confirming: asking ? crossingAsk?.decision : nil,
                        busy: store.answeringCrossing == row.id,
                        locked: store.answeringCrossing.map { $0 != row.id } ?? false,
                        refusal: asking && crossingRefusal?.id == row.id ? crossingRefusal?.refusal : nil,
                        onAsk: { decision in
                            crossingRefusal = nil
                            crossingAsk = ProjectCrossingAsk(id: row.id, decision: decision)
                        },
                        onCancel: {
                            crossingAsk = nil
                            crossingRefusal = nil
                        },
                        onAnswer: { decision in answerCrossing(row, decision, store: store) })
                }
            } header: {
                sectionHeader(ProjectCrossings.Words(l10n).title,
                              detail: ProjectCrossings.Words(l10n).waiting(ProjectCrossings.waitingCount(rows)))
            }
        } else if store.crossingsUnread {
            pageSection {
                Label(ProjectCrossings.Words(l10n).unreadable, systemImage: "exclamationmark.triangle")
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
            } header: {
                sectionHeader(ProjectCrossings.Words(l10n).title, detail: nil)
            }
        }
    }

    /// The second press: the answer goes with the key of the crossing it was given on. Taken, the
    /// question closes over the re-read row — a confirmed move reads as moved; refused, it stays
    /// open beside the door's own code and reason.
    private func answerCrossing(_ row: ProjectCrossing, _ decision: ProjectCrossingDecision,
                                store: ProjectDetailModel) {
        PlatformHaptics.tap()
        Task {
            if let refusal = await store.decideCrossing(row, decision) {
                crossingRefusal = ProjectCrossingRefusal(id: row.id, refusal: refusal)
            } else {
                crossingAsk = nil
                crossingRefusal = nil
            }
        }
    }

    // MARK: menu

    /// The header's one menu (web's `ProjectShareControls`): Copy link, Share… and Copy as Markdown, then the
    /// project's own actions (web's `projectMenuItems`), each listed only while the server would accept it — Delete
    /// project… only while nothing is filed under the project.
    private func menu(_ store: ProjectDetailModel, _ document: ProjectDocument) -> some View {
        let shareStatus = SharePanel.menuStatus(shareRead, l10n: l10n)
        let actions = ProjectPage.menuStatusActions(status: document.status, started: document.started)
        return OrbitMenu(align: .trailing, minWidth: 220) {
            OrbitMenuSection {
                // Two words for two links (docs/share-links-design.md §8). Copy Link is the signed-in
                // address, for yourself: copied, not handed to the share sheet. Share… is the public
                // read-only link, and says under itself whether one is open. Copy as Markdown needs
                // neither.
                if let url = model.projectWebURL(document.id) {
                    OrbitMenuAction(l10n.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle), systemImage: "link") {
                        PlatformPasteboard.copyString(url.absoluteString)
                        PlatformHaptics.success()
                        model.showToast(l10n.t(OrbitL10n.Settings.sharedLinksLinkCopied))
                    }
                }
                OrbitMenuAction(l10n.t(OrbitL10n.Settings.shareMenuAction), systemImage: "globe",
                                trailing: shareStatus.map { .text($0, tone: .ok) }) {
                    sharing = true
                }
                if let url = model.projectWebURL(document.id) {
                    OrbitMenuAction(l10n.t(OrbitL10n.Settings.shareCopyAsMarkdown), systemImage: "doc.plaintext") {
                        // What the page's Work overview and Tasks blocks have already read: nothing is
                        // fetched for the copy.
                        PlatformPasteboard.copyString(ShareMarkdown.project(document, link: url.absoluteString,
                                                                           buckets: store.panorama?.buckets,
                                                                           tasks: store.tasks, l10n: l10n))
                        PlatformHaptics.success()
                        model.showToast(l10n.t(OrbitL10n.Settings.shareMarkdownCopied))
                    }
                }
            }
            OrbitMenuSection {
                if actions.contains(.start) {
                    // The owner's own start needs no plan: the start card over the page, set by the default rule.
                    OrbitMenuAction(ProjectPage.MenuAction.start.label(l10n), systemImage: "play.circle") {
                        pageSheet = .start
                    }
                }
                if actions.contains(.done) {
                    // On a server with the owner's done door, the same card the coordinator's request is
                    // answered on; on an older one, the status door it had (web's `hasDoneGate`).
                    OrbitMenuAction(ProjectPage.MenuAction.done.label(l10n), systemImage: "checkmark.circle") {
                        if document.derivedDone?.counts != nil { pageSheet = .done } else { confirmingStatus = .done }
                    }
                }
                if actions.contains(.cancelled) {
                    OrbitMenuAction(ProjectPage.MenuAction.cancelled.label(l10n), systemImage: "xmark.circle") {
                        confirmingStatus = .cancelled
                    }
                }
                if actions.contains(.reopen) {
                    OrbitMenuAction(ProjectPage.MenuAction.reopen.label(l10n), systemImage: "arrow.uturn.backward.circle") {
                        confirmingStatus = .open
                    }
                }
            }
            if ProjectPage.menuOffersDelete(taskCount: document.taskCount) {
                OrbitMenuSection {
                    OrbitMenuAction(ProjectPage.MenuAction.delete.label(l10n), systemImage: "trash", role: .destructive) {
                        confirmingDelete = true
                    }
                }
            }
        } label: { isOpen in
            #if os(macOS)
            MacMenuIconTrigger(systemImage: "ellipsis", isOpen: isOpen, size: 30, cornerRadius: 10)
            #else
            Image(systemName: "ellipsis.circle")
            #endif
        }
        .disabled(store.busy)
        // Both asks are raised by this menu, so they hang off it rather than off the page: the panel
        // opens against the ⋯ that was pressed.
        .orbitConfirmation(confirmTitle, isPresented: Binding(get: { confirmingStatus != nil },
                                                              set: { if !$0 { confirmingStatus = nil } })) {
            if let status = confirmingStatus {
                Button(confirmButton(status), role: status == .cancelled ? .destructive : nil) {
                    Task { notice = await store.setStatus(status) }
                }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(confirmMessage(store))
        }
        // The one press on this page nothing undoes, so the question names the project.
        .orbitConfirmation(ProjectPage.deleteTitle(document.title, l10n: l10n), isPresented: $confirmingDelete) {
            Button(ProjectPage.Words(l10n).deleteConfirm, role: .destructive) {
                Task { notice = await store.delete() }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(ProjectPage.Words(l10n).deleteMessage)
        }
    }

    /// Whether the project has a public link open; nil when that could not be read, so the menu
    /// says nothing rather than guessing.
    private func readShareLink() async -> ShareLinkRead? {
        guard let baseURL = model.baseURL else { return nil }
        return try? await APIClient(baseURL: baseURL, tokenStore: model.tokenStore).shareLink(.project, projectID)
    }

    private var confirmTitle: String {
        let title = model.projects?.detail(projectID).document?.title
            ?? l10n.t(OrbitL10n.Projects.projectNativeThisProject)
        switch confirmingStatus {
        case .done?: return l10n.t(OrbitL10n.Projects.projectPressDoneTitle, ["project": .text(title)])
        case .cancelled?: return l10n.t(OrbitL10n.Projects.projectPressCancelTitle, ["project": .text(title)])
        case .open?: return l10n.t(OrbitL10n.Projects.projectPressReopenTitle, ["project": .text(title)])
        default: return ""
        }
    }

    private func confirmButton(_ status: ProjectStatus) -> String {
        switch status {
        case .done: return l10n.t(OrbitL10n.Projects.projectPressDone)
        case .cancelled: return l10n.t(OrbitL10n.Projects.projectPressCancel)
        default: return l10n.t(OrbitL10n.Projects.projectPressReopen)
        }
    }

    /// The web dialog's own evidence, per press: the criteria tally before recording done, the work
    /// left standing before cancelling, and what reopening does not touch.
    private func confirmMessage(_ store: ProjectDetailModel) -> String {
        switch confirmingStatus {
        case .done?:
            return ProjectDone.recordAsDoneTally(store.document, l10n: l10n)
        case .cancelled?:
            var unfinished = 0
            if let b = store.panorama?.buckets {
                unfinished = b.running + b.ready + b.blocked
                unfinished += b.awaitingVerification + b.failed
            }
            return l10n.t(OrbitL10n.Projects.projectPressCancelUnfinished, ["count": .number(unfinished)])
                + " " + l10n.t(OrbitL10n.Projects.projectNativeRunNotStopped)
        default:
            return l10n.t(OrbitL10n.Projects.projectNativeReopenBody)
        }
    }

    /// Where the page's task list begins, for the start card's "View tasks ›": the first band's
    /// heading, or the row that says there are none.
    static func tasksAnchor(_ groups: [ProjectPage.TaskGroup]) -> String {
        "project-tasks-\(groups.first?.key ?? "none")"
    }

    /// Where the Details links' How it runs and Instructions land (web's `#project-how-it-runs`, `#project-instructions`).
    static let howItRunsAnchor = "project-how-it-runs"
    static let instructionsAnchor = "project-instructions"

    /// A catalog sentence whose `<0>…</0>` part is set bold.
    private func boldTagged(_ key: String, _ args: [String: OrbitL10n.Argument] = [:]) -> Text {
        l10n.segments(key, args).reduce(Text("")) { acc, seg in
            switch seg {
            case .text(let s): return acc + Text(s)
            case .tag(_, let children):
                let inner = children.map { if case .text(let v) = $0 { return v } else { return "" } }.joined()
                return acc + Text(inner).bold()
            }
        }
    }

    private func sectionHeader(_ title: String, detail: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title)
            #if os(macOS)
            // The web's card heads set their count at the far end.
            Spacer(minLength: 8)
            #endif
            if let detail {
                Text(detail).font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .textCase(nil)
    }
}

/// The goal's Markdown held to its first two lines until Show full goal (web's `.project-goal-content.is-folded`):
/// drawn whole and clipped, so no word is cut short with an ellipsis, and the last line fades.
private struct ProjectGoalText: View {
    @Environment(\.l10n) private var l10n
    let source: String
    @Binding var expanded: Bool
    /// Two lines of the goal's prose, measured off a two-line probe so the fold follows the reader's text size.
    @State private var twoLines: CGFloat = 44

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            MarkdownView(source: source)
                .font(.orbitProse)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(maxHeight: expanded ? nil : twoLines, alignment: .top)
                .clipped()
                .mask {
                    if expanded {
                        Rectangle()
                    } else {
                        LinearGradient(stops: [.init(color: .black, location: 0.6), .init(color: .clear, location: 1)],
                                       startPoint: .top, endPoint: .bottom)
                    }
                }
                .background(alignment: .topLeading) {
                    Text(verbatim: "Goal\nGoal")
                        .font(.orbitProse)
                        .lineSpacing(ProseLayout.lineSpacing)
                        .fixedSize()
                        .hidden()
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { twoLines = $0 }
                }
            Button(ProjectPage.goalToggle(expanded: expanded, l10n: l10n)) { expanded.toggle() }
                .font(.orbitLabel)
                #if os(macOS)
                .foregroundStyle(OrbitTokens.Palette.brand)
                #endif
                .buttonStyle(.borderless)
        }
    }
}

#if os(iOS)
/// The bar's title once the page's own header has scrolled away — the session page's shape: the
/// name over a status line, centred, cut short rather than wrapped.
private struct ProjectNavTitle: View {
    @Environment(\.l10n) private var l10n
    let document: ProjectDocument

    var body: some View {
        VStack(spacing: 1) {
            Text(document.title)
                .font(.headline)
                .lineLimit(1)
                .truncationMode(.tail)
            Text("\(projectStatusLabel(document, l10n: l10n)) · "
                 + l10n.t(OrbitL10n.Projects.projectTaskCount, ["count": .number(document.taskCount)]))
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: 240)
        .clipped()
    }
}
#endif

/// The page's status tag, and the bar's status line: an open project nobody has started is "Not
/// started" (mock board3 ②) rather than reading like one that runs.
private func projectStatusLabel(_ document: ProjectDocument, l10n: OrbitL10n) -> String {
    if document.status == .open && document.started == false { return StartProject.PageWords(l10n).notStarted }
    switch document.status {
    case .open: return l10n.t(OrbitL10n.Common.statusOpen)
    case .done: return l10n.t(OrbitL10n.Common.statusCompleted)
    case .cancelled: return l10n.t(OrbitL10n.Common.statusCancelled)
    default: return document.status.label
    }
}

/// A workspace picked in Change workspace, and the `move-targets` answer it was read from (nil when
/// there was no conversation to bring).
private struct CoordinatorChangePick {
    let row: CoordinatorChangeRow
    let targets: SessionMoveTargets?
}

/// The sheets the project page puts up over itself.
private enum ProjectPageSheet: String, Identifiable {
    case openItems
    /// The owner's own "Start…".
    case start
    /// "Is this project done?" — Review on the coordinator's request, or Record as done….
    case done
    /// How it runs' main branch: the branches to pick from, and a name typed.
    case mainBranch
    /// Change workspace: where the project is coordinated from.
    case coordinatorChange

    var id: String { rawValue }
}

/// "Start…" — the start card over the project page, for a project whose coordinator has not asked
/// (D2): the same card the conversation draws (`StartProjectCard`), set by the default rule
/// (`StartProject.defaultSettings`) and pressed at the same door with no request to answer. It says
/// nothing any coordinator said: no "asked by", no suggestion, no ready check, no Chat. Web's
/// `ProjectStartDialog`. The project's sessions page opens it too, from its start row.
struct OwnerStartProjectSheet: View {
    let store: ProjectDetailModel
    /// Where the card's "View tasks ›" goes: the page's own task list, under the sheet.
    let onViewTasks: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    /// The owner's edits, once there are any; until then the default rule's settings, as the reads
    /// resolve them.
    @State private var edited: StartSettingsDraft?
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
                .toolbar { if !cardDrawn { ApprovalReviewCloseButton { dismiss() } } }
                #endif
        }
        .task { await store.loadStartCard() }
        .startReviewSheetSizing()
    }

    /// Whether the three reads the card is set from have answered, so the card is on screen.
    private var cardDrawn: Bool {
        store.document != nil && store.confirmation != nil && store.integration != nil
    }

    /// Drawn once the three reads it is set from have answered — the document, the seal, and the
    /// line the project may already be on, which the default rule keeps: a card set before the line
    /// was read would suggest one over it.
    @ViewBuilder
    private var card: some View {
        if cardDrawn, let document = store.document, let standing = store.confirmation {
            let settings = StartProject.defaultSettings(view: store.integration,
                                                        maxConcurrentTasks: document.maxConcurrentTasks,
                                                        graph: store.graph)
            let request = StartProject.ownerRequest(settings: settings,
                                                    criteriaDigest: standing.currentVersion.digest)
            let draft = edited ?? StartSettingsDraft(settings, standing: store.integration)
            StartProjectCard(
                projectID: document.id,
                projectTitle: document.title,
                askedAt: nil,
                request: request,
                criteria: document.acceptanceCriteriaItems.sorted { $0.ordinal < $1.ordinal }.map {
                    ProjectCriteriaDocument.Item(id: $0.id, ordinal: $0.ordinal, text: $0.text,
                                                 satisfied: $0.satisfied)
                },
                plan: StartProject.planView(graph: store.graph, fallbackCount: document.taskCount),
                // A project nobody coordinates yet gets its first coordinator from its start, and
                // the card says so.
                hasCoordinator: document.coordinatorSessionId != nil,
                branches: store.integration?.branches,
                lastMainBranch: store.integration?.lastMainBranch,
                draft: draft,
                // A project started at another end meanwhile is the door's to refuse, 409, and the
                // card says so over the door's words.
                standing: .live,
                onDraft: { edited = $0 },
                onStart: { await start(request, draft) },
                onViewTasks: onViewTasks,
                error: error,
                graph: store.graph)
                .modifier(AnsweredByWhoeverIsInCharge(work: model.projectWork(document.id)))
        } else if store.confirmationUnread || store.integrationUnread {
            Text(AcceptanceConfirmations.staleExplanation(nil, l10n: l10n) ?? "")
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).padding()
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// One press, one write — and the card gives way once it went through.
    private func start(_ request: ProjectStartRequest, _ draft: StartSettingsDraft) async {
        guard draft.complete else { return }
        if let refused = await store.startProject(StartProject.body(request: request, draft: draft,
                                                                    requestId: nil)) {
            error = refused
        } else {
            dismiss()
        }
    }
}

/// "Is this project done?" over the project page — Review on the coordinator's request, or the
/// owner's own Record as done… with the facts Orbit fills in — and the receipt it leaves. The same
/// card the coordinator conversation draws (`ProjectDoneCard`), pressed at the same door. Web's
/// `ProjectDoneDialog`.
private struct ProjectDoneSheet: View {
    let store: ProjectDetailModel
    /// Open, on a task holding an unmet criterion. It puts the sheet down first.
    var openTask: ((String) -> Void)? = nil
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var record: ProjectDoneRecord?
    @State private var error: String?
    /// Settings › Translation: the project's title and criteria, and the coordinator's judgment and
    /// gaps, flip back to the words they were written in.
    @State private var showOriginal = false

    var body: some View {
        NavigationStack {
            card
                .environment(\.inApprovalReview, true)
                .environment(\.dismissApprovalReview, { dismiss() })
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ApprovalReviewCloseButton { dismiss() } }
                #else
                .toolbar { if store.document == nil { ApprovalReviewCloseButton { dismiss() } } }
                #endif
        }
        .task { await store.loadDoneCard() }
    }

    @ViewBuilder
    private var card: some View {
        if let document = store.document {
            let subject = document.doneSubject
            let row = ProjectDone.live(openItems: store.openItems, status: document.status.rawValue)
            let escalated = row == nil && store.openItems?.recordAsDone != nil
            let digest = store.confirmation?.currentVersion.digest
            let owner = OwnerCardTranslations.ownerLanguage(model.user)
            ProjectDoneCard(
                // Drawn translated; Record as done sends `row`'s own request, as written.
                subject: subject.shown(owner: owner, showOriginal: showOriginal),
                request: row?.shownDoneRequest(owner: owner, showOriginal: showOriginal),
                askedAt: row?.waitingSince,
                confirmedAt: store.confirmation?.confirmation?.confirmedAt,
                confirmedById: store.confirmation?.confirmation?.confirmedById,
                openItems: ProjectDone.openItemsCount(store.openItems),
                running: ProjectDone.runningCount(subject),
                record: record,
                sealRead: row?.doneRequest != nil || (digest != nil && store.doneCheck != nil),
                error: error ?? store.doneCheckError,
                doneCheck: store.doneCheck,
                onRecord: { await recordDone(subject, row: row, digest: digest) },
                onNotYet: (row != nil || escalated) ? notYet(row) : nil,
                onAskCoordinatorToLand: document.coordinatorSessionId != nil ? askToLand(row) : nil,
                onCancel: { dismiss() },
                escalated: escalated,
                ownerInitiated: row == nil,
                coordinatorEnded: document.coordinatorSessionId == nil,
                onReopen: { await reopen() },
                followUps: ProjectDoneFollowUpActions(
                    openTask: openTask,
                    move: { key, body in await store.moveCriterion(key, body) },
                    openProjects: { model.projects?.projects ?? [] },
                    confirm: { id, body in await store.confirmCriterion(id, body) },
                    upload: { data, name, mime in
                        try await store.uploadConfirmationShot(data, filename: name, mimeType: mime)
                    }),
                translationFoot: OwnerCardTranslations.doneCardFoot(subject: subject, request: row, owner: owner,
                                                                    showOriginal: showOriginal),
                onFlipTranslation: { showOriginal.toggle() },
                notYetRefused: store.doneDeclineRefusedUntranslated,
                onNotYetAsWritten: (row != nil || escalated) ? notYet(row, sendAsWritten: true) : nil)
                .modifier(AnsweredByWhoeverIsInCharge(work: model.projectWork(document.id)))
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// One press, one write: the request it answers and that request's seal — or, unasked, the seal
    /// standing now — and the gaps the card shows. The card turns into its receipt.
    private func recordDone(_ subject: ProjectDoneSubject, row: ProjectOpenItemRow?,
                            digest: String?) async {
        guard let body = ProjectDone.body(subject: subject, requestID: row?.itemId,
                                          request: row?.doneRequest, currentDigest: digest) else { return }
        switch await store.recordDone(body) {
        case .success(let done):
            record = done
            error = nil
        case .failure(let refused):
            error = refused.message
        }
    }

    /// "Not yet…", on a coordinator request or Orbit's RECORD_AS_DONE escalation: the note goes,
    /// and the sheet gives way.
    private func notYet(_ row: ProjectOpenItemRow?, sendAsWritten: Bool = false) -> (String) async -> Bool {
        return { note in
            if let refused = await store.declineDone(itemID: row?.itemId, note: note, sendAsWritten: sendAsWritten) {
                error = refused
                return false
            }
            if store.doneDeclineRefusedUntranslated != nil { return false }
            dismiss()
            return true
        }
    }

    /// 1-tap "Ask coordinator ›" inside ON_PROJECT_BRANCH findings.
    private func askToLand(_ row: ProjectOpenItemRow?) -> () async -> Bool {
        return {
            if let refused = await store.declineDone(itemID: row?.itemId, note: "") {
                error = refused
                return false
            }
            dismiss()
            return true
        }
    }

    /// Reopen project, from the receipt.
    private func reopen() async {
        if let refused = await store.setStatus(.open) {
            error = refused
        } else {
            record = nil
            dismiss()
        }
    }
}

// A row's Brief anchor as its ForEach identity: on the Mac a ScrollViewReader finds a row by the
// ForEach's id, which hides an `.id(_:)` set inside the row, so `scrollTo("blocker-…")` found nothing.
private extension ProjectBlocker {
    var briefAnchor: String { ProjectsBrief.anchor(of: self) }
}

private extension ProjectOpenItemRow {
    var briefAnchor: String { ProjectsBrief.anchor(of: self) ?? itemId }
}

private extension View {
    /// Grouped cards on iOS, the platform's plain inset list on macOS.
    @ViewBuilder func projectPageListStyle() -> some View {
        #if os(iOS)
        self.listStyle(.insetGrouped)
            .headerProminence(.increased)
        #else
        self.listStyle(.inset)
        #endif
    }
}
