import Foundation

/// The words the Share panel and the task and project ⋯ menus say about a public link — backed by
/// shared `OrbitL10n.Settings` and `OrbitL10n.Common` keys matching web's `ShareModal`,
/// `lib/shareLinks.ts`, and those two ⋯ menus. A button or a menu item takes the platform's title
/// case where the contract spells it so for the apps (docs/share-links-design.md §8: `Copy Link`,
/// `Share Link…`).
public enum SharePanelCopy {
    private static let en = OrbitL10n(.en)

    public static var access: String { en.t(OrbitL10n.Settings.shareAccess) }
    public static var onlyYou: String { en.t(OrbitL10n.Settings.shareOnlyYou) }
    public static var onlyYouDetail: String { en.t(OrbitL10n.Settings.shareOnlyYouDetail) }
    public static var anyoneWithTheLink: String { en.t(OrbitL10n.Settings.shareAnyoneWithLink) }
    public static var anyoneWithTheLinkDetail: String { en.t(OrbitL10n.Settings.shareAnyoneWithLinkDetail) }
    /// Under Access while no public link is open.
    public static var privateDetail: String { en.t(OrbitL10n.Settings.sharePrivateDetail) }

    /// Access → Only you asks first (§8): whoever has the link loses it at once.
    public static var turnOffTitle: String { en.t(OrbitL10n.Settings.sharedLinksTurnOffTitle) }
    public static var turnOffDetail: String { en.t(OrbitL10n.Settings.sharedLinksTurnOffDetail) }
    public static var turnOff: String { en.t(OrbitL10n.Settings.sharedLinksTurnOff) }
    public static var cancel: String { en.t(OrbitL10n.Common.cancel) }

    /// The public link's two presses. `Share Link…` hands it to the system share sheet, which only
    /// the apps have.
    public static var copyLink: String { en.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle) }
    public static var copied: String { en.t(OrbitL10n.Settings.shareCopied) }
    public static var shareLink: String { en.t(OrbitL10n.Settings.sharedLinksShareLinkTitle) }

    public static var includes: String { en.t(OrbitL10n.Settings.shareIncludes) }
    /// The Conversations layer's risk, in the contract's fixed words (§8) — a wiki's Footnotes say it too.
    public static var conversationsRisk: String { en.t(OrbitL10n.Settings.shareConversationsRisk) }
    /// What a wiki's Footnotes are, said before that risk.
    public static var footnotesDetail: String { en.t(OrbitL10n.Settings.shareFootnotesDetail) }
    /// The count beside the root's own content, which every link includes.
    public static var always: String { en.t(OrbitL10n.Settings.shareAlways) }

    public static var updates: String { en.t(OrbitL10n.Settings.shareUpdates) }
    /// Live is the only kind of link there is (§2), so it is said as a fact rather than offered.
    public static var live: String { en.t(OrbitL10n.Settings.shareLiveLine) }
    public static var expires: String { en.t(OrbitL10n.Settings.shareExpires) }
    public static var notOpenedYet: String { en.t(OrbitL10n.Settings.shareNotOpenedYet) }
    public static var done: String { en.t(OrbitL10n.Common.done) }
    /// Before the reason a read failed, and the press that asks again.
    public static var couldNotLoad: String { en.t(OrbitL10n.Settings.shareCouldNotLoad) }
    public static var retry: String { en.t(OrbitL10n.Common.retry) }

    // The ⋯ menus of a task and a project. Copy Link there is the signed-in address, for yourself;
    // Share… is the public link (§8).
    public static var share: String { en.t(OrbitL10n.Settings.shareMenuAction) }
    /// Beside Share… while the root has a public link open.
    public static var liveLink: String { en.t(OrbitL10n.Settings.shareLiveLink) }
    public static var copyAsMarkdown: String { en.t(OrbitL10n.Settings.shareCopyAsMarkdown) }
    public static var linkCopied: String { en.t(OrbitL10n.Settings.sharedLinksLinkCopied) }
    public static var markdownCopied: String { en.t(OrbitL10n.Settings.shareMarkdownCopied) }

    public static func title(_ kind: ShareRootKind) -> String {
        title(kind, l10n: en)
    }

    public static func title(_ kind: ShareRootKind, l10n: OrbitL10n) -> String {
        switch kind {
        case .session: return l10n.t(OrbitL10n.Settings.shareTitleSession)
        case .task:    return l10n.t(OrbitL10n.Settings.shareTitleTask)
        case .project: return l10n.t(OrbitL10n.Settings.shareTitleProject)
        case .wiki:    return l10n.t(OrbitL10n.Settings.shareTitleWiki)
        case .ask:     return l10n.t(OrbitL10n.Settings.shareTitleAsk)
        }
    }

    /// Under "Anyone with the link": what a visitor can and cannot do.
    public static func publicDetail(_ kind: ShareRootKind) -> String {
        publicDetail(kind, l10n: en)
    }

    public static func publicDetail(_ kind: ShareRootKind, l10n: OrbitL10n) -> String {
        switch kind {
        case .session, .ask:
            return l10n.t(OrbitL10n.Settings.sharePublicDetailSession)
        case .task, .project, .wiki:
            return l10n.t(OrbitL10n.Settings.sharePublicDetailOther)
        }
    }

    /// "1 message", "77 messages".
    public static func countOf(_ n: Int, _ noun: String) -> String {
        "\(n) \(noun)\(n == 1 ? "" : "s")"
    }

    /// "Viewed 14 times · last 2h ago", or "Not opened yet". Only opening the root page counts.
    public static func viewsLine(viewCount: Int, lastViewedAt: String?, now: Date) -> String {
        viewsLine(viewCount: viewCount, lastViewedAt: lastViewedAt, now: now, l10n: en)
    }

    public static func viewsLine(viewCount: Int, lastViewedAt: String?, now: Date, l10n: OrbitL10n) -> String {
        if viewCount == 0 { return l10n.t(OrbitL10n.Settings.shareNotOpenedYet) }
        guard let lastViewedAt else {
            return l10n.t(OrbitL10n.Settings.shareViewedCount, ["count": .number(viewCount)])
        }
        let ago = RelativeTime.ago(lastViewedAt, now: now) ?? l10n.t(OrbitL10n.Common.unknown)
        return l10n.t(OrbitL10n.Settings.shareViewedCountLast, ["count": .number(viewCount), "ago": .text(ago)])
    }

    /// "Oct 2" in English, locale-formatted in other UI languages.
    public static func shortDate(_ iso: String) -> String? {
        shortDate(iso, l10n: en)
    }

    public static func shortDate(_ iso: String, l10n: OrbitL10n) -> String? {
        RelativeTime.parse(iso).map { l10n.formatDate($0, template: "MMMd") }
    }
}

/// Expires: Never (the default) or a number of days from now; expiring ends the link.
public struct ShareExpiryChoice: Equatable, Sendable, Identifiable {
    public let value: String
    public let label: String
    public let days: Int?
    public var id: String { value }

    public static var all: [ShareExpiryChoice] { all(l10n: OrbitL10n(.en)) }

    public static func all(l10n: OrbitL10n) -> [ShareExpiryChoice] {
        [
            ShareExpiryChoice(value: "never", label: l10n.t(OrbitL10n.Settings.accessTokensExpiryNever), days: nil),
            ShareExpiryChoice(value: "1", label: l10n.t(OrbitL10n.Settings.shareExpiry1Day), days: 1),
            ShareExpiryChoice(value: "7", label: l10n.t(OrbitL10n.Settings.shareExpiry7Days), days: 7),
            ShareExpiryChoice(value: "30", label: l10n.t(OrbitL10n.Settings.shareExpiry30Days), days: 30),
        ]
    }
}

/// One row of Includes, as the panel draws it.
public struct ShareLayerRow: Equatable, Sendable, Identifiable {
    /// Nil is the root's own content — a session's Messages, a task's or a project's Overview, a
    /// wiki's Documents — which every link includes: its switch is on and cannot be turned off.
    public let layer: ShareLayer?
    public let name: String
    public let detail: String
    /// How much it holds ("29 comments", "Always"); nil until the counts are read.
    public let count: String?
    public let isOn: Bool
    /// Sits under another layer, indented beneath it.
    public let isNested: Bool
    /// Under a layer that is off it shares nothing, whatever its own switch says: greyed out.
    public let isIdle: Bool
    /// Its detail is a risk, said in amber once the layer is on.
    public let warns: Bool
    public var id: String { name }
    /// Whether its switch can be pressed (the panel also holds every switch while a save is out).
    public var isEditable: Bool { layer != nil && !isIdle }
}

/// The Share panel for one root — the native half of web's `ShareModal`, and one panel for a
/// session, a task, a project, a wiki and an assistant conversation alike: Access (Only you / Anyone with the link), the public link,
/// the layers it includes with how much each holds, the Live line, Expires, and how often it was
/// opened. Every change is saved as it is made: the panel answers the request a press sends, and
/// takes the server's answer back. Turning a link off asks first, since whoever has it loses it at
/// once, and turning it on again makes a new one. docs/share-links-design.md §2, §3, §8;
/// docs/mocks/share-links/07-mobile ③.
public struct SharePanel: Equatable, Sendable {
    private static let en = OrbitL10n(.en)

    public enum Phase: Equatable, Sendable {
        case loading
        case failed(String)
        case ready
    }

    public enum Access: String, Equatable, Sendable, CaseIterable, Identifiable {
        case onlyYou
        case anyoneWithTheLink

        public var id: String { rawValue }
        public var label: String { label(l10n: SharePanel.en) }
        public var detail: String { detail(l10n: SharePanel.en) }

        public func label(l10n: OrbitL10n) -> String {
            self == .onlyYou ? l10n.t(OrbitL10n.Settings.shareOnlyYou) : l10n.t(OrbitL10n.Settings.shareAnyoneWithLink)
        }
        public func detail(l10n: OrbitL10n) -> String {
            self == .onlyYou ? l10n.t(OrbitL10n.Settings.shareOnlyYouDetail) : l10n.t(OrbitL10n.Settings.shareAnyoneWithLinkDetail)
        }
    }

    /// What choosing an Access asks for.
    public enum AccessStep: Equatable, Sendable {
        /// Open a link with the defaults.
        case open(PutShareLinkRequest)
        /// Ask "Turn off this link?" first; only a yes turns it off.
        case confirmTurnOff
        /// It already is that.
        case nothing
    }

    public let kind: ShareRootKind
    /// A session's panel that also carries People who can reply: with no public link, the line under
    /// Access says the people invited below can still reply (docs/session-guests-design.md §3).
    public let invitesPeople: Bool
    public private(set) var phase: Phase = .loading
    /// The open link, never an ended one: a link past its expiry that nobody has settled yet reads as
    /// the ended link it is.
    public private(set) var link: ShareLink?
    public private(set) var counts: ShareCounts?
    /// The Expires duration picked in this sitting, so it can say "7 days" rather than only the date.
    public private(set) var expiryChoice: String?
    /// Switches pressed and not answered yet: they show at once, until the server's answer — or a
    /// refusal — replaces them.
    public private(set) var pending = ShareInclude()

    public init(kind: ShareRootKind, invitesPeople: Bool = false) {
        self.kind = kind
        self.invitesPeople = invitesPeople && kind == .session
    }

    // MARK: what the server said

    public mutating func loaded(_ read: ShareLinkRead) {
        link = Self.open(read.link)
        counts = read.counts
        phase = .ready
    }

    public mutating func loadFailed(_ reason: String) {
        phase = .failed(reason)
    }

    /// A PUT's answer: the link as it now stands.
    public mutating func saved(_ link: ShareLink) {
        self.link = Self.open(link)
        pending = ShareInclude()
    }

    /// A save the server refused: the switches and Expires go back to what the link says.
    public mutating func saveFailed() {
        pending = ShareInclude()
        expiryChoice = nil
    }

    public mutating func turnedOff() {
        link = nil
        expiryChoice = nil
        pending = ShareInclude()
    }

    private static func open(_ link: ShareLink?) -> ShareLink? {
        link?.state == .ended ? nil : link
    }

    // MARK: what it draws, and what a press sends

    public var title: String { title(l10n: Self.en) }

    public func title(l10n: OrbitL10n) -> String { SharePanelCopy.title(kind, l10n: l10n) }

    public var access: Access { link == nil ? .onlyYou : .anyoneWithTheLink }

    /// The line under Access: what a visitor can do, or how to make a public link.
    public var accessDetail: String { accessDetail(l10n: Self.en) }

    public func accessDetail(l10n: OrbitL10n) -> String {
        guard link == nil else { return SharePanelCopy.publicDetail(kind, l10n: l10n) }
        return invitesPeople
            ? l10n.t(OrbitL10n.Settings.sharePrivateWithGuestsDetail)
            : l10n.t(OrbitL10n.Settings.sharePrivateDetail)
    }

    public func step(to access: Access) -> AccessStep {
        switch (access, link) {
        case (.anyoneWithTheLink, nil): return .open(PutShareLinkRequest())
        case (.onlyYou, .some): return .confirmTurnOff
        default: return .nothing
        }
    }

    /// `<baseURL>/s/<token>` — the address a visitor opens, with no sign-in.
    public func publicURL(base: URL) -> URL? {
        link.map { base.appendingPathComponent("s").appendingPathComponent($0.token) }
    }

    public var layers: [ShareLayerRow] { layers(l10n: Self.en) }

    public func layers(l10n: OrbitL10n) -> [ShareLayerRow] {
        var include = link?.include ?? ShareInclude()
        for layer in ShareLayer.allCases where pending[layer] != nil { include[layer] = pending[layer] }
        return Self.layerSpecs(kind, l10n: l10n).map { spec in
            let on = spec.layer.map { include[$0] != false } ?? true
            let idle = spec.under.map { include[$0] == false } ?? false
            return ShareLayerRow(layer: spec.layer, name: spec.name, detail: spec.detail(counts),
                                 count: counts.map(spec.count), isOn: on, isNested: spec.under != nil,
                                 isIdle: idle, warns: spec.warns && on && !idle)
        }
    }

    /// Press a layer's switch: it shows at once, and the save it needs is its own layer and nothing
    /// else.
    public mutating func toggle(_ layer: ShareLayer, on: Bool) -> PutShareLinkRequest {
        pending[layer] = on
        var include = ShareInclude()
        include[layer] = on
        return PutShareLinkRequest(include: include)
    }

    /// Which Expires option shows as chosen: one picked in this sitting, or — for a link reopened
    /// with an expiry, which has no duration any more — "until", the day it stops.
    public var expirySelection: String {
        expiryChoice ?? (link?.expiresAt != nil ? "until" : "never")
    }

    /// "Until Oct 2": the selection of a link reopened with an expiry.
    public var untilLabel: String? { untilLabel(l10n: Self.en) }

    public func untilLabel(l10n: OrbitL10n) -> String? {
        link?.expiresAt.flatMap { SharePanelCopy.shortDate($0, l10n: l10n) }
            .map { l10n.t(OrbitL10n.Settings.shareUntilDate, ["date": .text($0)]) }
    }

    /// What Expires offers: Never and the three durations, and while the selection is "until" that
    /// day as well, so the picker has an option to show as chosen.
    public var expiryOptions: [ShareExpiryChoice] { expiryOptions(l10n: Self.en) }

    public func expiryOptions(l10n: OrbitL10n) -> [ShareExpiryChoice] {
        let base = ShareExpiryChoice.all(l10n: l10n)
        guard expirySelection == "until", let until = untilLabel(l10n: l10n) else { return base }
        return base + [ShareExpiryChoice(value: "until", label: until, days: nil)]
    }

    /// Choose an Expires option: remembered for this sitting, and answered with the save it needs —
    /// Never clears the expiry, a duration counts from `now`. Nil for an option that is not one of
    /// the four (the "until" row only shows what is already saved).
    public mutating func chooseExpiry(_ value: String, now: Date) -> PutShareLinkRequest? {
        guard let choice = ShareExpiryChoice.all.first(where: { $0.value == value }) else { return nil }
        expiryChoice = value
        guard let days = choice.days else { return PutShareLinkRequest(expiresAt: .clear) }
        let at = now.addingTimeInterval(Double(days) * 86_400)
        return PutShareLinkRequest(expiresAt: .set(Self.isoOut.string(from: at)))
    }

    /// "Stops working Oct 2", under a duration picked in this sitting — which says how long, not
    /// until when.
    public var expiryHint: String? { expiryHint(l10n: Self.en) }

    public func expiryHint(l10n: OrbitL10n) -> String? {
        guard let expiry = link?.expiresAt, expirySelection != "until",
              let day = SharePanelCopy.shortDate(expiry, l10n: l10n) else { return nil }
        return l10n.t(OrbitL10n.Settings.shareStopsWorkingDate, ["date": .text(day)])
    }

    /// How often the link was opened; nil with no link open.
    public func viewsLine(now: Date) -> String? {
        viewsLine(now: now, l10n: Self.en)
    }

    public func viewsLine(now: Date, l10n: OrbitL10n) -> String? {
        link.map { SharePanelCopy.viewsLine(viewCount: $0.viewCount, lastViewedAt: $0.lastViewedAt, now: now, l10n: l10n) }
    }

    /// What a ⋯ menu's Share… says under itself: "Live link" while the root has a public link open,
    /// "Only you" while it has none, and nothing before that has been read.
    public static func menuStatus(_ read: ShareLinkRead?) -> String? {
        menuStatus(read, l10n: Self.en)
    }

    public static func menuStatus(_ read: ShareLinkRead?, l10n: OrbitL10n) -> String? {
        guard let read else { return nil }
        return open(read.link) == nil
            ? l10n.t(OrbitL10n.Settings.shareOnlyYou)
            : l10n.t(OrbitL10n.Settings.shareLiveLink)
    }

    private static let isoOut: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    // MARK: the layers of each kind of root (contract §1)

    private struct LayerSpec {
        let layer: ShareLayer?
        let name: String
        let detail: (ShareCounts?) -> String
        let count: (ShareCounts) -> String
        var warns = false
        var under: ShareLayer?
    }

    private static func commentsAndFiles(_ counts: ShareCounts, l10n: OrbitL10n) -> String {
        let files = counts.files ?? 0
        var parts = [l10n.t(OrbitL10n.Settings.shareCountComments, ["count": .number(counts.comments ?? 0)])]
        if files > 0 {
            parts.append(l10n.t(OrbitL10n.Settings.shareCountFiles, ["count": .number(files)]))
        }
        return parts.joined(separator: " · ")
    }

    private static func layerSpecs(_ kind: ShareRootKind, l10n: OrbitL10n) -> [LayerSpec] {
        let risk = l10n.t(OrbitL10n.Settings.shareConversationsRisk)
        let always = l10n.t(OrbitL10n.Settings.shareAlways)
        let comments = LayerSpec(
            layer: .commentsAndFiles,
            name: l10n.t(OrbitL10n.Settings.shareLayerCommentsFiles),
            detail: { _ in l10n.t(OrbitL10n.Settings.shareLayerCommentsFilesDetail) },
            count: { commentsAndFiles($0, l10n: l10n) }
        )
        let transcripts: (ShareCounts) -> String = {
            l10n.t(OrbitL10n.Settings.shareCountTranscripts, ["count": .number($0.transcripts ?? 0)])
        }
        switch kind {
        case .session:
            return [
                LayerSpec(
                    layer: nil,
                    name: l10n.t(OrbitL10n.Settings.shareLayerMessages),
                    detail: { _ in l10n.t(OrbitL10n.Settings.shareLayerMessagesDetail) },
                    count: { l10n.t(OrbitL10n.Settings.shareCountMessages, ["count": .number($0.messages ?? 0)]) }
                ),
                LayerSpec(
                    layer: .toolOutput,
                    name: l10n.t(OrbitL10n.Settings.shareLayerToolOutput),
                    detail: { _ in l10n.t(OrbitL10n.Settings.shareLayerToolOutputDetail) },
                    count: { l10n.t(OrbitL10n.Settings.shareCountCalls, ["count": .number($0.toolCalls ?? 0)]) }
                ),
            ]
        case .task:
            return [
                LayerSpec(
                    layer: nil,
                    name: l10n.t(OrbitL10n.Settings.shareLayerOverview),
                    detail: { _ in l10n.t(OrbitL10n.Settings.shareLayerOverviewTaskDetail) },
                    count: { _ in always }
                ),
                comments,
                LayerSpec(
                    layer: .conversations,
                    name: l10n.t(OrbitL10n.Settings.shareLayerConversations),
                    detail: { _ in risk },
                    count: transcripts,
                    warns: true
                ),
            ]
        case .project:
            var nested = comments
            nested.under = .taskPages
            return [
                LayerSpec(
                    layer: nil,
                    name: l10n.t(OrbitL10n.Settings.shareLayerOverview),
                    detail: { _ in l10n.t(OrbitL10n.Settings.shareLayerOverviewProjectDetail) },
                    count: { _ in always }
                ),
                LayerSpec(
                    layer: .taskPages,
                    name: l10n.t(OrbitL10n.Settings.shareLayerTaskPages),
                    detail: { _ in l10n.t(OrbitL10n.Settings.shareLayerTaskPagesDetail) },
                    count: { l10n.t(OrbitL10n.Settings.shareCountTasks, ["count": .number($0.tasks ?? 0)]) }
                ),
                nested,
                // What the transcripts are, then the fixed risk sentence (§8).
                LayerSpec(
                    layer: .conversations,
                    name: l10n.t(OrbitL10n.Settings.shareLayerConversations),
                    detail: { counts in
                        guard let counts else { return risk }
                        let runs = counts.runs ?? 0
                        let hasCoord = (counts.transcripts ?? 0) > runs
                        let prefix = l10n.t(
                            hasCoord ? OrbitL10n.Settings.shareCountRunsCoordinator : OrbitL10n.Settings.shareCountRuns,
                            ["count": .number(runs)]
                        )
                        return "\(prefix). \(risk)"
                    },
                    count: transcripts,
                    warns: true,
                    under: .taskPages
                ),
            ]
        case .wiki:
            return [
                LayerSpec(
                    layer: nil,
                    name: l10n.t(OrbitL10n.Settings.shareLayerDocuments),
                    detail: { _ in l10n.t(OrbitL10n.Settings.shareLayerDocumentsDetail) },
                    count: { l10n.t(OrbitL10n.Settings.shareCountDocuments, ["count": .number($0.documents ?? 0)]) }
                ),
                // What a footnote shows, then the fixed risk sentence (§8).
                LayerSpec(
                    layer: .footnotes,
                    name: l10n.t(OrbitL10n.Settings.shareLayerFootnotes),
                    detail: { _ in l10n.t(OrbitL10n.Settings.shareFootnotesDetail) + " " + risk },
                    count: { l10n.t(OrbitL10n.Settings.shareCountFootnotes, ["count": .number($0.footnotes ?? 0)]) },
                    warns: true
                ),
            ]
        case .ask:
            return [
                LayerSpec(
                    layer: nil,
                    name: l10n.t(OrbitL10n.Settings.shareLayerAsk),
                    detail: { _ in l10n.t(OrbitL10n.Settings.shareLayerAskDetail) },
                    count: { l10n.t(OrbitL10n.Settings.shareCountMessages, ["count": .number($0.messages ?? 0)]) }
                ),
            ]
        }
    }
}
