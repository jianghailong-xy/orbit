import Foundation

/// Settings → Access tokens on iOS and macOS: the personal access tokens this account has issued,
/// filed by whether they still work — backed by shared `OrbitL10n.Settings` keys matching web's
/// `AccessTokensPage`, `AccessTokenTable`, and `lib/accessTokens.ts`. The apps list and revoke; a
/// token is issued on the web only (docs/personal-access-token-design.md §9), so the one thing
/// only the apps say is where to go for a new one.
public enum AccessTokensList {
    private static let en = OrbitL10n(.en)

    public enum Tab: String, CaseIterable, Sendable, Identifiable {
        case active, ended

        public var id: String { rawValue }

        public var label: String { label(l10n: AccessTokensList.en) }

        public func label(l10n: OrbitL10n) -> String {
            switch self {
            case .active: return l10n.t(OrbitL10n.Settings.accessTokensTabActive)
            case .ended:  return l10n.t(OrbitL10n.Settings.accessTokensTabEnded)
            }
        }

        /// What the tab says when it holds nothing.
        public var empty: String { empty(l10n: AccessTokensList.en) }

        public func empty(l10n: OrbitL10n) -> String {
            switch self {
            case .active: return l10n.t(OrbitL10n.Settings.accessTokensEmptyActive)
            case .ended:  return l10n.t(OrbitL10n.Settings.accessTokensEmptyEnded)
            }
        }
    }

    public static var title: String { en.t(OrbitL10n.Settings.pageAccessTokens) }
    public static var subtitle: String { en.t(OrbitL10n.Settings.subtitleAccessTokens) }
    /// Where the web page has its New token button: the apps never issue one (§9).
    public static var issuedOnTheWeb: String { en.t(OrbitL10n.Settings.accessTokensIssuedOnWeb) }
    public static var couldNotLoad: String { en.t(OrbitL10n.Settings.accessTokensCouldNotLoad) }

    // Revoking asks first: anything using the token stops working at once.
    public static var revoke: String { en.t(OrbitL10n.Settings.accessTokensRevoke) }
    public static var revokeDetail: String { en.t(OrbitL10n.Settings.accessTokensRevokeDetail) }
    public static var revoked: String { en.t(OrbitL10n.Settings.accessTokensRevoked) }
    public static var couldNotRevoke: String { en.t(OrbitL10n.Settings.accessTokensRevokeFailed) }

    public static func revokeTitle(_ token: AccessToken) -> String {
        revokeTitle(token, l10n: en)
    }

    public static func revokeTitle(_ token: AccessToken, l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Settings.accessTokensRevokeTitle, ["name": .text(token.name)])
    }

    /// "Couldn't revoke the token: the connection dropped".
    public static func notRevoked(_ reason: String) -> String {
        notRevoked(reason, l10n: en)
    }

    public static func notRevoked(_ reason: String, l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Settings.accessTokensRevokeFailedReason, ["reason": .text(reason)])
    }

    /// The tokens in one tab, newest first as the server answered them: Active holds the ones that
    /// work, the other tab every one that stopped.
    public static func tokens(_ all: [AccessToken], in tab: Tab) -> [AccessToken] {
        all.filter { ($0.state == .active) == (tab == .active) }
    }

    /// Only a token that still works has anything left to revoke.
    public static func canRevoke(_ token: AccessToken) -> Bool {
        token.state == .active
    }

    /// "orbit_pat_…k3Fq" — enough of the token to tell it from the others. Orbit never has more.
    public static func hint(_ token: AccessToken) -> String {
        "orbit_pat_…\(token.tokenHint)"
    }

    // MARK: - What it can reach

    /// One resource a token can be granted, and its two scopes — the server's PAT_SCOPES (§4).
    struct ScopeGroup: Sendable {
        let resourceKey: String
        let read: String
        let write: String?
        var resource: String { AccessTokensList.en.t(resourceKey) }
    }

    /// In the order the web lists them (`SCOPE_GROUPS`).
    static let scopeGroups: [ScopeGroup] = [
        ScopeGroup(resourceKey: OrbitL10n.Settings.accessTokensResourceTasks, read: "tasks:read", write: "tasks:write"),
        ScopeGroup(resourceKey: OrbitL10n.Settings.accessTokensResourceProjects, read: "projects:read", write: "projects:write"),
        ScopeGroup(resourceKey: OrbitL10n.Settings.accessTokensResourceSessions, read: "sessions:read", write: "sessions:write"),
        ScopeGroup(resourceKey: OrbitL10n.Settings.accessTokensResourceWorkspaces, read: "workspaces:read", write: "workspaces:write"),
        ScopeGroup(resourceKey: OrbitL10n.Settings.accessTokensResourceRunners, read: "runners:read", write: nil),
        ScopeGroup(resourceKey: OrbitL10n.Settings.accessTokensResourceWiki, read: "wiki:read", write: "wiki:write"),
        ScopeGroup(resourceKey: OrbitL10n.Settings.accessTokensResourceEvents, read: "events:read", write: nil),
    ]

    /// Files (the Drive) is one grant that reads and changes it, so Read-only leaves it out and Read & write
    /// includes it; Notifications (POST /api/notify) sends a push to the owner's own apps and reaches nothing else.
    /// Both as the web's accessTokens.ts has them (FILES_SCOPE, NOTIFY_SCOPE).
    static let filesScope = "drive"
    static let notifyScope = "notify"
    static let filesGroup = ScopeGroup(resourceKey: OrbitL10n.Settings.accessTokensResourceDrive, read: filesScope, write: filesScope)

    static var readScopes: [String] { scopeGroups.map(\.read) }
    static var allScopes: [String] {
        scopeGroups.flatMap { group in group.write.map { [group.read, $0] } ?? [group.read] } + [filesScope, notifyScope]
    }

    /// A token's scopes in a few words: a preset's name, or what it can do resource by resource —
    /// "Read-only · everything", "Tasks: read & write · Sessions: read".
    public static func scopeSummary(_ scopes: [String]) -> String {
        scopeSummary(scopes, l10n: en)
    }

    public static func scopeSummary(_ scopes: [String], l10n: OrbitL10n) -> String {
        if sameSet(scopes, allScopes) { return l10n.t(OrbitL10n.Settings.accessTokensScopeAll) }
        if sameSet(scopes, readScopes) { return l10n.t(OrbitL10n.Settings.accessTokensScopeReadAll) }
        let parts = (scopeGroups + [filesGroup]).compactMap { group -> String? in
            let read = scopes.contains(group.read)
            let write = group.write.map(scopes.contains) ?? false
            let resource = l10n.t(group.resourceKey)
            if read && write { return l10n.t(OrbitL10n.Settings.accessTokensScopeReadWrite, ["resource": .text(resource)]) }
            if read { return l10n.t(OrbitL10n.Settings.accessTokensScopeRead, ["resource": .text(resource)]) }
            if write { return l10n.t(OrbitL10n.Settings.accessTokensScopeWrite, ["resource": .text(resource)]) }
            return nil
        } + (scopes.contains(notifyScope) ? [l10n.t(OrbitL10n.Settings.accessTokensScopeNotify)] : [])
        // Scopes newer than this build are still what the token holds: name them rather than
        // draw an empty line.
        return parts.isEmpty ? scopes.joined(separator: ", ") : parts.joined(separator: " · ")
    }

    /// Which workspaces it reaches: all of them, or those it is confined to — a workspace deleted
    /// since is counted, since its name is gone.
    public static func workspacesLine(_ token: AccessToken) -> String {
        workspacesLine(token, l10n: en)
    }

    public static func workspacesLine(_ token: AccessToken, l10n: OrbitL10n) -> String {
        if token.workspaceIds.isEmpty { return l10n.t(OrbitL10n.Settings.accessTokensAllWorkspaces) }
        var names = token.workspaces.map(\.name)
        let gone = token.workspaceIds.count - token.workspaces.count
        if gone > 0 {
            names.append(l10n.t(OrbitL10n.Settings.accessTokensDeletedWorkspaces, ["count": .number(gone)]))
        }
        return names.joined(separator: ", ")
    }

    /// What it can do, and where when it is confined: "Read-only · everything",
    /// "Tasks: read & write · in orbit, docs".
    public static func accessLine(_ token: AccessToken) -> String {
        accessLine(token, l10n: en)
    }

    public static func accessLine(_ token: AccessToken, l10n: OrbitL10n) -> String {
        let summary = scopeSummary(token.scopes, l10n: l10n)
        return token.workspaceIds.isEmpty
            ? summary
            : l10n.t(OrbitL10n.Settings.accessTokensScopeIn, [
                "summary": .text(summary),
                "workspaces": .text(workspacesLine(token, l10n: l10n)),
            ])
    }

    // MARK: - When it stops

    /// The mark a token that never expires carries in the list (§9, §11.1).
    public static var neverExpires: String { en.t(OrbitL10n.Settings.accessTokensNeverExpires) }

    /// A working token with no expiry: the list marks it, since a leak of it lasts until revoked.
    public static func isNeverExpiring(_ token: AccessToken) -> Bool {
        token.state == .active && token.expiresAt == nil
    }

    /// Where it stands on its clock: "Expires Jan 4, 2027 · in 90 days" while it works, "Never
    /// expires" for one that never will, and why one that stopped did ("Revoked Oct 6, 2026").
    public static func expiryLine(_ token: AccessToken, now: Date) -> String {
        expiryLine(token, now: now, l10n: en)
    }

    public static func expiryLine(_ token: AccessToken, now: Date, l10n: OrbitL10n) -> String {
        guard token.state == .active else { return endedLine(token, l10n: l10n) }
        guard let expiresAt = token.expiresAt else { return l10n.t(OrbitL10n.Settings.accessTokensNeverExpires) }
        let day = fullDate(expiresAt, l10n: l10n) ?? expiresAt
        if let until = untilLine(expiresAt, now: now, l10n: l10n) {
            return l10n.t(OrbitL10n.Settings.accessTokensExpiresDateUntil, [
                "date": .text(day),
                "until": .text(until),
            ])
        }
        return l10n.t(OrbitL10n.Settings.accessTokensExpiresDate, ["date": .text(day)])
    }

    /// Why a token that no longer works stopped, in the list's words.
    public static func endedLine(_ token: AccessToken) -> String {
        endedLine(token, l10n: en)
    }

    public static func endedLine(_ token: AccessToken, l10n: OrbitL10n) -> String {
        if token.state == .expired {
            guard let day = (token.expiresAt ?? token.revokedAt).flatMap({ fullDate($0, l10n: l10n) }) else {
                return l10n.t(OrbitL10n.Settings.accessTokensExpired)
            }
            return l10n.t(OrbitL10n.Settings.accessTokensExpiredAt, ["date": .text(day)])
        }
        let day = token.revokedAt.flatMap { fullDate($0, l10n: l10n) }
        switch token.revokedReason {
        case "ADMIN":
            return day.map { l10n.t(OrbitL10n.Settings.accessTokensRevokedAdminAt, ["date": .text($0)]) }
                ?? l10n.t(OrbitL10n.Settings.accessTokensRevokedAdmin)
        case "PASSWORD_CHANGED":
            return day.map { l10n.t(OrbitL10n.Settings.accessTokensRevokedPwdAt, ["date": .text($0)]) }
                ?? l10n.t(OrbitL10n.Settings.accessTokensRevokedPwd)
        default:
            return day.map { l10n.t(OrbitL10n.Settings.accessTokensRevokedAt, ["date": .text($0)]) }
                ?? l10n.t(OrbitL10n.Settings.accessTokensRevokedLabel)
        }
    }

    /// How far off an expiry still ahead is: "in 89 days", "in 5 hours", "in less than an hour".
    public static func untilLine(_ iso: String, now: Date) -> String? {
        untilLine(iso, now: now, l10n: en)
    }

    public static func untilLine(_ iso: String, now: Date, l10n: OrbitL10n) -> String? {
        guard let at = RelativeTime.parse(iso) else { return nil }
        let hours = (at.timeIntervalSince(now) / 3600).rounded()
        if hours < 1 { return l10n.t(OrbitL10n.Settings.accessTokensInLessThanHour) }
        if hours < 24 { return l10n.t(OrbitL10n.Settings.accessTokensInHours, ["count": .number(Int(hours))]) }
        let days = (hours / 24).rounded()
        return l10n.t(OrbitL10n.Settings.accessTokensInDays, ["count": .number(Int(days))])
    }

    // MARK: - When it was last used

    public static var neverUsed: String { en.t(OrbitL10n.Settings.accessTokensNeverUsed) }
    public static var addressUnknown: String { en.t(OrbitL10n.Settings.accessTokensAddressUnknown) }

    /// "Last used 3h 20m ago · 203.0.113.7", or "Never used" — the place a lost device's token gives
    /// itself away.
    public static func lastUsedLine(_ token: AccessToken, now: Date) -> String {
        lastUsedLine(token, now: now, l10n: en)
    }

    public static func lastUsedLine(_ token: AccessToken, now: Date, l10n: OrbitL10n) -> String {
        guard let lastUsedAt = token.lastUsedAt else { return l10n.t(OrbitL10n.Settings.accessTokensNeverUsed) }
        let when = RelativeTime.ago(lastUsedAt, now: now) ?? l10n.t(OrbitL10n.Common.unknown)
        let ip = token.lastUsedIp ?? l10n.t(OrbitL10n.Settings.accessTokensAddressUnknown)
        return l10n.t(OrbitL10n.Settings.accessTokensLastUsedLine, ["when": .text(when), "ip": .text(ip)])
    }

    /// "Oct 6, 2026" in English, locale-formatted in other UI languages.
    public static func fullDate(_ iso: String) -> String? {
        fullDate(iso, l10n: en)
    }

    public static func fullDate(_ iso: String, l10n: OrbitL10n) -> String? {
        RelativeTime.parse(iso).map { date in
            if l10n.language == .en { return dayEn.string(from: date) }
            return l10n.formatDate(date, template: "yMMMd")
        }
    }

    private static func sameSet(_ scopes: [String], _ of: [String]) -> Bool {
        scopes.count == of.count && of.allSatisfy(scopes.contains)
    }

    private static let dayEn: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "MMM d, yyyy"
        return f
    }()
}
