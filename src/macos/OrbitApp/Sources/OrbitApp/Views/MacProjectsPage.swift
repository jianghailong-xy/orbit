#if os(macOS)
import SwiftUI
import OrbitKit

/// The Mac's projects index, drawn as the web's `/projects` page: the title with History and New project, the search
/// field, All / Running / Ready over the open projects, then the lanes with their rows. Which lane a project sits in
/// and the order inside it are OrbitKit's (`ProjectAttention`), as on the phone.
struct MacProjectsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let store: ProjectsModel

    private enum OpenView: Hashable { case all, running, ready }
    /// The Projects page's two views: the Brief (the default) and All projects (contract §13).
    private enum Tab: Hashable { case brief, all }
    @State private var tab = Tab.brief
    /// The Brief's rest line pressed: All projects shows only that kind of project.
    @State private var restFilter: BriefRestFilter?
    @State private var query = ""
    @State private var openView = OpenView.all
    /// Nil is the open projects; otherwise History's Completed or Cancelled.
    @State private var history: ProjectStatus?
    @State private var folded: Set<ProjectAttentionSection> = []

    var body: some View {
        // "2m ago" and the quiet-work lanes are relative to now: redraw between fetches.
        TimelineView(.periodic(from: .now, by: 60)) { context in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    toolbar
                    if showsBrief {
                        brief(now: context.date)
                    } else {
                        rows(now: context.date)
                    }
                }
                .frame(maxWidth: 900)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, OrbitTokens.Space.pageSide)
                .padding(.bottom, 24)
            }
        }
        .environment(\.workScope, store.workScope)
        .task { await store.load() }
        // A search is over every project: it reads All projects.
        .onChange(of: query) { if !query.isEmpty { tab = .all } }
    }

    private var showsBrief: Bool { history == nil && tab == .brief }

    @ViewBuilder private func brief(now: Date) -> some View {
        if store.loadState.hasLoaded {
            ProjectsBriefView(store: store, now: now) { filter in
                restFilter = filter
                openView = .all
                tab = .all
            }
            .padding(.top, 18)
        } else {
            placeholder
                .frame(maxWidth: .infinity)
                .padding(.top, 48)
        }
    }

    /// Brief / All projects <n>, beside the title.
    private var tabs: some View {
        let open = store.projects.filter { $0.status == .open }.count
        return MacSegmented(options: [MacSegmented<Tab>.Option(value: .brief, label: l10n.t(OrbitL10n.Projects.briefTab)),
                                      MacSegmented<Tab>.Option(value: .all, label: l10n.t(OrbitL10n.Projects.briefAllProjectsTab),
                                                               count: open)],
                            selection: tab) { tab = $0; if $0 == .brief { restFilter = nil } }
            .fixedSize()
    }

    // MARK: header

    private var toolbar: some View {
        VStack(alignment: .leading, spacing: 12) {
            // The pre-bar head starts 30pt into the white panel, with the search field 11pt under it.
            VStack(alignment: .leading, spacing: 11) {
                HStack(spacing: 4) {
                    Text(AppSection.projects.title(l10n: l10n))
                        .font(.orbitPageTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .accessibilityAddTraits(.isHeader)
                    if history == nil {
                        tabs.padding(.leading, 14)
                    }
                    Spacer(minLength: 12)
                    PageAccountChip()
                    Button(l10n.t(history == nil ? OrbitL10n.Projects.projectHistory : OrbitL10n.Projects.projectOpenProjects)) { history = history == nil ? .done : nil }
                        .buttonStyle(MacWebButtonStyle(kind: .text))
                    Button(action: newProject) {
                        Label(l10n.t(OrbitL10n.Projects.projectNew), systemImage: "plus")
                    }
                    .buttonStyle(MacWebButtonStyle(kind: .primary))
                }
                // The 44pt band, centred on the web's 32pt head row.
                .frame(height: MacChromeLayout.panelHeaderHeight)
                .padding(.vertical, -(MacChromeLayout.panelHeaderHeight - 32) / 2)
                .padding(.top, 25 + 5)
                ProjectScopeBar(store: store)
                MacSearchField(prompt: l10n.t(OrbitL10n.Projects.projectSearchPlaceholder), text: $query)
            }
            if !showsBrief {
                HStack(spacing: 12) {
                    Text(l10n.t(history == nil ? OrbitL10n.Projects.projectOpenProjects : OrbitL10n.Projects.projectHistoryHeading))
                        .font(.orbitSidebarGroup)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .frame(minWidth: 88, alignment: .leading)
                    filter
                        .frame(width: 360)
                    if history == nil, let restFilter { restChip(restFilter) }
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.bottom, 6)
    }

    @ViewBuilder private var filter: some View {
        if let history {
            MacSegmented(options: [MacSegmented<ProjectStatus>.Option(value: .done, label: l10n.t(OrbitL10n.Common.statusCompleted)),
                                   MacSegmented<ProjectStatus>.Option(value: .cancelled, label: l10n.t(OrbitL10n.Common.statusCancelled))],
                         selection: history, equalWidths: true) { self.history = $0 }
        } else {
            let open = store.listed.filter { $0.status == .open }
            let running = open.filter(isWorking).count
            let ready = open.filter { !isWorking($0) && $0.buckets.ready > 0 }.count
            MacSegmented(options: [MacSegmented<OpenView>.Option(value: .all, label: l10n.t(OrbitL10n.Projects.projectScopeAll)),
                                   MacSegmented<OpenView>.Option(value: .running, label: l10n.t(OrbitL10n.Projects.projectNativeScopeRunning, ["count": .number(running)])),
                                   MacSegmented<OpenView>.Option(value: .ready, label: l10n.t(OrbitL10n.Projects.projectNativeScopeReady, ["count": .number(ready)]))],
                         selection: openView, equalWidths: true) { openView = $0 }
        }
    }

    /// What All projects is filtered to from the Brief's rest line, and the way to drop it.
    private func restChip(_ filter: BriefRestFilter) -> some View {
        Button { restFilter = nil } label: {
            HStack(spacing: 6) {
                Text(l10n.t(filter == .movedToday ? OrbitL10n.Projects.briefRestMovedChip : OrbitL10n.Projects.briefRestQuietChip))
                Image(systemName: "xmark")
            }
            .font(.orbitFine)
            .foregroundStyle(OrbitTokens.Palette.brandStrong)
            .padding(.horizontal, 9)
            .frame(height: 24)
            .background(OrbitTokens.Palette.brandTint, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(l10n.t(filter == .movedToday ? OrbitL10n.Projects.briefRestMovedClearLabel : OrbitL10n.Projects.briefRestQuietClearLabel))
    }

    /// The web's `projectIsWorking`: tasks running, or its coordinator working.
    private func isWorking(_ project: ProjectSummary) -> Bool {
        project.buckets.running > 0 || project.coordinatorActivity?.working == true
    }

    /// The web's New project: a new conversation in the first workspace whose machine is online, else the machines.
    private func newProject() {
        let workspace = model.orderedAgents.first { !(model.agents?.runnerIsOffline($0.runnerId) ?? true) }
        guard let workspace else {
            model.selectedSection = .runners
            return
        }
        model.selectedSection = .agents
        model.selectedAgentID = workspace.id
        model.newSessionInCurrentAgent()
        // The web's `?intent=project`: the same new session, framed as the start of a project.
        model.projectDraftIntent = model.composingAgentSession
    }

    // MARK: rows

    private var matches: [ProjectSummary] {
        let needle = query.trimmingCharacters(in: .whitespaces)
        let rest = restFilter.map { filter in
            BriefRestLogic.projectIDs(store.briefInput(now: Date(), language: nil), filter)
        }
        return store.listed.filter { project in
            if history == nil, let rest, !rest.contains(project.id) { return false }
            if let history {
                guard project.status == history else { return false }
            } else {
                guard project.status == .open else { return false }
                if openView == .running, !isWorking(project) { return false }
                if openView == .ready, isWorking(project) || project.buckets.ready == 0 { return false }
            }
            return needle.isEmpty || project.title.localizedCaseInsensitiveContains(needle)
                || (project.goal ?? "").localizedCaseInsensitiveContains(needle)
        }
    }

    @ViewBuilder private func rows(now: Date) -> some View {
        let found = matches
        let groups = ProjectAttention.sections(found, now: now).filter { !$0.projects.isEmpty }
        if found.isEmpty {
            placeholder
                .frame(maxWidth: .infinity)
                .padding(.top, 48)
        } else {
            ForEach(groups) { group in
                // History's own filter already names the lane: the web draws it as one flat list.
                if history == nil { head(group) }
                if history != nil || !folded.contains(group.section) {
                    ForEach(group.projects) { project in
                        MacProjectRow(project: project, now: now, showsStatus: history == nil) {
                            model.openProject(project.id)
                        }
                        Divider().overlay(OrbitTokens.Palette.borderSubtle)
                    }
                }
            }
        }
    }

    private func head(_ group: ProjectAttentionGroup) -> some View {
        let isFolded = folded.contains(group.section)
        // The web's group head: its words 26pt over the rule under them, the rule 52pt under the tabs (owner ruling F).
        return VStack(spacing: 13) {
            HStack(spacing: 9) {
                Text(group.section.title)
                    .font(.orbitNote.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text(group.projects.count.formatted())
                    .font(.orbitFine.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 1)
                    .background(OrbitTokens.Palette.fillMuted, in: Capsule())
                Text(group.section.note)
                    .font(.orbitFine)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Button {
                    if isFolded { folded.remove(group.section) } else { folded.insert(group.section) }
                } label: {
                    HStack(spacing: 6) {
                        Text(l10n.t(isFolded ? OrbitL10n.Projects.projectSectionExpand : OrbitL10n.Projects.projectSectionCollapse))
                        Image(systemName: isFolded ? "chevron.down" : "chevron.up")
                    }
                    .font(.orbitFine)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 2)
            Divider().overlay(OrbitTokens.Palette.borderSubtle)
        }
        .padding(.top, 17)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var placeholder: some View {
        switch LoadFailureLogic.presentation(store.loadState, isEmpty: store.listed.isEmpty) {
        case .loading:
            ProgressView()
        case .failed:
            VStack(spacing: 10) {
                Text(l10n.t(OrbitL10n.Projects.projectNativeListLoadFailed))
                Button(l10n.t(OrbitL10n.Common.retry)) { Task { await store.load() } }
                    .buttonStyle(MacWebButtonStyle())
            }
        case .empty, .content:
            VStack(spacing: 10) {
                Text(query.isEmpty ? (history == nil ? model.accounts.nothingShared("project", in: store.workScope) ?? l10n.t(OrbitL10n.Projects.projectNoneOpen) : l10n.t(OrbitL10n.Projects.projectNativeNoProjectsHere))
                     : l10n.t(OrbitL10n.Projects.projectNativeNoSearchMatch))
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                if !query.isEmpty {
                    Button(l10n.t(OrbitL10n.Projects.projectClearSearch)) { query = "" }.buttonStyle(MacWebButtonStyle())
                }
            }
        }
    }
}

/// One project, as the web's row: the title with its chip and status, the goal on one line, the meter with its
/// counts, and when it last moved over how many tasks it holds.
private struct MacProjectRow: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    let project: ProjectSummary
    let now: Date
    let showsStatus: Bool
    let open: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: open) {
            HStack(spacing: 16) {
                // The web's row: the goal's line 25pt under the title's, "N tasks" 22pt under when it moved.
                VStack(alignment: .leading, spacing: 7) {
                    head
                    TeamRowLine(standing: project.standing)
                    Text(goal)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                meter
                    .frame(width: 196)
                VStack(alignment: .trailing, spacing: 6) {
                    Text(activity)
                        .font(.orbitLabel)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                    Text(l10n.t(OrbitL10n.Projects.projectTaskCount, ["count": .number(project.taskCount)]))
                        .font(.orbitBadge)
                        .foregroundStyle(OrbitTokens.Palette.text4)
                }
                .lineLimit(1)
                .frame(width: 78, alignment: .trailing)
                TeamRowMark(standing: project.standing)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 11)
            .background(hovering ? OrbitTokens.Palette.bgHover : Color.clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }

    private var head: some View {
        HStack(spacing: 8) {
            Text(project.title)
                .font(.orbitListTitle.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text1)
                .lineLimit(1)
            if let chip = ProjectAttention.chip(of: project, now: now, l10n: l10n) {
                let warning = chip.tone == .warning
                badge(chip.text, ink: warning ? ProjectPalette.warningInk : OrbitTokens.Palette.brandStrong,
                      fill: warning ? OrbitTokens.Palette.warningSolid.opacity(0.14) : OrbitTokens.Palette.brandTint)
            }
            if let line = ProjectAttention.integrationChip(of: project) {
                Label(line.text, systemImage: line.isBranch ? "arrow.triangle.branch" : "arrow.down.to.line")
                    .labelStyle(.titleAndIcon)
                    .font(.orbitFine)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
            }
            if showsStatus {
                badge(statusTag, ink: OrbitTokens.Palette.brandStrong,
                      fill: OrbitTokens.Palette.brandTint)
            }
            if let provenance = project.doneProvenance(reader: app?.teamReader, l10n: l10n) {
                Text(provenance)
                    .font(.orbitFine)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
            }
        }
    }

    private func badge(_ text: String, ink: Color, fill: Color) -> some View {
        Text(text)
            .font(.orbitBadge.weight(.semibold))
            .lineLimit(1)
            .foregroundStyle(ink)
            .padding(.horizontal, 7)
            .frame(height: 20)
            .background(fill, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
    }

    private var goal: String {
        let words = OwnerConfirmations.plainText(project.goal)
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespaces)
        return words.isEmpty ? l10n.t(OrbitL10n.Projects.projectNoGoal) : words
    }

    private var activity: String {
        guard let at = project.lastActivityAt, let elapsed = RelativeTime.elapsed(at, now: now) else {
            return l10n.t(OrbitL10n.Projects.projectNoActivity)
        }
        if let date = RelativeTime.parse(at), now.timeIntervalSince(date) < 10 { return l10n.t(OrbitL10n.Projects.projectNativeJustNow) }
        return l10n.t(OrbitL10n.Projects.projectNativeAgo, ["span": .text(elapsed)])
    }

    /// The row's status badge, in capitals as the web draws it.
    private var statusTag: String {
        switch project.status {
        case .open: return l10n.t(OrbitL10n.Projects.projectStatusTagOpen)
        case .done: return l10n.t(OrbitL10n.Projects.projectStatusTagDone)
        case .cancelled: return l10n.t(OrbitL10n.Projects.projectStatusTagCancelled)
        default: return project.status.rawValue.uppercased()
        }
    }

    private var lanes: [(glyph: ProjectPage.Glyph, value: Int, color: Color)] {
        let b = project.buckets
        return [(.disc, b.running, ProjectPalette.running),
                (.triangle, b.ready, ProjectPalette.ready),
                (.square, b.blocked + b.awaitingVerification, ProjectPalette.waiting),
                (.cross, ProjectAttention.failedTaskCount(project), ProjectPalette.failed),
                (.check, b.done, ProjectPalette.done),
                (.slash, b.cancelled, ProjectPalette.cancelled)]
            .filter { $0.value > 0 }
    }

    private var meter: some View {
        VStack(alignment: .leading, spacing: 6) {
            ProjectMeter(segments: lanes.map { (value: $0.value, color: $0.color) }, height: 6)
            HStack(spacing: 11) {
                ForEach(Array(lanes.enumerated()), id: \.offset) { _, lane in
                    HStack(spacing: 4) {
                        ProjectGlyphMark(glyph: lane.glyph, size: 8)
                        Text(lane.value.formatted()).monospacedDigit()
                    }
                }
            }
            .font(.orbitFine)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .lineLimit(1)
        }
    }
}
#endif
