import SwiftUI
import OrbitKit

/// The pages past the sheet's first: the workspace list and one workspace's sessions.
enum SharePage: Hashable {
    case workspaces
    case sessions
}

/// "Add to Orbit" (board docs/mocks/share-to-orbit-new-session-first/01-board.html, panels A, C and D):
/// the shared items, then the workspace, then what to do in it: New session or one of its sessions.
/// Nothing is selected: each row hands off at once, and the person writes in the composer Orbit
/// opens on. The workspace and All sessions rows push their pages. SwiftUI only: the macOS Share-menu
/// extension hosts it too, with the title on top, Cancel at the bottom and pages switched in place.
struct ShareView: View {
    @Environment(\.l10n) private var l10n
    @Bindable var model: ShareModel
    var onCancel: () -> Void
    var onDone: () -> Void

    #if os(macOS)
    @State private var macPage: SharePage?
    #else
    @State private var path: [SharePage] = []
    #endif

    var body: some View {
        #if os(macOS)
        macBody
        #else
        phoneBody
        #endif
    }

    #if os(macOS)
    /// A Share-menu popover has no navigation bar: a page shows in place under a Back button. A
    /// hand-off that reached the app closes the popover at once; only one that did not shows the done state.
    private var macBody: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !isDone {
                HStack(spacing: 6) {
                    if macPage != nil {
                        Button { leave() } label: { Image(systemName: "chevron.left") }
                            .buttonStyle(.borderless)
                            .accessibilityLabel(l10n.t(OrbitL10n.Common.back))
                    }
                    Text(macPage.map(title) ?? l10n.t(OrbitL10n.Common.addToOrbit)).font(.headline)
                }
                .padding([.horizontal, .top], 16).padding(.bottom, 4)
            }
            if let macPage, !isDone {
                page(macPage)
            } else {
                content
            }
            if !isDone {
                Divider()
                HStack {
                    Spacer()
                    Button(l10n.t(OrbitL10n.Common.cancel), action: onCancel).keyboardShortcut(.cancelAction)
                }
                .padding(12)
            }
        }
        .frame(width: 420, height: 480)
        .onChange(of: model.phase) { _, phase in
            if case .done(_, true) = phase { onDone() }
        }
    }
    #endif

    #if !os(macOS)
    private var phoneBody: some View {
        NavigationStack(path: $path) {
            content
                .navigationTitle(l10n.t(OrbitL10n.Common.addToOrbit))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if !isDone {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(l10n.t(OrbitL10n.Common.cancel), action: onCancel)
                        }
                    }
                }
                .navigationDestination(for: SharePage.self) { p in
                    page(p)
                        .navigationTitle(title(p))
                        .navigationBarTitleDisplayMode(.inline)
                }
        }
        .onChange(of: model.phase) { _, phase in
            if phase == .opened { onDone() }
        }
    }
    #endif

    private var isDone: Bool {
        if case .done = model.phase { return true }
        return false
    }

    private func push(_ p: SharePage) {
        #if os(macOS)
        macPage = p
        #else
        path.append(p)
        #endif
    }

    private func leave() {
        model.workspaceQuery = ""
        #if os(macOS)
        macPage = nil
        #else
        if !path.isEmpty { path.removeLast() }
        #endif
    }

    private func title(_ p: SharePage) -> String {
        switch p {
        case .workspaces: return l10n.t(OrbitL10n.Common.shareWorkspace)
        case .sessions: return model.workspace?.name ?? l10n.t(OrbitL10n.Common.addToOrbit)
        }
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading, .opened:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        case .done(let title, let notified):
            DoneView(title: title, notified: notified, onDone: onDone)
        default:
            if model.snapshot == nil {
                SignedOutView()
            } else {
                picker
            }
        }
    }

    @ViewBuilder private func page(_ p: SharePage) -> some View {
        switch p {
        case .workspaces: workspacesPage
        case .sessions: sessionsPage
        }
    }

    private func go(_ destination: ShareModel.Destination) {
        Task { await model.add(to: destination) }
    }

    // MARK: the sheet (board panel A)

    private var picker: some View {
        List {
            Section {
                ChipsRow(items: model.items)
                    .listRowInsets(EdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 12))
                if case .failed(let message) = model.phase {
                    Text(message).font(.footnote).foregroundStyle(.red)
                } else if model.going.isEmpty {
                    Text(l10n.t(OrbitL10n.Common.shareNothingToAdd)).font(.footnote).foregroundStyle(.secondary)
                }
            }
            if let workspace = model.workspace {
                Section {
                    WorkspaceRow(workspace: workspace, opens: model.workspaces.count > 1) { push(.workspaces) }
                        .disabled(model.adding != nil)
                }
                Section(ShareCopy.inWorkspace(workspace.name, l10n: l10n)) {
                    let newSession = ShareModel.Destination.newSession(workspace)
                    DestinationRow(title: l10n.t(OrbitL10n.Sessions.newSession), subtitle: nil, isNew: true,
                                   busy: model.adding == newSession) { go(newSession) }
                        .disabled(!model.canGo)
                    let sessions = model.sessions()
                    ForEach(sessions.prefix(SharePicker.inlineSessions), id: \.id) { row in
                        sessionRow(row)
                    }
                    if sessions.count > SharePicker.inlineSessions {
                        Button { push(.sessions) } label: {
                            HStack {
                                Label(ShareCopy.allSessions(in: workspace.name, l10n: l10n), systemImage: "magnifyingglass")
                                    .foregroundStyle(Color.accentColor)
                                Spacer(minLength: 8)
                                PushChevron()
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(model.adding != nil)
                    }
                }
            } else {
                Section {
                    Text(l10n.t(OrbitL10n.Common.shareNoWorkspaces)).foregroundStyle(.secondary)
                }
            }
        }
    }

    private func sessionRow(_ row: RecentSessionsSnapshot.Row) -> some View {
        let destination = ShareModel.Destination.session(row)
        return DestinationRow(title: row.title, subtitle: ShareCopy.sessionSubtitle(row, l10n: l10n), isNew: false,
                              busy: model.adding == destination) { go(destination) }
            .disabled(!model.canGo)
    }

    // MARK: the workspace page (board panel C)

    private var workspacesPage: some View {
        let groups = model.workspaceGroups
        return List {
            if model.workspaces.count >= SharePicker.workspaceSearchFrom {
                Section {
                    SearchField(prompt: ShareCopy.searchWorkspaces(model.workspaces.count, l10n: l10n), text: $model.workspaceQuery)
                }
            }
            if !groups.recent.isEmpty {
                Section(l10n.t(OrbitL10n.Common.shareRecent)) {
                    ForEach(groups.recent, id: \.id) { workspaceChoice($0) }
                }
            }
            Section {
                if groups.recent.isEmpty && groups.all.isEmpty {
                    Text(l10n.t(OrbitL10n.Common.shareNoWorkspacesMatch)).foregroundStyle(.secondary)
                }
                ForEach(groups.all, id: \.id) { workspaceChoice($0) }
            } header: {
                // A search lists its matches alone, without the Recent / All split.
                if !groups.all.isEmpty && model.workspaceQuery.isEmpty { Text(l10n.t(OrbitL10n.Common.shareAllWorkspaces)) }
            }
        }
    }

    private func workspaceChoice(_ w: RecentSessionsSnapshot.Workspace) -> some View {
        Button {
            model.chooseWorkspace(w)
            leave()
        } label: {
            HStack(spacing: 10) {
                OnlineDot(offline: w.offline)
                Text(w.name).foregroundStyle(w.offline ? .secondary : .primary).lineLimit(1)
                Spacer(minLength: 8)
                if w.offline {
                    Text(l10n.t(OrbitL10n.Common.shareOffline)).font(.footnote).foregroundStyle(.secondary)
                }
                if w.id == model.workspace?.id {
                    Image(systemName: "checkmark").foregroundStyle(Color.accentColor).fontWeight(.semibold)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(w.id == model.workspace?.id ? .isSelected : [])
    }

    // MARK: one workspace's sessions (board panel D)

    private var sessionsPage: some View {
        let groups = model.sessionGroups(query: model.sessionQuery)
        return List {
            Section {
                SearchField(prompt: ShareCopy.searchSessions(in: model.workspace?.name ?? "", l10n: l10n), text: $model.sessionQuery)
            }
            if groups.sent.isEmpty && groups.others.isEmpty {
                Section {
                    Text(l10n.t(OrbitL10n.Common.shareNoMatches)).foregroundStyle(.secondary)
                }
            }
            if !groups.sent.isEmpty {
                Section(l10n.t(OrbitL10n.Common.shareYouSentRecently)) {
                    ForEach(groups.sent, id: \.id) { sessionRow($0) }
                }
            }
            if !groups.others.isEmpty {
                Section(l10n.t(OrbitL10n.Common.shareOtherOpenSessions)) {
                    ForEach(groups.others, id: \.id) { sessionRow($0) }
                }
            }
        }
    }
}

/// The trailing mark of a row that goes somewhere or opens a page.
private struct PushChevron: View {
    var body: some View {
        Image(systemName: "chevron.right")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.tertiary)
    }
}

/// Green when the workspace's machine was online, grey when it was known to be offline.
private struct OnlineDot: View {
    let offline: Bool

    var body: some View {
        Circle()
            .fill(offline ? Color.secondary : Color.green)
            .frame(width: 8, height: 8)
            .accessibilityHidden(true)
    }
}

private struct SearchField: View {
    let prompt: String
    @Binding var text: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField(prompt, text: $text)
                .autocorrectionDisabled()
        }
    }
}

/// Workspace · its name and a push chevron: it opens the workspace page, not a menu in place. With
/// one workspace there is nothing to choose, so the row has no chevron and does nothing.
private struct WorkspaceRow: View {
    @Environment(\.l10n) private var l10n
    let workspace: RecentSessionsSnapshot.Workspace
    let opens: Bool
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 8) {
                Text(l10n.t(OrbitL10n.Common.shareWorkspace)).foregroundStyle(.primary)
                Spacer(minLength: 8)
                OnlineDot(offline: workspace.offline)
                Text(workspace.name).foregroundStyle(.secondary).lineLimit(1)
                if opens { PushChevron() }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .allowsHitTesting(opens)
    }
}

/// New session or one session: an action, not a choice. A tap hands off at once; the tapped row
/// spins in place of its chevron until Orbit opens.
private struct DestinationRow: View {
    let title: String
    let subtitle: String?
    let isNew: Bool
    let busy: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                if isNew {
                    Image(systemName: "plus")
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(.white)
                        .frame(width: 26, height: 26)
                        .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 7))
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .foregroundStyle(isNew ? AnyShapeStyle(Color.accentColor) : AnyShapeStyle(.primary))
                        .fontWeight(isNew ? .semibold : .regular)
                        .lineLimit(1)
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                if busy {
                    ProgressView().controlSize(.small)
                } else {
                    PushChevron()
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// The shared items as chips, wrapping onto as many lines as they need; one that will not go is
/// struck out with its reason.
private struct ChipsRow: View {
    let items: [SharePickerItem]

    var body: some View {
        FlowLayout(spacing: 8) {
            ForEach(items) { item in Chip(item: item) }
        }
    }
}

/// Lays its children out left to right, starting a new line when the next one does not fit.
private struct FlowLayout: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let width = rows.map { $0.reduce(0) { $0 + $1.width } + spacing * CGFloat(max($0.count - 1, 0)) }.max() ?? 0
        let height = rows.map { $0.map(\.height).max() ?? 0 }.reduce(0, +) + spacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: min(width, proposal.width ?? width), height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        var index = 0
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            let height = row.map(\.height).max() ?? 0
            for size in row {
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
                index += 1
            }
            y += height + spacing
        }
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [[CGSize]] {
        var rows: [[CGSize]] = [[]]
        var used: CGFloat = 0
        for view in subviews {
            var size = view.sizeThatFits(.unspecified)
            size.width = min(size.width, width)
            if !rows[rows.count - 1].isEmpty, used + spacing + size.width > width {
                rows.append([])
                used = 0
            }
            used += (rows[rows.count - 1].isEmpty ? 0 : spacing) + size.width
            rows[rows.count - 1].append(size)
        }
        return rows
    }
}

private struct Chip: View {
    @Environment(\.l10n) private var l10n
    let item: SharePickerItem

    var body: some View {
        let reason = item.rejectReason(l10n: l10n)
        HStack(spacing: 6) {
            Text(item.badge)
                .font(.caption2.weight(.bold))
                .foregroundStyle(Color.accentColor)
                .padding(.horizontal, 4).padding(.vertical, 2)
                .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
            VStack(alignment: .leading, spacing: 1) {
                Text(label)
                    .font(.subheadline)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .strikethrough(reason != nil)
                    .foregroundStyle(reason == nil ? .primary : .secondary)
                if let reason {
                    Text(reason).font(.caption2).foregroundStyle(.red)
                }
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 7)
        .background(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.3)))
        .accessibilityElement(children: .combine)
    }

    private var label: String {
        if let size = item.sizeLabel { return "\(item.name) · \(size)" }
        return item.name
    }
}

private struct SignedOutView: View {
    @Environment(\.l10n) private var l10n

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "person.crop.circle.badge.exclamationmark")
                .font(.system(size: 44)).foregroundStyle(.secondary)
            Text(l10n.t(OrbitL10n.Common.shareSignInFirst)).font(.headline)
            Text(l10n.t(OrbitL10n.Common.shareSignInDetail)).font(.subheadline).foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct DoneView: View {
    @Environment(\.l10n) private var l10n
    let title: String
    let notified: Bool
    let onDone: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 60)).foregroundStyle(.green)
            Text(ShareCopy.added(to: title, l10n: l10n)).font(.title3.weight(.semibold))
                .multilineTextAlignment(.center)
            Text(notified ? l10n.t(OrbitL10n.Common.shareOpenToSend) : l10n.t(OrbitL10n.Common.shareOpenToFinish))
                .font(.subheadline).foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Button(l10n.t(OrbitL10n.Common.done), action: onDone)
                .buttonStyle(.borderedProminent)
                .padding(.top, 8)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
