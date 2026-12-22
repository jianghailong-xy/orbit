import Foundation

// Share to Orbit, the picker's rules (docs/share-to-orbit-design.md §3.1; the workspace-first sheet is
// docs/mocks/share-to-orbit-new-session-first/01-board.html, panels A, C and D). The Share
// Extension draws them and the app reads the same link and toast words back, so they live here
// where they are unit-tested, not in either target.

/// Every word the share picker, its notification and the app's claim say.
public enum ShareCopy {
    private static let en = OrbitL10n(.en)

    public static var title: String { en.t(OrbitL10n.Common.addToOrbit) }
    public static var cancel: String { en.t(OrbitL10n.Common.cancel) }
    public static var back: String { en.t(OrbitL10n.Common.back) }
    public static var newSession: String { en.t(OrbitL10n.Sessions.newSession) }
    public static var workspace: String { en.t(OrbitL10n.Common.shareWorkspace) }
    public static var recent: String { en.t(OrbitL10n.Common.shareRecent) }
    public static var allWorkspaces: String { en.t(OrbitL10n.Common.shareAllWorkspaces) }
    /// The all-sessions page's (panel D) two groups: the sessions the person sent in, then the rest.
    public static var youSentRecently: String { en.t(OrbitL10n.Common.shareYouSentRecently) }
    public static var otherOpenSessions: String { en.t(OrbitL10n.Common.shareOtherOpenSessions) }
    public static var offline: String { en.t(OrbitL10n.Common.shareOffline) }
    public static var noMatches: String { en.t(OrbitL10n.Common.shareNoMatches) }
    public static var noWorkspacesMatch: String { en.t(OrbitL10n.Common.shareNoWorkspacesMatch) }
    public static var noWorkspaces: String { en.t(OrbitL10n.Common.shareNoWorkspaces) }
    public static var signInFirst: String { en.t(OrbitL10n.Common.shareSignInFirst) }
    public static var signInDetail: String { en.t(OrbitL10n.Common.shareSignInDetail) }
    public static var unsupported: String { en.t(OrbitL10n.Common.shareUnsupported) }
    public static var nothingToAdd: String { en.t(OrbitL10n.Common.shareNothingToAdd) }
    public static var addFailed: String { en.t(OrbitL10n.Common.shareAddFailed) }
    public static var openToSend: String { en.t(OrbitL10n.Common.shareOpenToSend) }
    public static var openToFinish: String { en.t(OrbitL10n.Common.shareOpenToFinish) }
    public static var done: String { en.t(OrbitL10n.Common.done) }

    /// The struck-out row's reason: over the cap the app's own attach path applies to that kind.
    public static func tooLarge(maxBytes: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Common.shareTooLarge, ["mb": .number(maxBytes / (1024 * 1024))])
    }

    /// "1 file", "3 files".
    public static func files(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Common.shareFilesCount, ["count": .number(count)])
    }

    /// The done state's heading.
    public static func added(to title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Common.shareAddedTo, ["title": .text(title)])
    }

    /// The local notification's body; a share of text alone says so instead of "0 files".
    public static func notificationBody(files count: Int, title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        count == 0
            ? l10n.t(OrbitL10n.Notifications.shareTextReady, ["title": .text(title)])
            : l10n.t(OrbitL10n.Notifications.shareFilesReady, ["title": .text(title), "count": .number(count)])
    }

    /// The heading over what can be done in the chosen workspace.
    public static func inWorkspace(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Common.shareInWorkspace, ["name": .text(name)])
    }

    /// The row that opens every session of the chosen workspace.
    public static func allSessions(in name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Common.shareAllSessionsIn, ["name": .text(name)])
    }

    /// The search field over one workspace's sessions.
    public static func searchSessions(in name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Common.shareSearchSessionsIn, ["name": .text(name)])
    }

    /// A session row's subtitle: "you sent 40m ago" for one ordered by the person's own last message,
    /// "active 41m ago" for one ordered by its activity.
    public static func sessionSubtitle(_ row: RecentSessionsSnapshot.Row, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let iso = { ISO8601DateFormatter().string(from: $0) }
        if let sent = row.ownerLastSentAt {
            return RelativeTime.format(iso(sent), now: now).map { l10n.t(OrbitL10n.Common.shareYouSentAgo, ["ago": .text(l10n.agoWords($0))]) }
        }
        return RelativeTime.format(iso(row.updatedAt), now: now).map { l10n.t(OrbitL10n.Common.shareActiveAgo, ["ago": .text(l10n.agoWords($0))]) }
    }

    /// The search field over the workspace list.
    public static func searchWorkspaces(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Common.shareSearchWorkspaces, ["count": .number(count)])
    }

    /// What a new-session target is called where a session's title would be.
    public static func newSession(in workspace: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Common.shareNewSessionIn, ["workspace": .text(workspace)])
    }

    /// The app's toast once the items are staged.
    public static func filesAdded(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Common.shareFilesAdded, ["count": .number(count)])
    }

    public static var textAdded: String { en.t(OrbitL10n.Common.shareTextAdded) }

    /// The app's toast when the chosen session is gone: the items went to a new draft instead.
    public static var targetGone: String { en.t(OrbitL10n.Common.shareTargetGone) }
}

/// One thing that was shared, as the picker judges it before anything is copied.
public struct SharePickerItem: Equatable, Sendable, Identifiable {
    public enum Kind: Equatable, Sendable {
        case file(mime: String, bytes: Int64)
        case text(String, isURL: Bool)
        case unsupported
    }

    public var id: Int
    public var name: String
    public var kind: Kind

    public init(id: Int, name: String, kind: Kind) {
        self.id = id
        self.name = name
        self.kind = kind
    }

    /// Why this item is left out (drawn struck out), or nil when it goes. A file is held to the cap
    /// the composer's `attachFile` will apply, so nothing the picker lets through is refused later.
    public func rejectReason(l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch kind {
        case .unsupported: return l10n.t(OrbitL10n.Common.shareUnsupported)
        case .text(let text, _): return text.isEmpty ? l10n.t(OrbitL10n.Common.shareUnsupported) : nil
        case .file(let mime, let bytes):
            if bytes <= 0 { return l10n.t(OrbitL10n.Common.shareUnsupported) }
            let cap = Attachments.cap(mimeType: mime)
            return bytes > Int64(cap) ? ShareCopy.tooLarge(maxBytes: cap, l10n: l10n) : nil
        }
    }

    public var rejectReason: String? { rejectReason() }

    public var goes: Bool { rejectReason == nil }

    /// The chip's size label, "25 KB".
    public var sizeLabel: String? {
        guard case .file(_, let bytes) = kind else { return nil }
        return ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }

    /// The chip's kind badge: "TXT", "PNG", "LINK".
    public var badge: String {
        switch kind {
        case .text(_, let isURL): return isURL ? "LINK" : "TEXT"
        case .unsupported: return "?"
        case .file:
            let ext = (name as NSString).pathExtension.uppercased()
            return ext.isEmpty ? "FILE" : String(ext.prefix(4))
        }
    }
}

/// The picker's lists over a snapshot.
public enum SharePicker {
    /// The extension's activation rule takes at most this many items.
    public static let maxItems = 10

    /// How many of a workspace's sessions the sheet lists under New session; the rest are a tap away.
    public static let inlineSessions = 3
    /// How many workspaces the workspace page lists under Recent.
    public static let recentWorkspaces = 3
    /// From this many workspaces up, the workspace page has a search field.
    public static let workspaceSearchFrom = 6

    /// The sheet's session order: the sessions the person sent in first, newest send first, then the
    /// rest by activity. Agents move a session's activity all the time; only the person moves their send.
    public static func ownerFirst(_ a: RecentSessionsSnapshot.Row, _ b: RecentSessionsSnapshot.Row) -> Bool {
        switch (a.ownerLastSentAt, b.ownerLastSentAt) {
        case let (sa?, sb?): return sa > sb
        case (.some, nil): return true
        case (nil, .some): return false
        case (nil, nil): return a.updatedAt > b.updatedAt
        }
    }

    /// One workspace's sessions in `ownerFirst` order, narrowed by a search on the title.
    public static func rows(_ snapshot: RecentSessionsSnapshot, workspaceId: String,
                            query: String = "") -> [RecentSessionsSnapshot.Row] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return snapshot.sessions
            .filter { $0.workspaceId == workspaceId }
            .sorted(by: ownerFirst)
            .filter { q.isEmpty || $0.title.localizedCaseInsensitiveContains(q) }
    }

    /// The all-sessions page's (panel D) groups over `rows`: You sent recently, then Other open sessions.
    public static func sessionGroups(_ snapshot: RecentSessionsSnapshot, workspaceId: String, query: String = "")
        -> (sent: [RecentSessionsSnapshot.Row], others: [RecentSessionsSnapshot.Row]) {
        let all = rows(snapshot, workspaceId: workspaceId, query: query)
        return (all.filter { $0.ownerLastSentAt != nil }, all.filter { $0.ownerLastSentAt == nil })
    }

    /// The workspace page's two groups. Recent: the chosen workspace, then the ones the person last
    /// sent in, then — where they sent in none — the ones whose sessions moved last, up to `recentWorkspaces`. All workspaces: the rest by name ("ws2" before "ws10"),
    /// each listed once. A search lists every match by name under All workspaces alone.
    public static func workspaceGroups(_ snapshot: RecentSessionsSnapshot, chosen: String?, query: String = "")
        -> (recent: [RecentSessionsSnapshot.Workspace], all: [RecentSessionsSnapshot.Workspace]) {
        let byName: ([RecentSessionsSnapshot.Workspace]) -> [RecentSessionsSnapshot.Workspace] = {
            $0.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        }
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if !q.isEmpty {
            return ([], byName(snapshot.choices.filter { $0.name.localizedCaseInsensitiveContains(q) }))
        }
        // Each workspace's newest session in the sheet's own order: its newest send, or its newest activity.
        var newest: [String: RecentSessionsSnapshot.Row] = [:]
        for row in snapshot.sessions where newest[row.workspaceId].map({ ownerFirst(row, $0) }) ?? true {
            newest[row.workspaceId] = row
        }
        let others = snapshot.choices
            .filter { $0.id != chosen && newest[$0.id] != nil }
            .sorted { ownerFirst(newest[$0.id]!, newest[$1.id]!) }
        let first = snapshot.choices.filter { $0.id == chosen }
        let recent = Array((first + others).prefix(recentWorkspaces))
        let recentIDs = Set(recent.map(\.id))
        return (recent, byName(snapshot.choices.filter { !recentIDs.contains($0.id) }))
    }

    /// The text the entry carries for the composer: the short shared texts and links. Long text is
    /// not here — it travels as a `shared-text.txt` item (§3.4). The sheet has no note of its own:
    /// the person writes in the composer the app opens on.
    public static func composerText(sharedTexts: [String]) -> String? {
        let parts = sharedTexts
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: "\n\n")
    }
}

/// `orbit-session://<sessionId>?share=<entryId>` — the link the extension's notification carries.
/// A new-session target is `orbit-session://new?share=<entryId>`. The app routes by the entry it
/// claims, so the session in the link is for reading, not trusted.
public enum ShareHandoffLink {
    public static let scheme = "orbit-session"
    public static let parameter = "share"
    /// The notification's `userInfo` key that holds the link.
    public static let userInfoKey = "shareLink"

    public static func url(target: ShareTarget, entryID: String) -> URL {
        var c = URLComponents()
        c.scheme = scheme
        switch target {
        case .session(let id): c.host = id
        case .newSession: c.host = "new"
        }
        c.queryItems = [URLQueryItem(name: parameter, value: entryID)]
        return c.url!
    }

    /// The entry a link names, or nil for any other link.
    public static func entryID(in url: URL) -> String? {
        guard url.scheme?.lowercased() == scheme,
              let value = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                  .queryItems?.first(where: { $0.name == parameter })?.value,
              !value.isEmpty else { return nil }
        return value
    }
}

/// The App Group the app and its share extension share; the inbox and the snapshot live in its container.
public enum ShareAppGroup {
    /// iOS: the provisioned `group.` group.
    public static let identifier = "group.io.orbitd.app"
    /// macOS: a Developer ID app has no provisioning profile, so its group is `<TEAMID>.io.orbitd.app`,
    /// which only build-dmg.sh knows. It writes the id under this Info.plist key in the app and in
    /// OrbitShare.appex, beside the matching entitlement.
    public static let infoPlistKey = "OrbitAppGroup"

    /// The group this build was signed with, or nil where it has none.
    public static func currentIdentifier(bundle: Bundle = .main) -> String? {
        #if os(macOS)
        // A bare `swift run` has no Info.plist and no entitlement. Asking macOS for a group container
        // the signature does not own would raise the "access data from other apps" prompt.
        guard let id = bundle.object(forInfoDictionaryKey: infoPlistKey) as? String, !id.isEmpty else { return nil }
        return id
        #else
        return identifier
        #endif
    }

    /// The container, or nil where the entitlement is missing (an unsigned build, a `swift run`
    /// macOS app): every share path is then a no-op.
    public static func container() -> URL? {
        #if os(iOS) || os(macOS)
        guard let id = currentIdentifier() else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id)
        #else
        return nil
        #endif
    }
}

extension RecentSessionsSnapshot {
    /// How many sessions the picker is given: enough to search, small enough to read at once.
    public static let maxSessions = 40

    /// The snapshot the app writes from its Open list: in the sheet's order (`SharePicker.ownerFirst`), so
    /// the cap keeps the sessions the person sent in, titled as the lists title them. `workspaces` is the
    /// app's default first.
    public static func from(sessions: [Session], workspaces: [Workspace], uiLanguage: UiLanguage? = nil) -> RecentSessionsSnapshot {
        let rows: [Row] = sessions.compactMap { s in
            guard s.deletedAt == nil, let workspaceId = s.agent?.id ?? s.agentId else { return nil }
            let title = (s.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let name = s.agent?.name ?? workspaces.first(where: { $0.id == workspaceId })?.name ?? ""
            let updated = (s.updatedAt ?? s.createdAt).flatMap(RelativeTime.parse) ?? .distantPast
            return Row(id: s.id, title: title.isEmpty ? SessionMessageCard.untitled : title,
                       workspaceId: workspaceId, workspaceName: name, updatedAt: updated,
                       ownerLastSentAt: s.ownerLastSentAt.flatMap(RelativeTime.parse))
        }
        let newest = rows.sorted(by: SharePicker.ownerFirst).prefix(maxSessions)
        return RecentSessionsSnapshot(sessions: Array(newest), workspaces: workspaces, uiLanguage: uiLanguage)
    }
}
