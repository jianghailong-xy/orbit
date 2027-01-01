import Foundation

/// Settings → Shared links on iOS and macOS: every public link this account has made, filed by where
/// it stands — backed by shared `OrbitL10n.Settings` keys matching web's `SharedLinksPage`. Active
/// opens for anyone who has it; Paused is a session in the Trash, which opens again once restored;
/// Ended is turned off or expired, for good.
public enum SharedLinksList {
    private static let en = OrbitL10n(.en)

    public enum Tab: String, CaseIterable, Sendable, Identifiable {
        case active, paused, ended

        public var id: String { rawValue }

        public var label: String { label(l10n: SharedLinksList.en) }

        public func label(l10n: OrbitL10n) -> String {
            switch self {
            case .active: return l10n.t(OrbitL10n.Settings.sharedLinksTabActive)
            case .paused: return l10n.t(OrbitL10n.Settings.sharedLinksTabPaused)
            case .ended:  return l10n.t(OrbitL10n.Settings.sharedLinksTabEnded)
            }
        }

        public var state: ShareLinkState {
            switch self {
            case .active: return .active
            case .paused: return .paused
            case .ended:  return .ended
            }
        }

        /// What the tab says when it holds nothing.
        public var empty: String { empty(l10n: SharedLinksList.en) }

        public func empty(l10n: OrbitL10n) -> String {
            switch self {
            case .active: return l10n.t(OrbitL10n.Settings.sharedLinksEmptyActive)
            case .paused: return l10n.t(OrbitL10n.Settings.sharedLinksEmptyPaused)
            case .ended:  return l10n.t(OrbitL10n.Settings.sharedLinksEmptyEnded)
            }
        }
    }

    public static var title: String { en.t(OrbitL10n.Settings.pageSharedLinks) }
    public static var subtitle: String { en.t(OrbitL10n.Settings.sharedLinksSubtitle) }
    public static var couldNotLoad: String { en.t(OrbitL10n.Settings.sharedLinksCouldNotLoad) }

    /// The links in one tab, in the order the server answered them.
    public static func links(_ all: [ShareLink], in tab: Tab) -> [ShareLink] {
        all.filter { $0.state == tab.state }
    }

    /// The press that ends a link can: an ended one has nothing left to turn off.
    public static func canTurnOff(_ link: ShareLink) -> Bool {
        link.state == .active || link.state == .paused
    }

    /// A press on the row opens the link's Share panel — web's row press (docs/mocks/share-links/
    /// 13-row-buttons). Only an active link has one to change: a paused one's session is in the Trash,
    /// and an ended link is gone for good.
    public static func opens(_ link: ShareLink) -> Bool {
        link.state == .active && link.kind != .preview
    }

    /// The row's ⋯, as the web names it: Settings… opens the Share panel, Turn off… asks first.
    public static var settings: String { en.t(OrbitL10n.Settings.sharedLinksSettingsMenu) }
    public static var turnOffMenu: String { en.t(OrbitL10n.Settings.sharedLinksTurnOffMenu) }

    /// The ⋯'s name for a screen reader, which lists every ⋯ on the page: "More for <title>".
    public static func moreLabel(_ link: ShareLink) -> String {
        moreLabel(link, l10n: en)
    }

    public static func moreLabel(_ link: ShareLink, l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Settings.moreForItem, ["title": .text(link.root.title ?? kindWord(link.kind, l10n: l10n))])
    }

    /// `<baseURL>/s/<token>` — the address a visitor opens, the same one the Share panel copies.
    /// A public preview carries its own HTTPS `url`.
    public static func publicURL(_ link: ShareLink, base: URL) -> URL {
        if link.kind == .preview, let raw = link.root.url, let url = URL(string: raw) {
            return url
        }
        return base.appendingPathComponent("s").appendingPathComponent(link.token)
    }

    /// "Link turned off", "3 links turned off".
    public static func turnedOff(_ count: Int) -> String {
        turnedOff(count, l10n: en)
    }

    public static func turnedOff(_ count: Int, l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Settings.sharedLinksTurnedOffCount, ["count": .number(count)])
    }

    /// The line under a link's title: what it is and where it stands. "Session · Completed Sep 22",
    /// "Task · Done", "Paused · in Trash — …", "Project · Turned off Sep 24". A wiki and an
    /// assistant conversation have no status: "Wiki", "Assistant".
    public static func whereLine(_ link: ShareLink) -> String {
        whereLine(link, l10n: en)
    }

    public static func whereLine(_ link: ShareLink, l10n: OrbitL10n) -> String {
        let kind = kindWord(link.kind, l10n: l10n)
        switch link.state {
        case .paused:
            return l10n.t(OrbitL10n.Settings.sharedLinksPausedDetail)
        case .ended:
            let word = link.stateReason == "EXPIRED"
                ? l10n.t(OrbitL10n.Settings.sharedLinksExpiredWord)
                : l10n.t(OrbitL10n.Settings.sharedLinksTurnedOffWord)
            let day = (link.revokedAt ?? link.expiresAt).flatMap { SharePanelCopy.shortDate($0, l10n: l10n) }
            return "\(kind) · " + (day.map { "\(word) \($0)" } ?? word)
        case .active, .unknown:
            if link.kind == .preview {
                return link.root.port.map {
                    "\(kind) · \(l10n.t(OrbitL10n.Settings.shareLayerPreviewPort, ["port": .text(String($0))]))"
                } ?? kind
            }
            return link.kind == .wiki || link.kind == .ask ? kind : "\(kind) · \(rootStatus(link, l10n: l10n))"
        }
    }

    public static func kindWord(_ kind: ShareLinkKind) -> String {
        kindWord(kind, l10n: en)
    }

    public static func kindWord(_ kind: ShareLinkKind, l10n: OrbitL10n) -> String {
        switch kind {
        case .session: return l10n.t(OrbitL10n.Settings.sharedLinksKindSession)
        case .task:    return l10n.t(OrbitL10n.Settings.sharedLinksKindTask)
        case .project: return l10n.t(OrbitL10n.Settings.sharedLinksKindProject)
        case .wiki:    return l10n.t(OrbitL10n.Settings.sharedLinksKindWiki)
        case .ask:     return l10n.t(OrbitL10n.Settings.sharedLinksKindAsk)
        case .preview: return l10n.t(OrbitL10n.Settings.sharedLinksKindPreview)
        }
    }

    /// Where the root itself stands, in the words each root's own pages use.
    private static func rootStatus(_ link: ShareLink, l10n: OrbitL10n) -> String {
        let status = link.root.status ?? ""
        switch link.kind {
        case .task:
            return taskStatusKey[status].map { l10n.t($0) } ?? status
        case .project:
            return projectStatusKey[status].map { l10n.t($0) } ?? status
        case .session:
            let key = sessionLifecycleKey(link.root)
            let label = l10n.t(key)
            if key == OrbitL10n.Common.statusCompleted,
               let day = link.root.completedAt.flatMap({ SharePanelCopy.shortDate($0, l10n: l10n) }) {
                return "\(label) \(day)"
            }
            return label
        case .wiki, .ask:
            return ""
        case .preview:
            return link.root.port.map {
                l10n.t(OrbitL10n.Settings.shareLayerPreviewPort, ["port": .text(String($0))])
            } ?? ""
        }
    }

    /// web `TaskStatusPill`'s labels.
    private static let taskStatusKey = [
        "DONE": OrbitL10n.Common.statusDone,
        "IN_PROGRESS": OrbitL10n.Common.statusInProgress,
        "OPEN": OrbitL10n.Common.statusOpen,
        "FAILED": OrbitL10n.Common.statusFailed,
        "CANCELLED": OrbitL10n.Common.statusCancelled,
    ]
    /// web `ProjectsPage`'s status words.
    private static let projectStatusKey = [
        "OPEN": OrbitL10n.Common.statusOpen,
        "DONE": OrbitL10n.Common.statusCompleted,
        "CANCELLED": OrbitL10n.Common.statusCancelled,
    ]

    /// web `sessionLifecycleStateOf` + `sessionLifecycleLabel`: the root's own lifecycle when it says
    /// one (the pre-Completed `ARCHIVED` spelling reads as Completed), else Completed once it has a
    /// completion time, else Open.
    private static func sessionLifecycleKey(_ root: ShareRootSummary) -> String {
        switch root.lifecycleState?.uppercased() {
        case "COMPLETED", "ARCHIVED": return OrbitL10n.Common.statusCompleted
        case "TRASH": return OrbitL10n.Common.statusTrash
        case "OPEN": return OrbitL10n.Common.statusOpen
        default: return root.completedAt == nil ? OrbitL10n.Common.statusOpen : OrbitL10n.Common.statusCompleted
        }
    }
}
