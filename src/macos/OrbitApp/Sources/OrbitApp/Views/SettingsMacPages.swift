#if os(macOS)
import SwiftUI
import AppKit
import OrbitKit

// The Settings pages the web has and the Mac's Settings sidebar had no page for (task 357IEEfGVGpReQ3DaE6ob):
// Notifications, Appearance, Shared links, Secrets, the Providers group's API keys and Account pools, and a
// workspace's own page. Each draws the web page's layout in its words: `SettingsSection` (a 15pt title over its
// card), `SettingsCard` (a 1pt edge on 12pt corners, 16pt sides) and `SettingsRow` (a 14pt title, its 12.5pt line,
// the control at its end; a subtle line between rows). Mac only: the iPhone keeps `SettingsSheet`'s pages.

// MARK: - The web's settings parts

/// A page's body under `SettingsMacContent`'s title: its sections 28pt apart, scrolled, at the title's inset.
struct SettingsMacPageBody<Content: View>: View {
    /// A head that scrolls away with the sections, as the web's does; nil where `SettingsMacContent` holds it above.
    var head: AnyView? = nil
    @ViewBuilder let content: Content

    @Environment(\.settingsMacWebLineHeights) private var webLineHeights

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                head
                VStack(alignment: .leading, spacing: 28) {
                    content
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, SettingsMacColumn.inset)
                .padding(.top, 16)
                .padding(.bottom, webLineHeights ? 64 : 48)
            }
        }
    }
}

/// `SettingsSection`: its title (and, where the page has one, a count and an action beside it), a note under it,
/// then its card.
struct SettingsMacSection<Content: View>: View {
    let title: String
    var count: String? = nil
    var note: String? = nil
    var action: AnyView? = nil
    @ViewBuilder let content: Content

    @Environment(\.settingsMacWebLineHeights) private var webLineHeights

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title)
                    .font(.orbitCardTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .frame(minHeight: webLineHeights ? 24 : nil)
                if let count {
                    Text(count).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3)
                }
                Spacer(minLength: 0)
                if let action { action }
            }
            if let note {
                Text(note)
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            content
        }
    }
}

/// `SettingsCard`: the rows on the raised background, framed.
struct SettingsMacCard<Content: View>: View {
    @ViewBuilder let content: Content

    @Environment(\.settingsMacWebLineHeights) private var webLineHeights

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content
        }
        // The web's card has a 1 px border inside its box model, so its rows start 1 pt in: 17 at the sides (its
        // 16 px padding and the border), and 1 over and under with the web's line heights.
        .padding(.horizontal, 17)
        .padding(.vertical, webLineHeights ? 1 : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
    }
}

private struct SettingsMacWebLineHeightsKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// Rows drawn with the web's line heights (14 px title at 1.6 = 22 pt, 12.5 px description at 1.6 = 20 pt), which
    /// makes a row with a description 69 pt tall like the web's. On for a workspace's page.
    var settingsMacWebLineHeights: Bool {
        get { self[SettingsMacWebLineHeightsKey.self] }
        set { self[SettingsMacWebLineHeightsKey.self] = newValue }
    }
}

/// `SettingsRow`: the title and its line on the left, the control on the right. Every row but a card's first draws
/// the subtle line above it.
struct SettingsMacRow<Control: View>: View {
    let title: String
    var description: String? = nil
    var first = false
    /// A line with words of its own weight (the Model row's bold model name), in place of `description`.
    var detail: Text? = nil
    /// The SubAgents group's row (web `.subagents-row`) with the web's line heights: a 13 px title (21 pt line), a
    /// 12 px text-3 line 3 pt under it (the Mac's 15 pt line in the web's 18) and 11 pt above and below, so the row
    /// is 65 pt like the web's 64.8.
    var small = false
    @ViewBuilder let control: Control
    @Environment(\.settingsMacWebLineHeights) private var webLineHeights

    var body: some View {
        let small = webLineHeights && small
        HStack(alignment: .center, spacing: 16) {
            VStack(alignment: .leading, spacing: small ? 3 : 2) {
                Text(title)
                    .font(small ? .orbitSubtext : .orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .frame(minHeight: small ? 21 : webLineHeights ? 22 : nil, alignment: .leading)
                if let line = detail ?? description.flatMap({ $0.isEmpty ? nil : Text($0) }) {
                    line
                        .font(small ? .orbitLabel : .orbitNote)
                        .foregroundStyle(small ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text2)
                        // Measured from the web's pixels: a one-line description is 19 pt, and a wrapped one keeps the
                        // web's 20 pt pitch (the 15 pt line, 2 pt above and below, 5 pt between lines: 39 for two lines,
                        // 59 for three, as General's are; parity run 48770795377 read 6 as +3 by a third line).
                        .lineSpacing(small ? 3 : webLineHeights ? 5 : 0)
                        .padding(.vertical, small ? 1.5 : webLineHeights ? 2 : 0)
                        .frame(maxWidth: 600, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            control
        }
        .padding(.vertical, small ? 11 : 12)
        // The web's row takes its 1 px top line into its height; the Mac's line is an overlay, so with the web's
        // line heights it gets that point as padding.
        .padding(.top, webLineHeights && !first ? 1 : 0)
        .overlay(alignment: .top) {
            if !first { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
        }
    }
}

/// The web's `Switch`: a brand-filled switch with no label of its own (the row is its label).
struct SettingsMacSwitch: View {
    let label: String
    @Binding var isOn: Bool

    var body: some View {
        Toggle(label, isOn: $isOn)
            .toggleStyle(.switch)
            .labelsHidden()
            .tint(OrbitTokens.Palette.brand)
            .accessibilityLabel(label)
    }
}

/// The web's `.following-tabs`: a muted track of tabs, each with its count, the chosen one raised.
struct SettingsMacTabs<Value: Hashable>: View {
    let tabs: [(value: Value, label: String, count: Int)]
    @Binding var selection: Value
    /// With the web's line heights (Access tokens), the web's 14 px tabs 32 pt tall in a 36 pt track.
    @Environment(\.settingsMacWebLineHeights) private var webLineHeights

    var body: some View {
        HStack(spacing: 2) {
            ForEach(tabs, id: \.value) { tab in
                let on = tab.value == selection
                Button { selection = tab.value } label: {
                    HStack(spacing: 6) {
                        Text(tab.label).font((webLineHeights ? Font.orbitListTitle : .orbitTableCell).weight(on ? .semibold : .regular))
                        Text("\(tab.count)")
                            .font(webLineHeights ? .orbitBadge.monospaced().weight(on ? .semibold : .regular) : .orbitBadge.monospaced())
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                    .foregroundStyle(on ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2)
                    .padding(.horizontal, 12).padding(.vertical, webLineHeights ? 0 : 5)
                    .frame(height: webLineHeights ? 32 : nil)
                    .background {
                        if on {
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(OrbitTokens.Palette.bgBase)
                                .shadow(color: .black.opacity(0.1), radius: 1.5, y: 1)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(2)
        .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .fixedSize()
    }
}

/// A table as the web's `orbit-table` in its `TableFrame`: grey column heads, then one row per item, framed.
struct SettingsMacTable<Rows: View>: View {
    let heads: [(String, CGFloat?)]
    let empty: String?
    @ViewBuilder let rows: Rows

    /// The room the flexible column keeps before the table scrolls sideways, as the web's table frame does.
    private static var flexMinimum: CGFloat { 140 }

    private var minimumWidth: CGFloat {
        heads.reduce(24 + CGFloat(max(heads.count - 1, 0)) * 12) { $0 + ($1.1 ?? Self.flexMinimum) }
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            table.frame(minWidth: minimumWidth, idealWidth: minimumWidth, maxWidth: .infinity, alignment: .leading)
            HorizontalScrollView { table.frame(width: minimumWidth) }
        }
    }

    private var table: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                ForEach(Array(heads.enumerated()), id: \.offset) { _, head in
                    Text(head.0)
                        .font(.orbitLabel.weight(.medium))
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .settingsMacColumn(head.1)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(OrbitTokens.Palette.bgSunken)
            Rectangle().fill(OrbitTokens.Palette.border).frame(height: 1)
            if let empty {
                Text(empty)
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 24)
            } else {
                rows
            }
        }
        .background(OrbitTokens.Palette.bgBase)
        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
    }
}

extension View {
    /// A table column: a fixed width, or the room left over (nil).
    @ViewBuilder func settingsMacColumn(_ width: CGFloat?) -> some View {
        if let width {
            frame(width: width, alignment: .leading)
        } else {
            frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// A table's row: its cells, padded, over the line that parts it from the next.
    func settingsMacTableRow() -> some View {
        padding(.horizontal, 12).padding(.vertical, 10)
            .overlay(alignment: .top) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
    }
}

// MARK: - Notifications

/// Settings → Notifications (web `NotificationsPage.tsx`): which of a session's moments alert your devices, each
/// saved when it moves. The web's "This browser" card is the browser's own (web push); the Mac has none to show.
struct SettingsMacNotificationsPage: View {
    @Environment(AppModel.self) private var model
    @State private var sessionFinished = true
    @State private var agentMessage = true
    @State private var seeded = false

    var body: some View {
        SettingsMacPageBody {
            SettingsMacCard {
                SettingsMacRow(title: SettingsCopy.sessionFinished, description: SettingsCopy.sessionFinishedHint,
                               first: true) {
                    SettingsMacSwitch(label: SettingsCopy.sessionFinished, isOn: $sessionFinished)
                }
                .settingRow("notifySessionFinished")
                SettingsMacRow(title: SettingsCopy.agentMessage, description: SettingsCopy.agentMessageHint) {
                    SettingsMacSwitch(label: SettingsCopy.agentMessage, isOn: $agentMessage)
                }
                .settingRow("notifyAgentMessage")
            }
        }
        .onAppear {
            guard !seeded else { return }
            seeded = true
            // Absent means on: only opting out is ever written.
            sessionFinished = model.user?.preferences?.notifySessionFinished ?? true
            agentMessage = model.user?.preferences?.notifyAgentMessage ?? true
        }
        .onChange(of: sessionFinished) { _, _ in save() }
        .onChange(of: agentMessage) { _, _ in save() }
    }

    /// Only the switch that moved, so the other keeps whatever it is on the server.
    private func save() {
        let p = model.user?.preferences
        let finished = sessionFinished != (p?.notifySessionFinished ?? true) ? sessionFinished : nil
        let message = agentMessage != (p?.notifyAgentMessage ?? true) ? agentMessage : nil
        guard finished != nil || message != nil else { return }
        Task {
            await model.savePreferences(UpdatePreferencesRequest(notifySessionFinished: finished,
                                                                 notifyAgentMessage: message))
        }
    }
}

// MARK: - Appearance

/// Settings → Appearance (web `AppearancePage.tsx`): the theme, account-synced, written the moment it is picked.
struct SettingsMacAppearancePage: View {
    @Environment(AppModel.self) private var model

    static let themeDescription = "Synced to your account across devices."

    var body: some View {
        let theme = model.user?.preferences?.theme ?? "system"
        SettingsMacPageBody {
            SettingsMacCard {
                SettingsMacRow(title: "Theme", description: Self.themeDescription, first: true) {
                    MacSegmented(options: [.init(value: "system", label: "System"),
                                           .init(value: "light", label: "Light"),
                                           .init(value: "dark", label: "Dark")],
                                 selection: theme) { picked in
                        guard picked != theme else { return }
                        Task { await model.savePreferences(UpdatePreferencesRequest(theme: picked)) }
                    }
                    .accessibilityLabel("Theme")
                }
                .settingRow("theme")
            }
        }
    }
}

// MARK: - Shared links

/// Settings → Shared links (web `SharedLinksPage.tsx`): Active / Paused / Ended tabs with counts, then one framed row
/// per link — its kind, title and where it stands, what it includes, how it updates, its views — with Copy link and a
/// ⋯ whose last item turns the link off. A press on an active link opens its Share panel.
struct SettingsMacSharedLinksPage: View {
    @Environment(AppModel.self) private var model
    @State private var tab: SharedLinksList.Tab = .active
    @State private var pendingTurnOff: OrbitKit.ShareLink?
    @State private var sharing: OrbitKit.ShareLink?

    var body: some View {
        let links = model.sharedLinks?.links ?? []
        let shown = SharedLinksList.links(links, in: tab)
        SettingsMacPageBody {
            VStack(alignment: .leading, spacing: 14) {
                SettingsMacTabs(tabs: SharedLinksList.Tab.allCases.map { (value: $0, label: $0.label, count: SharedLinksList.links(links, in: $0).count) },
                                selection: $tab)
                switch LoadFailureLogic.presentation(model.sharedLinks?.loadState ?? ListLoadState(), isEmpty: links.isEmpty) {
                case .loading:
                    ProgressView().frame(maxWidth: .infinity).padding(.vertical, 32)
                case .failed:
                    HStack(spacing: 8) {
                        Text(model.sharedLinks?.errorText ?? SharedLinksList.couldNotLoad)
                        Button(SharePanelCopy.retry) { Task { await model.sharedLinks?.load() } }
                            .buttonStyle(MacWebButtonStyle(small: true))
                    }
                    .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3)
                    .frame(maxWidth: .infinity).padding(.vertical, 32)
                case .empty, .content:
                    if shown.isEmpty {
                        Text(tab.empty)
                            .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3)
                            .frame(maxWidth: .infinity).padding(.vertical, 32)
                    } else {
                        VStack(spacing: 8) {
                            head
                            ForEach(shown) { link in row(link, openRoots: Self.openRoots(links)) }
                        }
                    }
                }
            }
        }
        .task { await model.sharedLinks?.load() }
        .sheet(item: $sharing, onDismiss: { Task { await model.sharedLinks?.load() } }) { link in
            if let base = model.baseURL {
                ShareSheet(kind: link.kind, rootID: link.root.id, baseURL: base, tokenStore: model.tokenStore)
            }
        }
        .orbitConfirmation({ _ in SharePanelCopy.turnOffTitle }, isPresented: turnOffAsked, presenting: pendingTurnOff) { link in
            Button(SharePanelCopy.turnOff, role: .destructive) { Task { await turnOff(link) } }
            Button(SharePanelCopy.cancel, role: .cancel) {}
        } message: { _ in
            Text(SharePanelCopy.turnOffDetail)
        }
    }

    /// A root with a link that has not ended: sharing it again would be about another link than the row's.
    static func openRoots(_ links: [OrbitKit.ShareLink]) -> Set<String> {
        Set(links.filter { $0.state != .ended }.map(\.root.id))
    }

    private var turnOffAsked: Binding<Bool> {
        Binding(get: { pendingTurnOff != nil }, set: { if !$0 { pendingTurnOff = nil } })
    }

    private var head: some View {
        columns(kind: { Color.clear }, item: { Text("Shared item") }, includes: { Text("Includes") },
                updates: { Text("Updates") }, views: { Text("Views") }, actions: { Color.clear.frame(height: 1) })
            .font(.orbitLabel)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .padding(.horizontal, 12)
            .accessibilityHidden(true)
    }

    /// The web's grid: 26pt kind, the item, 180pt includes, 110pt updates, 110pt views, the actions.
    private func columns<K: View, I: View, N: View, U: View, V: View, A: View>(
        kind: () -> K, item: () -> I, includes: () -> N, updates: () -> U, views: () -> V, actions: () -> A
    ) -> some View {
        HStack(alignment: .center, spacing: 12) {
            kind().frame(width: 26)
            item().frame(maxWidth: .infinity, alignment: .leading)
            includes().frame(width: 180, alignment: .leading)
            updates().frame(width: 110, alignment: .leading)
            views().frame(width: 110, alignment: .leading)
            actions().frame(minWidth: 92, alignment: .trailing)
        }
    }

    private func row(_ link: OrbitKit.ShareLink, openRoots: Set<String>) -> some View {
        let opens = SharedLinksList.opens(link)
        return columns(
            kind: { kindBadge(link.kind) },
            item: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(link.root.title ?? SharedLinksList.kindWord(link.kind))
                        .font(.orbitListTitle.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    whereLine(link)
                        .font(.orbitLabel)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .lineLimit(1)
                }
            },
            includes: {
                HStack(spacing: 4) {
                    ForEach(Self.includeChips(link), id: \.label) { chip in
                        Text(chip.label)
                            .font(.orbitLabel)
                            .foregroundStyle(chip.warn ? OrbitTokens.Palette.warningSolid : OrbitTokens.Palette.text2)
                            .padding(.horizontal, 6)
                            .background(chip.warn ? OrbitTokens.Palette.warningSolid.opacity(0.12) : OrbitTokens.Palette.fillMuted,
                                        in: RoundedRectangle(cornerRadius: 4))
                    }
                }
            },
            updates: {
                Text(link.expiresAt != nil && link.state != .ended
                     ? "Live · until \(link.expiresAt.flatMap(SharePanelCopy.shortDate) ?? "")" : "Live")
                    .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text1)
            },
            views: {
                VStack(alignment: .leading, spacing: 0) {
                    Text(Self.views(link)).foregroundStyle(OrbitTokens.Palette.text1)
                    Text("since \(SharePanelCopy.shortDate(link.createdAt) ?? "")").foregroundStyle(OrbitTokens.Palette.text3)
                }
                .font(.orbitLabel)
            },
            actions: { actions(link, opens: opens, openRoots: openRoots) }
        )
        .padding(.horizontal, 12).padding(.vertical, 10)
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
        .contentShape(Rectangle())
        .onTapGesture { if opens { sharing = link } }
    }

    @ViewBuilder private func whereLine(_ link: OrbitKit.ShareLink) -> some View {
        if link.state == .paused {
            Text("Paused · in Trash").foregroundColor(OrbitTokens.Palette.warningSolid).fontWeight(.semibold)
                + Text(" — restoring the session turns this link back on")
        } else {
            Text(SharedLinksList.whereLine(link))
        }
    }

    @ViewBuilder private func actions(_ link: OrbitKit.ShareLink, opens: Bool, openRoots: Set<String>) -> some View {
        HStack(spacing: 2) {
            if link.state == .active, let base = model.baseURL {
                Button { copy(SharedLinksList.publicURL(link, base: base)) } label: {
                    Image(systemName: "doc.on.doc")
                }
                .buttonStyle(MacWebButtonStyle(kind: .text, small: true))
                .foregroundStyle(OrbitTokens.Palette.text3)
                .help("Copy link")
                .accessibilityLabel("Copy link")
            }
            if link.state == .ended, link.stateReason == "EXPIRED", !openRoots.contains(link.root.id) {
                Button("Share again") { Task { await shareAgain(link) } }
                    .buttonStyle(MacWebButtonStyle(small: true))
            }
            if SharedLinksList.canTurnOff(link) {
                OrbitMenu(align: .trailing, minWidth: 190) {
                    if link.state == .active, let base = model.baseURL {
                        OrbitMenuSection {
                            OrbitMenuAction("Copy link", systemImage: "link") {
                                copy(SharedLinksList.publicURL(link, base: base))
                            }
                            if opens {
                                OrbitMenuAction(SharedLinksList.settings, systemImage: "gearshape") {
                                    sharing = link
                                }
                            }
                        }
                    }
                    OrbitMenuSection {
                        OrbitMenuAction(SharedLinksList.turnOffMenu, systemImage: "link.badge.plus", role: .destructive) {
                            pendingTurnOff = link
                        }
                    }
                } label: { isOpen in
                    MacMenuIconTrigger(systemImage: "ellipsis", isOpen: isOpen, size: 28, cornerRadius: 8,
                                       foreground: isOpen ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                }
                .fixedSize()
                .accessibilityLabel(SharedLinksList.moreLabel(link))
            }
            Image(systemName: "chevron.right")
                .font(.orbitBadge)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(width: 16)
                .opacity(opens ? 1 : 0)
        }
    }

    private func kindBadge(_ kind: ShareRootKind) -> some View {
        let (letter, ink, fill): (String, Color, Color) = {
            switch kind {
            case .session: return ("S", OrbitTokens.Palette.text2, OrbitTokens.Palette.fillMuted)
            case .task: return ("T", OrbitTokens.Palette.successSolid, OrbitTokens.Palette.successSolid.opacity(0.12))
            case .project: return ("P", OrbitTokens.Palette.brandStrong, OrbitTokens.Palette.brandTint)
            case .wiki: return ("W", OrbitTokens.Palette.text2, OrbitTokens.Palette.fillMuted)
            }
        }()
        return Text(letter)
            .font(.orbitLabel.weight(.semibold))
            .foregroundStyle(ink)
            .frame(width: 26, height: 26)
            .background(fill, in: RoundedRectangle(cornerRadius: 6))
    }

    /// web `includeChips` (lib/shareLinks.ts): what a link shows, a risky layer in amber.
    static func includeChips(_ link: OrbitKit.ShareLink) -> [(label: String, warn: Bool)] {
        let i = link.include
        switch link.kind {
        case .session:
            return [("Messages", false)] + ((i.toolOutput ?? true) ? [("Tool output", false)] : [])
        case .wiki:
            return [("Documents", false)] + ((i.footnotes ?? false) ? [("Footnotes", true)] : [])
        case .task, .project:
            var chips: [(label: String, warn: Bool)] = [("Overview", false)]
            if link.kind == .project, i.taskPages ?? true { chips.append(("Task pages", false)) }
            if i.commentsAndFiles ?? false { chips.append(("Comments", false)) }
            if i.conversations ?? false { chips.append(("Conversations", true)) }
            return chips
        }
    }

    /// "14 · 2h ago", or "—" before anyone opened it.
    static func views(_ link: OrbitKit.ShareLink) -> String {
        guard link.viewCount > 0 else { return "—" }
        guard let last = link.lastViewedAt, let ago = RelativeTime.ago(last, now: Date()) else { return "\(link.viewCount)" }
        return "\(link.viewCount) · \(ago)"
    }

    private func copy(_ url: URL) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
        model.showToast("Link copied")
    }

    private func turnOff(_ link: OrbitKit.ShareLink) async {
        guard let count = await model.sharedLinks?.turnOff([link.id]) else {
            model.showToast("Couldn't turn off the link", subtitle: model.sharedLinks?.errorText, tone: .error)
            return
        }
        model.showToast(SharedLinksList.turnedOff(count))
    }

    private func shareAgain(_ link: OrbitKit.ShareLink) async {
        guard let base = model.baseURL else { return }
        do {
            _ = try await APIClient(baseURL: base, tokenStore: model.tokenStore)
                .putShareLink(link.kind, link.root.id, PutShareLinkRequest(include: link.include))
            await model.sharedLinks?.load()
            model.showToast("Shared again — with a new link")
        } catch {
            model.showToast("Couldn't share the \(SharedLinksList.kindWord(link.kind).lowercased()) again",
                            subtitle: APIClient.failureReason(error), tone: .error)
        }
    }
}

// MARK: - Secrets

/// Settings → Secrets (web `SecretsPage.tsx`): On machines now — every copy of a secret on a machine, filtered by
/// machine, removed ones on request, each live copy revoked or its delivery cancelled — and Saved, with Add, Replace
/// and Delete. Values are write-only: the page never shows one, and asks for one only in Add and Replace, in a
/// secure field the sheet clears as it closes.
struct SettingsMacSecretsPage: View {
    @Environment(AppModel.self) private var model
    @State private var store: AccountSecretsModel?
    @State private var machine = ""
    @State private var showRemoved = false
    @State private var adding = false
    @State private var replacing: SavedAccountSecret?
    @State private var deleting: SavedAccountSecret?

    var body: some View {
        SettingsMacPageBody {
            if let store {
                onMachines(store, now: Date())
                savedSection(store, now: Date())
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .task {
            if store == nil, let base = model.baseURL {
                store = AccountSecretsModel(baseURL: base, tokenStore: model.tokenStore)
            }
            await store?.load()
        }
        .sheet(isPresented: $adding) {
            if let store { SecretValueSheet(mode: .add, store: store) }
        }
        .sheet(item: $replacing) { secret in
            if let store { SecretValueSheet(mode: .replace(secret), store: store) }
        }
        .sheet(item: $deleting) { secret in
            if let store { SecretDeleteSheet(secret: secret, store: store) }
        }
    }

    @ViewBuilder private func onMachines(_ store: AccountSecretsModel, now: Date) -> some View {
        let grants = store.grants
        let live = grants.filter(SecretsWords.isLive)
        let unconfirmed = grants.filter { SecretsWords.view($0) == .unconfirmed }
        // A copy whose removal was never confirmed stays in view: it is the one that may still be on a machine.
        let listed = grants.filter { showRemoved || SecretsWords.isLive($0) || SecretsWords.view($0) == .unconfirmed }
        let machines = listed.map(SecretsWords.machineName).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        let shown = machine.isEmpty ? listed : listed.filter { SecretsWords.machineName($0) == machine }
        SettingsMacSection(title: "On machines now",
                           count: "\(live.count) live" + (unconfirmed.isEmpty ? "" : " · \(unconfirmed.count) needs attention"),
                           note: "Each copy lives on one machine and is removed automatically when its task or session ends.") {
            ForEach(unconfirmed) { grant in
                (Text("⚠ One copy on ") + Text(SecretsWords.machineName(grant)).bold()
                    + Text(" could not be confirmed removed: the runner was deleted before it checked in. Rotate ")
                    + Text(grant.label).bold() + Text(" if that machine is not yours anymore."))
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.errorSolid)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(OrbitTokens.Palette.errorSolid.opacity(0.08), in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row))
            }
            HStack(spacing: 6) {
                ForEach([""] + machines, id: \.self) { name in
                    chip(name.isEmpty ? "All machines" : name, on: machine == name) { machine = name }
                }
                Spacer(minLength: 12)
                chip("Show removed (30 days)", on: showRemoved) { showRemoved.toggle() }
            }
            if !store.grantsState.hasLoaded, store.grantsError == nil {
                ProgressView().frame(maxWidth: .infinity).padding(.vertical, 24)
            } else if let error = store.grantsError, grants.isEmpty {
                retry(error, store)
            } else {
                SettingsMacTable(heads: [("Secret", nil), ("Exposed as", 150), ("Machine", 110), ("Used by", 150),
                                         ("State", 170), ("", 70)],
                                 empty: shown.isEmpty ? "No copy of a secret is on a machine." : nil) {
                    ForEach(shown) { grant in grantRow(grant, store: store, now: now) }
                }
            }
        }
    }

    private func grantRow(_ grant: SecretGrant, store: AccountSecretsModel, now: Date) -> some View {
        let view = SecretsWords.view(grant)
        let kind = grant.taskId == nil ? "session" : "task"
        let usedBy = grant.taskId != nil ? (grant.taskTitle ?? "Untitled task") : (grant.sessionTitle ?? "Untitled session")
        let lines: [(String, Color)] = {
            let sub = OrbitTokens.Palette.text3
            switch view {
            case .active: return [("expires \(SecretsWords.dayAndTime(grant.expiresAt))", sub)]
            case .waiting: return SecretsWords.deliveryLines(grant, now: now).map { ($0, OrbitTokens.Palette.warningSolid) }
            case .removing:
                return (grant.endReason.flatMap { SecretsWords.endReason[$0] }.map { [($0, sub)] } ?? [])
                    + [("Waiting for \(SecretsWords.machineName(grant)) to delete it", sub)]
            case .unconfirmed:
                return [("Runner deleted \(SecretsWords.shortWhen(grant.removedAt ?? grant.createdAt, now: now))", OrbitTokens.Palette.errorSolid)]
            case .removed:
                let why = grant.endReason.flatMap { SecretsWords.endReason[$0] } ?? "Removed"
                return [("\(why) · \(SecretsWords.shortWhen(grant.removedAt ?? grant.createdAt, now: now))", sub)]
            }
        }()
        return HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(grant.label).font(.orbitTableCell.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
                sub("\(grant.savedSecretId != nil ? "from saved" : "entered on card") · \(SecretsWords.shortWhen(grant.createdAt, now: now))")
            }
            .settingsMacColumn(nil)
            Text("\(grant.exposure == "FILE" ? "file" : "env") \(SecretsWords.exposedName(grant))")
                .font(.orbitInlineCode)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .lineLimit(1)
                .settingsMacColumn(150)
            (Text(SecretsWords.machineName(grant)) + Text(grant.runner.id == nil ? " (deleted)" : "").foregroundColor(OrbitTokens.Palette.text3))
                .font(.orbitTableCell)
                .settingsMacColumn(110)
            VStack(alignment: .leading, spacing: 2) {
                Button(usedBy) { open(grant) }
                    .buttonStyle(.link)
                    .font(.orbitTableCell)
                    .lineLimit(1)
                sub(SecretsWords.isLive(grant) && view != .removing ? "\(kind) · ends with \(kind)" : kind)
            }
            .settingsMacColumn(150)
            VStack(alignment: .leading, spacing: 2) {
                badge(view)
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(line.0).font(.orbitLabel).foregroundStyle(line.1)
                }
            }
            .settingsMacColumn(170)
            HStack {
                if view == .active {
                    Button("Revoke") { Task { await end(grant, store) } }
                        .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
                } else if view == .waiting {
                    Button("Cancel") { Task { await end(grant, store) } }
                        .buttonStyle(MacWebButtonStyle(small: true))
                }
            }
            .disabled(store.ending == grant.id)
            .settingsMacColumn(70)
        }
        .opacity(view == .removed ? 0.6 : 1)
        .settingsMacTableRow()
    }

    @ViewBuilder private func savedSection(_ store: AccountSecretsModel, now: Date) -> some View {
        let saved = store.saved
        SettingsMacSection(title: "Saved", count: "\(saved.count)",
                           note: "Saved secrets appear under “Use saved” on a request. Using one sends a copy, so deleting a saved secret doesn't remove copies already on machines.",
                           action: AnyView(Button("Add secret") { adding = true }
                               .buttonStyle(MacWebButtonStyle(kind: .primary, small: true)))) {
            if !store.savedState.hasLoaded, store.savedError == nil {
                ProgressView().frame(maxWidth: .infinity).padding(.vertical, 24)
            } else if let error = store.savedError, saved.isEmpty {
                retry(error, store)
            } else {
                SettingsMacTable(heads: [("Label", nil), ("Saved", 90), ("Last used", 110), ("Live copies", 170), ("", 130)],
                                 empty: saved.isEmpty ? "No saved secrets. Add one, or save a key from a request." : nil) {
                    ForEach(saved) { secret in
                        let mine = store.grants.filter { $0.savedSecretId == secret.id && SecretsWords.isLive($0) }
                        let waiting = !mine.isEmpty && mine.allSatisfy { $0.state == "PENDING_DELIVERY" }
                        let copies = secret.liveCopies ?? .init(count: 0, runnerNames: [])
                        HStack(alignment: .center, spacing: 12) {
                            Text(secret.label).font(.orbitTableCell.weight(.semibold)).settingsMacColumn(nil)
                            Text(SecretsWords.dayOf(secret.createdAt)).settingsMacColumn(90)
                            Text(SecretsWords.lastUsedWhen(secret.lastUsedAt, now: now)).settingsMacColumn(110)
                            Group {
                                if copies.count == 0 {
                                    sub("None")
                                } else {
                                    Text("\(copies.count) · \(copies.runnerNames.joined(separator: ", "))\(waiting ? " (waiting)" : "")")
                                }
                            }
                            .settingsMacColumn(170)
                            HStack(spacing: 6) {
                                Button("Replace") { replacing = secret }
                                    .buttonStyle(MacWebButtonStyle(small: true))
                                Button("Delete") { deleting = secret }
                                    .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
                            }
                            .settingsMacColumn(130)
                        }
                        .font(.orbitTableCell)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .settingsMacTableRow()
                    }
                }
            }
            Text("Replacing a saved secret only affects future uses. Copies already on machines keep the old value until their task or session ends, or until you revoke them.")
                .font(.orbitLabel)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).padding(.vertical, 10)
                .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .padding(.top, 2)
        }
    }

    private func sub(_ text: String) -> some View {
        Text(text).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
    }

    private func chip(_ label: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .font(.orbitLabel)
                .foregroundStyle(on ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                .padding(.horizontal, 10).padding(.vertical, 4)
                .background(on ? OrbitTokens.Palette.brandTint : Color.clear, in: Capsule())
                .overlay(Capsule().strokeBorder(on ? OrbitTokens.Palette.brandBorder : OrbitTokens.Palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func badge(_ view: SecretsWords.View) -> some View {
        let ink: Color = {
            switch view {
            case .active: return OrbitTokens.Palette.successSolid
            case .waiting: return OrbitTokens.Palette.warningSolid
            case .removing: return OrbitTokens.Palette.brand
            case .unconfirmed: return OrbitTokens.Palette.errorSolid
            case .removed: return OrbitTokens.Palette.text2
            }
        }()
        return Text(SecretsWords.chip(view))
            .font(.orbitLabel)
            .foregroundStyle(ink)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(ink.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
    }

    private func retry(_ error: String, _ store: AccountSecretsModel) -> some View {
        HStack(spacing: 8) {
            Text(error)
            Button("Retry") { Task { await store.load() } }.buttonStyle(MacWebButtonStyle(small: true))
        }
        .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3)
        .frame(maxWidth: .infinity).padding(.vertical, 24)
    }

    private func open(_ grant: SecretGrant) {
        if let task = grant.taskId {
            model.selectedSection = .tasks
            model.selectedTaskID = task
        } else {
            model.selectedSection = .agents
            model.route(to: .session(grant.sessionId))
        }
    }

    private func end(_ grant: SecretGrant, _ store: AccountSecretsModel) async {
        let said = await store.end(grant)
        model.showToast(said.title, subtitle: said.detail, tone: said.failed ? .error : .success)
    }
}

/// Add secret, or Replace one's value: the web's dialogs. The value lives in this sheet's state alone, in a secure
/// field, and goes up once; nothing reads it back.
private struct SecretValueSheet: View {
    enum Mode: Equatable {
        case add
        case replace(SavedAccountSecret)
    }

    let mode: Mode
    let store: AccountSecretsModel
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var label = ""
    @State private var value = ""
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(title).font(.orbitHeader)
            Text(detail).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
            if mode == .add {
                field("Label") {
                    TextField("OpenRouter key", text: $label)
                        .onChange(of: label) { _, new in if new.count > 100 { label = String(new.prefix(100)) } }
                }
            }
            field(mode == .add ? "Value" : "New value") {
                SecureField(mode == .add ? "Paste the key" : "Paste the new key", text: $value)
            }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(MacWebButtonStyle())
                    .keyboardShortcut(.cancelAction)
                Button(mode == .add ? "Save" : "Replace") { Task { await submit() } }
                    .buttonStyle(MacWebButtonStyle(kind: .primary))
                    .keyboardShortcut(.defaultAction)
                    .disabled(saving || value.isEmpty || (mode == .add && label.trimmingCharacters(in: .whitespaces).isEmpty))
            }
        }
        .textFieldStyle(.roundedBorder)
        .padding(20)
        .frame(width: 460)
        // The value goes with the sheet, whichever way it closes.
        .onDisappear { value = "" }
    }

    private var title: String {
        switch mode {
        case .add: return "Add secret"
        case .replace(let secret): return "Replace “\(secret.label)”"
        }
    }

    private var detail: String {
        switch mode {
        case .add:
            return "Agents never see it here: it is offered under “Use saved” when an agent asks for a key, and sent only when you approve."
        case .replace:
            return "Only future uses get the new value. Copies already on machines keep the old one until their task or session ends, or until you revoke them."
        }
    }

    private func field<F: View>(_ name: String, @ViewBuilder _ input: () -> F) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(name).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
            input()
        }
    }

    private func submit() async {
        saving = true
        defer { saving = false }
        switch mode {
        case .add:
            let name = label.trimmingCharacters(in: .whitespaces)
            if let failure = await store.add(label: name, value: value) {
                model.showToast("Couldn't save the secret", subtitle: failure, tone: .error)
            } else {
                value = ""
                model.showToast("Secret saved", subtitle: "“\(name)” is offered under “Use saved”.")
                dismiss()
            }
        case .replace(let secret):
            if let failure = await store.replace(secret, value: value) {
                model.showToast("Couldn't replace the secret", subtitle: failure, tone: .error)
            } else {
                value = ""
                model.showToast("Secret replaced", subtitle: "Future uses of “\(secret.label)” get the new value.")
                dismiss()
            }
        }
    }
}

/// Delete a saved secret (the web's dialog): with live copies made from it, whether to revoke them too.
private struct SecretDeleteSheet: View {
    let secret: SavedAccountSecret
    let store: AccountSecretsModel
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var revokeCopies = true
    @State private var deleting = false

    var body: some View {
        let n = secret.liveCopies?.count ?? 0
        let mine = store.grants.filter { $0.savedSecretId == secret.id && SecretsWords.isLive($0) }
        let one = mine.count == 1 ? mine.first : nil
        VStack(alignment: .leading, spacing: 14) {
            Text("Delete “\(secret.label)”?").font(.orbitHeader)
            Text("Agents will no longer be offered it under “Use saved”."
                 + (n > 0 ? " \(n == 1 ? "1 copy" : "\(n) copies") made from it \(n == 1 ? "is" : "are") still on \((secret.liveCopies?.runnerNames ?? []).joined(separator: ", "))." : ""))
                .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
            if n > 0 {
                Toggle(isOn: $revokeCopies) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Also revoke the \(SecretsWords.copies(n))")
                        Text(one.map { "The \($0.taskId != nil ? "task" : "session") “\($0.taskTitle ?? $0.sessionTitle ?? "Untitled")” will lose \(SecretsWords.exposedName($0)) within about 30 s." }
                             ?? "Each task or session using one loses it within about 30 s.")
                            .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                    }
                }
                .toggleStyle(.checkbox)
            }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(MacWebButtonStyle())
                    .keyboardShortcut(.cancelAction)
                Button("Delete") { Task { await delete(n) } }
                    .buttonStyle(MacWebButtonStyle(kind: .danger))
                    .disabled(deleting)
            }
        }
        .padding(20)
        .frame(width: 420)
    }

    private func delete(_ n: Int) async {
        deleting = true
        defer { deleting = false }
        let revoking = n > 0 && revokeCopies
        if let failure = await store.delete(secret, revokeCopies: revoking) {
            model.showToast("Couldn't delete the secret", subtitle: failure, tone: .error)
        } else {
            model.showToast("Secret deleted",
                            subtitle: revoking ? "Its \(SecretsWords.copies(n)) \(n == 1 ? "is" : "are") being revoked." : nil)
            dismiss()
        }
    }
}

// MARK: - Providers

/// Settings → Providers → API keys (web `SettingsKeysPage`): the account's keys, a section per vendor (its name and how
/// many keys) with the vendor's keys in one card, each row its mark, its name, the model a session on it starts on and
/// the engines it runs on. Connecting a key is the web's (OrbitKit has no call to create a provider), so neither the
/// page's Add key nor a vendor's Add is drawn; each key's page is iOS's.
struct SettingsMacKeysPage: View {
    @Environment(AppModel.self) private var model

    /// The web's `VENDOR_NAMES` (ProviderGallery.tsx), a section's head.
    private static let vendorNames = [
        "anthropic": "Anthropic", "openai": "OpenAI", "gemini": "Google Gemini", "deepseek": "DeepSeek",
        "moonshot": "Moonshot (Kimi)", "glm": "Z.AI (GLM)", "minimax": "MiniMax", "qwen": "Qwen", "custom": "Custom",
    ]

    var body: some View {
        let lists = MachinesAndModelsLists(model)
        let groups = Self.vendors(lists.keys)
        let balances = model.agents?.deepSeekBalances ?? [:]
        let cursorModel = MachinesAndModels.cursorModel(lists.runners.filter { $0.online == true })
        let health = model.runners.map { AccountHealthRows($0) } ?? AccountHealthRows()
        SettingsMacPageBody {
            if groups.isEmpty {
                SettingsMacCard {
                    SettingsMacRow(title: ProvidersOverview.noKeys, description: ProvidersOverview.editOnWeb, first: true) { EmptyView() }
                }
            }
            ForEach(groups, id: \.vendor) { group in
                SettingsMacSection(title: Self.vendorNames[group.vendor] ?? group.vendor,
                                   count: group.keys.count == 1 ? "1 key" : "\(group.keys.count) keys") {
                    SettingsMacCard {
                        ForEach(Array(group.keys.enumerated()), id: \.offset) { index, key in
                            keyRow(key, first: index == 0, balance: key.providerID.flatMap { balances[$0] }, cursorModel: cursorModel)
                            if let id = key.providerID, let block = AccountHealth.block(health.blocks, providerID: id) {
                                health.row(block).padding(.leading, 40).padding(.bottom, 10)
                            }
                        }
                    }
                }
            }
        }
        .task { await model.agents?.loadOwnKeys() }
        .task { await model.agents?.loadDeepSeekBalances() }
    }

    /// The keys by vendor, in the order of each vendor's first key (`ProvidersOverview.byVendor`'s groups).
    static func vendors(_ keys: [ConfiguredProvider]) -> [(vendor: String, keys: [ConfiguredProvider])] {
        var out: [(vendor: String, keys: [ConfiguredProvider])] = []
        for key in ProvidersOverview.byVendor(keys) {
            let preset = key.presetSlug ?? ""
            let vendor = preset.isEmpty ? "custom" : (preset == DshRuntime.presetSlug ? "deepseek" : preset)
            if let i = out.firstIndex(where: { $0.vendor == vendor }) { out[i].keys.append(key) }
            else { out.append((vendor, [key])) }
        }
        return out
    }

    private func keyRow(_ key: ConfiguredProvider, first: Bool, balance: ProviderBalanceReading?, cursorModel: String) -> some View {
        HStack(spacing: 12) {
            ProviderMark(provider: key.slug, size: 28, brandKey: key.presetSlug, label: key.label)
            VStack(alignment: .leading, spacing: 2) {
                Text(MachinesAndModels.keyLabel(key.label, presetSlug: key.presetSlug))
                    .font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1).lineLimit(1)
                let model = CursorRuntime.isKey(key) ? cursorModel : MachinesAndModels.defaultModel(key)
                Text([model, ProvidersOverview.keyLine(key)].compactMap { $0 }.joined(separator: " · "))
                    .font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2).lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if key.enabled == false {
                Text(MachinesAndModels.disabled).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3)
            } else if CursorRuntime.keyCheck(key) == .rejected {
                Text(CursorRuntime.keyRejectedTag).font(.orbitSubtext).foregroundStyle(Color.orange)
            } else if let balance, let value = DeepSeekBalance.rowValue(DeepSeekBalance.state(balance)) {
                Text(value.label).font(.orbitSubtext).foregroundStyle(PoolTone.color(value.tone)).monospacedDigit()
            }
        }
        .padding(.vertical, 12)
        .overlay(alignment: .top) {
            if !first { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
        }
    }
}

/// Settings → Providers → Account pools (web `SettingsPoolsPage`, `AccountPools`): no page head, the section's own
/// "Account pools" and its line, then one card of pools, each row its engine's mark, its name and where it stands.
/// Making a pool is the web's (OrbitKit has no create call), so its New pool button is not drawn.
struct SettingsMacPoolsPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let lists = MachinesAndModelsLists(model)
        SettingsMacPageBody {
            SettingsMacSection(title: ProvidersOverview.accountPools, note: ProvidersOverview.accountPoolsDetail) {
                if !lists.memberPools.isEmpty || !lists.ownPools.isEmpty {
                    SettingsMacCard {
                        ForEach(Array(lists.memberPools.enumerated()), id: \.element.id) { index, pool in
                            poolRow(first: index == 0) { CodexPoolRowLabel(pool: SharedPools.asProviderPool(pool)) }
                        }
                        ForEach(Array(lists.ownPools.enumerated()), id: \.element.id) { index, pool in
                            poolRow(first: index == 0 && lists.memberPools.isEmpty) {
                                if ProviderPools.runsCodex(pool) {
                                    CodexPoolRowLabel(pool: pool)
                                } else {
                                    PoolRowLabel(engine: "claude", title: pool.label, line: nil,
                                                 value: ProvidersOverview.poolSummary(pool))
                                }
                            }
                        }
                    }
                }
            }
        }
        .task { await model.agents?.reloadPools() }
        .task { await model.sharedPools?.load() }
    }

    private func poolRow<Label: View>(first: Bool, @ViewBuilder _ label: () -> Label) -> some View {
        label()
            .font(.orbitListTitle)
            .padding(.vertical, 12)
            .overlay(alignment: .top) {
                if !first { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
            }
    }
}

// MARK: - A workspace

/// Settings → Workspaces → one workspace (web `WorkspaceSettingsPage.tsx`): its head (the machine, how many sessions and
/// when it was last used, and a ⋯ menu), then Machines (where the server reports them), Location, Landing, Sessions,
/// SubAgents, Agent environment and Danger zone, each change written as it is made. What the web edits in a drawer — environment variables and instructions — opens
/// the Mac's own workspace form; Always allowed opens a sheet of its answers.
struct SettingsMacWorkspacePage: View {
    @Environment(AppModel.self) private var model
    let workspaceID: String
    @State private var name = ""
    @State private var workDir = ""
    @State private var repoUrl = ""
    @State private var seededFor: String?
    @State private var viewingTools = false
    @State private var managingRules = false
    @State private var confirmingDelete = false
    /// The workspace's own read (GET /agents/:id): its session count and landing setting, which the list leaves out.
    @State private var detail: Agent?
    /// Its always-allowed answers; nil until read.
    @State private var rules: [WorkspacePermissionRule]?
    @State private var landingSaving = false
    @State private var landingError: String?
    /// Which drawers' rows are on screen, so an opening drawer knows whether the page has to move to its row.
    @State private var rowsInView: Set<WorkspaceDrawer> = []

    var body: some View {
        if let agents = model.agents, let workspace = agents.agent(workspaceID) {
            GeometryReader { geometry in
                ScrollViewReader { proxy in
                    page(workspace, agents)
                        // A drawer's row that is out of view comes to the middle of the window, as on the web (the
                        // page scrolls under the 31 pt title-bar band, so the middle of the scroll view is that far
                        // below the window's); one the reader can see (as when they pressed its Edit) stays where
                        // it is.
                        .onChange(of: model.workspaceDrawer) { _, drawer in
                            guard let drawer, drawer.workspaceID == workspace.id, !rowsInView.contains(drawer) else { return }
                            proxy.scrollTo(drawer, anchor: UnitPoint(x: 0.5, y: 0.5 - 31 / (2 * max(geometry.size.height, 1))))
                        }
                }
            }
            .onAppear { seed(workspace) }
            .onChange(of: workspaceID) { _, _ in seed(workspace) }
            .task(id: workspaceID) { await readDetail(agents) }
            .sheet(isPresented: $viewingTools) {
                AgentToolsSheet(
                    mode: .workspace(
                        name: workspace.name, instructions: workspace.appendSystemPrompt ?? "",
                        baseInstructions: !(workspace.systemPrompt ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                        orchestrationOn: model.user?.preferences?.enableOrchestration ?? true),
                    onDone: { viewingTools = false },
                    onEditInstructions: {
                        viewingTools = false
                        model.workspaceDrawer = .instructions(workspace.id)
                    })
            }
            .sheet(isPresented: $managingRules) {
                SettingsMacAlwaysAllowedSheet(workspaceID: workspace.id, agents: agents, rules: $rules)
            }
            .orbitConfirmation("Delete workspace “\(workspace.name)”?", isPresented: $confirmingDelete) {
                Button("Delete", role: .destructive) {
                    Task {
                        await agents.delete(workspace.id)
                        model.selectedSection = .settings
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(workspace.deleteMessage)
            }
        } else {
            Text("This workspace doesn't exist, or isn't yours.")
                .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, SettingsMacColumn.inset)
                .padding(.top, 16)
        }
    }

    /// The head's ⋯ (web: Open console, Duplicate). Duplicate is the web's alone: OrbitKit's create call cannot carry a
    /// workspace's accounts or its worktree setting, so a copy made here would differ from the one it copies.
    private func actionsMenu(_ workspace: Agent) -> some View {
        Menu {
            Button {
                model.openAgent(workspace.id)
            } label: {
                Label("Open console", systemImage: "bubble.left")
            }
        } label: {
            // The web's ⋮: SF Symbols has no upright ellipsis, so the row of dots is turned.
            Image(systemName: "ellipsis")
                .font(.orbitListTitle)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .rotationEffect(.degrees(90))
                .frame(width: 32, height: 32)
                .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .help("Actions")
        .accessibilityLabel("Actions")
    }

    private func page(_ workspace: Agent, _ agents: AgentsModel) -> some View {
        let machine = workspace.runnerId.flatMap { id in model.runners?.runners.first { $0.id == id } }
        let head = SettingsMacHead(title: workspace.name,
                                   subtitle: Self.headline(workspace, detail: detail, runners: model.runners?.runners ?? [])) {
            actionsMenu(workspace)
        }
        return SettingsMacPageBody(head: AnyView(head)) {
            // The web draws Machines above Location (`WorkspaceMachinesPanel`), for any workspace the server
            // reports machines for.
            if workspace.source != nil, workspace.machines != nil {
                SettingsMacWorkspaceMachines(agents: agents, workspace: workspace)
            }
            location(workspace, agents, machine: machine)
            if let landing = detail?.landing {
                landingSection(workspace, landing)
            }
            sessions(workspace, agents, machine: machine)
            SettingsMacSubagentsGroup(workspace: workspace, agents: agents)
            environment(workspace)
            danger(workspace, agents)
        }
        .environment(\.settingsMacWebLineHeights, true)
    }

    private func location(_ workspace: Agent, _ agents: AgentsModel, machine: Runner?) -> some View {
        SettingsMacSection(title: "Location") {
            SettingsMacCard {
                SettingsMacRow(title: "Name", first: true) {
                    field("Name", text: $name)
                        .onSubmit { commit(workspace, agents, UpdateAgentRequest(name: name)) { $0.name != name && !name.isEmpty } }
                }
                if workspace.machines == nil {
                    SettingsMacRow(title: "Machine", description: "A workspace is a folder on one machine.") {
                        if let machine {
                            Button {
                                model.selectedRunnerID = machine.id
                                model.selectedSection = .runners
                            } label: {
                                HStack(spacing: 4) {
                                    Text(RunnerPageFormat.displayName(machine)).font(.orbitTableCell)
                                    Image(systemName: "chevron.right").font(.orbitChevronFine)
                                }
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        } else {
                            Text("—").foregroundStyle(OrbitTokens.Palette.text2)
                        }
                    }
                }
                // As on the web: a local-folder workspace keeps its folder here; only one from GitHub, whose
                // checkouts are per machine, leaves it out.
                if workspace.source != "GITHUB" {
                    SettingsMacRow(title: "Working directory") {
                        field("/path/to/project on the runner", text: $workDir, mono: true)
                            .onSubmit { commit(workspace, agents, UpdateAgentRequest(workDir: workDir)) { ($0.workDir ?? "") != workDir } }
                    }
                }
                SettingsMacRow(title: "Repository URL", description: "Used for project integration. Detected from origin when empty.") {
                    // "" clears it, so the runner detects origin again on its next scan.
                    field("https://github.com/owner/repo", text: $repoUrl, mono: true)
                        .onSubmit {
                            let url = repoUrl.trimmingCharacters(in: .whitespacesAndNewlines)
                            commit(workspace, agents, UpdateAgentRequest(repoUrl: url)) { ($0.repoUrl ?? "") != url }
                        }
                }
            }
        }
    }

    /// The web's `TextSetting`: a 300pt framed field (32 pt, or 30 in the monospaced 12.5 px), written on Return.
    private func field(_ prompt: String, text: Binding<String>, mono: Bool = false) -> some View {
        TextField(prompt, text: text)
            .textFieldStyle(.plain)
            .font(mono ? .orbitInlineCode : .orbitListTitle)
            .padding(.horizontal, 11)
            .frame(width: 300, height: mono ? 30 : 32)
            .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
    }

    /// Landing (web `WorkspaceLandingSetting`): both choices visible, or, for a workspace not from GitHub, the one line
    /// that says how landings push.
    private func landingSection(_ workspace: Agent, _ landing: WorkspaceLandingView) -> some View {
        SettingsMacSection(title: WorkspaceLandingCopy.section) {
            SettingsMacCard {
                if landing.mode == nil {
                    Text(WorkspaceLandingCopy.notGithub)
                        .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
                        .frame(minHeight: 20, alignment: .leading)   // the web's 13 px line at 1.6
                        .padding(.vertical, 12).padding(.horizontal, 16)
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(WorkspaceLandingCopy.lead).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
                        landingChoice(WorkspaceLandingCopy.pushAsMe, badge: WorkspaceLandingCopy.defaultBadge,
                                      body: WorkspaceLandingCopy.pushAsMeBody, mode: "PUSH_AS_ME", workspace, landing)
                        landingChoice(WorkspaceLandingCopy.pullRequest, badge: nil,
                                      body: WorkspaceLandingCopy.pullRequestBody, mode: "PULL_REQUEST", workspace, landing)
                        if let pending = landing.permissionsPending {
                            landingNotice(WorkspaceLandingCopy.permissionsText(account: pending.account))
                        }
                        if let refusal = WorkspaceLandingCopy.refusal(landing) {
                            landingNotice(WorkspaceLandingCopy.refused + " " + WorkspaceLandingCopy.refusalText(
                                branch: refusal.branch, repo: WorkspaceLandingCopy.repoSlug(workspace.repoUrl), message: refusal.message))
                        }
                        if let landingError {
                            Text(landingError).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.errorSolid)
                        }
                    }
                    .padding(.vertical, 14)
                }
            }
        }
    }

    private func landingChoice(_ name: String, badge: String?, body: String, mode: String, _ workspace: Agent,
                               _ landing: WorkspaceLandingView) -> some View {
        let selected = landing.mode == mode
        let unavailable = mode == "PUSH_AS_ME" && !landing.pushAsMe.available
        return Button { chooseLanding(mode, workspace) } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(name).font(.orbitListTitle.weight(.medium)).foregroundStyle(OrbitTokens.Palette.text1)
                        if let badge {
                            Text(badge).font(.orbitBadge)
                                .foregroundStyle(OrbitTokens.Palette.brand)
                                .padding(.horizontal, 6).padding(.vertical, 1)
                                .background(OrbitTokens.Palette.brandTint, in: Capsule())
                        }
                    }
                    Text(body).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
                        .fixedSize(horizontal: false, vertical: true)
                    if mode == "PUSH_AS_ME", landing.pushAsMe.reason == "GITHUB_NOT_CONNECTED" {
                        Text(WorkspaceLandingCopy.notConnected).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(12)
            .background(selected ? OrbitTokens.Palette.brandTint : Color.clear,
                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                .strokeBorder(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.border, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(landingSaving || unavailable)
        .opacity(unavailable ? 0.55 : 1)
        .accessibilityIdentifier("landing-choice-\(mode)")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func landingNotice(_ text: String) -> some View {
        Text(text)
            .font(.orbitNote)
            .foregroundStyle(ProjectPalette.warningInk)
            .fixedSize(horizontal: false, vertical: true)
            .orbitAmberNotice()
    }

    private func chooseLanding(_ mode: String, _ workspace: Agent) {
        guard detail?.landing?.mode != mode else { return }
        landingSaving = true
        landingError = nil
        Task {
            if let why = await model.setLandingMode(mode, inWorkspace: workspace.id) { landingError = why }
            else { detail = await model.workspaceDetail(workspace.id) }
            landingSaving = false
        }
    }

    private func sessions(_ workspace: Agent, _ agents: AgentsModel, machine: Runner?) -> some View {
        let claudeInstalled = machine?.engines?.contains { $0.engine == "claude" && $0.installed == true } ?? false
        let env = workspace.env ?? [:]
        let compact = SessionSettingsPanel.compactValue(env)
        return SettingsMacSection(title: "Sessions") {
            SettingsMacCard {
                // The web's row: its short line, the long one on hover, the switch at the end.
                SettingsMacRow(title: WorktreeIsolationDialog.switchLabel, description: "Each session runs in its own git worktree.",
                               first: true) {
                    WorktreeIsolationSwitch(workspace: workspace)
                        .toggleStyle(.switch)
                        .labelsHidden()
                        .tint(OrbitTokens.Palette.brand)
                }
                .help(WorktreeIsolationDialog.switchDetail)
                SettingsMacRow(title: "Model", detail: Self.modelLine(workspace, agents,
                                                                    smart: model.user?.preferences?.smartModelSelection ?? true)) {
                    EmptyView()
                }
                if claudeInstalled {
                    // The web's AutoCompactSelect: its label over a full-width Select, the hint under it. Its 13 px
                    // label on a 21 pt line 6 pt above the Select, and its 12 px hint in 18 pt lines 6 pt under it.
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Compact Claude Code sessions at")
                            .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text1)
                            .frame(minHeight: 21, alignment: .leading)
                        MacWebSelect(label: "Compact Claude Code sessions at",
                                     options: SessionSettingsPanel.compactOptions(current: compact).map { MacWebSelect<String>.Option(value: $0.value, label: $0.label) },
                                     selection: Binding(get: { compact }, set: { size in
                                         guard size != compact else { return }
                                         Task { await agents.save(workspace.id, UpdateAgentRequest(env: SessionSettingsPanel.env(env, compactAt: size))) }
                                     }),
                                     fills: true)
                        Text("Claude Code summarizes a conversation when it gets close to this size. A smaller size spends less quota on long sessions, but they can lose detail. Applies from the next time a session starts.")
                            .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                            .lineSpacing(3)
                            .padding(.vertical, 1.5)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, 12)
                    .padding(.top, 1)
                    .overlay(alignment: .top) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                }
            }
        }
    }

    private func environment(_ workspace: Agent) -> some View {
        let env = (workspace.env ?? [:]).keys.sorted()
        let instructions = (workspace.appendSystemPrompt ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return SettingsMacSection(title: "Agent environment") {
            SettingsMacCard {
                // Each opens its own drawer at the window's right, as the web's (`WorkspaceDrawerHost`).
                SettingsMacRow(title: "Environment variables", description: env.isEmpty ? "None" : env.joined(separator: ", "),
                               first: true) {
                    Button("Edit") { model.workspaceDrawer = .environment(workspace.id) }.buttonStyle(MacWebButtonStyle())
                }
                .modifier(drawerRow(.environment(workspace.id)))
                SettingsMacRow(title: "Instructions",
                               description: instructions.isEmpty
                                   ? "Added to every run's runtime instructions · none yet"
                                   : "Added to every run's runtime instructions · \(instructions.count) characters") {
                    Button("Edit") { model.workspaceDrawer = .instructions(workspace.id) }.buttonStyle(MacWebButtonStyle())
                }
                .modifier(drawerRow(.instructions(workspace.id)))
                SettingsMacRow(title: "Agent tools", description: AgentToolsCopy.workspaceRow) {
                    Button("View") { viewingTools = true }.buttonStyle(MacWebButtonStyle())
                }
                SettingsMacRow(title: "Always allowed", description: Self.alwaysAllowedLine(rules?.count ?? 0)) {
                    Button("Manage") { managingRules = true }.buttonStyle(MacWebButtonStyle())
                }
            }
        }
    }

    private func drawerRow(_ drawer: WorkspaceDrawer) -> WorkspaceDrawerRow {
        WorkspaceDrawerRow(drawer: drawer, rowsInView: $rowsInView)
    }

    private func danger(_ workspace: Agent, _ agents: AgentsModel) -> some View {
        SettingsMacSection(title: "Danger zone") {
            SettingsMacCard {
                SettingsMacRow(title: "Disable workspace",
                               description: "Park it: no new sessions start here until you turn it back on.", first: true) {
                    SettingsMacSwitch(label: "Disable workspace", isOn: Binding(
                        get: { workspace.enabled == false },
                        set: { off in Task { await agents.save(workspace.id, UpdateAgentRequest(enabled: !off)) } }))
                }
                SettingsMacRow(title: "Delete workspace",
                               description: "Leaves your list; its sessions and tasks are kept and stay linked to it.") {
                    Button("Delete") { confirmingDelete = true }.buttonStyle(MacWebButtonStyle(kind: .danger))
                }
            }
        }
    }

    private func seed(_ workspace: Agent) {
        guard seededFor != workspace.id else { return }
        seededFor = workspace.id
        name = workspace.name
        workDir = workspace.workDir ?? ""
        repoUrl = workspace.repoUrl ?? ""
    }

    private func readDetail(_ agents: AgentsModel) async {
        detail = nil
        rules = nil
        async let read = model.workspaceDetail(workspaceID)
        async let answers = agents.permissionRules(workspaceID)
        detail = await read
        rules = await answers
    }

    /// Writes the field when it differs from what the workspace has.
    private func commit(_ workspace: Agent, _ agents: AgentsModel, _ req: UpdateAgentRequest, if changed: (Agent) -> Bool) {
        guard changed(workspace) else { return }
        Task { await agents.save(workspace.id, req) }
    }

    /// The line under the page's title, as the web's headline: "On mac-studio · 3 sessions · last used 4m ago". The count
    /// is the workspace's own read's; the last use is the list's when that read has not come back.
    static func headline(_ workspace: Agent, detail: Agent?, runners: [Runner], now: Date = Date()) -> String {
        let machine = workspace.runnerId.flatMap { id in runners.first { $0.id == id } }
        let count = detail?.sessionCount
        let lastActive = detail?.lastActiveAt ?? workspace.lastActiveAt
        return [
            workspace.machineCountLabel ?? machine.map { "On \(RunnerPageFormat.displayName($0))" } ?? "On no machine",
            count.map { $0 == 1 ? "1 session" : "\($0) sessions" },
            lastActive.flatMap { iso in RelativeTime.parse(iso).map { "last used \(ago($0, now: now))" } },
        ].compactMap { $0 }.joined(separator: " · ")
    }

    /// The web's `ago` (lib/runnerEngines.ts): just now, then minutes, hours and days.
    static func ago(_ date: Date, now: Date) -> String {
        let diff = now.timeIntervalSince(date)
        if diff < 60 { return "just now" }
        if diff < 3600 { return "\(Int(diff / 60))m ago" }
        if diff < 86_400 { return "\(Int(diff / 3600))h ago" }
        return "\(Int(diff / 86_400))d ago"
    }

    /// The Model row's line, as the web's: what a new session here starts on — the model by its catalogue name, and the
    /// engine and credential it runs through — and, while Route by tier is on, that task runs pick their own.
    /// In the web's `.rd-form-derived` words: 12pt grey, the model's name in its `<b>` (11.5 monospaced, medium, darker).
    static func modelLine(_ workspace: Agent, _ agents: AgentsModel, smart: Bool) -> Text {
        func words(_ text: String) -> Text { Text(text).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3) }
        let configured = agents.configuredProviders
        let engine = workspace.defaultEngine(configured: configured)
        let via = SessionProviderChoices.engineVia(engine: engine, provider: workspace.defaultProvider, configured: configured)
        let id = agents.effectiveDefaultModel(for: workspace)
        let name = Text(id.isEmpty ? "Managed by the provider"
            : AgentDefaults.friendlyName(id, catalog: agents.modelCatalog(for: workspace.runnerId)))
            .font(.orbitMono).fontWeight(.medium).foregroundStyle(OrbitTokens.Palette.text2)
        return smart
            ? words("Task runs: model picked per task by smart selection. Sessions you open yourself: ") + name
                + words(" · \(via) on this runner.")
            : words("Model ") + name + words(" · \(via) on this runner. Pick a different one from the session composer.")
    }

    static func alwaysAllowedLine(_ count: Int) -> String {
        count == 0 ? "Nothing yet" : "\(count) \(count == 1 ? "tool" : "tools") you said “don’t ask again” for"
    }
}

/// The workspace page's SubAgents group (web `SubagentSettings`): a small-caps head over three rows — SubAgents,
/// Workflows (which follows SubAgents) and Providers (the account's block list) — each written as it changes, as the
/// web's page saves them.
private struct SettingsMacSubagentsGroup: View {
    @Environment(AppModel.self) private var app
    let workspace: Agent
    let agents: AgentsModel
    @State private var editingProviders = false
    @Environment(\.settingsMacWebLineHeights) private var webLineHeights

    var body: some View {
        let enabled = workspace.subagentsEnabled ?? true
        let blocked = app.user?.preferences?.subagentBlockedProviders ?? []
        VStack(alignment: .leading, spacing: 0) {
            Text(SubagentSettings.groupTitle.uppercased())
                .font(webLineHeights ? .orbitCaps : .orbitSectionLabel)
                .kerning(0.6)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(minHeight: webLineHeights ? 17 : nil)
                .padding(.bottom, webLineHeights ? 10 : 8)
            SettingsMacRow(title: SubagentSettings.enabledTitle, description: SubagentSettings.enabledDetail, small: true) {
                SettingsMacSwitch(label: SubagentSettings.enabledTitle, isOn: Binding(
                    get: { enabled }, set: { save(UpdateAgentRequest(subagentsEnabled: $0)) }))
            }
            SettingsMacRow(title: SubagentSettings.workflowsTitle, description: SubagentSettings.workflowsDetail, small: true) {
                SettingsMacSwitch(label: SubagentSettings.workflowsTitle, isOn: Binding(
                    get: { SubagentSettings.workflowsOn(subagentsEnabled: enabled, workflowsEnabled: workspace.workflowsEnabled ?? true) },
                    set: { save(UpdateAgentRequest(workflowsEnabled: $0)) }))
                    .disabled(!enabled)
            }
            SettingsMacRow(title: SubagentSettings.providers, description: SubagentSettings.providersDetail, small: true) {
                Button(agents.subagentTiers.map { SubagentSettings.providersButton($0.providers, blocked: blocked) }
                       ?? SubagentSettings.edit) { editingProviders = true }
                    .buttonStyle(MacWebButtonStyle())
                    .disabled(agents.subagentTiers == nil)
                    .sheet(isPresented: $editingProviders) { SubagentProvidersSheet(agents: agents) }
            }
        }
        // The web's group is no `.settings-section`: its head sits 12 pt under the card above (not the sections'
        // 28) and the next section starts right under its last row.
        .padding(.top, webLineHeights ? -16 : 0)
        .padding(.bottom, webLineHeights ? -28 : 0)
        .task { if agents.subagentTiers == nil { await agents.loadSubagentTiers() } }
    }

    private func save(_ req: UpdateAgentRequest) {
        Task { await agents.save(workspace.id, req) }
    }
}

/// Always allowed (web `WorkspacePermissionRules`, in its drawer): each call this workspace's sessions no longer ask
/// about, with a button that has them ask again.
private struct SettingsMacAlwaysAllowedSheet: View {
    let workspaceID: String
    let agents: AgentsModel
    @Binding var rules: [WorkspacePermissionRule]?
    @Environment(\.dismiss) private var dismiss
    @State private var revoking: String?
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Always allowed").font(.orbitCardTitle).foregroundStyle(OrbitTokens.Palette.text1)
            if let rules {
                if rules.isEmpty {
                    note("Nothing yet. Answering an approval with “always allow” records it here, and this workspace's sessions stop asking about that call.")
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(rules) { rule in
                            HStack(spacing: 8) {
                                Text(rule.ruleContent.isEmpty ? rule.toolName : "\(rule.toolName)(\(rule.ruleContent))")
                                    .font(.orbitInlineCode)
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                    .lineLimit(2)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                Button { Task { await revoke(rule) } } label: { Image(systemName: "trash") }
                                    .buttonStyle(MacWebButtonStyle(kind: .text, small: true))
                                    .disabled(revoking == rule.id)
                                    .help("Ask about this again")
                                    .accessibilityLabel("Ask about this again")
                            }
                            .padding(.vertical, 8)
                            .overlay(alignment: .top) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                        }
                    }
                    note("Handed to Claude when a session starts, and checked by Orbit when Codex or Kimi asks. A command skips the prompt only when every part of it is covered.")
                }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
            if let failure {
                Text("Couldn't revoke the permission rule: \(failure)")
                    .font(.orbitNote).foregroundStyle(OrbitTokens.Palette.errorSolid)
            }
            HStack {
                Spacer()
                Button("Done") { dismiss() }.buttonStyle(MacWebButtonStyle()).keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 480)
        .task { if rules == nil { rules = await agents.permissionRules(workspaceID) } }
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2).fixedSize(horizontal: false, vertical: true)
    }

    private func revoke(_ rule: WorkspacePermissionRule) async {
        revoking = rule.id
        failure = await agents.removePermissionRule(workspaceID, ruleID: rule.id)
        if failure == nil { rules = await agents.permissionRules(workspaceID) ?? rules?.filter { $0.id != rule.id } }
        revoking = nil
    }
}
// MARK: - A workspace's drawers

/// Which of a workspace's drawers is open (`AppModel.workspaceDrawer`), and for which workspace.
enum WorkspaceDrawer: Hashable {
    case environment(String)
    case instructions(String)

    var workspaceID: String {
        switch self {
        case .environment(let id), .instructions(let id): return id
        }
    }
}

/// The row a drawer edits, on the workspace page: where that page scrolls to, and whether any of it is on screen.
private struct WorkspaceDrawerRow: ViewModifier {
    let drawer: WorkspaceDrawer
    @Binding var rowsInView: Set<WorkspaceDrawer>

    func body(content: Content) -> some View {
        content
            .id(drawer)
            .onGeometryChange(for: Bool.self) { row in
                row.bounds(of: .scrollView)?.intersects(CGRect(origin: .zero, size: row.size)) ?? false
            } action: { inView in
                if inView { rowsInView.insert(drawer) } else { rowsInView.remove(drawer) }
            }
    }
}

/// The open workspace drawer, over the whole window. It goes when Settings does.
struct WorkspaceDrawerHost: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if let drawer = model.workspaceDrawer, let agents = model.agents, let workspace = agents.agent(drawer.workspaceID) {
                switch drawer {
                case .environment:
                    WorkspaceEnvDrawer(workspace: workspace, agents: agents) { model.workspaceDrawer = nil }
                case .instructions:
                    WorkspaceInstructionsDrawer(workspace: workspace, agents: agents) { model.workspaceDrawer = nil }
                }
            }
        }
        .onChange(of: model.selectedSection) { _, _ in model.workspaceDrawer = nil }
    }
}

/// The web's `Drawer` at the window's right edge (`.orbit-drawer[data-placement='right']`): the page dimmed behind it, a
/// panel `width` wide with its left corners rounded; a head with ✕ before the title, the body, the foot with its presses.
/// A click on the dimmed page or Escape closes it.
struct MacSideDrawer<Content: View, Footer: View>: View {
    let title: String
    var width: CGFloat = 520
    let close: () -> Void
    @ViewBuilder let content: Content
    @ViewBuilder let footer: Footer

    var body: some View {
        ZStack(alignment: .trailing) {
            Color.black.opacity(0.45)
                .ignoresSafeArea()
                .contentShape(Rectangle())
                .onTapGesture(perform: close)
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Button(action: close) {
                        Image(systemName: "xmark")
                            .font(.orbitGlyph)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .frame(width: 24, height: 24)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .keyboardShortcut(.cancelAction)
                    .accessibilityLabel("Close")
                    Text(title)
                        .font(.orbitProjectCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                ScrollView {
                    content
                        .padding(24)
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                }
                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                HStack(spacing: 8) {
                    footer
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            .frame(width: width)
            .frame(maxHeight: .infinity)
            .background(OrbitTokens.Palette.bgBase)
            .clipShape(UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: 18, style: .continuous))
            .overlay {
                UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: 18, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
            }
            // The web's two shadows (`-12px 0 32px` at .08, `-2px 0 6px` at .04).
            .shadow(color: .black.opacity(0.08), radius: 16, x: -12)
            .shadow(color: .black.opacity(0.04), radius: 3, x: -2)
            .ignoresSafeArea()
        }
    }
}

/// The web's `.orbit-input`: a framed 32pt field.
private struct MacDrawerField<Field: View>: View {
    @ViewBuilder let field: Field

    var body: some View {
        field
            .textFieldStyle(.plain)
            .font(.orbitControl)
            .padding(.horizontal, 11)
            .frame(height: 32)
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
    }
}

/// Environment variables (web `EnvDrawer`): a row per variable — its name, its value masked, Remove — then Add variable;
/// Save writes them all at once, without the rows whose name is empty.
private struct WorkspaceEnvDrawer: View {
    let workspace: Agent
    let agents: AgentsModel
    let close: () -> Void

    private struct Row: Identifiable {
        let id = UUID()
        var key: String
        var value: String
    }

    @State private var rows: [Row] = []

    var body: some View {
        MacSideDrawer(title: "Environment variables", close: close) {
            VStack(spacing: 8) {
                ForEach($rows) { $row in
                    HStack(spacing: 8) {
                        // The web's 38% of the drawer's body.
                        MacDrawerField { TextField("KEY", text: $row.key) }
                            .frame(width: 179)
                        // These commonly hold tokens, so the value is masked, as on the web.
                        MacDrawerField { SecureField("value", text: $row.value) }
                        Button { rows.removeAll { $0.id == row.id } } label: {
                            Image(systemName: "trash")
                                .font(.orbitGlyph)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .frame(width: 32, height: 32)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .help("Remove")
                        .accessibilityLabel("Remove")
                    }
                }
                Button { rows.append(Row(key: "", value: "")) } label: {
                    Label("Add variable", systemImage: "plus")
                        .font(.orbitListTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .frame(maxWidth: .infinity)
                        .frame(height: 32)
                        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                            .strokeBorder(OrbitTokens.Palette.border, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        } footer: {
            Button("Cancel", action: close).buttonStyle(MacWebButtonStyle())
            Button("Save") {
                var env: [String: String] = [:]
                for row in rows {
                    let key = row.key.trimmingCharacters(in: .whitespaces)
                    if !key.isEmpty { env[key] = row.value }
                }
                Task { await agents.save(workspace.id, UpdateAgentRequest(env: env)) }
                close()
            }
            .buttonStyle(MacWebButtonStyle(kind: .primary))
        }
        .onAppear {
            rows = (workspace.env ?? [:]).sorted { $0.key < $1.key }.map { Row(key: $0.key, value: $0.value) }
        }
    }
}

/// Instructions (web `InstructionsDrawer`): one twelve-line box for what is added to every run's runtime instructions;
/// Save writes it trimmed, so an emptied box clears it.
private struct WorkspaceInstructionsDrawer: View {
    let workspace: Agent
    let agents: AgentsModel
    let close: () -> Void

    @State private var draft = ""

    var body: some View {
        MacSideDrawer(title: "Instructions", close: close) {
            TextEditor(text: $draft)
                .font(.orbitControl)
                .scrollContentBackground(.hidden)
                .padding(.horizontal, 7)
                .padding(.vertical, 5)
                .frame(height: 12 * 22 + 10)
                .overlay(alignment: .topLeading) {
                    if draft.isEmpty {
                        Text("Added to every run's runtime instructions (optional)")
                            .font(.orbitControl)
                            .foregroundStyle(OrbitTokens.Palette.text4)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 5)
                            .allowsHitTesting(false)
                    }
                }
                .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
                .accessibilityLabel("Instructions")
        } footer: {
            Button("Cancel", action: close).buttonStyle(MacWebButtonStyle())
            Button("Save") {
                let value = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                Task { await agents.save(workspace.id, UpdateAgentRequest(appendSystemPrompt: value)) }
                close()
            }
            .buttonStyle(MacWebButtonStyle(kind: .primary))
        }
        .onAppear { draft = workspace.appendSystemPrompt ?? "" }
    }
}

// MARK: - A workspace's machines

/// Settings → a workspace → Machines, as the web's `WorkspaceMachinesPanel` draws it above Location: the section's
/// title and its lead line, then one framed card per attached machine (its name, its path, whether it is online)
/// and the hint under them, with no card around the hint. A workspace from GitHub adds what the web lets it edit:
/// the count and "+ Add machine", each machine's routing and Remove, Retry for a failed clone, and dragging to
/// reorder. The iPhone keeps its own `WorkspaceMachinesSection` in the workspace form.
private struct SettingsMacWorkspaceMachines: View {
    @Environment(AppModel.self) private var app
    let agents: AgentsModel
    let workspace: Agent
    @State private var adding = false
    @State private var busy = false
    @State private var failure: String?

    private static let lastNote = "Cannot remove the last machine. Delete the workspace instead."
    private var machines: [WorkspaceMachine] { workspace.machines ?? [] }
    private var editable: Bool { workspace.source == "GITHUB" }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // `.settings-section-head` (24 pt line, 10 under it) and `.settings-section-description` (13 px at 1.6,
            // pulled up 4 and 10 under it).
            Text("Machines")
                .font(.orbitCardTitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .frame(minHeight: 24)
            Text(editable && !machines.isEmpty
                 ? "Drag to reorder. Auto uses the first eligible machine in priority order."
                 : "Manage where this workspace runs.")
                .font(.orbitSubtext)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .frame(minHeight: 20)
                .padding(.top, 6)
                .padding(.bottom, 10)
            // `.wm-stack`: 8 between its parts.
            VStack(alignment: .leading, spacing: 8) {
                if editable { summary }
                ForEach(machines) { machine in
                    if editable && machines.count > 1 {
                        card(machine)
                            .draggable(machine.id)
                            .dropDestination(for: String.self) { ids, _ in
                                guard !busy, let id = ids.first, let from = index(of: id),
                                      let to = index(of: machine.id), from != to else { return false }
                                reorder(from: from, to: to)
                                return true
                            }
                    } else {
                        card(machine)
                    }
                }
                if let hint { Self.small(hint) }
                if let failure {
                    Text(failure).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.errorSolid)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .disabled(busy)
        .sheet(isPresented: $adding) {
            WorkspaceAttachSheet(agents: agents, workspaceID: workspace.id)
        }
    }

    private var hint: String? {
        if !editable { return "Local-folder workspaces run on one machine." }
        if machines.count == 1 { return Self.lastNote }
        return machines.count > 1 ? "Manual-only machines run sessions only when explicitly selected." : nil
    }

    /// The web's `<small>`: 0.8 of the section's 14 px, in the body colour, at 1.6.
    private static func small(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11.2))
            .foregroundStyle(OrbitTokens.Palette.text1)
            .frame(minHeight: 18)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// `.wm-summary`: the count (or that there is none) in bold, and "+ Add machine" at the far end.
    private var summary: some View {
        HStack(spacing: 8) {
            Text(machines.isEmpty
                 ? "No machines attached. Add a machine to start new sessions in this workspace."
                 : "\(machines.count) attached machine\(machines.count == 1 ? "" : "s")")
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(OrbitTokens.Palette.text1)
            Spacer(minLength: 0)
            Button("+ Add machine") { failure = nil; adding = true }
                .buttonStyle(.borderedProminent)
        }
    }

    /// `.wm-card`: 14 px padding inside a 1 px border, 10 px corners, on the base background.
    private func card(_ machine: WorkspaceMachine) -> some View {
        let runner = agents.runnerRow(machine.runnerId) ?? machine.runner
        let name = runner.map { RunnerPageFormat.displayName($0) } ?? machine.name
        let online = runner.map(AgentListLogic.isOnline) == true
        let presence = ManagedRunnerLogic.row(runnerID: machine.runnerId, status: app.managedRunner?.status)?.label
            ?? (online ? "Online" : "Offline")
        let chips = (runner?.capabilities ?? []).filter { !$0.contains("/v") && !$0.hasSuffix("-v1") }
        let first = machines.first?.id == machine.id
        let last = machines.count == 1
        return HStack(alignment: .center, spacing: 8) {
            if editable && !last {
                Text("⠿").font(.system(size: 14)).foregroundStyle(OrbitTokens.Palette.text1)
                    .accessibilityLabel("Reorder \(name)")
            }
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Text(name).font(.system(size: 14, weight: .bold)).foregroundStyle(OrbitTokens.Palette.text1)
                        .frame(minHeight: 22)
                    ForEach(chips, id: \.self) { chip in
                        SettingsMacMachineBadge(text: Self.chipLabel(chip), tone: .neutral)
                    }
                    if editable && first { SettingsMacMachineBadge(text: "1st priority", tone: .info) }
                }
                Text(Self.homeShortPath(machine.workDir ?? ""))
                    .font(.system(size: 14, design: .monospaced))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .frame(minHeight: 22)
                    .textSelection(.enabled)
                    .help(machine.workDir ?? "")
                HStack(spacing: 8) {
                    SettingsMacMachineBadge(text: presence, tone: online ? .success : .neutral)
                    if editable, let state = machine.cloneState {
                        let heard = first ? app.cloneLedger.heard(workspace.id) : nil
                        let progress = state == "CLONING" && heard?.state == .cloning ? heard?.progress : nil
                        SettingsMacMachineBadge(
                            text: state.capitalized + (progress.map { " \($0)%" } ?? ""),
                            tone: state == "FAILED" ? .error : state == "READY" ? .success : .warning)
                        if state == "FAILED" {
                            Button("Retry") { change(.retryClone(machineID: machine.id)) }
                                .controlSize(.small)
                                .help(machine.cloneError ?? "")
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if editable {
                HStack(spacing: 8) {
                    Picker("\(name) routing", selection: Binding(get: { machine.schedulingMode }, set: {
                        change(.scheduling(machineID: machine.id, automatic: $0 == "AUTO"))
                    })) {
                        Text("Auto").tag("AUTO")
                        Text("Manual only").tag("MANUAL")
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .fixedSize()
                    Button("Remove") { change(.detach(machineID: machine.id)) }
                        .controlSize(.small)
                        .disabled(last)
                        .help(last ? Self.lastNote : "")
                }
            }
        }
        .padding(15)
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(name)
    }

    /// The web's `OS_LABEL` for an `os:` capability; any other capability as it is.
    private static func chipLabel(_ capability: String) -> String {
        switch capability {
        case "os:darwin": return "macOS"
        case "os:linux": return "Linux"
        case "os:windows": return "Windows"
        default: return capability.hasPrefix("os:") ? String(capability.dropFirst(3)) : capability
        }
    }

    /// The web's `homeShortPath`: a home folder (`/Users/<name>`, `/home/<name>`, `/root`) at the front becomes `~`.
    static func homeShortPath(_ path: String) -> String {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        let home = parts.count > 1 && parts[0].isEmpty
            ? (parts[1] == "root" ? 2 : (parts[1] == "Users" || parts[1] == "home") && parts.count > 2 && !parts[2].isEmpty ? 3 : 0)
            : 0
        guard home > 0 else { return path }
        return (["~"] + parts.dropFirst(home)).joined(separator: "/")
    }

    private func index(of id: String) -> Int? { machines.firstIndex { $0.id == id } }

    private func reorder(from: Int, to: Int) {
        var ids = machines.map(\.id)
        guard ids.indices.contains(from), ids.indices.contains(to) else { return }
        ids.insert(ids.remove(at: from), at: to)
        change(.reorder(machineIDs: ids))
    }

    private func change(_ request: WorkspaceMachineChange) {
        guard !busy else { return }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do { try await agents.changeMachine(in: workspace.id, request) }
            catch { failure = APIClient.failureReason(error) }
        }
    }
}

/// The web's `Badge` (components/ui/Badge.css): 12 px on a 20 px line, 7 px at the sides inside a 1 px border,
/// 4 px corners, in its tone's colours (components/ui/foundation.css).
private struct SettingsMacMachineBadge: View {
    enum Tone { case neutral, info, success, warning, error }
    let text: String
    let tone: Tone

    var body: some View {
        Text(text)
            .font(.system(size: 12))
            .lineLimit(1)
            .foregroundStyle(foreground)
            .frame(height: 22)
            .padding(.horizontal, 8)
            .background(background, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
            .fixedSize()
    }

    private var foreground: Color {
        switch tone {
        case .neutral: return OrbitTokens.Palette.text1
        case .info: return Color(light: OrbitTokens.hex(0x3370FF), dark: OrbitTokens.hex(0x2E62DC))
        case .success: return Color(light: OrbitTokens.hex(0x2EA121), dark: OrbitTokens.hex(0x399C50))
        case .warning: return OrbitTokens.Palette.badgeWarning
        case .error: return Color(light: OrbitTokens.hex(0xF54A45), dark: OrbitTokens.hex(0xCF726C))
        }
    }

    private var background: Color {
        switch tone {
        case .neutral: return Color(light: OrbitTokens.hex(0xF5F5F5), dark: OrbitTokens.hex(0x3C3C3F))
        case .info: return Color(light: OrbitTokens.hex(0xF0F7FF), dark: OrbitTokens.hex(0x14192C))
        case .success: return Color(light: OrbitTokens.hex(0xD7E0D3), dark: OrbitTokens.hex(0x152119))
        case .warning: return OrbitTokens.Palette.badgeWarningBg
        case .error: return Color(light: OrbitTokens.hex(0xFFF3F0), dark: OrbitTokens.hex(0x291B1B))
        }
    }
}

#endif
