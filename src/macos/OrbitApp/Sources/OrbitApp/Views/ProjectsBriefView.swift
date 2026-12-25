import SwiftUI
import OrbitKit

/// Which of the rest line's two kinds of project All projects is filtered to.
enum BriefRestFilter: Hashable {
    case movedToday
    case quiet
}

enum BriefRestLogic {
    /// The OPEN projects with nothing waiting on the owner that fall in `filter`: what the rest line
    /// counted, and what All projects lists once it is pressed.
    static func projectIDs(_ input: BriefInput, _ filter: BriefRestFilter) -> Set<String> {
        Set(input.projects
            .filter { $0.items.isEmpty && ProjectsBrief.movedToday($0, now: input.now) == (filter == .movedToday) }
            .map(\.id))
    }
}

/// The Brief: the Projects section's default view (contract §13, board docs/mocks/projects-brief). Every
/// owner-facing item of every OPEN project as a row of equal weight, in two groups, longest wait first;
/// the rest of the projects in one line; then a closing line. Every word and every order is OrbitKit's
/// (`ProjectsBrief`), which the web's and Android's fixture holds it to.
///
/// Read-only: each button opens the review surface the item already has — its row on the project page,
/// "Is this project done?", or the coordinator conversation — and nothing is approved from here.
struct ProjectsBriefView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let store: ProjectsModel
    let now: Date
    /// Phone width: the short buttons, the severity beside the label, the coordinator press in the menu.
    var compact = false
    /// How a press opens a project page on the iPhone and iPad shells.
    var rowNavigation: SessionRowNavigation = .selection
    /// The rest line's presses: All projects, filtered.
    let showAllProjects: (BriefRestFilter) -> Void

    @State private var notice: String?

    var body: some View {
        ProjectsBriefContent(
            input: store.briefInput(now: now, language: OwnerCardTranslations.ownerLanguage(model.user)),
            compact: compact, press: press, rest: showAllProjects,
            retry: { Task { await store.load() } })
        .task {
            store.briefShown = true
            await store.loadBriefReads()
        }
        .onDisappear { store.briefShown = false }
        .alert(l10n.t(OrbitL10n.Projects.projectNativeNoticeTitle), isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
            Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { notice = nil }
        } message: {
            Text(notice ?? "")
        }
    }

    /// Open what the row names (contract §13.5): its row on the project page, or the project's
    /// coordinator conversation — onto the start card for a start request.
    private func press(_ target: BriefTarget) {
        switch target {
        case .projectPage(let projectID, let anchor):
            model.projectPageAnchor = (projectID, anchor)
            openProjectPage(projectID)
        case .coordinator(let projectID, let intent):
            let detail = store.detail(projectID)
            Task {
                switch await detail.openCoordinator() {
                case .success(let opened):
                    model.openProjectCoordinator(sessionID: opened.sessionId, agentID: opened.workspaceId,
                                                 focusStartCard: intent == "start-project")
                case .failure(let error):
                    notice = error.message
                }
            }
        }
    }

    private func openProjectPage(_ projectID: String) {
        #if os(macOS)
        model.openProject(projectID)
        #else
        switch rowNavigation {
        case .push: model.push(.projectDetail(projectID: projectID))
        case .selection: model.selectedProjectID = projectID
        }
        #endif
    }
}

/// Filter and in-place expansion state for `ProjectsBriefContent`.
struct BriefFilterState: Equatable {
    /// The many state's chip: nil is All.
    var chip: BriefItemKind?
    /// Groups whose Show all was pressed.
    var showingAll: Set<BriefGroup> = []
    /// Rows whose "+N more" was pressed, by group and project.
    var expanded: Set<String> = []

    mutating func selectChip(_ kind: BriefItemKind?) {
        chip = kind
        showingAll.removeAll()
        expanded.removeAll()
    }

    func activeKind(in view: BriefView) -> BriefItemKind? {
        guard let chip, let chips = view.chips, chips.contains(where: { $0.kind == chip }) else {
            return nil
        }
        return chip
    }

    func resolved(for input: BriefInput, l10n: OrbitL10n = OrbitL10n(.en)) -> (view: BriefView, activeKind: BriefItemKind?, projects: [BriefProject], groups: [BriefGroupView]) {
        let view = ProjectsBrief.view(input, l10n: l10n)
        let active = activeKind(in: view)
        let projects = active.map { kind in
            input.projects.map { project in
                var project = project
                project.items = project.items.filter { $0.kind == kind }
                return project
            }
        } ?? input.projects
        let groups = active == nil ? view.groups : ProjectsBrief.view(
            BriefInput(projects: projects, now: input.now, checkedAt: input.checkedAt,
                       refreshFailed: input.refreshFailed, checkedClock: input.checkedClock),
            l10n: l10n).groups
        return (view, active, projects, groups)
    }
}

/// The Brief as drawn from its input: no reads and no navigation of its own, so the screenshots can
/// draw it from the shared fixture.
struct ProjectsBriefContent: View {
    @Environment(\.l10n) private var l10n
    let input: BriefInput
    var compact = false
    let press: (BriefTarget) -> Void
    let rest: (BriefRestFilter) -> Void
    let retry: () -> Void

    @State private var filter = BriefFilterState()

    var body: some View {
        let state = filter.resolved(for: input, l10n: l10n)
        let view = state.view
        let projects = state.projects
        let groups = state.groups
        // Refresh failed: what was last true stays on the page, dimmed under the warning bar.
        let strength = view.banner == nil ? 1 : 0.7

        VStack(alignment: .leading, spacing: compact ? 14 : 18) {
            if let banner = view.banner { bannerLine(banner) }
            head(view).opacity(strength)
            if let chips = view.chips { chipRow(chips, activeKind: state.activeKind).opacity(strength) }
            ForEach(groups) { group in
                groupBlock(group, projects: projects, now: input.now).opacity(strength)
            }
            VStack(alignment: .leading, spacing: 10) {
                if let rest = view.rest {
                    rule
                    restLine(rest)
                }
                if view.rest == nil, !groups.isEmpty { rule }
                closingLine(view)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: head

    private func bannerLine(_ banner: BriefView.Banner) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle")
            Text(banner.text)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            Button(banner.action, action: retry)
                .buttonStyle(.borderless)
                .foregroundStyle(BriefPalette.amber)
        }
        .font(.orbitLabel)
        .foregroundStyle(BriefPalette.amber)
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(BriefPalette.amber.opacity(0.12), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(BriefPalette.amber.opacity(0.35)))
    }

    private func head(_ view: BriefView) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(view.headline)
                .foregroundStyle(view.state == .zero ? BriefPalette.text1 : BriefPalette.amber)
            if let subline = view.subline {
                Text(subline)
                    .foregroundStyle(view.state == .zero ? BriefPalette.text2 : BriefPalette.text1)
            }
        }
        .font(BriefPalette.headline)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func chipRow(_ chips: [BriefChip], activeKind: BriefItemKind?) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(chips) { item in
                    let on = item.kind == activeKind
                    Button { filter.selectChip(item.kind) } label: {
                        Text(item.label)
                            .font(.orbitLabel)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .foregroundStyle(on ? BriefPalette.brand : BriefPalette.text2)
                            .background(on ? BriefPalette.brand.opacity(0.14) : Color.clear, in: Capsule())
                            .overlay(Capsule().strokeBorder(on ? BriefPalette.brand.opacity(0.5) : BriefPalette.rule))
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
        }
    }

    // MARK: groups

    private func groupBlock(_ group: BriefGroupView, projects: [BriefProject], now: String) -> some View {
        let all = filter.showingAll.contains(group.group)
        let rows = all ? ProjectsBrief.rowsUncapped(projects, group: group.group, now: now, l10n: l10n) : group.rows
        let uncapped = ProjectsBrief.rowsUncapped(projects, group: group.group, now: now, l10n: l10n)
        return VStack(alignment: .leading, spacing: 0) {
            groupHead(group, cut: !all && group.showAll != nil)
            ForEach(rows) { row in
                rule
                if !all, row.moreCount > 0, filter.expanded.contains(key(group.group, row.projectId)) {
                    ForEach(uncapped.filter { $0.projectId == row.projectId }) { one in
                        if one.id != row.id { rule }
                        rowView(one, group: group.group)
                    }
                } else {
                    rowView(row, group: group.group)
                }
            }
            if let showAll = group.showAll, !all {
                rule
                Button(showAll) { filter.showingAll.insert(group.group) }
                    .buttonStyle(.plain)
                    .font(.orbitLabel)
                    .foregroundStyle(BriefPalette.brand)
                    .padding(.vertical, 10)
            }
        }
    }

    static func groupNoteText(_ group: BriefGroupView, compact: Bool, cut: Bool,
                              l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard !compact || cut else { return nil }
        return cut ? ProjectsBrief.firstShown(l10n: l10n) : ProjectsBrief.groupNote(group.group, l10n: l10n)
    }

    private func groupHead(_ group: BriefGroupView, cut: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(group.title)
                .font(.orbitSubtext.weight(.semibold))
                .foregroundStyle(BriefPalette.text1)
            Text(group.count.formatted())
                .font(.orbitMeta.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(BriefPalette.text2)
                .padding(.horizontal, 6)
                .padding(.vertical, 1)
                .background(BriefPalette.rule, in: Capsule())
            if let note = Self.groupNoteText(group, compact: compact, cut: cut, l10n: l10n) {
                Text(note)
                    .font(.orbitMeta)
                    .foregroundStyle(BriefPalette.text3)
                    .lineLimit(1)
            }
        }
        .padding(.bottom, 8)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func key(_ group: BriefGroup, _ projectID: String) -> String { "\(group.rawValue):\(projectID)" }

    @ViewBuilder
    private func rowView(_ row: BriefRow, group: BriefGroup) -> some View {
        if compact { compactRow(row, group: group) } else { wideRow(row, group: group) }
    }

    private func wideRow(_ row: BriefRow, group: BriefGroup) -> some View {
        let context = Self.contextWithSeverity(row)
        return HStack(alignment: .center, spacing: 14) {
            Text(row.kindLabel)
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(BriefPalette.kind(row.kind))
                .frame(width: 84, alignment: .leading)
            VStack(alignment: .leading, spacing: 3) {
                Text(row.question)
                    .font(.orbitSubtext.weight(.semibold))
                    .foregroundStyle(BriefPalette.text1)
                    .fixedSize(horizontal: false, vertical: true)
                // The context and its "+N more" on one line when they fit, the link under it when not:
                // the wait is never the part cut off.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 0) {
                        Text(context)
                            .foregroundStyle(BriefPalette.text2)
                        if let more = row.more {
                            Text(" · ").foregroundStyle(BriefPalette.text2)
                            moreButton(more, row: row, group: group)
                        }
                    }
                    .fixedSize()
                    VStack(alignment: .leading, spacing: 3) {
                        Text(context)
                            .foregroundStyle(BriefPalette.text2)
                        if let more = row.more { moreButton(more, row: row, group: group) }
                    }
                }
                .font(.orbitLabel)
                .lineLimit(1)
            }
            Spacer(minLength: 8)
            if let secondary = row.secondary, let target = row.secondaryTarget {
                Button(secondary) { press(target) }
                    .buttonStyle(.plain)
                    .font(.orbitLabel)
                    .foregroundStyle(BriefPalette.text2)
            }
            Button { press(row.target) } label: {
                Text(row.button)
                    .font(.orbitLabel.weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .foregroundStyle(BriefPalette.brand)
                    .background(BriefPalette.brand.opacity(0.12), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(BriefPalette.brand.opacity(0.45)))
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .fixedSize()
        }
        .padding(.vertical, 11)
        .padding(.horizontal, 4)
    }

    /// The wide row's context line with a blocker's severity word in red, as the web draws it; a
    /// phone-width row has the word beside its red label instead.
    static func contextWithSeverity(_ row: BriefRow) -> AttributedString {
        var context = AttributedString(row.context)
        if let severity = row.severity, let word = context.range(of: severity, options: .backwards) {
            context[word].foregroundColor = BriefPalette.red
        }
        return context
    }

    private func compactRow(_ row: BriefRow, group: BriefGroup) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(row.severity.map { "\(row.kindLabel) · \($0.uppercased())" } ?? row.kindLabel)
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(BriefPalette.kind(row.kind))
            Text(row.question)
                .font(.orbitSubtext.weight(.semibold))
                .foregroundStyle(BriefPalette.text1)
                .fixedSize(horizontal: false, vertical: true)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(ProjectsBrief.compactContext(row))
                    .font(.orbitLabel)
                    .foregroundStyle(BriefPalette.text2)
                    .lineLimit(2)
                Spacer(minLength: 6)
                Button(row.buttonCompact) { press(row.target) }
                    .buttonStyle(.borderless)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(BriefPalette.brand)
                    .fixedSize()
            }
            if let more = row.more {
                moreButton(more, row: row, group: group).font(.orbitLabel)
            }
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
        .contextMenu {
            if let secondary = row.secondary, let target = row.secondaryTarget {
                Button(secondary) { press(target) }
            }
        }
        .accessibilityActions {
            if let secondary = row.secondary, let target = row.secondaryTarget {
                Button(secondary) { press(target) }
            }
        }
    }

    private func moreButton(_ more: String, row: BriefRow, group: BriefGroup) -> some View {
        Button(more) { filter.expanded.insert(key(group, row.projectId)) }
            .buttonStyle(.plain)
            .foregroundStyle(BriefPalette.brand)
    }

    // MARK: rest and closing

    private func restLine(_ line: BriefView.Rest) -> some View {
        HStack(spacing: 16) {
            if let moved = line.movedToday {
                Button(moved) { rest(.movedToday) }.buttonStyle(.plain)
            }
            if let quiet = line.quiet {
                Button(quiet) { rest(.quiet) }.buttonStyle(.plain)
            }
        }
        .font(.orbitLabel)
        .foregroundStyle(BriefPalette.brand)
    }

    private func closingLine(_ view: BriefView) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(view.closing)
            Spacer(minLength: 8)
            Text(view.checked)
                .foregroundStyle(BriefPalette.text3)
        }
        .font(.orbitLabel)
        .foregroundStyle(BriefPalette.text2)
    }

    private var rule: some View {
        Rectangle().fill(BriefPalette.rule).frame(height: 1)
    }
}

/// The Brief's colours: the web's tokens on the Mac, the system's on the iPhone and iPad.
enum BriefPalette {
    #if os(macOS)
    static let text1 = OrbitTokens.Palette.text1
    static let text2 = OrbitTokens.Palette.text2
    static let text3 = OrbitTokens.Palette.text3
    static let brand = OrbitTokens.Palette.brandStrong
    static let rule = OrbitTokens.Palette.borderSubtle
    static var headline: Font { .orbitBriefHeadline }
    #else
    static let text1 = Color.primary
    static let text2 = Color.secondary
    static let text3 = Color(uiColor: .tertiaryLabel)
    static let brand = Color.accentColor
    static let rule = Color(uiColor: .separator)
    static let headline = Font.headline
    #endif
    static let amber = ProjectPalette.warningInk
    static let red = Color(light: Color(red: 0.84, green: 0.19, blue: 0.16), dark: Color(red: 0.94, green: 0.45, blue: 0.42))

    /// The label's colour: blockers, escalations, spend fuses and unconfirmed landings red, start requests the brand's, everything else amber.
    static func kind(_ kind: BriefItemKind) -> Color {
        switch kind {
        case .blocker, .escalated, .fusePaused, .landedWithoutConfirmation: return red
        case .startRequest: return brand
        default: return amber
        }
    }
}
