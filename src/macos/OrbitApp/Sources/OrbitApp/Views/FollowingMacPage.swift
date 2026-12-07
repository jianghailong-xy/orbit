#if os(macOS)
import SwiftUI
import OrbitKit

/// The Mac's Following page as the web draws it (`FollowingPage.tsx`, board row "Following"): an
/// explanatory line, Active / Needs attention / Triggered history tabs with counts, then a card per
/// watch — what it waits for, the target as a link, progress, updated, then, expires — with Pause,
/// Stop and Details. Details opens the watch's record in the detail column. The page's title is the
/// panel header's (`MacPageHeader`). iPhone keeps `FollowingListView`'s rows.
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

        func holds(_ group: WatchGroup) -> Bool {
            switch (self, group) {
            case (.active, .active), (.attention, .needsAttention), (.history, .history): return true
            default: return false
            }
        }
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let watches = store.watches
            let grouped = Dictionary(grouping: watches) { WatchProjection.group(of: $0, now: context.date) }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text("What you and your sessions are waiting on. A watch waits on the server, so nothing keeps running in the background.")
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                    tabs(grouped)
                    let shown = watches.filter { tab.holds(WatchProjection.group(of: $0, now: context.date)) }
                    if shown.isEmpty {
                        Text(tab.empty)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .padding(.vertical, 24)
                    } else {
                        VStack(spacing: 10) {
                            ForEach(shown) { watch in
                                WatchCardMac(store: store, watch: watch, now: context.date)
                            }
                        }
                    }
                }
                .frame(maxWidth: 920, alignment: .leading)
                .padding(.horizontal, OrbitTokens.Space.paneGutter)
                .padding(.bottom, 24)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func tabs(_ grouped: [WatchGroup: [Watch]]) -> some View {
        HStack(spacing: 2) {
            ForEach(Tab.allCases, id: \.self) { item in
                let count = WatchGroup.allCases.filter { item.holds($0) }.map { grouped[$0]?.count ?? 0 }.reduce(0, +)
                Button { tab = item } label: {
                    HStack(spacing: 6) {
                        Text(item.label).font(.orbitListTitle)
                        Text("\(count)")
                            .font(.orbitMeta)
                            .foregroundStyle(item == .attention && count > 0 ? Color.orange : OrbitTokens.Palette.text3)
                    }
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .background(tab == item ? OrbitTokens.Palette.bgBase : Color.clear,
                                in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row))
                    .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row)
                        .stroke(tab == item ? OrbitTokens.Palette.border : Color.clear))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row + 3))
        .fixedSize()
    }
}

/// One watch as the web's `WatchCard`: a header (state badge, what it waits for, created), a table of
/// labelled rows, and a footer with the controls.
private struct WatchCardMac: View {
    @Environment(AppModel.self) private var model
    let store: WatchesModel
    let watch: Watch
    let now: Date
    @State private var busy = false
    @State private var errorText: String?
    @State private var confirmingStop = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                header
                ForEach(watch.targets.indices, id: \.self) { index in
                    row("Watching") { target(watch.targets[index]) }
                }
                row("Progress") {
                    let progress = WatchProgress(watch.targets)
                    HStack(spacing: 10) {
                        Capsule().fill(OrbitTokens.Palette.fillMuted)
                            .frame(width: 90, height: 4)
                            .overlay(alignment: .leading) {
                                Capsule().fill(OrbitTokens.Palette.brand)
                                    .frame(width: 90 * (progress.live == 0 ? 0 : CGFloat(progress.met) / CGFloat(progress.live)),
                                           height: 4)
                            }
                        Text(WatchProjection.progress(for: watch)).font(.orbitListTitle)
                    }
                }
                row("Updated") {
                    Text(updated).font(.orbitListTitle)
                }
                row("Then") {
                    Text(WatchProjection.action(for: watch, observerTitle: observerTitle)).font(.orbitListTitle)
                }
                if let expires = WatchProjection.expiresIn(for: watch, now: now) {
                    row("Expires") { Text(expires).font(.orbitListTitle) }
                }
                ForEach(WatchProjection.attention(for: watch, now: now).indices, id: \.self) { index in
                    Text(WatchProjection.attention(for: watch, now: now)[index].text)
                        .font(.orbitMeta).foregroundStyle(Color.orange)
                }
                if let errorText { Text(errorText).font(.orbitMeta).foregroundStyle(.red) }
            }
            .padding(14)
            Divider().overlay(OrbitTokens.Palette.borderSubtle)
            footer
        }
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel).stroke(OrbitTokens.Palette.border))
        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel))
        .orbitConfirmation("Stop watching?", isPresented: $confirmingStop) {
            Button("Stop", role: .destructive) { run(.stop) }
            Button("Keep watching", role: .cancel) {}
        } message: {
            Text(WatchProjection.stopWarning(for: watch))
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text(stateBadge)
                .font(.orbitMeta.weight(.medium))
                .foregroundStyle(WatchStateMachine.isLive(watch.state) ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(WatchStateMachine.isLive(watch.state) ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.fillMuted,
                            in: Capsule())
            Text(title).font(.orbitListTitle.weight(.semibold)).lineLimit(1)
            Spacer(minLength: 8)
            if let created = RelativeTime.format(watch.createdAt, now: now) {
                Text("created \(created)").font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text3)
            }
        }
    }

    private var footer: some View {
        HStack(spacing: 6) {
            ForEach(WatchStateMachine.controls(for: watch.state).filter { $0 != .view && $0 != .edit }, id: \.self) { control in
                Button(control.title) { control == .stop ? (confirmingStop = true) : run(control) }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .tint(control == .stop ? .red : nil)
                    .disabled(busy)
            }
            Spacer()
            Button("Details") { model.selectedWatchID = watch.id }
                .buttonStyle(.plain)
                .font(.orbitMeta)
                .foregroundStyle(OrbitTokens.Palette.text2)
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(OrbitTokens.Palette.bgHover.opacity(0.6))
    }

    private func row<Content: View>(_ label: String, @ViewBuilder _ content: () -> Content) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text(label.uppercased())
                .font(.orbitCaps)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(width: 104, alignment: .leading)
            content()
            Spacer(minLength: 0)
        }
    }

    private func target(_ target: WatchTarget) -> some View {
        let name = WatchProjection.targetTitle(kind: target.targetKind, id: target.targetResourceId,
                                               name: target.targetTitle ?? fallbackName(target))
        return HStack(spacing: 6) {
            Text(target.targetKind == .session ? "Session" : "Task")
                .font(.orbitTargetKind)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .padding(.horizontal, 5).padding(.vertical, 1)
                .overlay(RoundedRectangle(cornerRadius: 3).stroke(OrbitTokens.Palette.border))
            if let route = route(target) {
                Button { model.route(to: route) } label: {
                    Text(name).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.brand).lineLimit(1)
                }
                .buttonStyle(.plain)
            } else {
                Text(name).font(.orbitListTitle).lineLimit(1)
            }
            Text(WatchProjection.targetStateWord(target.state).lowercased())
                .font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text3)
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

    /// "When the task finishes": the condition's sentence, led by "When".
    private var title: String {
        let condition = WatchProjection.condition(watch.predicate, targetCount: WatchProgress(watch.targets).live)
        guard let first = condition.first else { return WatchProjection.headline(for: watch) }
        return "When " + first.lowercased() + condition.dropFirst()
    }

    private var stateBadge: String {
        switch watch.state {
        case .active, .unknown: return "Watching"
        case .paused: return "Paused"
        case .matched: return "Matched"
        case .expired: return "Expired"
        case .cancelled: return "Stopped"
        case .revoked: return "Revoked"
        case .unresolvable: return "Unresolvable"
        }
    }

    private var updated: String {
        let changed = RelativeTime.format(watch.updatedAt, now: now).map { "Last change \($0)" } ?? "No change yet"
        return "\(changed) · \(WatchProjection.checked(for: watch, now: now))"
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
