import Foundation
import Observation
import OrbitKit

/// The signed-in owner's managed runner (docs/managed-runner-design.md, "Server and three client
/// interfaces"). Owned by `AppModel` like the other per-account stores and read again by its polling
/// task: the capability first, and only when it offers managed runners the status — every few
/// seconds while the state moves by itself, every half minute otherwise. With the capability
/// missing or off nothing else is ever read and `display` stays nil, so every screen that asks is
/// what it was. A read that fails is no managed UI, never a wait.
@MainActor
@Observable
final class ManagedRunnerModel {
    /// The status as the server last answered, and its display (`ManagedRunnerLogic.display`).
    private(set) var status: ManagedRunnerStatus?
    private(set) var display: ManagedRunnerDisplay?
    /// How the last load went: `display` is nil both when there is no managed runner and when the read failed.
    private(set) var read = Welcome.Read.unread
    /// The build the last Update Now finished on, drawn as the Updated card for a day.
    private(set) var updated: ManagedRunnerUpdated?
    /// An Update Now the server took and the runner has not finished.
    private(set) var pending: ManagedRunnerPendingUpdate?
    /// A managed runner action is in flight.
    private(set) var acting = false
    /// Why the last action did not go through, in the server's words.
    var errorText: String?
    /// A Set up was accepted: the mapping brings its runner with it.
    @ObservationIgnored var onEnsured: () -> Void = {}
    @ObservationIgnored var onStatusChanged: (ManagedRunnerStatus?) -> Void = { _ in }

    private let api: APIClient
    /// The Team Cloud Machine this one follows, in place of the reader's own.
    let teamRunnerID: String?
    /// In a team, its shared machine, read and changed by its runner (docs/mocks/team-accounts, board 14).
    private(set) var team: ManagedRunnerModel?
    private var l10n: OrbitL10n { OrbitL10n(UiLanguageCache.resolved(for: api.baseURL)) }
    private var offered: Bool?
    private var capabilityReadAt = Date.distantPast
    private var capabilityFailed = false
    private var refreshNotBefore = Date.distantPast

    /// The switch changes only when the server restarts; read the capability again this rarely.
    private static let capabilityInterval: TimeInterval = 300

    init(baseURL: URL, tokenStore: TokenStore) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
        teamRunnerID = nil
    }

    /// A store over a client of the caller's, as `AgentsModel(api:)`: the tests' stub transport.
    init(api: APIClient, teamRunnerID: String? = nil) {
        self.api = api
        self.teamRunnerID = teamRunnerID
    }

    /// The account's machines were read: follow the Team Cloud Machine among them, or none.
    func followTeamMachine(in rows: [Runner]) {
        let id = TeamMachines.shared(rows)?.id
        guard id != team?.teamRunnerID else { return }
        team = id.map { ManagedRunnerModel(api: api, teamRunnerID: $0) }
        if let team { Task { await team.refreshIfDue() } }
    }

    /// The model that answers for `runnerID`: the Team Cloud Machine's for that one, else the reader's own.
    func model(for runnerID: String?) -> ManagedRunnerModel {
        guard let team, let id = team.teamRunnerID, let runnerID,
              PublicID.storageKey(id) == PublicID.storageKey(runnerID) else { return self }
        return team
    }

    func status(for runnerID: String?) -> ManagedRunnerStatus? { model(for: runnerID).status }

    /// What a console shows: nil unless `runnerID` is the managed runner's (`ManagedRunnerLogic.console`).
    func console(runnerID: String?, agentID: String?, isDraft: Bool) -> ManagedRunnerConsole? {
        ManagedRunnerLogic.console(status: status(for: runnerID), runnerID: runnerID, agentID: agentID, isDraft: isDraft)
    }

    /// Called by the app's polling task, which stops on sign-out.
    func refreshIfDue(now: Date = Date()) async {
        await team?.refreshIfDue(now: now)
        guard now >= refreshNotBefore else { return }
        // Claimed before awaiting, so a re-entrant tick cannot start a second read.
        refreshNotBefore = now.addingTimeInterval(ManagedRunnerLogic.pollSeconds.settled)
        await load(now: now)
    }

    func load(now: Date = Date()) async {
        if offered == nil || now.timeIntervalSince(capabilityReadAt) >= Self.capabilityInterval {
            // A failed read is no capability until the next one.
            do {
                offered = ManagedRunnerLogic.offered(try await api.serverCapabilities())
                capabilityFailed = false
            } catch {
                offered = false
                // A server from before the capability answers 404: it has no managed runners.
                if case APIError.http(status: 404, _) = error { capabilityFailed = false } else { capabilityFailed = true }
            }
            capabilityReadAt = now
        }
        guard offered == true else {
            adopt(nil)
            read = capabilityFailed ? .failed : .answered
            return
        }
        do {
            adopt(try await api.managedRunnerStatus(team: teamRunnerID))
            read = .answered
        } catch {
            adopt(nil)
            read = .failed
        }
    }

    /// Try Again after a failed read: the capability too, which `load` otherwise keeps for five minutes.
    func readAgain() async {
        read = .unread
        capabilityReadAt = .distantPast
        await load()
    }

    /// Wake a managed runner that is asleep, so that its engines can be signed in.
    func wakeForSignIn() async {
        guard let status, status.actions.canWake, status.desiredState == "SLEEPING", !acting else { return }
        await act { try await self.api.wakeManagedRunner() }
    }

    /// Retry a failure the server allows it for, with the revision it was read at.
    func retry() async {
        guard let status, display?.retry == true, !acting else { return }
        await act { try await self.api.retryManagedRunner(revision: status.revision, team: self.teamRunnerID) }
    }

    func wake(for workspace: Agent) async {
        let model = model(for: workspace.runnerId)
        guard WorkspaceRowMenuItem.items(for: workspace, managedStatus: model.status).contains(.wakeMachine) else { return }
        await model.wake()
    }

    func wake() async {
        guard !acting, status?.actions.canWake == true else { return }
        if await act({ try await self.api.wakeManagedRunner(team: self.teamRunnerID) }) {
            await load()
        }
    }

    /// Put the Team Cloud Machine to sleep, with the revision it was read at.
    func sleep() async {
        guard !acting, let teamRunnerID, let status, status.actions.canSleep else { return }
        if await act({ try await self.api.sleepManagedRunner(team: teamRunnerID, revision: status.revision) }) {
            await load()
        }
    }

    /// Ask for a managed runner where the server offers one. `open` gets the runner the answer names,
    /// once the server has accepted it: Machines & models lands on that machine's page (D1).
    /// `offered`: the Team Cloud Machine's row said so, whatever this status last did.
    @discardableResult
    func ensure(offered: Bool = false, then open: ((String) -> Void)? = nil) async -> Bool {
        guard offered || display?.ensure == true, !acting else { return false }
        let accepted = await act { try await self.api.ensureManagedRunner() }
        if accepted {
            onEnsured()
            if let runnerID = status?.runnerId { open?(runnerID) }
        }
        return accepted
    }

    /// What pressing Update Now… came to.
    enum UpdateNowResult: Equatable {
        /// The server took it: the card turns to Restarting.
        case started
        /// The runner is busy: confirm, then `updateNow(interruptTurns: true)`.
        case busy(ManagedRunnerBusy)
        case failed(String)
    }

    /// The owner's Update Now. Without `interruptTurns` a busy runner answers `.busy` with what it would stop.
    func updateNow(interruptTurns: Bool, turns: Int, to build: ManagedRunnerBuild) async -> UpdateNowResult {
        guard !acting else { return .failed(RunnerPageCopy.updateNowFailed(l10n)) }
        acting = true
        defer { acting = false }
        do {
            let answer = try await api.updateManagedRunnerNow(interruptTurns: interruptTurns, team: teamRunnerID)
            pending = ManagedRunnerPendingUpdate(at: Date(), interruptedTurns: turns, to: build)
            adopt(answer)
            return .started
        } catch {
            if let busy = ManagedRunnerUpdateLogic.busy(from: error) { return .busy(busy) }
            await load()
            return .failed(APIClient.failureReason(error))
        }
    }

    /// Signed out: nothing of this account's is shown to the next one.
    func reset() {
        team = nil
        status = nil
        display = nil
        ManagedRunnerIdentity.runnerID = nil
        ManagedRunnerRunningBuild.build = nil
        updated = nil
        pending = nil
        errorText = nil
        offered = nil
        read = .unread
        refreshNotBefore = .distantPast
    }

    @discardableResult
    private func act(_ request: () async throws -> ManagedRunnerStatus) async -> Bool {
        acting = true
        defer { acting = false }
        do {
            adopt(try await request())
            errorText = nil
            return true
        } catch {
            errorText = l10n.t(OrbitL10n.Projects.managedUnreachable, ["reason": .text(APIClient.failureReason(error))])
            await load()
            return false
        }
    }

    private func adopt(_ answer: ManagedRunnerStatus?) {
        let finished = ManagedRunnerUpdateLogic.observe(previous: status, next: answer, updated: updated, pending: pending, now: Date())
        if finished != nil, finished != updated { pending = nil }
        updated = finished
        if teamRunnerID == nil { ManagedRunnerRunningBuild.build = answer?.update?.running }
        status = answer
        display = ManagedRunnerLogic.display(answer)
        // Every screen that names a machine says Orbit Cloud for this one (RunnerPageFormat.displayName).
        if teamRunnerID == nil { ManagedRunnerIdentity.runnerID = display == nil ? nil : answer?.runnerId }
        // An update on its way moves by itself too: read it soon, so the card turns to Updated.
        refreshNotBefore = Date().addingTimeInterval(
            answer?.update?.phase == "updating" ? ManagedRunnerLogic.pollSeconds.moving : ManagedRunnerLogic.refreshInterval(display))
        onStatusChanged(answer)
    }
}
