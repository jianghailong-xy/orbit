import Foundation
import Observation
import OrbitKit

/// The account's watches, behind the Following page, the console's Watching card and every session's
/// header, row and glyph. Owned by `AppModel` and rebuilt per instance, like the other section stores.
///
/// The list is refetched: on `watch.changed`, the server naming a watch that moved (`changed`); on a
/// short coalesced nudge after an event that can move a target; on the app poll's floor — a minute
/// after the last read while the control stream is live, 30 s without it (`refreshIfDue`); and after
/// each control. What the server answered is always what's drawn. While the app cannot be seen an
/// event reads nothing: its read is owed and made once when the app is shown (`ListReads`, §4 R3).
@MainActor
@Observable
final class WatchesModel {
    /// Newest first. The live states and the watches that need attention are fetched on their own, so neither a
    /// live watch nor a failure nobody has seen yet can be pushed out of the server's newest 100
    /// (`APIClient.followedWatches`).
    private(set) var watches: [Watch] = []
    /// Observed session → its live watches, rebuilt with the list so a row finds its own in one lookup.
    private(set) var summaries: [String: WatchSessionSummary] = [:]
    private(set) var loadState = ListLoadState()
    /// The list answered 404: the server predates watches, so there is nothing to show or retry.
    private(set) var unsupported = false
    /// A NOTIFY_USER watch this client saw live has matched (see `WatchDelta`).
    var onMatched: ((NotificationEvent) -> Void)?

    private let api: APIClient
    /// The nudge's and `watch.changed`'s reads, and the floor's cadence (`ListReads`).
    @ObservationIgnored private let nudges = ListReads(key: "watches", delay: 2)
    @ObservationIgnored private let changes = ListReads(key: "watches", delay: 1)
    /// No read while the control stream is live comes sooner than this after the last (§4 R1).
    private static let floorInterval: TimeInterval = 30

    init(baseURL: URL, tokenStore: TokenStore) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
    }

    /// By either spelling of its id: a push names the UUID.
    func watch(_ id: String) -> Watch? { WatchIndex.find(id, in: watches) }

    func summary(for sessionID: String) -> WatchSessionSummary? {
        summaries[PublicID.storageKey(sessionID)]
    }

    func load() async {
        guard !unsupported else { return }
        // Every read counts: a nudge asked before it, and the floor, follow from it.
        nudges.noteRead()
        changes.noteRead()
        loadState.begin()
        do {
            adopt(try await api.followedWatches())
            loadState.succeed()
        } catch APIError.http(let status, _) where status == 404 {
            unsupported = true
            loadState.succeed()
        } catch {
            loadState.fail()
        }
    }

    /// One watch the list doesn't hold — a deep link or a push for an older one.
    func fetch(_ id: String) async {
        guard let fetched = try? await api.watch(id) else { return }
        adopt(WatchIndex.replacing(fetched, in: watches))
    }

    /// A session or task moved, and a target with it maybe: refetch shortly, once for a burst. Skipped
    /// while nothing is live, when no target can move; a new watch is left to the poll. Hidden, owed.
    func nudge() {
        guard watches.contains(where: { WatchStateMachine.isLive($0.state) }) else { return }
        nudges.nudge { [weak self] in await self?.load() }
    }

    /// The server named a watch (`watch.changed`): it was made, edited, matched, expired or ended, or a
    /// delivery of it moved — the changes no session or task event comes with. Read the list again,
    /// once for a burst, whether or not anything was live before (a new watch is not yet). Hidden, owed.
    func changed() {
        changes.nudge { [weak self] in await self?.load() }
    }

    /// The app tick's floor: a minute after the last read with the control stream live, 30 s without.
    func refreshIfDue(now: Date = Date(), live: Bool) async {
        let interval = live ? PollSchedule.liveFallback : Self.floorInterval
        guard nudges.isDue(at: now, interval: interval) else { return }
        await load()
    }

    /// Pause, resume or stop. Nil when it went through; otherwise the sentence to show by the controls.
    /// A refusal usually means the watch moved on (it matched, or somebody else stopped it), so the
    /// list is read again before answering.
    func perform(_ control: WatchControl, on watch: Watch) async -> String? {
        do {
            let updated: Watch
            switch control {
            case .pause: updated = try await api.pauseWatch(watch.id)
            case .resume: updated = try await api.resumeWatch(watch.id)
            case .stop: updated = try await api.cancelWatch(watch.id)
            case .view, .edit: return nil
            }
            adopt(WatchIndex.replacing(updated, in: watches))
            return nil
        } catch {
            await load()
            return WatchProjection.failureMessage(error, verb: control.rawValue)
        }
    }

    /// Follow: create a watch. The watch as it stands — already MATCHED when its condition held — or
    /// the sentence to show in the sheet.
    func create(_ request: CreateWatchRequest) async -> (watch: Watch?, failure: String?) {
        do {
            let created = try await api.createWatch(request)
            adopt(WatchIndex.replacing(created, in: watches))
            return (created, nil)
        } catch {
            return (nil, WatchProjection.failureMessage(error, verb: "follow"))
        }
    }

    /// Save an edit. Nil when it went through; otherwise the sentence to show in the sheet.
    func save(_ request: UpdateWatchRequest, for watch: Watch) async -> String? {
        do {
            let updated = try await api.updateWatch(watch.id, request)
            adopt(WatchIndex.replacing(updated, in: watches))
            return nil
        } catch {
            return WatchProjection.failureMessage(error, verb: "save")
        }
    }

    /// The one writer of `watches` and `summaries`. An identical list writes nothing: Observation
    /// invalidates on assignment, equal or not, and every session row reads `summaries`.
    private func adopt(_ list: [Watch]) {
        for event in WatchDelta.matched(previous: watches, current: list) { onMatched?(event) }
        guard list != watches else { return }
        watches = list
        summaries = WatchIndex.summariesByObserver(list)
    }

    #if os(macOS)
    /// What a target's own row says, the web's `useTargetName`: its name, its status now, or that it is gone
    /// (404). The Following card's details read it for each target ("now running") and the Then row for the
    /// session a watch resumes, which need not be among the open sessions the app holds.
    struct TargetRow: Equatable {
        let name: String?
        let status: String?
        let missing: Bool
    }

    /// By `PublicID.storageKey`, so either spelling of an id finds one row.
    private(set) var targetRows: [String: TargetRow] = [:]
    @ObservationIgnored private var targetRowReads: Set<String> = []

    func targetRow(_ id: String) -> TargetRow? { targetRows[PublicID.storageKey(id)] }

    /// Reads a target's row once per run of the app; a read that failed for any reason but 404 is tried again
    /// the next time a card asks.
    func loadTargetRow(_ kind: WatchTargetKind, _ id: String) async {
        let key = PublicID.storageKey(id)
        guard kind != .unknown, !targetRowReads.contains(key) else { return }
        targetRowReads.insert(key)
        do {
            switch kind {
            case .session:
                let session = try await api.session(id)
                targetRows[key] = TargetRow(name: session.title, status: session.runState?.rawValue ?? session.status.rawValue,
                                            missing: false)
            case .task:
                let task = try await api.taskRow(id)
                targetRows[key] = TargetRow(name: task.title, status: task.status.rawValue, missing: false)
            case .unknown:
                return
            }
        } catch APIError.http(let status, _) where status == 404 {
            targetRows[key] = TargetRow(name: nil, status: nil, missing: true)
        } catch {
            targetRowReads.remove(key)
        }
    }
    #endif
}
