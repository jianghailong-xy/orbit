#if os(macOS)
import SwiftUI
import OrbitKit

/// The Mac's Following page as the web draws it (`FollowingPage.tsx`, board row "Following"): the
/// title and an explanatory line, Active / Needs attention / Triggered history tabs with counts, then
/// a card per watch — what it waits for, anything that went wrong, the targets as links, progress or
/// the result, updated, then, expires — with Pause, Stop and Details. Details opens the watch's record
/// in the detail column. A card is filed under the tab the web files it under
/// (`WatchProjection.cardGroups`). The page heads itself at the web's 32pt side padding, as Projects
/// and Tasks do. iPhone keeps `FollowingListView`'s rows.
struct FollowingMacPage: View {
    @Environment(AppModel.self) private var model
    let store: WatchesModel
    @State private var tab: Tab = .active

    enum Tab: CaseIterable {
        case active, attention, history

        var label: String {
            switch self {
            case .active: return "Active"
            case .attention: return "Needs attention"
            case .history: return "Triggered history"
            }
        }

        var empty: String {
            switch self {
            case .active:
                return "Nothing is being followed right now. Follow a session or a task from its page, or have an agent wait on work for you."
            case .attention:
                return "Nothing needs attention. A watch lands here when it stops without triggering, loses access to a target, or fails to deliver."
            case .history:
                return "No watch has ended yet."
            }
        }

        var group: WatchGroup {
            switch self {
            case .active: return .active
            case .attention: return .needsAttention
            case .history: return .history
            }
        }
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let grouped = WatchProjection.cardGroups(store.watches)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    head
                    tabs(grouped)
                    let shown = grouped[tab.group] ?? []
                    if shown.isEmpty {
                        Text(tab.empty)
                            .font(.orbitListTitle)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 16).padding(.vertical, 32)
                            .frame(maxWidth: .infinity)
                    } else {
                        VStack(spacing: 10) {
                            ForEach(shown) { watch in
                                WatchCardMac(store: store, watch: watch, now: context.date)
                            }
                        }
                    }
                }
                .frame(maxWidth: 920, alignment: .leading)
                .padding(.horizontal, OrbitTokens.Space.pageSide)
                // The shell starts the page at the web's 24pt above it (`MacPagePanel.webPageLift`).
                .padding(.bottom, 24)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// `.following-head`: the title, then the line under it at the page's 14pt on a 22pt line, so it
    /// wraps where the web's does.
    private var head: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(AppSection.following.title)
                .font(.orbitPageTitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .frame(height: 31)
                .accessibilityAddTraits(.isHeader)
            Text("What you and your sessions are waiting on. A watch waits on the server, so nothing stays running in the background.")
                .font(.orbitListTitle)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .lineSpacing(5)
                .padding(.vertical, 2.5)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// `.following-tabs`: a muted track on 12pt corners; the picked tab is a raised white one, semibold.
    private func tabs(_ grouped: [WatchGroup: [Watch]]) -> some View {
        HStack(spacing: 2) {
            ForEach(Tab.allCases, id: \.self) { item in
                let count = grouped[item.group]?.count ?? 0
                let alert = item == .attention && count > 0
                Button { tab = item } label: {
                    HStack(spacing: 6) {
                        Text(item.label).font(.orbitListTitle)
                        Text("\(count)")
                            .font(.orbitDiffLine)
                            .foregroundStyle(alert ? Color.white : OrbitTokens.Palette.text3)
                            .padding(.horizontal, alert ? 6 : 0)
                            .background(alert ? WatchCardInk.error : Color.clear, in: Capsule())
                    }
                    .fontWeight(tab == item ? .semibold : .regular)
                    .foregroundStyle(tab == item ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2)
                    .padding(.horizontal, 12)
                    .frame(height: 32)
                    .background {
                        if tab == item {
                            RoundedRectangle(cornerRadius: 10)
                                .fill(OrbitTokens.Palette.bgBase)
                                .shadow(color: .black.opacity(0.1), radius: 1.5, y: 1)
                        }
                    }
                    .contentShape(RoundedRectangle(cornerRadius: 10))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2)
        .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: 12))
        .fixedSize()
    }
}

/// The watch card's colours that the shared palette has no token for: index.css `--success*`, `--error*`,
/// `--warning`, `--bg-subtle`, and the danger button's `--orbit-control-error` (ui/foundation.css).
private enum WatchCardInk {
    static let success = ink(0x1A7F37, 0x4AC26B)
    static let successBg = Color(light: rgb(0xE8F6EC), dark: rgb(0x2EA121).opacity(0.18))
    static let successBorder = Color(light: rgb(0xB6E7C4), dark: rgb(0x2EA121).opacity(0.35))
    static let error = ink(0xCF3B35, 0xF0837B)
    static let errorBg = Color(light: rgb(0xFDECEB), dark: rgb(0xF54A45).opacity(0.16))
    static let errorBorder = Color(light: rgb(0xFFCCC7), dark: rgb(0xF54A45).opacity(0.38))
    static let warning = ink(0xC2710C, 0xE0A23B)
    static let warningBg = Color(light: rgb(0xFFF4E6), dark: rgb(0xFA8C16).opacity(0.15))
    static let warningBorder = Color(light: rgb(0xFFD591), dark: rgb(0xFA8C16).opacity(0.38))
    static let bgSubtle = ink(0xFAFBFC, 0x252528)
    static let controlError = ink(0xF54A45, 0xCF726C)

    private static func ink(_ light: UInt32, _ dark: UInt32) -> Color { Color(light: rgb(light), dark: rgb(dark)) }

    private static func rgb(_ value: UInt32) -> Color {
        Color(red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255,
              blue: Double(value & 0xFF) / 255)
    }
}

/// `.orbit-button` at the card's small size: 24 high on 6pt corners, the page's 14pt. Pause is the framed
/// default, Resume the brand's filled one, Stop the danger one: red words in a red frame.
private struct WatchCardButtonStyle: ButtonStyle {
    enum Kind { case bordered, primary, danger }
    let kind: Kind

    func makeBody(configuration: Configuration) -> some View {
        WatchCardButtonBody(configuration: configuration, kind: kind)
    }
}

private struct WatchCardButtonBody: View {
    let configuration: ButtonStyle.Configuration
    let kind: WatchCardButtonStyle.Kind
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: OrbitTokens.Radius.row)
        configuration.label
            .font(.orbitListTitle)
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(ink)
            .padding(.horizontal, 8)
            .frame(height: 24)
            .background(kind == .primary ? OrbitTokens.Palette.brand : OrbitTokens.Palette.bgBase, in: shape)
            .overlay(shape.strokeBorder(edge))
            .opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.45)
            .contentShape(shape)
    }

    private var ink: Color {
        switch kind {
        case .bordered: return OrbitTokens.Palette.text1
        case .primary: return .white
        case .danger: return WatchCardInk.controlError
        }
    }

    private var edge: Color {
        switch kind {
        case .bordered: return OrbitTokens.Palette.border
        case .primary: return OrbitTokens.Palette.brand
        case .danger: return WatchCardInk.controlError
        }
    }
}

/// `.watch-targets`: the targets side by side, 10pt apart, wrapping onto further lines 2pt apart, each
/// line as tall as a row of the card (19pt). A name wider than the row is cut to it.
private struct WatchTargetsFlow: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: rows.map(\.width).max() ?? 0,
                      height: rows.map(\.height).reduce(0, +) + 2 * CGFloat(max(0, rows.count - 1)))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(subviews, width: bounds.width) {
            var x = bounds.minX
            for item in row.items {
                subviews[item.index].place(at: CGPoint(x: x, y: y + (row.height - item.size.height) / 2),
                                           anchor: .topLeading, proposal: ProposedViewSize(item.size))
                x += item.size.width + 10
            }
            y += row.height + 2
        }
    }

    private struct Row {
        var items: [(index: Int, size: CGSize)] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var rows = [Row()]
        for index in subviews.indices {
            var size = subviews[index].sizeThatFits(.unspecified)
            if size.width > width { size = subviews[index].sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            if !rows[rows.count - 1].items.isEmpty, rows[rows.count - 1].width + 10 + size.width > width {
                rows.append(Row())
            }
            let last = rows.count - 1
            rows[last].width += (rows[last].items.isEmpty ? 0 : 10) + size.width
            rows[last].height = max(rows[last].height, size.height, 19)
            rows[last].items.append((index: index, size: size))
        }
        return rows
    }
}

/// One watch as the web's `WatchCard`: a header (state badge, what it waits for, created), what went
/// wrong when something did, a table of labelled rows, and a footer with the controls.
private struct WatchCardMac: View {
    @Environment(AppModel.self) private var model
    let store: WatchesModel
    let watch: Watch
    let now: Date
    @State private var busy = false
    @State private var errorText: String?
    @State private var confirmingStop = false
    /// "+N more" was pressed: the Watching row names every target.
    @State private var showsEveryTarget = false

    var body: some View {
        let problem = WatchProjection.cardProblem(for: watch)
        let shown = showsEveryTarget ? watch.targets.count : min(watch.targets.count, WatchProjection.shownTargets)
        return VStack(alignment: .leading, spacing: 0) {
            header
            if let problem { banner(problem) }
            VStack(alignment: .leading, spacing: 5) {
                row("Watching") {
                    WatchTargetsFlow {
                        ForEach(0..<shown, id: \.self) { index in target(watch.targets[index]) }
                        if shown < watch.targets.count {
                            Button(WatchProjection.moreTargets(watch.targets.count - shown)) { showsEveryTarget = true }
                                .buttonStyle(.plain)
                                .font(.orbitLabel)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                        }
                    }
                }
                row(WatchProjection.cardProgressLabel(for: watch)) {
                    if let result = WatchProjection.cardResult(for: watch) {
                        Text(result)
                    } else {
                        HStack(spacing: 8) {
                            RoundedRectangle(cornerRadius: 3).fill(OrbitTokens.Palette.fillMuted)
                                .frame(width: 90, height: 6)
                                .overlay(alignment: .leading) {
                                    RoundedRectangle(cornerRadius: 3).fill(OrbitTokens.Palette.successSolid)
                                        .frame(width: 90 * WatchProjection.cardProgressFraction(for: watch), height: 6)
                                }
                            Text(WatchProjection.cardProgress(for: watch))
                        }
                    }
                }
                row("Updated") {
                    Text(WatchProjection.cardLastChange(for: watch, now: now))
                        + Text(" · \(WatchProjection.cardChecked(for: watch, now: now))")
                            .foregroundStyle(OrbitTokens.Palette.text3)
                }
                row("Then") {
                    Text(WatchProjection.action(for: watch, observerTitle: observerTitle)) + delivery
                }
                if let expiry = WatchProjection.cardExpiry(for: watch, now: now) {
                    row(expiry.label) {
                        Text(expiry.text)
                            .foregroundStyle(expiry.soon ? WatchCardInk.warning : OrbitTokens.Palette.text1)
                            .fontWeight(expiry.soon ? .semibold : .regular)
                            + Text(" · \(expiry.date)").foregroundStyle(OrbitTokens.Palette.text3)
                    }
                }
                if let errorText { Text(errorText).font(.orbitMeta).foregroundStyle(.red) }
            }
            .font(.orbitListSubtitle)
            .foregroundStyle(OrbitTokens.Palette.text1)
            .padding(.horizontal, 14)
            .padding(.bottom, 10)
            Divider().overlay(OrbitTokens.Palette.borderSubtle)
            footer
        }
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card)
            .strokeBorder(problem.map { problemTone($0).edge } ?? OrbitTokens.Palette.border))
        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card))
        .orbitConfirmation("Stop watching?", isPresented: $confirmingStop) {
            Button("Stop", role: .destructive) { run(.stop) }
            Button("Keep watching", role: .cancel) {}
        } message: {
            Text(WatchProjection.stopWarning(for: watch))
        }
    }

    /// `.watch-card-head`: the state pill, what the watch waits for, and how old it is.
    private var header: some View {
        HStack(alignment: .top, spacing: 10) {
            statePill.padding(.top, 1)
            Text(WatchProjection.cardCondition(for: watch))
                .font(.orbitListTitle.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text1)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(WatchProjection.cardAge(for: watch, now: now))
                .font(.orbitLabel)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .fixedSize()
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .padding(.bottom, 8)
    }

    /// `.watch-problem`: what went wrong, in the tone's colours on the web's 19pt and 17.5pt lines,
    /// under the heading. The card's frame takes the tone's edge too.
    private func banner(_ problem: WatchProjection.CardProblem) -> some View {
        let tone = problemTone(problem)
        let shape = RoundedRectangle(cornerRadius: 8)
        return VStack(alignment: .leading, spacing: 1) {
            Text(problem.title)
                .font(.orbitListSubtitle.weight(.semibold))
                .foregroundStyle(tone.ink)
                .frame(minHeight: 19)
            if let detail = problem.detail {
                Text(detail)
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .frame(minHeight: 17.5)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 11)
        .padding(.vertical, 9)
        .background(tone.fill, in: shape)
        .overlay(shape.strokeBorder(tone.edge))
        .padding(.horizontal, 14)
        .padding(.bottom, 10)
    }

    /// The web's `.tone-error` and `.tone-warning`.
    private func problemTone(_ problem: WatchProjection.CardProblem) -> (ink: Color, fill: Color, edge: Color) {
        switch problem.tone {
        case .error: return (WatchCardInk.error, WatchCardInk.errorBg, WatchCardInk.errorBorder)
        case .warning: return (WatchCardInk.warning, WatchCardInk.warningBg, WatchCardInk.warningBorder)
        }
    }

    /// The Then row's second half, `.watch-delivery-state`: how the latest delivery went, green once it
    /// was delivered and red when it was not.
    private var delivery: Text {
        guard let latest = WatchProjection.cardDelivery(for: watch, now: now) else { return Text("") }
        let ink: Color
        switch latest.tone {
        case .delivered: ink = WatchCardInk.success
        case .failed: ink = WatchCardInk.error
        case .plain: ink = OrbitTokens.Palette.text1
        }
        return Text(" · \(latest.text)").foregroundStyle(ink)
    }

    /// `.watch-state`: a dot and the state's word in the tone's colour, in a framed capsule.
    private var statePill: some View {
        let tone = stateTone
        return HStack(spacing: 5) {
            Circle().fill(tone.ink).frame(width: 6, height: 6)
            Text(stateBadge).font(.orbitCaps).foregroundStyle(tone.ink)
        }
        .padding(.horizontal, 9)
        .frame(height: 20)
        .background(tone.fill, in: Capsule())
        .overlay(Capsule().strokeBorder(tone.edge))
        .fixedSize()
    }

    private var footer: some View {
        HStack(spacing: 6) {
            ForEach(WatchStateMachine.controls(for: watch.state).filter { $0 != .view && $0 != .edit }, id: \.self) { control in
                Button(control.title) { control == .stop ? (confirmingStop = true) : run(control) }
                    .buttonStyle(WatchCardButtonStyle(kind: control == .stop ? .danger : control == .resume ? .primary : .bordered))
                    .disabled(busy)
            }
            Spacer()
            Button("Details") { model.selectedWatchID = watch.id }
                .buttonStyle(.plain)
                .font(.orbitLabel)
                .foregroundStyle(OrbitTokens.Palette.text2)
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(WatchCardInk.bgSubtle)
    }

    /// One `.watch-facts` row: a 92pt caps label, then the fact, on the card's 19pt line.
    private func row<Content: View>(_ label: String, @ViewBuilder _ content: () -> Content) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label.uppercased())
                .font(.orbitCaps)
                .tracking(0.44)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(width: 92, alignment: .leading)
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(minHeight: 19)
    }

    /// `.watch-target`: the kind, the name as a link, and the watch's word for it: green once it met
    /// the condition. A deleted target is named as deleted, struck through.
    private func target(_ target: WatchTarget) -> some View {
        let name = WatchProjection.cardTargetName(target, name: target.targetTitle ?? fallbackName(target))
        let gone = target.state == .gone
        return HStack(spacing: 5) {
            Text(target.targetKind == .session ? "Session" : "Task")
                .font(.orbitTargetKind)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .padding(.horizontal, 5)
                .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(OrbitTokens.Palette.border))
            if let route = route(target) {
                Button { model.route(to: route) } label: {
                    Text(name).foregroundStyle(OrbitTokens.Palette.brand).lineLimit(1)
                }
                .buttonStyle(.plain)
            } else {
                Text(name)
                    .strikethrough(gone)
                    .foregroundStyle(gone ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
                    .lineLimit(1)
            }
            Text(WatchProjection.targetStateWord(target.state).lowercased())
                .font(.orbitBadge)
                .foregroundStyle(target.state == .satisfied ? WatchCardInk.success : OrbitTokens.Palette.text3)
        }
    }

    private func route(_ target: WatchTarget) -> Route? {
        guard target.state != .gone else { return nil }
        switch target.targetKind {
        case .session: return .session(target.targetResourceId)
        case .task: return .task(target.targetResourceId)
        case .unknown: return nil
        }
    }

    private func fallbackName(_ target: WatchTarget) -> String? {
        switch target.targetKind {
        case .session: return model.session(id: target.targetResourceId)?.title
        case .task: return model.tasks?.item(target.targetResourceId)?.title
        case .unknown: return nil
        }
    }

    /// The web's `STATE_COPY` labels.
    private var stateBadge: String {
        switch watch.state {
        case .active, .unknown: return "Watching"
        case .paused: return "Paused"
        case .matched: return "Triggered"
        case .expired: return "Expired"
        case .cancelled: return "Stopped"
        case .revoked: return "Access lost"
        case .unresolvable: return "Unresolvable"
        }
    }

    /// The web's `.watch-state.tone-*`: live, paused, met, ended, failed.
    private var stateTone: (ink: Color, fill: Color, edge: Color) {
        switch watch.state {
        case .active, .unknown:
            return (OrbitTokens.Palette.brand, OrbitTokens.Palette.brandTint, OrbitTokens.Palette.brandBorder)
        case .paused:
            return (OrbitTokens.Palette.text2, OrbitTokens.Palette.bgSunken, OrbitTokens.Palette.border)
        case .matched:
            return (WatchCardInk.success, WatchCardInk.successBg, WatchCardInk.successBorder)
        case .expired, .cancelled:
            return (OrbitTokens.Palette.text3, OrbitTokens.Palette.bgSunken, OrbitTokens.Palette.borderSubtle)
        case .revoked, .unresolvable:
            return (WatchCardInk.error, WatchCardInk.errorBg, WatchCardInk.errorBorder)
        }
    }

    private var observerTitle: String? {
        guard let id = watch.observerSessionId else { return nil }
        return model.session(id: id)?.title
    }

    private func run(_ control: WatchControl) {
        busy = true
        errorText = nil
        Task {
            errorText = await store.perform(control, on: watch)
            busy = false
        }
    }
}
#endif
