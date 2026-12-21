import Foundation

// Share to Orbit, the picker's rules (docs/share-to-orbit-design.md §3.1; the workspace-first sheet is
// docs/mocks/share-to-orbit-new-session-first/01-board.html, panels A, C and D). The Share
// Extension draws them and the app reads the same link and toast words back, so they live here
// where they are unit-tested, not in either target.

/// Every word the share picker, its notification and the app's claim say.
public enum ShareCopy {
    public static let title = "Add to Orbit"
    public static let cancel = "Cancel"
    public static let back = "Back"
    public static let newSession = "New session"
    public static let workspace = "Workspace"
    public static let recent = "Recent"
    public static let allWorkspaces = "All workspaces"
    /// The all-sessions page's (panel D) two groups: the sessions the person sent in, then the rest.
    public static let youSentRecently = "You sent recently"
    public static let otherOpenSessions = "Other open sessions"
    public static let offline = "Offline"
    public static let noMatches = "No sessions match"
    public static let noWorkspacesMatch = "No workspaces match"
    public static let noWorkspaces = "Add a workspace in Orbit first."
    public static let signInFirst = "Sign in to Orbit first"
    public static let signInDetail = "Open Orbit and sign in, then share again."
    public static let unsupported = "Not supported"
    public static let nothingToAdd = "Nothing here can be added to Orbit."
    public static let addFailed = "Couldn't add these items. Try again."
    public static let openToSend = "Open Orbit to write your message and send."
    public static let openToFinish = "Open Orbit to finish"
    public static let done = "Done"

    /// The struck-out row's reason: over the cap the app's own attach path applies to that kind.
    public static func tooLarge(maxBytes: Int) -> String {
        "Too large (max \(maxBytes / (1024 * 1024)) MB)"
    }

    /// "1 file", "3 files".
    public static func files(_ count: Int) -> String { count == 1 ? "1 file" : "\(count) files" }

    /// The done state's heading.
    public static func added(to title: String) -> String { "Added to “\(title)”" }

    /// The local notification's body; a share of text alone says so instead of "0 files".
    public static func notificationBody(files count: Int, title: String) -> String {
        let lead = count == 0 ? "Your text is ready" : "\(files(count)) ready"
        return "\(lead) in “\(title)” — tap to finish"
    }

    /// The heading over what can be done in the chosen workspace.
    public static func inWorkspace(_ name: String) -> String { "In \(name)" }

    /// The row that opens every session of the chosen workspace.
    public static func allSessions(in name: String) -> String { "All sessions in \(name)" }

    /// The search field over one workspace's sessions.
    public static func searchSessions(in name: String) -> String { "Search sessions in \(name)" }

    /// A session row's subtitle: "you sent 40m ago" for one ordered by the person's own last message,
    /// "active 41m ago" for one ordered by its activity.
    public static func sessionSubtitle(_ row: RecentSessionsSnapshot.Row, now: Date = Date()) -> String? {
        let iso = { ISO8601DateFormatter().string(from: $0) }
        if let sent = row.ownerLastSentAt {
            return RelativeTime.format(iso(sent), now: now).map { "you sent \($0)" }
        }
        return RelativeTime.format(iso(row.updatedAt), now: now).map { "active \($0)" }
    }

    /// The search field over the workspace list.
    public static func searchWorkspaces(_ count: Int) -> String { "Search \(count) workspaces" }

    /// What a new-session target is called where a session's title would be.
    public static func newSession(in workspace: String) -> String { "New session in \(workspace)" }

    /// The app's toast once the items are staged.
    public static func filesAdded(_ count: Int) -> String {
        count == 1 ? "1 shared file added" : "\(count) shared files added"
    }

    public static let textAdded = "Shared text added"

    /// The app's toast when the chosen session is gone: the items went to a new draft instead.
    public static let targetGone = "That session is gone, so the shared items are in a new session"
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
    public var rejectReason: String? {
        switch kind {
        case .unsupported: return ShareCopy.unsupported
        case .text(let text, _): return text.isEmpty ? ShareCopy.unsupported : nil
        case .file(let mime, let bytes):
            if bytes <= 0 { return ShareCopy.unsupported }
            let cap = Attachments.cap(mimeType: mime)
            return bytes > Int64(cap) ? ShareCopy.tooLarge(maxBytes: cap) : nil
        }
    }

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
