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
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.paneGutter + 16)
            .padding(.top, 16)
            .padding(.bottom, 48)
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

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title)
                    .font(.orbitCardTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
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

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
    }
}

/// `SettingsRow`: the title and its line on the left, the control on the right. Every row but a card's first draws
/// the subtle line above it.
struct SettingsMacRow<Control: View>: View {
    let title: String
    var description: String? = nil
    var first = false
    @ViewBuilder let control: Control

    var body: some View {
        HStack(alignment: .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                if let description, !description.isEmpty {
                    Text(description)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .frame(maxWidth: 600, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            control
        }
        .padding(.vertical, 12)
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

    var body: some View {
        HStack(spacing: 2) {
            ForEach(tabs, id: \.value) { tab in
                let on = tab.value == selection
                Button { selection = tab.value } label: {
                    HStack(spacing: 6) {
                        Text(tab.label).font(.orbitTableCell.weight(on ? .semibold : .regular))
                        Text("\(tab.count)")
                            .font(.orbitBadge.monospaced())
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                    .foregroundStyle(on ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2)
                    .padding(.horizontal, 12).padding(.vertical, 5)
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

/// Settings → Providers → API keys (web `SettingsKeysPage`): the account's keys, by vendor, usable from every machine.
/// Connecting a key is the web's (OrbitKit has no call to create a provider); each key's page is iOS's.
struct SettingsMacKeysPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let lists = MachinesAndModelsLists(model)
        Form {
            MachinesAndModelsKeysSection(keys: lists.keys, balances: model.agents?.deepSeekBalances ?? [:],
                                         cursorModel: MachinesAndModels.cursorModel(lists.runners.filter { $0.online == true }),
                                         health: model.runners.map { AccountHealthRows($0) } ?? AccountHealthRows())
        }
        .orbitRevealSurface()
        .formStyle(.grouped)
        .task { await model.agents?.loadOwnKeys() }
        .task { await model.agents?.loadDeepSeekBalances() }
    }
}

/// Settings → Providers → Account pools (web `SettingsPoolsPage`): several accounts under one name.
struct SettingsMacPoolsPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let lists = MachinesAndModelsLists(model)
        Form {
            if lists.memberPools.isEmpty && lists.ownPools.isEmpty {
                // The page's head already says what a pool is; making one is the web's (OrbitKit has no create call).
                Section {
                    Text("No account pools yet.").foregroundStyle(.secondary)
                }
            }
            MachinesAndModelsPoolsSection(memberPools: lists.memberPools, ownPools: lists.ownPools, open: nil)
        }
        .orbitRevealSurface()
        .formStyle(.grouped)
        .task { await model.agents?.reloadPools() }
        .task { await model.sharedPools?.load() }
    }
}

// MARK: - A workspace

/// Settings → Workspaces → one workspace (web `WorkspaceSettingsPage.tsx`): Location, Sessions, Agent environment and
/// Danger zone, each a card of rows, each change written as it is made. What the web edits in a drawer — environment
/// variables, instructions, SubAgents — opens the Mac's own workspace form.
struct SettingsMacWorkspacePage: View {
    @Environment(AppModel.self) private var model
    let workspaceID: String
    @State private var name = ""
    @State private var workDir = ""
    @State private var seededFor: String?
    @State private var editing = false
    @State private var viewingTools = false
    @State private var confirmingDelete = false

    var body: some View {
        if let agents = model.agents, let workspace = agents.agent(workspaceID) {
            page(workspace, agents)
                .onAppear { seed(workspace) }
                .onChange(of: workspaceID) { _, _ in seed(workspace) }
                .sheet(isPresented: $editing) { AgentSettingsSheet(agents: agents, agent: workspace) }
                .sheet(isPresented: $viewingTools) {
                    AgentToolsSheet(
                        mode: .workspace(
                            name: workspace.name, instructions: workspace.appendSystemPrompt ?? "",
                            baseInstructions: !(workspace.systemPrompt ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                            orchestrationOn: model.user?.preferences?.enableOrchestration ?? true),
                        onDone: { viewingTools = false },
                        onEditInstructions: {
                            viewingTools = false
                            editing = true
                        })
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
                .padding(.horizontal, OrbitTokens.Space.paneGutter + 16)
        }
    }

    private func page(_ workspace: Agent, _ agents: AgentsModel) -> some View {
        let machine = workspace.runnerId.flatMap { id in model.runners?.runners.first { $0.id == id } }
        let env = (workspace.env ?? [:]).keys.sorted()
        let instructions = workspace.appendSystemPrompt ?? ""
        return SettingsMacPageBody {
            SettingsMacSection(title: "Location") {
                SettingsMacCard {
                    SettingsMacRow(title: "Name", first: true) {
                        TextField("Name", text: $name)
                            .textFieldStyle(.roundedBorder)
                            .frame(width: 260)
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
                        SettingsMacRow(title: "Working directory") {
                            TextField("/path/to/project on the runner", text: $workDir)
                                .textFieldStyle(.roundedBorder)
                                .font(.orbitInlineCode)
                                .frame(width: 260)
                                .onSubmit { commit(workspace, agents, UpdateAgentRequest(workDir: workDir)) { ($0.workDir ?? "") != workDir } }
                        }
                    }
                    SettingsMacRow(title: "Repository URL", description: "Used for project integration. Detected from origin when empty.") {
                        Text(workspace.repoUrl ?? "—")
                            .font(.orbitInlineCode)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .lineLimit(1)
                            .frame(width: 260, alignment: .leading)
                            .textSelection(.enabled)
                    }
                }
            }
            if workspace.machines != nil {
                SettingsMacSection(title: "Machines") {
                    SettingsMacCard {
                        WorkspaceMachinesSection(agents: agents, workspace: workspace)
                            .padding(.vertical, 12)
                    }
                }
            }
            SettingsMacSection(title: "Sessions") {
                SettingsMacCard {
                    WorktreeIsolationSwitch(workspace: workspace)
                        .toggleStyle(.switch)
                        .tint(OrbitTokens.Palette.brand)
                        .padding(.vertical, 12)
                    SettingsMacRow(title: "Model",
                                   description: "Model \(workspace.lastModel ?? "—") on this runner. Pick a different one from the session composer.") {
                        EmptyView()
                    }
                }
            }
            SettingsMacSection(title: "Agent environment") {
                SettingsMacCard {
                    SettingsMacRow(title: "Environment variables", description: env.isEmpty ? "None" : env.joined(separator: ", "),
                                   first: true) {
                        Button("Edit") { editing = true }.buttonStyle(MacWebButtonStyle())
                    }
                    SettingsMacRow(title: "Instructions",
                                   description: instructions.isEmpty
                                       ? "Added to every run's runtime instructions · none yet"
                                       : "Added to every run's runtime instructions · \(instructions.count) characters") {
                        Button("Edit") { editing = true }.buttonStyle(MacWebButtonStyle())
                    }
                    SettingsMacRow(title: "Agent tools", description: AgentToolsCopy.workspaceRow) {
                        Button("View") { viewingTools = true }.buttonStyle(MacWebButtonStyle())
                    }
                }
            }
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
    }

    private func seed(_ workspace: Agent) {
        guard seededFor != workspace.id else { return }
        seededFor = workspace.id
        name = workspace.name
        workDir = workspace.workDir ?? ""
    }

    /// Writes the field when it differs from what the workspace has.
    private func commit(_ workspace: Agent, _ agents: AgentsModel, _ req: UpdateAgentRequest, if changed: (Agent) -> Bool) {
        guard changed(workspace) else { return }
        Task { await agents.save(workspace.id, req) }
    }

    /// The line under the page's title, as the web's headline: "On mac-studio".
    static func headline(_ workspace: Agent, runners: [Runner]) -> String {
        if let count = workspace.machineCountLabel { return count }
        let machine = workspace.runnerId.flatMap { id in runners.first { $0.id == id } }
        return machine.map { "On \(RunnerPageFormat.displayName($0))" } ?? "On no machine"
    }
}
#endif
