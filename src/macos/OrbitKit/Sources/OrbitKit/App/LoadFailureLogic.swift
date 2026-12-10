import Foundation

// Pure logic for telling "the request failed" apart from "the server said there is nothing".
// UI-free so it is unit-tested: the SwiftUI lists render `presentation`, and `AppModel` applies
// `defaultLanding` after each workspace fetch. Offline, the list models used to keep the empty value
// they started with and every surface read it as an answer — "No runners", a drawer with no
// workspaces, and a launch landing that sent a returning user to Runners onboarding.

/// How a list model's fetches have gone, reduced to what its surfaces need. The model advances it
/// around each fetch: `begin()` before, then `succeed()` or `fail()`.
public struct ListLoadState: Equatable, Sendable {
    /// A fetch is in flight.
    public private(set) var loading = false
    /// Some fetch has succeeded, so the list in hand is what the server said (possibly stale) rather
    /// than the empty value the model started with.
    public private(set) var hasLoaded = false
    /// The most recent fetch to finish failed. Cleared by the next success.
    public private(set) var lastLoadFailed = false

    public init() {}

    public mutating func begin() { loading = true }

    public mutating func succeed() {
        loading = false
        hasLoaded = true
        lastLoadFailed = false
    }

    public mutating func fail() {
        loading = false
        lastLoadFailed = true
    }

    /// The state a read that starts now begins from. A list that already answered — and whose
    /// latest read did not fail — keeps drawing what it has while the read runs (stale-while-
    /// revalidate), so nothing moves: a refresh that answers the same thing writes no state and
    /// the surfaces reading it stay put. A first read, or a retry after a failed one, does go to
    /// `loading`, where an empty surface draws the spinner instead of "No …".
    public func startingRead() -> ListLoadState {
        guard !loading, !hasLoaded || lastLoadFailed else { return self }
        var next = self
        next.begin()
        return next
    }

    /// The state after this read succeeded. Equal to the state in hand when it already had.
    public func afterSuccess() -> ListLoadState {
        var next = self
        next.succeed()
        return next
    }

    /// The state after this read failed. Equal to the state in hand when it already had.
    public func afterFailure() -> ListLoadState {
        var next = self
        next.fail()
        return next
    }
}

/// What a list surface draws where its rows would be.
public enum ListLoadPresentation: Equatable, Sendable {
    /// Nothing to show yet and an answer on its way — including the moment before the first fetch
    /// starts. A spinner, never "No runners".
    case loading
    /// The latest fetch failed and nothing is in hand: say the request failed and offer Retry.
    case failed
    /// A fetch succeeded and returned nothing. The only state that may say "No runners".
    case empty
    /// Rows to show. `showsError` means they are from an earlier fetch and the latest one failed, so
    /// a notice rides along with the rows instead of replacing them.
    case content(showsError: Bool)
}

/// What the one-shot launch landing does after a workspace fetch finishes.
public enum DefaultLanding: Equatable, Sendable {
    /// The list hasn't answered — still loading, or the latest fetch failed. Decide nothing and stay
    /// unlatched, so the next successful fetch (the control plane reloads it on reconnect) decides.
    case undecided
    /// Something already chose where to be: a deep link, a notification, a session, another section.
    case keepCurrent
    /// Open this workspace's session list.
    case agent(String)
    /// The server says there are no workspaces, and this machine is online: its new session page,
    /// where its first one is made (board rule 11).
    case machine(String)
    /// The server says there are no workspaces, and no machine can start one: Runners onboarding.
    case runners

    /// Whether this spends the one-shot landing. Only `undecided` leaves it open.
    public var latches: Bool { self != .undecided }
}

public enum LoadFailureLogic {
    public static func presentation(_ state: ListLoadState, isEmpty: Bool) -> ListLoadPresentation {
        if !isEmpty { return .content(showsError: state.lastLoadFailed) }
        // An earlier empty answer doesn't outlive a failed refresh: nobody can say it is still empty.
        if state.lastLoadFailed { return state.loading ? .loading : .failed }
        return state.hasLoaded ? .empty : .loading
    }

    /// Where a cold launch lands. `orderedAgentIDs` is the sidebar order and `lastAgentID` the
    /// workspace remembered from the previous run. The selection is only claimed while it is still
    /// the launch default: Workspaces, with no workspace or session picked.
    ///
    /// `provisionalAgentID` and `provisionalSessionID` are what the launch snapshot landed on before
    /// this fetch answered (`LaunchSnapshot.landingAgentID` and, on macOS, its newest Open session).
    /// While those are still what is selected, nobody has chosen anything yet, so this fetch decides
    /// afresh — a workspace deleted since the snapshot was written isn't kept.
    ///
    /// `firstOnlineMachine` is the first runner online or eligible for managed setup, where an account with no workspace
    /// lands rather than on a page of engines.
    public static func defaultLanding(agents: ListLoadState,
                                      orderedAgentIDs: [String],
                                      lastAgentID: String?,
                                      section: AppSection,
                                      selectedAgentID: String?,
                                      selectedSessionID: String?,
                                      provisionalAgentID: String? = nil,
                                      provisionalSessionID: String? = nil,
                                      firstOnlineMachine: String? = nil) -> DefaultLanding {
        // A failed fetch leaves the empty starting list in hand; "no workspaces" read off that is
        // what sent returning users to Runners onboarding.
        guard agents.hasLoaded, !agents.lastLoadFailed else { return .undecided }
        let chosenAgentID = selectedAgentID == provisionalAgentID ? nil : selectedAgentID
        let chosenSessionID = selectedSessionID == provisionalSessionID ? nil : selectedSessionID
        guard section == .agents, chosenAgentID == nil, chosenSessionID == nil else { return .keepCurrent }
        if let id = landingAgent(orderedAgentIDs: orderedAgentIDs, lastAgentID: lastAgentID) {
            return .agent(id)
        }
        return firstOnlineMachine.map(DefaultLanding.machine) ?? .runners
    }

    /// The remembered workspace as `orderedAgentIDs` spells it, else the first of them; nil when
    /// there are none.
    static func landingAgent(orderedAgentIDs: [String], lastAgentID: String?) -> String? {
        // Compared through `PublicID.storageKey` because the two sides come from different eras:
        // `lastAgentID` was written by whichever build ran before this one, while the list spells ids
        // however the server does today (docs/public-id-migration-design.md). A raw `==` would
        // silently stop matching across that change and land on the first workspace instead.
        // Returns the MATCHED id, not the remembered string: everything downstream compares against
        // ids as the server spells them today.
        if let last = lastAgentID.map(PublicID.storageKey),
           let match = orderedAgentIDs.first(where: { PublicID.storageKey($0) == last }) {
            return match
        }
        return orderedAgentIDs.first
    }
}
