import SwiftUI
import OrbitKit

#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

// The live readings behind the Orbit link cards a conversation is showing, and the one door every
// Orbit link in the app is opened through.
//
// One store, one object per link, however many screens are showing it: `OrbitLinkPreviewStore` (the
// batching and the cache) is owned by `AppModel`, so two conversations showing the same task ask for
// it once and the header's copy of the card is the transcript's copy. This type is the part that
// belongs to the UI: it keeps the card each answer produced, and it is what a view asks.
//
// When a read happens is decided by the screens, never by a timer. A message notes the links it
// drew as it appears, and the console asks for anything stale as part of the refresh it is already
// doing — so a card is live while somebody is watching the conversation it is in, and idle otherwise.

/// The cards for the links a session is showing, keyed by object rather than by the spelling the
/// link was written in.
@MainActor
@Observable
final class OrbitLinkCards {
    /// How long a reading stays current. A conversation that stays open gets its cards re-read on the
    /// same refresh that already brings its rows: a card is a reading of a live object, and one
    /// claiming "Running" an hour later would be worse than no card at all.
    static let maxAge: TimeInterval = 60

    /// The deployment these links point at, as the parser wants it (`host` accepts a whole URL).
    let baseURL: URL
    var host: String { baseURL.absoluteString }

    private let store: OrbitLinkPreviewStore

    /// The card each answer produced. What the views draw, and the only mutable state they see.
    private(set) var readings: [String: Reading] = [:]

    /// One link's answer, and the card built from it — built once, at the moment it was read, so
    /// every draw of that card says the same thing (relative times included).
    struct Reading {
        let content: OrbitLinkCardContent
        let preview: LinkPreview
    }

    @ObservationIgnored private var refs: [String: OrbitLinkRef] = [:]
    /// The links waiting for the next read, and when each was last asked for. The timestamp is set
    /// when the request goes out, not when it lands, so a read that fails is retried on the next
    /// refresh rather than on every one.
    @ObservationIgnored private var pending: Set<String> = []
    @ObservationIgnored private var askedAt: [String: Date] = [:]
    @ObservationIgnored private var scheduled = false

    /// Start a task: the Tasks list's Run (`POST /tasks/:id/execute`), named by the press. Nil where
    /// nothing can start one (a preview, a test), and a card then offers no Run.
    @ObservationIgnored private let execute: (@Sendable (String) async throws -> Void)?
    /// The tasks a Run press is starting, so the button says so until the run is accepted.
    private(set) var starting: Set<String> = []

    init(baseURL: URL, store: OrbitLinkPreviewStore,
         execute: (@Sendable (String) async throws -> Void)? = nil) {
        self.baseURL = baseURL
        self.store = store
        self.execute = execute
    }

    /// Whether a card here can start a task at all.
    var canRun: Bool { execute != nil }

    /// A card's Run press: start the task, then read its card again so it turns Running rather than
    /// offering a second run. The answer is nil once the run is accepted, else why it was not.
    func run(_ ref: OrbitLinkRef, l10n: OrbitL10n) async -> String? {
        guard let execute, !starting.contains(ref.target.key) else { return nil }
        starting.insert(ref.target.key)
        defer { starting.remove(ref.target.key) }
        do {
            try await execute(ref.id)
        } catch {
            return l10n.t(OrbitL10n.Sessions.readerLinkRunFailed, ["reason": .text(APIClient.failureReason(error))])
        }
        await store.forget(ref.target)
        askedAt[ref.target.key] = nil
        note([ref])
        return nil
    }

    // MARK: what a view asks

    /// The card to draw for a link: what the server said, or the skeleton while nothing has.
    func content(for ref: OrbitLinkRef) -> OrbitLinkCardContent {
        readings[ref.target.key]?.content ?? .loading(ref, host: host)
    }

    /// Where a tap on a card goes — OrbitKit's rule, from whatever that card's read returned.
    func destination(for ref: OrbitLinkRef) -> OrbitLinkDestination {
        OrbitLinkDestination.tap(for: ref, preview: readings[ref.target.key]?.preview, baseURL: baseURL)
    }

    /// The deployment's own page for an object: what a long press copies. A wiki entry's page takes its
    /// space too, which only its read names — so an entry nothing has answered for has no page to offer
    /// yet.
    func pageURL(for ref: OrbitLinkRef) -> URL? {
        OrbitLinkParser.pageURL(for: ref.target, baseURL: baseURL,
                                wikiSpaceSlug: readings[ref.target.key]?.preview.wiki?.spaceSlug)
    }

    // MARK: reading

    /// Note the links a screen is showing. Links already answered — and still current — cost nothing,
    /// and everything new goes out in one request on the next turn of the runloop: a transcript
    /// appears row by row, and six links in it are one round trip, not six.
    func note(_ refs: [OrbitLinkRef]) {
        for ref in refs { self.refs[ref.target.key] = ref }
        request(now: Date())
    }

    /// Ask again for whatever has gone stale. Called as the conversation refreshes — the same redraw
    /// that brings a new row — so a card follows the object it describes without a poll of its own.
    func refreshStale(now: Date = Date()) {
        request(now: now)
    }

    /// Forget everything, for a sign-out or a server change: a card read from one account is not one
    /// to draw against another.
    func removeAll() {
        readings.removeAll()
        refs.removeAll()
        pending.removeAll()
        askedAt.removeAll()
    }

    private func request(now: Date) {
        var added = false
        for (key, _) in refs where needsRead(key, now: now) {
            askedAt[key] = now
            pending.insert(key)
            added = true
        }
        guard added else { return }
        schedule()
    }

    private func needsRead(_ key: String, now: Date) -> Bool {
        guard let at = askedAt[key] else { return true }
        return now.timeIntervalSince(at) >= Self.maxAge
    }

    /// One read per turn of the runloop however many rows noted a link: the rows of one transcript
    /// appear together, and the store batches from there.
    private func schedule() {
        guard !scheduled, !pending.isEmpty else { return }
        scheduled = true
        Task { @MainActor in
            await Task.yield()
            scheduled = false
            await flush()
        }
    }

    private func flush() async {
        let keys = pending
        pending.removeAll()
        let batch = keys.compactMap { refs[$0] }
        guard !batch.isEmpty else { return }
        let now = Date()
        for (key, preview) in await store.previews(for: batch, now: now) {
            guard let ref = refs[key] else { continue }
            readings[key] = Reading(content: OrbitLinkCardContent.preview(ref, preview, host: host, now: now),
                                    preview: preview)
        }
    }
}

// MARK: - where an Orbit link goes

extension OpenURLAction.Result {
    /// The answer for a link no Orbit screen took: the system's action if the link may leave the app,
    /// and nothing at all if it may not. Every `OpenURLAction` here ends in this: one set closer to a
    /// view replaces the app's own rather than falling through to it.
    static func leaving(_ url: URL) -> Self {
        ExternalLink.mayLeaveTheApp(url) ? .systemAction : .discarded
    }
}

extension AppModel {
    /// The Orbit object a link names — a reference (`orbit-task:<id>`, what agents are told to write)
    /// or a page URL of this deployment (`https://…/tasks/<id>`) — or nil for a link this app has no
    /// business opening, which the caller hands to the system if it may leave the app.
    func orbitRef(for url: URL) -> OrbitLinkRef? {
        let text = url.absoluteString
        if let target = OrbitLinkParser.target(forReference: text) {
            return OrbitLinkRef(target: target, source: .reference(text))
        }
        if let baseURL, let target = OrbitLinkParser.target(forPageURL: text, host: baseURL.absoluteString) {
            return OrbitLinkRef(target: target, source: .pageURL(text))
        }
        return nil
    }

    /// Open a link this app understands, and answer whether it did. The one door both shells'
    /// `OpenURLAction` and the iOS transcript's own link handler come through, so a reference in
    /// prose, a pasted page URL and a card's tap all land in the same place.
    ///
    /// `overConsole`: the link is in a phone's conversation, so what it opens is pushed over that
    /// console and the back swipe returns to it (`openFromConversation`). `overPage`: the link is on
    /// a wide shell, so a task opens over the page it was pressed on (owner decision 2026-11-12).
    /// Everything outside a conversation — a URL, a notification — leaves both false and routes.
    @discardableResult
    func openOrbitLink(_ url: URL, overConsole: Bool = false, overPage: Bool = false) -> Bool {
        if openEnrollLink(url) { return true }
        if let token = TeamAccounts.inviteToken(url) {
            teamInvite = TeamInviteLink(token: token)
            return true
        }
        if openTeamPage(url) { return true }
        if let place = SettingsFromConversation.place(for: url) {
            openSettings(at: place)
            return true
        }
        if openDriveLink(url, overConsole: overConsole) { return true }
        guard let ref = orbitRef(for: url) else {
            guard let baseURL, let page = OrbitPageLink.page(forPageURL: url.absoluteString, host: baseURL.absoluteString),
                  open(page) else { return false }
            return true
        }
        openOrbitLink(ref, overConsole: overConsole, overPage: overPage)
        followRecord(in: url)
        return true
    }

    /// A page of this deployment that is not an object — Machines & models, a machine, a Settings page, a
    /// section — on its screen here, and whether there was one: Drive answers false on a server without it.
    private func open(_ page: OrbitPage) -> Bool {
        switch page {
        case .home:                      route(to: .active)
        case .task(let id):              open(.task(id: id))
        case .wikiEntry(let id):         openWikiEntry(id)
        case .machine(let id):           route(to: .runner(id))
        case .newSessionOnMachine(let id):
            settingsPresented = false
            openMachineDraft(id)
        case .schedule(let id):          openSchedule(id)
        case .settings(.modelRouting?):  openModelRouting()
        case .settings(.providers?):     openProviders()
        case .settings(let settingsPage):
            #if os(iOS)
            if let settingsPage { nav.openSettings(at: settingsPage) } else { nav.openSettings() }
            #else
            selectedSection = .settings
            #endif
        case .section(let section):
            if section == .drive && drive == nil { return false }
            settingsPresented = false
            selectedSection = section
            nav.path = []
        }
        return true
    }

    /// An `/enroll?code=…` page URL of this deployment — the link `orbit register` prints — raises the
    /// approve sheet on its code, and answers whether it was one.
    @discardableResult
    func openEnrollLink(_ url: URL) -> Bool {
        guard let code = enrollLinkCode(in: url) else { return false }
        enrollCode = code
        return true
    }

    /// The code an `/enroll?code=…` page URL of this deployment carries, or nil for any other link.
    func enrollLinkCode(in url: URL) -> String? {
        guard let baseURL else { return nil }
        return OrbitLinkParser.enrollCode(forPageURL: url.absoluteString, host: baseURL.absoluteString)
    }

    /// An invitation to a team, or a page of one (`/a/<slug>/…`) on this deployment: links `openOrbitLink` opens here.
    func isTeamLink(_ url: URL) -> Bool {
        TeamAccounts.inviteToken(url) != nil || (TeamAccounts.page(of: url) != nil && url.host == baseURL?.host)
    }

    /// A link that names one record of a session (`SessionRecordLink`: `orbit://session/<id>?at=…`, or
    /// a page URL of this deployment) opens that session at the record: its console is told which
    /// record, and opens on the page around it instead of at the latest message. Called beside the
    /// route or the link door, never instead of them — they put the session on screen, this says where.
    func followRecord(in url: URL) {
        guard let link = SessionRecordLink.parse(url, host: baseURL?.absoluteString) else { return }
        consoleRegistry?.openRecord(link.record, inSession: link.session)
    }

    /// Where a link goes: every kind is known from the link alone — a task, a session, a task list, a
    /// wiki entry and a project each have a page in this app.
    func openOrbitLink(_ ref: OrbitLinkRef, overConsole: Bool = false, overPage: Bool = false) {
        open(OrbitLinkDestination.inApp(for: ref.target), overConsole: overConsole, overPage: overPage)
    }

    /// Every destination an Orbit link can have, applied in one place. A task, a session, a project
    /// or a wiki entry opened from a phone's conversation is pushed over it (`openFromConversation`,
    /// `openProjectFromConversation`, `openWikiEntry`); a task on a wide shell opens over the page it
    /// was pressed on; a task list is a scope of the Tasks page rather than a page of its own, so it
    /// routes there wherever the link is.
    func open(_ destination: OrbitLinkDestination, overConsole: Bool = false, overPage: Bool = false) {
        switch destination {
        case .task(let id):      openFromConversation(.task(id), overConsole: overConsole, overPage: overPage)
        case .session(let id):   openFromConversation(.session(id), overConsole: overConsole)
        case .project(let id):   openProjectFromConversation(id, overConsole: overConsole)
        case .list(let id):      route(to: .list(id))
        case .wikiEntry(let id): openWikiEntry(id, overConsole: overConsole)
        case .web(let url):      openExternal(url)
        }
    }

    /// Hand a URL to the system. Deliberately not the SwiftUI `openURL` environment action: this app
    /// installs its own action there, and a URL that reached it again would come straight back here.
    func openExternal(_ url: URL) {
        #if os(macOS)
        NSWorkspace.shared.open(url)
        #elseif os(iOS)
        UIApplication.shared.open(url)
        #endif
    }
}
