import AVFoundation
import Foundation
import Observation
import UniformTypeIdentifiers
import Network
import OrbitKit
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

/// One of the runner's other accounts of the session's engine, shown under the windows in the
/// Plan usage popover (web `PlanUsageOtherAccounts`).
struct PlanUsageOtherAccount: Identifiable, Equatable, Sendable {
    let id: String
    let label: String
    let usage: PlanUsageSnapshot?
    let signedOut: Bool
}

struct PendingAttachment: Identifiable, Equatable, Sendable {
    /// Stable local id, assigned at pick time so the chip renders immediately — before the upload
    /// returns a server id. Used for `ForEach`/remove; the turn is sent with `remoteID`, not this.
    let id: String
    /// The server attachment id, filled once the background upload finishes. A failed upload drops
    /// the chip entirely, so `remoteID == nil` means "still uploading" (see `isUploading`).
    var remoteID: String?
    let filename: String
    let mimeType: String
    let byteCount: Int
    /// A small PNG thumbnail for an inline image, downsampled once at attach time so SwiftUI
    /// isn't re-decoding the full-resolution source on every body pass; nil for a non-image file.
    let previewImageData: Data?
    /// A small PNG of a staged video's first frame, filled in shortly after attach time so the chip
    /// draws like an image's (with a play badge); nil for anything else, or until the frame is read.
    var videoPosterData: Data? = nil
    /// Where a staged video's bytes sit on this device, so its thumbnail can play it before the upload
    /// lands; nil for anything else, or until they're written.
    var localVideoURL: URL? = nil
    /// A video picked from Photos, or a Mac's file past the cap, goes up to Drive, not to the attachments route (`attachDriveVideo`): once
    /// it's in, this is its path on the agent's mount, which the message carries in its text instead of an
    /// attachment id. Such a chip never gets a `remoteID`.
    var drivePath: String? = nil
    /// Set from the start for a chip that goes to Drive, so it says so while it uploads.
    var inDrive = false

    /// True until the background upload resolves — drives the chip's spinner and makes a send that
    /// lands in this window wait for the bytes (mirrors the web composer's `status === 'uploading'`).
    var isUploading: Bool { remoteID == nil && drivePath == nil }
}

/// An armed reply: the composer's next send answers one open question instead of starting a fresh
/// turn, and the card that armed it stays until then.
///
/// Three presses arm it, and they are the three places on screen that would otherwise each need
/// their own text box — a question's "Chat about this", a decline of one of Orbit's own asks, and a
/// confirmation's — all three saying the same words. Whichever armed it, the composer is where a
/// typed; only the door it goes to differs, which is what `target` carries.
struct QuestionReply: Equatable, Sendable {
    enum Target: Equatable, Sendable {
        /// A pending approval, resolved as deny + the typed text (claude reads it as in-turn
        /// feedback and continues).
        case approval(id: String)
        /// The confirmation waiting in this session, sent back with the typed text as its reason.
        case ownerConfirmation(OwnerConfirmationWaiting)
        /// One version of one task's evidence this session may decide, sent back with the typed
        /// text as the reason the next version has to answer.
        case evidenceDecision(EvidenceDecisionRow)
        /// The plan a project has not been started on. The one target that answers no door: the
        /// next send is an ordinary turn, with this plan carried in front of the typed message
        /// because nothing in the session holds it.
        case planChange(context: String)
        /// One of the project's owner items — the escalated exception, the pause — discussed
        /// rather than answered: the next send is an ordinary turn, with the item carried in front
        /// of the typed sentence. What it says reaches the coordinator as its next message, which
        /// is the conversation this card is drawn in. A request this session filed for the owner
        /// (`OwnerRequestCard`), talked about rather than answered, goes the same way to this session.
        case ownerItem(context: String)
        /// The main checkout's "Ask the agent" (`MainCheckoutCard`): an ordinary turn with its prompt
        /// in front, through no door. The prompt is a whole request, so it goes with nothing typed
        /// (web: `replyTo.target.kind === 'mainCheckout'`).
        case mainCheckoutAsk(context: String)

        /// Whether the typed sentence IS the message: a plan change carries nothing but text (an
        /// attachment cannot say what should change), so an empty composer leaves the bar armed
        /// rather than sending the context back with no question attached.
        var needsText: Bool {
            switch self {
            case .planChange: return true
            case .ownerItem, .mainCheckoutAsk, .approval, .ownerConfirmation, .evidenceDecision: return false
            }
        }

        /// Whether staged attachments may go with no typed text: an owner item or request talked
        /// about reaches no door that waits on a note, and a request may ask for a screenshot
        /// (web: `if (!c && readyImages.length === 0) return`).
        var sendsAttachmentsAlone: Bool {
            if case .ownerItem = self { return true }
            if case .mainCheckoutAsk = self { return true }
            return false
        }

        /// Whether the armed context is a whole message on its own, so Send goes with nothing typed
        /// or staged: only the main checkout's ask, whose prompt already says what to do.
        var sendsAlone: Bool {
            if case .mainCheckoutAsk = self { return true }
            return false
        }
    }

    let target: Target
    /// What the reply bar says it is about to answer, whole — built by whoever armed it, because
    /// the card knows what it asked and the composer does not.
    let banner: String
    /// What the empty composer asks for while this is armed.
    let placeholder: String
    /// What ✦ Optimize is told the draft answers; absent, the banner and the context carried.
    var about: String? = nil

    /// `replyingTo` of a press of ✦ Optimize while this is armed (web: the same rule).
    var optimizerContext: String {
        if let about, !about.isEmpty { return about }
        switch target {
        case .planChange(let context), .ownerItem(let context), .mainCheckoutAsk(let context):
            return banner + "\n\n" + context
        case .approval, .ownerConfirmation, .evidenceDecision: return banner
        }
    }
}

// `LocalStatusCard` lives in OrbitKit (Transcript/TranscriptRows.swift) — the transcript's row
// assembly is unit-tested there and needs it.

// One connection attempt's outcome is OrbitKit's `StreamOutcome`; the wait/stop decision after
// each attempt is the unit-tested `ReconnectPolicy` (see `run()`).

/// Drives one open session: the reconnecting SSE consume loop (folded through the verified
/// `TranscriptReducer`) plus the interactive actions — send/queue/interrupt and tool approvals.
/// The worktree status bar's state + actions live in the owned `WorktreeModel` (`worktree`). All
/// decision logic lives in OrbitKit (ComposerLogic / Approvals); this is the orchestration +
/// UI-facing state.
@MainActor
@Observable
final class ConsoleModel {
    let sessionID: String
    /// The owning agent's id. Seeded at init (always for a draft; when threaded through `focus`
    /// for a live console) and re-adopted from the session payload in `loadContext`; it scopes
    /// project commands/skills and session actions even for a console restored from disk.
    private(set) var agentID: String?
    /// Non-nil when this is a draft (pre-session) console backing the "new session" composer: it
    /// runs no stream, and `send()` calls `createSession` for this agent instead of POSTing a turn
    /// (see `createDraftSession`). A live console leaves this nil.
    private(set) var draftAgent: Agent?
    private(set) var draftMachineID: String?
    private(set) var machinePreview: WorkspaceMachinePreview?
    private var runnerTeamShared: Bool?
    private var driveTeamShared: Bool?

    var teamSharedMachine: Bool {
        if let explicitMachine { return explicitMachine.runner?.teamShared ?? runnerTeamShared ?? false }
        return driveTeamShared ?? machinePreview?.teamShared ?? automaticMachine?.runner?.teamShared ?? runnerTeamShared ?? false
    }

    var automaticMachine: WorkspaceMachine? {
        guard let preview = machinePreview else { return draftAgent?.recommendedMachine }
        return draftAgent?.machines?.first { $0.id == preview.machineId }
    }

    var explicitMachine: WorkspaceMachine? {
        guard let machines = draftAgent?.machines, machines.count > 1 else { return nil }
        return machines.first { $0.id == draftMachineID }
    }

    var placementBlocked: Bool {
        draftAgent?.hasNoMachines == true
            || (machinePreview?.message != nil && explicitMachine == nil && orbitStart == nil)
    }

    var placementParameters: [String: String] {
        var parameters: [String: String] = [:]
        parameters["engine"] = draftPick?.engine
        parameters["provider"] = draftPick?.provider
        if !modelSelectionRevision.isPristine { parameters["model"] = modelID }
        return parameters
    }

    /// A Drive draft has no workspace before its first message. Its provider and engine come from the server.
    private let driveDraftSeed: DriveChatCloud.Seed?
    var isDriveDraft: Bool { driveDraftSeed != nil }
    /// Draft only: the folder whose page opened this draft (a folder page's ✎), whose sessions the
    /// session it creates is filed in — the create request carries it as `folderId`
    /// (docs/session-folders-move-design.md §3.3). Nil for a draft opened from a list.
    private let draftFolderID: String?
    /// Who will see the session this draft starts, where the reader said so: nil leaves it to their choice in the team.
    var draftVisibility: WorkVisibility?
    /// Where this draft's or session's credential comes from: an engine's own sign-in (the engine's
    /// name), OpenCode's own configuration, an account pool or a key — one `engine` runs.
    private(set) var provider = "claude"
    /// The engine this session recorded, which never changes — or a draft's: the hero's pick, else what
    /// its workspace last ran on. Nil from an older server; `engine` then places the row by its provider.
    private(set) var recordedEngine: String?
    /// The engine the session's own row last named, which changes when somebody continues it on another
    /// (`adoptServerSnapshot`): this window, or any other.
    private var rowEngine: String?
    /// The engine — the CLI on the runner — this draft or session runs on, fixed for a session's life
    /// (docs/provider-engine-contract.md §1.1). Its models, efforts, permission modes, fast lane and
    /// slash commands are asked of it, never of the provider's slug.
    var engine: String {
        ProviderEngines.sessionEngine(recordedEngine, provider: provider, configured: configuredProviders)
    }
    /// Draft only: an explicit pick — the hero's engine with the credential it lands on, or a credential
    /// of the draft's engine from the composer's Provider menu. Non-nil means the create request carries
    /// the pair (contract §3.2); the next draft here opens on it because the workspace's default is read
    /// back from what it last ran.
    private(set) var draftPick: EnginePick?
    /// Draft only: a Codex account picked under Codex in the composer's Provider menu (`default` or a slot
    /// id). Nil leaves it to the workspace: its own pick, else Automatic — the account with the most
    /// room, which the server chooses when it creates the session.
    private(set) var draftCodexAccount: String?
    /// Draft only: the same for a Claude account picked under Claude, an Antigravity account picked
    /// under Antigravity and a Kimi account picked under Kimi. At most one of the four is set — a pick
    /// is made under one engine.
    private(set) var draftClaudeAccount: String?
    private(set) var draftAntigravityAccount: String?
    private(set) var draftKimiAccount: String?
    private(set) var draftCursorAccount: String?
    /// Which Codex account this session runs on, from its detail: its own (`Session.codexAccount`),
    /// and its workspace's for a session that stored none. Only a detail read sets them.
    private(set) var sessionCodexAccount: String?
    private(set) var workspaceCodexAccount: String?
    /// The same pair for Claude, whether each of the session's own accounts was picked by hand
    /// (pinned — otherwise it is on Automatic where its workspace leaves the account to Orbit), and
    /// the workspace's env, which can decide the account too. Only a detail read sets them.
    private(set) var sessionClaudeAccount: String?
    private(set) var workspaceClaudeAccount: String?
    private(set) var sessionCodexAccountPinned = false
    private(set) var sessionClaudeAccountPinned = false
    /// The same three for Antigravity, and for Kimi.
    private(set) var sessionAntigravityAccount: String?
    private(set) var workspaceAntigravityAccount: String?
    private(set) var sessionAntigravityAccountPinned = false
    private(set) var sessionKimiAccount: String?
    private(set) var workspaceKimiAccount: String?
    private(set) var sessionKimiAccountPinned = false
    /// The same three for Cursor CLI.
    private(set) var sessionCursorAccount: String?
    private(set) var workspaceCursorAccount: String?
    private(set) var sessionCursorAccountPinned = false
    /// Whether this session has a conversation another account or key would have to continue: a turn
    /// of it settled, its engine reported its conversation's id, or a turn is running — and once it
    /// has, it has for good (`CursorRuntime.conversationStarted`, the server's own test).
    private(set) var conversationStarted = false
    /// Whether some runner of the account knows Cursor CLI, as the last runner list read said — what
    /// opens it in the new-session hero (`ProviderEngines.appleShowsEngine`, web `fleet`).
    private(set) var fleetKnowsCursor = false
    private(set) var workspaceEnv: [String: String]?
    private var workspaceAntigravityKeys: [String: Bool]?
    private(set) var runnerAntigravity: RunnerAntigravityState?
    private(set) var runnerLastHeartbeatAt: String?
    private(set) var runnerLoginState: RunnerLoginState?
    /// Not observed: the sign-in card's `body` records into it, and an observed write there re-renders every
    /// card reading it without end. Nothing needs the notice: it only counts once `runnerEngines` changes.
    @ObservationIgnored private var sawSignedOutScopes: Set<String> = []
    private(set) var runnerVersion: String?
    private(set) var sessionError: String?
    /// Who asked for this session, in a team: a run held for their sign-in sends only them to it.
    private(set) var sessionRequestedByID: String?
    /// Why this session's last turn failed, as the server classed it — adopted by name like
    /// `sessionError` (contracts/session-state failureFields). Nil when the row carries none, and
    /// from an older control plane, which reads as unclassified.
    private(set) var sessionFailureReason: SessionFailureReason?
    /// The end the row records, if anybody asked for one: such a failure is ended, not failed.
    private(set) var sessionEndReason: String?
    private(set) var sessionNumTurns: Int?
    private(set) var sessionQueuedReason: String?
    private(set) var sessionSourceRef: String?
    private(set) var sessionEngineStartedAt: String?
    private(set) var sessionRetryAt: String?
    /// The SOURCE refusal this session's row carries, adopted by name like `sessionError` — the
    /// three columns the "never started" card reads to say WHY a run that produced no transcript
    /// never began. Nil on a session that was not refused.
    private(set) var sessionSourceState: String?
    private(set) var sessionSourceRefusalCode: String?
    private(set) var sessionSourceRefusalDetail: SourceRefusalDetail?
    /// SR18's line for a run of a task forked from a session, as the detail read words it. Nil on
    /// any other session.
    private(set) var sessionForkSource: String?
    /// The badge's words' facts and the composer line's, for a session opened from Feishu or DingTalk (`SessionChat`).
    private(set) var chatOrigin: String?
    private(set) var chatPlace: SessionChatPlace?
    private(set) var answersTo: SessionChatPlace?
    private(set) var antigravityInstalling = false
    private(set) var runnerInstall: RunnerInstallState?
    /// Fix with an agent's state on this session's machine, for the transcript's missing-bubblewrap
    /// warning (`RunnerAgentFixLogic.sandboxState`). Nil from an older server, which draws no action.
    private(set) var runnerAgentFix: RunnerAgentFix?
    /// A sandbox Fix with an agent press is on its way; its button holds until the runner is read again.
    private(set) var sandboxFixStarting = false
    /// Live sandboxes for this session keyed by canonical id, populated by `SessionSandboxesBand` so
    /// transcript "Sandbox running" cards reflect when a sandbox stops without extra polling.
    private(set) var sessionSandboxesByID: [String: SessionSandbox] = [:]

    func updateSessionSandboxes(_ rows: [SessionSandbox]) {
        var next: [String: SessionSandbox] = [:]
        next.reserveCapacity(rows.count)
        for row in rows {
            next[PublicID.storageKey(row.id)] = row
        }
        guard next != sessionSandboxesByID else { return }
        sessionSandboxesByID = next
    }

    func sessionSandbox(id: String) -> SessionSandbox? {
        sessionSandboxesByID[PublicID.storageKey(id)]
    }

    /// The sandbox a notice's `Open in Sandboxes ›` asked for, by its id in the session's list: the Sandboxes band
    /// opens on it and marks it for a moment. A fresh request each press, so the same sandbox can be asked for again.
    private(set) var sandboxReveal: SandboxReveal?

    func revealSandbox(_ id: String) {
        guard let row = sessionSandbox(id: id) else { return }
        sandboxReveal = SandboxReveal(id: row.id)
    }

    var canInstallAntigravity: Bool {
        runnerID != nil && runnerOnline == true && runnerAntigravity?.supported == true
            && !antigravityInstalling && runnerInstall?.inFlight != true
    }

    var antigravityKeyAvailable: Bool {
        let keys = isDraft ? draftAgent?.antigravityKeyAvailableByRunner : workspaceAntigravityKeys
        let hasWorkspace = isDraft || agentID != nil
        if hasWorkspace { return runnerID.flatMap { keys?[$0] } == true }
        return runnerAntigravity?.envKeyAvailable == true
    }

    var queuedAntigravityRepair: EngineAuth.AntigravityRepair? {
        guard executesAntigravity, SessionRunStart.machineReasonStands(status: sessionStatus) else { return nil }
        if sessionStatus == .failed && state.hasOpenFailureCard { return nil }
        return EngineAuth.antigravityRepair(sessionError)
    }

    /// A DeepSeek Harness session or draft: its engine, whichever DeepSeek key it spends.
    var executesDsh: Bool { engine == "dsh" }

    /// Whether this console's runner can start Harness — nil before any runner snapshot is read,
    /// which claims nothing (`DshRuntime.state`).
    var dshRunnerState: DshRuntime.RunnerState? {
        guard runnerEngines != nil || runnerCapabilities != nil else { return nil }
        return DshRuntime.state(capabilities: runnerCapabilities, engines: runnerEngines)
    }

    /// Whether this console's runner can start Cursor CLI — nil before any runner snapshot is read,
    /// which claims nothing (`CursorRuntime.state`).
    var cursorRunnerState: CursorRuntime.RunnerState? {
        guard runnerEngines != nil || runnerCapabilities != nil else { return nil }
        return CursorRuntime.state(capabilities: runnerCapabilities, engines: runnerEngines)
    }

    var queuedDshRepair: DshRuntime.Repair? {
        guard executesDsh, SessionRunStart.machineReasonStands(status: sessionStatus) else { return nil }
        if sessionStatus == .failed && state.hasOpenFailureCard { return nil }
        return DshRuntime.repair(sessionError)
    }

    private var effectiveRetryPending: Bool {
        guard sessionStatus == .failed else { return false }
        guard let at = armedRetryAt ?? sessionRetryAt.flatMap(RelativeTime.parse) else { return false }
        return at.timeIntervalSinceNow > -120
    }

    /// The card this session's page draws when no engine ever ran on it — a refused SOURCE, or a
    /// machine-side reason with nothing behind it. Nil when this console has nothing to say (see
    /// `SessionRunStart`), which is also how the two engine cards above stay the only card for the
    /// engines they own.
    var runStart: SessionRunStart.Card? { runStart(OrbitL10n(.en)) }

    /// The same card in the reader's language.
    func runStart(_ l10n: OrbitL10n) -> SessionRunStart.Card? {
        if sessionStatus != .pending && sessionSourceState != SessionRunStart.refusedState && state.hasOpenFailureCard {
            return nil
        }
        let clone = cloneWorkspace.map {
            SessionRunStart.CloneInfo(repository: WorkspaceClone.repositoryOf($0.repoUrl),
                                      error: $0.cloneError)
        }
        let signedIn = sessionStatus != .pending
            && sessionError.map { isSignInFailureReady(message: $0) } == true
        return SessionRunStart.card(error: sessionError,
                                    sourceState: sessionSourceState,
                                    sourceRefusalCode: sessionSourceRefusalCode,
                                    sourceRefusalDetail: sessionSourceRefusalDetail,
                                    status: sessionStatus,
                                    runnerName: runnerName,
                                    runnerVersion: runnerVersion,
                                    region: runnerRegion,
                                    requestedByReader: AccountReader.isReader(sessionRequestedByID),
                                    sourceRef: sessionSourceRef,
                                    numTurns: sessionNumTurns,
                                    engine: engine,
                                    taskId: taskID,
                                    queuedReason: sessionQueuedReason,
                                    engineStartedAt: sessionEngineStartedAt,
                                    retryPending: effectiveRetryPending,
                                    signedIn: signedIn,
                                    clone: clone,
                                    l10n: l10n)
    }

    /// Held for the Claude region (docs/claude-region-check-contract.md §10–§11): queued with a region
    /// refusal as its error. Its message waits and nothing is working on it.
    var regionHeld: Bool { ClaudeRegion.held(status: sessionStatus, error: sessionError) }

    /// Check again, from the region card (§7): the runner checks at once, and its answer lands in
    /// `Runner.region` like any other check's — so the row is read again every two seconds until its
    /// `checkedAt` reaches the request, for up to 30 seconds. A held session the check lets go is
    /// claimed by the server, which this console hears as any other claim.
    func checkRegionAgain() async {
        guard let runnerID, !regionChecking else { return }
        regionChecking = true
        defer { regionChecking = false }
        let asked: ClaudeRegionCheckRequest
        do {
            asked = try await api.requestRunnerRegionCheck(runnerID)
        } catch {
            statusMessage = "\(ClaudeRegionCopy.checkFailed(l10n)) — \(APIClient.failureReason(error))."
            return
        }
        let askedAt = asked.requestedAt ?? RelativeTime.isoString(from: Date())
        let started = Date()
        while !Task.isCancelled, Date().timeIntervalSince(started) < ClaudeRegion.checkWait {
            await VisibilityGate.app.pause(ClaudeRegion.checkPollInterval)   // not while hidden (§4 R3)
            await refreshRunner()
            if ClaudeRegion.checkAnswered(checkedAt: runnerRegion?.checkedAt, askedAt: askedAt) { return }
        }
    }

    // MARK: - the failure card (docs/mocks/session-failure-cards)

    /// Whether this console draws the failure card for the session's failed run: the run failed and
    /// nobody asked for its end. With the server's class it is the ONE card for that failure (the
    /// golden table's `oneCard`): the run-start card and the transcript's own error line or retry
    /// card for the same failure give way. An older control plane sends no class, so a failure an
    /// earlier card already reads out of the error's text (a never-started run, an engine repair, a
    /// quota, an outage or a sign-in) keeps that card, and any other draws "This run failed".
    var failureCardStands: Bool {
        guard !isDraft, sessionStatus == .failed, (sessionEndReason ?? "").isEmpty else { return false }
        if sessionFailureReason != nil { return true }
        if runStart != nil || queuedDshRepair != nil || queuedAntigravityRepair != nil || state.hasOpenFailureCard { return false }
        return !EngineErrors.isUsageLimitErrorText(sessionError)
            && !EngineErrors.isRetryableApiErrorText(sessionError)
            && !EngineAuth.isAuthErrorText(sessionError)
    }

    /// Whether the agent had done anything since the last message, so the card offers Continue
    /// rather than Try again (web `failureWorkRan`). A window with neither says the engine did.
    var failureWorkRan: Bool {
        // A message lost before its echo is the last one, and nothing ran after it.
        if undeliveredRetryBubble != nil { return false }
        for item in state.items.reversed() {
            switch item {
            case .toolCall, .thinking: return true
            // An engine that reports its failure as its own reply has not answered with it.
            case .assistant(let bubble) where bubble.text != sessionError: return true
            case .user: return false
            default: continue
            }
        }
        return conversationStarted
    }

    /// The account's own DeepSeek key this session's account was refused on, whose page shows the balance;
    /// read when the failure card appears (`loadFailedBalanceKey`).
    private(set) var failedBalanceKeyID: String?

    func loadFailedBalanceKey() async {
        guard SessionFailureCopy.knownClass(sessionFailureReason?.class) == .auth,
              !ProviderEngines.isEngine(outageProvider), let keys = try? await api.personalProviders() else { return }
        failedBalanceKeyID = keys.first { $0.slug == outageProvider && DeepSeekBalance.applies(to: $0) }?.providerID
    }

    /// The input `SessionFailureCopy.card` renders this failure from, on the view's clock — web's
    /// `SessionFailureCard` facts: who and where its sentences name, and whether a retry is armed.
    func failureCardInput(now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> SessionFailureCopy.CardInput {
        let retryAt = armedRetryAt
        let apiKey = !ProviderEngines.isEngine(outageProvider)
        let label = apiKey ? ProviderEngines.configuredRow(outageProvider, configuredProviders)?.label : nil
        var resets: String?
        if SessionFailureCopy.knownClass(sessionFailureReason?.class) == .providerLimit,
           let at = EngineErrors.parseQuotaResetAt(sessionError, now: now) ?? retryAt {
            resets = Self.resetsWhen(at, now: now, l10n: l10n)
        }
        return SessionFailureCopy.CardInput(
            reason: sessionFailureReason,
            error: sessionError?.trimmingCharacters(in: .whitespacesAndNewlines),
            provider: SessionFailureCopy.providerName(outageProvider, label: label, l10n: l10n),
            engine: ProviderEngines.cliName(engine),
            machine: runnerName,
            // The default is the machine's own sign-in, so the machine is its name (web parity).
            account: apiKey ? nil : runnerName,
            retrying: retryAt.map { $0.timeIntervalSince(now) > 0
                ? l10n.spanWords(AutoRetryLogic.countdownText(seconds: $0.timeIntervalSince(now)))
                : l10n.t(OrbitL10n.Sessions.failureRetryingNow) },
            workRan: failureWorkRan,
            limit: SessionFailureCopy.limitName(sessionError, l10n: l10n),
            resets: resets,
            apiKey: apiKey,
            keyBalance: apiKey && failedBalanceKeyID != nil,
            branch: sessionSourceRefusalDetail?.ref)
    }

    /// `at 6:20 PM` today, `on Wed, Aug 6, 1:00 PM` beyond it (web `resetsWhen`).
    static func resetsWhen(_ at: Date, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let isZh = l10n.language == .zhHans
        if Calendar.current.isDate(at, inSameDayAs: now) {
            let formatted = (isZh ? Self.failureClockZh : Self.failureClock).string(from: at)
            return l10n.t(OrbitL10n.Sessions.failureResetsAt, ["time": .text(formatted)])
        }
        let formatted = (isZh ? Self.failureDayAndClockZh : Self.failureDayAndClock).string(from: at)
        return l10n.t(OrbitL10n.Sessions.failureResetsOn, ["time": .text(formatted)])
    }

    private static let failureClock: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "h:mm a"
        return f
    }()

    private static let failureClockZh: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_Hans")
        f.dateStyle = .none
        f.timeStyle = .short
        return f
    }()

    private static let failureDayAndClock: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "EEE, MMM d, h:mm a"
        return f
    }()

    private static let failureDayAndClockZh: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_Hans")
        f.setLocalizedDateFormatFromTemplate("EEEMMMdjm")
        return f
    }()

    /// Whether an unsettled `antigravity-steps-incomplete` notice can offer Continue right now
    /// (web parity: `stepsIncompleteContinue` — idle, sendable/resumable, not a draft).
    var canContinueIncompleteSteps: Bool {
        !isDraft && !turnRunning && availability == .sendNow
    }

    /// The card's Continue: the platform's own sentence in the reader's name, through the same send
    /// as anything typed (`AutoRetryLogic.continueMessage`).
    func continueAfterFailure() async {
        guard !sending, !retryInFlight else { return }
        retryInFlight = true
        defer { retryInFlight = false }
        sendingAutoRetry = true
        defer { sendingAutoRetry = false }
        await send(overrideText: AutoRetryLogic.continueMessage, overrideAttachments: [])
    }

    /// The other engines this session can continue on, offered where its own can't answer.
    var engineSwitchTargets: [EngineSwitchTarget] {
        guard sessionStatus == .failed,
              EngineSwitch.offered(canSwitch: worktree.detail?.canSwitchEngine,
                                   failure: sessionFailureReason?.class,
                                   code: sessionFailureReason?.code) else { return [] }
        return EngineSwitch.targets(current: engine, sources: choiceSources, automaticOn: automaticOffered)
    }

    /// What the confirmation of a switch says: the permission mode and effort only where they change.
    func engineSwitchMessage(_ target: EngineSwitchTarget, l10n: OrbitL10n) -> String {
        let mode = AgentDefaults.isSupported(permissionMode, engine: target.engine)
            ? permissionMode : AgentDefaults.fallbackPermissionMode(target.engine)
        let nextEffort = AgentDefaults.normalizedEffort(
            effort, for: target.engine, provider: target.provider, model: target.model,
            catalog: modelCatalog, configured: configuredProviders)
        return EngineSwitch.message(target, mode: mode == permissionMode ? nil : mode,
                                    effort: nextEffort == effort ? nil : nextEffort, l10n: l10n)
    }

    /// The card's switch to another engine, once confirmed: the message that failed goes out again there,
    /// or the platform's continue when its turn had already done work (web `switchEngine`).
    func switchEngine(_ target: EngineSwitchTarget) async {
        guard !sending, !retryInFlight else { return }
        retryInFlight = true
        sending = true
        defer { sending = false; retryInFlight = false }
        let model = target.model.isEmpty ? nil : target.model
        do {
            if serverNothingToResend || failureWorkRan {
                _ = try await api.resume(sessionID: sessionID, ResumeRequest(
                    clientTurnId: UUID().uuidString, content: AutoRetryLogic.continueMessage, model: model,
                    provider: target.provider, account: target.account,
                    engine: target.engine, switchEngine: true))
            } else {
                _ = try await api.resendRetryMessage(sessionID: sessionID, provider: target.provider,
                                                     account: target.account, model: model,
                                                     engine: target.engine, switchEngine: true)
            }
            statusMessage = ComposerLogic.statusAfterAcceptedSend(statusMessage)
            adoptServerSnapshot(try? await api.session(sessionID))
        } catch {
            statusMessage = TeamAccounts.refusal(error) ?? ComposerLogic.sendFailureMessage(error)
        }
        await refreshRetryState()
    }

    /// The card's Edit message: the failed message back in the composer, where changing it and
    /// sending it is the fix (web `restoreUndelivered`).
    func editFailedMessage() {
        let words = retryMessageText
        guard !words.isEmpty else { return }
        composerText = words
    }

    /// The task check's own turn (a shell turn), whose bubble and output the card's View check
    /// output scrolls to (web `checkOutputTurnId`). Nil when the failure's last message wasn't a
    /// shell turn.
    var failureCheckRowID: String? {
        for item in state.items.reversed() {
            if case .user(let bubble) = item { return bubble.shell ? bubble.id : nil }
        }
        return nil
    }

    /// The POLICY_GATE card's prerequisite: the task whose work the line this run starts from
    /// lacks — the task's own first prerequisite (web `prerequisiteId`). Nil when the run names no
    /// task or the task names none.
    func failurePrerequisiteID() async -> String? {
        guard let taskID else { return nil }
        return try? await api.task(taskID).dependsOn?.first?.dependsOnTask?.id
    }

    /// "Start it again" for a refused run: SR34's recovery, which is a NEW run on the task — a
    /// refused session never re-resolves. The same door the task page's Run press uses, with this
    /// press's own trigger id (the server's idempotency name for one ask).
    func startRefusedRunAgain() async {
        guard let taskID, !startingRun else { return }
        startingRun = true
        defer { startingRun = false }
        do {
            try await api.executeTask(taskID, triggerId: PublicID.newToken())
            showTransientStatus(l10n.t(OrbitL10n.Sessions.consoleMoreStartingRun))
        } catch {
            statusMessage = failed(OrbitL10n.Sessions.consoleMoreStartAgainFailed, error)
        }
    }

    /// Hand the composer a reply about this run, the way every other card's "Chat about this" does.
    func chatAboutRunStart() {
        composerText = "About this run: "
    }

    var canInstallDsh: Bool {
        runnerID != nil && runnerOnline == true && runnerCapabilities?.contains(DshRuntime.runnerCapability) == true
            && !antigravityInstalling && runnerInstall?.inFlight != true
    }

    /// The provider this session itself is on — the credential its runs spend — even while a pick held
    /// for its next resume has replaced `provider` (`pendingResumeFrom`).
    var sessionProvider: String { pendingResumeFrom ?? provider }

    /// The key this session runs on, as the cards about a key its vendor rejected name it (board 8):
    /// `the DeepSeek key “DeepSeek 2”`. The session's own — the credential that failed, never a pick
    /// held for the next turn. Nil when it runs on no key of the account's (a sign-in, a key since
    /// removed).
    var sessionKeyName: String? {
        guard !isDraft, let key = ProviderEngines.configuredRow(sessionProvider, configuredProviders) else { return nil }
        return SessionProviderChoices.keyName(key)
    }

    /// Where a DeepSeek Harness session's key is fixed: the page of the DeepSeek key the session runs on
    /// — whichever of the account's DeepSeek keys that is — in the web app; with no such key, the web's
    /// API keys, where one is connected or turned back on (web `onEditDshKey`). These clients do not edit
    /// keys themselves.
    func dshKeyURL() async -> URL {
        let keys = try? await api.personalProviders()
        if let key = keys?.first(where: { $0.slug == sessionProvider }), let id = key.providerID {
            return api.baseURL.appendingPathComponent("providers/\(id)")
        }
        let page = api.baseURL.appendingPathComponent("machines-and-models")
        var keysSection = URLComponents(url: page, resolvingAgainstBaseURL: false)
        keysSection?.fragment = "keys"
        return keysSection?.url ?? page
    }

    /// The web app's keys, where another provider's key is connected (the new-session hero's way out
    /// when nothing on the machine runs the draft).
    func webProvidersURL() -> URL {
        api.baseURL.appendingPathComponent("providers")
    }

    /// The web app's Connect a provider page, opened from the new-session engine picker's trailing action
    /// row (web's `NewSessionProviderHero` "+ Connect a provider…").
    func webConnectProviderURL() -> URL {
        api.baseURL.appendingPathComponent("settings/providers/new")
    }

    /// A key's own page in the web app, where it is changed or turned back on.
    func webKeyURL(_ providerID: String) -> URL {
        api.baseURL.appendingPathComponent("providers/\(providerID)")
    }

    /// The key this composer is on when it offers no model (docs/mocks/provider-key-no-models): the chip names
    /// no model for it, the note under the composer says so, and nothing is sent on it until one is added.
    /// DeepSeek Harness and Cursor CLI list their own catalogues whatever the key's list says.
    var noModelsKey: ConfiguredProvider? {
        KeyNoModels.shown(engine: engine, provider: provider, configured: configuredProviders)
    }

    /// Add a model →: the key's page in the web app, where its models are — by id where it is one of the
    /// account's own keys (GET /providers carries none), else by its slug.
    func addModelURL(_ key: ConfiguredProvider) async -> URL {
        let keys = try? await api.personalProviders()
        if let id = keys?.first(where: { $0.slug == key.slug })?.providerID { return webKeyURL(id) }
        return api.baseURL.appendingPathComponent("settings/providers/keys/\(key.slug)")
    }

    /// The web page a picker row's `fixEngine` is fixed on — connecting a DeepSeek key for DeepSeek
    /// Harness, or any key for "Pi's own config" that holds none, which these clients don't do themselves — or nil when the fix is that engine's page on the
    /// runner, in the app (`AppModel.openRunnerEngine`), where an engine is signed in and installed.
    func webFixURL(engine: String) -> URL? {
        // "Pi's own config — No API key": connecting any API key Pi runs on (web `PI_CONNECT_KEY_HREF`).
        if engine == SessionProviderChoices.piConnectFix { return api.baseURL.appendingPathComponent("providers/new") }
        guard engine == DshRuntime.connectFix else { return nil }
        return api.baseURL.appendingPathComponent("providers/new/\(DshRuntime.keyPreset)")
    }

    func installDsh() async {
        guard let runnerID, canInstallDsh else { return }
        antigravityInstalling = true
        defer { antigravityInstalling = false }
        do {
            runnerInstall = try await api.installDsh(runnerID)
            showTransientStatus("Installing DeepSeek Harness…")
        } catch { statusMessage = "Couldn't install DeepSeek Harness — \(APIClient.failureReason(error))." }
    }

    var executesAntigravity: Bool { engine == "antigravity" }

    var geminiSwitchChoice: ProviderChoice? {
        providerSwitchChoices.first { choice in
            let configured = configuredProviders.first { $0.slug == choice.slug }
            return choice.kind == .key && choice.slug != provider && choice.unavailable == nil
                && configured?.presetSlug == "gemini" && configured?.runtime == "antigravity"
        }
    }

    func connectGeminiURL() async -> URL {
        let keys = try? await api.personalProviders()
        if let key = keys?.first(where: { $0.presetSlug == "gemini" && $0.runtime == "antigravity" }),
           let id = key.providerID {
            return api.baseURL.appendingPathComponent("providers/\(id)")
        }
        return api.baseURL.appendingPathComponent("providers/new/gemini")
    }

    func installAntigravity() async {
        guard let runnerID, canInstallAntigravity else { return }
        antigravityInstalling = true
        defer { antigravityInstalling = false }
        do {
            runnerInstall = try await api.installAntigravity(runnerID)
            showTransientStatus("Installing Antigravity CLI…")
        } catch { statusMessage = "Couldn't install Antigravity CLI — \(APIClient.failureReason(error))." }
    }

    /// Returning from Providers must make a newly connected key available in this conversation.
    func refreshAntigravityRepairContext() async {
        if let providers = try? await api.providers() { adoptProviders(providers, pools: providerPools) }
        _ = await refreshServerStatus()
        await refreshAntigravityRunner()
    }

    /// Refresh runner, providers, session detail, and relay login state for an open `AuthErrorCardView`.
    func refreshAuthErrorContext() async {
        if let providers = try? await api.providers() { adoptProviders(providers, pools: providerPools) }
        _ = await refreshServerStatus()
        await refreshRetryState()
        await refreshAntigravityRunner()
        if let runnerID {
            runnerLoginState = try? await api.runnerLoginState(runnerID)
            recordSignedOutScopeIfNeeded()
        }
    }

    /// Account slot of the current login engine for `AuthErrorCardView`'s sign-in relay.
    var authRepairAccount: String? {
        guard let login = LoginEngine(rawValue: provider), accountEngine != nil else { return nil }
        return account(for: login.rawValue)
    }

    /// Display label of a non-default account once signed back in, or nil for the default slot.
    var authReadyAccountLabel: String? {
        guard let label = accountLabel, let engine = accountEngine, account(for: engine) != "default" else {
            return nil
        }
        return label
    }

    /// Friendly name of the currently picked provider (for `AuthErrorCardView` after a key switch).
    var currentProviderDisplayName: String {
        SessionProviderChoices.providerName(
            on: engine,
            SessionProviderChoices.current(engine: engine, provider: provider,
                                           in: engineProviders, sources: choiceSources)
        )
    }

    /// Effective timestamp of a sign-in failure (`ts` from the transcript event, else the session's `updatedAt`).
    func authFailureDate(at ts: String?) -> Date? {
        (ts ?? sessionUpdatedAt).flatMap(RelativeTime.parse)
    }

    private func recordSignedOutScopeIfNeeded() {
        guard let runnerID, let login = LoginEngine(rawValue: provider) else { return }
        let slot = EngineAuth.normalizedAccountSlot(authRepairAccount)
        if EngineAuth.probeAuth(engines: runnerEngines, engine: login, account: slot) == "no" {
            sawSignedOutScopes.insert("\(runnerID):\(login.rawValue):\(slot)")
        }
    }

    /// Read-only variant of `isSignInFailureResolved` safe to evaluate inside computed getters read by SwiftUI `body`.
    private func isSignInFailureReady(message: String) -> Bool {
        let login = LoginEngine(rawValue: provider)
        let acct = authRepairAccount
        let slot = EngineAuth.normalizedAccountSlot(acct)
        let probe = login.flatMap { EngineAuth.probeAuth(engines: runnerEngines, engine: $0, account: acct) }
        let flipped: Bool = {
            guard let runnerID, let login else { return false }
            return sawSignedOutScopes.contains("\(runnerID):\(login.rawValue):\(slot)") && probe == "yes"
        }()
        let available = providerSwitchChoices.contains { $0.slug == provider && $0.unavailable == nil }
        let switchedAccount = !isLive && pendingResumeProvider == provider && pendingResumeAccount != nil
        return EngineAuth.isReauthenticated(
            failedProvider: outageProvider,
            currentProvider: provider,
            currentProviderAvailable: available,
            targetAccount: acct,
            signedInHere: false,
            flippedToSignedIn: flipped,
            switchedAccount: switchedAccount,
            probeAuthState: probe,
            failureAt: nil,
            errorMessage: message,
            loginState: runnerLoginState,
            heartbeatAt: runnerLastHeartbeatAt.flatMap(RelativeTime.parse)
        )
    }

    /// Whether an open `AuthErrorCardView` has been satisfied by re-authentication or a credential switch.
    func isSignInFailureResolved(at ts: String?, message: String, signedInHere: Bool) -> Bool {
        let login = LoginEngine(rawValue: provider)
        let acct = authRepairAccount
        let slot = EngineAuth.normalizedAccountSlot(acct)
        let probe = login.flatMap { EngineAuth.probeAuth(engines: runnerEngines, engine: $0, account: acct) }
        if probe == "no", let runnerID, let login {
            sawSignedOutScopes.insert("\(runnerID):\(login.rawValue):\(slot)")
        }
        let flipped: Bool = {
            guard let runnerID, let login else { return false }
            return sawSignedOutScopes.contains("\(runnerID):\(login.rawValue):\(slot)") && probe == "yes"
        }()
        let available = providerSwitchChoices.contains { $0.slug == provider && $0.unavailable == nil }
        let switchedAccount = !isLive && pendingResumeProvider == provider && pendingResumeAccount != nil
        return EngineAuth.isReauthenticated(
            failedProvider: outageProvider,
            currentProvider: provider,
            currentProviderAvailable: available,
            targetAccount: acct,
            signedInHere: signedInHere,
            flippedToSignedIn: flipped,
            switchedAccount: switchedAccount,
            probeAuthState: probe,
            failureAt: authFailureDate(at: ts),
            errorMessage: message,
            loginState: runnerLoginState,
            heartbeatAt: runnerLastHeartbeatAt.flatMap(RelativeTime.parse)
        )
    }

    func refreshAntigravityRunner() async {
        guard let runnerID, let runners = try? await api.runners() else { return }
        if let runner = runners.first(where: { $0.id == runnerID }) { adoptRunnerSnapshot(runner) }
        else { clearRunnerSnapshot() }
    }

    /// Fix with an agent under the transcript's missing-bubblewrap warning
    /// (docs/mocks/codex-sandbox-fix-with-agent): one press starts a session on this machine to install
    /// it, then the runner is read again so the row turns into the fixing line. A refusal (a 409's own
    /// sentence) is the status line, as on the machine page.
    func fixSandbox() async {
        guard let runnerID, !sandboxFixStarting else { return }
        sandboxFixStarting = true
        defer { sandboxFixStarting = false }
        let target = RunnerAgentFixTarget(kind: .sandboxMissing, engine: RunnerAgentFixLogic.SANDBOX_FIX_ENGINE)
        do {
            _ = try await api.fixRunnerAttention(runnerID, kind: .sandboxMissing,
                                                 body: RunnerAgentFixLogic.request(target, latestVersion: nil))
        } catch {
            statusMessage = "\(RunnerPageCopy.agentFixFailed(l10n)) — \(APIClient.failureReason(error))"
        }
        await refreshRunner()
    }
    /// A provider switch made while this session was ENDED. There is nothing to PATCH then, so it
    /// rides along with the resume that revives it — the route Model/Mode/Effort already take.
    /// Nil unless the user picked one here: the session's own provider must never be re-asserted
    /// from a console whose context has not loaded yet.
    private(set) var pendingResumeProvider: String?
    /// The provider the session itself is stored on, kept only while a held pick has replaced
    /// `provider` (`pendingResumeProvider`). What is running and what is coming are two different
    /// facts then, and the model menu's title says both.
    private(set) var pendingResumeFrom: String?
    /// The account of the engine `pendingResumeProvider` moves the session onto, picked under it in the
    /// Provider submenu — sent with that switch on the revive (`ResumeRequest.account`).
    private(set) var pendingResumeAccount: String?
    /// The refusal this console's last send met, as structure rather than as the server's sentence.
    /// Nil for every other failure, which still reads its own words out of `statusMessage`.
    private(set) var runConflict: TaskRunHandoff.Conflict?
    /// The run a message went to when it did not stay here (contract §2.1).
    private(set) var handedOverSessionID: String?
    /// What a provider pick standing in the composer will actually do, and when.
    private(set) var providerSwitchNote: String?
    /// The reader's answer to `TASK_RUN_PROVIDER_SWITCH_CONFIRMATION_REQUIRED`, alive for exactly
    /// the one send it authorises. Never stored beyond it: stopping a run is destructive, so every
    /// stop is its own answer to its own question.
    private var confirmedStopSessionID: String?
    /// Whether the send that met `runConflict` was the auto-retry card's own button. It decides
    /// WHERE the answer is shown, which is the difference between an answer and a notification.
    private var runConflictFromRetry = false
    private var sendingAutoRetry = false
    /// A Retry the reader has already pressed, from the press until what it asked for is out (or its
    /// send failed). Set at the top of `retryLastMessage`, BEFORE the send it routes to: `send` sets
    /// `sending` only after it has re-read the session's status, and a double tap lands inside that
    /// gap — two tests over the same failed message, which is what §2.1 criterion 19 forbids. Both
    /// cards draw their Retry disabled while this is true, beside `sending`.
    private(set) var retryInFlight = false

    /// The refusal the auto-retry card shows instead of its Retry button.
    ///
    /// Only its OWN press: it is that card's offer to re-send that has stopped being true, and a
    /// typed message's refusal belongs next to the composer it was typed in. Never a question
    /// either — a confirmation is about the provider just picked in the composer, and it is
    /// answered there, where the controls that can answer it live. Web parity: `AutoRetryHelp`.
    var autoRetryTakenOver: TaskRunHandoff.Conflict? {
        guard runConflictFromRetry, runConflict?.kind != .confirmSwitch else { return nil }
        return runConflict
    }

    /// The same refusal when the card above is not the one showing it, so it is read once.
    var composerRunConflict: TaskRunHandoff.Conflict? {
        autoRetryTakenOver == nil ? runConflict : nil
    }
    var isDraft: Bool { draftAgent != nil || isDriveDraft }
    /// Draft only: fired with the freshly created session so the caller can open its live console.
    var onSessionCreated: ((Session) -> Void)?
    /// Set while a wiki chat's panel draws this console's composer (board 43): what its messages carry beside the
    /// words, and — on a new chat's draft — the door its first message makes the chat through.
    @ObservationIgnored var wikiChat: WikiChatComposing?
    private(set) var state = TranscriptState()
    /// Bumped once per published `state` snapshot. Views that only need "the transcript changed"
    /// (auto-scroll, sticky-header recompute) observe this O(1) counter instead of an
    /// `onChange(of: state.items)` that Equatable-compares the whole item array every publish.
    private(set) var stateRevision = 0
    /// `state.imageSizes`, published apart from `state` and only when it changes, so the transcript's host can hand
    /// it down (`attachmentImageSizes`) without re-rendering on every streamed delta.
    private(set) var imageSizes: [String: ImageSize] = [:]
    /// Bumped only when a published `state` snapshot changed structurally (not a pure top-level
    /// `text_delta` / `thinking_delta` publish without window trimming), so derived caches that only
    /// inspect user bubbles, tool calls, or queues survive streaming deltas untouched.
    @ObservationIgnored private var structuralStateRevision = 0
    /// Observed structural revision counter so chrome that depends only on user turns, approvals, or
    /// row identities (such as the iOS `.principal` sticky/waiting capsule) does not invalidate on
    /// every streamed `text_delta` / `thinking_delta` publish.
    private(set) var structuralRevision = 0
    /// Published `state` captured at the latest `structuralRevision` (never mutated on pure
    /// `deltaOnly` streaming token publishes) so structural chrome reads it without registering
    /// `@Observable` tracking on `state`.
    @ObservationIgnored private var latestStructuralState = TranscriptState()
    private var structuralState: TranscriptState {
        _ = structuralRevision
        return latestStructuralState
    }
    private struct StructuralSnapshot {
        let revision: Int
        let userBubblesByID: [String: UserBubble]
        let hasMoreOlder: Bool
    }
    @ObservationIgnored private var structuralSnapshotCache: StructuralSnapshot?
    @ObservationIgnored private var pendingDeltaOnlyPublish = false
    /// Indexed server-projected `TimelineMarker`s for the `state` published at `structuralRevision`.
    /// Rebuilt at most once per structural snapshot.
    @ObservationIgnored private var markerIndexCache: (revision: Int, index: TimelineMarkerIndex)?
    var markerIndex: TimelineMarkerIndex {
        let rev = structuralRevision
        if let cached = markerIndexCache, cached.revision == rev { return cached.index }
        let index = TimelineMarkerIndex(structuralState.markers)
        markerIndexCache = (rev, index)
        return index
    }
    /// Local live-tail placements (strictly by `maxSeq`, never timestamp-joined) for timeline
    /// cards minted locally or arriving live at the tail (`!detached`) after the initial page load
    /// and before the next `/events/page` reload. Cleared on page replacement (`applyRecordPage` /
    /// `jumpToLatest`), and always superseded when `state.markers` carries the server marker.
    private var liveTailPlacements: [String: (placement: TimelineMarkerPlacement, at: String?)] = [:]
    /// True once at least one `/events/page` (`tail` or `around=`) has populated the window.
    private var initialPageLoaded = false
    /// Marker id awaiting control-plane hydration after a `?around=<markerId>` jump landed.
    private var pendingMarkerFocusID: String?
    /// Which sign-in cards and account switches the conversation has moved past, read once per
    /// published `state` like the clocks above: every row of the transcript asks.
    @ObservationIgnored private var settlementCache: (revision: Int, settlement: TranscriptSettlement)?
    var settlement: TranscriptSettlement {
        if let cached = settlementCache, cached.revision == stateRevision { return cached.settlement }
        let settlement = TranscriptSettlement(state.items)
        settlementCache = (stateRevision, settlement)
        return settlement
    }
    /// Copy + timestamp footers for each finished turn's last reply, cached per `stateRevision` so
    /// scroll/selection/unrelated-session updates never rescan `state.items`.
    // macOS only, as `TurnFoot` and its one reader in ConsoleView are: iOS draws no turn foot.
    #if os(macOS)
    @ObservationIgnored private var turnFeetCache: (revision: Int, feet: [String: String])?
    var turnFeet: [String: String] {
        if let cached = turnFeetCache, cached.revision == stateRevision { return cached.feet }
        let feet = TurnFoot.feet(state.items, ends: state.turnEnds)
        turnFeetCache = (stateRevision, feet)
        return feet
    }
    #endif
    /// Bumped whenever the LOCAL user sends a message from this console. The transcript observes it
    /// to force a scroll to the live tail on send — even when the user had scrolled up to read
    /// history (the `stateRevision` follow only re-pins while already at the bottom). Web parity:
    /// `onSend` re-pins `atBottom` before the new bubble lands (AgentView.tsx).
    private(set) var localSendTick = 0
    private(set) var connected = false
    /// The follow-up filed by the most recent "stop and send this instead", until the interrupt it
    /// travelled with lands. See `foldQueuedBackIntoComposer`, which must leave that one message
    /// alone: it was filed AFTER the interrupt dropped the queue, so it was never dropped.
    private var interruptFollowUpClientTurnId: String?

    // Reconnect-loop state (see `run()`). `reconnectPolicy` decides wait-vs-stop and ramps the
    // backoff (pure OrbitKit, unit-tested); `kickRequested` is set by `reconnectNow()` — the network
    // monitor / app foregrounding — to cut a stalled read or a backoff wait short; `netWasSatisfied`
    // debounces the path monitor so only a genuine down→up transition kicks.
    private var reconnectPolicy = ReconnectPolicy()
    private var kickRequested = false
    private var netWasSatisfied = true

    // The session's lifecycle + action capabilities per the server (REST). The SSE stream can't
    // redeliver every terminal transition, while resume eligibility also depends on runner context
    // and heartbeat freshness. These snapshots let the composer choose /turns vs /resume — or
    // block both — without relying on status alone. nil capabilities preserve old-server behavior.
    private var serverStatus: RunStatus?
    private var serverReleased: Bool?
    private var serverCapabilities: SessionCapabilities?

    // composer
    var composerText = "" {
        didSet {
            guard composerText != oldValue else { return }
            onDraftChanged?(composerText, pendingAttachments.map(\.mimeType))
        }
    }
    /// Notifies `ConsoleRegistry` whenever unsent text or staged attachments change so the session
    /// list row updates and text drafts persist across launches.
    @ObservationIgnored var onDraftChanged: ((String, [String]) -> Void)?
    /// Picked inline `@` / `#` references keyed by their visible title after the sigil.
    /// Materialised into canonical `[title](orbit-<kind>:<id>)` links on send (web `composerRefs.ts`).
    var composerRefs: [String: ComposerPickedReference] = [:]
    /// Draft only: the project this draft starts the next coordinator for (``AppModel/coordinatorDraftIntent``).
    /// Its Send replaces that project's coordinator instead of creating a session.
    var coordinatorForProjectID: String?
    /// Current caret UTF-16 offset reported by the iOS text view; nil reads the end of `composerText`.
    var composerCaretUTF16: Int? = nil
    /// One-shot caret offset requested after inserting a picked chip; consumed by `GrowingTextEditor`.
    var composerPendingCaretUTF16: Int? = nil
    /// Query-keyed session hits for the `@` popup so a new query never flashes the prior query's rows.
    var mentionSessionHits: [SessionSearchHit] = []
    var mentionSessionHitsQuery: String? = nil
    var mentionLoading = false
    /// Per-session composer prompt history store and shell-style `↑` / `↓` recall cursor.
    @ObservationIgnored var composerHistoryStore = ComposerHistoryStore()
    @ObservationIgnored private var composerHistory = ComposerHistoryNavigator()
    var modelID = AgentDefaults.defaultModelID
    /// Async context refreshes may replace only a pristine seed. This explicit revision catches a
    /// user who picks away and then returns to the same model, which a string comparison misses.
    private var modelSelectionRevision = ModelSelectionRevision()
    /// The floor until `loadContext` adopts the session's real posture — the same value the server
    /// would resolve for a session that stores none, so the pill can't flash a mode nobody chose.
    private(set) var permissionMode = AgentDefaults.defaultPermissionMode
    private(set) var permissionModeUpdating = false
    private var actualPermissionMode: String?
    private var actualPermissionModeAt: String?
    /// The newest mode changes reported by `GET /sessions/:id` (used for the composer's Mode
    /// capsule and merged with server-projected `permission_mode_change` page markers).
    private var permissionModeChanges: [SessionPermissionModeChange] = []
    /// The corrections Claude refused, oldest first: live system events merged with server-projected
    /// `permission_mode_refusal` page markers (`noteModeRefusals`).
    private var permissionModeRefusals: [PermissionModeRefusal] = []
    /// The detail's word on the refusal that still stands, whether or not its event is loaded (a long session pages it out).
    private var detailModeRefusal: SessionPermissionModeCorrectionRefusal?
    private var permissionIntentUpdatedAt: String?

    /// Mode changes across all loaded pages (`state.markers`) merged with the detail's newest.
    private var effectivePermissionModeChanges: [SessionPermissionModeChange] {
        markerIndex.permissionModeChanges(merging: permissionModeChanges)
    }

    /// Mode refusals across all loaded pages (`state.markers`) merged with live stream events.
    private var effectivePermissionModeRefusals: [PermissionModeRefusal] {
        markerIndex.permissionModeRefusals(merging: permissionModeRefusals)
    }

    /// A scheduled task's run (`runSource` SCHEDULE), which Claude Code always runs in Auto.
    private var isScheduleRun = false
    /// When this console last picked the running session's mode, while the pick travels to the engine.
    private var modePickedAt: Date?

    /// What the Mode capsule and the mode-change lines are read from (web `shownModeFacts`).
    var modeFacts: ModeFacts {
        ModeFacts(intent: permissionMode, engine: engine,
                  modelHasAuto: !providerCapabilitiesResolved
                      || AgentDefaults.supportsAuto(modelID, engine: engine, provider: provider,
                                                    configured: configuredProviders, catalog: modelCatalog),
                  modelLabel: AgentDefaults.friendlyName(modelID, engine: engine, provider: provider,
                                                         catalog: modelCatalog, configured: configuredProviders),
                  runsAsRoot: runnerRunsAsRoot == true, scheduled: isScheduleRun)
    }

    /// Whether the session has a recorded mode the capsule reads: a draft or a session not yet claimed shows the mode
    /// it will start in.
    var modeStarted: Bool { !isDraft && actualPermissionMode != nil }

    /// The composer's Mode capsule at `now` (web `modeCapsule`): the mode running, with any gap from the intent.
    func modeCapsule(now: Date = Date()) -> ModeCapsule {
        ModeCapsule(facts: modeFacts, actual: isDraft ? nil : actualPermissionMode,
                    latest: effectivePermissionModeChanges.last,
                    pickedAt: modePickedAt, refusal: standingRefusal, now: now)
    }

    /// Keep every refused correction among `events` (pages and the live stream alike), once each.
    private func noteModeRefusals(_ events: [RunEvent]) {
        let found = events.compactMap(PermissionModeRefusal.init(event:))
        guard !found.isEmpty else { return }
        let known = Set(permissionModeRefusals.map(\.seq))
        let fresh = found.filter { !known.contains($0.seq) }
        guard !fresh.isEmpty else { return }
        permissionModeRefusals = (permissionModeRefusals + fresh).sorted { $0.seq < $1.seq }
    }

    /// The transcript's mode-change lines (web `modeChangeInserts`), placed strictly by server
    /// `TimelineMarker.afterSeq` (with exact event `seq` for live stream refusals and live-tail
    /// placement for mode changes arriving live before the next page fetch).
    var permissionModeCards: [DeliveredDecisionCard] {
        let index = markerIndex
        let changes = effectivePermissionModeChanges
        let refusals = effectivePermissionModeRefusals
        return PermissionModeLine.lines(changes, facts: modeFacts, actual: actualPermissionMode,
                                        refusals: refusals)
            .compactMap { line in
                let kind = DeliveredDecisionCard.Kind.permissionModeLine(line)
                if let seq = line.seq, seq > 0 {
                    return DeliveredDecisionCard(kind: kind,
                                                 placement: .afterSeq(.seq(seq), at: line.at))
                }
                if let marker = index.marker(for: kind) {
                    return DeliveredDecisionCard(kind: kind,
                                                 placement: .afterSeq(marker.afterSeq, at: marker.at))
                }
                if !detached, let live = liveTailPlacements[line.id] {
                    return DeliveredDecisionCard(kind: kind,
                                                 placement: .afterSeq(live.placement, at: live.at ?? line.at))
                }
                return nil
            }
    }

    /// The refusal that is the gap the mode control shows now, if one is.
    private var standingRefusal: PermissionModeRefusal? {
        PermissionModeRefusal.standing(loaded: effectivePermissionModeRefusals, detail: detailModeRefusal,
                                       latest: effectivePermissionModeChanges.last, actual: actualPermissionMode)
    }
    /// True once the user picks a Mode themselves. Only an edited pick is remembered as the account
    /// default (web parity — `modeWasEdited`): the untouched seed is the app floor, and writing that
    /// back would erase what Settings actually asked for.
    private var permissionModeWasEdited = false
    /// The account's synced `defaultPermissionMode` and its write-back, injected by `ConsoleRegistry`
    /// so a console needn't know about `AppModel`. A closure, not a value: the `user` payload primes
    /// asynchronously, so a console built before it lands must still read the current one.
    @ObservationIgnored var accountDefaultPermissionMode: () -> String? = { nil }
    @ObservationIgnored var rememberDefaultPermissionMode: (String) -> Void = { _ in }
    var effort: Effort = .default
    /// Account preferences can arrive after a restored-token launch has already presented the
    /// draft. They may refine the legacy workspace seed only until the user touches the picker;
    /// tracking the edit explicitly also catches re-selecting the value already on screen.
    private var effortSelectionRevision = EffortSelectionRevision()
    /// Whether this session runs in the runtime's fast lane (Claude Code's `/fast`, Codex's
    /// "priority" tier). The composer draws the Speed row only where
    /// `AgentDefaults.fastModeAvailable` says the runtime and model have a lane at all
    /// (web parity — `fastModeUsable`), and the value travels the way effort does: onto a live
    /// session's config, or into the payload of the create/resume that builds the process.
    var fastMode = false
    private(set) var pendingAttachments: [PendingAttachment] = [] {
        didSet {
            guard pendingAttachments != oldValue else { return }
            onDraftChanged?(composerText, pendingAttachments.map(\.mimeType))
        }
    }
    /// The in-flight `attach` uploads, keyed by their chip's local id, so a send that lands while
    /// the bytes are still going up can wait for them instead of leaving them behind. Each upload
    /// clears its own entry when it resolves.
    private var uploadTasks: [String: Task<Void, Never>] = [:]
    /// Full-resolution images held only while their upload is in flight, so clicking a staged chip
    /// immediately opens the full-size image instead of the 96px thumbnail. Cleared once the upload
    /// resolves (when `attachments.seed` takes over) or the chip is removed.
    @ObservationIgnored private var stagedUploadingImages: [String: PlatformImage] = [:]
    /// True while a send is holding for the staged attachments to finish uploading (see `send`).
    /// Keeps the composer's contents put and the send button spinning until the ids land.
    private(set) var waitingForUploads = false
    private(set) var sending = false
    /// A new session's first message while it waits for its session: drawn on the new-session page as the
    /// same `Sending…` bubble, and `Not sent` once refused or unanswered for 20 s (web `draftPending`;
    /// docs/mocks/composer-sending-bubble, boards 03 and 04). Nil for a `!cmd` first message and a wiki chat's.
    private(set) var draftPending: DraftPending?
    struct DraftPending {
        /// Minted at the press, and sent again by Retry: the server answers a repeat with the first's session.
        let clientRequestId: String
        var request: CreateSessionRequest
        /// What was in the box, for Put back, and the words the bubble shows.
        let draft: String
        let text: String
        let attachments: [TurnAttachment]
        let staged: [PendingAttachment]
        var reason: String?
    }
    /// The waiting message as the transcript's own bubble, so it reads and dims as any `Sending…` one.
    var draftPendingBubble: UserBubble? {
        guard let p = draftPending else { return nil }
        var bubble = UserBubble(id: "draft-pending", text: p.text, attachments: p.attachments,
                                clientTurnId: p.clientRequestId, pending: true)
        bubble.notSentReason = p.reason
        bubble.awaitingModel = orbitHeld
        return bubble
    }

    // MARK: Orbit's own model on a first message (docs/orbit-models-design.md §3)

    /// What the server last said of Orbit's models for this draft. Nil until it is read, and on a server without them.
    private(set) var orbitModels: OrbitModelsEligibility?
    /// The first message waits in `draftPending` for the person to choose a model.
    private(set) var orbitHeld = false
    /// Start free is on its way, and what it was refused with.
    private(set) var orbitStarting = false
    private(set) var orbitStartError: String?
    /// The card shows the ways to connect a model of one's own.
    var orbitConnecting = false
    /// The draft stands on Orbit's models because nobody picked anything.
    private var draftOnOrbit = false
    /// `configuredProviders` holds Orbit's row from the offer, which GET /providers does not list yet.
    private var orbitRowAdded = false

    /// Orbit's models as what this draft starts on: none once another provider is picked for it, except under a message
    /// already held for them. A new coordinator is not held for a card, so it has them only once they are accepted.
    var orbitStart: OrbitModelsStart? {
        guard isDraft, !isDriveDraft, let start = orbitModels?.start,
              orbitHeld || draftPick == nil || draftPick?.provider == start.row.slug,
              coordinatorForProjectID == nil || start.accepted else { return nil }
        return start
    }
    /// The same while the free credit is still to be accepted: a first message waits under the card.
    var orbitOffer: OrbitModelsStart? { orbitStart.flatMap { $0.accepted ? nil : $0 } }

    /// Read the offer again (web's `freeModelTrialQuery`) and act on it: the draft lands on Orbit's model or leaves it,
    /// and a held message goes once there is nothing left to ask. A failed read changes nothing.
    func refreshOrbitOffer() async {
        guard isDraft, !isDriveDraft, let agent = draftAgent, let runnerID,
              let answer = try? await api.freeModelTrial(runnerID: runnerID, workspaceID: agent.id),
              isDraft, self.runnerID == runnerID, draftAgent?.id == agent.id else { return }
        let offered = orbitStart != nil
        orbitModels = answer.orbitModels
        // A model of the person's own was connected while the offer stood: read it, so the draft can land on it.
        if orbitHeld || offered, orbitStart == nil {
            await refreshRunner()
            if let providers = try? await api.providers() { adoptProviders(providers, pools: providerPools) }
        }
        adoptOrbitRow()
        settleDraftDefault()
        if orbitHeld, orbitOffer == nil { await releaseHeldMessage(orbit: orbitStart) }
    }

    /// Start free: accept the free credit, then send the held message. Refused, the message stays held.
    func startOnOrbitModel() async {
        guard orbitHeld, !orbitStarting else { return }
        orbitStarting = true
        orbitStartError = nil
        defer { orbitStarting = false }
        // A model of their own connected since the last read: the message goes on that, and nothing is accepted.
        await refreshOrbitOffer()
        guard orbitHeld else { return }
        do { try await api.acceptOrbitModelsCredit() } catch {
            orbitStartError = APIClient.failureReason(error)
            return
        }
        orbitModels?.accepted = true
        await releaseHeldMessage(orbit: orbitStart)
    }

    /// A sign-in from the card worked: the held message goes on that engine.
    func sendHeldMessage(on engine: LoginEngine) async {
        guard orbitHeld else { return }
        pickDraft(engine: engine.rawValue, provider: engine.rawValue)
        await releaseHeldMessage(orbit: nil)
    }

    /// Send the held message on Orbit's model, or on what the draft stands on now. Once: whichever of the press, a
    /// sign-in and a fresh read comes first ends the hold.
    private func releaseHeldMessage(orbit: OrbitModelsStart?) async {
        guard orbitHeld, let agent = draftAgent, let held = draftPending?.request else { return }
        orbitHeld = false
        orbitConnecting = false
        draftPending?.request = draftRequest(
            agent, prompt: held.prompt, shell: false, attachmentIds: held.attachmentIds ?? [],
            skipTranslation: held.skipTranslation == true, optimizedTranslation: held.optimizedTranslation,
            clientRequestId: held.clientRequestId, orbit: orbit)
        await deliverDraftPending()
    }

    /// List Orbit's models among the providers while they are offered: GET /providers does so only once accepted.
    private func adoptOrbitRow() {
        if orbitRowAdded { configuredProviders.removeAll { $0.slug == OrbitModels.provider } }
        orbitRowAdded = false
        guard isDraft, !isDriveDraft, let row = orbitModels?.start?.row,
              !configuredProviders.contains(where: { $0.slug == row.slug }) else { return }
        configuredProviders.append(row)
        orbitRowAdded = true
    }
    /// One message this console sent that the server has not taken, as Retry sends it again and Put
    /// back returns it: what a restart keeps (`saved`, in `unsentStore`), and what only this launch
    /// knows — the request's other fields and the composer chips it took — which one reloaded after a
    /// restart goes without (docs/mocks/composer-sending-bubble, board 04-native-parity).
    private struct UnsentRecord {
        var saved: UnsentSend
        var queueForNextTurn = false
        var wikiContext: WikiChatContext? = nil
        var driveContext: DriveChatContext? = nil
        /// A Scheduled page chat's view, sent again with a Retry as it went the first time.
        var scheduleContext: SchedulePageChatContext? = nil
        var skipTranslation = false
        var optimizedTranslation: String? = nil
        var fromComposer = false
        /// The send took the composer's chips (`staged`), which Put back and a refusal's card return.
        var takesChips = false
        var staged: [PendingAttachment] = []
        var onAccepted: (@MainActor () -> Void)? = nil
    }
    /// The messages sent from here that are `Sending…` or `Not sent`, oldest first.
    private var unsent: [UnsentRecord] = []
    private let unsentStore: UnsentSendStoring
    /// How long a send waits for its answer before its request is ended and its bubble reads
    /// `Not sent` (web `SEND_ANSWER_TIMEOUT_MS`).
    var sendAnswerTimeout: TimeInterval = UserBubble.answerTimeout
    /// A "Start it again" on a refused run is in flight: one press, one new run.
    private(set) var startingRun = false
    /// True from the moment the user sends a message until the agent's first output for that turn
    /// lands (or the send fails). Bridges the window where the POST has returned but the live
    /// `RUNNING` status hasn't arrived yet, so the tail "working" indicator doesn't blink off in
    /// between — see `showWorkingIndicator` / `clearAwaitingReplyIfSatisfied`.
    private(set) var awaitingReply = false
    /// Set while replying to a pending question via "Chat about this" (see send()).
    private(set) var replyContext: QuestionReply?

    // Owning agent's name + the runner's provider quota, shown in the composer footer;
    // loaded once when the console opens.
    private(set) var agentName: String?
    /// The machine this session runs on. A sign-in failure is fixed on that runner specifically, so
    /// the transcript's sign-in card needs its id to drive the relay (and its name to say whose
    /// credentials expired). Loaded with the footer context.
    private(set) var runnerID: String?
    private(set) var runnerName: String?
    /// The runner's sessions at work and its limit: what Run now's line counts beside a full run or
    /// batch (`QueuedCapacity.runNowNote`).
    private(set) var runnerActiveSessions: Int?
    private(set) var runnerMaxConcurrent: Int?
    /// Where that machine's Claude connection last came out (`Runner.region`, with the effective
    /// verdict): the place the region card names, and what gates Anthropic credentials in the Provider
    /// menu. Nil for a runner that does not check, which is never gated.
    private(set) var runnerRegion: RunnerRegionView?
    /// Check again is on its way (`checkRegionAgain`).
    private(set) var regionChecking = false
    /// The workspace this session made, as its detail read it (`createdWorkspaceLine`).
    private var madeWorkspace: SessionAgentRef?
    /// When that detail was read: a clone frame heard before it is older news than its cloneState.
    private(set) var madeWorkspaceReadAt: Date?
    var madeWorkspaceID: String? { madeWorkspace?.id }
    /// The workspace the session runs in, as its detail read it, when that is a GitHub clone: what the waiting card
    /// of a session held by the clone names (`QueuedClone.card`). Any session of the workspace, not only the one that
    /// made it.
    private(set) var cloneWorkspace: SessionAgentRef?
    private(set) var cloneWorkspaceReadAt: Date?
    var cloneWorkspaceID: String? { cloneWorkspace?.id ?? agentID }
    /// The line this conversation opens with, when it made its workspace (board rule 8).
    var createdWorkspaceLine: CreatedWorkspaceLine? {
        guard let madeWorkspace, let name = madeWorkspace.name, let runnerName else { return nil }
        return CreatedWorkspaceLine(workspaceID: madeWorkspace.id, name: name, machine: runnerName,
                                    path: madeWorkspace.workDir, live: madeWorkspace.deletedAt == nil,
                                    repository: WorkspaceClone.repositoryOf(madeWorkspace.repoUrl),
                                    cloneState: madeWorkspace.cloneState, cloneError: madeWorkspace.cloneError)
    }

    /// Read the detail again for the workspace this conversation made: its clone moved, or was retried.
    func refreshMadeWorkspace() async {
        if owedWhileHidden("made-workspace", { await $0.refreshMadeWorkspace() }) { return }
        await refreshServerStatus()
    }

    /// Rename, from that line. Trimmed; an empty or unchanged name is no edit, and a refusal says so.
    func renameCreatedWorkspace(_ name: String) async {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let madeWorkspace, !name.isEmpty, name != madeWorkspace.name else { return }
        do {
            _ = try await api.updateAgent(madeWorkspace.id, UpdateAgentRequest(name: name))
            self.madeWorkspace?.name = name
            agentName = name
        } catch {
            onToast(ToastRequest(message: MachineSetupCopy.createdRenameFailed(l10n),
                                 detail: APIClient.failureReason(error), tone: .error))
        }
    }
    /// Heartbeat admission facts used by the iOS Codex reset-credit card. Nil means an older server
    /// or an unavailable runner read, so the destructive action stays unavailable.
    private(set) var runnerOnline: Bool?
    private(set) var runnerHeartbeatLeaseOwner: String?
    private(set) var runnerHeartbeatDraining: Bool?
    /// What the runner's own engine logins report, verbatim. Kept whole rather than resolved on
    /// arrival so the gauge follows a provider switch made after the fetch — see `planUsage`.
    private(set) var runnerPlanUsage: PlanUsage?
    /// The quota for the credential *this* session spends: a key's own, or the runner login's for an
    /// engine's own sign-in (web parity — see `AgentDefaults.planUsage`). On an
    /// account pool that is the quota of the account it runs on (`poolAccount`), never the pool's —
    /// and none at all while no account can be named.
    var planUsage: PlanUsageSnapshot? {
        if currentPool != nil { return poolAccount?.member.planUsage }
        // A built-in Codex, Claude, Antigravity or Kimi session spends one of the runner's accounts — the
        // one it runs on. Antigravity's Default too: its quota is never in the runner's own report, only
        // with its engine's health (`engineUsage`), and a Default on the machine's Gemini key has none.
        if let engine = accountEngine, engine == "antigravity" || account(for: engine) != CodexAccounts.defaultID {
            return CodexAccounts.snapshot(engineUsage(engine), account: account(for: engine))
        }
        return AgentDefaults.planUsage(engine: engine, provider: provider, runner: runnerPlanUsage,
                                       configured: configuredProviders)
    }

    /// The reset block is offered only for the runner's built-in Codex Default account. A custom
    /// key, CODEX_HOME, or another account would spend a different credential, so showing this card
    /// there would make a valid-looking confirmation that the API must refuse.
    var codexResetBlock: PlanUsageRateLimitReset? {
        guard provider == "codex", codexAccount == CodexAccounts.defaultID else { return nil }
        return planUsage?.rateLimitReset
    }

    /// Whether the usage sheet should reserve room for the reset card. Unsupported/auth-unknown
    /// answers and zero credits stay hidden; CREDITS_UNAVAILABLE remains visible with a reason.
    var codexResetCardVisible: Bool {
        guard let block = codexResetBlock,
              Self.isCodexResetBlockValid(block),
              let fingerprint = block.accountFingerprint,
              Self.isCodexResetFingerprint(fingerprint),
              block.rateLimitResetCredits?.availableCount != 0 else { return false }
        return block.support == "SUPPORTED" || block.support == "CREDITS_UNAVAILABLE"
    }

    var codexResetAvailableCount: Int? { codexResetBlock?.rateLimitResetCredits?.availableCount }

    /// The earliest expiry among listed, currently available credits. A nil result means the
    /// provider did not send details or none of the listed credits has an expiry.
    var codexResetNextExpiry: String? {
        guard let credits = codexResetBlock?.rateLimitResetCredits?.credits else { return nil }
        return credits
            .filter { $0.status == "available" && $0.expiresAt != nil }
            .compactMap(\.expiresAt)
            .sorted()
            .first
    }

    /// The web contract admits a snapshot for fifteen minutes, with five minutes of future-clock
    /// tolerance. Keep the same fence on-device so a stale card cannot submit a reset blindly.
    func codexResetFresh(_ now: Date = Date()) -> Bool {
        guard let fetchedAt = codexResetBlock.flatMap({ Self.codexResetDate($0.fetchedAt) }) else { return false }
        let age = now.timeIntervalSince(fetchedAt)
        return age >= -5 * 60 && age <= 15 * 60
    }

    func codexResetFreshnessText(_ now: Date = Date()) -> String? {
        guard let block = codexResetBlock, let fetchedAt = Self.codexResetDate(block.fetchedAt) else { return nil }
        if fetchedAt.timeIntervalSince(now) > 5 * 60 { return l10n.t(OrbitL10n.Sessions.composerResetUpdatedAhead) }
        let minutes = max(0, Int(now.timeIntervalSince(fetchedAt) / 60))
        let ago = minutes < 1 ? l10n.t(OrbitL10n.Sessions.ownerRequestJustNow)
            : minutes < 60 ? l10n.t(OrbitL10n.Settings.deepseekAgoMin, ["count": .number(minutes)])
            : l10n.t(OrbitL10n.Settings.deepseekAgoHour, ["count": .number(minutes / 60)])
        let updated = l10n.t(OrbitL10n.Settings.deepseekUpdatedAgo, ["ago": .text(ago)])
        return codexResetFresh(now) ? updated
            : l10n.t(OrbitL10n.Sessions.composerResetOutOfDate, ["updated": .text(updated)])
    }

    /// The exact admission reason is exposed to the sheet so a disabled button explains itself.
    var codexResetEligibilityReason: String? {
        guard let block = codexResetBlock else { return nil }
        if codexResetAccountOverride {
            return l10n.t(OrbitL10n.Sessions.composerResetNotOwnSignIn)
        }
        if codexResetOperation?.isActive == true || codexResetOperations?.active?.isActive == true {
            return l10n.t(OrbitL10n.Sessions.composerResetInProgress)
        }
        if runnerOnline != true { return l10n.t(OrbitL10n.Sessions.composerResetRunnerOffline) }
        if !(runnerCapabilities ?? []).contains(where: {
            $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "codex-rate-limit-reset-v1"
        }) { return l10n.t(OrbitL10n.Sessions.composerResetUpdateRunner) }
        if !Self.isCodexResetUUID(runnerHeartbeatLeaseOwner) { return l10n.t(OrbitL10n.Sessions.composerResetNotCheckedIn) }
        if runnerHeartbeatDraining == true { return l10n.t(OrbitL10n.Sessions.composerResetRestarting) }
        guard block.support == "SUPPORTED" || block.support == "CREDITS_UNAVAILABLE" else {
            return l10n.t(OrbitL10n.Sessions.composerResetUnsupported)
        }
        guard let fingerprint = block.accountFingerprint, !fingerprint.isEmpty else {
            return l10n.t(OrbitL10n.Sessions.composerResetUnidentified)
        }
        if !codexResetFresh() { return l10n.t(OrbitL10n.Sessions.composerResetStale) }
        if let latest = codexResetOperations?.latest,
           latest.accountFingerprint == fingerprint,
           let completedAt = latest.completedAt,
           (latest.consumeState == "UNRESOLVED"
               || (latest.consumeState == "CONFIRMED" && latest.refreshState == "FAILED")) {
            guard let completed = Self.codexResetDate(completedAt),
                  let fetched = Self.codexResetDate(block.fetchedAt),
                  fetched > completed else {
                return l10n.t(OrbitL10n.Sessions.composerResetNotRefreshed)
            }
        }
        guard block.support == "SUPPORTED", let credits = block.rateLimitResetCredits else {
            return l10n.t(OrbitL10n.Sessions.composerResetNotReporting)
        }
        if credits.availableCount <= 0 { return l10n.t(OrbitL10n.Sessions.composerResetNone) }
        return nil
    }

    var codexResetEligible: Bool {
        codexResetCardVisible && codexResetEligibilityReason == nil
    }

    private var codexResetAccountOverride: Bool {
        guard provider == "codex", codexAccount == CodexAccounts.defaultID else { return true }
        // The API judges the workspace that supplied the confirmation, not the session's
        // already-resolved account. A session can still be pinned to Default after its workspace
        // was changed to another account; looking at `sessionCodexAccount` first would incorrectly
        // leave the destructive action enabled in that case.
        let pickedAccount = isDraft
            ? (draftCodexAccount ?? draftAgent?.codexAccount)
            : workspaceCodexAccount
        if let pickedAccount = pickedAccount?.trimmingCharacters(in: .whitespacesAndNewlines),
           !pickedAccount.isEmpty, pickedAccount != CodexAccounts.defaultID { return true }
        let env = workspaceEnv ?? draftAgent?.env ?? [:]
        return env.contains { key, value in
            let deciding = key == "CODEX_HOME" || key == "CODEX_API_KEY" || key.hasPrefix("OPENAI_")
            return deciding && !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    private static func codexResetDate(_ value: String) -> Date? {
        RelativeTime.parse(value)
    }

    private static func isCodexResetFingerprint(_ value: String) -> Bool {
        value.count == 37 && value.hasPrefix("cxa1_")
            && value.dropFirst(5).allSatisfy { "0123456789abcdef".contains($0) }
    }

    private static func isCodexResetUUID(_ value: String?) -> Bool {
        guard let value, value.count == 36 else { return false }
        let chars = Array(value)
        for index in chars.indices {
            if [8, 13, 18, 23].contains(index) {
                if chars[index] != "-" { return false }
            } else if !"0123456789abcdef".contains(chars[index]) {
                return false
            }
        }
        return "12345678".contains(chars[14]) && "89ab".contains(chars[19])
    }

    /// Reject a block from a newer/malformed wire contract instead of presenting an action the
    /// server will refuse. The API validates the same invariants before storing runner telemetry.
    private static func isCodexResetBlockValid(_ block: PlanUsageRateLimitReset) -> Bool {
        let identified = block.support == "SUPPORTED" || block.support == "CREDITS_UNAVAILABLE"
        guard block.protocolVersion == 1,
              ["SUPPORTED", "CREDITS_UNAVAILABLE", "PROVIDER_UNSUPPORTED",
               "UNSUPPORTED_AUTH", "ACCOUNT_UNIDENTIFIED"].contains(block.support),
              identified == (block.accountFingerprint != nil),
              block.accountFingerprint.map(isCodexResetFingerprint) ?? !identified,
              (block.support == "SUPPORTED") == (block.rateLimitResetCredits != nil),
              codexResetDate(block.fetchedAt) != nil,
              isCodexResetUUID(block.generation),
              block.sequence >= 1 else { return false }
        guard let credits = block.rateLimitResetCredits else { return true }
        return credits.availableCount >= 0 && (credits.credits?.count ?? 0) <= 100
    }

    private func codexResetRefusalReason(_ code: String?) -> String? {
        switch code {
        case "REQUEST_ID_REUSED": return l10n.t(OrbitL10n.Sessions.composerResetUnmatched)
        case "ACCOUNT_OVERRIDE": return l10n.t(OrbitL10n.Sessions.composerResetNotOwnSignIn)
        case "OPERATION_IN_FLIGHT": return l10n.t(OrbitL10n.Sessions.composerResetInProgress)
        case "RUNNER_OFFLINE": return l10n.t(OrbitL10n.Sessions.composerResetRunnerOffline)
        case "CAPABILITY_MISSING": return l10n.t(OrbitL10n.Sessions.composerResetUpdateRunner)
        case "NO_ACTIVE_LEASE": return l10n.t(OrbitL10n.Sessions.composerResetNotCheckedIn)
        case "RUNNER_DRAINING": return l10n.t(OrbitL10n.Sessions.composerResetRestarting)
        case "SNAPSHOT_MISSING": return l10n.t(OrbitL10n.Sessions.composerResetNotReported)
        case "UNSUPPORTED_AUTH": return l10n.t(OrbitL10n.Sessions.composerResetNeedsSignIn)
        case "PROVIDER_UNSUPPORTED": return l10n.t(OrbitL10n.Sessions.composerResetCliUnsupported)
        case "ACCOUNT_UNIDENTIFIED": return l10n.t(OrbitL10n.Sessions.composerResetWhichAccount)
        case "ACCOUNT_MISMATCH": return l10n.t(OrbitL10n.Sessions.composerResetAccountChanged)
        case "SNAPSHOT_STALE": return l10n.t(OrbitL10n.Sessions.composerResetStale)
        case "CREDITS_UNAVAILABLE": return l10n.t(OrbitL10n.Sessions.composerResetNotReporting)
        case "NO_CREDIT_AVAILABLE": return l10n.t(OrbitL10n.Sessions.composerResetNone)
        default: return nil
        }
    }
    /// The engine whose account this draft or session names: Codex, Claude, Antigravity or Kimi on its
    /// own sign-in on the runner — never a key or an account pool: accounts are the sign-in's alone.
    /// Nil for everything else.
    var accountEngine: String? {
        !teamSharedMachine && currentPool == nil && provider == engine && RunnerPageFormat.keepsAccounts(provider) ? provider : nil
    }
    /// The runner's accounts of `engine`, as its heartbeat reports them.
    func engineAccounts(_ engine: String) -> [RunnerEngineAccount] {
        runnerEngines?.first { $0.engine == engine }?.accounts ?? []
    }
    /// Whether the runner's owner removed `engine`'s Default from Orbit, which its accounts then leave
    /// out (`RunnerEngineHealth.removedDefault`): Automatic picks among the ones that remain, a workspace
    /// set to Default is on Automatic, and nothing falls back on Default (`CodexAccounts`'s
    /// `defaultRemoved`).
    private func defaultRemoved(_ engine: String) -> Bool {
        runnerEngines?.first { $0.engine == engine }?.removedDefault != nil
    }
    /// The snapshot the runner's accounts of `engine` read their quota from (`CodexAccounts.usage`):
    /// Antigravity's travels with its engine health rather than in the runner's plan usage.
    private func engineUsage(_ engine: String) -> PlanUsageSnapshot? {
        CodexAccounts.usage(engine, planUsage: runnerPlanUsage, engines: runnerEngines)
    }
    /// The runner's Codex accounts, as its heartbeat reports them.
    var codexAccounts: [RunnerEngineAccount] { engineAccounts("codex") }
    /// Automatic is on offer for `engine` (`CodexAccounts.automaticOffered`): the workspace picked
    /// none of its accounts, its env selects no other config directory and no key of its own, and the
    /// runner has more than one to choose between — a draft's workspace, or a session's.
    func automaticOffered(_ engine: String) -> Bool {
        if isDraft {
            return CodexAccounts.automaticOffered(engine: engine, agent: draftAgent, accounts: engineAccounts(engine),
                                                  defaultRemoved: defaultRemoved(engine))
        }
        return CodexAccounts.automaticOffered(engine: engine, pick: workspaceAccount(engine),
                                              env: workspaceEnv, accounts: engineAccounts(engine),
                                              defaultRemoved: defaultRemoved(engine))
    }
    /// The account picked for this draft under `engine`, if any.
    func draftAccount(_ engine: String) -> String? {
        switch engine {
        case "claude": return draftClaudeAccount
        case "antigravity": return draftAntigravityAccount
        case "kimi": return draftKimiAccount
        case CursorRuntime.engine: return draftCursorAccount
        default: return draftCodexAccount
        }
    }
    /// This session's own account of `engine`, from its detail.
    private func sessionAccount(_ engine: String) -> String? {
        switch engine {
        case "claude": return sessionClaudeAccount
        case "antigravity": return sessionAntigravityAccount
        case "kimi": return sessionKimiAccount
        case CursorRuntime.engine: return sessionCursorAccount
        default: return sessionCodexAccount
        }
    }
    /// Whether that account was picked for it by hand, which keeps it there.
    private func sessionAccountPinned(_ engine: String) -> Bool {
        switch engine {
        case "claude": return sessionClaudeAccountPinned
        case "antigravity": return sessionAntigravityAccountPinned
        case "kimi": return sessionKimiAccountPinned
        case CursorRuntime.engine: return sessionCursorAccountPinned
        default: return sessionCodexAccountPinned
        }
    }
    /// The session's workspace's account of `engine`, from the session's detail.
    private func workspaceAccount(_ engine: String) -> String? {
        switch engine {
        case "claude": return workspaceClaudeAccount
        case "antigravity": return workspaceAntigravityAccount
        case "kimi": return workspaceKimiAccount
        case CursorRuntime.engine: return workspaceCursorAccount
        default: return workspaceCodexAccount
        }
    }
    /// This draft starts `engine` on Automatic: it is on offer and no account is picked.
    func draftAutomatic(_ engine: String) -> Bool { isDraft && automaticOffered(engine) && draftAccount(engine) == nil }
    /// This session is on Automatic: nobody picked its account by hand, and its workspace leaves the
    /// account to Orbit — so it moves to an account with room when the one it is on hits its limit. An
    /// ended session's held switch onto the engine says so itself.
    var sessionAutomatic: Bool {
        guard let engine = accountEngine else { return false }
        // A draft is on it as it will start: Automatic on offer and no account picked.
        if isDraft { return draftAutomatic(engine) }
        if pendingResumeProvider == engine && !isLive {
            return automaticOffered(engine)
                && (pendingResumeAccount == nil || pendingResumeAccount == CodexAccounts.automaticID)
        }
        return automaticOffered(engine) && !sessionAccountPinned(engine)
    }
    /// Where an ended session's held switch onto `engine` resumes, as the server decides it
    /// (accountOnProviderSwitch): the account it names; else, unless the session is pinned there,
    /// Automatic's pick; else where it already was.
    private func pendingEngineAccount(_ engine: String) -> String? {
        if let named = pendingResumeAccount, named != CodexAccounts.automaticID { return named }
        let own = sessionAccount(engine)
        let pinned = sessionAccountPinned(engine)
        if pinned && pendingResumeAccount == nil { return own }
        if automaticOffered(engine) {
            return CodexAccounts.toStartOn(engineAccounts(engine), usage: engineUsage(engine),
                                           defaultRemoved: defaultRemoved(engine), model: modelID)
        }
        return own ?? workspaceAccount(engine)
    }
    /// The `engine` account this draft or session runs on, as far as its runner reports it: a draft's
    /// pick, else its workspace's, else the one Automatic would choose now; a session's own, else its
    /// workspace's. Default when the runner lists no such account, as dispatch resolves it — or, while
    /// Default is removed from Orbit, Automatic's pick among the accounts that remain.
    func account(for engine: String) -> String {
        let wanted: String?
        if isDraft {
            wanted = draftAccount(engine) ?? CodexAccounts.workspaceAccount(engine, of: draftAgent)
                ?? (draftAutomatic(engine)
                    ? CodexAccounts.toStartOn(engineAccounts(engine), usage: engineUsage(engine),
                                              defaultRemoved: defaultRemoved(engine), model: modelID)
                    : nil)
        } else if pendingResumeProvider == engine && !isLive {
            // Only while it is held: once the revive lands the session is live and says itself.
            wanted = pendingEngineAccount(engine)
        } else {
            wanted = sessionAccount(engine) ?? workspaceAccount(engine)
        }
        return CodexAccounts.onRunner(wanted, accounts: engineAccounts(engine), engine: engine,
                                      env: isDraft ? draftAgent?.env : workspaceEnv, usage: engineUsage(engine),
                                      defaultRemoved: defaultRemoved(engine), model: modelID)
    }
    /// The Codex account this draft or session runs on (`account(for:)`).
    var codexAccount: String { account(for: "codex") }
    /// Which of the runner's accounts this session spends, named in the quota gauge's detail. Nil
    /// unless it is on a built-in engine that keeps accounts (`accountEngine`) and the runner has several.
    var accountLabel: String? {
        guard let engine = accountEngine, engineAccounts(engine).count >= 2 else { return nil }
        return CodexAccounts.label(account(for: engine), accounts: engineAccounts(engine), l10n: l10n)
    }
    /// The same name for a session on a pool (`poolAccount`): the account its last claim recorded,
    /// under the same rule — said only when the pool holds more than one to tell apart. Nil for a
    /// session on no pool, one on a single-account pool, and one whose pool names no member.
    ///
    /// The footer has room for this name beside the gauge on a Mac, and the pool's own name is the
    /// model control's provider row; this is what carries it into the gauge's detail as well, which is
    /// the only place a phone's Plan usage sheet has room for it.
    var poolAccountLabel: String? {
        guard let pool = currentPool, let account = poolAccount else { return nil }
        let accounts = CodexLoginPool.isLoginPool(pool)
            ? CodexLoginPool.logins(pool).count
            : pool.members.count
        return accounts > 1 ? account.member.label : nil
    }
    /// The line under that name: on a draft nothing picked an account for, how it came to that one;
    /// on a session on Automatic whose runner can move it, that it moves.
    var accountNote: String? {
        guard accountLabel != nil, let engine = accountEngine else { return nil }
        if isDraft { return draftAutomatic(engine) ? l10n.t(OrbitL10n.Sessions.composerAccountAutomaticStart) : nil }
        return sessionAutomatic && accountRowsOffered
            ? l10n.t(OrbitL10n.Sessions.composerAccountAutomaticMove) : nil
    }
    /// Whether the model menu's Provider submenu lists the runner's accounts of this session's engine
    /// to move between (web parity): two or more of them — for a session, on a runner that carries a
    /// conversation from one to another (`CodexAccounts.moveCapability`); a draft has no conversation
    /// to carry, so it starts on any.
    var accountRowsOffered: Bool {
        guard let engine = accountEngine, engineAccounts(engine).count >= 2,
              !accountsRegionBlocked(engine) else { return false }
        return accountsMove(engine)
    }
    /// No session starts on any Claude account of a machine blocked for the Claude region, so none is
    /// offered under its sign-in (web parity: `engineProviders` lists no accounts there).
    private func accountsRegionBlocked(_ engine: String) -> Bool {
        engine == ClaudeRegion.engine && ClaudeRegion.blocked(runnerRegion)
    }
    /// Whether a session here can move between `engine`'s accounts — a draft has no conversation to
    /// carry, so it starts on any. Cursor CLI's are listed on every runner: one that has not talked moves
    /// anywhere, and one that has is listed greyed with why (`cursorMoveBlocked`, P6b, D5).
    private func accountsMove(_ engine: String) -> Bool {
        isDraft || engine == CursorRuntime.engine
            || (runnerCapabilities?.contains(CodexAccounts.moveCapability(engine)) ?? false)
    }
    /// A Cursor CLI session that has talked, on a runner that can't carry its conversation to another
    /// account or key (`cursor-account-move/v1`): the Provider menu lists its other accounts and keys
    /// but greys them, and says why (`CursorRuntime.moveBlockedNote`) — the move the server refuses.
    var cursorMoveBlocked: Bool {
        engine == CursorRuntime.engine && !isDraft && (conversationStarted || sessionStatus == .running)
            && !(runnerCapabilities?.contains(CursorRuntime.accountMoveCapability) ?? false)
    }
    /// Those rows, each with its own quota (`SessionProviderChoices.accountChoices`).
    var accountChoices: [AccountChoice] {
        guard accountRowsOffered, let engine = accountEngine else { return [] }
        return SessionProviderChoices.accountChoices(runnerEngines?.first(where: { $0.engine == engine }),
                                                     usage: engineUsage(engine), model: modelID) ?? []
    }
    /// The runner's other accounts of this live session's engine, a line each in the Plan usage
    /// popover (web `planUsageOthers`). Listed even where the runner can't carry the conversation
    /// across; `canSwitchPlanUsageAccount` gates the Switch action.
    var planUsageOtherAccounts: [PlanUsageOtherAccount] {
        guard !isDraft, let engine = accountEngine,
              let health = runnerEngines?.first(where: { $0.engine == engine }),
              let accounts = health.accounts, accounts.count >= 2 else { return [] }
        let current = account(for: engine)
        let usage = engineUsage(engine)
        return accounts.filter { $0.id != current }.map { entry in
            let envKey = RunnerPageFormat.runsOnEnvKey(health, account: entry.id, auth: entry.auth)
            let signedOut = entry.auth == "no" && !envKey
            return PlanUsageOtherAccount(
                id: entry.id,
                label: CodexAccounts.label(entry.id, accounts: accounts, l10n: l10n),
                usage: entry.auth == "yes" ? CodexAccounts.snapshot(usage, account: entry.id) : nil,
                signedOut: signedOut
            )
        }
    }
    /// Whether the Plan usage popover's "Other accounts" rows can switch the session there (web
    /// `planUsageOthers.onSwitch`).
    var canSwitchPlanUsageAccount: Bool {
        !isDraft && accountRowsOffered && !cursorMoveBlocked
    }
    /// The Cursor CLI account (or key) this session ran on, its plan and when its usage comes back, and
    /// another signed-in account with room for a new session: the usage-limit card's words for it
    /// (board iOS 5 ⑧, web `CursorQuotaHelp`). Nil off Cursor CLI.
    var cursorQuota: AutoRetryLogic.CursorQuota? {
        guard engine == CursorRuntime.engine, !isDraft else { return nil }
        let outage = outageProvider
        guard outage == CursorRuntime.engine else {
            return AutoRetryLogic.CursorQuota(account: configuredProviders.first { $0.slug == outage }?.label ?? outage)
        }
        let accounts = engineAccounts(CursorRuntime.engine)
        let own = account(for: CursorRuntime.engine)
        let usage = engineUsage(CursorRuntime.engine)
        let snapshot = CodexAccounts.reportedSnapshot(usage, account: own)
        let elsewhere = accounts.first { entry in
            entry.id != own && entry.auth == "yes" && !AccountPause.isPaused(entry.pausedUntil, now: Date())
                && CursorRuntime.usageLimit(CodexAccounts.reportedSnapshot(usage, account: entry.id)) == nil
        }
        return AutoRetryLogic.CursorQuota(account: CodexAccounts.label(own, accounts: accounts, l10n: l10n),
                                          plan: snapshot?.planName, resetsAt: snapshot?.includedUsage?.resetsAt,
                                          elsewhere: elsewhere.map { CodexAccounts.label($0.id, accounts: accounts, l10n: l10n) })
    }
    /// The id of the account `cursorQuota.elsewhere` names, for the press that starts a session on it.
    var cursorElsewhereAccount: String? {
        guard let name = cursorQuota?.elsewhere else { return nil }
        let accounts = engineAccounts(CursorRuntime.engine)
        return accounts.first { CodexAccounts.label($0.id, accounts: accounts, l10n: l10n) == name }?.id
    }
    /// Another built-in engine's accounts, listed under it in the Provider submenu as the engine's own
    /// are (web parity): a switch onto that engine can land on any of them. Two or more to choose from
    /// — for a session, on a runner that carries a conversation between them.
    func accountChoices(for engine: String) -> [AccountChoice] {
        guard RunnerPageFormat.keepsAccounts(engine), engineAccounts(engine).count >= 2,
              !accountsRegionBlocked(engine) else { return [] }
        guard accountsMove(engine) else { return [] }
        return SessionProviderChoices.accountChoices(runnerEngines?.first(where: { $0.engine == engine }),
                                                     usage: engineUsage(engine),
                                                     model: engine == self.engine ? modelID : nil) ?? []
    }
    private(set) var modelCatalog: RunnerModelCatalog?
    private var runtimeDefaultModels: [String: String]?
    /// What the session's runner last reported about each engine CLI it can host. A provider
    /// choice is a claim about that machine, so the picker greys out what it says can't run there.
    /// Nil until the runner read lands (and from an older server), which claims nothing.
    private(set) var runnerEngines: [RunnerEngineHealth]?
    /// What the session's runner declared it can do (`Runner.capabilities`): whether it carries a
    /// conversation to another of its accounts. Nil claims nothing.
    private(set) var runnerCapabilities: [String]?
    /// Whether this session's runner is deployed as root, which withdraws one permission mode from
    /// the composer's Mode menu (`AgentDefaults.isRunnable`). Same nil semantics as the engines
    /// above: not reported claims nothing, so no mode is withdrawn on a guess.
    private(set) var runnerRunsAsRoot: Bool?

    // Codex earned reset-credit state. The operation API is runner-scoped; keeping it on the
    // console lets the iOS sheet continue polling even when the usage popover is briefly dismissed.
    private(set) var codexResetOperations: CodexRateLimitResetOperations?
    private(set) var codexResetOperation: CodexRateLimitResetOperation?
    private(set) var codexResetBusy = false
    private(set) var codexResetError: String?
    /// The account id a `switchAccount` call is currently moving this session to.
    private(set) var switchingAccountID: String?
    private var codexResetRequestID: String?
    private var codexResetPollTask: Task<Void, Never>?
    private var codexResetPollingOperationID: String?
    /// Control-plane–configured providers (custom slugs borrowing a built-in runtime) — this
    /// session's provider may be one, so the composer's model menu/pill and the context gauge
    /// merge them in. Loaded with the footer context; left empty by an older server without
    /// the endpoint.
    private(set) var configuredProviders: [ConfiguredProvider] = []
    private var configuredProvidersLoaded = false
    /// The user's account pools (GET /providers/pools): the Provider menu's pool rows, and which
    /// of a pool's accounts a session on one is spending. Each also rides in `configuredProviders`
    /// (`ProviderPools.asProviders`), where a pool's name, runtime and models resolve from. Loaded
    /// with them; an older server without the route leaves it empty.
    private(set) var providerPools: [ProviderPool] = []
    /// The shared Codex pools this account is in (GET /providers/shared-pools), read into their own
    /// model. They ride into the picker and the status bar drawn as account pools whose members are
    /// their keys (`SharedPools.asProviderPool`) — that adapter is what marks them (`ProviderPool.shared`),
    /// so this is the one place the difference is kept.
    private(set) var sharedPools: [SharedPool] = []
    /// Every pool a picker or a status bar may offer: the shared ones first, then this account's own
    /// Claude pools — web's order (`WorkspaceView` folds them the same way).
    var allPools: [ProviderPool] { SharedPools.asProviderPools(sharedPools) + providerPools }
    /// On an account pool: the member this session's last claim dispatched on. Only the session
    /// detail carries it — the list's rows don't — so only a detail read sets it.
    private(set) var poolMemberProviderID: String?
    /// The same read on a shared pool, whose claim names the key it chose (`session.poolKeyId`)
    /// rather than one of the viewer's own accounts.
    private(set) var poolKeyID: String?
    /// On a Codex pool of one's own ChatGPT accounts: the account this session runs on, as the
    /// masked view the session detail carries (`session.poolCodexLogin`) — the pool's members never
    /// record one. Only a detail read sets it, like the two above.
    private(set) var poolCodexLogin: CodexLogin?

    /// The pool this session or draft runs on, if its provider is one.
    var currentPool: ProviderPool? { allPools.first { $0.slug == provider } }
    /// Which of that pool's accounts it is spending (web parity — `sessionPoolAccount`): the member
    /// the last claim recorded, or — for a draft, or a session no claim has reached yet — the one the
    /// next claim picks. Nil once the recorded member has left the pool: nobody is guessed.
    var poolAccount: PoolAccount? {
        guard let pool = currentPool else { return nil }
        // A login pool's session records the ChatGPT account it runs on (`session.poolCodexLogin`),
        // and names that — not the pool's `next` member, which is the answer for a session starting
        // now: with the pool's oldest account spent there is no next, while the session runs on that
        // very account (web parity).
        if !isDraft, CodexLoginPool.isLoginPool(pool), let login = poolCodexLogin,
           let member = CodexLoginPool.sessionMember(in: pool, login: login) {
            return PoolAccount(member: member, current: true)
        }
        // A shared pool's session records the key its claim chose; an account pool's the account.
        let memberID = isDraft ? nil : (pool.shared != nil ? poolKeyID : poolMemberProviderID)
        return ProviderPools.sessionAccount(in: pool, memberID: memberID)
    }

    var providerCapabilitiesResolved: Bool {
        AgentDefaults.isProviderIdentityResolved(provider, configuredLoaded: configuredProvidersLoaded)
    }

    // `/` command & skill autocomplete (the `+` menu opens it scoped). `slashItems` is the
    // session runner's reported set, narrowed to host-level + this session's agent (see applySlashItems).
    private(set) var slashItems: [SlashCommandInfo] = []
    var slashScope: String?   // nil = both kinds; "command"/"skill" when opened from the + menu
    /// Whether the composer holds the keyboard (iOS): its editor's begin/end editing writes it, and
    /// setting it focuses the field (`ComposerView`). A phone gives the transcript the room while you
    /// type: the band's cards, the bars under the nav bar and the nav bar itself fold away until the
    /// keyboard goes (`ConsoleView`).
    var composerEditing = false

    /// The worktree status bar's own model (detail snapshot + diffs + commit/merge actions) —
    /// see `WorktreeModel`. Wired back to this console for the live status + the status line.
    let worktree: WorktreeModel
    /// The workspace's main checkout as this session reviews and acts on it (card, bar, review sheet).
    let mainCheckout: MainCheckoutModel
    /// The "Tasks created here" card's own model — see `CreatedTasksModel`. Polled with the stream.
    let createdTasks: CreatedTasksModel

    /// The session's SubAgent runs by `delegate` call (GET /sessions/:id/subagents), which the
    /// transcript's SubAgent block and the composer band's Agents row draw from. Read on focus so
    /// runs whose calls sit above the loaded tail window still populate the band, and re-read when a
    /// `delegate` call, wake turn, running count or workflow moves (`SubagentRuns.signature`).
    private(set) var subagentRuns: [String: SubagentRunView] = [:]
    /// The session's Orbit workflows by `mcp__orbit__workflow` call (GET /sessions/:id/workflows), re-read
    /// with the runs whenever a workflow, or one of its calls, moves (`WorkflowRuns.signature`); its calls'
    /// runs are in `subagentRuns`, under `<workflow call>#<callIndex>`.
    private(set) var workflowRuns: [String: WorkflowRunView] = [:]
    private var subagentRunsSignature = ""
    private var subagentRunsLoaded = false
    private var lastRunningSubagentCount: Int?
    /// Settings › Translation (3A) after the answer: the owner-language text of the session's question
    /// cards, by the call's tool_use id, so an answered question's record shows what its card showed.
    /// A card leaves `pendingApprovals` once decided, so its translation is kept as it passes; the
    /// ones decided before this console opened are read once on open (web: `useQuestionTranslations`).
    private(set) var questionTranslations: [String: ApprovalTranslation] = [:]
    private var subagentRunsFetch: Task<Void, Never>?

    /// The sticky error line above the composer. Errors only — it's about the message you just tried
    /// to send, so it belongs next to the input and stays until the ✕. Fleeting confirmations must
    /// *not* land here: the line is in-flow, so each one reflowed the composer up and back down
    /// mid-typing. They go to the app's toast host instead — see `showTransientStatus`.
    var statusMessage: String? {
        didSet { statusMessageRevision += 1 }
    }
    /// A repeated failure is a new notice even when its text matches an earlier attempt.
    private(set) var statusMessageRevision = 0

    /// The approval decisions this window has sent, by approval id, and how far each has got.
    ///
    /// The one fact a view cannot get back out of the pending list: an approval that is gone looks
    /// the same whether somebody else answered it or the reader just did, and reading the second
    /// case as the first is the one reading of its own press a window can be sure is wrong (the
    /// same defect `decideCriteria` closes its card for). The review sheet reads this to leave with
    /// the reader's own press instead of reporting it back to them as news.
    ///
    /// `decide` writes `.sending` with the optimistic removal and `.sent` only once the door has
    /// taken it; a refusal clears the entry, because then the card the re-seed brings back is the
    /// live answer, and the status line above the composer says why.
    private(set) var approvalAnswers: [String: ApprovalAnswerPhase] = [:]

    enum ApprovalAnswerPhase: Equatable {
        /// Pressed, optimistically removed, and not yet answered by the door.
        case sending
        /// The door took it. The card is not coming back, so the sheet draws it as its record from
        /// what was pressed (`AnsweredApproval`).
        case sent(AnsweredApproval)
    }

    /// Settings › Translation (1A): decisions refused because the owner's own words could not be
    /// translated (422 TRANSLATION_FAILED), by approval id. Nothing was recorded; the card that came
    /// back offers Retry and Send as written, each sending the same press again.
    private(set) var untranslatedDecisions: [String: UntranslatedDecision] = [:]

    struct UntranslatedDecision: Equatable {
        let behavior: ApprovalBehavior
        let answers: [String: [String]]?
        let remember: Bool
        /// The line the card draws: why (the 422's `failureReason`), then Retry and Send as written.
        let foot: [SessionTranslation.FootPart]
    }

    /// An approval as it was answered here: the card as it was asked, and the press that answered
    /// it. The one copy of it there is — the server keeps no record of an approval's question — so
    /// the record lives as long as this console does.
    struct AnsweredApproval: Equatable {
        let approval: PendingApproval
        let behavior: ApprovalBehavior
        let answers: [String: [String]]?
        let at: Date
    }
    /// Sink for a session outcome — the app's toast host, injected by `ConsoleRegistry`.
    @ObservationIgnored var onToast: (ToastRequest) -> Void = { _ in }
    /// The runners this console just read (`refreshRunner`): the app's runner snapshot too, so the
    /// tick's own read of the same list counts from it. Injected by `ConsoleRegistry`.
    @ObservationIgnored var onRunnersRead: ([Runner]) -> Void = { _ in }

    /// While the app cannot be seen this conversation reads nothing (docs/list-freshness-design.md
    /// §4 R3), whatever asks — its stream's events and reconnects, the app's list, its own minute
    /// loops. A read asked for meanwhile is owed under `name`, one read however often it is asked,
    /// and made once when the app is shown again (`VisibilityGate.read`). True when it was owed.
    private func owedWhileHidden(_ name: String, _ read: @escaping (ConsoleModel) async -> Void) -> Bool {
        guard !VisibilityGate.app.isVisible else { return false }
        VisibilityGate.app.read("console.\(sessionID).\(name)") { [weak self] in
            guard let self else { return }
            Task { await read(self) }
        }
        return true
    }
    /// Local `/status` results belong in the conversation, not the error/info banner above the
    /// composer. Keep a short in-memory tail, matching the web client; these are intentionally not
    /// persisted because no corresponding runner event exists.
    private(set) var localStatusCards: [LocalStatusCard] = []

    /// Newest persisted events pulled for the initial paint, and the one page a reopen reads to
    /// close its gap (web parity — `TAIL_PAGE`). See `run()` and `catchUpOnReopen()`.
    private static let tailPage = 200
    /// Page size for scroll-up history fetches (web parity — `OLDER_PAGE`). See `loadOlder()`.
    private static let olderPage = 200
    /// How many `olderPage`-sized pages a DROPPED stream's catch-up will spend closing its gap over
    /// REST before it re-seeds from the tail instead (5 × 200). Deliberately the server's own budget:
    /// it answers a gap wider than `SSE_GAP_CAP` (1000) with `resync` rather than replaying it, so a
    /// client that paged past 1000 and kept going would be spending transfers on events the server
    /// would have already told it to drop. A reopen never pages through its gap — it reads one page
    /// and re-seeds from the tail when wider (`catchUpOnReopen`). See `catchUpToTail`.
    private static let catchUpPages = 5
    /// Per-request timeout for the small page reads that gate a first paint or a reconnect's
    /// catch-up (see `APIClient.makeRequest`). 20s is several times a healthy gzipped page on a
    /// slow link; a read still idle at that point is a dead socket, and its retry — on a fresh
    /// connection — lands sooner than the 60s default it would otherwise wait out.
    private static let pageTimeout: TimeInterval = 20
    /// Ceiling on the transcript items kept in memory, and the hysteresis above it before a trim
    /// fires. See `TranscriptReducer.trimOlder` for what a trim moves; this is only the number.
    ///
    /// Read off docs/ios-perf-baseline.md §7, which measured `TranscriptRows.build` — 90–96% of a
    /// streaming turn's main-thread cost — as linear in the item count: 528 items → 1.22 ms,
    /// 1,055 → 2.44 ms, 4,490 → 13.63 ms (x86 harness). At the effective ceiling of 1,200 items
    /// that is ≈ 2.8 ms, about a sixth of the 16.7 ms a 60fps frame has, and — the point — it stops
    /// growing with the session instead of reaching 80% of the budget on a long one. 1,200 items is
    /// also ≈ 10 tail pages of scrollback held locally; past that the load-earlier row fetches, as
    /// it already does today.
    private static let maxWindowItems = 1000
    private static let windowTrimSlack = 200

    private var reducer = TranscriptReducer()
    private let stream: EventStreaming
    let api: APIClient
    /// The account's UI language, for the lines this model writes to the status line and the toasts.
    private var l10n: OrbitL10n { OrbitL10n(UiLanguageCache.resolved(for: api.baseURL)) }
    private var cardWords: ExceptionCards.Words { .init(l10n) }
    /// "{headline} — {reason}." for a press the server or the network refused.
    private func failed(_ headline: String, _ error: Error) -> String {
        l10n.t(OrbitL10n.Sessions.approvalPressRefused,
               ["headline": .text(l10n.t(headline)), "reason": .text(APIClient.failureReason(error))])
    }
    /// Shared image cache (owned by the registry) — seeded on send so the sent bubble shows its
    /// image instantly, and read by the transcript's `ChatAttachmentImage`.
    let attachments: AttachmentImageStore

    init(sessionID: String, agentID: String? = nil, baseURL: URL, tokenStore: TokenStore,
         attachments: AttachmentImageStore, restoring reducer: TranscriptReducer? = nil,
         session: URLSession = .orbitREST, unsentSends: UnsentSendStoring? = nil) {
        self.sessionID = sessionID
        self.unsentStore = unsentSends ?? UnsentSendDefaultsStore(baseURL: baseURL)
        self.agentID = agentID
        self.draftAgent = nil
        self.driveDraftSeed = nil
        self.draftFolderID = nil
        self.attachments = attachments
        let api = APIClient(baseURL: baseURL, tokenStore: tokenStore, session: session)
        self.api = api
        self.worktree = WorktreeModel(sessionID: sessionID, api: api)
        self.mainCheckout = MainCheckoutModel(sessionID: sessionID, api: api)
        self.createdTasks = CreatedTasksModel(sessionID: sessionID, api: api)
        // Live SSE transport on both macOS and iOS — `URLSessionEventStream` is available on both
        // (see EventStream's `#if os(macOS) || os(iOS)` guard). A draft console never starts its
        // stream, so the value there is inert.
        self.stream = URLSessionEventStream(baseURL: baseURL, account: tokenStore.actingAccount(for: baseURL),
                                            token: { await tokenStore.tokenAsync(for: baseURL) })
        if var reducer {
            reducer.reopenUnsettledOlderEdge()
            self.reducer = reducer
            self.state = reducer.state   // render the persisted transcript instantly, before SSE connects
            self.latestStructuralState = self.state
            self.structuralStateRevision &+= 1
            self.structuralRevision &+= 1
        }
        reloadUnsent()
        wireWorktree()
    }

    /// Draft (pre-session) console backing the "new session" composer. There's no session yet, so it
    /// runs no stream; the first `send()` calls `createSession` for `agent` and hands the new session
    /// to `onSessionCreated`, after which the caller opens its live console. The model pill is
    /// seeded from the account's remembered choice or the owning runner's Runtime heartbeat;
    /// permission and effort remain agent/account settings.
    init(draftFor agent: Agent?, defaultModel: String,
         driveSeed: DriveChatCloud.Seed? = nil, driveRunnerID: String? = nil, driveTeamShared: Bool? = nil,
         configuredProviders: [ConfiguredProvider] = [],
         configuredProvidersLoaded: Bool = false,
         providerPools: [ProviderPool] = [],
         sharedPools: [SharedPool] = [],
         modelCatalog: RunnerModelCatalog? = nil, accountDefaultEffort: String? = nil,
         folderID: String? = nil,
         baseURL: URL, tokenStore: TokenStore,
         attachments: AttachmentImageStore, session: URLSession = .orbitREST) {
        self.sessionID = ""
        self.unsentStore = UnsentSendMemoryStore()
        self.agentID = agent?.id
        self.draftAgent = agent
        self.driveDraftSeed = driveSeed
        self.driveTeamShared = driveTeamShared
        self.runnerID = agent?.recommendedRunnerID ?? driveRunnerID
        self.draftFolderID = folderID
        self.attachments = attachments
        let api = APIClient(baseURL: baseURL, tokenStore: tokenStore, session: session)
        self.api = api
        // Inert for a draft (its guards see the empty sessionID); real work starts once the created
        // session's live console replaces this one.
        self.worktree = WorktreeModel(sessionID: "", api: api)
        self.mainCheckout = MainCheckoutModel(sessionID: "", api: api)
        self.createdTasks = CreatedTasksModel(sessionID: "", api: api)
        // Live SSE transport on both macOS and iOS — `URLSessionEventStream` is available on both
        // (see EventStream's `#if os(macOS) || os(iOS)` guard). A draft console never starts its
        // stream, so the value there is inert.
        self.stream = URLSessionEventStream(baseURL: baseURL, account: tokenStore.actingAccount(for: baseURL),
                                            token: { await tokenStore.tokenAsync(for: baseURL) })
        self.agentName = agent?.name
        // What this workspace last ran on: the engine as well as the credential — a DeepSeek key it ran
        // on DeepSeek Harness opens on Harness, not on the key's own Claude Code.
        self.provider = driveSeed?.provider ?? agent?.defaultProvider ?? "claude"
        self.recordedEngine = driveSeed != nil ? "claude" : agent?.lastEngine
        // The parent's pools too, so a workspace that runs on one opens on its tile and badge rather
        // than waiting for this draft's own read.
        self.providerPools = providerPools
        self.sharedPools = sharedPools
        self.configuredProviders = configuredProviders
            + ProviderPools.asProviders(SharedPools.asProviderPools(sharedPools) + providerPools)
        self.configuredProvidersLoaded = configuredProvidersLoaded
        // The parent's cached runner snapshot — the same one `defaultModel` was resolved from. It
        // NAMES that id as well, so seeding it here is what keeps the first frame from rendering a
        // label the catalogue is about to replace: a runtime-led BYOK row falls back to its preset
        // list ("Claude Opus 5") until the catalogue lands and settles on "Opus 5".
        self.modelCatalog = modelCatalog
        self.modelID = defaultModel
        // The account's last-picked effort is the interactive default. `agent.effort` is the legacy
        // workspace default retained for accounts that have never written that preference. `??` in
        // the resolver deliberately preserves an explicit account "" (Default).
        self.effort = AgentDefaults.newSessionEffort(
            accountDefault: driveSeed?.effort ?? accountDefaultEffort, legacyWorkspaceDefault: agent?.effort,
            for: engine, provider: provider, model: defaultModel, catalog: modelCatalog,
            configured: configuredProviders)
        wireWorktree()
    }

    /// Seed a console opened from a list before its first frame. The list already owns the config;
    /// the cached runner/provider catalogs name it without waiting for `loadContext`'s REST reads.
    func seedSessionContext(_ session: Session, modelCatalog: RunnerModelCatalog?,
                            runtimeDefaultModels: [String: String]?,
                            configuredProviders: [ConfiguredProvider], configuredProvidersLoaded: Bool,
                            providerPools: [ProviderPool], sharedPools: [SharedPool]) {
        self.modelCatalog = modelCatalog
        self.runtimeDefaultModels = runtimeDefaultModels
        self.providerPools = providerPools
        self.sharedPools = sharedPools
        self.configuredProviders = configuredProviders + ProviderPools.asProviders(allPools)
        self.configuredProvidersLoaded = configuredProvidersLoaded
        adoptSessionConfiguration(session)
    }

    /// Seed the live composer's first frame before the draft opens it. The create response owns
    /// the config; the draft's catalogue names it without another asynchronous runner read.
    func adoptCreatedSession(_ session: Session, from draft: ConsoleModel) {
        conversationCreatedAt = session.createdAt
        provider = session.provider ?? draft.provider
        recordedEngine = session.engine ?? draft.engine
        modelCatalog = draft.modelCatalog
        configuredProviders = draft.configuredProviders
        configuredProvidersLoaded = draft.configuredProvidersLoaded
        providerPools = draft.providerPools
        sharedPools = draft.sharedPools
        modelID = session.model ?? AgentDefaults.defaultModel(
            engine: engine, provider: provider, catalog: modelCatalog, configured: configuredProviders)
        permissionMode = draft.permissionMode
        adoptPermissionMode(session)
        effort = Effort(rawValue: session.effort ?? draft.effort.rawValue) ?? draft.effort
        fastMode = session.fastMode ?? draft.fastMode
        if ComposerLogic.isLive(status: session.effectiveRunStatus), session.model != nil {
            syncedConfig = (modelID, permissionMode.rawValue, effort.rawValue, fastMode)
        }
    }

    /// Hand the worktree sub-model the host context it needs: the live status (its poll cadence), the
    /// console status line (its action failures) and the toast host (its confirmations). Weak — it
    /// must not retain the console it's owned by.
    private func wireWorktree() {
        worktree.isSessionLive = { [weak self] in self?.sessionStatus.isLive ?? false }
        worktree.onOutcome = { [weak self] request in self?.onToast(request) }
        mainCheckout.onOutcome = { [weak self] request in self?.onToast(request) }
    }

    /// Show a fleeting, informational message — the native equivalent of web's `message.success`
    /// toast. It floats in the app's toast host under the nav bar, self-dismissing there; errors set
    /// `statusMessage` directly and stay in the line above the composer until the user's ✕.
    func showTransientStatus(_ msg: String) {
        onToast(ToastRequest(message: msg, tone: .info))
    }

    /// Snapshot the full reducer (state + dedup/cursor internals) for the local store. Restoring
    /// it lets the resumed `?sinceSeq=maxSeq` stream continue verbatim — see `ConsoleRegistry`.
    func snapshotReducer() -> TranscriptReducer { reducer }

    // MARK: live stream

    /// The running `run()` loop, owned here rather than by the view's `.task`, so the registry can
    /// start/stop it from the app's focus STATE instead of relying on SwiftUI to tear a `ConsoleView`
    /// down. That guarantees the SSE connection is dropped the moment a session stops being focused —
    /// even if SwiftUI keeps the off-screen console view cached — so streams can't quietly pile up in
    /// the connection pool.
    private var streamTask: Task<Void, Never>?

    /// The worktree status-bar poll loop, owned here alongside `streamTask` (started/stopped with it
    /// from the app's focus STATE) rather than by `WorktreeBar`'s `.task`. On iPhone the console is a
    /// pushed `NavigationSplitView` detail whose `.task` could stop iterating while the bar was still on
    /// screen — freezing it on "Merging…"/"Committing…" until a nav pop + re-push remounted it and a
    /// fresh fetch landed. Anchoring the poll to focus (exactly as the SSE stream already is) keeps the
    /// runner's merge/commit outcome flowing into the bar without a remount.
    private var worktreePollTask: Task<Void, Never>?
    /// The "Tasks created here" card's poll, started and stopped with the stream for the same reason.
    private var createdTasksPollTask: Task<Void, Never>?
    /// The runner row's re-read once a minute (`refreshRunner`), started and stopped with the stream:
    /// web's 60s `refetchInterval` on the console's runners query, so the plan-usage gauge keeps up
    /// with the turns running here instead of waiting for a reconnect.
    private var runnerPollTask: Task<Void, Never>?
    /// The evidence read's re-read every 20 s while a version can wait for this conversation's
    /// coordinator — web's 20 s `refetchInterval` on the
    /// same read. Nothing on this session's row moves when a version is queued for it, handed to it
    /// or decided by it, so nothing else here would re-read it.
    private var evidencePollTask: Task<Void, Never>?

    /// Begin the live SSE loop if it isn't already running. Idempotent (re-focusing the same session
    /// is a no-op) and inert for a draft/session-less console.
    func startStreaming() {
        guard streamTask == nil, !isDraft, !sessionID.isEmpty else { return }
        streamTask = Task { [weak self] in await self?.run() }
        worktreePollTask = Task { [weak self] in await self?.worktree.startPolling() }
        createdTasksPollTask = Task { [weak self] in await self?.createdTasks.startPolling() }
        refreshSubagentRunsOnFocus()
        runnerPollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 60_000_000_000)
                guard let self, !Task.isCancelled else { return }
                await self.refreshRunner()
                await self.loadContextIfUnread()
            }
        }
        evidencePollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                guard let self, !Task.isCancelled else { return }
                if self.projectID != nil {
                    await self.refreshEvidenceDecisions()
                }
            }
        }
    }

    /// Cancel the live SSE loop and drop its connection. The reducer state stays cached, so a later
    /// `startStreaming()` resumes from `maxSeq` (no full replay). Safe when not streaming.
    func stopStreaming() {
        // Nobody is reading a console that isn't focused, so it must not stay latched out of the
        // window cap on account of where its transcript happened to be scrolled when it lost focus.
        readingHistory = false
        streamTask?.cancel()
        streamTask = nil
        worktreePollTask?.cancel()
        worktreePollTask = nil
        createdTasksPollTask?.cancel()
        createdTasksPollTask = nil
        subagentRunsFetch?.cancel()
        subagentRunsFetch = nil
        runnerPollTask?.cancel()
        runnerPollTask = nil
        evidencePollTask?.cancel()
        evidencePollTask = nil
        codexResetPollTask?.cancel()
        codexResetPollTask = nil
        codexResetPollingOperationID = nil
    }

    func run() async {
        // Footer context: agent name / plan usage / live config — and, from the same runner read,
        // the `/` catalog. One-shot; concurrent with the stream connect.
        Task { await loadContext() }
        // Durable approvals aren't in the replayed stream (the `approval_request` nudge rides
        // seq 0, live-only) — fetch them once on open so a prompt already pending (e.g. an
        // AskUserQuestion awaiting an answer) surfaces. Decoupled from the stream; cancels with run().
        let approvalsSeed = Task { [weak self] in await self?.refreshApprovals() }
        defer { approvalsSeed.cancel() }
        let questionTranslationsSeed = Task { [weak self] in await self?.loadQuestionTranslations() }
        defer { questionTranslationsSeed.cancel() }
        // Still-PENDING turns likewise have no replayable `user` event until the runner leases them.
        // Fetch the durable queue so a follow-up sent from web is visible when this console opens.
        let queuedTurnsSeed = Task { [weak self] in await self?.refreshQueuedTurns() }
        defer { queuedTurnsSeed.cancel() }
        // The move batches this conversation draws — as the session that asked, or as the target
        // project's coordinator — and no stream event replays that read.
        let taskMovesSeed = Task { [weak self] in await self?.refreshTaskMoves() }
        defer { taskMovesSeed.cancel() }

        // Kick a reconnect the moment the network path is restored. This both cuts a pending backoff
        // wait short AND tears down a read left stalled on a silently-dropped socket — the server
        // sends no SSE heartbeat, so a dead connection would otherwise hang on URLSession's long
        // timeout. `noteNetworkPath` debounces to a genuine down→up transition.
        netWasSatisfied = true
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let satisfied = path.status == .satisfied
            Task { @MainActor in self?.noteNetworkPath(satisfied: satisfied) }
        }
        monitor.start(queue: DispatchQueue(label: "io.orbitd.console.netpath"))
        defer { monitor.cancel() }

        // Tail-first initial paint (web parity — commit 34f2d97, "open at the latest message
        // first"). Rather than replaying the whole history over SSE — which on a long session is
        // hundreds of KB read byte-by-byte, so the latest reply takes many seconds to surface, or
        // never in practice — fetch just the newest page over HTTP, fold it in, then stream live
        // from its max seq. Cold open only: a restored reducer already carries its transcript and
        // maxSeq, so it skips straight to the SSE resume below (which streams seq > maxSeq).
        let coldOpen = reducer.state.maxSeq == 0
        // A link to one record opens on the page around it (`openRecord`) — in place of the tail seed,
        // and of a restored window, which ends at the tail and may be nowhere near the record.
        let openedAtRecord = await followPendingRecord()
        if !openedAtRecord, coldOpen, !sessionID.isEmpty { await seedTailPage() }
        if Task.isCancelled { return }
        // Seed the "Background processes" tray with the server's authoritative, complete list — every
        // Bash(run_in_background) the session launched, not just the few whose launch sits in the loaded
        // tail window, and the output of agent shells whose live tail was never persisted. Kicked so it
        // doesn't delay the first paint. `force` on a cold open (the tray has no cached seed yet); a warm
        // reopen keeps its cached tray and lets the reconnect throttle in `refreshBackground` decide.
        if !sessionID.isEmpty { Task { [weak self] in await self?.refreshBackground(force: coldOpen) } }

        reconnectPolicy = ReconnectPolicy()
        var isReconnect = false          // the first connect is seeded by `approvalsSeed` above
        // Whether the window may sit far behind the session and should close that gap before its
        // first stream connect: a snapshot restored from disk can be hours old, while a window this
        // run has just seeded from is current by construction.
        var catchUpPending = !coldOpen
        // Whether the attempt before this one ended in a drop, so the window may have fallen behind
        // while it was down. `.resync` leaves this false on purpose: it just re-seeded.
        var catchUpAfterFailure = false
        while !Task.isCancelled {
            // A window opened at a record stays off the stream until it is back at the tail
            // (`newerCursor`): what the stream carries belongs past the gap, not at this window's end.
            if detached {
                try? await Task.sleep(nanoseconds: 200_000_000)
                continue
            }
            kickRequested = false
            // On a reconnect (foregrounded / network back / dropped stream), re-fetch the durable
            // approvals. A card resolved elsewhere — e.g. answered on the web client — while this
            // socket was suspended won't replay, since its `approval_resolved` rides seq 0 (live-only),
            // so without this the stale card lingers. iOS suspends sockets on background, making this
            // the common path there. Kicked concurrently so it doesn't delay the reconnect.
            if isReconnect {
                Task { [weak self] in await self?.refreshApprovals() }
                Task { [weak self] in await self?.refreshQueuedTurns() }
                // Re-seed the tray too: a background shell launched or finished while this socket was
                // suspended emits no replayable event (its background_output tail is broadcast-only), so
                // the authoritative server list is how those changes surface after a reconnect.
                Task { [weak self] in await self?.refreshBackground() }
                // And the project's standing questions, for the reason the approvals above are
                // re-read: any of them can be answered in a browser while this phone is asleep, and
                // nothing replays that — a card only learns it went stale by asking again.
                Task { [weak self] in await self?.refreshRulerQuestions(force: true) }
                // The task's own confirmation, on the same argument and one more: a run that
                // reported while this socket was suspended puts a card here, and the read is the
                // only way this window hears about it.
                Task { [weak self] in await self?.refreshOwnerConfirmation(force: true) }
                // And the move batches: one answered in a browser while this phone was asleep must
                // become the line it is, not stay a card nobody can answer.
                Task { [weak self] in await self?.refreshTaskMoves(force: true) }
                // And the runner's row. The model menu's names, the plan-usage gauge and the `/`
                // catalogue all come from the one read `loadContext` made when the console opened:
                // without this, a failed read would stay failed until the console was opened again,
                // and a quota read before the phone slept would stay that old.
                Task { [weak self] in await self?.refreshRunner() }
                // And the row, if the one read of it this console opened with never came back: it is
                // what names the project and the task, and so what any of the reads above are for.
                Task { [weak self] in await self?.loadContextIfUnread() }
                // And the band's Agents and Tasks rows if an initial read failed or runs moved while asleep.
                Task { [weak self] in await self?.refreshSubagentRunsOnReconnect() }
                Task { [weak self] in await self?.refreshCreatedTasksOnReconnect() }
            }
            isReconnect = true
            // Close a large gap BEFORE the stream opens. A restored window reads its gap in one
            // page (`catchUpOnReopen`, web parity 4e53172f02); only a failed attempt pages through
            // what it missed (`catchUpToTail`). See each for why a big gap must not ride the SSE
            // replay. Runs on the first connect of a restored window and after any failed attempt;
            // the healthy reconnects (`ended`, a kick, a just-re-seeded `resync`) have nothing to
            // close.
            if catchUpPending {
                await catchUpOnReopen()
            } else if catchUpAfterFailure {
                await catchUpToTail()
            }
            catchUpPending = false
            catchUpAfterFailure = false
            // The catch-up ran out of budget under a reader who had scrolled up: their window was
            // kept with its bottom open (`replaceWindow`), so the stream stays closed until they page
            // down to the latest or jump to it.
            if detached { continue }
            // No page seeded the window (every tail attempt failed): the connect below is cursor-less
            // and its capped replay can start mid-conversation, so its first event sets the older edge.
            if reducer.state.maxSeq == 0 { reducer.expectReplayToSetOlderEdge() }
            let outcome = await withTaskGroup(of: StreamOutcome.self) { group in
                // The live read, on the main actor (folds into the shared reducer). Ends on a clean
                // close, throws on a drop, or is cancelled by the kick watcher / view teardown.
                group.addTask { @MainActor [self] in
                    do {
                        connected = true
                        for try await ev in stream.events(sessionID: sessionID, sinceSeq: reducer.state.maxSeq) {
                            // The server won't replay a gap this long (see `RunEventType.resync`):
                            // the connection carries this order and nothing else, so hand it to the
                            // loop below before any bookkeeping. Without it the window froze at the
                            // cursor for good — the stream stayed connected, every reconnect asked
                            // from the same unreplayable seq, and the transcript sat hours behind a
                            // session list that kept advancing (it comes from the list query, not
                            // this stream).
                            if ev.type == .resync { return .resync }
                            // The window was re-opened at a record while this read was in flight:
                            // it feeds a window that is gone, and the loop holds off until the gap closes.
                            if detached { return .kicked }
                            // A queued turn is durable in conversation_turn but intentionally absent
                            // from run_event until leased. The nudge carries no duplicate payload;
                            // reconcile the authoritative REST list without delaying this stream.
                            if ev.type == .queuedTurnsChanged {
                                Task { [weak self] in
                                    guard let self else { return }
                                    await self.refreshQueuedTurns()
                                    // A write-capable run can finish before its parent's return receipt arrives.
                                    if self.subagentRuns.values.contains(where: {
                                        $0.isRunning || ($0.status == "DONE" && $0.readonly != true &&
                                            $0.syncBaseSha != nil && $0.syncResultSha == nil)
                                    }) {
                                        self.scheduleSubagentRunsFetch(includeWorkflows: !self.workflowRuns.isEmpty)
                                    }
                                }
                                reconnectPolicy.noteHealthy()
                                continue
                            }
                            if ev.type == .system {
                                switch ev.payload["subtype"]?.stringValue {
                                case "agent_tools", "permission_mode_corrected":
                                    Task { [weak self] in await self?.refreshPermissionMode() }
                                default: break
                                }
                            } else if ev.type == .status {
                                if let reason = SessionRunStart.statusFailureReason(from: ev),
                                   sessionError != reason {
                                    sessionError = reason
                                }
                                if let raw = ev.payload["status"]?.stringValue,
                                   let st = RunStatus(rawValue: raw) {
                                    if st == .failed {
                                        if let retryAt = ev.payload["retryAt"]?.stringValue {
                                            if sessionRetryAt != retryAt { sessionRetryAt = retryAt }
                                        } else if ev.payload["final"]?.boolValue == true, sessionRetryAt != nil {
                                            sessionRetryAt = nil
                                        }
                                        if serverStatus != .failed { serverStatus = .failed }
                                        Task { [weak self] in await self?.refreshRetryText() }
                                    } else if st.isTerminal {
                                        if serverStatus != st { serverStatus = st }
                                    }
                                }
                            } else if ev.type == .user {
                                clearServerRetryCache()
                            }
                            applyLiveStreamEvent(ev)
                            reconnectPolicy.noteHealthy()   // a healthy connection resets the backoff ramp
                        }
                        return .ended
                    } catch is CancellationError {
                        return .cancelled
                    } catch {
                        return .failed
                    }
                }
                // Kick watcher: when `reconnectNow()` fires (network back / app foregrounded), win the
                // race so the group cancels the read above and the loop reconnects immediately.
                group.addTask { @MainActor [self] in
                    while !Task.isCancelled {
                        if kickRequested { return .kicked }
                        try? await Task.sleep(nanoseconds: 200_000_000)
                    }
                    return .cancelled
                }
                let first = await group.next() ?? .cancelled
                group.cancelAll()
                return first
            }

            connected = false
            // Orchestration side effects stay here; the wait/stop decision (backoff ramp, kick
            // reset, retry-forever) is the unit-tested `ReconnectPolicy`. A clean close can mean
            // the session ended during the drop — that terminal broadcast is never replayed, so
            // refresh the status from REST before reconnecting.
            if outcome == .ended || outcome == .cancelled { publishStateNow() }
            if outcome == .ended { await refreshServerStatus() }
            // Ordered by the server: this window is not a viable place to resume from. At the tail,
            // throw it away and re-seed exactly as a cold open does, so the next connect resumes from
            // the fresh page's max seq. A seed that fails leaves the reducer empty, which makes the
            // reconnect cursor-less — and a cursor-less replay is server-capped, so the fallback
            // is still a bounded catch-up rather than the full history. Under a reader who scrolled
            // up the window is kept and the stream stays closed (`replaceWindow`).
            if outcome == .resync { await replaceWindow() }
            catchUpAfterFailure = (outcome == .failed)   // the next iteration may need to close a gap
            switch reconnectPolicy.next(after: outcome) {
            case .stop:
                return
            case .reconnect(let ms):
                if ms > 0 { await backoffSleep(ms: ms) }
            }
        }
    }

    /// Fold the newest page of persisted events into an empty window — the tail-first seed, used
    /// both on a cold open and when a `resync` clears the window (see `replaceWindow`).
    ///
    /// Retries a few times before giving up. A transient failure here (common on mobile) used to
    /// fall straight through to the SSE loop with `sinceSeq: 0`, replaying the WHOLE transcript
    /// byte-by-byte — the exact "very slow to sync a long session" path. The `where` clause stops
    /// the loop the instant a page seeds (applyTailPage advances maxSeq); if all attempts fail the
    /// server still caps a cursor-less replay (SSE_REPLAY_CAP), so it degrades gracefully rather
    /// than dumping the full history.
    ///
    /// The short per-request timeout is what makes that retry rule worth anything on a dead socket:
    /// this page gates the first paint, and waiting out the 60s default on a connection that is
    /// gone serves nobody — the next attempt opens a fresh one (see `pageTimeout`).
    private func seedTailPage() async {
        for attempt in 0..<3 where reducer.state.maxSeq == 0 {
            if Task.isCancelled { return }
            if let page = try? await api.eventPage(sessionID: sessionID, tail: Self.tailPage,
                                                   timeout: Self.pageTimeout) {
                noteModeRefusals(page.events)
                liveTailPlacements.removeAll()
                reducer.applyTailPage(page)   // also records the scroll-up window cursor (hasMoreOlder) and markers
                initialPageLoaded = true
                publishStateNow()
                if sessionStatus == .failed || sessionSourceState == SessionRunStart.refusedState {
                    Task { [weak self] in await self?.refreshRetryText() }
                }
            } else if attempt < 2 {
                try? await Task.sleep(nanoseconds: UInt64(300 * (attempt + 1)) * 1_000_000)
            }
        }
    }

    /// Bring a restored window up to the session's newest event in ONE page read before the stream
    /// opens (web parity — 4e53172f02, `catchUp`). A gap that fits one page lands in a single
    /// publish and the stream opens past its new max seq. A gap wider than one page is NOT walked a
    /// page and a publish at a time — the reader watched that as the conversation fast-forwarding
    /// (owner report 2026-11-23) — so at the tail the kept window is dropped and re-seeded from a
    /// tail page, exactly as a cold open seeds, and the reader goes straight to the latest message.
    /// The dropped middle is history the reader pages back to by scrolling up.
    ///
    /// A reader who has scrolled up keeps today's paged catch-up (`catchUpToTail`): it folds the gap
    /// below what they are reading instead of swapping the window under them. A failed read leaves
    /// the window untouched and returns, so the stream resumes from the kept max seq and replays the
    /// gap — today's fallback.
    func catchUpOnReopen() async {
        guard !sessionID.isEmpty, reducer.state.maxSeq > 0 else { return }
        if readingHistory {
            await catchUpToTail()
            return
        }
        guard let page = try? await api.eventPageAfter(sessionID: sessionID, after: reducer.state.maxSeq,
                                                       limit: Self.tailPage, timeout: Self.pageTimeout) else { return }
        if page.after != nil, !readingHistory {
            await replaceWindow()
            return
        }
        noteModeRefusals(page.events)
        reducer.appendNewer(page)
        publishStateNow()
    }

    /// Close a large gap between the loaded window and the session's newest event BEFORE the live
    /// stream connects, over gzipped REST pages rather than the SSE replay the stream would do.
    ///
    /// The gateway compresses `application/json` but deliberately NOT `text/event-stream`
    /// (gateway/nginx.conf: compression buffers a stream), so a cursor'd replay is the one bulk
    /// transfer in the console's open path that crosses the network uncompressed — and it is
    /// all-or-nothing: a drop mid-replay leaves `maxSeq` where it was, so the next attempt asks for
    /// the same cursor and pays for the whole gap again. That is the shape a Beijing → Cloudflare
    /// link produced on 2026-10-10: `sinceSeq` stuck while ~700KB was re-pulled every few seconds.
    /// A page is ~4× smaller on the wire (web's own measurement: 190KB raw → 45KB gzipped) and is
    /// acknowledged by landing, so however the connection dies, at most the page in flight is lost.
    ///
    /// The budget mirrors the server's own policy: it answers a gap wider than `SSE_GAP_CAP` (1000)
    /// with `resync` rather than replaying it (`catchUpPages` × `olderPage` = the same 1000), so
    /// past that budget the window is replaced as a `resync` would replace it (`replaceWindow`): from
    /// a tail page for a reader at the tail, for whom the middle of a gap nobody saw carries nothing
    /// the tail page doesn't, and kept with its bottom open under a reader who scrolled up.
    ///
    /// A failed page is not retried here: the stream attempt right after this IS the retry, with
    /// everything that landed already folded in (that is the whole point — the next attempt resumes
    /// from the advanced `maxSeq` instead of the gap's start). Nothing to close leaves this a no-op.
    private func catchUpToTail() async {
        guard !sessionID.isEmpty, reducer.state.maxSeq > 0 else { return }
        var cursor = reducer.state.maxSeq
        for _ in 0..<Self.catchUpPages {
            // Cheap pre-check: a window opened at a record must not fold anything until its gap
            // closes (see below for why).
            if Task.isCancelled || detached { return }
            guard let page = try? await api.eventPageAfter(sessionID: sessionID, after: cursor,
                                                           limit: Self.olderPage,
                                                           timeout: Self.pageTimeout) else { return }
            // Re-checked AFTER the await, on the main actor, so it is exhaustive: the window became
            // a record window while this page was in flight (a link was opened on this console —
            // `openRecord`), and folding a page past its gap would leave a hole in the middle of
            // the transcript. The stream task bails for the same reason; this is the coarser of the
            // two, and the check-then-fold below cannot interleave with anything.
            if Task.isCancelled || detached { return }
            noteModeRefusals(page.events)
            reducer.appendNewer(page)   // folds exactly as the live stream would (it is `after=` data)
            publishStateNow()
            guard let next = page.after else { return }   // this page reached the newest event
            cursor = next
        }
        // Still short of the tail after the whole budget: replace the window, as the server's
        // `resync` would have. Re-seeded, it is replaced wholesale, so the dropped middle leaves no
        // hole; kept, its bottom is the gap.
        await replaceWindow()
    }

    /// Act on the server's `resync` (or a catch-up out of budget), the reducer's `replaceWindow`.
    ///
    /// A reader following the tail has the loaded window dropped and rebuilt from a tail page. The
    /// cleared state is deliberately NOT published on its own — a seed usually lands in a few
    /// hundred milliseconds, and painting an empty transcript in between would flash the screen
    /// blank on what the user experiences as a plain reconnect. The stale rows stay up until the
    /// fresh page replaces them (or, if every attempt fails, until the capped cursor-less replay
    /// on the next connect does).
    ///
    /// A reader who has scrolled up (`readingHistory`) keeps the window: a fresh page under them
    /// moved what they were reading. It becomes a window opened at a record, its bottom a gap at its
    /// last seq (`newerCursor`) and the stream held off (`run()`), so scrolling down pages forward
    /// (`loadNewer`) and the jump-to-latest control takes a tail page (`jumpToLatest`).
    private func replaceWindow() async {
        guard !sessionID.isEmpty else { return }
        if let gap = reducer.replaceWindow(readerAtTail: !readingHistory) {
            newerCursor = gap
            return
        }
        await seedTailPage()
    }

    /// Force the live stream to reconnect immediately: abandons a stalled read or a backoff wait and
    /// loops again with the backoff reset. Fed by the network monitor and app foregrounding; a no-op
    /// when the loop isn't running. Idempotent — the flag is cleared at the top of each attempt.
    func reconnectNow() { kickRequested = true }

    /// Path-monitor callback: kick a reconnect only on a genuine down→up transition, so a stable
    /// network (which reports `.satisfied` once at startup) doesn't churn the live connection.
    private func noteNetworkPath(satisfied: Bool) {
        if satisfied && !netWasSatisfied { reconnectNow() }
        netWasSatisfied = satisfied
    }

    /// Backoff sleep that returns early on a reconnect kick or task cancellation, so a restored
    /// connection doesn't wait out the full exponential backoff. Sliced fine enough to feel instant.
    private func backoffSleep(ms: Int) async {
        var remaining = ms
        while remaining > 0, !Task.isCancelled, !kickRequested {
            let slice = min(remaining, 200)
            try? await Task.sleep(nanoseconds: UInt64(slice) * 1_000_000)
            remaining -= slice
        }
    }

    // Coalesce transcript publishes. A busy replay or live stream would otherwise copy the full
    // state and re-render the whole transcript PER event (≈ O(N²) over the session), pegging the
    // main actor — opening a busy session froze the app near 100% CPU. Events still fold into the
    // reducer eagerly; the rendered snapshot is pushed to the view at most ~5×/sec. (Was ~20×/sec:
    // every publish re-lays-out the streaming row and re-runs the List diff, and on iPhone that
    // cadence alone kept the CPU pegged for a whole watched turn — a top battery/heat hotspot.
    // 200ms still reads as live typing.)
    private var publishScheduled = false
    /// What of a reply that arrives in bursts is on screen (`StreamReveal`).
    @ObservationIgnored private var streamReveal = StreamReveal()
    private func scheduleStatePublish(deltaOnly: Bool = false, after delay: UInt64 = 200_000_000) {
        if !deltaOnly { pendingDeltaOnlyPublish = false }
        guard !holdsPublishes else { heldPublish = true; return }
        guard !publishScheduled else { return }
        publishScheduled = true
        pendingDeltaOnlyPublish = deltaOnly
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: delay)
            guard let self else { return }
            guard !self.holdsPublishes else { self.publishScheduled = false; self.heldPublish = true; return }
            let isDeltaOnly = self.pendingDeltaOnlyPublish
            self.pendingDeltaOnlyPublish = false
            self.publishStateNow(deltaOnly: isDeltaOnly)
        }
    }

    /// True while the iOS app is in the background (`ConsoleRegistry.setInBackground`). Streamed events
    /// still fold into the reducer, but their publishes wait: each one re-renders the whole transcript,
    /// which on a long, busy session takes seconds, and a background scene update has 10 s in all —
    /// TestFlight 0.1.261 (17217) was killed for it twice on 12-02 (0x8BADF00D scene-update, main thread
    /// in the transcript's graph update). Nobody sees the transcript there; coming back publishes once.
    @ObservationIgnored var holdsPublishes = false {
        didSet {
            guard oldValue, !holdsPublishes, heldPublish else { return }
            heldPublish = false
            publishStateNow()
        }
    }
    @ObservationIgnored private var heldPublish = false
    /// Fold one live SSE `RunEvent` into `reducer` and schedule (or synchronously flush in tests)
    /// its `state` publish, marking pure top-level `text_delta` / `thinking_delta` updates
    /// `deltaOnly` so structural chrome is untouched.
    func applyLiveStreamEvent(_ ev: RunEvent, immediatePublish: Bool = false) {
        foldQueuedBackIntoComposer(before: ev)   // salvage queued text before an interrupt drops it
        noteModeRefusals([ev])
        reducer.apply(ev)
        let isStreamingDelta = (ev.type == .textDelta || ev.type == .thinkingDelta)
            && (ev.payload["parentToolUseId"]?.stringValue ?? "").isEmpty
        if immediatePublish {
            publishStateNow(deltaOnly: isStreamingDelta)
        } else {
            scheduleStatePublish(deltaOnly: isStreamingDelta)
        }
    }

    private func publishStateNow(deltaOnly: Bool = false) {
        publishScheduled = false
        pendingDeltaOnlyPublish = false
        let trimmed = trimWindow()
        let structural = !deltaOnly || trimmed
        if structural {
            reconcileUnsent()
            structuralStateRevision &+= 1
        }
        stateRevision &+= 1
        var shown = reducer.state
        // Away from the tail nothing on screen moves with the reply, so there is nothing to spread.
        if readingHistory {
            streamReveal = StreamReveal()
        } else if streamReveal.present(&shown, onScreen: state) {
            // The step that shows a finished reply whole changes more than its text: a full publish.
            var finished = false
            if case .assistant(let reply)? = reducer.state.items.last { finished = reply.isFinalized }
            scheduleStatePublish(deltaOnly: !finished, after: StreamReveal.stepNanoseconds)
        }
        state = shown
        if structural {
            latestStructuralState = shown
            structuralRevision &+= 1
            if state.imageSizes != imageSizes { imageSizes = state.imageSizes }
            keepQuestionTranslations()
            refreshSubagentRunsIfNeeded()
        }
        clearAwaitingReplyIfSatisfied()
        reconcileReplyContext()
        placeAwaitingLandingCard()
        followPendingWaitingCard()
    }

    /// Keep each live question card's translation under its call, before the card is decided and goes.
    private func keepQuestionTranslations() {
        for a in state.pendingApprovals where a.kind == .question {
            guard let id = a.toolUseId, let t = a.translation, questionTranslations[id] != t else { continue }
            questionTranslations[id] = t
        }
    }

    private func loadQuestionTranslations() async {
        guard let cards = try? await api.questionApprovals(sessionID: sessionID) else { return }
        for (id, t) in ApprovalTranslation.byToolUse(cards) where questionTranslations[id] != t {
            questionTranslations[id] = t
        }
    }

    /// Read the session's SubAgent runs when the console opens (and any visible workflow runs): a long
    /// session's `delegate` calls can sit above the loaded tail page, so the Agents band cannot wait
    /// for a delegate call to appear in `state.items` before asking `GET /sessions/:id/subagents`.
    private func refreshSubagentRunsOnFocus() {
        let delegates = SubagentRuns.signature(items: state.items, background: state.background)
        let workflows = WorkflowRuns.signature(items: state.items, nested: state.subagentItems,
                                               background: state.background)
        subagentRunsSignature = delegates + "|" + workflows
        scheduleSubagentRunsFetch(includeWorkflows: !workflows.isEmpty)
    }

    private func refreshSubagentRunsOnReconnect() async {
        if owedWhileHidden("subagent-runs", { await $0.refreshSubagentRunsOnReconnect() }) { return }
        let workflows = WorkflowRuns.signature(items: state.items, nested: state.subagentItems,
                                               background: state.background)
        scheduleSubagentRunsFetch(includeWorkflows: !workflows.isEmpty)
    }

    private func refreshCreatedTasksOnReconnect() async {
        if owedWhileHidden("created-tasks", { await $0.refreshCreatedTasksOnReconnect() }) { return }
        await createdTasks.loadIfMissingOrFailed()
    }

    /// Read the session's SubAgent runs whenever a `delegate` call, wake turn or workflow moves in
    /// the loaded window (web parity: `useSubagentRuns`). The focus read above covers runs whose calls
    /// sit above the loaded tail page, so an empty window signature never wipes `subagentRuns` — only
    /// the server's answer does.
    private func refreshSubagentRunsIfNeeded() {
        let delegates = SubagentRuns.signature(items: state.items, background: state.background)
        let workflows = WorkflowRuns.signature(items: state.items, nested: state.subagentItems,
                                               background: state.background)
        let signature = delegates + "|" + workflows
        if workflows.isEmpty, !workflowRuns.isEmpty { workflowRuns = [:] }
        guard signature != subagentRunsSignature else { return }
        subagentRunsSignature = signature
        guard !delegates.isEmpty || !workflows.isEmpty || !subagentRunsLoaded else { return }
        scheduleSubagentRunsFetch(includeWorkflows: !workflows.isEmpty)
    }

    private func scheduleSubagentRunsFetch(includeWorkflows: Bool) {
        guard !sessionID.isEmpty else { return }
        if owedWhileHidden("subagent-runs", { $0.scheduleSubagentRunsFetch(includeWorkflows: includeWorkflows) }) { return }
        subagentRunsFetch?.cancel()
        subagentRunsFetch = Task { [weak self] in
            guard let self else { return }
            let sessionID = self.sessionID
            async let runs = self.api.sessionSubagents(sessionID: sessionID)
            async let flows: [WorkflowRunView]? = includeWorkflows ? (try? await self.api.sessionWorkflows(sessionID: sessionID)) : nil
            guard let rows = try? await runs else { return }
            let workflowRows = await flows
            guard !Task.isCancelled else { return }
            self.subagentRunsLoaded = true
            let nextRuns = Dictionary(rows.map { ($0.toolUseId, $0) }, uniquingKeysWith: { _, last in last })
            if nextRuns != self.subagentRuns { self.subagentRuns = nextRuns }
            if let workflowRows {
                let nextFlows = Dictionary(workflowRows.map { ($0.toolUseId, $0) }, uniquingKeysWith: { _, last in last })
                if nextFlows != self.workflowRuns { self.workflowRuns = nextFlows }
            }
        }
    }

    /// Stop a queued or running SubAgent run of this session and refresh the run list.
    func stopSubagentRun(runID: String) {
        guard !sessionID.isEmpty, !runID.isEmpty else { return }
        let sid = sessionID
        Task { [weak self] in
            guard let self else { return }
            try? await self.api.stopSubagentRun(sessionID: sid, runID: runID)
            self.scheduleSubagentRunsFetch(includeWorkflows: !self.workflowRuns.isEmpty)
        }
    }

    /// End the send→first-token bridge (`awaitingReply`) once the stream reports the turn `RUNNING`
    /// (the running-status branch of `showWorkingIndicator` takes over from here) or the agent's
    /// output has landed at the tail (the transcript no longer ends on the user's un-answered turn).
    /// A failed send clears it directly in `send()`; this handles the success paths.
    private func clearAwaitingReplyIfSatisfied() {
        guard awaitingReply else { return }
        var tailIsUnansweredUser = false
        if let last = state.items.last, case .user = last { tailIsUnansweredUser = true }
        if state.status == .running || !tailIsUnansweredUser { awaitingReply = false }
    }

    /// Drop the armed reply if its question was answered another way (an option was picked, an SSE
    /// `approval_resolved` arrived, or the confirmation was settled in a browser) — mirrors the web
    /// clearing replyTo when it leaves. A bar left hanging over a question that is gone is an offer
    /// to answer nothing.
    private func reconcileReplyContext() {
        guard let reply = replyContext else { return }
        switch reply.target {
        case .approval(let id):
            if !state.pendingApprovals.contains(where: { $0.id == id }) { replyContext = nil }
        case .ownerConfirmation(let waiting):
            // `isOpen` and not `answerable`, deliberately: a read that has not come back leaves the
            // standing `unread`, which is "this device cannot say" rather than "there is nothing to
            // answer". Disarming on that would throw away a reason somebody is in the middle of
            // typing because one poll failed.
            let standing = OwnerConfirmations.standing(ownerConfirmation, sessionID: sessionID,
                                                       requestID: waiting.requestId)
            if !OwnerConfirmations.isOpen(standing) { replyContext = nil }
        case .evidenceDecision(let row):
            // The same rule the confirmation's branch follows, read off the version's own standing:
            // a version that has left the read was answered elsewhere or displaced by a newer one,
            // and a bar left hanging over it is an offer to answer nothing. A read that has not come
            // back leaves the standing `unread` — "this device cannot say" rather than "there is
            // nothing to answer" — so a reason somebody is mid-sentence over is not thrown away by
            // one failed poll.
            let standing = evidenceStanding(row.taskId, row.evidenceRevision)
            if !EvidenceDecisions.holdsReply(standing) { replyContext = nil }
        case .planChange, .ownerItem, .mainCheckoutAsk:
            // Nothing answers either of these another way: no call is pending on them, so there is
            // no question that can go out from under the reader mid-sentence — and a sentence about
            // an item that has since moved is still one the coordinator can act on. They stay armed
            // until they are sent or the bar is dismissed.
            break
        }
    }

    // MARK: - scroll-up history paging (web parity: AgentView's loadOlder)

    /// True while an older-history fetch is in flight — the single-flight guard.
    private(set) var loadingOlder = false
    /// One-shot scroll anchor: set on each successful prepend to the id of the row that was the
    /// window's first BEFORE older rows grew above it. The transcript consumes it on the next
    /// `stateRevision` bump and re-pins that row, holding what the user was reading steady (web
    /// keeps `scrollTop` constant in a layout effect; SwiftUI's List needs an explicit scrollTo).
    private var prependAnchorID: String?

    /// True while the reader has scrolled up off the live tail — fed by `TranscriptView`'s
    /// `atBottom`. It gates the window cap, and whether a window the stream cannot resume is swapped
    /// for a tail page or kept under the reader (`replaceWindow`).
    private var readingHistory = false

    /// Tell the console whether the reader is up in the history rather than pinned at the live tail.
    ///
    /// The cap trims the HEAD of the window, which is the mirror image of the prepend jump
    /// `prependAnchorID` exists to compensate for: doing it while the reader is up there would pull
    /// rows out from under them. Pinned at the bottom it is invisible — the view re-pins to the tail
    /// on every publish anyway, and the dropped rows are a thousand items above the viewport.
    ///
    /// Coming back down is also the moment to reclaim what a long scroll-up run paged in: `loadOlder`
    /// grows the window a page at a time, and on an IDLE session the only publishes are that method's
    /// own — which skip the cap by design — so without enforcing it here the window would stay over
    /// the ceiling until the next streamed event. Deliberately not guarded on a change of value: the
    /// transcript re-asserts "pinned at the tail" whenever it appears or switches session, and each
    /// of those is a legitimate place to enforce the cap. A call under the ceiling costs one compare.
    ///
    /// The trim is published a turn later, not from the call: the call comes from inside the
    /// transcript's own update, and a publish there lands between the scroll that same update asks for
    /// next (`onAppear`, a session switch) and the List update that makes it — so that scroll's index
    /// path is picked from rows the trim is about to remove (see `TranscriptView.heldScroll`).
    func setReadingHistory(_ reading: Bool) {
        readingHistory = reading
        guard !reading else { return }
        Task { @MainActor [weak self] in
            guard let self, !self.readingHistory, !self.holdsPublishes, self.trimWindow() else { return }
            self.publishStateNow()
        }
    }

    /// Enforce `maxWindowItems`, unless the reader is up in the history (see `setReadingHistory`) or
    /// a page is being grafted onto the head right this moment — trimming inside `loadOlder` would
    /// throw away the fetch it just made.
    ///
    /// Gated to the same OS floor as `TranscriptView.canPageOlder`: below it the load-earlier row is
    /// never offered at all, so a trimmed row would be one the reader could never get back.
    @discardableResult
    private func trimWindow() -> Bool {
        guard #available(iOS 18, macOS 15, *) else { return false }
        guard !readingHistory, !loadingOlder else { return false }
        return reducer.trimOlder(keeping: Self.maxWindowItems, slack: Self.windowTrimSlack)
    }

    /// Consume the pending prepend anchor (nil when the last publish wasn't a prepend).
    func takePrependAnchor() -> String? {
        defer { prependAnchorID = nil }
        return prependAnchorID
    }

    /// Pull the next older history page and graft it above the loaded window. Triggered by the
    /// transcript's load-earlier row scrolling into view; no-op while a fetch is already in
    /// flight, when the whole history is loaded (`hasMoreOlder` false), or before a window
    /// cursor exists. A failed fetch is silent — scrolling re-triggers it.
    func loadOlder() async {
        guard !loadingOlder, !sessionID.isEmpty,
              state.hasMoreOlder, let before = state.oldestSeq else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        guard let page = try? await api.eventPage(sessionID: sessionID,
                                                  before: before, limit: Self.olderPage) else { return }
        let anchor = reducer.state.items.first?.id
        noteModeRefusals(page.events)
        reducer.prependOlder(page)
        // Re-pin only when rows actually grew above the old first row (id unchanged ⇒ nothing
        // prepended — e.g. the cursor hit the start — and yanking the scroll would be wrong).
        if let anchor, reducer.state.items.first?.id != anchor { prependAnchorID = anchor }
        publishStateNow()
    }

    // MARK: - a link to one record (`SessionRecordLink`; web parity: WorkspaceView's `?at=`)

    /// The record a link asked this console to open at, not yet followed. `run()` opens on it in place
    /// of the tail; a console already streaming follows it at once (`openRecord`).
    private var pendingRecord: String?
    private var structuralSnapshot: StructuralSnapshot {
        let rev = structuralRevision
        if let cached = structuralSnapshotCache, cached.revision == rev {
            return cached
        }
        let state = structuralState
        var byID: [String: UserBubble] = [:]
        for item in state.items {
            if case .user(let b) = item { byID[b.id] = b }
        }
        let built = StructuralSnapshot(
            revision: rev,
            userBubblesByID: byID,
            hasMoreOlder: state.hasMoreOlder)
        structuralSnapshotCache = built
        return built
    }

    /// O(1) user-turn lookup keyed on `structuralRevision` so sticky-question chrome never walks
    /// `state.items` or observes per-token streaming deltas.
    func userBubble(id: String) -> UserBubble? {
        structuralSnapshot.userBubblesByID[id]
    }

    /// Whether the load-earlier control is offered for this console (same OS floor as
    /// `TranscriptView.canPageOlder` and `trimWindow()`).
    var canPageOlder: Bool {
        guard #available(iOS 18, macOS 15, *) else { return false }
        return structuralSnapshot.hasMoreOlder
    }

    /// Non-nil exactly while the loaded window stops short of the tail: the `after=` cursor of the page
    /// newer than it. The live stream is held off meanwhile — what it streams belongs past the gap, not
    /// at the bottom of this window — until paging down (`loadNewer`) or jumping (`jumpToLatest`)
    /// brings the window back to the latest event.
    private(set) var newerCursor: Int?
    /// Whether the loaded window stops short of the tail (see `newerCursor`).
    var detached: Bool { newerCursor != nil }
    /// True while a newer page is in flight — the single-flight guard of `loadNewer`.
    private(set) var loadingNewer = false
    /// True while `jumpToLatest` re-seeds from the tail, so a newer page landing meanwhile is dropped.
    private var jumpingToLatest = false
    /// The record's row for the transcript to scroll to. Its own request, apart from `scrollRequest`:
    /// reaching it means leaving the live tail, which the view says outright before it scrolls.
    private(set) var recordRequest: ScrollRequest?
    /// The row of the record a link opened, marked for a moment once the transcript has scrolled to it.
    private(set) var highlightedRowID: String?
    /// True when `highlightedRowID` was triggered by an in-session find jump (warm amber flash)
    /// rather than a record deep link (brand tint).
    private(set) var highlightIsFind = false
    private var highlightGeneration = 0

    /// Open this console at one record of its session — a link that named it. Held until the stream
    /// starts when the console is not streaming yet; followed at once when it is.
    func openRecord(_ record: String) {
        guard !isDraft, !sessionID.isEmpty else { return }
        pendingRecord = record
        guard streamTask != nil else { return }
        Task { [weak self] in await self?.followPendingRecord() }
    }

    /// Follow the pending record: read the page around it, then scroll to it where the window already
    /// holds it, or make that page the window when it is elsewhere in the history. Answers whether the
    /// window is placed at the record — false when nothing was pending, or when the record is not this
    /// session's, in which case the console opens as it would have anyway, with a note saying so.
    @discardableResult
    private func followPendingRecord() async -> Bool {
        guard let record = pendingRecord, !sessionID.isEmpty else { return false }
        pendingRecord = nil
        // Like the tail seed, this page gates the first paint (a link opens ON it), so it fails
        // fast rather than waiting out a dead socket — `showTransientStatus` names the record as
        // not found and the stream's capped replay paints the tail behind it.
        guard let page = try? await api.eventPageAround(sessionID: sessionID, record: record,
                                                        limit: Self.tailPage,
                                                        timeout: Self.pageTimeout),
              let anchor = page.anchor else {
            showTransientStatus(SessionRecordLink.Copy.notFound)
            return false
        }
        let window = reducer.state
        if anchor.kind == "marker" {
            if let existing = markerIndex.marker(id: anchor.id),
               let cardID = resolvedMarkerRowID(existing) {
                markRow(cardID)
                return true
            }
        } else if let anchorSeq = anchor.seq ?? anchor.afterSeq?.seqValue,
                  let oldest = window.oldestSeq, anchorSeq >= oldest, anchorSeq <= window.maxSeq {
            markRecord(anchor, page: page)
            return true
        }
        // Elsewhere in the history: the page becomes the window. Held off the stream first, so a read
        // still in flight cannot fold live events onto the end of a window they do not follow.
        newerCursor = page.after
        reconnectNow()
        noteModeRefusals(page.events)
        liveTailPlacements.removeAll()
        reducer.applyRecordPage(page)
        initialPageLoaded = true
        publishStateNow()
        markRecord(anchor, page: page)
        return true
    }

    /// The item a record link or a search hit last asked for. A fold over the turns Orbit opened
    /// (`OrbitExchangeFoldView`) that holds it opens the way down to it, as a steps line's row is
    /// scrolled to in its stead.
    private(set) var revealedItemID: String?

    /// The project's dependency graph, for the task tree a group of folded Orbit turns opens to. Read
    /// once, and only once a group is opened (`wantExchangeTree`): a conversation nobody opens a group
    /// in costs no request.
    private(set) var exchangeGraph: ProjectDependencyGraph?
    @ObservationIgnored private var exchangeGraphRevision = 0
    @ObservationIgnored private var exchangeUpstreamCache: (revision: Int, lookup: ExchangeTreeLookup)?
    private var exchangeGraphAsked = false

    /// Cached `OrbitExchangeFold.upstream(from: exchangeGraph)` for expanded exchange groups; reads
    /// `exchangeGraph` so SwiftUI still observes its arrival once requested.
    var exchangeUpstream: ExchangeTreeLookup {
        let graph = exchangeGraph
        if let cached = exchangeUpstreamCache, cached.revision == exchangeGraphRevision { return cached.lookup }
        let lookup = OrbitExchangeFold.upstream(from: graph)
        exchangeUpstreamCache = (exchangeGraphRevision, lookup)
        return lookup
    }

    func wantExchangeTree(projectID: String?) {
        guard !exchangeGraphAsked, let projectID, !projectID.isEmpty else { return }
        exchangeGraphAsked = true
        Task { @MainActor [weak self, api] in
            let graph = try? await api.projectDependencyGraph(projectID)
            guard let self else { return }
            self.exchangeGraphRevision &+= 1
            self.exchangeGraph = graph
        }
    }

    /// Resolve the rendered row ID for a `TimelineMarker` in the current window, or nil if its
    /// control-plane card has not yet been hydrated into `placedDecisionCards`.
    private func resolvedMarkerRowID(_ marker: TimelineMarker) -> String? {
        let index = markerIndex
        if let matched = placedDecisionCards.first(where: { index.marker(for: $0.kind)?.id == marker.id }) {
            return matched.id
        }
        if let matchedMode = permissionModeCards.first(where: { index.marker(for: $0.kind)?.id == marker.id }) {
            return matchedMode.id
        }
        if let targetID = marker.targetCardID,
           (placedDecisionCards + permissionModeCards).contains(where: { $0.id == targetID }) {
            return targetID
        }
        return nil
    }

    /// Scroll to a concrete rendered row id (from a `?around=<markerId>` jump).
    private func markRow(_ rowID: String) {
        highlightIsFind = false
        scrollTick += 1
        recordRequest = ScrollRequest(rowID: rowID, tick: scrollTick)
    }

    /// Follow a `?around=<markerId>` jump whose control-plane card arrived after the page landed.
    private func followPendingMarkerFocus() {
        guard let markerID = pendingMarkerFocusID,
              let marker = markerIndex.marker(id: markerID),
              let cardRowID = resolvedMarkerRowID(marker) else { return }
        pendingMarkerFocusID = nil
        markRow(cardRowID)
    }

    /// Ask the transcript to scroll to the record, marker, or timestamp's row. The row is found as
    /// the transcript draws it (`TranscriptRows.build`), so a tool call folded into a run is reached
    /// through the run's row and a marker lands on its hydrated card row.
    private func markRecord(_ anchor: TranscriptAnchor, page: EventPage) {
        let state = reducer.state
        if anchor.kind == "marker" {
            let marker = markerIndex.marker(id: anchor.id) ?? page.markers.first { $0.id == anchor.id }
            if let marker, let cardRowID = resolvedMarkerRowID(marker) {
                pendingMarkerFocusID = nil
                markRow(cardRowID)
                return
            }
            // Control-plane card may still be hydrating: remember the marker id so it focuses once
            // hydrated, and scroll near its seq/head immediately so the reader sees its context.
            pendingMarkerFocusID = anchor.id
        }
        let rows = TranscriptRows.build(state: state, statusCards: localStatusCards, canPageOlder: canPageOlder,
                                        showWorkingIndicator: false,
                                        decisionCards: placedDecisionCards + permissionModeCards,
                                        detached: detached, liveBlockerIDs: liveBlockerCardIDs,
                                        conversationCreatedAt: conversationCreatedAt)
        if let itemID = TranscriptRecordAnchor.itemID(for: anchor, page: page.events, in: state.items) {
            highlightIsFind = false
            revealedItemID = itemID
            scrollTick += 1
            recordRequest = ScrollRequest(rowID: TranscriptRecordAnchor.rowID(containing: itemID, in: rows) ?? itemID,
                                          tick: scrollTick)
        } else if let headRow = rows.first(where: { $0.tracksViewport }) {
            markRow(headRow.id)
        }
    }

    /// Search this session's entire persisted history on the server (`GET /sessions/:id/events/search`).
    func searchEvents(query: String) async throws -> EventSearchResponse {
        guard !sessionID.isEmpty else { return EventSearchResponse(q: query, total: 0, hits: []) }
        return try await api.searchSessionEvents(sessionID: sessionID, q: query, limit: SessionFindLogic.searchLimit)
    }

    /// Jump to an event by its durable `seq` (in-session find): pages older (or newer, when detached)
    /// until `seq` sits inside the loaded window, opens any folded row containing it, scrolls to it,
    /// and flashes the row. Returns the target row id so the find UI can paint the current highlight.
    @discardableResult
    func jumpToSeq(_ seq: Int) async -> String? {
        guard !sessionID.isEmpty else { return nil }
        for _ in 0..<SessionFindLogic.maxLoadPages {
            guard let oldest = reducer.state.oldestSeq, seq < oldest, reducer.state.hasMoreOlder else { break }
            let before = oldest
            await loadOlder()
            if reducer.state.oldestSeq == before { break }
        }
        for _ in 0..<SessionFindLogic.maxLoadPages {
            guard detached, seq > reducer.state.maxSeq else { break }
            let before = reducer.state.maxSeq
            await loadNewer()
            if reducer.state.maxSeq == before { break }
        }
        let current = reducer.state
        guard let itemID = TranscriptRecordAnchor.itemID(forSeq: seq, in: current.items) else { return nil }
        highlightIsFind = true
        revealedItemID = itemID
        let rows = TranscriptRows.build(state: current, statusCards: localStatusCards, canPageOlder: false,
                                        showWorkingIndicator: false,
                                        decisionCards: placedDecisionCards + permissionModeCards,
                                        conversationCreatedAt: conversationCreatedAt)
        let rowID = TranscriptRecordAnchor.rowID(containing: itemID, in: rows) ?? itemID
        scrollTick += 1
        recordRequest = ScrollRequest(rowID: rowID, tick: scrollTick)
        return rowID
    }

    /// Scroll the transcript to an Agent's block, from the session's list of Agents: its own row, or the
    /// group it was drawn in. One the loaded window no longer holds is left where it is.
    func revealAgent(_ toolUseID: String) {
        let state = reducer.state
        guard state.items.contains(where: { $0.id == toolUseID }) else { return }
        revealedItemID = toolUseID
        let rows = TranscriptRows.build(state: state, statusCards: localStatusCards, canPageOlder: canPageOlder,
                                        showWorkingIndicator: false,
                                        decisionCards: placedDecisionCards + permissionModeCards,
                                        detached: detached, liveBlockerIDs: liveBlockerCardIDs,
                                        conversationCreatedAt: conversationCreatedAt)
        scrollTick += 1
        recordRequest = ScrollRequest(rowID: TranscriptRecordAnchor.rowID(containing: toolUseID, in: rows) ?? toolUseID,
                                      tick: scrollTick)
    }

    /// Whether the loaded conversation holds a bg_run job's card: its opened Background row offers Go to card.
    func hasJobCard(_ jobID: String) -> Bool {
        BgJobCard.card(forJob: jobID, in: reducer.state.items) != nil
    }

    /// Scroll the transcript to a bg_run job's card, from its opened Background row's Go to card: the call
    /// whose receipt names the job. Whether there was one to scroll to.
    @discardableResult
    func revealJob(_ jobID: String) -> Bool {
        guard let cardID = BgJobCard.card(forJob: jobID, in: reducer.state.items) else { return false }
        revealAgent(cardID)
        return true
    }

    /// The owner's stop of one running bg_run job (R3): its end arrives as the job's terminal report.
    func stopJob(_ jobID: String) async throws {
        try await api.stopBackgroundJob(sessionID: sessionID, jobID: jobID)
    }

    /// What a bg_run job's card reads, by job id (`JobCardView`): the Background list's rows, the wake
    /// turns loaded and those still queued, and the two routes it asks.
    func jobCardHost(place: String?) -> JobCardHost {
        var procs: [String: BackgroundProc] = [:]
        for proc in state.background where proc.kind == "job" { procs[proc.id] = proc }
        var dontSend: [String: @MainActor () -> Void] = [:]
        for bubble in state.queued where !bubble.steer {
            // A steer is on its way into the running turn and cannot be withdrawn: only a queued wake has a Don't send.
            for jobID in BgJobCard.queuedWake(bubble)?.jobIds ?? [] {
                dontSend[jobID] = { [weak self] in Task { await self?.cancelQueued(bubble) } }
            }
        }
        let api = self.api
        let sessionID = self.sessionID
        return JobCardHost(procs: procs, wakes: jobWakes, dontSend: dontSend,
                           live: isLive, place: place, consoleID: ObjectIdentifier(self),
                           tail: { try await api.backgroundJobTail(sessionID: sessionID, jobID: $0) },
                           stop: { try await api.stopBackgroundJob(sessionID: sessionID, jobID: $0) })
    }

    /// The objects this conversation's create rows draw as cards: read off the loaded results, plus what a
    /// row read off a result it fetched whole (`noteCreatedLinks`). A reply's lone link to one stays a link.
    @ObservationIgnored private var createdLinkKeysCache: (revision: Int, keys: Set<String>)?
    private var lateCreatedLinkKeys: Set<String> = []
    var createdLinkKeys: Set<String> {
        if let cached = createdLinkKeysCache, cached.revision == structuralStateRevision {
            return cached.keys.union(lateCreatedLinkKeys)
        }
        let keys = ToolReceiptLinks.createdKeys(in: state.items)
        createdLinkKeysCache = (structuralStateRevision, keys)
        return keys.union(lateCreatedLinkKeys)
    }
    func noteCreatedLinks(_ keys: [String]) {
        let missing = keys.filter { !createdLinkKeys.contains($0) }
        if !missing.isEmpty { lateCreatedLinkKeys.formUnion(missing) }
    }

    @ObservationIgnored private var jobWakesCache: (revision: Int, wakes: [String: [BgJobCard.WakeSeen]])?
    private var jobWakes: [String: [BgJobCard.WakeSeen]] {
        if let cached = jobWakesCache, cached.revision == structuralStateRevision { return cached.wakes }
        let wakes = BgJobCard.wakes(state.items)
        jobWakesCache = (structuralStateRevision, wakes)
        return wakes
    }

    /// Each SubAgent end turn loaded, by run id: its card draws the end and keeps the block the agent read
    /// (`SubagentCardEnd.wakes`), so the turn itself draws nothing.
    @ObservationIgnored private var subagentWakesCache: (revision: Int, wakes: [String: SubagentCardEnd.WakeSeen])?
    var subagentWakes: [String: SubagentCardEnd.WakeSeen] {
        if let cached = subagentWakesCache, cached.revision == structuralStateRevision { return cached.wakes }
        let wakes = SubagentCardEnd.wakes(state.items)
        subagentWakesCache = (structuralStateRevision, wakes)
        return wakes
    }

    /// Each SubAgent end turn still on the queue, by run id: its card says the agent has not read it yet,
    /// and its `Don't send` takes the turn off the queue, as the queue's own Cancel did.
    @ObservationIgnored private var subagentQueuedWakesCache: (revision: Int, wakes: SubagentQueuedWakes)?
    var subagentQueuedWakes: SubagentQueuedWakes {
        if let cached = subagentQueuedWakesCache, cached.revision == structuralStateRevision { return cached.wakes }
        var out: [String: @MainActor () -> Void] = [:]
        for bubble in state.queued {
            for runId in SubagentCardEnd.queuedWake(bubble)?.runIds ?? [] {
                out[runId] = { [weak self] in Task { await self?.cancelQueued(bubble) } }
            }
        }
        let wakes = SubagentQueuedWakes(dontSend: out, consoleID: ObjectIdentifier(self))
        subagentQueuedWakesCache = (structuralStateRevision, wakes)
        return wakes
    }

    /// The transcript scrolled to the record's row: mark it for a moment, and consume the request so a
    /// transcript appearing again later does not jump back to it.
    func recordRequestFollowed(_ request: ScrollRequest) {
        recordRequest = nil
        highlightedRowID = request.rowID
        highlightGeneration += 1
        let generation = highlightGeneration
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 2_400_000_000)
            guard let self, self.highlightGeneration == generation else { return }
            self.highlightedRowID = nil
        }
    }

    /// Pull the page just newer than a window opened at a record as the reader nears its bottom — the
    /// mirror of `loadOlder`. The page that reaches the latest event closes the gap, and the stream loop,
    /// holding off until then, resumes from it.
    func loadNewer() async {
        guard !loadingNewer, !jumpingToLatest, !sessionID.isEmpty, let after = newerCursor else { return }
        loadingNewer = true
        defer { loadingNewer = false }
        guard let page = try? await api.eventPageAfter(sessionID: sessionID, after: after,
                                                       limit: Self.olderPage),
              !jumpingToLatest, newerCursor == after else { return }
        noteModeRefusals(page.events)
        reducer.appendNewer(page)
        newerCursor = page.after
        publishStateNow()
    }

    /// Trade a window opened at a record for the tail: the latest message is past the gap, so the window
    /// is re-seeded from a tail page — still off the stream until that page has landed — and the stream
    /// resumes from it.
    func jumpToLatest() async {
        guard detached, !jumpingToLatest else { return }
        jumpingToLatest = true
        defer { jumpingToLatest = false }
        reducer.resetForResync()
        await seedTailPage()
        newerCursor = nil
        publishStateNow()
    }

    /// The untrimmed payload of one event, for a tool card whose call/result the server clipped to
    /// a preview (`APIClient.maxEventPayload`). The card asks for this only when the user expands
    /// it, so a big Read output or Write body crosses the network only if someone opens it. nil on
    /// failure — the card keeps showing the preview it already has.
    func fullPayload(seq: Int) async -> JSONValue? {
        guard !sessionID.isEmpty else { return nil }
        return try? await api.eventFull(sessionID: sessionID, seq: seq).payload
    }

    // MARK: composer

    /// The status that drives send decisions: the stream status, upgraded to the server's
    /// terminal status when the stream missed the (un-replayable) terminal transition.
    var sessionStatus: RunStatus { ComposerLogic.reconcileStatus(stream: state.status, server: serverStatus) }

    /// A new account's welcome card stands over this draft (docs/mocks/new-user-onboarding): the empty
    /// composer says what to write. Set by the page drawing the card.
    var welcomes = false
    /// Bumped to ask the composer to take focus (`fillFromWelcome`).
    var focusRequests = 0

    // MARK: prompt optimizer (docs/prompt-optimizer-design.md, board docs/mocks/prompt-optimizer)

    /// The composer's optimizer: the press in flight, the suggestion, the failure line, and what Use
    /// put in the box (for Undo, `skipTranslation` and `optimizedTranslation`). Every rule is `PromptOptimizerState`'s.
    var promptOptimizer = PromptOptimizerState()
    @ObservationIgnored private var optimizeTask: Task<Void, Never>?

    /// ✦ Optimize pressed (frame 2): the draft goes to the server with this session — or, for a new
    /// session, the workspace picked. Pressed while busy (frame 3), it cancels. Nothing in the box
    /// changes until Use.
    func optimizePrompt() {
        if promptOptimizer.isOptimizing { cancelOptimizePrompt(); return }
        let draft = composerText
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        promptOptimizer.start(draft: draft)
        let request = PromptOptimizationRequest(draft: String(trimmed.prefix(ComposerLogic.maxPromptChars)),
                                                sessionId: isDraft ? nil : sessionID,
                                                workspaceId: isDraft ? draftAgent?.id : nil,
                                                replyingTo: replyContext?.optimizerContext)
        let api = self.api
        optimizeTask?.cancel()
        optimizeTask = Task { [weak self] in
            do {
                let result = try await api.optimizePrompt(request)
                guard !Task.isCancelled, let self else { return }
                self.promptOptimizer.succeeded(result)
            } catch {
                guard !Task.isCancelled, let self else { return }
                self.promptOptimizer.failedNow()
            }
        }
    }

    /// The busy button pressed again: the press is dropped, the draft is as it was.
    func cancelOptimizePrompt() {
        optimizeTask?.cancel()
        optimizeTask = nil
        promptOptimizer.cancel()
    }

    /// Try again (frame 4's, or frame 6's failure line): the box's draft as it is now goes out again.
    func retryOptimizePrompt() {
        promptOptimizer.dismiss()
        optimizePrompt()
    }

    /// × / Esc: the card (or the failure line) goes; the draft is kept.
    func dismissOptimization() {
        promptOptimizer.dismiss(current: composerText)
    }

    /// Use, or Edit, then use: the suggestion replaces the draft (attachments stay). Edit, then use
    /// also puts the caret in the box; on a phone that is the only difference.
    func useOptimization(edit: Bool) {
        guard let text = promptOptimizer.use(current: composerText) else { return }
        composerText = text
        if edit { focusRequests += 1 }
    }

    /// Frame 5's Undo: the owner's own draft comes back.
    func undoOptimization() {
        guard let draft = promptOptimizer.undo(current: composerText) else { return }
        composerText = draft
    }

    /// A first message picked on the welcome card: into the composer, to be read, changed and sent
    /// there. Nothing is sent.
    func fillFromWelcome(_ example: String) {
        composerText = example
        focusRequests &+= 1
    }

    var availability: SendAvailability {
        // Nothing on the machine runs the draft (board new-session-usable-default ④): it would only be refused.
        if placementBlocked || draftCantRun { return .blocked }
        return isDraft ? .sendNow
                : ComposerLogic.availability(status: sessionStatus, capabilities: sendCapabilities)
    }

    /// The account's managed runner, handed in by the registry (`ConsoleRegistry.managedRunner`).
    @ObservationIgnored weak var managedRunner: ManagedRunnerModel?

    /// The managed runner as this console sees it (docs/managed-runner-design.md): nil unless its
    /// runner is the managed one, and always nil without the capability (`ManagedRunnerLogic.console`).
    var managed: ManagedRunnerConsole? {
        managedRunner?.console(runnerID: runnerID,
                               agentID: draftAgent?.id ?? agentID, isDraft: isDraft)
    }

    /// The session's capabilities as sending acts on them: a managed runner that is asleep or on its
    /// way up has a resume queued for it rather than refused as offline (`ManagedRunnerLogic.sendCapabilities`).
    private var sendCapabilities: SessionCapabilities? {
        ManagedRunnerLogic.sendCapabilities(serverCapabilities, acceptsWork: managed?.display.acceptsWork == true)
    }

    /// Work for a managed runner that is not up asks it to wake: read its state now rather than at
    /// the next poll, so the console says it is waking.
    private func managedWorkSent() {
        // Up is the managed status's own READY: a runner that has just gone to sleep still reads
        // online until its last heartbeat goes stale, while its status already says it sleeps.
        guard let managed, managed.display.kind != .available, let managedRunner else { return }
        Task { await managedRunner.load() }
    }

    /// Explanation shown at the composer when a newer server says this session cannot accept a
    /// message. Question replies use the approval channel rather than POST /turns, so they remain
    /// available while a run is ending.
    var sendBlockedMessage: String? {
        guard !isDraft, replyContext == nil else { return nil }
        return ComposerLogic.blockedMessage(status: sessionStatus, released: serverReleased,
                                            capabilities: sendCapabilities)
    }

    /// Heartbeat-derived denials can change without the transcript changing. The composer exposes
    /// a small retry affordance for these reasons; send() also refreshes before every terminal
    /// resume attempt so a stale RUNNER_OFFLINE snapshot can never authorize or deny the POST.
    var canRefreshBlockedSend: Bool {
        switch serverCapabilities?.resumeBlockedReason {
        case .ending, .noRunner, .runnerOffline: return true
        default: return false
        }
    }

    /// Non-terminal session → composer config edits apply immediately (see `applyConfig`). A draft
    /// has no session to PATCH, so it's never "live": the picked pills ride along in createSession.
    var isLive: Bool { isDraft ? false : ComposerLogic.isLive(status: sessionStatus) }

    var canSend: Bool {
        guard !sending, !waitingForUploads else { return false }
        // One first message at a time: one that reads Not sent is retried or put back first.
        guard draftPending == nil else { return false }
        guard !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || canSendAttachmentsAlone || replyContext?.target.sendsAlone == true else { return false }
        if replyContext != nil { return true }   // a question reply always sends (deny+message)
        // A key with no model starts nothing until one is added (docs/mocks/provider-key-no-models ③).
        if noModelsKey != nil { return false }
        return availability != .blocked
    }

    /// Whether what's staged can go out with no text at all — web parity (`!!text.trim() ||
    /// readyImages.length > 0`): a screenshot on its own is a perfectly good message, and the
    /// runner builds an image-only user turn for it (no text block). That holds for a draft too:
    /// POST /sessions takes attachments alone as the opening message. A question reply keeps the
    /// text-is-required rule, since its deny+message channel carries text only; an owner item or
    /// request talked about does not (`Target.sendsAttachmentsAlone`). `send` also
    /// excludes a bare `!`, which is a shell no-op rather than a message. A new wiki chat opens with
    /// the owner's words, so its files never go alone (contract `chat.create`).
    private var canSendAttachmentsAlone: Bool {
        (replyContext == nil || replyContext?.target.sendsAttachmentsAlone == true)
            && !pendingAttachments.isEmpty && wikiChat?.create == nil
    }

    /// Whether the session's turn is running now. The stream says so only to a console that was open when
    /// the turn started (no stored event does), so one opened mid-turn goes by the server's record, until
    /// the stream ends the turn: a record read before that must not keep it running.
    var turnRunning: Bool {
        if state.status == .running { return true }
        return serverStatus == .running && !state.status.isTerminal && !detached && TurnHead.newestIsOpen(state)
    }

    /// Whether to show a "working" row at the transcript tail: the agent owes a response it hasn't
    /// begun to stream. This fills the send→first-token gap where the message page would otherwise
    /// look inert — the native port of web's "Waiting for the agent…" note (AgentView.tsx),
    /// generalized to follow-ups on an existing session. Shown while a turn is in flight — `sending`
    /// covers the POST round-trip, `awaitingReply` bridges to the live `RUNNING` status, and
    /// `turnRunning` covers the rest — and suppressed the moment the tail already
    /// animates on its own (a streaming assistant/thinking block or a running tool) or an approval
    /// card is pending, since each of those already signals the state.
    var showWorkingIndicator: Bool {
        computesWorkingIndicator(for: state)
    }

    private func computesWorkingIndicator(for state: TranscriptState) -> Bool {
        guard !isDraft else { return false }
        // Held for the Claude region, nothing is working on its message (web parity).
        guard !regionHeld else { return false }
        guard sending || awaitingReply || turnRunning else { return false }
        guard state.pendingApprovals.isEmpty else { return false }
        // Nothing works under a message the server has not taken yet.
        guard !state.tailIsSending else { return false }
        guard let last = state.items.last else { return true }   // empty transcript → a reply is owed
        switch last {
        case .assistant(let b): return b.isFinalized
        case .thinking(let b):  return b.isFinalized
        case .toolCall(let c):  return c.status != .running
        case .user, .interrupt, .error, .authError, .autoRetry, .orbitModelsStop, .notice, .diagnostic, .mainCheckout, .engineSwitch: return true   // the agent still owes a reply
        }
    }

    // What we believe the server's stored config is — set on load, updated after each push.
    // A picker's onChange fires even when loadContext adopts the server's value programmatically;
    // without this the adopted value would echo straight back as a PATCH, and every live PATCH
    // costs the session something — a control frame at least, and a re-spawn when the change is
    // one only a new process can carry (see `applyConfig`). So we only push genuine user edits.
    private var syncedConfig: (model: String, permissionMode: String, effort: String,
                               fastMode: Bool)?

    func adoptRunnerSnapshot(_ runner: Runner) {
        runnerName = RunnerPageFormat.displayName(runner)
        runnerTeamShared = runner.teamShared
        runnerActiveSessions = runner.activeSessions
        runnerMaxConcurrent = runner.maxConcurrent
        runnerRegion = runner.region
        runnerOnline = runner.online
        runnerHeartbeatLeaseOwner = runner.heartbeatLeaseOwner
        runnerHeartbeatDraining = runner.heartbeatDraining
        runnerPlanUsage = runner.planUsage
        modelCatalog = runner.modelCatalog
        runtimeDefaultModels = runner.runtimeDefaultModels
        runnerEngines = runner.engines
        runnerAntigravity = runner.antigravity
        runnerLastHeartbeatAt = runner.lastHeartbeatAt
        runnerVersion = runner.version
        runnerInstall = runner.install
        runnerAgentFix = runner.agentFix
        runnerCapabilities = runner.capabilities
        runnerRunsAsRoot = runner.runsAsRoot
    }

    private func clearRunnerSnapshot() {
        runnerTeamShared = nil
        runnerActiveSessions = nil
        runnerMaxConcurrent = nil
        runnerRegion = nil
        runnerOnline = nil
        runnerHeartbeatLeaseOwner = nil
        runnerHeartbeatDraining = nil
        runnerPlanUsage = nil
        modelCatalog = nil
        runtimeDefaultModels = nil
        runnerEngines = nil
        runnerAntigravity = nil
        runnerLastHeartbeatAt = nil
        runnerVersion = nil
        runnerInstall = nil
        runnerAgentFix = nil
        runnerCapabilities = nil
        runnerRunsAsRoot = nil
    }

    /// Reset admission must fail closed on a transient runner-list failure. Keep the ordinary
    /// plan/model snapshot for the composer, but do not let an old lease make a credit spendable.
    private func clearCodexResetAdmission() {
        runnerOnline = nil
        runnerHeartbeatLeaseOwner = nil
        runnerHeartbeatDraining = nil
    }

    /// GET /runners for the read a console makes when it opens, tried three times before giving up,
    /// as `seedTailPage` is. One transient failure (common on mobile) used to leave the model menu
    /// on raw ids and the plan-usage gauge missing for as long as the console stayed open.
    private func fetchRunners() async -> [Runner]? {
        for attempt in 0..<3 {
            if let rows = try? await api.runners() { return rows }
            if attempt < 2 { try? await Task.sleep(nanoseconds: UInt64(300 * (attempt + 1)) * 1_000_000) }
        }
        return nil
    }

    /// Re-read this session's runner row: on a reconnect (`run()`), and once a minute while the
    /// console streams (`runnerPollTask`). A failed read keeps what is on screen and fails the reset
    /// admission closed, as `loadContext`'s does.
    private func refreshRunner() async {
        guard let runnerID else { return }
        if owedWhileHidden("runner", { await $0.refreshRunner() }) { return }
        guard let rows = try? await api.runners() else {
            clearCodexResetAdmission()
            return
        }
        onRunnersRead(rows)
        fleetKnowsCursor = rows.contains(where: CursorRuntime.runnerKnows)
        let runner = rows.first(where: { $0.id == runnerID })
        if let runner { adoptRunnerSnapshot(runner) } else { clearRunnerSnapshot() }
        applySlashItems(from: runner)
    }

    /// Load the footer context once: the owning agent's name + the runner's plan usage, and
    /// adopt the session's stored model/permission/effort so the pills show its real settings
    /// (matching web — see AgentView's seed effects). This runs for terminal sessions too: a
    /// resumable session's pills seed its next resume, and without it the Mode pill would stick
    /// at the hardcoded `.default` instead of the mode the session actually uses.
    private func loadContext() async {
        guard !loadingContext else { return }
        loadingContext = true
        defer { loadingContext = false }
        guard let s = try? await api.session(sessionID) else { return }
        contextLoaded = true
        adoptServerSnapshot(s)
        agentName = s.agent?.name
        // A scheduled task's run: its strip, its report and the cards it asked, drawn from the schedule reads.
        scheduleRunID = s.scheduleRunId
        Task { [weak self] in await self?.refreshScheduleCards(force: true) }
        // Adopt the owning agent's id too (a console opened by session id may have been created
        // without one), so project commands/skills remain correctly scoped.
        if let aid = s.agent?.id { agentID = aid }
        // The project this conversation coordinates, if any. It is what decides whether the
        // standing questions that project puts to its owner are asked here at all — an ordinary
        // session has no project and makes none of those reads.
        let projectMoved = projectID != s.projectId
        projectID = s.projectId
        // The queue's first read can already be back: the list row's count kicks it, before anything
        // here knew the project, so it dropped that project's rows and the read below is throttled
        // for having just been made. The queue it left is drawn now, with no request of its own.
        if projectMoved, let evidenceDecisions { adoptEvidenceQueue(evidenceDecisions) }
        if projectID != nil { Task { [weak self] in await self?.refreshRulerQuestions() } }
        // A conversation that coordinates nothing can still hold an evidence card: a task it
        // dispatched outside any project is settled here, and the owner's card for it is drawn
        // here once this session stops holding it (`refreshEvidenceDecisions`).
        if projectID == nil { Task { [weak self] in await self?.refreshEvidenceDecisions() } }
        // The task this conversation is a run of, if it is one. That — and not the project — is
        // what decides whether an owner confirmation is asked here, so it is read separately and
        // kicked separately: an OWNER_CONFIRMED task may be filed under no project at all.
        taskID = s.taskId
        ownerReadMoment = runMoment(s)
        if taskID != nil { Task { [weak self] in await self?.refreshOwnerConfirmation() } }
        poolMemberProviderID = s.poolMemberProviderId
        poolKeyID = s.poolKeyId
        poolCodexLogin = s.poolCodexLogin
        sessionCodexAccount = s.codexAccount
        workspaceCodexAccount = s.agent?.codexAccount
        sessionClaudeAccount = s.claudeAccount
        workspaceClaudeAccount = s.agent?.claudeAccount
        sessionCodexAccountPinned = s.codexAccountPinned ?? false
        sessionClaudeAccountPinned = s.claudeAccountPinned ?? false
        sessionAntigravityAccount = s.antigravityAccount
        workspaceAntigravityAccount = s.agent?.antigravityAccount
        sessionAntigravityAccountPinned = s.antigravityAccountPinned ?? false
        sessionKimiAccount = s.kimiAccount
        workspaceKimiAccount = s.agent?.kimiAccount
        sessionKimiAccountPinned = s.kimiAccountPinned ?? false
        sessionCursorAccount = s.cursorAccount
        workspaceCursorAccount = s.agent?.cursorAccount
        sessionCursorAccountPinned = s.cursorAccountPinned ?? false
        workspaceEnv = s.agent?.env
        workspaceAntigravityKeys = s.agent?.antigravityKeyAvailableByRunner

        adoptSessionConfiguration(s)
        let live = ComposerLogic.isLive(status: s.effectiveRunStatus)

        // Plan usage + Runtime model/default data ride the GET /runners list. A request failure is
        // merely unavailable data and must retain the model already on screen; the next reconnect
        // reads it again (`refreshRunner`).
        var sessionRunner: Runner?
        var runnerSnapshotLoaded = false
        runnerID = s.assignedRunnerId
        if let rid = s.assignedRunnerId {
            if let rows = await fetchRunners() {
                fleetKnowsCursor = rows.contains(where: CursorRuntime.runnerKnows)
                if let r = rows.first(where: { $0.id == rid }) {
                    sessionRunner = r
                    runnerSnapshotLoaded = true
                    adoptRunnerSnapshot(r)
                } else {
                    clearRunnerSnapshot()
                }
            } else {
                clearCodexResetAdmission()
            }
        } else {
            clearCodexResetAdmission()
        }
        applySlashItems(from: sessionRunner)
        // Configured providers own a separate model space/default. Best-effort: a transient failure
        // keeps the last good list, and built-in runtimes still resolve from the runner/static data.
        // The account pools ride along; a failed pool read keeps the last good pools.
        let pools = try? await api.providerPools()
        let shared = try? await api.sharedPools()
        if let providers = try? await api.providers() {
            adoptProviders(providers, pools: pools ?? providerPools, shared: shared ?? sharedPools)
        }
        // What became of the session's own key, when its engine's menu no longer lists it (board iOS 5
        // ④): only the account's own keys still hold one that is turned off.
        if configuredProvidersLoaded, !providerListed, !ProviderEngines.isLoginProvider(provider),
           provider != "opencode", provider != "pi", !configuredProviders.contains(where: { $0.slug == provider }) {
            ownKeys = try? await api.personalProviders()
        }
        // A stored model the Runtime has since retired is no longer something this session can
        // run — the server drops it at dispatch too — so re-resolve it exactly like a model-less
        // session rather than leaving a dead id on the pill. Mirrors web's livePinnedModel.
        let storedPin = AgentDefaults.livePin(
            ProviderEngines.sessionPick(engine: engine, provider: s.provider ?? provider, model: s.model).model,
            engine: engine, provider: provider, catalog: modelCatalog, configured: configuredProviders,
            runtimeDefaults: sessionRunner?.runtimeDefaultModels)
        if storedPin == nil, modelSelectionRevision.isPristine {
            modelID = AgentDefaults.refreshedDefaultModel(
                currentModel: modelID, engine: engine, provider: provider, catalog: modelCatalog,
                configured: configuredProviders,
                runtimeDefaults: sessionRunner?.runtimeDefaultModels,
                runnerSnapshotLoaded: runnerSnapshotLoaded,
                configuredProvidersLoaded: configuredProvidersLoaded)
        }
        // OpenCode variants are model-defined, so this is the first point where a stored
        // value can be validated against the runner catalog.
        effort = AgentDefaults.normalizedEffort(
            effort, for: engine, provider: provider, model: modelID, catalog: modelCatalog,
            configured: configuredProviders)
        // A LIVE session pushes later pill edits to the server (PATCH /config); record the
        // adopted values so `applyConfig` can distinguish a real user edit from this adopt.
        // A terminal session isn't live, so its pills stay local until the next resume.
        if live, modelSelectionRevision.isPristine {
            syncedConfig = (modelID, permissionMode.rawValue, effort.rawValue, fastMode)
        }
    }

    /// `loadContext`, once more, when its first read of the row did not come back. That read is the only
    /// one that names the project and the task, so until it does this console draws no project card and
    /// asks no owner confirmation. Asked on a reconnect and on the minute, which is all that moves here
    /// when the stream never dropped.
    private func loadContextIfUnread() async {
        guard !contextLoaded else { return }
        if owedWhileHidden("context", { await $0.loadContextIfUnread() }) { return }
        await loadContext()
    }

    /// List seeds and the later detail read resolve the same settings. A model-less session keeps
    /// using the cached Runtime default while the runner refresh is in flight.
    private func adoptSessionConfiguration(_ session: Session) {
        conversationCreatedAt = session.createdAt
        // A row an older replica wrote is placed by its provider.
        // An OpenCode session an older client started on a key is read as that key and its bare model
        // (contract §3.3) — and stays on OpenCode, which the key alone would not say.
        recordedEngine = session.engine
        rowEngine = session.engine ?? rowEngine
        let ownEngine = ProviderEngines.sessionEngine(session.engine, provider: session.provider,
                                                      configured: configuredProviders)
        let pick = ProviderEngines.sessionPick(engine: ownEngine, provider: session.provider ?? "claude",
                                               model: session.model)
        if pick.provider != session.provider { recordedEngine = ownEngine }
        provider = pick.provider
        // A picker edit made while REST was in flight always wins over the server's seed.
        if modelSelectionRevision.isPristine {
            modelID = pick.model ?? AgentDefaults.defaultModel(
                engine: engine, provider: provider, catalog: modelCatalog, configured: configuredProviders,
                runtimeDefaults: runtimeDefaultModels)
        }
        adoptPermissionMode(session)
        effort = AgentDefaults.normalizeEffort(
            Effort(rawValue: session.effort ?? session.agent?.effort ?? "") ?? .default,
            for: engine)
        // Fast mode belongs to the session; it is never inherited from the workspace.
        fastMode = session.fastMode == true
        if ComposerLogic.isLive(status: session.effectiveRunStatus), session.model != nil,
           modelSelectionRevision.isPristine {
            syncedConfig = (modelID, permissionMode.rawValue, effort.rawValue, fastMode)
        }
    }

    private func adoptPermissionMode(_ session: Session) {
        if !permissionModeUpdating, !permissionModeWasEdited,
           (session.updatedAt ?? "") >= (permissionIntentUpdatedAt ?? "") {
            let resolvedMode = AgentDefaults.resolvePermissionMode(
                session: session.permissionMode, accountDefault: accountDefaultPermissionMode())
            if permissionMode != resolvedMode { permissionMode = resolvedMode }
            if permissionIntentUpdatedAt != session.updatedAt { permissionIntentUpdatedAt = session.updatedAt }
            if let baseline = syncedConfig, baseline.permissionMode != permissionMode.rawValue {
                syncedConfig = (baseline.model, permissionMode.rawValue, baseline.effort, baseline.fastMode)
            }
        }
        if let source = session.runSource {
            let schedule = source == "SCHEDULE"
            if isScheduleRun != schedule { isScheduleRun = schedule }
        }
        // A list refresh may arrive before the detail refresh, or finish after a newer one.
        guard (session.actualPermissionModeAt ?? "") >= (actualPermissionModeAt ?? "") else { return }
        let changed = session.actualPermissionModeAt != actualPermissionModeAt
        if actualPermissionMode != session.actualPermissionMode {
            actualPermissionMode = session.actualPermissionMode
        }
        if actualPermissionModeAt != session.actualPermissionModeAt {
            actualPermissionModeAt = session.actualPermissionModeAt
        }
        if let changes = session.permissionModeChanges {
            // The detail's (the list carries no changes, and no refusal either).
            if detailModeRefusal != session.permissionModeCorrectionRefusal {
                detailModeRefusal = session.permissionModeCorrectionRefusal
            }
            let previousSeqs = Set(permissionModeChanges.compactMap(\.seq))
            if initialPageLoaded && !detached && !previousSeqs.isEmpty {
                let index = markerIndex
                let tailPlacement: TimelineMarkerPlacement = state.maxSeq > 0 ? .seq(state.maxSeq) : .head
                for change in changes {
                    guard let seq = change.seq, !previousSeqs.contains(seq) else { continue }
                    if index.marker(kind: .permissionModeChange, refId: String(seq)) == nil {
                        liveTailPlacements[change.rowID] = (tailPlacement, change.at)
                    }
                }
            }
            if permissionModeChanges != changes {
                permissionModeChanges = changes
            }
        } else if changed {
            Task { [weak self] in await self?.refreshPermissionMode() }
        }
    }

    func refreshPermissionMode() async {
        if owedWhileHidden("permission-mode", { await $0.refreshPermissionMode() }) { return }
        if let session = try? await api.session(sessionID) {
            adoptServerSnapshot(session)
        }
    }

    /// Adopt a fresh list/detail snapshot too. The app's control-plane-driven list refresh carries
    /// heartbeat-derived capability changes, so an open console needn't keep an older denial.
    func adoptServerSnapshot(_ session: Session?) {
        guard let session, session.id == sessionID else { return }
        // Continued on another engine: every pick here was for the one it left. A row older than what
        // this window has read says nothing new.
        if let row = session.engine, let known = rowEngine, row != known,
           (session.updatedAt ?? "") >= (sessionUpdatedAt ?? "") {
            pendingResumeProvider = nil
            pendingResumeAccount = nil
            pendingResumeFrom = nil
            modelSelectionRevision = ModelSelectionRevision()
            permissionModeWasEdited = false
            adoptSessionConfiguration(session)
        }
        adoptPermissionMode(session)
        if conversationCreatedAt != session.createdAt { conversationCreatedAt = session.createdAt }
        if sessionUpdatedAt != session.updatedAt { sessionUpdatedAt = session.updatedAt }
        // A list row carries no flag, so only the detail moves this; it never goes back to false.
        if let agent = session.agent, agent.cloneState != nil {
            cloneWorkspace = agent
            cloneWorkspaceReadAt = Date()
        }
        if session.createdWorkspace == true {
            madeWorkspace = session.agent
            madeWorkspaceReadAt = Date()
        }
        if serverStatus != session.effectiveRunStatus { serverStatus = session.effectiveRunStatus }
        if serverReleased != session.released { serverReleased = session.released }
        if sessionError != session.error { sessionError = session.error }
        if let asker = session.standing?.requestedById, sessionRequestedByID != asker { sessionRequestedByID = asker }
        if sessionFailureReason != session.failureReason { sessionFailureReason = session.failureReason }
        if sessionEndReason != session.endReason { sessionEndReason = session.endReason }
        // A row that names no task says nothing (a session's task never changes over its life),
        // so a payload that leaves it out is not taken as its end.
        if let task = session.taskId, taskID != task { taskID = task }
        // The runner the failure card's presses open (`Open the runner`, `Open Machines & models`).
        if let runner = session.assignedRunnerId, runnerID != runner { runnerID = runner }
        if let turns = session.numTurns, sessionNumTurns != turns { sessionNumTurns = turns }
        if let ref = session.sourceRef, sessionSourceRef != ref { sessionSourceRef = ref }
        if sessionEngineStartedAt != session.engineStartedAt { sessionEngineStartedAt = session.engineStartedAt }
        if sessionRetryAt != session.retryAt { sessionRetryAt = session.retryAt }
        if session.effectiveRunState != .queued {
            if sessionQueuedReason != nil { sessionQueuedReason = nil }
        } else if session.queuedReason != nil || session.pendingApprovals != nil {
            if sessionQueuedReason != session.queuedReason { sessionQueuedReason = session.queuedReason }
        }
        if !conversationStarted, CursorRuntime.conversationStarted(session) { conversationStarted = true }
        if sessionSourceState != session.sourceState { sessionSourceState = session.sourceState }
        if sessionSourceRefusalCode != session.sourceRefusalCode {
            sessionSourceRefusalCode = session.sourceRefusalCode
        }
        if sessionSourceRefusalDetail != session.sourceRefusalDetail {
            sessionSourceRefusalDetail = session.sourceRefusalDetail
        }
        if session.effectiveRunStatus == .failed || session.sourceState == SessionRunStart.refusedState {
            Task { [weak self] in await self?.refreshRetryText() }
        } else if !sending, !retryInFlight {
            clearServerRetryCache()
        }
        // Only the detail read carries it, and a fork never changes (SR12): a list row's absence
        // is not taken as its end.
        if let fork = session.forkSource, sessionForkSource != fork { sessionForkSource = fork }
        // The detail read's too, but the next answer's reader changes, and nobody is a reading of its own.
        if session.saysAnswersTo {
            if chatOrigin != session.chatOrigin { chatOrigin = session.chatOrigin }
            if chatPlace != session.chatPlace { chatPlace = session.chatPlace }
            if answersTo != session.answersTo { answersTo = session.answersTo }
        }
        if let keys = session.agent?.antigravityKeyAvailableByRunner, workspaceAntigravityKeys != keys {
            workspaceAntigravityKeys = keys
        }
        if serverCapabilities != session.capabilities { serverCapabilities = session.capabilities }
        // What this row says it is waiting on the owner for moves before any card here does: a
        // coordinator asking to start its project lands on its row as a count (`waitingKind`
        // START_REQUEST), and the card that asks it is drawn from the read this kicks.
        //
        // Only a list row carries these two: the detail read (`GET /sessions/:id`) has neither, and
        // its silence is not "nothing is waiting". Taken as one, every detail refresh cleared the
        // owner's Record as done… and took its card down, and the list row, unchanged, never put
        // it back (the owner's iOS report, 2026-11-25). A record without the count keeps what the
        // last row said.
        let carriesWaiting = session.pendingApprovals != nil
        if carriesWaiting, sessionWaitingKind != session.waitingKind { sessionWaitingKind = session.waitingKind }
        let waiting = carriesWaiting
            ? "\(session.pendingApprovals ?? 0)|\(session.waitingKind?.rawValue ?? "")"
            : waitingSignal ?? "0|"
        // The moves this conversation draws move with this row even when the needs-you word does
        // not: an answered batch drops the count to the same "0|" a row that never waited has,
        // and the row's own updated time is what says it changed at all.
        let movesSignal = "\(waiting)|\(session.updatedAt ?? "")|\(session.lastTurnAt ?? "")"
        if movesSignal != taskMovesSignal {
            taskMovesSignal = movesSignal
            Task { [weak self] in await self?.refreshTaskMoves(force: true) }
        }
        if waiting != waitingSignal {
            waitingSignal = waiting
            if projectID != nil {
                Task { [weak self] in await self?.refreshRulerQuestions(force: true) }
            } else {
                // The count an evidence card of a dispatched task adds lands here too.
                Task { [weak self] in await self?.refreshEvidenceDecisions(force: true) }
            }
        }
        // A run ending its turn moves this SESSION's row, not the task, so no task event re-reads
        // the confirmation. Web re-reads when the row moves for exactly this reason, and the same
        // change is what makes a report arrive: without it the card would wait for the next poll.
        let moment = runMoment(session)
        if moment != ownerReadMoment {
            ownerReadMoment = moment
            if taskID != nil { Task { [weak self] in await self?.refreshOwnerConfirmation(force: true) } }
            // A claim can move a session on an account pool onto another of its accounts, and only
            // the detail says which: re-read it when the run moves, so the account the status bar
            // names follows the claim.
            if currentPool != nil { Task { [weak self] in _ = await self?.refreshServerStatus() } }
        }
        if let running = session.runningSubagentCount {
            if let prev = lastRunningSubagentCount, prev != running {
                let workflows = WorkflowRuns.signature(items: state.items, nested: state.subagentItems,
                                                       background: state.background)
                scheduleSubagentRunsFetch(includeWorkflows: !workflows.isEmpty)
            }
            lastRunningSubagentCount = running
        }
        // The final SSE notification is intentionally live-only and can be missed while this app
        // is disconnected. REST is authoritative too: once it observes an idle/terminal run, drop
        // any stranded foreground-shell preview and publish the reducer immediately instead of
        // leaving the card looking active until another transcript event happens to arrive.
        if session.effectiveRunStatus == .awaitingInput || session.effectiveRunStatus.isTerminal {
            let cleared = reducer.clearLiveToolOutputsAtBoundary()
            if cleared || state != reducer.state { publishStateNow() }
        }
    }

    /// The moment of a run's row, as a value that changes when and only when something about the run
    /// moved: web keys its confirmation re-read on the same pair.
    private func runMoment(_ s: Session) -> String {
        // The row's review is in it too: a reviewer that ends, answers or runs out of time moves
        // this row and nothing about the task (contract §5 N5), and the card has to follow the row.
        "\(s.effectiveRunState.rawValue)|\(s.lastTurnAt ?? "")|\(s.confirmationUnderReview?.requestId ?? "")"
    }

    /// Re-read the authoritative lifecycle + capabilities from REST (lighter than loadContext).
    /// The terminal transition is a live-only SSE broadcast absent from the replayed log, so
    /// the stream alone can leave an ended session looking live; this lets the composer pick
    /// resume over a doomed POST /turns. Capabilities include heartbeat-derived runner availability,
    /// so this is also the retry path after RUNNER_OFFLINE. A transient failure keeps the last value.
    @discardableResult
    private func refreshServerStatus() async -> Bool {
        guard let s = try? await api.session(sessionID) else { return false }
        adoptServerSnapshot(s)
        poolMemberProviderID = s.poolMemberProviderId
        poolKeyID = s.poolKeyId
        poolCodexLogin = s.poolCodexLogin
        sessionCodexAccount = s.codexAccount
        workspaceCodexAccount = s.agent?.codexAccount
        sessionClaudeAccount = s.claudeAccount
        workspaceClaudeAccount = s.agent?.claudeAccount
        sessionCodexAccountPinned = s.codexAccountPinned ?? false
        sessionClaudeAccountPinned = s.claudeAccountPinned ?? false
        sessionAntigravityAccount = s.antigravityAccount
        workspaceAntigravityAccount = s.agent?.antigravityAccount
        sessionAntigravityAccountPinned = s.antigravityAccountPinned ?? false
        sessionKimiAccount = s.kimiAccount
        workspaceKimiAccount = s.agent?.kimiAccount
        sessionKimiAccountPinned = s.kimiAccountPinned ?? false
        sessionCursorAccount = s.cursorAccount
        workspaceCursorAccount = s.agent?.cursorAccount
        sessionCursorAccountPinned = s.cursorAccountPinned ?? false
        workspaceEnv = s.agent?.env
        workspaceAntigravityKeys = s.agent?.antigravityKeyAvailableByRunner
        return true
    }

    func refreshCapabilities() async { _ = await refreshServerStatus() }

    /// Record an explicit picker action separately from the selected string. Async context loads
    /// must never overwrite it, even when the user returns to the same value they started with.
    func selectModel(_ model: String) {
        modelID = model
        modelSelectionRevision.markUserEdit()
    }

    func selectPermissionMode(_ mode: PermissionMode) async {
        guard !permissionModeUpdating else { return }
        guard isLive else {
            permissionMode = mode
            permissionModeWasEdited = true
            return
        }
        permissionModeUpdating = true
        modePickedAt = Date()
        await applyConfig(permissionMode: mode.rawValue)
        permissionModeUpdating = false
        await refreshPermissionMode()
    }

    /// What the pickers judge this draft's or session's engine and credentials by: the account's keys
    /// and pools, and the runner it runs on (web `choiceSources`).
    var choiceSources: ChoiceSources {
        ChoiceSources(configured: configuredProviders, catalog: modelCatalog, runtimeDefaults: runtimeDefaultModels,
                      engines: runnerEngines, pools: allPools, planUsage: runnerPlanUsage,
                      antigravity: runnerAntigravity, antigravityKeyAvailable: antigravityKeyAvailable,
                      dshState: dshRunnerState, cursorState: cursorRunnerState,
                      showsCursor: fleetKnowsCursor || engine == CursorRuntime.engine, region: runnerRegion,
                      teamShared: teamSharedMachine)
    }

    /// The credentials this session's engine runs on here (`SessionProviderChoices.providers`): its own
    /// sign-in or OpenCode's own configuration, the account pools and every key it runs — the composer's
    /// Provider menu.
    var engineProviders: [ProviderChoice] {
        SessionProviderChoices.providers(for: engine, sources: choiceSources)
    }

    /// Whether the menu lists the provider this draft or session is on.
    var providerListed: Bool { engineProviders.contains { $0.slug == provider } }

    /// Where this session could move without changing engine, for the composer's Provider menu: the
    /// credentials its engine runs on here. Offered on the three routes that actually carry a provider:
    /// a live session's config PATCH, the resume that revives an ended one, and a draft's create —
    /// whose engine the new-session hero picks. `availability` excludes an ended session that cannot be
    /// revived at all — `canSend` already folds "terminal and not resumable" into `.blocked`. One entry
    /// means there is nowhere to go, and the composer omits the menu when it is a sign-in — the common case
    /// of a single sign-in and no keys — but still names a lone key. The one row that is not among them is
    /// the session's own provider when its engine no longer lists it (a key turned off or deleted, the
    /// legacy built-in `dsh`): it has no natural position, so it leads (web `providerSwitchChoices`).
    var providerSwitchChoices: [ProviderChoice] {
        guard isDraft || isLive || availability != .blocked else { return [] }
        let listed = engineProviders
        if listed.contains(where: { $0.slug == provider }) { return listed }
        return [SessionProviderChoices.current(engine: engine, provider: provider, in: listed, sources: choiceSources)]
            + listed
    }

    /// The account's own keys — the turned-off ones too, which GET /providers leaves out — read when this
    /// session's provider is a key its engine's menu does not list: what became of it (`keyGone`).
    private(set) var ownKeys: [ConfiguredProvider]?

    /// What became of this session's own key when its engine's menu no longer lists it: turned off or
    /// deleted (board iOS 5 ④). Nil for anything else.
    var keyGone: SessionProviderChoices.KeyGone? {
        guard !isDraft else { return nil }
        return SessionProviderChoices.keyGone(provider: provider, listed: providerListed,
                                              configured: configuredProviders, ownKeys: ownKeys)
    }

    /// Move an existing session to another provider on the same runtime. The model comes along only
    /// when the new provider offers it (two Anthropic accounts share the runtime's model space; an
    /// endpoint with a list of its own does not). Effort follows the new model. A live session
    /// pushes the switch now; an ended one holds it for the resume.
    ///
    /// `account`, when the pick was one of the engine's accounts listed under it rather than the
    /// engine's own row: the switch lands the session there (`ConfigUpdateRequest.account`) —
    /// Automatic's pick otherwise.
    func selectProvider(_ slug: String, account: String? = nil) async {
        if isDraft {
            // A draft holds the pick for its create (`pickDraft` re-seeds what follows it); a blocked
            // row is refused here as below.
            guard providerSwitchChoices.first(where: { $0.slug == slug })?.unavailable == nil else { return }
            if let account { pickDraftAccount(slug, account == CodexAccounts.automaticID ? nil : account) }
            else { pickDraft(engine: engine, provider: slug) }
            return
        }
        if slug == provider {
            if let account { await switchAccount(account) }
            return
        }
        // Read before the assignment below, because what the note is ABOUT is the move from one to
        // the other — and the timing of it, which is the whole question: a run keeps its provider
        // for its whole life, so a pick made over something that is going lands on the next turn.
        let from = provider
        // The menu greys these out; refuse here too, so a stale render can't move a session onto
        // a credential this runner can't start.
        guard providerSwitchChoices.first(where: { $0.slug == slug })?.unavailable == nil else { return }
        // Every row is a credential of the session's own engine, so no pick here changes the engine —
        // the server refuses one that would (ENGINE_IMMUTABLE, PROVIDER_ENGINE_INCOMPATIBLE). Fix the
        // engine before the provider it was read from moves (contract §1.1).
        let engine = self.engine
        recordedEngine = engine
        // Each credential owns its model space on the engine, so carry the running model only when the
        // new one offers it (two Anthropic accounts do; a third-party endpoint with its own list does
        // not) and otherwise take that one's default. Effort follows the model.
        let offersCurrent = AgentDefaults
            .models(engine: engine, provider: slug, catalog: modelCatalog, configured: configuredProviders)
            .contains { $0.id == modelID }
        let nextModel = offersCurrent
            ? modelID
            : AgentDefaults.defaultModel(engine: engine, provider: slug, catalog: modelCatalog,
                                         configured: configuredProviders, runtimeDefaults: runtimeDefaultModels)
        let nextEffort = AgentDefaults.normalizedEffort(effort, for: engine, provider: slug, model: nextModel,
                                                        catalog: modelCatalog,
                                                        configured: configuredProviders)
        // Said by the credentials' own names: the engine stays, only the credential moves (board iOS 5).
        let choices = providerSwitchChoices
        func name(_ slug: String) -> String {
            SessionProviderChoices.providerName(
                on: engine,
                choices.first { $0.slug == slug }
                    ?? SessionProviderChoices.current(engine: engine, provider: slug, in: choices, sources: choiceSources))
        }
        // A session held for the Claude region has no turn in flight: its waiting message is the next one, and
        // it runs on the pick.
        providerSwitchNote = TaskRunHandoff.providerSwitchNote(from: name(from), to: name(slug), liveRun: isLive && !regionHeld, l10n: self.l10n)
        // A held pick replaces `provider` before the resume carries it, so remember what the session
        // is actually on for as long as the pick stands: the key a card about a rejected key names is
        // the session's own (`sessionProvider`).
        if !isLive, pendingResumeProvider == nil { pendingResumeFrom = from }
        provider = slug
        if nextModel != modelID {
            modelID = nextModel
            modelSelectionRevision.markUserEdit()
        }
        effort = nextEffort
        guard isLive else {
            pendingResumeProvider = slug
            pendingResumeAccount = account
            return
        }
        // Cleared, not left behind: a live switch is already persisted, and a pick still sitting
        // here would silently re-assert itself on some later resume of this same console.
        pendingResumeProvider = nil
        pendingResumeAccount = nil
        pendingResumeFrom = nil
        await applyConfig(model: nextModel,
                          effort: nextEffort.rawValue, provider: slug, account: account)
    }

    /// Pick the engine and a credential of it for this draft: an engine on the new-session hero, landing
    /// where it says, or a credential of the draft's engine in the composer's Provider menu. The model
    /// space is the pair's, so the model can't survive the switch — it is re-seeded from the workspace's
    /// lastModel when the incoming pair is the one it last ran on, else the pair's default. Effort is re-resolved for that model. The seed is marked pristine again on purpose: a model chosen for the outgoing pair is not
    /// a choice about this one, and keeping it would pin an id the new one may not even offer.
    func pickDraft(engine: String, provider slug: String) {
        guard isDraft, engine != self.engine || slug != provider else { return }
        draftPick = EnginePick(engine: engine, provider: slug)
        landDraft(engine: engine, provider: slug)
    }

    /// Put the draft on `engine` and `slug`, re-seeding the model and effort
    /// (`pickDraft`, and the fallback `settleDraftDefault` lands on).
    private func landDraft(engine: String, provider slug: String) {
        recordedEngine = engine
        provider = slug
        modelID = draftModelSeed(AgentDefaults.defaultModel(
            engine: engine, provider: slug, catalog: modelCatalog, configured: configuredProviders,
            runtimeDefaults: runtimeDefaultModels))
        modelSelectionRevision = ModelSelectionRevision()
        if !AgentDefaults.isSupported(permissionMode, engine: engine) {
            permissionMode = AgentDefaults.fallbackPermissionMode(engine)
        }
        effort = AgentDefaults.normalizedEffort(effort, for: engine, provider: slug, model: modelID,
                                                catalog: modelCatalog,
                                                configured: configuredProviders)
    }

    /// Draft only: what the workspace last ran on, as the hero judges it on this machine (web's
    /// `rememberedDraftEngine`): carrying its reason when it can't run here.
    var rememberedDraftEngine: EngineChoice? {
        guard isDraft, let agent = draftAgent else { return nil }
        let pick = orbitStart?.pick
            ?? EnginePick(engine: agent.defaultEngine(configured: configuredProviders), provider: agent.defaultProvider)
        let sources = choiceSources
        let engines = SessionProviderChoices.engines(sources: sources, preferred: [pick])
        return SessionProviderChoices.currentEngine(engine: pick.engine, provider: pick.provider, engines: engines,
                                                    sources: sources)
    }

    /// Draft only: where the draft goes when nobody picked and what the workspace last ran on can't run
    /// on this machine (`SessionProviderChoices.draftFallback`; board
    /// docs/mocks/new-session-usable-default). Nil while it can, and after an explicit pick.
    var draftFallbackTarget: EnginePick? {
        guard isDraft, draftPick == nil, let remembered = rememberedDraftEngine else { return nil }
        let engines = SessionProviderChoices.engines(
            sources: choiceSources, preferred: [EnginePick(engine: remembered.slug, provider: remembered.provider?.slug ?? remembered.slug)])
        return SessionProviderChoices.draftFallback(remembered: remembered, engines: engines, engineHealth: runnerEngines)
    }

    /// Draft only: the fallback the draft is on now. Unlike `draftPick` it is no one's choice, so it
    /// moves with what the machine reports; the create request carries it all the same, since the
    /// workspace's own pair is the one that can't run.
    private(set) var draftFallback: EnginePick?

    /// Where the draft stands with nothing picked: on `fallback`, else on Orbit's own model, else on what the
    /// workspace last ran on.
    struct DraftLanding: Equatable {
        let fallback: EnginePick?
        let orbit: EnginePick?
    }
    var draftLandingTarget: DraftLanding {
        DraftLanding(fallback: draftFallbackTarget, orbit: draftPick == nil ? orbitStart?.pick : nil)
    }

    /// Land the draft on `draftLandingTarget`. Called whenever the target changes (AgentsView's hero).
    func settleDraftDefault() {
        guard isDraft, draftPick == nil else { return }
        let landing = draftLandingTarget
        let target = landing.fallback
        guard target != draftFallback || (landing.orbit != nil) != draftOnOrbit else { return }
        draftOnOrbit = landing.orbit != nil
        if let target {
            landDraft(engine: target.engine, provider: target.provider)
        } else if let orbit = landing.orbit {
            landDraft(engine: orbit.engine, provider: orbit.provider)
        } else if let agent = draftAgent {
            landDraft(engine: agent.defaultEngine(configured: configuredProviders), provider: agent.defaultProvider)
        }
        draftFallback = target
    }

    /// Draft only: nothing on this machine can run what the workspace last ran on and nobody picked
    /// anything else, so the send waits while the hero says why (board frame ④).
    var draftCantRun: Bool {
        isDraft && draftPick == nil && draftFallback == nil && orbitOffer == nil && rememberedDraftEngine?.unavailable != nil
    }

    /// Pick one of the runner's accounts of `slug` — an engine's own sign-in — for this draft, or
    /// Automatic (`nil`), from the rows under it in the composer's Provider menu. Picks the sign-in too,
    /// when it isn't the one picked. Like the provider, it binds the session being drafted and rewrites
    /// no workspace setting.
    func pickDraftAccount(_ slug: String, _ account: String?) {
        guard isDraft else { return }
        if slug != provider { pickDraft(engine: slug, provider: slug) }
        draftCodexAccount = slug == "codex" ? account : nil
        draftClaudeAccount = slug == "claude" ? account : nil
        draftAntigravityAccount = slug == "antigravity" ? account : nil
        draftKimiAccount = slug == "kimi" ? account : nil
        draftCursorAccount = slug == CursorRuntime.engine ? account : nil
    }

    /// Move this session to another of its runner's accounts — which pins it there — or back onto
    /// Automatic (`CodexAccounts.automaticID`), from the model menu's Provider submenu. The server
    /// re-spawns a live engine on it once no turn is in flight, and the runner carries the
    /// conversation across; an ended session takes it with its next resume.
    func switchAccount(_ account: String) async {
        guard let engine = accountEngine else { return }
        // A draft starts on it: nothing on the server yet, so the pick rides on the create.
        if isDraft {
            pickDraftAccount(engine, account == CodexAccounts.automaticID ? nil : account)
            return
        }
        // An ended session whose switch onto this engine is still held: nothing on the server is on
        // the engine yet, so the account rides along with the switch, on the message that revives it.
        if pendingResumeProvider == engine && !isLive {
            pendingResumeAccount = account
            return
        }
        // Nothing moves: Automatic picked again, or the account the session is already pinned to.
        if account == CodexAccounts.automaticID ? sessionAutomatic : account == self.account(for: engine) && !sessionAutomatic {
            return
        }
        switchingAccountID = account
        defer { switchingAccountID = nil }
        do {
            try await api.switchAccount(sessionID: sessionID, account: account)
            _ = await refreshServerStatus()
        } catch {
            statusMessage = failed(OrbitL10n.Sessions.consoleMoreMoveFailed, error)
        }
    }

    /// What the Account paused card offers (`QueuedAccountPaused`): the paused account's name where it is one of the
    /// runner's, the engine's other accounts that can take the session now — switchable only where the runner carries
    /// the conversation across — and whether Resume can lift the pause here (a runner account, not a pool's member).
    var accountPausedChoices: (account: String?, others: [(id: String, label: String)], canSwitch: Bool, canResume: Bool) {
        guard let engine = accountEngine else { return (nil, [], false, false) }
        let accounts = engineAccounts(engine)
        let current = account(for: engine)
        let entry = accounts.first { $0.id == current }
        let others = QueuedAccountPaused.others(accounts, current: current)
            .map { (id: $0.id, label: CodexAccounts.label($0.id, accounts: accounts, l10n: l10n)) }
        return (entry.map { CodexAccounts.label($0.id, accounts: accounts, l10n: l10n) }, others, canSwitchPlanUsageAccount,
                (entry.map { AccountPause.isPaused($0.pausedUntil) } ?? false) && LoginEngine(rawValue: engine) != nil)
    }

    /// Lift the pause on the account this session runs on (`POST /runners/:id/accounts/:engine/:account/pause` with no
    /// duration), from the Account paused card. The session starts on the next claim.
    func resumePausedAccount() async {
        guard let runnerID, let engine = accountEngine, let login = LoginEngine(rawValue: engine) else { return }
        do {
            try await api.pauseRunnerAccount(runnerID, engine: login, account: account(for: engine), durationMinutes: nil)
            _ = await refreshServerStatus()
        } catch {
            statusMessage = failed(OrbitL10n.Sessions.consoleMoreAccountResumeFailed, error)
        }
    }

    /// Adopt a provider catalogue with the pools folded in, each resolved like a key: a shared pool
    /// as the Codex CLI's model space, an account pool as the Claude CLI's. `shared` is nil from a
    /// caller whose snapshot carries no shared pools (the parent's), which keeps the last good ones.
    private func adoptProviders(_ providers: [ConfiguredProvider], pools: [ProviderPool],
                                shared: [SharedPool]? = nil) {
        if let shared { sharedPools = shared }
        providerPools = pools
        configuredProviders = providers + ProviderPools.asProviders(allPools)
        orbitRowAdded = false
        adoptOrbitRow()
        configuredProvidersLoaded = true
    }

    /// Keep an already-constructed draft in sync with AgentsModel's later provider/runner fetch.
    /// SwiftUI preserves the draft's @State across parent updates, so constructor snapshots alone
    /// are insufficient. An unresolved custom slug retains its placeholder seed; once the provider
    /// list is authoritative, a pristine picker adopts the real provider default and capabilities.
    func adoptDraftProviderContext(_ providers: [ConfiguredProvider], loaded: Bool,
                                   defaultModel: String) {
        guard isDraft else { return }
        // Successful provider discovery is last-good state. A slower parent request that is still
        // pending (or failed) must not erase a snapshot this draft already fetched itself. The
        // parent's list carries no pools, so this draft's own stay folded in.
        if loaded { adoptProviders(providers, pools: providerPools) }
        if modelSelectionRevision.isPristine,
           AgentDefaults.isProviderIdentityResolved(provider, configuredLoaded: loaded) {
            // `defaultModel` is the parent's, computed for the WORKSPACE's engine and provider. Once
            // this draft has been pointed somewhere else, that value belongs to a different model space
            // — resolve the picked pair's own default instead of dragging the workspace's back in.
            let fallback = draftPick == nil && draftFallback == nil && !draftOnOrbit && runnerID == draftAgent?.recommendedRunnerID
                ? defaultModel
                : AgentDefaults.defaultModel(engine: engine, provider: provider, catalog: modelCatalog,
                                             configured: configuredProviders, runtimeDefaults: runtimeDefaultModels)
            modelID = draftModelSeed(fallback)
        }
        // The provider list is also where a key's model declares the efforts it accepts on Claude Code.
        effort = AgentDefaults.normalizedEffort(
            effort, for: engine, provider: provider, model: modelID, catalog: modelCatalog,
            configured: configuredProviders)
    }

    /// The model a draft starts on: its workspace's `lastModel` while it is on that workspace's
    /// `lastEngine`/`lastProvider`, else `fallback`.
    private func draftModelSeed(_ fallback: String, runtimeDefaults: [String: String]? = nil) -> String {
        if let model = driveDraftSeed?.model { return model }
        return AgentDefaults.newSessionModel(
            engine: engine, provider: provider, workspace: draftAgent, fallback: fallback,
            catalog: modelCatalog, configured: configuredProviders,
            runtimeDefaults: runtimeDefaults ?? runtimeDefaultModels)
    }

    /// A picker change on a LIVE session is pushed to the server immediately (PATCH /config,
    /// like web's configMut); on a terminal/draft session the local value is kept and carried
    /// by the next resume. Pass only the field that changed (effort uses its raw value so
    /// Default sends "" to clear it). No-op when the value equals the synced server config —
    /// that filters the programmatic adopt in `loadContext` from re-sending a change nobody made.
    ///
    /// WHEN the pushed change takes hold is not one answer for all fields, and the server
    /// decides it (SessionsService.updateConfig), not this call. Effort, fast mode and provider are
    /// decided when the engine process is built — the CLI reads fast mode out of the settings file
    /// its process started with — so they queue a `reload`: the runner re-spawns with --resume once
    /// the running turn ends, and they govern the NEXT turn. Model and permission mode are handed
    /// to a resident Claude Code over its control channel (`set_model` / `set_permission_mode`) as
    /// a `setconfig` the inbox delivers mid-turn, so they take hold where the running turn stands.
    /// Those control frames are the claude runtime's alone — a Codex / Kimi / OpenCode session
    /// still re-spawns for all of them. Neither client shows the difference, so this comment is
    /// where it is written down.
    func applyConfig(model: String? = nil, permissionMode: String? = nil, effort: String? = nil,
                     fastMode: Bool? = nil, provider: String? = nil, account: String? = nil) async {
        guard isLive else { return }
        // A provider only ever arrives from an explicit pick — `loadContext`'s adopt never sets one
        // — so it needs no comparison against the synced pair to prove it isn't an echo.
        let changed = provider != nil
            || (model.map { $0 != syncedConfig?.model } ?? false)
            || (permissionMode.map { $0 != syncedConfig?.permissionMode } ?? false)
            || (effort.map { $0 != syncedConfig?.effort } ?? false)
            || (fastMode.map { $0 != syncedConfig?.fastMode } ?? false)
        guard changed else { return }
        do {
            try await api.updateConfig(sessionID: sessionID,
                ConfigUpdateRequest(model: model, permissionMode: permissionMode, effort: effort,
                                    fastMode: fastMode, provider: provider,
                                    account: provider != nil ? account : nil))
            let baseline = syncedConfig ?? (model: modelID,
                                             permissionMode: self.permissionMode.rawValue,
                                             effort: self.effort.rawValue,
                                             fastMode: self.fastMode)
            syncedConfig = (model ?? baseline.model,
                            permissionMode ?? baseline.permissionMode,
                            effort ?? baseline.effort,
                            fastMode ?? baseline.fastMode)
        } catch {
            statusMessage = failed(OrbitL10n.Sessions.consoleMoreChangeFailed, error)
        }
    }

    /// Record a real picker action separately from seed/refill assignments. A late account payload
    /// must never overwrite a choice made while it was loading, even when the user selected the same
    /// value that the legacy workspace happened to seed.
    func selectEffort(_ value: Effort) {
        effort = value
        effortSelectionRevision.markUserEdit()
    }

    /// Re-resolve a draft when the async `me.preferences.defaultEffort` value arrives. This is a no-op
    /// after the picker has been touched; otherwise account last-picked wins and the workspace value
    /// remains only the compatibility fallback.
    func adoptDraftDefaultEffort(_ accountDefault: String?, legacyWorkspaceDefault: String?) {
        guard isDraft, effortSelectionRevision.isPristine else { return }
        effort = AgentDefaults.newSessionEffort(
            accountDefault: accountDefault, legacyWorkspaceDefault: legacyWorkspaceDefault,
            for: engine, provider: provider, model: modelID, catalog: modelCatalog,
            configured: configuredProviders)
    }

    // MARK: `/` autocomplete

    /// The catalog this session's engine can actually invoke — never its provider's slug: a DeepSeek
    /// key on Claude Code has Claude Code's commands, and the same key on DeepSeek Harness none. Derived,
    /// not filtered at load time, because the engine is known later than the runner catalog.
    var composerSlashItems: [SlashCommandInfo] {
        ComposerSlash.forEngine(items: slashItems, engine: engine)
    }
    var hasCommands: Bool { composerSlashItems.contains { $0.type == "command" } }
    var hasSkills: Bool { composerSlashItems.contains { $0.type == "skill" } }
    var slashToken: String? { ComposerSlash.token(in: composerText) }
    var slashMatches: [SlashCommandInfo] {
        ComposerSlash.matches(items: composerSlashItems, token: slashToken, scope: slashScope)
    }

    /// Take the commands + skills of the runner this session runs on, scoped to host-level +
    /// this session's agent (web parity — its menu reads the session's runner alone). Slash
    /// assets are per-machine: another runner's can't run here, and a name several machines
    /// report (any skill under a shared `~/.claude`) would otherwise list once per machine.
    /// Fed from the runner read the caller already made; a failure leaves just the local items.
    private func applySlashItems(from runner: Runner?) {
        let all = (runner?.commands ?? []) + (runner?.skills ?? [])
        slashItems = ComposerHostCommand.slashItems + ComposerSlash.scoped(items: all, agentID: agentID)
    }

    /// `+` menu → Command/Skill: pop the menu scoped to one kind by inserting a `/`.
    func openSlash(scope: String) {
        slashScope = scope
        composerText = ComposerSlash.opening(text: composerText)
    }

    /// Replace the active `/token` with `/name `; clears the scope so the next manual `/` shows both.
    func pickSlash(_ name: String) {
        composerText = ComposerSlash.pick(text: composerText, name: name)
        slashScope = nil
    }

    // MARK: `@` references

    /// The active `@` query being typed before the caret, or nil when the `@` popup should stay closed.
    var mentionToken: String? {
        ComposerReferences.referenceToken(
            in: composerText,
            caretUTF16: composerCaretUTF16,
            sigil: "@",
            refs: composerRefs
        )
    }

    /// Session hits belonging strictly to `query`; returns empty while another query is in flight so
    /// stale rows from the prior query never flash under the new heading.
    func mentionSessions(for query: String) -> [SessionSearchHit] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard mentionSessionHitsQuery == trimmed else { return [] }
        return mentionSessionHits
    }

    /// Whether session search results for `query` have not landed yet.
    func isMentionSessionsLoading(for query: String) -> Bool {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return mentionLoading || mentionSessionHitsQuery != trimmed
    }

    /// Fetch `/sessions/search` for the active `@` query and store the hits under that exact query.
    func searchMentionSessions(query: String) async {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if mentionSessionHitsQuery == trimmed { return }
        mentionLoading = true
        defer {
            if !Task.isCancelled { mentionLoading = false }
        }
        let response = try? await api.searchSessions(q: trimmed, limit: 20)
        guard !Task.isCancelled else { return }
        mentionSessionHits = response?.hits ?? []
        mentionSessionHitsQuery = trimmed
    }

    /// Drop cached mention hits when the popup closes so the next blank `@` loads fresh recents.
    func resetMentionSearchCache() {
        mentionSessionHits = []
        mentionSessionHitsQuery = nil
        mentionLoading = false
    }

    /// Replace the active `@query` before the caret with `@<title> ` and record its reference id.
    func pickMention(_ row: ComposerRefMenuRow) {
        let picked = ComposerReferences.applyPick(
            text: composerText,
            caretUTF16: composerCaretUTF16,
            title: row.title,
            ref: ComposerPickedReference(kind: row.kind, id: row.targetID),
            refs: composerRefs
        )
        composerText = picked.text
        composerRefs = picked.refs
        composerCaretUTF16 = picked.caretUTF16
        composerPendingCaretUTF16 = picked.caretUTF16
        resetMentionSearchCache()
    }

    /// Resolve a pasted Orbit page URL (session, project, or task) into an inline chip via
    /// `POST /api/link-previews`. If resolution fails or the user already deleted the URL, it stays
    /// as pasted and the server still recognises it at delivery.
    func chipPastedURL(_ pasted: String, host: String) {
        guard let target = ComposerReferences.pastedURLTarget(in: pasted, host: host) else { return }
        Task { [weak self] in
            guard let self else { return }
            guard let previews = try? await self.api.linkPreviews([LinkPreviewRef(kind: target.linkKind, id: target.id)]),
                  let preview = previews.first, preview.state == .ok else { return }
            let resolvedTitle: String?
            switch target.linkKind {
            case .session: resolvedTitle = preview.session?.title
            case .project: resolvedTitle = preview.project?.title
            case .task:    resolvedTitle = preview.task?.title
            case .list, .wiki: resolvedTitle = nil
            }
            guard let title = resolvedTitle,
                  let updated = ComposerReferences.replacingPastedURL(
                      in: self.composerText,
                      url: target.url,
                      title: title,
                      kind: target.kind,
                      id: target.id,
                      refs: self.composerRefs
                  ) else { return }
            self.composerText = updated.text
            self.composerRefs = updated.refs
        }
    }

    /// Rewrite inline composer chips into canonical markdown links for outgoing turns.
    private func materializedComposerText(_ source: String? = nil) -> String {
        ComposerReferences.materialize(text: source ?? composerText, refs: composerRefs)
    }

    /// The message's words followed by the Drive paths of the videos staged beside them (picked from Photos,
    /// `attachDriveVideo`), as Drive's picker would have typed them: the agent reads a video there, by path.
    /// Only for the text that goes out: a draft kept or handed back keeps its chips, and these with them.
    private func withDriveVideoPaths(_ text: String) -> String {
        let paths = pendingAttachments.compactMap(\.drivePath)
        guard !paths.isEmpty else { return text }
        let lead = text.isEmpty || text.hasSuffix(" ") || text.hasSuffix("\n") ? "" : " "
        return text + lead + paths.joined(separator: " ")
    }

    private func clearComposerDraft() {
        composerText = ""
        composerRefs = [:]
        composerCaretUTF16 = nil
        composerPendingCaretUTF16 = nil
    }

    /// `+` menu → Shell: prefix the draft with `!` so send() routes the rest as a raw shell command
    /// run on the runner, bypassing claude. The user types the command after. Mirrors web's insertShell.
    func insertShell() {
        if !composerText.hasPrefix("!") { composerText = "!" + composerText }
    }

    /// `authoritative` is the session's live control-plane run status
    /// (`app.session(id:)?.effectiveRunStatus`), read
    /// by the view at tap time — the same source the Stop button uses. It decides whether a mid-turn
    /// send is labeled "Queued"; nil until the session record loads, where it falls back to the
    /// stream-reconciled status. See `ComposerLogic.willQueue`.
    ///
    /// `overrideText` is a message the caller supplies instead of the composer's draft — the retry
    /// of the last user turn (see `retryLastMessage`). It rides this same path for the gating,
    /// queueing and failure handling below, but the composer is neither read nor cleared for it: a
    /// retry is nothing the user just typed, so it must not flash through the input field on its
    /// way out, nor take the draft they are part-way through typing with it — nor the attachments
    /// they have staged (a retry carries its own message's files; see `carried` below).
    /// Prompt history available for shell-style `↑` / `↓` recall in this session (oldest first).
    /// New-session drafts have no session ID and therefore no history to recall (web parity).
    func composerHistoryEntries() -> [String] {
        guard !isDraft, wikiChat?.create == nil, !sessionID.isEmpty else { return [] }
        let stored = composerHistoryStore.load(sessionID: sessionID)
        return ComposerHistory.entries(stored: stored, transcriptItems: reducer.state.items)
    }

    /// Steps composer history in `direction` when the caret is on the boundary line.
    func stepComposerHistory(
        _ direction: StepDirection,
        caret: EditableTextCaret
    ) -> ComposerHistoryNavigator.StepResult? {
        let entries = composerHistoryEntries()
        guard let result = composerHistory.step(
            direction,
            currentText: composerText,
            caret: caret,
            history: entries
        ) else { return nil }
        composerText = result.text
        return result
    }

    /// Exits history recall when `composerText` diverges from the entry last placed by recall.
    func noteComposerTextChanged(_ text: String) {
        composerHistory.noteTextChanged(text)
    }

    /// Resets any active history recall cursor (on session switch, send, or suggestion accept).
    func resetComposerHistoryNavigation() {
        composerHistory.reset()
    }

    func send(authoritative: RunStatus? = nil, overrideText: String? = nil,
              overrideAttachments: [TurnAttachment]? = nil, takesStagedAttachments: Bool = false,
              queueForNextTurn: Bool = false,
              scheduleContext: SchedulePageChatContext? = nil,
              wikiContext: WikiChatContext? = nil, driveContext: DriveChatContext? = nil,
              accepted onAccepted: (@MainActor () -> Void)? = nil) async {
        guard !sending, !waitingForUploads else { return }
        // `false` for a retry: its message was handed in, so the composer keeps what it holds.
        let fromComposer = overrideText == nil
        // Whether this send consumes the composer's staged chips: its own send, or a sentence the
        // composer's armed reply built around what was typed there (an owner item's).
        let takesChips = fromComposer || takesStagedAttachments
        // A wiki chat's composer: the page and the selection its attachment row shows go beside the words, and leave
        // the row once the server took them. A sentence handed in (a card's own) carries neither.
        let wikiContext = wikiContext ?? (fromComposer ? wikiChat?.context() : nil)
        let driveContext = driveContext ?? (fromComposer ? wikiChat?.driveContext() : nil)
        let scheduleContext = scheduleContext ?? (fromComposer ? wikiChat?.scheduleContext() : nil)
        let onAccepted = onAccepted ?? (fromComposer ? wikiChat?.accepted : nil)
        // A chip is staged the moment an image is picked, while its bytes are still going up (see
        // `attach`). Sending in that window would leave the image behind for good: only chips that
        // already carry a `remoteID` ride along, and the staged list is cleared below either way.
        // So honor the tap and hold until the upload lands. (Web instead disables its send button
        // while `uploading` — the wait costs the user the same time without a button that looks
        // dead.) Everything below reads the composer afterwards, so text typed during the wait
        // still goes out with this send. A retry is not waiting on anything of the composer's: it
        // carries no chips, so an upload in flight is none of its business.
        if fromComposer, pendingAttachments.contains(where: \.isUploading) {
            waitingForUploads = true
            await waitForStagedUploads()
            waitingForUploads = false
        }
        // A leading `!` runs the remainder as a raw shell command on the runner, bypassing claude
        // (mirrors the web composer). A bare `!` with nothing after it is a no-op.
        let (parsedText, shell) = ComposerLogic.parseShell(overrideText ?? composerText)
        let typed = fromComposer ? materializedComposerText(parsedText) : parsedText
        let text = takesChips && !shell ? withDriveVideoPaths(typed) : typed
        // Empty text still sends when something is staged to carry the message (see
        // `canSendAttachmentsAlone`) — but never as a shell turn: a bare `!` is a no-op that only
        // clears itself, and attachments mean nothing to a raw command (web ignores them there too).
        let carriesOverrideAttachments = overrideAttachments?.isEmpty == false && replyContext == nil && wikiChat?.create == nil
        guard !text.isEmpty || (!shell && (canSendAttachmentsAlone || carriesOverrideAttachments || replyContext?.target.sendsAlone == true)) else {
            if shell, fromComposer { clearComposerDraft() }
            return
        }
        // Return reaches here without Send's `canSend`: on a key with no model only a local command answers
        // (docs/mocks/provider-key-no-models ③, web parity). The draft stays as typed.
        if fromComposer, replyContext == nil, noModelsKey != nil,
           !(ComposerHostCommand.commandName(in: text).map(ComposerHostCommand.isLocal) ?? false) { return }
        if let command = ComposerHostCommand.commandName(in: text) {
            if ComposerHostCommand.isLocal(command) {
                showStatusCommand()
                if fromComposer { clearComposerDraft(); composerHistory.reset() }
                return
            }
            // Asked of the engine: Codex, OpenCode, Antigravity and DeepSeek Harness take slash text as
            // an ordinary prompt, whichever key they run on.
            if replyContext == nil, !["codex", "opencode", "antigravity", "dsh", "pi"].contains(engine) {
                if command.isEmpty {
                    statusMessage = l10n.t(OrbitL10n.Sessions.consolePickSlashCommand)
                    return
                }
                // The catalog is advisory, never a gate — a runner that hasn't reported one
                // (or whose CLI registry is still unlearned) would otherwise have every
                // command rejected, dropping it before it ever reached the queue. An unknown
                // name costs a pass-through at most. Mirrors the web composer's onSend.
                let catalogKnown = composerSlashItems.contains { $0.type != "local" }
                let knownRunnerCommand = composerSlashItems.contains { $0.type != "local" && $0.name == command }
                if catalogKnown, !knownRunnerCommand {
                    showTransientStatus(l10n.t(OrbitL10n.Sessions.consoleUnknownCommand, ["command": .text(command)]))
                }
            }
        }
        if isDraft { await createDraftSession(); return }
        // An armed reply answers a question rather than starting a turn, so it goes to that
        // question's own door. (Mirrors the web reroute.)
        if let reply = replyContext {
            // The two targets that answer no door carry the typed sentence and nothing else — an
            // attachment cannot say what should change or what to do — so an empty composer leaves
            // the bar armed rather than sending the context back with no question attached
            // (web: `if (!c) return`).
            if reply.target.needsText, text.isEmpty { return }
            if fromComposer { clearComposerDraft(); composerHistory.reset() }
            replyContext = nil
            switch reply.target {
            // Resolve the pending approval as a deny+message, so claude reads the text as in-turn
            // feedback and continues.
            case .approval(let id):
                await replyToQuestion(approvalID: id, text: text)
            // Send the report back with this text as the reason the door requires. `send` already
            // refuses an empty composer, which is the same rule the door enforces.
            case .ownerConfirmation(let waiting):
                localSendTick &+= 1   // an answer is a send too — pin the transcript to the tail
                await decideOwnerConfirmation(waiting, .sendBack, note: text)
            // Send this version of the evidence back with this text as the reason the door
            // requires. `send` already refuses an empty composer, which is the same rule the door
            // enforces.
            case .evidenceDecision(let row):
                localSendTick &+= 1   // an answer is a send too — pin the transcript to the tail
                await decideEvidence(row, .sendBack, note: text)
            // Talking about a plan before it is started reaches no door: this is an ordinary turn
            // at an idle agent, with the project, its criteria and their seal carried in front of
            // the message. Handed back to `send` whole, with the composer already cleared above —
            // the card that armed it is untouched, and its own Start is still the other way out.
            // Discussing an item that became the owner's reaches no door either: the coordinator
            // is told about it in words and decides what to do with the doors it has.
            // The chips staged with the sentence go with it, as on the web: they were picked for
            // this message, and left behind they would sit in the composer looking unsent.
            case .ownerItem(let context):
                await send(authoritative: authoritative,
                           overrideText: text.isEmpty ? context : "\(context)\n\n\(text)",
                           takesStagedAttachments: true)
            // The main checkout's ask is the same ordinary turn, its prompt in front of whatever
            // was typed; with nothing typed the prompt goes alone.
            case .mainCheckoutAsk(let context):
                await send(authoritative: authoritative,
                           overrideText: text.isEmpty ? context : "\(context)\n\n\(text)",
                           takesStagedAttachments: true)
            case .planChange(let context):
                // Says outright that it carries no attachments, rather than leaving that to how
                // its text arrived: a question about a plan is the typed sentence and nothing else
                // (an attachment cannot say what should change), and the chips staged in the
                // composer stay there for the message they were picked for.
                await send(authoritative: authoritative, overrideText: "\(context)\n\n\(text)",
                           overrideAttachments: [])
            }
            return
        }

        // Resume eligibility depends on context presence and a fresh runner heartbeat. Re-read it
        // immediately before any terminal resume attempt (and when retrying a cached offline denial),
        // then let the server capability — not the old status heuristic — authorize the endpoint.
        let terminalAttempt = ComposerLogic.shouldResume(status: sessionStatus, released: serverReleased)
        if terminalAttempt || serverCapabilities?.resumeBlockedReason == .runnerOffline {
            let refreshed = await refreshServerStatus()
            // Once a server has supplied capabilities, do not authorize a heartbeat-sensitive
            // resume from an older cached `true` when the required preflight refresh failed.
            if terminalAttempt, !refreshed, serverCapabilities != nil {
                statusMessage = l10n.t(OrbitL10n.Sessions.consoleMoreResumeUnverified)
                return
            }
        }
        if let message = ComposerLogic.blockedMessage(status: sessionStatus,
                                                      released: serverReleased,
                                                      capabilities: sendCapabilities) {
            statusMessage = message
            return
        }
        let clientTurnId = UUID().uuidString
        // What this send consumes, which its `Not sent` bubble's Put back — or a refusal's card —
        // hands back rather than making the user retype a message they can no longer see; for a
        // retry that hands the retried text to the composer, which never held it. The raw draft, so
        // a shell send comes back with its leading `!`.
        let draft = overrideText ?? composerText
        let savedDraft = fromComposer ? materializedComposerText(draft) : draft
        // D2: unedited optimized text needs no translator — sent as written, or with the optimizer's
        // own agent-language prompt as its translation. Only the composer's own words can be.
        let skipTranslation = fromComposer && promptOptimizer.skipTranslation(sending: draft)
        let optimizedTranslation = fromComposer ? promptOptimizer.optimizedTranslation(sending: draft) : nil
        // Send never waits for the optimizer: a press still out, or a card still open, goes.
        if fromComposer { cancelOptimizePrompt(); promptOptimizer.dismiss() }
        let staged = pendingAttachments
        // What rides with this send: whatever it was handed, else the composer's own chips. A
        // retry hands in the attachments of the message it is re-sending — their bytes are on the
        // control plane under those ids and never moved, so re-sending without them would ask the
        // reader to find the files again for a message the server is still holding whole (web
        // parity — its card's retry sends that turn's own ids). What it does NOT take is the staged
        // chips: those belong to the message being composed, so they neither travel with a retry
        // nor leave the composer under it. Every chip that rides along has finished uploading by
        // now (the send waited above), so each carries its server `remoteID`; `compactMap` is
        // belt-and-suspenders against a stray nil.
        let carried: [TurnAttachment] = overrideAttachments ?? pendingAttachments.compactMap { att in
            att.remoteID.map { TurnAttachment(id: $0, mime: att.mimeType, name: att.filename) }
        }
        // Carry mime/name onto the optimistic bubble so it can render image thumbnails / file chips
        // immediately (the durable `user` event later supplies the authoritative refs).
        let turnAttachments = carried

        // A turn already in flight ⇒ this message waits its turn, so label it "Queued" rather than
        // "Sending…" (web parity). Reads the authoritative control-plane status the view passes in
        // (the Stop button's source), not the stream-reconciled `sessionStatus` — that never reliably
        // reaches `.running` on a cold open of an already-running session. Captured now, before the
        // send revives/advances the status. See `ComposerLogic.willQueue`.
        // Asked for by the Send button's menu, it waits whatever is running (`queueForNextTurn`).
        let willQueue = queueForNextTurn
            || ComposerLogic.willQueue(authoritative: authoritative, reconciled: sessionStatus)
        // Optimistic bubble; reconciled by the server's `user` event (matched by the turnId
        // tagged below once POST returns — the runner echoes turnId, not clientTurnId).
        reducer.addOptimisticUser(clientTurnId: clientTurnId, text: text, attachments: turnAttachments,
                                  queued: willQueue, shell: shell)
        // Kept until the server takes it: Retry sends it again from this, Put back returns it, and a
        // restart draws it again as `Not sent` (board 04-native-parity, decision 2).
        unsent.append(UnsentRecord(
            saved: UnsentSend(clientTurnId: clientTurnId, sessionID: sessionID, text: text, draft: savedDraft,
                              shell: shell, attachments: turnAttachments, afterSeq: reducer.state.maxSeq),
            queueForNextTurn: queueForNextTurn, wikiContext: wikiContext, driveContext: driveContext,
            scheduleContext: scheduleContext, skipTranslation: skipTranslation, optimizedTranslation: optimizedTranslation,
            fromComposer: fromComposer, takesChips: takesChips, staged: staged, onAccepted: onAccepted))
        keepUnsent()
        // Show the tail "working" indicator right away (before the scroll below), and keep it up
        // until the agent's first token — or a send failure — resolves it. `publishStateNow` clears
        // it for a queued send, where the running turn already animates the tail.
        awaitingReply = true
        publishStateNow()   // revision bump → the transcript auto-scrolls the new bubble into view
        localSendTick &+= 1 // …and force that scroll even if the user had scrolled up to read history
        if fromComposer { clearComposerDraft(); composerHistory.reset() }
        if takesChips { pendingAttachments = [] }

        // Decide the endpoint once, before any retry: a replay has to be the same request, and the
        // status it reads can move underneath a retry that's waiting out a gateway blip.
        let resuming = ComposerLogic.shouldResume(status: sessionStatus, released: serverReleased,
                                                 capabilities: sendCapabilities)
        await deliver(clientTurnId, resuming: resuming)
    }

    /// POST one unsent message — the first attempt of a send, or a `Not sent` bubble's Retry — under
    /// its own `clientTurnId`, and settle its bubble by the answer. One at a time: `sending` keeps
    /// Send (and every Retry) off until this answer is in.
    private func deliver(_ clientTurnId: String, resuming: Bool) async {
        guard let record = unsent.first(where: { $0.saved.clientTurnId == clientTurnId }) else { return }
        let text = record.saved.text, shell = record.saved.shell
        sending = true
        defer { sending = false }
        // Last send's answer, whichever it was: this one gets to say its own.
        runConflict = nil
        runConflictFromRetry = false
        handedOverSessionID = nil
        do {
            // A "stop and send this instead" goes through the interrupt, first time and Retry alike.
            // One whose session has ended since has nothing to stop, and resumes as any send does.
            let stopsTurn = record.saved.stopsTurn == true && !resuming
            let accepted = try await postTurn(resuming: resuming, clientTurnId: clientTurnId,
                                              text: text, shell: shell,
                                              attachmentIds: record.saved.attachments.map(\.id),
                                              queueForNextTurn: record.queueForNextTurn,
                                              wikiContext: record.wikiContext,
                                              driveContext: record.driveContext,
                                              scheduleContext: record.scheduleContext,
                                              skipTranslation: record.skipTranslation,
                                              optimizedTranslation: record.optimizedTranslation,
                                              stopsTurn: stopsTurn)
            // The interrupt door names no turn only for a repeat of a request it had already
            // taken, whose message a later Stop has dropped since: the words go back.
            if stopsTurn, accepted.turnId == nil {
                awaitingReply = false
                handBack(clientTurnId)
                return
            }
            // The server has it: nothing is left to retry, put back or reload.
            forgetUnsent(clientTurnId)
            if record.fromComposer || record.saved.stopsTurn == true {
                composerHistoryStore.push(sessionID: sessionID, text: record.saved.text, shell: record.saved.shell)
            }
            if record.fromComposer { promptOptimizer.sent() }
            // An earlier send's "Couldn't send" is not true any more.
            statusMessage = ComposerLogic.statusAfterAcceptedSend(statusMessage)
            // A wiki chat's attachments went with it: its panel lets them go (`WikiChatModel.sent`).
            record.onAccepted?()
            managedWorkSent()
            if resuming {
                // The session is revived (back to PENDING/RUNNING); drop the stale terminal
                // snapshot so the stream drives status again and a quick follow-up doesn't
                // re-resume a session that hasn't re-claimed yet.
                serverStatus = nil
                serverReleased = nil
                serverCapabilities = nil
            }
            // The pick has done what it said it would; the sentence describing it is spent.
            providerSwitchNote = nil
            // §2.1: the message was delivered, to the run that holds the task rather than to this
            // session. So the bubble comes back down — it is not here — and the card says where it
            // went, with one press to follow it.
            if let routed = TaskRunHandoff.routedToSession(accepted) {
                reducer.removeOptimisticUser(clientTurnId: clientTurnId)
                awaitingReply = false
                publishStateNow()
                handedOverSessionID = routed
                return
            }
            if resuming {
                permissionModeWasEdited = false
                Task { [weak self] in await self?.refreshPermissionMode() }
            }
            // Tag the optimistic bubble with the server's turnId so the durable `user` event
            // reconciles it instead of appending a duplicate (the runner echoes turnId, not
            // clientTurnId). The POST response always precedes that event — see setOptimisticTurnId.
            if let tid = accepted.turnId {
                // …and with what the server filed it AS. A message sent during a running turn is
                // written into that turn (a steer) rather than queued behind it, and the bubble
                // has to stop saying "Queued" and trade the queue's Cancel for a steer's Withdraw.
                reducer.setOptimisticTurnId(clientTurnId: clientTurnId, turnId: tid,
                                            steer: SteerDelivery.isSteerKind(accepted.kind),
                                            translation: accepted.turnTranslation,
                                            placement: accepted.placement,
                                            acceptedAt: RelativeTime.isoString(from: Date()))
                publishStateNow()
            }
        } catch {
            awaitingReply = false   // no turn is coming — drop the tail "working" indicator
            // No follow-up was filed that a later Stop would have to leave alone.
            if interruptFollowUpClientTurnId == clientTurnId { interruptFollowUpClientTurnId = nil }
            // The one place this end stops flattening a refusal into a sentence. A code it knows
            // becomes a card with a way out, which offers the send again from the composer: the
            // bubble steps aside and its words (and chips) go back into the box, as they did before
            // there were Not sent bubbles. Anything else is said on the bubble below.
            if let held = error as? TaskRunStillHeld {
                handBack(clientTurnId)
                runConflict = held.conflict
                runConflictFromRetry = sendingAutoRetry
            } else if let conflict = TaskRunHandoff.readConflict(error, l10n: self.l10n) {
                handBack(clientTurnId)
                runConflict = conflict
                runConflictFromRetry = sendingAutoRetry
            } else {
                // Refused, or no answer in time (the request was ended): the bubble stays, `Not sent`,
                // with why and its Retry and Put back — no "Couldn't send" line (web parity:
                // `markNotSent`). An echo that already took it means it did arrive, and it is let go.
                let reason = error is SendNotAnswered ? UserBubble.notAnsweredReason : APIClient.failureReason(error)
                if statusMessage == retryingNotice { statusMessage = nil }
                // A wait for a run letting go that the deadline cut short says nothing true any more.
                runConflict = nil
                if reducer.markNotSent(clientTurnId: clientTurnId, reason: reason),
                   let i = unsent.firstIndex(where: { $0.saved.clientTurnId == clientTurnId }) {
                    unsent[i].saved.reason = reason
                    keepUnsent()
                } else {
                    forgetUnsent(clientTurnId)
                }
                publishStateNow()
            }
        }
    }

    /// A refusal that has its own card: the bubble comes down, and the message goes back into the
    /// composer — under anything typed while it was on its way — chips included, for the card's answer
    /// to send again from there.
    private func handBack(_ clientTurnId: String) {
        guard let record = unsent.first(where: { $0.saved.clientTurnId == clientTurnId }) else { return }
        forgetUnsent(clientTurnId)
        reducer.removeOptimisticUser(clientTurnId: clientTurnId)
        publishStateNow()
        let draft = record.saved.draft
        composerText = composerText.isEmpty ? draft : draft + "\n" + composerText
        if record.takesChips { pendingAttachments = record.staged + pendingAttachments }
    }

    /// A `Not sent` bubble's Retry: the same message, under the same `clientTurnId`, so a send that
    /// did arrive is answered with the turn it already took instead of being taken twice (web parity:
    /// `retryPendingSend`). One send at a time: a press while another is on its way does nothing.
    func retryUnsent(_ bubble: UserBubble) async {
        guard bubble.isNotSent, let clientTurnId = bubble.clientTurnId, !sending, !waitingForUploads,
              let i = unsent.firstIndex(where: { $0.saved.clientTurnId == clientTurnId }) else { return }
        unsent[i].saved.reason = nil
        keepUnsent()
        reducer.markSending(clientTurnId: clientTurnId)
        awaitingReply = true
        publishStateNow()
        // The endpoint is the session's as it stands now, read as the first attempt read it.
        if ComposerLogic.shouldResume(status: sessionStatus, released: serverReleased) {
            _ = await refreshServerStatus()
        }
        let resuming = ComposerLogic.shouldResume(status: sessionStatus, released: serverReleased,
                                                 capabilities: sendCapabilities)
        await deliver(clientTurnId, resuming: resuming)
    }

    /// A `Not sent` bubble's Put back: the bubble goes, and its words and files go back into the
    /// composer, under any draft as a withdrawal's do. Nothing is sent (web parity: `putBackPendingSend`).
    func putBackUnsent(_ bubble: UserBubble) {
        guard bubble.isNotSent, let clientTurnId = bubble.clientTurnId,
              let record = unsent.first(where: { $0.saved.clientTurnId == clientTurnId }) else { return }
        forgetUnsent(clientTurnId)
        reducer.removeOptimisticUser(clientTurnId: clientTurnId)
        publishStateNow()
        let draft = record.saved.draft
        composerText = composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? draft : composerText + "\n\n" + draft
        // The chips it took, as they were; for a message that never held any (a retried one, or one
        // reloaded after a restart), chips made from its upload ids — the bytes are on the server.
        let chips = record.takesChips ? record.staged : record.saved.attachments.map {
            PendingAttachment(id: UUID().uuidString, remoteID: $0.id, filename: $0.name ?? l10n.t(OrbitL10n.Sessions.composerAttachmentName),
                              mimeType: $0.mime ?? "application/octet-stream", byteCount: 0, previewImageData: nil)
        }
        let staged = Set(pendingAttachments.compactMap(\.remoteID))
        pendingAttachments += chips.filter { $0.remoteID.map { !staged.contains($0) } ?? true }
    }

    /// A restart: each message this session had not got through is drawn again as `Not sent`, with
    /// Retry and Put back, and never sent by itself (decision 2). One whose echo the transcript
    /// already holds did arrive, and is let go.
    private func reloadUnsent() {
        let sends = unsentStore.sends(in: sessionID)
        guard !sends.isEmpty else { return }
        var kept: [UnsentSend] = []
        for var send in sends {
            if reducer.drawnUntaken(clientTurnId: send.clientTurnId) == false || reducer.state.holdsEcho(of: send) {
                continue
            }
            let reason = send.reason ?? UnsentSend.closedBeforeAnswerReason
            send.reason = reason
            // Drawn at the end of a window that holds the tail. An empty one (a cold open with no
            // snapshot) is seeded later, and the history it brings would land after the message:
            // `reconcileUnsent` draws it once that page is in.
            if !reducer.markNotSent(clientTurnId: send.clientTurnId, reason: reason), reducer.state.maxSeq > 0 {
                reducer.addUnsentUser(clientTurnId: send.clientTurnId, text: send.text,
                                      attachments: send.attachments, shell: send.shell, notSentReason: reason)
            }
            unsent.append(UnsentRecord(saved: send))
            kept.append(send)
        }
        unsentStore.replace(in: sessionID, with: kept)
        state = reducer.state
        latestStructuralState = state
        structuralStateRevision &+= 1
        structuralRevision &+= 1
    }

    /// Each unsent message against what the transcript now draws: one the server took — its answer
    /// tagged it, its echo replaced it, a listing adopted it — is let go; one a re-seeded window
    /// dropped is drawn again, unless that window holds its echo.
    private func reconcileUnsent() {
        for record in unsent {
            let send = record.saved
            switch reducer.drawnUntaken(clientTurnId: send.clientTurnId) {
            case true?:
                continue
            case false?:
                forgetUnsent(send.clientTurnId)
            case nil:
                // A window with no tail yet (cold open, or re-seeding after a resync) is drawn into
                // once the tail page is in, so the message ends it rather than heading it.
                guard reducer.state.maxSeq > 0 else { continue }
                if reducer.state.holdsEcho(of: send) {
                    forgetUnsent(send.clientTurnId)
                } else {
                    reducer.addUnsentUser(clientTurnId: send.clientTurnId, text: send.text,
                                          attachments: send.attachments, shell: send.shell,
                                          notSentReason: send.reason)
                }
            }
        }
    }

    private func forgetUnsent(_ clientTurnId: String) {
        guard unsent.contains(where: { $0.saved.clientTurnId == clientTurnId }) else { return }
        unsent.removeAll { $0.saved.clientTurnId == clientTurnId }
        keepUnsent()
    }

    private func keepUnsent() {
        unsentStore.replace(in: sessionID, with: unsent.map(\.saved))
    }

    /// Answer the one question that authorises stopping a run that is doing work, and send the
    /// message again — the same message, which the failed send handed back to the composer.
    ///
    /// The id comes from the server's own `confirm.value` by way of `stopSessionIdFor`, so it names
    /// the run the reader was shown. A claim that changed hands between question and answer is
    /// asked about again rather than stopped on a confirmation about a different run.
    func stopAndContinue() async {
        guard let stop = TaskRunHandoff.stopSessionID(runConflict, confirmed: true) else { return }
        confirmedStopSessionID = stop
        runConflict = nil
        defer { confirmedStopSessionID = nil }
        await send()
    }

    /// The other answer, and the default one: nothing is stopped, and the message stays where the
    /// failed send put it — in the composer, for the reader to decide about.
    func keepRunning() {
        runConflict = nil
    }

    func dismissRunConflict() {
        runConflict = nil
        handedOverSessionID = nil
    }

    /// What a retry after a sign-in failure would re-send: the latest user turn in the transcript,
    /// as that retry would carry it — their words, and the attachments those words went out with.
    /// Empty when the failure landed before any user message — a first run, whose opening prompt was
    /// seeded server-side and never became a transcript item — and the card then offers the sign-in
    /// alone rather than a button that would send nothing.
    ///
    /// Both halves off ONE bubble: a second walk back through the transcript could stop at a
    /// different message and re-send one message's words under another's files. So is whose they
    /// are — the sending session's card, when they are another Orbit session's (`RetryRoute`).
    var lastUserMessage: (text: String, attachments: [TurnAttachment], sessionMessage: SessionMessage?, repliedTo: String?,
                          externalSender: ExternalMessageFrom?) {
        for item in state.items.reversed() {
            if case .user(let b) = item {
                let words = (b.translation?.original ?? b.text)
                if !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    return (words, b.attachments, b.sessionMessage, b.repliedTo, b.externalSender)
                }
            }
        }
        return ("", [], nil, nil, nil)
    }

    var lastUserMessageText: String { lastUserMessage.text }

    /// The same question asked of the server, for the sessions this client cannot answer it for.
    ///
    /// `lastUserMessage` reads the transcript this client HOLDS, which is its newest 200 events
    /// (`tailPage`). A conversation keeps its last message in there; a run does not — a task
    /// session is one message followed by thousands of tool events, so the words a retry exists to
    /// re-send sit at seq 1, outside every window this client paints. Deciding from the window
    /// alone hid the Retry button entirely on exactly the sessions a provider outage kills.
    /// Fetched by `refreshRetryText`, from the same chooser the automatic retry re-sends with
    /// (auto-retry.service `messageToResend`). Web parity: `AutoRetryHelp.onNeedRetryText`.
    private(set) var serverRetryText = ""
    private(set) var serverRetryDisplayPrompt = ""
    private(set) var serverRetryTurnID: String?
    /// The newest echoed message when the server was asked: an answer read before a newer echo names a
    /// message that echo replaced (web keys its query by the same echo).
    private var serverRetryEchoKey: String?
    private var newestEchoKey: String? { UndeliveredRetry.newestEcho(in: state).map { $0.turnId ?? $0.id } }
    /// The session failed and its window does not say on what: a later message may have been lost before
    /// its echo, so the server is asked even when the window holds words of the reader's.
    private var failureNeedsServerRetry: Bool {
        sessionStatus == .failed && !UndeliveredRetry.failureIsOfNewestEcho(in: state, error: sessionError)
    }
    /// The server's answer is a message lost after the newest one on screen, so a retry re-sends that one.
    private var serverRetryIsLostMessage: Bool {
        sessionStatus == .failed && serverRetryEchoKey == newestEchoKey
            && UndeliveredRetry.followsCrashedTurn(in: state, turnId: serverRetryTurnID)
    }
    private(set) var dismissedUndeliveredKey: String?
    /// Attachments carried by the failed turn when the loaded window holds no echoed `user` bubble
    /// (for example a first-turn startup failure, a pre-inbox follow-up failure, or a buried turn).
    private(set) var serverRetryAttachments: [TurnAttachment] = []
    /// Whose those words are, when the server's answer says they are another Orbit session's
    /// (`RetryMessage.sessionMessage`): what routes the Retry to the server (`RetryRoute`).
    private(set) var serverRetrySender: SessionMessage?
    /// The message those words answer, when they are a Feishu reply (`RetryMessage.repliedTo`): the server
    /// re-sends them too.
    private(set) var serverRetryRepliedTo: String?
    /// Who outside Orbit wrote those words (`RetryMessage.externalSender`): the server re-sends them too.
    private(set) var serverRetryExternalSender: ExternalMessageFrom?
    /// …and whether the server said there is nothing at all for a re-send to carry
    /// (`RetryMessage.nothingToResend`). The card swaps its verb for a continue then, and the press
    /// sends the platform's own sentence (`AutoRetryLogic.continueMessage`) rather than any words
    /// read from this window.
    private(set) var serverNothingToResend = false

    var serverRetryMessage: RetryMessage? {
        guard !serverRetryText.isEmpty || !serverRetryDisplayPrompt.isEmpty
                || !serverRetryAttachments.isEmpty || serverRetrySender != nil || serverNothingToResend
        else { return nil }
        return RetryMessage(text: serverRetryText,
                            attachments: serverRetryAttachments.isEmpty ? nil : serverRetryAttachments,
                            sessionMessage: serverRetrySender,
                            nothingToResend: serverNothingToResend ? true : nil,
                            displayPrompt: serverRetryDisplayPrompt.isEmpty ? nil : serverRetryDisplayPrompt,
                            turnId: serverRetryTurnID,
                            repliedTo: serverRetryRepliedTo,
                            externalSender: serverRetryExternalSender)
    }

    var undeliveredRetryBubble: UserBubble? { undeliveredRetryBubble(dismissedKey: dismissedUndeliveredKey) }

    /// The accepted head the undelivered bubble is drawn in place of. Still hidden once that bubble was
    /// put back in the composer, or the message would return looking delivered.
    var undeliveredPlaceholderID: String? {
        guard let head = UndeliveredRetry.failedPlaceholder(in: state, retryMessage: serverRetryMessage),
              undeliveredRetryBubble(dismissedKey: nil) != nil else { return nil }
        return head.id
    }

    private func undeliveredRetryBubble(dismissedKey: String?) -> UserBubble? {
        guard serverRetryEchoKey == newestEchoKey else { return nil }
        return UndeliveredRetry.bubble(status: sessionStatus,
                                sourceState: sessionSourceState,
                                numTurns: sessionNumTurns,
                                state: state,
                                retryMessage: serverRetryMessage,
                                sending: sending,
                                retryInFlight: retryInFlight,
                                dismissedKey: dismissedKey)
    }

    private func clearServerRetryCache() {
        if !serverRetryText.isEmpty { serverRetryText = "" }
        if !serverRetryDisplayPrompt.isEmpty { serverRetryDisplayPrompt = "" }
        if serverRetryTurnID != nil { serverRetryTurnID = nil }
        if !serverRetryAttachments.isEmpty { serverRetryAttachments = [] }
        if serverRetrySender != nil { serverRetrySender = nil }
        if serverRetryRepliedTo != nil { serverRetryRepliedTo = nil }
        if serverRetryExternalSender != nil { serverRetryExternalSender = nil }
        if serverNothingToResend { serverNothingToResend = false }
        if dismissedUndeliveredKey != nil { dismissedUndeliveredKey = nil }
    }

    /// Whether the window holds words of the READER's to send — the only ones a press may promise
    /// from this client. False when it holds another session's message (whose press is the server's
    /// own re-send, so only the server's chooser can say what it carries — and may say there is
    /// nothing at all) or none at all.
    ///
    /// Read off the window, deliberately: it decides whether to ask, so it must not depend on the answer
    /// the asking produces. The one exception is a message lost after a crashed turn, whose asking has a
    /// gate of its own (`failureNeedsServerRetry`).
    var retryWordsAreTheReaders: Bool {
        !lastUserMessageText.isEmpty && lastUserMessage.sessionMessage == nil && lastUserMessage.repliedTo == nil
            && lastUserMessage.externalSender == nil
            && !state.failureFollowsAnsweredMessage
            && !(sessionStatus == .failed && state.latestUserTurnEnded)
            && !serverRetryIsLostMessage
    }

    /// What a retry sends: what is on screen when the reader sent it, and the server's answer when
    /// the window has nothing — or when what it holds is another session's, which is not the
    /// reader's to send again (Web parity: `retryIsTheReaders` in WorkspaceView.tsx).
    var retryMessageText: String {
        retryWordsAreTheReaders ? lastUserMessageText : serverRetryText
    }

    /// Whether the auto-retry card is in its continue state: the server answered that a re-send has
    /// nothing of anybody's to carry, and the window is not holding words of the reader's that their
    /// own send would carry instead — those are theirs to send, whatever an earlier look answered.
    var retryContinues: Bool { serverNothingToResend && !retryWordsAreTheReaders }

    /// Go and get it — when the window cannot answer for the press, and only once per session.
    ///
    /// The window answers for words of the reader's own; everything else is the server's chooser to
    /// answer, and asking is what keeps the card from promising what that chooser would refuse —
    /// on 2026-10-07 a card quoting the window's bubble (another session's, with the failure on a
    /// turn nobody sent) had its press answered with 'no message for a retry to re-send'.
    func refreshRetryText() async {
        let echo = newestEchoKey
        if serverRetryMessage != nil, serverRetryEchoKey != echo { clearServerRetryCache() }
        guard !retryWordsAreTheReaders || failureNeedsServerRetry, serverRetryText.isEmpty, serverRetryAttachments.isEmpty,
              serverRetrySender == nil, !serverNothingToResend else { return }
        guard serverRetryDisplayPrompt.isEmpty, serverRetryTurnID == nil else { return }
        let answer = try? await api.retryMessage(sessionID: sessionID)
        serverRetryEchoKey = echo
        serverRetryText = answer?.text ?? ""
        serverRetryDisplayPrompt = answer?.effectiveDisplayPrompt ?? ""
        serverRetryTurnID = answer?.turnId
        serverRetryAttachments = answer?.attachments ?? []
        serverRetrySender = answer?.sessionMessage
        serverRetryRepliedTo = answer?.repliedTo
        serverRetryExternalSender = answer?.externalSender
        serverNothingToResend = answer?.nothingToResend ?? false
    }

    /// Re-send that message once the runner is signed back in (web's "Retry — re-send my last
    /// message"). Handed to `send` as the message itself rather than typed into the composer, so
    /// the retry obeys the same gating, queueing and failure handling as anything else sent from
    /// here without the text flashing through the input field on its way out — and without a draft
    /// the user is part-way through typing having to be moved aside and put back.
    func retryLastMessage() async {
        guard !sending, !retryInFlight else { return }
        if failureNeedsServerRetry { await refreshRetryText() }
        // The bubble when this client holds one: its words AND the files they went out with, off
        // the same bubble. When it holds none — a first run before its user echo, or a run whose
        // message is thousands of events behind the window — the server's answer supplies both.
        let last = lastUserMessage
        // Whose words this press may carry: the reader's own off their bubble, and otherwise the
        // server's answer — the only thing that knows what its chooser would re-send.
        let readers = retryWordsAreTheReaders
        guard !sending, !retryInFlight else { return }
        if !readers, serverRetryText.isEmpty, serverRetryAttachments.isEmpty, serverRetrySender == nil, !serverNothingToResend {
            await refreshRetryText()
        }
        // Nothing of anybody's to re-send — the failure landed on a turn nobody sent, and the server
        // said so. The press sends the platform's own sentence in the reader's name
        // (`AutoRetryLogic.continueMessage`, quoted under the button they pressed), through the same
        // send as anything typed, so the composer's provider pick travels with it.
        if !readers, serverRetryText.isEmpty, serverNothingToResend {
            retryInFlight = true
            defer { retryInFlight = false }
            sendingAutoRetry = true
            defer { sendingAutoRetry = false }
            await send(overrideText: AutoRetryLogic.continueMessage, overrideAttachments: [])
            return
        }
        switch RetryRoute.of(loadedText: readers ? last.text : "",
                             loadedSender: readers ? last.sessionMessage : nil,
                             serverText: serverRetryText, serverSender: serverRetrySender,
                             serverRepliedTo: serverRetryRepliedTo,
                             serverExternalSender: serverRetryExternalSender) {
        case .nothing:
            return
        case .serverResend:
            retryInFlight = true
            defer { retryInFlight = false }
            await resendFromSession()
        case .send(let text):
            retryInFlight = true
            defer { retryInFlight = false }
            sendingAutoRetry = true
            defer { sendingAutoRetry = false }
            // The files of the bubble THOSE words came from — or the attachments the server's
            // chooser found on the turn when this window holds no echoed bubble for it.
            await send(overrideText: text, overrideAttachments: readers ? last.attachments : serverRetryAttachments)
        }
    }

    /// The Retry of another Orbit session's message: the server re-sends it as the automatic retry
    /// would — that session's, signed and with the request it was, charged to nobody's hourly limit
    /// (docs/session-request-reply-contract.md §2.1). Never through `send`, which would say the words
    /// again in the owner's name. It carries no key: the server derives one from the failed message,
    /// so a second press is the turn already queued (criterion 19). Web parity:
    /// `resendSessionRetryMessage`.
    private func resendFromSession() async {
        sending = true
        defer { sending = false }
        do {
            // What the composer has picked, if anything: pressing Retry after choosing a provider
            // means "re-send this there", and the server moves the session as it would on a send.
            _ = try await api.resendRetryMessage(sessionID: sessionID,
                                                 provider: pendingResumeProvider,
                                                 account: pendingResumeProvider != nil ? pendingResumeAccount : nil,
                                                 model: retryModel)
            statusMessage = ComposerLogic.statusAfterAcceptedSend(statusMessage)
        } catch {
            statusMessage = TeamAccounts.refusal(error) ?? ComposerLogic.sendFailureMessage(error)
        }
        // The card reads the retry state off the session detail; the re-send has just changed it.
        await refreshRetryState()
    }

    /// The model "Retry on <model>" is re-sending on, for the length of that press: the server's re-send
    /// carries it, as `send` carries `modelID`. Nil for every other Retry, which runs on the session's own.
    private var retryModel: String?

    /// The model the provider-error card offers: the composer's next one after the session's, as its
    /// model menu lists them (the composer's provider, which the re-send goes out on) — nil until those
    /// models are known, or when it lists no other (web `modelAfterCurrent`).
    var nextRetryModel: ModelOption? {
        guard providerCapabilitiesResolved else { return nil }
        return AutoRetryLogic.modelAfterCurrent(
            modelID, in: AgentDefaults.models(engine: engine, provider: provider,
                                              catalog: modelCatalog, configured: configuredProviders))
    }

    /// The provider-error card's "Retry on <model>" (docs/mocks/agy-output-retries, web parity): the
    /// model picked as the composer's model menu picks it — effort kept to what it allows — then the
    /// same press as Retry, on it. The session stays on that model afterwards.
    func retryOnModel(_ model: String) async {
        guard !sending, !retryInFlight else { return }
        let nextEffort = AgentDefaults.normalizedEffort(
            effort, for: engine, provider: provider, model: model,
            catalog: modelCatalog, configured: configuredProviders)
        let resetEffort = nextEffort != effort
        selectModel(model)
        if resetEffort { effort = nextEffort }
        await applyConfig(model: model, effort: resetEffort ? nextEffort.rawValue : nil)
        retryModel = model
        defer { retryModel = nil }
        await retryLastMessage()
    }

    // MARK: auto-retry (the quota / provider-error card)

    /// When the retry armed by a spent quota or a transient provider error fires, or nil when
    /// nothing is armed. Read off the worktree bar's `SessionDetail` snapshot — one GET /sessions/:id
    /// already serves both, and a second poll for the same document would be the same request twice.
    var armedRetryAt: Date? { worktree.detail?.retryAt.flatMap(RelativeTime.parse) }
    /// Attempts already spent on the current outage — what separates "never armed" from "gave up".
    var retryAttempts: Int { worktree.detail?.retryAttempts ?? 0 }
    /// The provider whose outage the card names: the SESSION's own, never the composer's pending
    /// pick. Picking a provider for the next turn — exactly what a person does when a quota is spent
    /// — writes the same `provider` this console otherwise shows, and it renamed the provider that
    /// had failed, so a card about claude's spent window read as deepseek's. The detail is the
    /// freshest word on what the session runs; the console's own provider is the fallback for a
    /// detail that has not loaded.
    var outageProvider: String { worktree.detail?.provider ?? provider }
    /// The same provider as the auto-retry card names it — "Qwen (Model Studio)", "Claude Code", never the slug (web
    /// `outageProviderName`).
    var outageProviderName: String {
        SessionProviderChoices.providerName(
            on: engine, SessionProviderChoices.current(engine: engine, provider: outageProvider,
                                                       in: engineProviders, sources: choiceSources))
    }

    /// Re-read the armed retry. Called when an auto-retry card appears: the server arms the retry as
    /// the failing turn settles, and a session that just went terminal is exactly the one the
    /// worktree poll stops fetching (see `WorktreeModel.startPolling`), so without this the card
    /// would show the state from before the failure.
    func refreshRetryState() async { await worktree.loadDetail() }

    /// Turn the pending auto-retry off, or put it back at `at`. The server dropped its copy of the
    /// instant when the retry was cancelled, so re-arming carries one the card re-derived from the
    /// same reply the server read it off (`AutoRetryLogic.State.rearmAt`).
    func setAutoRetry(armedAt at: Date?) async {
        do {
            if let at {
                try await api.armAutoRetry(sessionID: sessionID, at: at)
            } else {
                try await api.cancelAutoRetry(sessionID: sessionID)
            }
        } catch {
            statusMessage = l10n.t(OrbitL10n.Sessions.transcriptAutoRetryChangeFailed, ["error": .text(APIClient.failureReason(error))])
        }
        // Refetch either way: the card renders the server's answer, not the click.
        await worktree.loadDetail()
    }

    /// A holder that did not let go within the resends. Carried as an error so the one catch below
    /// decides what is shown, rather than the wait writing to the screen from inside the post.
    private struct TaskRunStillHeld: Error { let conflict: TaskRunHandoff.Conflict }
    /// No answer came within `sendAnswerTimeout`, and the request was ended (web `SendNotAnsweredError`).
    private struct SendNotAnswered: Error {}
    /// The line a same-key replay shows while it waits out a dropped connection.
    private var retryingNotice: String { l10n.t(OrbitL10n.Sessions.consoleMoreRetrying) }

    /// POST the turn, replaying it through a transient failure — the gateway answering 503 while the
    /// apiserver restarts, a mobile connection dropped mid-request. Safe to replay because the
    /// request carries a `clientTurnId` the server is idempotent on: a retry either queues the
    /// message or is handed back the turn a lost attempt already queued, never a second one.
    private func postTurn(resuming: Bool, clientTurnId: String, text: String, shell: Bool,
                          attachmentIds: [String], queueForNextTurn: Bool = false,
                          wikiContext: WikiChatContext? = nil,
                          driveContext: DriveChatContext? = nil,
                          scheduleContext: SchedulePageChatContext? = nil,
                          skipTranslation: Bool = false,
                          optimizedTranslation: String? = nil,
                          stopsTurn: Bool = false) async throws -> TurnAccepted {
        // Built once, for the same reason the endpoint is chosen once: every attempt must send the
        // identical request, and the pills it reads stay editable while a retry waits.
        let resumeRequest = ResumeRequest(clientTurnId: clientTurnId, content: text,
                                          kind: shell ? "shell" : "message",
                                          model: modelID, permissionMode: permissionMode.rawValue,
                                          // Resume config is authoritative. Keep the empty string
                                          // so Default clears a stale server-side model variant.
                                          effort: effort.rawValue,
                                          // Same authority as effort, and sent as a value rather
                                          // than only when true: a resume is the one moment a
                                          // dormant session can leave the lane, so leaving it has
                                          // to travel as clearly as joining it.
                                          fastMode: fastMode,
                                          attachmentIds: attachmentIds.isEmpty ? nil : attachmentIds,
                                          provider: pendingResumeProvider,
                                          account: pendingResumeProvider != nil ? pendingResumeAccount : nil,
                                          // Only ever the answer to the question that asked about
                                          // stopping this exact run, and only for this one send.
                                          stopSessionId: confirmedStopSessionID,
                                          // A Scheduled page chat's view, which revives it too.
                                          context: scheduleContext,
                                          // A wiki chat's page and selection, which revive it too.
                                          wikiContext: wikiContext,
                                          driveContext: driveContext,
                                          skipTranslation: skipTranslation ? true : nil,
                                          optimizedTranslation: optimizedTranslation)
        let turnRequest = ComposerLogic.makeTurn(clientTurnId: clientTurnId, text: text,
                                                 shell: shell, attachmentIds: attachmentIds,
                                                 queueForNextTurn: queueForNextTurn, wikiContext: wikiContext,
                                                 driveContext: driveContext,
                                                 context: scheduleContext,
                                                 skipTranslation: skipTranslation,
                                                 optimizedTranslation: optimizedTranslation)
        // "Stop and send this instead": one request stops the turn and files the message, and the
        // server files both once per `clientTurnId`, so it replays like the others.
        let interruptRequest = stopsTurn
            ? SessionInterruptRequest(clientTurnId: clientTurnId, content: text,
                                      attachmentIds: attachmentIds.isEmpty ? nil : attachmentIds)
            : nil
        // Claimed on every attempt, a Retry's too, for the same reason as the first (`interruptAndSend`).
        if stopsTurn { interruptFollowUpClientTurnId = clientTurnId }
        // A run that is letting go frees the task within a couple of seconds, so this waits it out
        // rather than handing the reader a refusal about a situation that is already resolving.
        // The identical request goes back out — same `clientTurnId` — so the server either queues
        // the message once or answers from the receipt of an attempt that got through.
        // All of it — the same-key replays of a dropped connection and a wait for a run letting go —
        // inside the one answer deadline: past it the request is ended, and the bubble reads
        // `Not sent` with Retry (board 04-native-parity, decisions 3 and 4; web `answerDeadline`).
        return try await answered(within: sendAnswerTimeout) {
            try await self.postTurnReplaying(resuming: resuming, resumeRequest: resumeRequest, turnRequest: turnRequest,
                                             interruptRequest: interruptRequest)
        }
    }

    /// Run `work`, ending it when no answer has come within `seconds`: the work is cancelled (which
    /// ends its HTTP request) and `SendNotAnswered` is thrown in its place.
    private func answered<T: Sendable>(within seconds: TimeInterval,
                                       _ work: @escaping @Sendable @MainActor () async throws -> T) async throws -> T {
        try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask { try await work() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
                throw SendNotAnswered()
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw SendNotAnswered() }
            return first
        }
    }

    private func postTurnReplaying(resuming: Bool, resumeRequest: ResumeRequest,
                                   turnRequest: SessionTurnRequest,
                                   interruptRequest: SessionInterruptRequest?) async throws -> TurnAccepted {
        var waits = 0
        while true {
            do {
                return try await retryingTransientFailures { () async throws -> TurnAccepted in
                    if resuming { return try await self.api.resume(sessionID: self.sessionID, resumeRequest) }
                    if let interruptRequest {
                        return try await self.api.interruptAndSend(sessionID: self.sessionID, interruptRequest)
                    }
                    return try await self.api.sendTurn(sessionID: self.sessionID, turnRequest)
                }
            } catch {
                guard let conflict = TaskRunHandoff.readConflict(error, l10n: self.l10n),
                      conflict.kind == .ending else { throw error }
                // Past this, whatever is holding the engine is not the shutdown this was waiting
                // for, and going on would be a request every two seconds for as long as the window
                // stays open. So it stops and says the true thing instead.
                guard waits < TaskRunHandoff.resendMaxAttempts else {
                    throw TaskRunStillHeld(conflict: TaskRunHandoff.stillHeldAfterWaiting(conflict, l10n: self.l10n))
                }
                waits += 1
                runConflict = conflict
                // Shown by whoever this send came from, the same as the settled answer below:
                // a wait that appeared in a different place than its outcome would read as two
                // separate events happening to one message.
                runConflictFromRetry = sendingAutoRetry
                try await Task.sleep(nanoseconds: UInt64(TaskRunHandoff.resendAfter * 1_000_000_000))
            }
        }
    }

    /// Run a send that is safe to replay verbatim, retrying only connection-level failures (see
    /// `ComposerLogic.isRetriableSendFailure`) on a short backoff. Both callers post something the
    /// server dedupes — a turn by its `clientTurnId`, a decision by only applying to a still-PENDING
    /// approval — so a lost response costs a repeat request, never a repeated action.
    private func retryingTransientFailures<T>(_ post: () async throws -> T) async throws -> T {
        var attempt = 0
        while true {
            do {
                let result = try await post()
                if attempt > 0 { statusMessage = nil }   // the retry notice, now moot
                return result
            } catch {
                // An ended request (its answer deadline passed) is not a dropped connection to replay.
                guard !Task.isCancelled, attempt < ComposerLogic.sendRetryDelaysMs.count,
                      ComposerLogic.isRetriableSendFailure(error) else { throw error }
                // Explain the wait — this is otherwise a silent spinner for several seconds.
                // Cleared above on success; taken down by the send's own answer if the retries run out.
                statusMessage = retryingNotice
                try? await Task.sleep(nanoseconds: ComposerLogic.sendRetryDelaysMs[attempt] * 1_000_000)
                attempt += 1
            }
        }
    }

    private func showStatusCommand() {
        let window: Int? = (engine == "opencode" || engine == "pi") && modelID.isEmpty
            ? nil
            : state.contextWindow ?? AgentDefaults.contextWindow(for: modelID, catalog: modelCatalog,
                                                                 configured: configuredProviders,
                                                                 provider: provider)
        let primary = planUsage?.bindingRow(model: modelID)
        let rows = ComposerHostCommand.statusRows(ComposerStatusSnapshot(
            surface: "App",
            sessionTitle: isDraft ? nil : "Current session",
            sessionStatus: isDraft ? nil : sessionStatus.rawValue,
            agentName: agentName,
            engine: ProviderEngines.cliName(engine),
            provider: SessionProviderChoices.providerName(
                on: engine, SessionProviderChoices.current(engine: engine, provider: provider,
                                                           in: engineProviders, sources: choiceSources)),
            model: modelID,
            permissionMode: permissionMode.rawValue,
            effort: effort.label,
            // Passed only while it is on, the way web's snapshot carries it: a false here would be
            // indistinguishable from a session that has no lane, which is the same thing it means.
            fastMode: fastMode ? true : nil,
            contextTokens: state.contextTokens,
            contextWindow: window,
            planUsageLabel: primary?.label,
            planUsagePercent: primary?.percent))
        let card = LocalStatusCard(rows: rows, afterItemID: state.items.last?.id)
        localStatusCards = Array((localStatusCards + [card]).suffix(5))
    }

    /// Draft send: create a brand-new session for the agent (mirrors the web composer's create path
    /// when there's no live/resumable selection). A leading `!` seeds a shell first turn; staged
    /// attachments (uploaded session-less) ride along via `attachmentIds`. On success the caller
    /// opens the live console; the pills already carry the agent's seeded config.
    private func createDraftSession() async {
        guard !placementBlocked else { return }
        // A new Wiki or Drive chat: its first message makes the chat through the wiki's door (contract `chat.create`), with
        // the files staged here and what the toolbar shows. Words go first: files ride with them, never alone.
        if let create = wikiChat?.create {
            guard !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            sending = true
            defer { sending = false }
            let made = await create(WikiChatLogic.FirstMessage(
                words: withDriveVideoPaths(composerText), attachmentIds: pendingAttachments.compactMap(\.remoteID),
                model: providerCapabilitiesResolved || driveDraftSeed?.model != nil ? modelID : nil,
                permissionMode: permissionMode.rawValue,
                effort: effort.rawValue, fastMode: fastMode, assignedRunnerId: explicitMachine?.runnerId))
            guard made else { return }
            composerText = ""
            composerRefs = [:]
            composerCaretUTF16 = nil
            composerPendingCaretUTF16 = nil
            pendingAttachments = []
            if permissionModeWasEdited { rememberDefaultPermissionMode(permissionMode.rawValue) }
            return
        }
        guard let agent = draftAgent else { return }
        let (text, shell) = ComposerLogic.parseShell(composerText)
        let materializedText = shell ? materializedComposerText(text) : withDriveVideoPaths(materializedComposerText(text))
        let materializedDraft = materializedComposerText()
        guard !materializedText.isEmpty || (!shell && canSendAttachmentsAlone) else {
            if shell { clearComposerDraft() }
            return
        }
        if let projectID = coordinatorForProjectID, !shell {
            await replaceCoordinator(projectID, in: agent, firstMessage: materializedText)
            return
        }
        let attachmentIds = pendingAttachments.compactMap(\.remoteID)
        // A message is drawn as the bubble it will be and waits there for its session (a `!cmd` does not).
        if !shell {
            guard draftPending == nil, !sending else { return }
            let skip = promptOptimizer.skipTranslation(sending: composerText)
            let optimizedTranslation = promptOptimizer.optimizedTranslation(sending: composerText)
            cancelOptimizePrompt()
            promptOptimizer.dismiss()
            let requestID = UUID().uuidString.lowercased()
            draftPending = DraftPending(
                clientRequestId: requestID,
                request: draftRequest(agent, prompt: materializedText, shell: false, attachmentIds: attachmentIds,
                                      skipTranslation: skip, optimizedTranslation: optimizedTranslation,
                                      clientRequestId: requestID),
                draft: materializedDraft, text: materializedText,
                attachments: pendingAttachments.compactMap { att in
                    att.remoteID.map { TurnAttachment(id: $0, mime: att.mimeType, name: att.filename) }
                },
                staged: pendingAttachments)
            clearComposerDraft()
            pendingAttachments = []
            // No model of the person's own, and Orbit's not accepted yet: the message waits under the card.
            if orbitOffer != nil {
                orbitStartError = nil
                orbitHeld = true
                return
            }
            await deliverDraftPending()
            return
        }
        sending = true
        defer { sending = false }
        do {
            let skip = promptOptimizer.skipTranslation(sending: composerText)
            let optimizedTranslation = promptOptimizer.optimizedTranslation(sending: composerText)
            cancelOptimizePrompt()
            promptOptimizer.dismiss()
            let session = try await api.createSession(draftRequest(
                agent, prompt: materializedText, shell: shell, attachmentIds: attachmentIds,
                skipTranslation: skip, optimizedTranslation: optimizedTranslation))
            promptOptimizer.sent()
            composerHistoryStore.push(sessionID: session.id, text: materializedText, shell: shell)
            clearComposerDraft()
            composerHistory.reset()
            pendingAttachments = []
            draftSessionCreated(session)
        } catch {
            statusMessage = failed(OrbitL10n.Sessions.consoleMoreStartFailed, error)
        }
    }

    /// Start a new coordinator's Send (board coordinator-replace-model ⑦): the server completes the current
    /// coordinator, starts the next one in this workspace on what the draft shows, and queues the draft after its
    /// opening. Then the draft goes to the new conversation, as any first message does.
    private func replaceCoordinator(_ projectID: String, in agent: Agent, firstMessage: String) async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        statusMessage = nil
        do {
            let opened = try await api.replaceProjectCoordinator(
                projectID, workspaceID: agent.id,
                successor: ReplaceCoordinatorSuccessor(
                    engine: engine, provider: provider,
                    model: providerCapabilitiesResolved ? modelID : nil,
                    effort: effort.rawValue.isEmpty ? nil : effort.rawValue),
                message: firstMessage)
            let session = try await api.session(opened.sessionId)
            coordinatorForProjectID = nil
            clearComposerDraft()
            composerHistory.reset()
            draftSessionCreated(session)
        } catch {
            statusMessage = CoordinatorDraftCopy.failed(APIClient.failureReason(error), l10n: l10n)
        }
    }

    private func draftRequest(_ agent: Agent, prompt: String, shell: Bool, attachmentIds: [String],
                              skipTranslation: Bool = false,
                              optimizedTranslation: String? = nil,
                              clientRequestId: String? = nil,
                              orbit: OrbitModelsStart? = nil) -> CreateSessionRequest {
        // On Orbit's own model, named rather than left to the server's default: the workspace may still say what came
        // before the credit was accepted. A `!cmd` before that starts as it does without them.
        let onOrbit = orbit ?? orbitStart.flatMap { $0.accepted && provider == $0.row.slug ? $0 : nil }
        let pick = onOrbit?.pick ?? draftPick ?? draftFallback
        let model = onOrbit.map { start in start.row.models.contains { $0.value == modelID } ? modelID : start.model.value }
            ?? (providerCapabilitiesResolved && !(draftOnOrbit && pick == nil) ? modelID : nil)
        return CreateSessionRequest(
            // Send the raw effort — "" (Default) included:
            // the pill is seeded from the agent's default, so an explicit Default must stick
            // rather than fall back to the agent's effort server-side. Web parity (AgentView).
            // Until a custom provider identity is resolved, this draft's visible model is only
            // a placeholder. Omit it so the server applies the configured provider's own
            // default instead of persisting a guessed Claude model.
            prompt: prompt,
            agentId: agent.id, assignedRunnerId: explicitMachine?.runnerId,
            // Only an explicit pick travels, and it is the pair — the engine the hero picked and the
            // credential of it (contract §3.2). Leaving both off keeps the server's
            // inherit-from-workspace path, which re-checks that pair as it starts the session.
            // A fallback travels too: the workspace's pair is the one that can't run here.
            engine: pick?.engine,
            provider: pick?.provider,
            model: model,
            permissionMode: permissionMode.rawValue, effort: effort.rawValue,
            // Sent only when on, like every other override that has an "off" default: a
            // session that never touched Speed starts without the lane rather than with an
            // explicit false the server would have to remember anyway.
            fastMode: fastMode ? true : nil,
            shell: shell ? true : nil,
            attachmentIds: attachmentIds.isEmpty ? nil : attachmentIds,
            // Only an explicit pick, as with the provider: none leaves it to the workspace's
            // account, or to Automatic, which the server resolves when it creates the session.
            codexAccount: provider == "codex" ? draftCodexAccount : nil,
            claudeAccount: provider == "claude" ? draftClaudeAccount : nil,
            antigravityAccount: provider == "antigravity" ? draftAntigravityAccount : nil,
            kimiAccount: provider == "kimi" ? draftKimiAccount : nil,
            cursorAccount: provider == CursorRuntime.engine ? draftCursorAccount : nil,
            // The folder page this draft was opened from, if any: the session is filed in it as
            // it is created (§3.3). Omitted for a draft from a list.
            folderId: draftFolderID,
            // D2: the opening message is the unedited optimized text. Only ever `true` or absent.
            skipTranslation: skipTranslation ? true : nil,
            // D2: …or its reading copy, with the optimizer's agent-language prompt to release it with.
            optimizedTranslation: optimizedTranslation,
            // The first message's key; a `!cmd` first turn sends none.
            clientRequestId: clientRequestId,
            visibility: draftVisibility)
    }

    private func draftSessionCreated(_ session: Session) {
        // The pick was this session's binding; nothing to write back. The next draft here
        // opens on it anyway, because the default is read from what the project last ran.
        draftPick = nil
        draftFallback = nil
        draftCodexAccount = nil
        draftClaudeAccount = nil
        draftAntigravityAccount = nil
        draftKimiAccount = nil
        draftCursorAccount = nil
        // The Mode pick is different: without a write-back it lived on this one session, while
        // the runs nobody starts from a composer — task-launched, MCP-created — keep resolving
        // the ACCOUNT default server-side. Web parity, and best-effort: a failed write costs a
        // remembered default, never a wrong dispatch.
        if permissionModeWasEdited { rememberDefaultPermissionMode(permissionMode.rawValue) }
        managedWorkSent()
        onSessionCreated?(session)
    }

    /// POST the waiting first message — the press, or Retry — under its own `clientRequestId`, inside the
    /// 20 s answer deadline, and settle the bubble by the answer: the session opens with it, or it reads
    /// `Not sent`. The request is the one built at the press, so a repeat is the same request.
    private func deliverDraftPending() async {
        guard let pending = draftPending, !sending else { return }
        sending = true
        defer { sending = false }
        draftPending?.reason = nil
        statusMessage = nil
        let request = pending.request
        do {
            let session = try await answered(within: sendAnswerTimeout) {
                try await self.retryingTransientFailures { try await self.api.createSession(request) }
            }
            promptOptimizer.sent()
            composerHistoryStore.push(sessionID: session.id, text: pending.text, shell: false)
            draftPending = nil
            draftSessionCreated(session)
        } catch {
            if statusMessage == retryingNotice { statusMessage = nil }
            draftPending?.reason = error is SendNotAnswered ? UserBubble.notAnsweredReason : APIClient.failureReason(error)
        }
    }

    /// A first message's `Not sent` Retry: the same request, the same `clientRequestId`.
    func retryDraftPending() async {
        guard draftPending?.reason != nil else { return }
        await deliverDraftPending()
    }

    /// A first message's `Not sent` Put back: the bubble goes, and its words and files go back in the
    /// composer, under anything typed since. Nothing is sent.
    func putBackDraftPending() {
        guard let pending = draftPending, pending.reason != nil, !sending else { return }
        draftPending = nil
        composerText = composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? pending.draft : composerText + "\n\n" + pending.draft
        let staged = Set(pendingAttachments.compactMap(\.remoteID))
        pendingAttachments += pending.staged.filter { $0.remoteID.map { !staged.contains($0) } ?? true }
    }

    func updatePlacement(for workspace: Agent, runners: [Runner]) {
        guard workspace.id == draftAgent?.id else { return }
        if workspace != draftAgent { machinePreview = nil }
        draftAgent = workspace
        if explicitMachine == nil { draftMachineID = nil }
        adoptPlacementRunner(runners)
    }

    func selectMachine(_ id: String?, runners: [Runner]) {
        draftMachineID = id
        adoptPlacementRunner(runners)
    }

    func refreshMachinePreview(for workspaceID: String, parameters: [String: String], agents: AgentsModel) async {
        let preview = try? await api.previewMachine(in: workspaceID, parameters: parameters)
        guard !Task.isCancelled, draftAgent?.id == workspaceID, placementParameters == parameters else { return }
        machinePreview = preview
        adoptPlacementRunner(agents.runnerRows)
    }

    private func adoptPlacementRunner(_ runners: [Runner]) {
        let id = explicitMachine?.runnerId ?? machinePreview?.runnerId ?? automaticMachine?.runnerId ?? draftAgent?.recommendedRunnerID
        guard runnerID != id else { return }
        runnerID = id
        // Accounts and commands belong to their runner. Keep the prompt, attachments and engine pick.
        draftCodexAccount = nil
        draftClaudeAccount = nil
        draftAntigravityAccount = nil
        draftKimiAccount = nil
        draftCursorAccount = nil
        let row = id.flatMap { id in runners.first { PublicID.storageKey($0.id) == PublicID.storageKey(id) } }
        if let row {
            adoptRunnerSnapshot(row)
        } else {
            clearRunnerSnapshot()
            runnerName = nil
        }
        applySlashItems(from: row)
        if modelSelectionRevision.isPristine {
            modelID = draftModelSeed(AgentDefaults.defaultModel(engine: engine, provider: provider, catalog: modelCatalog,
                configured: configuredProviders, runtimeDefaults: runtimeDefaultModels))
        }
        effort = AgentDefaults.normalizedEffort(effort, for: engine, provider: provider, model: modelID,
                                               catalog: modelCatalog, configured: configuredProviders)
    }

    /// Draft footer/slash seed (no stream): load the `/` command + skill set for the agent and,
    /// best-effort, the agent's runner plan usage — mirrors the live `run()`.
    func prepareDraft() async {
        // Refresh model context first so a newly reported Runtime default settles before optional
        // slash discovery. The draft already has AgentsModel's cached seed, so failure keeps it.
        var agentRunner: Runner?
        if runnerID != nil {
            if let rows = await fetchRunners() {
                fleetKnowsCursor = rows.contains(where: CursorRuntime.runnerKnows)
                // Placement may have changed while this request was in flight.
                agentRunner = rows.first { $0.id == runnerID }
                if let agentRunner {
                    adoptRunnerSnapshot(agentRunner)
                } else {
                    clearRunnerSnapshot()
                }
            } else {
                clearCodexResetAdmission()
            }
        }
        applySlashItems(from: agentRunner)
        let pools = try? await api.providerPools()
        let shared = try? await api.sharedPools()
        if let providers = try? await api.providers() {
            adoptProviders(providers, pools: pools ?? providerPools, shared: shared ?? sharedPools)
        }
        settleDraftModel(runnerLoaded: agentRunner != nil && agentRunner?.id == runnerID)
    }

    /// The machine as AgentsModel's later reads have it: an engine signed in somewhere else while this draft is open
    /// opens its send (`draftCantRun`), without leaving the page.
    func adoptDraftRunner(_ runner: Runner?) {
        guard isDraft, let runner, runner.id == runnerID else { return }
        adoptRunnerSnapshot(runner)
        applySlashItems(from: runner)
        settleDraftModel(runnerLoaded: true)
    }

    private func settleDraftModel(runnerLoaded: Bool) {
        // AgentsModel resolves the seed from its cached runner snapshot so the composer is correct
        // immediately. Re-resolve only while no explicit picker action has ever occurred.
        if isDraft, modelSelectionRevision.isPristine {
            let fallback = AgentDefaults.refreshedDefaultModel(
                currentModel: modelID, engine: engine, provider: provider, catalog: modelCatalog,
                configured: configuredProviders, runtimeDefaults: runtimeDefaultModels,
                runnerSnapshotLoaded: runnerLoaded,
                configuredProvidersLoaded: configuredProvidersLoaded)
            modelID = draftModelSeed(fallback, runtimeDefaults: runtimeDefaultModels)
        }
        // OpenCode variants are model-defined, so this is the first point where a stored
        // value can be validated against the runner catalog.
        effort = AgentDefaults.normalizedEffort(
            effort, for: engine, provider: provider, model: modelID, catalog: modelCatalog,
            configured: configuredProviders)
    }

    /// Read the reset operation list when the iOS Plan usage sheet opens. An active operation may
    /// have been started by another device, so the sheet follows it instead of racing a second POST.
    func loadCodexResetOperations() async {
        guard let runnerID else { return }
        do {
            let operations = try await api.codexRateLimitResetOperations(runnerID: runnerID)
            codexResetOperations = operations
            if let active = operations.active {
                codexResetOperation = active
                startCodexResetPolling(active.id)
            } else {
                // Do not surface an arbitrary old operation on every open. Only replace the one
                // this console was already following when the list says it has now settled.
                if let current = codexResetOperation,
                   let latest = operations.latest, latest.id == current.id {
                    codexResetOperation = latest
                }
                codexResetPollTask?.cancel()
                codexResetPollTask = nil
                codexResetPollingOperationID = nil
                await refreshCodexResetRunner()
            }
            codexResetError = nil
        } catch {
            codexResetError = APIClient.failureReason(error)
        }
    }

    /// Confirm and start one reset-credit operation. Reusing `codexResetRequestID` after a dropped
    /// POST makes a user retry idempotent instead of spending a second credit.
    func useCodexReset() async {
        guard !codexResetBusy,
              codexResetEligible,
              let runnerID,
              let fingerprint = codexResetBlock?.accountFingerprint else { return }
        codexResetBusy = true
        codexResetError = nil
        let requestID = codexResetRequestID ?? UUID().uuidString.lowercased()
        codexResetRequestID = requestID
        let request = CreateCodexRateLimitResetRequest(
            clientRequestId: requestID,
            accountFingerprint: fingerprint,
            workspaceId: agentID)
        do {
            let response = try await api.createCodexRateLimitReset(runnerID: runnerID, request)
            codexResetRequestID = nil
            codexResetOperation = response.operation
            codexResetOperations = CodexRateLimitResetOperations(
                active: response.operation.isActive ? response.operation : nil,
                latest: response.operation)
            if response.operation.isActive {
                startCodexResetPolling(response.operation.id)
            } else {
                await refreshCodexResetRunner()
            }
        } catch {
            let refusal = APIClient.refusalCode(error)
            codexResetError = codexResetRefusalReason(refusal)
                ?? l10n.t(OrbitL10n.Sessions.composerResetRefused, ["reason": .text(APIClient.failureReason(error))])
            // The refusal may reflect a newer heartbeat, account choice, or snapshot than the
            // one that rendered this sheet. Refresh the runner before leaving the stale button in
            // place; the next eligibility pass can then disable or hide it for the right reason.
            await refreshCodexResetRunner()
            // Another device may already own the one-operation slot. Read it and follow that
            // operation rather than hiding the card behind a generic POST error.
            if refusal == "OPERATION_IN_FLIGHT" {
                await loadCodexResetOperations()
            } else if refusal != nil {
                codexResetRequestID = nil
            }
        }
        codexResetBusy = false
    }

    private func startCodexResetPolling(_ operationID: String) {
        guard let runnerID else { return }
        if codexResetPollTask != nil, codexResetPollingOperationID == operationID { return }
        codexResetPollTask?.cancel()
        codexResetPollingOperationID = operationID
        codexResetPollTask = Task { [weak self] in
            defer {
                if self?.codexResetPollingOperationID == operationID {
                    self?.codexResetPollTask = nil
                    self?.codexResetPollingOperationID = nil
                }
            }
            while !Task.isCancelled {
                await VisibilityGate.app.pause(2.5)   // not while the app cannot be seen (§4 R3)
                guard let self, !Task.isCancelled else { return }
                do {
                    let operation = try await self.api.codexRateLimitResetOperation(
                        runnerID: runnerID, operationID: operationID)
                    self.codexResetOperation = operation
                    self.codexResetOperations = CodexRateLimitResetOperations(
                        active: operation.isActive ? operation : nil,
                        latest: operation)
                    if !operation.isActive {
                        await self.refreshCodexResetRunner()
                        return
                    }
                    self.codexResetError = nil
                } catch {
                    self.codexResetError = APIClient.failureReason(error)
                }
            }
        }
    }

    private func refreshCodexResetRunner() async {
        guard let runnerID else { return }
        guard let rows = try? await api.runners() else {
            clearCodexResetAdmission()
            return
        }
        guard let runner = rows.first(where: { $0.id == runnerID }) else {
            clearCodexResetAdmission()
            return
        }
        adoptRunnerSnapshot(runner)
    }

    /// The composer's Stop: end the turn, and end the background work the session left running with
    /// it — the job, dev server or watcher the stopped turn started is still the thing the person
    /// pointing at Stop can see running. Explicit on the request, and the only caller that asks for
    /// it: a plain interrupt kills nothing, and the session itself is not ended by either.
    func interrupt() async {
        do { try await api.interrupt(sessionID: sessionID, stopBackgroundWork: true) }
        catch { statusMessage = l10n.t(OrbitL10n.Sessions.consoleMoreInterruptFailed) }
    }

    // MARK: coordinator handoff (docs/coordinator-handoff.md)

    /// The waits a handover would move, for the confirm. A failed read is no row rather than no
    /// confirm: the waits move either way, the row only names them.
    func coordinatorPendingWaits(projectID: String) async -> [CoordinatorPendingWait] {
        (try? await api.coordinatorPendingWaits(projectID)) ?? []
    }

    /// One of the handoff's presses. What it changed reaches this conversation as `session.updated`
    /// (every transition publishes it), so the answer is read only for a refusal.
    func coordinatorHandoff(projectID: String, _ action: CoordinatorHandoffAction,
                            successor: CoordinatorHandoffSuccessor? = nil) async {
        do { _ = try await api.coordinatorHandoff(projectID, action, successor: successor) }
        catch { statusMessage = CoordinatorHandoffCopy.Words(l10n).refusal(APIClient.failureReason(error)) }
    }

    /// Compact: the engine's own command, sent as if typed — no confirm, and the composer's draft
    /// stays where it is.
    func compactConversation() async {
        await send(overrideText: CoordinatorContextActions.compactCommand)
    }

    /// "Stop the current turn and send THIS instead" — one request, not a stop followed by a send
    /// (web parity, `interruptAndSend`). Two requests could not express it: the interrupt drops the
    /// follow-ups queued behind the running turn, so a send racing it might be deleted by it, and a
    /// send that landed first would be filed as a steer — written INTO the turn being stopped.
    ///
    /// The follow-up is filed as an ordinary queued message, so it shows as Queued and runs once the
    /// interrupted turn is actually over.
    func interruptAndSend() async {
        guard !sending, !waitingForUploads else { return }
        // Same wait as `send`: a chip staged while its bytes are still going up would otherwise be
        // left behind for good.
        if pendingAttachments.contains(where: \.isUploading) {
            waitingForUploads = true
            await waitForStagedUploads()
            waitingForUploads = false
        }
        let (parsedText, shell) = ComposerLogic.parseShell(composerText)
        let text = withDriveVideoPaths(materializedComposerText(parsedText))
        // A `!cmd` runs on the runner beside the engine, so it is not something the engine is
        // stopped for; the button is not offered for one, and this is the backstop.
        guard !shell, !text.isEmpty || canSendAttachmentsAlone else { return }
        let clientTurnId = UUID().uuidString
        let draft = materializedComposerText()
        let staged = pendingAttachments
        let turnAttachments = pendingAttachments.compactMap { att in
            att.remoteID.map { TurnAttachment(id: $0, mime: att.mimeType, name: att.filename) }
        }
        // Always queued: the follow-up waits for the interrupted turn's result, whether or not the
        // engine honours the stop.
        reducer.addOptimisticUser(clientTurnId: clientTurnId, text: text,
                                  attachments: turnAttachments, queued: true)
        // Kept until the server takes it, as `send` keeps one (`Not sent`, Retry, Put back).
        unsent.append(UnsentRecord(
            saved: UnsentSend(clientTurnId: clientTurnId, sessionID: sessionID, text: text, draft: draft,
                              attachments: turnAttachments, afterSeq: reducer.state.maxSeq, stopsTurn: true),
            takesChips: true, staged: staged))
        keepUnsent()
        // Claimed BEFORE the request goes out, because the `interrupt` event can beat its response
        // back here: the salvage below must already know this one message was not dropped.
        interruptFollowUpClientTurnId = clientTurnId
        awaitingReply = true
        publishStateNow()
        localSendTick &+= 1
        clearComposerDraft()
        composerHistory.reset()
        pendingAttachments = []
        // One request, so a refusal or no answer means nothing was queued: its bubble reads
        // `Not sent`, as any send's does.
        await deliver(clientTurnId, resuming: false)
    }

    /// Withdraw a message still waiting behind the in-flight turn (the queued bubble's Cancel button,
    /// web parity). Removes it from the local queue optimistically for instant feedback, then issues
    /// the server DELETE. Gated in the UI on a known `turnId` (the DELETE needs it); if the runner has
    /// already leased the message the server rejects the withdraw (409) and its durable `user` event
    /// lands it in the transcript as usual — so a lost race is a no-op, not an error.
    // MARK: Settings › Translation (board frames 4–6)

    /// Retry a held message whose translation failed (FAILED → TRANSLATING). The answer is the new
    /// state, drawn at once; the turn list's nudge brings the rest.
    func retryTurnTranslation(_ turnId: String) async {
        do {
            let answer = try await api.retryTurnTranslation(sessionID: sessionID, turnId: turnId)
            reducer.setTurnTranslation(turnId: turnId, answer.translation)
            publishStateNow()
        } catch {
            statusMessage = failed(OrbitL10n.Sessions.consoleMoreRetryFailed, error)
        }
    }

    /// Send as written: deliver a held message untranslated.
    func sendTurnAsWritten(_ turnId: String) async {
        do {
            let answer = try await api.sendTurnAsWritten(sessionID: sessionID, turnId: turnId)
            reducer.setTurnTranslation(turnId: turnId, answer.translation)
            publishStateNow()
        } catch {
            statusMessage = failed(OrbitL10n.Sessions.consoleMoreSendAsWrittenFailed, error)
        }
    }

    /// Cancel on a held message that failed to translate (web parity: `cancelTurn`): the queued
    /// Cancel's DELETE, and only on the server's yes the message leaves the conversation and what
    /// the owner typed goes back under any draft, its files with it. The server deletes a withdrawn
    /// turn's attachments, so their bytes are read first and staged as new uploads.
    func cancelUntranslated(_ bubble: UserBubble) async {
        guard SessionTranslation.offersCancel(bubble), let turnId = bubble.turnId,
              !cancellingHeld.contains(turnId) else { return }
        cancellingHeld.insert(turnId)
        defer { cancellingHeld.remove(turnId) }
        var files: [(ref: TurnAttachment, data: Data)] = []
        for ref in bubble.attachments {
            guard let data = await attachments.data(for: ref.id) else {
                onToast(ToastRequest(message: l10n.t(OrbitL10n.Sessions.transcriptCancelFailed),
                                     detail: l10n.t(OrbitL10n.Sessions.consoleMoreAttachmentsUnread), tone: .error))
                return
            }
            files.append((ref, data))
        }
        do {
            try await api.withdrawTurn(sessionID: sessionID, turnId: turnId)
        } catch {
            onToast(ToastRequest(message: l10n.t(OrbitL10n.Sessions.transcriptCancelFailed),
                                 detail: APIClient.failureReason(error), tone: .error))
            return
        }
        reducer.removeWithdrawnSteer(turnId: turnId)
        publishStateNow()
        let words = ComposerLogic.withdrawnText(of: bubble).map { bubble.shell ? "!" + $0 : $0 }
        composerText = HeldCancel.composer(composerText, restoring: words)
        for (ref, data) in files {
            let mime = ref.mime ?? "application/octet-stream"
            let ext = UTType(mimeType: mime)?.preferredFilenameExtension
            attach(filename: ref.name ?? "attachment" + (ext.map { "." + $0 } ?? ""), mimeType: mime, data: data)
        }
    }

    /// Retry a reply whose translation failed: it waits again until the live `translation` event.
    func retryReplyTranslation(_ seq: Int) async {
        do {
            try await api.retryReplyTranslation(sessionID: sessionID, seq: seq)
            reducer.markReplyRetrying(seq: seq)
            publishStateNow()
        } catch {
            statusMessage = failed(OrbitL10n.Sessions.consoleMoreRetryFailed, error)
        }
    }

    func cancelQueued(_ bubble: UserBubble) async {
        guard let turnId = bubble.turnId else { return }
        reducer.removeQueued(id: bubble.id)
        publishStateNow()
        do {
            try await api.withdrawTurn(sessionID: sessionID, turnId: turnId)
            // Withdrawing shouldn't silently eat what the user typed (interrupt parity): fold the
            // message back into the composer so it can be edited and resent. Only once the DELETE
            // succeeds — a rejected withdraw means the runner already leased it, so it lands in the
            // transcript and restoring would duplicate it. Taken back from the tray it comes back as a
            // withdrawn steer does (decided 2026-10-16, docs/mocks/steer-tray): an explicit press, so
            // a draft keeps its place above the words rather than losing them to it. A `!cmd` comes
            // back as the command it was. Attachments aren't rehydrated (the composer needs their
            // bytes), matching interrupt. Except a turn nobody typed — a wake, a delivery — which
            // would land in the composer as though the user had written it
            // (`ComposerLogic.restorableText`).
            if let words = ComposerLogic.withdrawnText(of: bubble) {
                let body = bubble.shell ? "!" + words : words
                composerText = composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? body : composerText + "\n\n" + body
            }
        } catch {
            showTransientStatus(l10n.t(OrbitL10n.Sessions.trayAlreadyProcessing))
        }
    }

    /// Messages under the held tag whose Cancel is out, by turn id: a second press waits for the first.
    private var cancellingHeld: Set<String> = []

    /// The held tag's Cancel (`Queued · runner full · Cancel`, web parity: `cancelHeldTurn`): withdraw
    /// a message the server accepted but no runner has taken, through the queued Cancel's DELETE —
    /// the session goes back to awaiting input. Unlike that Cancel nothing leaves the screen until
    /// the server answers; then the bubble goes and its words come back under any draft. Refused,
    /// a runner has it, and it stays. Attachments aren't rehydrated, as with Cancel.
    func cancelHeld(_ bubble: UserBubble) async {
        guard let turnId = bubble.turnId, !cancellingHeld.contains(turnId) else { return }
        cancellingHeld.insert(turnId)
        defer { cancellingHeld.remove(turnId) }
        let api = self.api
        let sessionID = self.sessionID
        switch await HeldCancel.press(bubble, withdraw: { try await api.withdrawTurn(sessionID: sessionID, turnId: $0) }) {
        case .withdrawn(let words):
            reducer.removeAcceptedTurn(turnId: turnId)
            publishStateNow()
            composerText = HeldCancel.composer(composerText, restoring: words)
        case .refused:
            showTransientStatus(HeldCancel.refused)
        }
    }

    /// Steers asked for back and not yet answered, by turn id: each one's bubble reads
    /// "Withdrawing…" and offers nothing more until the server answers (`withdrawSteer`).
    private(set) var withdrawingSteers: Set<String> = []

    /// Queued messages a Steer is out for, by turn id: each one's tray row reads "Sending…" and
    /// offers nothing more until the server answers (`steerQueued`).
    private(set) var steeringTurns: Set<String> = []

    /// Where each of this session's requests' ending turns stands, by request id, for the request's card
    /// to say — the turn waits there rather than in the tray (`OwnerRequests.resolutionTurns`;
    /// docs/mocks/owner-request-ended-turn, A) — and its Send now, the tray's Steer for that turn.
    @ObservationIgnored private var resolutionTurnsCache: (
        revision: Int,
        steering: Set<String>,
        steerOffered: Bool,
        progress: [String: ResolutionProgress]
    )?
    func resolutionTurns(turnRunning: Bool) -> ResolutionTurnsHost {
        let steerOffered = turnRunning && SteerDelivery.runtimeTakesMidTurnSteer(engine)
        let progress: [String: ResolutionProgress]
        if let cached = resolutionTurnsCache,
           cached.revision == structuralStateRevision,
           cached.steering == steeringTurns,
           cached.steerOffered == steerOffered {
            progress = cached.progress
        } else {
            let computed = OwnerRequests.resolutionTurns(
                state: state, steering: steeringTurns, steerOffered: steerOffered)
            resolutionTurnsCache = (structuralStateRevision, steeringTurns, steerOffered, computed)
            progress = computed
        }
        return ResolutionTurnsHost(progress: progress, consoleID: ObjectIdentifier(self)) { [weak self] turnId in
            guard let self, let bubble = self.state.queued.first(where: { $0.turnId == turnId }) else { return }
            Task { await self.steerQueued(bubble) }
        }
    }

    /// The tray above the composer (`PendingTray.rows`): the reader's messages nothing has read yet.
    /// `turnRunning` is the session's authoritative word that a turn is in flight, which the view
    /// reads as the Stop button does (`ComposerView.sendControls`): Steer is offered only then, and
    /// only on an engine that can take a message into a running turn.
    func pendingTrayRows(turnRunning: Bool) -> [PendingTrayRow] {
        PendingTray.rows(state: state, withdrawing: withdrawingSteers, steering: steeringTurns,
                         steerOffered: turnRunning && SteerDelivery.runtimeTakesMidTurnSteer(engine))
    }

    /// The tray's Steer: send a message queued for the next turn into the one running now (web
    /// parity: `WorkspaceView`'s `steerQueued`). The server makes it the steer it would have been
    /// (POST …/steer), and the row moves on from there as a steer does; with no turn left to join it
    /// stays queued, and is told so in the reader's terms.
    func steerQueued(_ bubble: UserBubble) async {
        guard let turnId = bubble.turnId, !steeringTurns.contains(turnId) else { return }
        steeringTurns.insert(turnId)
        defer { steeringTurns.remove(turnId) }
        do {
            try await api.steerQueuedTurn(sessionID: sessionID, turnId: turnId)
            reducer.markQueuedSteered(turnId: turnId)
            publishStateNow()
        } catch {
            if APIClient.refusalCode(error) == "CURRENT_WORK_UNAVAILABLE" {
                let detail = APIClient.refusalString(error, "reason") == "STEER_UNSUPPORTED"
                    ? l10n.t(OrbitL10n.Sessions.traySteerUnsupported)
                    : l10n.t(OrbitL10n.Sessions.trayTurnOver)
                onToast(ToastRequest(message: l10n.t(OrbitL10n.Sessions.traySteerRefused), detail: detail, tone: .info))
            } else {
                onToast(ToastRequest(message: l10n.t(OrbitL10n.Sessions.traySteerRefused),
                                     detail: APIClient.failureReason(error), tone: .error))
            }
        }
    }

    /// Take back a message sent into the running turn while nothing has read it yet — a steer's
    /// Withdraw (web parity: `WorkspaceView`'s `withdrawSteer`). The same DELETE as `cancelQueued`:
    /// the server deletes a steer no runner has taken yet, and asks the runner holding one to have
    /// its engine drop it unread, which only the engine can say it did — so unlike Cancel, nothing
    /// leaves the screen or comes back until the server answers. Then the bubble goes at once,
    /// ahead of the runner's own `withdrawn` delivery, and the words go back into the composer
    /// under whatever is being typed there: an explicit press, so a draft keeps its place above
    /// them instead of winning over them. Attachments aren't rehydrated (the composer needs their
    /// bytes), as with Cancel. Offered only for words somebody typed (`SteerDelivery.offersWithdraw`).
    func withdrawSteer(_ bubble: UserBubble) async {
        guard let turnId = bubble.turnId, !withdrawingSteers.contains(turnId) else { return }
        withdrawingSteers.insert(turnId)
        defer { withdrawingSteers.remove(turnId) }
        do {
            try await api.withdrawTurn(sessionID: sessionID, turnId: turnId)
            reducer.removeWithdrawnSteer(turnId: turnId)
            publishStateNow()
            if let body = ComposerLogic.withdrawnText(of: bubble) {
                composerText = composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? body : composerText + "\n\n" + body
            }
        } catch {
            // Too late is an answer, not a failure: the engine read it first, so it is part of the
            // turn now — said in the reader's terms, the server's longer sentence being for the API's
            // own callers. Anything else left the message where it was, on its way to being read.
            if APIClient.refusalCode(error) == "STEER_ALREADY_READ" {
                let reader = engine == "codex" ? "Codex" : engine == "claude" ? "Claude" : nil
                onToast(ToastRequest(message: l10n.t(OrbitL10n.Sessions.trayTooLate),
                                     detail: reader.map { l10n.t(OrbitL10n.Sessions.trayAlreadyRead, ["engine": .text($0)]) }
                                         ?? l10n.t(OrbitL10n.Sessions.trayAlreadyReadAgent), tone: .info))
            } else {
                onToast(ToastRequest(message: l10n.t(OrbitL10n.Sessions.trayCouldNotWithdraw),
                                     detail: APIClient.failureReason(error), tone: .error))
            }
        }
    }

    /// "Put back in the composer" (web parity: `restoreUndelivered`, and `takeBackUndelivered` for a
    /// receipt): the words of a message that never reached the engine, back in the box under any
    /// draft as a withdrawal hands them back — an explicit press, so a draft keeps its place above
    /// them. Nothing is sent. The conversation's own bubble stays, the record of what happened; a
    /// row at the tail goes, and one the server still lists — a delivery's receipt — is discarded
    /// there too, or the next listing would bring it back. Attachments aren't rehydrated (the
    /// composer needs their bytes), as with Cancel. Offered where `SteerDelivery.offersPutBack` says.
    func putBack(_ bubble: UserBubble) async {
        let words = ComposerLogic.restorableText(of: bubble)
        guard words != nil || (!bubble.attachments.isEmpty && SteerDelivery.isReadersOwn(bubble)) else { return }
        if let words {
            let body = bubble.shell ? "!" + words : words
            composerText = composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? body : composerText + "\n\n" + body
        }
        restoreAttachments(of: bubble)
        if bubble.id == UndeliveredRetry.bubbleID {
            dismissedUndeliveredKey = UndeliveredRetry.dismissalKey(
                turnId: bubble.turnId, displayPrompt: bubble.text, attachments: bubble.attachments)
            return
        }
        guard reducer.state.queued.contains(where: { $0.id == bubble.id }) else { return }
        reducer.removeQueued(id: bubble.id)
        publishStateNow()
        guard bubble.delivery != nil, let turnId = bubble.turnId else { return }
        do {
            try await api.withdrawTurn(sessionID: sessionID, turnId: turnId)
        } catch {
            onToast(ToastRequest(message: l10n.t(OrbitL10n.Sessions.trayCouldNotDiscard),
                                 detail: APIClient.failureReason(error), tone: .error))
        }
    }

    private func restoreAttachments(of bubble: UserBubble) {
        guard !bubble.attachments.isEmpty else { return }
        let chips = bubble.attachments.map {
            PendingAttachment(id: UUID().uuidString, remoteID: $0.id,
                              filename: $0.name ?? "Attachment",
                              mimeType: $0.mime ?? "application/octet-stream",
                              byteCount: 0, previewImageData: nil)
        }
        let staged = Set(pendingAttachments.compactMap(\.remoteID))
        pendingAttachments += chips.filter { $0.remoteID.map { !staged.contains($0) } ?? true }
    }

    /// The press that puts `bubble`'s words back, or nil where it is not offered: one rule for the
    /// conversation's rows and the queued tail's.
    func putBackAction(_ bubble: UserBubble) -> (() -> Void)? {
        guard SteerDelivery.offersPutBack(bubble) else { return nil }
        return { Task { await self.putBack(bubble) } }
    }

    /// The session as the list holds it, when its runner's update is what holds what it queued — or a full
    /// runner, run or batch, which is said in the same places by the same rules
    /// (docs/mocks/queued-card-runner-full): the foot row, the queued page and the tray's waiting rows.
    func heldSession(in app: AppModel) -> Session? {
        guard let session = app.session(id: sessionID),
              RunnerUpdating.holds(session) || QueuedCapacity.holds(session) else { return nil }
        return session
    }

    /// What the waiting card of a session its GitHub workspace's clone holds draws, or nil (web `useCloneWait`).
    func cloneWaitCard(in app: AppModel) -> QueuedClone.Card? {
        guard let session = app.session(id: sessionID) else { return nil }
        return QueuedClone.card(session: session, workspace: cloneWorkspace,
                                heard: app.cloneLedger.heard(cloneWorkspace?.id),
                                storedAt: cloneWorkspaceReadAt)
    }

    /// An interrupt drops the still-queued (not-yet-leased) follow-ups server-side, and the reducer
    /// clears them locally to match (web parity). Rather than silently lose what the user typed, fold
    /// that queued text back into the composer so it can be edited and resent. Called just before the
    /// reducer applies the interrupt event, while `state.queued` is still populated.
    ///
    /// Only fires when the composer is idle: unlike web — where Stop is offered only with an empty
    /// composer — an interrupt event can also arrive from another client, so it must never clobber a
    /// draft being typed here. Queued images aren't rehydrated (the composer needs their bytes), so
    /// they're dropped as before; the text is what's costly to lose.
    ///
    /// Only for the interrupt a Stop produced (`TranscriptReducer.dropsQueue`): the one a runner
    /// writes as it restarts drops nothing, so folding its queue back would show every message in
    /// it twice — and it did, on 2026-09-25, with a background job's wake nobody had typed.
    private func foldQueuedBackIntoComposer(before ev: RunEvent) {
        guard TranscriptReducer.dropsQueue(ev), !reducer.state.queued.isEmpty,
              composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        // The follow-up of a "stop and send this instead" is in this same queue and was NOT dropped
        // — it was filed after the interrupt's delete, which is the whole point of sending them
        // together. Pulling it back into the composer would show the user their message twice: once
        // as the queued bubble that is really there, once as a draft they never retyped.
        let followUp = interruptFollowUpClientTurnId
        interruptFollowUpClientTurnId = nil
        // Nor is one still `Sending…` or `Not sent`: it keeps its own bubble (`reconcileUnsent`
        // draws it again), with Retry and Put back.
        let kept = Set(unsent.map(\.saved.clientTurnId))
        let restored = reducer.state.queued
            .filter { $0.clientTurnId == nil || ($0.clientTurnId != followUp && !kept.contains($0.clientTurnId!)) }
            // A turn nobody typed — a wake, a delivery — was never the user's to get back.
            .compactMap(ComposerLogic.restorableText(of:))
            .joined(separator: "\n\n")
        guard !restored.isEmpty else { return }
        composerText = restored
    }

    /// `+` menu → Image / File: read a picked file, enforce the size cap (web
    /// parity), and upload it via the existing attachment path.
    /// `name` is the chip's file name when the file on disk is named otherwise — a shared item's
    /// inbox copy (Share to Orbit). With `toDrive`, a file past the attachments' cap goes up to Drive
    /// through it instead of being refused.
    func attachFile(url: URL, name: String? = nil, toDrive: ((URL) async -> String?)? = nil) async {
        let filename = name ?? url.lastPathComponent
        if let toDrive, let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
           size > Attachments.maxFileBytes {
            attachDriveVideo(file: url, upload: toDrive)
            return
        }
        guard let data = try? Data(contentsOf: url) else {
            statusMessage = l10n.t(OrbitL10n.Sessions.consoleMoreFileUnreadable, ["name": .text(filename)])
            return
        }
        let ext = (filename as NSString).pathExtension.isEmpty ? url.pathExtension : (filename as NSString).pathExtension
        let mime = UTType(filenameExtension: ext)?.preferredMIMEType
            ?? "application/octet-stream"
        if let reason = Attachments.rejectReason(mimeType: mime, byteCount: data.count) {
            statusMessage = reason
            return
        }
        attach(filename: filename, mimeType: mime, data: data)
    }

    /// Clipboard ⌘V of an image (e.g. a screenshot): the view normalizes it to PNG, then this
    /// shrinks one past the inline-image cap to a JPEG (`orbitPhotoUpload`), enforces the cap and
    /// uploads via the shared path. Mirrors the web composer's `onPaste` handler, which swallows the
    /// paste only when it carries image data.
    func attachPastedImage(pngData: Data) async {
        guard let image = orbitPhotoUpload(pngData, name: "pasted-image") else {
            statusMessage = l10n.t(OrbitL10n.Sessions.consoleMorePasteUnreadable)
            return
        }
        if let reason = Attachments.rejectReason(mimeType: image.mimeType, byteCount: image.data.count) {
            statusMessage = reason
            return
        }
        attach(filename: image.filename, mimeType: image.mimeType, data: image.data)
    }

    /// Clipboard ⌘V of files: an image is shrunk under the inline cap as a pasted one is, and keeps
    /// its name; anything else goes up as + → File sends it.
    func attachPastedFiles(_ urls: [URL], toDrive: ((URL) async -> String?)? = nil) async {
        for url in urls {
            if UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true,
               let data = try? Data(contentsOf: url),
               let image = orbitPhotoUpload(data, name: url.deletingPathExtension().lastPathComponent),
               Attachments.rejectReason(mimeType: image.mimeType, byteCount: image.data.count) == nil {
                attach(filename: image.filename, mimeType: image.mimeType, data: image.data)
            } else {
                await attachFile(url: url, toDrive: toDrive)
            }
        }
    }

    /// Stage an attachment optimistically: the chip (with an inline-image thumbnail) appears
    /// immediately, and the byte upload runs in the background so a slow network never hides the
    /// staged image or blocks the next pick. When the upload resolves the chip gets its server
    /// `remoteID` (and the full-resolution bytes are seeded so the sent bubble needs no re-fetch);
    /// a failure drops the chip. Mirrors the web composer's `addImage`, which stages a local
    /// preview first, then swaps in the id — and is why this returns without awaiting the upload.
    func attach(filename: String, mimeType: String, data: Data) {
        let uid = UUID().uuidString
        let isImage = Attachments.isInlineImage(mimeType: mimeType)
        // Inline images carry a downsampled thumbnail for the composer chip; other files show as a
        // name + size chip instead (web parity). Downsampled once here, not on every body pass.
        let preview = isImage ? composerThumbnail(from: data) : nil
        if isImage, let fullImage = PlatformImage(data: data) {
            stagedUploadingImages[uid] = fullImage
        }
        pendingAttachments.append(PendingAttachment(id: uid, remoteID: nil, filename: filename,
                                                    mimeType: mimeType, byteCount: data.count,
                                                    previewImageData: preview))
        if mimeType.lowercased().hasPrefix("video/") {
            Task {
                guard let url = await writeStagedVideo(data, id: uid, mimeType: mimeType, filename: filename) else { return }
                // Removed (or failed) while the bytes were being written: nothing will play them.
                guard let idx = pendingAttachments.firstIndex(where: { $0.id == uid }) else {
                    try? FileManager.default.removeItem(at: url)
                    return
                }
                pendingAttachments[idx].localVideoURL = url
                guard let poster = await composerVideoPoster(url: url),
                      let idx = pendingAttachments.firstIndex(where: { $0.id == uid }) else { return }
                pendingAttachments[idx].videoPosterData = poster
            }
        }
        uploadTasks[uid] = Task {
            defer {
                uploadTasks[uid] = nil
                stagedUploadingImages[uid] = nil
            }
            do {
                // A draft has no session yet — upload session-less; createSession links the ids later.
                let id = try await api.uploadAttachment(sessionID: isDraft ? nil : sessionID,
                                                        filename: filename, mimeType: mimeType, data: data)
                // The user may have removed the chip mid-upload — only reconcile if it's still staged.
                guard let idx = pendingAttachments.firstIndex(where: { $0.id == uid }) else { return }
                if isImage { attachments.seed(id, data: data) }
                pendingAttachments[idx].remoteID = id
            } catch {
                if let url = pendingAttachments.first(where: { $0.id == uid })?.localVideoURL {
                    try? FileManager.default.removeItem(at: url)
                }
                pendingAttachments.removeAll { $0.id == uid }
                statusMessage = l10n.t(OrbitL10n.Sessions.composerUploadFailed,
                                       ["name": .text(filename), "reason": .text(APIClient.failureReason(error))])
            }
        }
    }

    /// Stage a video picked from Photos, or on a Mac any file past the attachments' cap: a chip like any staged video's (its first frame, tap to play), whose
    /// bytes go up to Drive through `upload` rather than to the attachments route — a video is past the inline
    /// caps — and whose Drive path the message then carries in its text (`withDriveVideoPaths`). `file` is the
    /// picker's staged copy, which Drive removes once it's in, so the chip plays a copy of its own. A send
    /// waits for the upload, as it does for an image's.
    func attachDriveVideo(file: URL, upload: @escaping (URL) async -> String?) {
        let uid = UUID().uuidString
        let filename = file.lastPathComponent
        let type = UTType(filenameExtension: file.pathExtension)
        let mime = type?.preferredMIMEType
            ?? (type?.conforms(to: .movie) == true ? "video/quicktime" : "application/octet-stream")
        let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        pendingAttachments.append(PendingAttachment(id: uid, remoteID: nil, filename: filename, mimeType: mime,
                                                    byteCount: size, previewImageData: nil, inDrive: true))
        uploadTasks[uid] = Task {
            defer { uploadTasks[uid] = nil }
            // The chip's copy first: Drive removes `file` once it's in.
            if mime.hasPrefix("video/"), let url = await copyStagedVideo(file, id: uid, mimeType: mime, filename: filename) {
                if let idx = pendingAttachments.firstIndex(where: { $0.id == uid }) {
                    pendingAttachments[idx].localVideoURL = url
                    Task {
                        guard let poster = await composerVideoPoster(url: url),
                              let idx = pendingAttachments.firstIndex(where: { $0.id == uid }) else { return }
                        pendingAttachments[idx].videoPosterData = poster
                    }
                } else {
                    try? FileManager.default.removeItem(at: url)
                }
            }
            let path = await upload(file)
            guard let idx = pendingAttachments.firstIndex(where: { $0.id == uid }) else { return }
            if let path {
                pendingAttachments[idx].drivePath = path
            } else {
                if let url = pendingAttachments[idx].localVideoURL { try? FileManager.default.removeItem(at: url) }
                pendingAttachments.remove(at: idx)
                statusMessage = l10n.t(OrbitL10n.Sessions.consoleMoreDriveUploadFailed, ["name": .text(filename)])
            }
        }
    }

    /// Wait out the uploads behind the currently staged chips — what `send` holds on so a message
    /// picked up mid-upload still carries its attachments. Every upload resolves one way or the
    /// other (success fills the chip's `remoteID`, failure drops the chip and reports it) and clears
    /// its own `uploadTasks` entry, so this always ends; re-reading both collections each pass means
    /// a chip removed while waiting stops holding it up, and one attached during the wait still does.
    private func waitForStagedUploads() async {
        while let task = pendingAttachments.compactMap({ uploadTasks[$0.id] }).first {
            await task.value
        }
    }

    func removeAttachment(_ att: PendingAttachment) {
        if let url = pendingAttachments.first(where: { $0.id == att.id })?.localVideoURL {
            try? FileManager.default.removeItem(at: url)
        }
        pendingAttachments.removeAll { $0.id == att.id }
        stagedUploadingImages[att.id] = nil
    }

    /// Best full-resolution image currently in memory for a staged attachment: the seeded/cached
    /// upload image once `remoteID` has landed, or the in-flight upload's full image before then.
    func stagedPreviewImage(for att: PendingAttachment) -> PlatformImage? {
        if let id = att.remoteID, let cached = attachments.image(for: id) {
            return cached
        }
        return stagedUploadingImages[att.id]
    }

    /// A draft refiled from its place pill is a new draft: the chips staged in the one left (`other`)
    /// come along. A draft uploads session-less, so an uploaded chip's id is good here as it is; one
    /// still going up waits for that upload and takes its answer — its id, or its drop and reason.
    func adoptStagedAttachments(from other: ConsoleModel) {
        for chip in other.pendingAttachments where !pendingAttachments.contains(where: { $0.id == chip.id }) {
            pendingAttachments.append(chip)
            if let full = other.stagedUploadingImages[chip.id] {
                stagedUploadingImages[chip.id] = full
            }
            guard chip.remoteID == nil, let upload = other.uploadTasks[chip.id] else { continue }
            uploadTasks[chip.id] = Task {
                defer {
                    uploadTasks[chip.id] = nil
                    stagedUploadingImages[chip.id] = nil
                }
                await upload.value
                guard let idx = pendingAttachments.firstIndex(where: { $0.id == chip.id }) else { return }
                let settled = other.pendingAttachments.first(where: { $0.id == chip.id })
                if let id = settled?.remoteID {
                    pendingAttachments[idx].remoteID = id
                } else if let path = settled?.drivePath {
                    pendingAttachments[idx].drivePath = path
                } else {
                    pendingAttachments.remove(at: idx)
                    statusMessage = other.statusMessage
                }
            }
        }
    }

    // MARK: approvals

    /// Begin a "Chat about this" reply to a pending question: the next composer send resolves it
    /// as a deny+message instead of a fresh turn (see send()). The card stays until then.
    func startChatReply(approvalID: String, question: String, about: String? = nil) {
        replyContext = QuestionReply(
            target: .approval(id: approvalID),
            banner: question.isEmpty ? l10n.t(OrbitL10n.Sessions.consoleReplyingToClaude)
                : l10n.t(OrbitL10n.Sessions.consoleReplyingToClaudeAbout, ["question": .text(question)]),
            placeholder: l10n.t(OrbitL10n.Sessions.composerReplyToClaude),
            about: about)
    }

    /// Decline one of Orbit's own asks — a batch, a create, a restructure — with the reason beside
    /// it. Same channel as a chat reply, because a decline IS a deny+message; what differs is that
    /// the sentence is the point rather than an alternative to picking an option.
    func startDeclineReply(approvalID: String, toolName: String, subject: String) {
        replyContext = QuestionReply(
            target: .approval(id: approvalID),
            banner: Approvals.decliningPrefix(toolName: toolName) + subject,
            placeholder: Approvals.declinePlaceholder)
    }

    /// Send this session's waiting confirmation back: the next composer send carries the typed text
    /// to the owner-confirmation door as the SEND_BACK's reason. The card stays until then, with
    /// `Confirm done` still live — pressing it is the other way out.
    func startOwnerSendBackReply(_ waiting: OwnerConfirmationWaiting, title: String) {
        replyContext = QuestionReply(
            target: .ownerConfirmation(waiting),
            banner: OwnerConfirmations.Words(l10n).sendingBackPrefix + title,
            placeholder: OwnerConfirmations.Words(l10n).sendBackLabel)
    }

    /// Send this version of a task's evidence back: the next composer send carries the typed text
    /// to the evidence decision door as the SEND_BACK's reason — what the next version has to
    /// answer, which is the only note the door will take. The card stays until then, with
    /// `Confirm done` still live — pressing it is the other way out.
    func startEvidenceSendBackReply(_ row: EvidenceDecisionRow) {
        replyContext = QuestionReply(
            target: .evidenceDecision(row),
            banner: EvidenceDecisions.sendingBackPrefix + row.title,
            placeholder: EvidenceDecisions.sendBackLabel)
    }

    /// Talk about a plan before the project is started on it: the next composer send is an ordinary
    /// turn saying what should change, with the plan carried in front of it. Unlike the three above
    /// it answers nothing — the agent has finished writing the criteria and is waiting — so no door
    /// is named here. The card stays until then, with `Start the project` still live.
    func startPlanChangeReply(_ standing: StandardSetConfirmationStanding,
                              question: SettlementQuestion = .confirmation) {
        startPlanChangeReply(criteriaDigest: standing.currentVersion.digest, question: question)
    }

    /// The same, for the version a card names by its seal — the start card talks about the criteria
    /// the coordinator asked to start on — and in the words of the card that armed it: what should
    /// change before it starts, about the new criteria, or what done should mean instead.
    func startPlanChangeReply(criteriaDigest: String, question: SettlementQuestion) {
        let criteria = projectCriteria.sorted { $0.ordinal < $1.ordinal }.map(\.text)
        replyContext = QuestionReply(
            target: .planChange(context: AcceptanceConfirmations.planChangeContext(
                projectTitle: projectTitle,
                criteriaDigest: criteriaDigest,
                criteria: criteria, question: question)),
            banner: AcceptanceConfirmations.Words(l10n).planChangePrefix + projectTitle,
            placeholder: AcceptanceConfirmations.planChangePlaceholder(for: question, l10n: l10n))
    }

    /// Talk about an item that became the owner's rather than pressing anything: the next composer
    /// send is an ordinary turn to the coordinator, with the item carried in front of it. The card
    /// stays, and its own press stays live — the two ways out are a door and a sentence.
    func startOwnerItemReply(_ row: ProjectOpenItemRow, isPause: Bool) {
        replyContext = QuestionReply(
            target: .ownerItem(context: ExceptionCards.chatContext(projectTitle: projectTitle,
                                                                   row: row, isPause: isPause)),
            banner: ExceptionCards.chatBanner(row, isPause: isPause, l10n: l10n),
            placeholder: cardWords.chatPlaceholder)
    }

    /// Talk about the coordinator's question instead of answering it: an ordinary turn with the
    /// question in front of it. The card stays open, and Send answer stays the way to answer.
    func startCoordinatorQuestionReply(_ row: ProjectOpenItemRow, question: CoordinatorQuestion) {
        replyContext = QuestionReply(
            target: .ownerItem(context: CoordinatorQuestions.chatContext(projectTitle: projectTitle, row: row, question: question)),
            banner: CoordinatorQuestions.chatBanner(question, l10n: l10n),
            placeholder: ExceptionCards.Words(l10n).chatPlaceholder)
    }

    /// Talk about a merge into main that cannot happen yet: an ordinary turn to the coordinator, with
    /// the merge and what holds it carried in front of it.
    func startPromotionReply(_ view: ProjectPromotionView, item: ProjectOpenItemRow?) {
        replyContext = QuestionReply(
            target: .ownerItem(context: PromotionCards.chatContext(projectTitle: projectTitle, view: view, item: item)),
            banner: PromotionCards.chatBanner(view),
            placeholder: ExceptionCards.chatPlaceholder)
    }

    /// Talk about a request this session filed for the owner instead of answering it: the next
    /// composer send is an ordinary turn to this session, with the request named in front of it. The
    /// card stays, and its own buttons stay the ways out.
    func startOwnerRequestReply(_ request: OwnerRequest) {
        replyContext = QuestionReply(
            target: .ownerItem(context: OwnerRequests.chatContext(request)),
            banner: OwnerRequests.chatPrefix + request.title,
            placeholder: OwnerRequests.chatPlaceholder)
    }

    /// The main checkout card's "Ask the agent" and its result lines' asks: the next composer send
    /// is an ordinary turn with the prompt in front of whatever is typed, and the card keeps its own
    /// buttons. The same bar every other card's Chat about this arms (web: `startMainCheckoutAsk`).
    func startMainCheckoutAsk(banner: String, prompt: String) {
        replyContext = QuestionReply(target: .mainCheckoutAsk(context: prompt), banner: banner,
                                     placeholder: MainCheckoutCopy.Words(l10n).askPlaceholder)
    }

    func cancelChatReply() { replyContext = nil }

    /// Resolve a pending question conversationally (deny + the typed text → claude reads it as
    /// in-turn feedback). Optimistic-removes the card; re-seeds from REST on failure.
    private func replyToQuestion(approvalID: String, text: String) async {
        sending = true
        defer { sending = false }
        reducer.removeApproval(id: approvalID)
        publishStateNow()
        localSendTick &+= 1 // a reply is a send too — pin the transcript to the tail (web parity)
        let req = ApprovalDecisionRequest(behavior: .deny, message: text, answers: nil, rememberRules: nil)
        // Replayed through a gateway blip like any other send — the decision only applies to a
        // still-PENDING approval server-side, so a lost response can't answer the question twice.
        do {
            try await retryingTransientFailures {
                try await self.api.decideApproval(sessionID: self.sessionID,
                                                  approvalID: approvalID, req)
            }
        } catch {
            statusMessage = TeamAccounts.refusal(error) ?? l10n.t(OrbitL10n.Sessions.consoleMoreReplyFailed)
            await refreshApprovals()
        }
    }

    /// `useBypass` is the Antigravity hooks-trust card's Use Bypass for this session.
    func decide(_ approval: PendingApproval, behavior: ApprovalBehavior,
                answers: [String: [String]]? = nil, remember: Bool = false,
                useBypass: Bool = false,
                sendAsWritten: Bool = false) async {
        var rules: [PermissionRule]?
        if remember, behavior == .allow, !executesDsh, let input = approval.input {
            rules = Approvals.rememberRules(toolName: approval.toolName ?? "", input: input)
        }
        // Optimistic: drop the card now (the SSE `approval_resolved` echoes this). On failure,
        // re-seed from REST so it reappears rather than silently vanishing.
        reducer.removeApproval(id: approval.id)
        publishStateNow()
        approvalAnswers[approval.id] = .sending
        // Use Bypass sends its own body; every other press sends the one it always has, with no useBypass key in it at all.
        let own = ApprovalDecisionRequest(behavior: behavior, message: nil, answers: answers, rememberRules: rules,
                                          sendAsWritten: sendAsWritten ? true : nil)
        let req = useBypass ? Approvals.agyHooksTrustUseBypassRequest : own
        do {
            try await api.decideApproval(sessionID: sessionID, approvalID: approval.id, req)
            untranslatedDecisions[approval.id] = nil
            approvalAnswers[approval.id] = .sent(AnsweredApproval(approval: approval, behavior: behavior,
                                                                  answers: answers, at: Date()))
        }
        catch where SessionTranslation.refusedUntranslated(error) {
            // The owner's words could not be translated, so nothing was recorded (1A): the card comes
            // back with Retry / Send as written rather than a failure line.
            approvalAnswers[approval.id] = nil
            untranslatedDecisions[approval.id] = UntranslatedDecision(behavior: behavior, answers: answers,
                                                                      remember: remember,
                                                                      foot: SessionTranslation.refusedAnswerFoot(after: error, l10n: l10n))
            await refreshApprovals()
        }
        catch {
            // Nothing was decided: the press is not what took this card away, and the re-seed below
            // is what puts it back.
            approvalAnswers[approval.id] = nil
            statusMessage = TeamAccounts.refusal(error) ?? failed(OrbitL10n.Sessions.consoleMoreApprovalFailed, error)
            await refreshApprovals()
        }
    }

    // MARK: the project's standing questions — its ruler, and its tasks' evidence

    /// The project this session coordinates, adopted from the session payload. Nil for an ordinary
    /// session, and then nothing below here ever makes a request: these questions belong to a
    /// project, and a conversation that coordinates none has none of them.
    private(set) var projectID: String?

    /// The held loosening proposals, as the owner's read publishes them, or nil while the read has
    /// not come back. Nil is NOT "nothing is pending" — it is `unread`, which shows a delivered
    /// card with dead buttons rather than one that quietly claims the question went away.
    private(set) var criteriaDecisions: PendingCriteriaDecisionQueue?
    /// The completion decisions this session is being asked to make, read the same way and nil for
    /// the same reason. A card is drawn only for the rows `EvidenceDecisions.cardRows` keeps: this
    /// project's, and ones the door would take an answer to from here.
    private(set) var evidenceDecisions: EvidenceDecisionQueue?
    /// What each version of evidence drawn here cites, by `task#revision` (`evidenceFileRead`).
    private var evidenceFileReads: [String: EvidenceFileRead] = [:]
    /// The files with a press of their pin on its way.
    private(set) var pinningEvidenceFiles: Set<String> = []
    /// Versions that have been questions in this conversation, by card id.
    private var engagedEvidence: Set<String> = []
    /// Whether the account owner has confirmed the standard set as it stands.
    private(set) var acceptanceConfirmation: StandardSetConfirmationStanding?
    /// What this project still owes somebody a decision about (contract §4.8), or nil while the
    /// read has not come back. Nil is `unread` here too, for the reason the two above give: a card
    /// that quietly claimed its question went away would be indistinguishable from a broken read.
    private(set) var openItems: ProjectOpenItemsView?
    /// The newest Agent-First Landing candidate waiting on the owner's merge decision, read off
    /// `openItems.awaitingLandingCandidate` so the nav-bar waiting capsule works even while the
    /// `landing_submit_candidate` row is off-screen.
    private(set) var awaitingLandingCandidate: ProjectLandingCandidate?
    /// The candidates before `awaitingLandingCandidate`'s own `catchUpFromId`, nearest first: after
    /// several catch-ups the call that hosts its card names only the first of them.
    private var awaitingLandingAncestors: [String] = []
    /// The merge this project is asking its owner to confirm (§3.6). Two nils, and they mean
    /// different things: the property is nil while unread, and the read answers nil when this
    /// project is asking nothing — which is the ordinary case and draws no card.
    private(set) var promotion: ProjectPromotionView?
    private var mergedPromotions: [ProjectPromotionView] = []
    private(set) var conversationCreatedAt: String?
    /// The session's last `updatedAt` from a server snapshot; the fallback time of a sign-in failure.
    private(set) var sessionUpdatedAt: String?

    func coordinatorHistoryCounts(createdAt: String?) -> CoordinatorCleanStart.Counts {
        var decisions = openItems?.closedQuestions.map(\.resolvedAt) ?? []
        decisions += criteriaDecisions?.settled.map(\.decidedAt) ?? []
        decisions += evidenceDecisions?.decided.map(\.decidedAt) ?? []
        if let stamp = acceptanceConfirmation?.confirmation?.confirmedAt { decisions.append(stamp) }
        return CoordinatorCleanStart.counts(
            createdAt: createdAt, decisions: decisions,
            merges: PromotionCards.receipts(merged: mergedPromotions).map(\.moment))
    }

    /// What the project's line is landing, for the row that names what is in front of a blocked
    /// candidate (`PromotionCards.blockedByLine`). Kept as last read, and read only while one is
    /// blocked: the three states that are not blocked have nothing to look past.
    private(set) var promotionLandings: [ProjectLandTask] = []
    /// Why a candidate asks, for the Mac's review (`PromotionCards.askReason`). Nil until its settings are read.
    private(set) var promotionAskReason: String?
    /// The criteria themselves, carried on the confirmation card: confirming a set the reader
    /// cannot read is the "signed unread" the whole path exists to prevent.
    private(set) var projectCriteria: [ProjectCriteriaDocument.Item] = []
    /// The project's open blockers, for the merge review's own row.
    private(set) var projectBlockers: [ProjectBlocker] = []
    /// What the confirmation card's meta line calls this project — its own title, or the id when
    /// the read answered without one (web: `document?.title || project`).
    var projectTitle: String { projectDocumentTitle ?? projectID ?? "" }
    private var projectDocumentTitle: String?
    /// The project's status, as the same read publishes it: one of the three facts the card's
    /// condition turns on.
    private var projectStatus: String?
    /// Whether the project has been started — its own `startedAt`, as the same read publishes it
    /// (`ProjectCriteriaDocument.started`), and not Automatic, which is how a started project runs
    /// rather than whether it does. The one fact the three settlement cards turn on: an unstarted
    /// project is asked by the start card, a started one by the confirmation cards. Nil while no
    /// read has answered, which the meta line says rather than guessing "not started".
    private(set) var projectStarted: Bool?
    /// How many tasks the same read says the project holds, and the fourth fact the card's
    /// condition turns on: a plan with nothing filed under it yet is one nobody can start. None
    /// until a document answers, which cannot hold the card up — a project whose status nobody has
    /// read is not OPEN either — and `ProjectCriteriaDocument.taskCount` is where a document that
    /// did not say the count is read as none.
    private(set) var projectTaskCount = 0
    /// The coordinator's request the start card in this conversation is drawn for — kept while the
    /// card is on screen, so a request that stops standing leaves its card stale in place rather
    /// than blank (web's `delivered`), and let go of once the project is started.
    private(set) var startRequestRow: ProjectOpenItemRow?
    /// The project's plan, as the start card says it in one line (`StartProject.planView`). Read only
    /// while a start card is on screen.
    private(set) var projectGraph: ProjectDependencyGraph?
    /// The project's repository and main branch as they stand, this account's last choice for that
    /// repository, and the branches the start card's Main branch row offers — read while a start card
    /// is asked for, and before it is delivered: a card drawn before the read answered would open on
    /// a main branch the answer then moves (web's `SessionStartProjectCard`, which waits for it). A
    /// read that fails leaves the last answer standing; with none, the card offers no main branch and
    /// the start keeps the one the project stands on.
    private(set) var startIntegration: ProjectIntegrationView?
    /// The owner's edits to the start card's settings, by the request they were made on — a new
    /// request arrives with its own suggestions (web's `edited`). Kept here rather than in the
    /// card: a row the List recycles is a new view, and edits it held would be gone.
    private var startDrafts: [String: StartSettingsDraft] = [:]
    /// Bumped to open this conversation's "Tasks created here" list from elsewhere on screen — the
    /// start card's "View tasks ›" (web's `openRequest`).
    private(set) var createdTasksOpenTick = 0
    /// What this session's row last said about waiting on the owner (`pendingApprovals` and
    /// `waitingKind`): a change is what makes the project's cards worth reading again — a
    /// coordinator asking to start its project lands on this row as a count before anything else.
    private var waitingSignal: String?
    /// What that row says the owner is waiting on — `RECORD_AS_DONE` puts "Is this project done?" up
    /// with no request behind it (`ProjectDone.slot`).
    private(set) var sessionWaitingKind: SessionWaitingKind?

    // MARK: closing the project — "Is this project done?" and "Why is this project not done?"

    /// The project as the closing cards read it — the projection of its facts, and its done record —
    /// off the same document read as its criteria. Nil until that read answers; a read that fails
    /// leaves the last answer standing.
    private(set) var projectDone: ProjectDoneSubject?
    /// The coordinator's open request to record the project done, while there is one
    /// (`ProjectDone.live`).
    private(set) var doneRequestRow: ProjectOpenItemRow?
    /// What a press here recorded, before the document read catches up with it — the receipt the card
    /// turns into in place (web's `doneReceipt`).
    private(set) var doneRecord: ProjectDoneRecord?
    /// When that press came back. A document read begun after it that still says the project is not
    /// DONE means it was reopened since — here or at another end — and the press no longer stands.
    private var doneRecordAt: Date?

    /// The task whose run this conversation is, adopted from the session payload. Nil for an
    /// ordinary conversation, and then nothing below ever asks about a confirmation: the card is
    /// drawn in the run's own session and nowhere else.
    private(set) var taskID: String?
    /// Whether `loadContext` has read the row that says what `projectID` and `taskID` are. Without it
    /// those two being nil says nothing about the conversation (`loadContextIfUnread`).
    private var contextLoaded = false
    private var loadingContext = false
    /// What that task is waiting on from its owner, as `GET /tasks/:id/owner-confirmation` publishes
    /// it, or nil while the read has not come back. Nil is NOT "nothing is waiting" — it is
    /// `unread`, which shows a delivered card with dead buttons rather than one that quietly claims
    /// the question went away.
    private(set) var ownerConfirmation: OwnerConfirmationView?
    private var loadingOwnerConfirmation = false
    private var lastOwnerRead = Date.distantPast
    /// The re-read a card under review asks for a second after its review is due (`scheduleReviewDueRead`).
    private var reviewDueRead: Task<Void, Never>?
    /// The moment of the run this conversation last re-read the confirmation for: web re-reads when
    /// a run's row moves, and the same change is what makes a report arrive.
    private var ownerReadMoment: String?

    /// The questions delivered into THIS window, in arrival order, each anchored to the item that
    /// was last when it arrived. Addresses only — every word a card shows is re-derived from the
    /// reads above on each render (see OrbitKit's `CriteriaDecision.swift`).
    ///
    /// They are kept even after the read stops publishing them, which is the point: a card that
    /// silently vanished mid-read is indistinguishable, to the person reading it, from a render
    /// that broke. It goes stale in place instead, and says which of the ways it went stale.
    private(set) var decisionCards: [DeliveredDecisionCard] = []
    /// Cards answered or set aside HERE. They do not come back in this window: what is true now is
    /// a fact about the criteria, and what happened is the line left in the conversation.
    private var closedCards: Set<String> = []
    /// The cards answered HERE, as they were asked when the press went in, by card id: what the
    /// review sheet that pressed draws as the record (`AnsweredDecisionView`). The read stops
    /// publishing a question once it is answered, and keeps at most its verdict, so this is the
    /// one copy of what was asked — kept as long as this console is.
    private(set) var answeredDecisions: [String: AnsweredDecision] = [:]
    /// Where each criteria answer pressed here was sent, by proposal: the door says it once.
    private(set) var criteriaReplies: [String: CriteriaDecisionReply] = [:]
    /// The coordinator's questions answered HERE, by item id. A question's record reads the same
    /// whoever answered it, and the review sheet has to tell them apart: its own press leaves it a
    /// moment later, and an answer from another end does not.
    private(set) var questionsAnsweredHere: Set<String> = []
    /// The exception cards a press HERE ended, by item id, with the receipt each one drew ("Sent
    /// back to the coordinator"): what the iPhone's settled-items fold counts and names (board
    /// owner-card-ios-text, D1 = A). Written by the door's own call, before the read that drops the
    /// item, because by then the card that pressed may no longer be drawn.
    private(set) var ownerItemReceipts: [String: String] = [:]
    /// The version of the standard set a press HERE confirmed — the one version the confirmation
    /// card's entry in `closedCards` is about (`reopenConfirmationForANewVersion`).
    private var confirmedHereDigest: String?
    private var loadingRuler = false
    /// When the reads above last came back. A card's own `.task` re-fires every time the List
    /// recycles that row back on screen, so scrolling past the card must not be a way to spend
    /// requests; the reads that must never be throttled say so (`force`).
    private var lastRulerRead = Date.distantPast
    /// The evidence read's own pair: it runs in every conversation, not only a coordinator's.
    private var loadingEvidence = false
    /// A forced read was asked for while another was on its way (`refreshEvidenceDecisions`).
    private var evidenceReadOwed = false
    private var lastEvidenceRead = Date.distantPast
    /// Web's card re-reads on a 20s timer. This one re-reads on the events that can change the
    /// answer — context load, reconnect, the card appearing, a press — with this as the floor
    /// between two of them.
    private static let rulerReadThrottle: TimeInterval = 10

    /// The cards still waiting below the reader, oldest first — what the "needs you" bar counts and
    /// where a tap on it goes. Each row says whether it is a QUESTION, which is the only thing the
    /// bar's words turn on (`NeedsYouLogic.below`).
    ///
    /// A card that has gone stale stays ON SCREEN (it is the only thing that can explain what
    /// happened to the question) but stops being counted here: pointing somebody at a dead card is
    /// worse than saying nothing. `isOpen` is OrbitKit's, so the one place that decides "still
    /// open" is the same place that decides "answerable" — and so the one case where they differ,
    /// an unreadable standing, cannot drift apart.
    ///
    /// THE EXCEPTIONS ARE IN HERE. They used to be excluded (the note said the browser's rail points
    /// at decisions, not at open items), and the reader was the thing that argument forgot: inside a
    /// project's coordinator conversation the needs-you bar excludes the session on screen, so a
    /// card that scrolled away had nothing at all pointing at it — while a question in the same
    /// position got a bar and a press that scrolls. They are not questions (the owner answers them by
    /// pressing a door, not by replying), which is why the row carries the distinction rather than
    /// the bar assuming one.
    /// Cards ready for `TranscriptRows.build`: live tail questions (`.onArrival`) pass through
    /// directly, while server-projected timeline records and mid-stream blockers (`.afterSeq`)
    /// take their placement strictly from `state.markers` (`TimelineMarkerIndex`) — or from
    /// `liveTailPlacements` for items minted live at the tail after initial hydration. Cards
    /// outside the loaded window's `state.markers` are omitted here (and reachable via `?around=`).
    var placedDecisionCards: [DeliveredDecisionCard] {
        guard !decisionCards.isEmpty else { return [] }
        let index = markerIndex
        var out: [DeliveredDecisionCard] = []
        out.reserveCapacity(decisionCards.count)
        for card in decisionCards {
            switch card.placement {
            case .onArrival:
                out.append(card)
            case .afterSeq(_, let fallbackAt):
                if let marker = index.marker(for: card.kind) {
                    out.append(DeliveredDecisionCard(
                        kind: card.kind,
                        placement: .afterSeq(marker.afterSeq, at: marker.at)))
                } else if !detached, let live = liveTailPlacements[card.id] {
                    out.append(DeliveredDecisionCard(
                        kind: card.kind,
                        placement: .afterSeq(live.placement, at: live.at ?? fallbackAt)))
                }
            }
        }
        return out
    }

    /// True after the first `adoptOwnerRequests` hydration has landed, so subsequent live arrivals
    /// at the tail can be distinguished from pre-window historical owner requests.
    private var initialOwnerRequestsAdopted = false

    /// Deliver a timeline record or mid-stream blocker whose position comes from server-projected
    /// `TimelineMarker.afterSeq`. Only items minted locally (`recordLiveTail: true`) or arriving
    /// as brand-new items after initial hydration while watching the live tail (`!detached`) receive
    /// a temporary live-tail placement until the next `/events/page` read provides `marker.afterSeq`.
    private func deliverTimeline(_ kind: DeliveredDecisionCard.Kind,
                                 at moment: String? = nil,
                                 allowLiveTail: Bool = false,
                                 recordLiveTail: Bool = false) {
        let card = DeliveredDecisionCard(kind: kind, placement: .afterSeq(.head, at: moment))
        let isNew = !decisionCards.contains(where: { $0.id == card.id })
        if !detached && markerIndex.marker(for: kind) == nil {
            if recordLiveTail || (isNew && allowLiveTail && initialPageLoaded) {
                holdAtLiveTail(card.id, at: moment)
            }
        }
        deliver(kind, placement: .afterSeq(.head, at: moment))
        followPendingMarkerFocus()
    }

    /// Hold a card the window has no marker for at the live tail, once, and read the marker that says
    /// where it belongs. The tail is only where this console LEARNED of it: a decision made while the
    /// app was away, with messages since, is read long after its moment.
    private func holdAtLiveTail(_ cardID: String, at moment: String?) {
        guard liveTailPlacements[cardID] == nil else { return }
        liveTailPlacements[cardID] = (state.maxSeq > 0 ? .seq(state.maxSeq) : .head, moment)
        tailMarkersOwed = true
        guard !loadingTailMarkers else { return }
        loadingTailMarkers = true
        Task { [weak self] in await self?.refreshTailMarkers() }
    }

    private var tailMarkersOwed = false
    private var loadingTailMarkers = false

    /// Merge the newest page's markers into the window (web's `refreshTailMarkers`). Cards held in
    /// one pass share a read; one held while a read is in flight is owed another.
    private func refreshTailMarkers() async {
        defer { loadingTailMarkers = false }
        var failures = 0
        while tailMarkersOwed, failures < 3, !detached {
            tailMarkersOwed = false
            if let page = try? await api.eventPage(sessionID: sessionID, tail: Self.tailPage,
                                                   timeout: Self.pageTimeout) {
                guard !detached else { return }
                reducer.adoptMarkers(page.markers)
                // A card older than this page has its marker on an older one: it is drawn there when
                // that page is loaded, and not at the tail until then.
                liveTailPlacements = liveTailPlacements.filter { !page.startsAfter($0.value.at) }
                scheduleStatePublish()
            } else {
                failures += 1
                tailMarkersOwed = true
                try? await Task.sleep(nanoseconds: UInt64(300 * failures) * 1_000_000)
            }
        }
    }

    var openBelowRows: [BelowRow] {
        let asking: [(card: DeliveredDecisionCard, row: BelowRow)] = decisionCards.compactMap { card -> (card: DeliveredDecisionCard, row: BelowRow)? in
            // One spelling for both answers, so each case below reads as the question it is: is this
            // card still waiting, and does the reader answer it by replying (`question: true`) or by
            // pressing a door (`false`)?
            func waiting(_ open: Bool, question: Bool) -> (card: DeliveredDecisionCard, row: BelowRow)? {
                guard open else { return nil }
                return (card, BelowRow(rowID: card.id, isQuestion: question,
                                       aroundTarget: TimelineMarker.markerID(for: card.kind)))
            }
            switch card.kind {
            case .criteriaDecision(let intentID):
                return waiting(CriteriaDecisions.isOpen(criteriaStanding(intentID)), question: true)
            // A record of an answer, not a question: nothing is waiting on the reader. A merge's
            // receipt is one of these — the merge already happened, and pointing a reader at it
            // would be pointing them at something with nothing to press.
            case .criteriaDecisionReceipt, .evidenceDecisionReceipt,
                 .acceptanceConfirmationReceipt, .promotionReceipt, .coordinatorQuestionRecord:
                return nil
            case .acceptanceConfirmation:
                return waiting(AcceptanceConfirmations.isOpen(acceptanceConfirmation), question: true)
            // The start card while its request stands, and the change card while the set it lists
            // is unconfirmed: each by its own standing, so a card left on screen to explain itself
            // is not pointed at.
            case .startProject(let itemID):
                return waiting(StartProject.isOpen(startStanding(itemID)), question: true)
            // "Is this project done?" while it is asking — not once it is its own receipt — and the
            // card that explains why it is not done, which asks nothing.
            case .projectDone:
                return waiting(doneCardAsking, question: true)
            case .projectNotDone:
                return nil
            case .criteriaChange:
                return waiting(CriteriaChanges.isOpen(acceptanceConfirmation), question: true)
            // A version waiting for the coordinator, folded, and one handed to it, drawn as one line,
            // are not open: nobody is asking the reader yet, so the bar neither counts nor points at
            // either (`EvidenceDecisions.isOpen`).
            case .evidenceDecision(let taskID, let evidenceRevision):
                return waiting(EvidenceDecisions.isOpen(evidenceStanding(taskID, evidenceRevision)),
                               question: true)
            case .ownerConfirmation(let taskID, let requestID):
                // Still open while its report is with its reviewer — the card is drawn and can be
                // pressed — but not asking the owner yet, so the bar does not count it or point at
                // it (contract §5 N1: iOS's "1 open question below").
                return waiting(OwnerConfirmations.asksNow(ownerStanding(taskID, requestID)),
                               question: true)
            case .ownerDecisionReceipt:
                // A receipt is a record, not a question: it stays on screen and is never counted.
                return nil
            case .coordinatorQuestion(let itemID):
                return waiting(CoordinatorQuestions.isOpen(questionStanding(itemID)), question: true)
            case .promotionApproval(let promotionID):
                // Only state A is a question. B is landing on its own, C is a receipt and D is
                // waiting on somebody else — none of the three is something to point a reader at.
                return waiting(PromotionCards.stage(promotionStanding(promotionID)) == .askingYou,
                               question: true)
            case .landingCandidate(_, let candidateID):
                // Merge or Decline on the card itself, by pressing.
                guard isAwaitingLanding(candidateID) else { return nil }
                return (card, BelowRow(rowID: card.id, isQuestion: false, glyph: .merge))
            case .escalatedItem(let itemID), .fusePause(let itemID):
                // The owner answers one of these by pressing a door, not by replying — so it counts,
                // and the bar is told it is not a question (see `openBelowRows`' doc).
                return waiting(ExceptionCards.isOpen(ownerItemStanding(itemID)), question: false)
            case .ownerRequest(let requestID):
                // Answered on its card, by pressing — like the exceptions above.
                return waiting(pendingOwnerRequests.contains(PublicID.storageKey(requestID)), question: false)
            case .crossingBatch(let batchID):
                // Answered on its card, by pressing.
                return waiting(crossingBatch(batchID)?.isLive == true, question: false)
            case .scheduleCard(let requestID):
                // Create or Allow on the card itself, by pressing.
                return waiting(scheduleCard(requestID)?.isPending == true, question: false)
            case .scheduleRecord, .scheduleRunReport, .permissionModeLine:
                return nil
            }
        }
        // Oldest in the CONVERSATION first — ordered against the assembled `[TranscriptRow]`
        // indices rather than `state.items` indices so `.beforeWindow` cards never collapse to
        // `-1 < item`, unrendered `.beforeConversation`/`.unplaceable`/`.afterWindow` rows are
        // omitted, and equal positions tie-break by chronological `moment` before delivery offset.
        //
        // Where a card sits is asked only when at least one card is still waiting, reusing the
        // cached assembled rows so closed records are never re-placed on every update
        // (the account owner's iOS report, 2026-09-23).
        guard !asking.isEmpty else { return [] }
        let (_, rowIndices) = assembledWaitingRows()
        let candidates: [BelowRowCandidate] = asking.map { entry in
            let moment: Date?
            if case .afterSeq(_, let stamp) = entry.card.placement, let stamp {
                moment = ThinkingSummary.date(stamp)
            } else {
                moment = nil
            }
            return BelowRowCandidate(row: entry.row, moment: moment)
        }
        return NeedsYouLogic.orderBelowRows(candidates, rowIndices: rowIndices,
                                            canPageOlder: canPageOlder, detached: detached)
    }

    /// What waits on the reader in THIS conversation, for the capsule in its nav bar, or nil when
    /// nothing does (the owner, 2026-11-15, docs/mocks/needs-you-capsule/07-console-one-capsule): its
    /// open cards, and its own approvals at the tail (`NeedsYouLogic.here`).
    ///
    /// The direction word is the one part of the line this conversation cannot answer by itself: it
    /// is about the reader's own place, reported by the transcript (`topVisibleItemID` and
    /// `onScreenRowIDs`). Everything else is the count and what kind of thing it points at.
    ///
    /// The landing cards waiting for the owner's Merge or Decline come after the delivered cards: each
    /// is drawn under its own `landing_submit_candidate` call, so it scrolls out of sight as an
    /// approval would not (the owner, 2026-12-16: found as quickly as an approval).
    var waitingBelow: WaitingBelow? {
        let state = structuralState
        let rows = openBelowRows + waitingLandingRows
        let firstRow = rows.first
        let firstRowID = firstRow?.rowID ?? state.pendingApprovals.first.map { "approval-\($0.id)" }
        let side = firstRowID.flatMap {
            self.side(ofRow: $0, aroundTarget: firstRow?.aroundTarget)
        }
        return NeedsYouLogic.here(rows: rows, approvalIDs: state.pendingApprovals.map(\.id),
                                  side: side, l10n: l10n)
    }

    /// The ids of delivered decision cards that are currently live, actionable mid-stream blockers
    /// (`escalatedItem`, `fusePause`, pending `ownerRequest`, pending `scheduleCard`, live
    /// `crossingBatch`). Passed to `TranscriptRows.build` so pre-window live blockers route to the
    /// reachable earlier-blockers fallback slot while settled ones are withheld above `.loadOlder`.
    var liveBlockerCardIDs: Set<String> {
        var ids: Set<String> = []
        for card in decisionCards {
            switch card.kind {
            case .escalatedItem(let itemID), .fusePause(let itemID):
                if ExceptionCards.isOpen(ownerItemStanding(itemID)) { ids.insert(card.id) }
            case .ownerRequest(let requestID):
                if pendingOwnerRequests.contains(PublicID.storageKey(requestID)) { ids.insert(card.id) }
            case .crossingBatch(let batchID):
                if crossingBatch(batchID)?.isLive == true { ids.insert(card.id) }
            case .scheduleCard(let requestID):
                if scheduleCard(requestID)?.isPending == true { ids.insert(card.id) }
            default:
                break
            }
        }
        return ids
    }

    /// Standing of every exception card in `decisionCards` (`escalatedItem` / `fusePause`),
    /// keyed by item id. Included in `TranscriptRowsMemo.Key` so `SettledExceptionFold` recomputes
    /// immediately whenever an exception settles locally (`ownerItemReceipts`) or remotely
    /// (`openItems`).
    var settledFoldSignature: [String: SettledExceptionFold.Standing] {
        var result: [String: SettledExceptionFold.Standing] = [:]
        for card in decisionCards {
            switch card.kind {
            case .escalatedItem(let itemID), .fusePause(let itemID):
                result[itemID] = settledFoldStanding(itemID)
            default:
                break
            }
        }
        return result
    }

    private struct WaitingRowsKey: Equatable {
        let stateRevision: Int
        let canPageOlder: Bool
        let detached: Bool
        let liveBlockerIDs: Set<String>
        let decisionCards: [DeliveredDecisionCard]
        let permissionModeCards: [DeliveredDecisionCard]
        let localStatusCards: [LocalStatusCard]
        let showWorkingIndicator: Bool
        let conversationCreatedAt: String?
        let scheduleChangeOpening: Bool
        let scheduleRunStripID: String?
    }

    /// Cached row order reported by `TranscriptView` for the current snapshot (includes view-only
    /// rows such as `recap`, `handoffReceived`, and `SettledExceptionFold`).
    @ObservationIgnored private var renderedRowsCache: (key: WaitingRowsKey, rowIDs: [String], rowIndices: [String: Int])?
    /// Fallback cache built directly via `TranscriptRows.build` before the view reports or on the
    /// frame a state/card change arrives ahead of `recomputeStuck`.
    @ObservationIgnored private var assembledRowsCache: (key: WaitingRowsKey, rowIDs: [String], rowIndices: [String: Int])?

    private func currentWaitingRowsKey() -> WaitingRowsKey {
        WaitingRowsKey(
            stateRevision: structuralRevision,
            canPageOlder: canPageOlder,
            detached: detached,
            liveBlockerIDs: liveBlockerCardIDs,
            decisionCards: placedDecisionCards,
            permissionModeCards: permissionModeCards,
            localStatusCards: localStatusCards,
            showWorkingIndicator: computesWorkingIndicator(for: structuralState),
            conversationCreatedAt: conversationCreatedAt,
            scheduleChangeOpening: scheduleChangeOpening != nil,
            scheduleRunStripID: scheduleRun?.run.id)
    }

    /// The assembled `[TranscriptRow]` id order and index map for `openBelowRows` and `side(ofRow:)`.
    /// Prefers `TranscriptView`'s exact rendered rows when their snapshot matches; otherwise builds
    /// once via `TranscriptRows.build` from `placedDecisionCards`.
    private func assembledWaitingRows() -> (rowIDs: [String], rowIndices: [String: Int]) {
        let key = currentWaitingRowsKey()
        if let cached = renderedRowsCache, cached.key == key {
            return (cached.rowIDs, cached.rowIndices)
        }
        if let cached = assembledRowsCache, cached.key == key {
            return (cached.rowIDs, cached.rowIndices)
        }
        let state = structuralState
        let built = TranscriptRows.build(
            state: state,
            statusCards: localStatusCards,
            canPageOlder: canPageOlder,
            showWorkingIndicator: key.showWorkingIndicator,
            running: state.status == .running,
            decisionCards: placedDecisionCards + permissionModeCards,
            detached: detached,
            liveBlockerIDs: liveBlockerCardIDs,
            conversationCreatedAt: conversationCreatedAt,
            scheduleChangeOpening: scheduleChangeOpening != nil,
            scheduleRunStripID: scheduleRun?.run.id)
        let rowIDs = built.map(\.id)
        var rowIndices: [String: Int] = [:]
        rowIndices.reserveCapacity(rowIDs.count)
        for (index, id) in rowIDs.enumerated() where rowIndices[id] == nil {
            rowIndices[id] = index
        }
        assembledRowsCache = (key, rowIDs, rowIndices)
        return (rowIDs, rowIndices)
    }

    /// Which way the reader has to look for one of those rows, computed from assembled
    /// `[TranscriptRow]` indices and live on-screen visibility: `.here` when visible on screen,
    /// `.above` when before the viewport (or pre-window via `?around=`), `.below` when after it,
    /// or `nil` when unrendered or before the transcript has reported its viewport.
    private func side(ofRow rowID: String, aroundTarget: String? = nil) -> ReaderSide? {
        let (rowIDs, _) = assembledWaitingRows()
        return NeedsYouLogic.side(ofRow: rowID, rowIDs: rowIDs,
                                  topVisibleRowID: topVisibleItemID,
                                  onScreenRowIDs: onScreenRowIDs,
                                  aroundTarget: aroundTarget,
                                  canPageOlder: canPageOlder,
                                  detached: detached)
    }

    /// The `landing_submit_candidate` calls whose landing card waits on the owner's press
    /// (`OwnerReviewLanding.waitsOnOwner`), as each card last read its candidate. A card reports only
    /// while it is drawn; one recycled off screen keeps its last answer until it is drawn again.
    private(set) var waitingLandingIDs: Set<String> = []

    @ObservationIgnored private var mountedAwaitingLandingCache: (revision: Int, candidateID: String, ancestors: [String], itemID: String?)?

    /// The mounted `landing_submit_candidate` item in `state.items` for `awaitingLandingCandidate`,
    /// when one is waiting on the owner and its call is inside the loaded transcript window.
    private var mountedAwaitingLandingItemID: String? {
        guard let awaiting = awaitingLandingCandidate, OwnerReviewLanding.waitsOnOwner(awaiting) else { return nil }
        let rev = structuralRevision
        if let cached = mountedAwaitingLandingCache,
           cached.revision == rev,
           cached.candidateID == awaiting.id,
           cached.ancestors == awaitingLandingAncestors {
            return cached.itemID
        }
        let itemID = LandingCandidateCall.mountedItemID(for: awaiting, ancestors: awaitingLandingAncestors, in: structuralState.items)
        mountedAwaitingLandingCache = (rev, awaiting.id, awaitingLandingAncestors, itemID)
        return itemID
    }

    /// Walk back from a candidate that caught up more than once to the one its call submitted. A read
    /// that fails ends the walk there; the next refresh walks again.
    private func landingAncestors(of candidate: ProjectLandingCandidate, projectID: String) async -> [String] {
        guard candidate.catchUpAttempt > 1, var cursor = candidate.catchUpFromId else { return [] }
        var ancestors: [String] = []
        for _ in 1..<min(candidate.catchUpAttempt, 32) {
            guard let parent = try? await api.projectLandingCandidates(projectID, candidateId: cursor)
                .candidates.first?.catchUpFromId else { break }
            ancestors.append(parent)
            cursor = parent
        }
        return ancestors
    }

    /// All mounted `landing_submit_candidate` item IDs currently waiting on the owner: reported by
    /// rendered cards (`waitingLandingIDs`) plus the server-hydrated `awaitingLandingCandidate`
    /// matched against `state.items` even when that row has not been scrolled into view.
    private var waitingLandingRowIDs: Set<String> {
        var ids = waitingLandingIDs
        if let mounted = mountedAwaitingLandingItemID { ids.insert(mounted) }
        return ids
    }

    /// What one landing card read of its candidate (`InlineLandingCandidateCardView`).
    func noteLandingCard(_ rowID: String, waitsOnOwner: Bool) {
        // The card drawn apart from any call is counted with the delivered cards (`openBelowRows`).
        if let card = decisionCards.first(where: { $0.id == rowID }) {
            if !waitsOnOwner, case .landingCandidate(_, let candidateID) = card.kind, isAwaitingLanding(candidateID) {
                awaitingLandingCandidate = nil
                Task { await refreshRulerQuestions(force: true) }
            }
            return
        }
        if waitingLandingIDs.contains(rowID) != waitsOnOwner {
            if waitsOnOwner { waitingLandingIDs.insert(rowID) } else { waitingLandingIDs.remove(rowID) }
        }
        // When a rendered landing card transitions out of waiting (e.g. after pressing Merge or
        // Decline), clear the cached awaiting candidate immediately so the nav-bar capsule updates
        // without waiting for the next poll, and refresh openItems from the server.
        if !waitsOnOwner, rowID == mountedAwaitingLandingItemID {
            awaitingLandingCandidate = nil
            Task { await refreshRulerQuestions(force: true) }
        }
    }

    private func isAwaitingLanding(_ candidateID: String) -> Bool {
        awaitingLandingCandidate.map { PublicID.storageKey($0.id) == PublicID.storageKey(candidateID) } ?? false
    }

    /// Draw the candidate waiting on the owner as a card of its own when no call in the loaded window
    /// draws it, and let go of that card once one does: never both. A card whose candidate has been
    /// answered stays where it was drawn, as the record its own read settles into.
    private func placeAwaitingLandingCard() {
        if let awaiting = awaitingLandingCandidate, let projectID, !state.items.isEmpty,
           mountedAwaitingLandingItemID == nil {
            deliver(.landingCandidate(projectID: projectID, candidateID: awaiting.id))
        }
        let mounted = decisionCards.filter { card in
            guard case .landingCandidate(_, let candidateID) = card.kind else { return false }
            return LandingCandidateCall.mountedItemID(candidateID: candidateID, in: state.items) != nil
                || (isAwaitingLanding(candidateID) && mountedAwaitingLandingItemID != nil)
        }.map(\.id)
        if !mounted.isEmpty { decisionCards.removeAll { mounted.contains($0.id) } }
    }

    @ObservationIgnored private var waitingLandingRowsCache: (revision: Int, ids: Set<String>, rows: [BelowRow])?

    /// Those landing cards in the conversation's order, leaving out one whose call has been trimmed
    /// out of the window: a press must scroll to a row that is there.
    private var waitingLandingRows: [BelowRow] {
        let ids = waitingLandingRowIDs
        guard !ids.isEmpty else { return [] }
        let rev = structuralRevision
        if let cached = waitingLandingRowsCache, cached.revision == rev, cached.ids == ids {
            return cached.rows
        }
        let rows = structuralState.items.filter { ids.contains($0.id) }
            .map { BelowRow(rowID: $0.id, isQuestion: false, glyph: .merge) }
        waitingLandingRowsCache = (rev, ids, rows)
        return rows
    }

    /// The content `TranscriptRow.id` at the top edge of the reader's viewport, as `TranscriptView`
    /// reports it (`noteViewport` / `noteTopVisible`) — the reader's own place, across all content
    /// rows (not just `.item`).
    private(set) var topVisibleItemID: String?
    /// Content `TranscriptRow.id`s currently visible in the reader's viewport (48pt / half-height
    /// threshold matching Web's `DecisionRail.tsx`), reported by `TranscriptView`.
    private(set) var onScreenRowIDs: Set<String> = []

    /// Tell the console which content row the reader's viewport top is on.
    ///
    /// Called from the transcript's scroll tracking, which recomputes on every geometry change; the
    /// write happens only when the answer CHANGES, so scrolling a long conversation invalidates the
    /// views that read this a handful of times rather than once a frame.
    func noteTopVisible(_ itemID: String?) {
        guard topVisibleItemID != itemID else { return }
        topVisibleItemID = itemID
    }

    /// Tell the console the reader's current viewport state: top-visible row id, on-screen content
    /// row ids, and (when available) the exact rendered `[TranscriptRow]` id order. Writes happen
    /// only when values change so scrolling does not cause unnecessary observation invalidations.
    func noteViewport(topRowID: String?, onScreenRowIDs nextOnScreen: Set<String>,
                      renderedRowIDs: [String]? = nil) {
        if topVisibleItemID != topRowID { topVisibleItemID = topRowID }
        if onScreenRowIDs != nextOnScreen { onScreenRowIDs = nextOnScreen }
        if let renderedRowIDs {
            let key = currentWaitingRowsKey()
            if renderedRowsCache?.key != key || renderedRowsCache?.rowIDs != renderedRowIDs {
                var indices: [String: Int] = [:]
                indices.reserveCapacity(renderedRowIDs.count)
                for (index, id) in renderedRowIDs.enumerated() where indices[id] == nil {
                    indices[id] = index
                }
                renderedRowsCache = (key, renderedRowIDs, indices)
            }
        }
    }

    /// A row the transcript has been asked to scroll to. The tick rides along so pressing the bar
    /// twice scrolls twice, which a bare id could not express.
    struct ScrollRequest: Equatable {
        let rowID: String
        let tick: Int
    }
    private(set) var scrollRequest: ScrollRequest?
    private var scrollTick = 0

    func requestScroll(to rowID: String) {
        scrollTick += 1
        scrollRequest = ScrollRequest(rowID: rowID, tick: scrollTick)
    }

    /// Re-read the project's standing questions from the server.
    ///
    /// Driven by the console rather than by a card's own `.task`: a card here EXISTS because the
    /// read found something, so a read that only ran when a card was on screen could never find the
    /// first one. It runs when the session's context loads, when the stream reconnects (the
    /// iOS-specific gap — a suspended socket misses everything), when a card scrolls into view, and
    /// after any press. What it may never do is remove a card.
    func refreshRulerQuestions(force: Bool = false) async {
        if owedWhileHidden("ruler", { await $0.refreshRulerQuestions(force: true) }) { return }
        // The evidence cards first, and in every conversation (`refreshEvidenceDecisions`): every
        // door that asks for the ruler's reads — reconnect, a card appearing, a press — asks for them.
        await refreshEvidenceDecisions(force: force)
        guard !isDraft, let projectID, !loadingRuler else { return }
        if !force, Date().timeIntervalSince(lastRulerRead) < Self.rulerReadThrottle { return }
        loadingRuler = true
        defer { loadingRuler = false }

        // Four independent reads. One failing must not blank what the others answered, and none
        // failing may close a card — an unreadable standing is a card that says so.
        if let queue = try? await api.pendingCriteriaDecisions(projectID: projectID) {
            criteriaDecisions = queue
            for row in queue.pending { deliver(.criteriaDecision(intentID: row.intentId)) }
            adoptReceipts(queue)
        }
        if let standing = try? await api.acceptanceConfirmation(projectID: projectID) {
            acceptanceConfirmation = standing
            adoptAcceptanceReceipt()
        }
        let documentAskedAt = Date()
        if let document = try? await api.projectCriteria(projectID: projectID) {
            projectCriteria = document.acceptanceCriteriaItems ?? []
            projectBlockers = document.openBlockers
            projectDocumentTitle = document.title
            projectStatus = document.status
            projectStarted = document.started
            projectTaskCount = document.taskCount
            projectDone = document.doneSubject
            // A read asked for after a press here, and still not DONE: the project was reopened, so
            // the press's own record no longer makes the card a receipt (`ProjectDone.recorded`).
            if document.status != "DONE", let at = doneRecordAt, documentAskedAt > at {
                doneRecord = nil
                doneRecordAt = nil
            }
        }
        // The project's two owner cards. Same rule as the four above: each is independent, a read
        // that fails leaves the last answer standing, and neither may close a card.
        if let items = try? await api.projectOpenItems(projectID: projectID) {
            openItems = items
            let nextAwaiting = items.awaitingLandingCandidate.flatMap {
                OwnerReviewLanding.waitsOnOwner($0) ? $0 : nil
            }
            var ancestors: [String] = []
            if let nextAwaiting { ancestors = await landingAncestors(of: nextAwaiting, projectID: projectID) }
            awaitingLandingAncestors = ancestors
            awaitingLandingCandidate = nextAwaiting
            if nextAwaiting == nil {
                // Server reports no owner-awaiting candidate: clear any stale off-screen reports
                // left from a card that was recycled before the merge settled elsewhere.
                waitingLandingIDs.removeAll()
            }
            // The questions that have ended first, each as the record it became where it ended,
            // with its question card let go of (`adoptQuestionRecords`). Then the open ones — but
            // not one this console already holds a record of: a read that left before an answer
            // here and came back after it still lists the question as open.
            adoptQuestionRecords(items)
            for row in CoordinatorQuestions.open(items) where questionRecord(row.itemId) == nil {
                deliver(.coordinatorQuestion(itemID: row.itemId))
            }
            // And the exceptions that became the owner's, which had no card here at all: the
            // session list, the console header and the needs-you banner all count them (the
            // server lands the count on this conversation because this is where the card is
            // drawn), so a build that drew none of them said "Waiting for approval" over a
            // conversation with nothing in it to press. `ExceptionCards.cards` draws the owner's
            // group only — what is still the coordinator's is work in progress, and the agent's.
            //
            // Placed strictly by server-projected `TimelineMarker.afterSeq` (`open_item` markers).
            for row in ExceptionCards.cards(items) {
                deliverTimeline(row.kind == .fusePaused ? .fusePause(itemID: row.itemId)
                                                        : .escalatedItem(itemID: row.itemId),
                                at: ExceptionCards.moment(row),
                                allowLiveTail: lastRulerRead > .distantPast)
            }
            #if os(macOS)
            // One whose handling has ended keeps its card, saying how, as the browser's does. The
            // phone folds its settled items instead.
            for row in ExceptionCards.settled(items) {
                deliverTimeline(row.kind == .fusePaused ? .fusePause(itemID: row.itemId)
                                                        : .escalatedItem(itemID: row.itemId),
                                at: ExceptionCards.moment(row),
                                allowLiveTail: lastRulerRead > .distantPast)
            }
            #endif
        }
        // `do` rather than `try?`, because this door answers `null` for "asking nothing" and `try?`
        // would flatten that into the same nil a failed read gives (SE-0230). The two are opposite
        // instructions: a project with no candidate is a card this window should stop drawing,
        // while a read that did not come back may never close one — the rule the four reads above
        // are under as well.
        do {
            let current = try await api.currentPromotion(projectID: projectID)
            promotion = current
            // And, for a candidate a check BLOCKED, what the line is doing about the branch: one of
            // the project's current landings is holding the merge, and its own `blockingReason` names
            // what holds THAT — which is the answer "Coordinator is resolving it" never gave (owner
            // report, 2026-10-08). Independent of the read above, and failing leaves the last answer
            // standing, like every other read here.
            if PromotionCards.stage(current) == .blocked,
               let integration = try? await api.projectIntegration(projectID) {
                promotionLandings = integration.landTasks
            }
            #if os(macOS)
            if PromotionCards.stage(current) == .askingYou,
               let integration = try? await api.projectIntegration(projectID) {
                promotionAskReason = PromotionCards.askReason(current, line: integration.line,
                                                              deliveryMode: integration.deliveryMode)
            }
            #endif
            if let current, let stage = PromotionCards.stage(current) {
                // A merge that has HAPPENED is neither asking nor telling anything now: it is a
                // record, and the conversation draws it where it happened (`adoptPromotionReceipts`
                // below) rather than at the tail. Left here it sat under every later message for the
                // life of the project — the account owner's report, 2026-09-21. The project page,
                // which has no transcript to draw a moment into, keeps its card (web's
                // `drawRecords`).
                if stage == .merged {
                    close(.promotionApproval(promotionID: current.promotionId))
                } else if let blockedAt = PromotionCards.blockedAt(current) {
                    // Blocked promotion is a server-projected `promotion_blocked` timeline marker.
                    deliverTimeline(.promotionApproval(promotionID: current.promotionId),
                                    at: blockedAt,
                                    allowLiveTail: lastRulerRead > .distantPast)
                } else {
                    deliver(.promotionApproval(promotionID: current.promotionId))
                }
            }
        } catch {
            // Left exactly as it was: the card says what it last read, not that the merge vanished.
        }
        // And the merges already made, each drawn where it happened. Its own read rather than the
        // candidate above: that one moves on to the next candidate the branch produces, and a
        // receipt drawn from it would describe a different merge every time that happened. Nothing
        // is kept here: what the conversation holds is the record itself, once it is placed.
        if let merged = try? await api.mergedPromotions(projectID: projectID) {
            adoptPromotionReceipts(merged)
        }
        // The start card: asked only once the coordinator has asked to start this project and the
        // plan passed Orbit's ready check — the open START_REQUEST the open-items read above serves
        // — and never inferred from the project holding a task. Its main branch is read first, so
        // the card opens on the branch it will keep.
        if StartProject.live(openItems: openItems, started: projectStarted) != nil,
           let integration = try? await api.projectIntegration(projectID) {
            startIntegration = integration
        }
        adoptStartRequest()
        // And the closing card: "Is this project done?" once the coordinator asks — or its receipt
        // once the project is recorded done — and otherwise why it is not done yet.
        adoptDoneSlot()
        if startRequestRow != nil, let graph = try? await api.projectDependencyGraph(projectID) {
            projectGraph = graph
        }
        // And the two a STARTED project is asked by: what changed since the owner confirmed its
        // criteria, where the server can say — and the whole set, for one nobody ever confirmed.
        if criteriaChangeHeld {
            reopenConfirmationForANewVersion()
            deliver(.criteriaChange)
        }
        if settlementHeldOnConfirmation {
            reopenConfirmationForANewVersion()
            deliver(.acceptanceConfirmation)
        }
        // The cross-project requests into this project, one card per batch (`CrossingBatches`).
        if let rows = try? await api.projectCrossings(projectID: projectID) {
            adoptCrossings(rows)
        }
        placeAwaitingLandingCard()
        // A press that arrived before this read now has its row to land on.
        scrollToPendingOwnerItem()
        followPendingWaitingCard()
        lastRulerRead = Date()
    }

    /// Whether this project is waiting to be started — the coordinator's request to start it,
    /// adopted from the open-items read (`StartProject.live`): an unstarted project with an open
    /// `START_REQUEST` this build can read.
    ///
    /// The card is delivered by the request's own item, so a newer request replaces the card drawn
    /// for an older one, with its own suggestions. A request that stops standing leaves its card —
    /// the reader may be halfway through it — stale in place (`startStanding`). A project started,
    /// here or at another end, takes it away: what happened is the receipt the confirmation read
    /// draws where it happened, and there is nothing left to press.
    private func adoptStartRequest() {
        if let live = StartProject.live(openItems: openItems, started: projectStarted) {
            if let old = startRequestRow, old.itemId != live.itemId {
                let id = DeliveredDecisionCard(kind: .startProject(itemID: old.itemId)).id
                decisionCards.removeAll { $0.id == id }
            }
            startRequestRow = live
            deliver(.startProject(itemID: live.itemId))
        } else if projectStarted == true, let old = startRequestRow {
            let id = DeliveredDecisionCard(kind: .startProject(itemID: old.itemId)).id
            decisionCards.removeAll { $0.id == id }
            startRequestRow = nil
            projectGraph = nil
            startIntegration = nil
        }
    }

    /// Where the start card drawn for `itemID` stands right now, re-derived from the reads on every
    /// call — live, gone, or unread (`StartProject.standing`).
    func startStanding(_ itemID: String) -> StartProject.Standing {
        guard let row = startRequestRow, row.itemId == itemID, let request = row.startRequest
        else { return .gone }
        return StartProject.standing(itemID: itemID, request: request, openItems: openItems,
                                     confirmation: acceptanceConfirmation, started: projectStarted)
    }

    /// The start card's settings as the owner has left them: their edits on this request, or the
    /// coordinator's suggestion, on the main branch the integration read puts first
    /// (`StartSettingsDraft(_:standing:)`).
    func startDraft(for row: ProjectOpenItemRow) -> StartSettingsDraft {
        if let draft = startDrafts[row.itemId] { return draft }
        guard let request = row.startRequest else {
            return StartSettingsDraft(line: .projectBranch, maxConcurrentTasks: 3)
        }
        return StartSettingsDraft(request.settings, standing: startIntegration)
    }

    func setStartDraft(_ draft: StartSettingsDraft, for itemID: String) {
        startDrafts[itemID] = draft
    }

    /// Which closing card this conversation draws (`ProjectDone.slot`), adopted from the reads — one
    /// at a time, the way the browser's `SessionProjectSettlementCard` switches between them: "Is
    /// this project done?" while the coordinator's request stands (or the row says Record as done…),
    /// its receipt once the project is recorded done, and otherwise nothing. Nothing asks "Why is
    /// this project not done?" in a conversation any more (the owner's ruling of 2026-10-07
    /// 04:20Z), and since the owner's ruling of 2026-10-25 Orbit's own DONE — that old card's
    /// terminal state — is not drawn here either: the project's ending is its page's card
    /// (`SessionProjectPage`).
    ///
    /// Each card is re-derived from the reads on every render, so a request the coordinator filed
    /// again is the same card with the new request in it. A read that has not answered changes
    /// nothing on screen; one that answered and asks nothing takes the closing card down, as the
    /// browser draws none — the owner's card is up only while it is asked or recorded.
    private func adoptDoneSlot() {
        let live = ProjectDone.live(openItems: openItems, status: projectDone?.status)
        doneRequestRow = live
        switch ProjectDone.slot(subject: projectDone, request: live, waitingKind: sessionWaitingKind,
                                record: doneRecord, recordAsDone: openItems?.recordAsDone != nil) {
        case .none:
            if projectDone != nil {
                decisionCards.removeAll { $0.kind == .projectDone || $0.kind == .projectNotDone }
            }
        case .done:
            decisionCards.removeAll { $0.kind == .projectNotDone }
            if live == nil, let subject = projectDone, ProjectDone.recorded(subject, record: doneRecord),
               let at = doneRecord?.doneAt ?? subject.doneAt {
                deliverTimeline(.projectDone, at: at,
                                allowLiveTail: lastRulerRead > .distantPast,
                                recordLiveTail: doneRecord != nil)
            } else {
                deliver(.projectDone)
            }
        }
    }

    /// Whether the done card is asking the owner right now: the project is not recorded done, and the
    /// coordinator's request stands or Orbit escalated Record as done….
    private var doneCardAsking: Bool {
        guard let subject = projectDone, !ProjectDone.recorded(subject, record: doneRecord) else { return false }
        return doneRequestRow != nil || openItems?.recordAsDone != nil || sessionWaitingKind == .recordAsDone
    }

    func readProjectDoneCheck() async throws -> ProjectDoneCheck? {
        guard let projectID else { return nil }
        return try await api.projectDoneCheck(projectID: projectID)
    }

    /// Record the project done from its card (`POST /projects/:id/done`, `ProjectDone.body`): the
    /// request the card answers and that request's own seal — or, unasked, the seal standing now —
    /// and the gaps the card shows. The card turns into its receipt in place; a request superseded
    /// meanwhile, or a seal that moved, is a 409 that writes nothing, said over the door's words.
    func recordProjectDone() async {
        guard let projectID, let subject = projectDone,
              let body = ProjectDone.body(subject: subject, requestID: doneRequestRow?.itemId,
                                          request: doneRequestRow?.doneRequest,
                                          currentDigest: acceptanceConfirmation?.currentVersion.digest)
        else { return }
        do {
            doneRecord = try await api.recordProjectDone(projectID: projectID, body)
            doneRecordAt = Date()
        } catch {
            statusMessage = "\(ProjectDone.Words(l10n).notRecorded) — \(APIClient.failureReason(error))."
        }
        await refreshRulerQuestions(force: true)
    }

    /// "Not yet…": the coordinator's request is ended with the owner's note, which reaches this
    /// conversation's agent with the card's facts; the card gives way to why the project is not done.
    /// Says whether the note went.
    func declineDoneRequest(note: String, sendAsWritten: Bool = false) async -> Bool {
        guard let projectID else { return false }
        let requestID = doneRequestRow?.itemId
        if requestID == nil && openItems?.recordAsDone == nil && sessionWaitingKind != .recordAsDone {
            return false
        }
        do {
            _ = try await api.declineProjectDone(projectID: projectID, requestID: requestID, note: note,
                                                 sendAsWritten: sendAsWritten)
            doneDeclineRefusedUntranslated = nil
            if requestID == nil {
                // Immediately clear the local RECORD_AS_DONE card while the server refresh catches up.
                decisionCards.removeAll { $0.kind == .projectDone }
            }
        } catch {
            // A note that could not be translated was not sent: the card says why, with Retry and Send as written.
            doneDeclineRefusedUntranslated = OwnerCardTranslations.refused(error)
                ? SessionTranslation.refusedAnswerFoot(after: error, l10n: l10n) : nil
            if doneDeclineRefusedUntranslated == nil {
                statusMessage = "\(ProjectDone.Words(l10n).notDeclined) — \(APIClient.failureReason(error))."
            }
            return false
        }
        await refreshRulerQuestions(force: true)
        return true
    }

    /// The last "Not yet…" note was refused with 422 TRANSLATION_FAILED and not sent: the line the
    /// card draws (why, then Retry and Send as written), nil otherwise.
    var doneDeclineRefusedUntranslated: [SessionTranslation.FootPart]? = nil

    /// Move to a follow-up…, from the done card in this conversation. Nil when it moved; otherwise
    /// the door's own words.
    func moveCriterion(_ criterionKey: String, _ body: MoveCriterionBody) async -> String? {
        guard let projectID else { return nil }
        do {
            _ = try await api.moveCriterion(projectID: projectID, criterionKey: criterionKey, body)
        } catch {
            return APIClient.failureReason(error)
        }
        await refreshRulerQuestions(force: true)
        return nil
    }

    /// The owner's Confirm sheet, from the done card in this conversation.
    func confirmCriterion(_ criterionID: String, _ body: ConfirmCriterionBody) async -> String? {
        guard let projectID else { return nil }
        do {
            try await api.confirmCriterion(projectID: projectID, criterionID: criterionID, body)
        } catch {
            return APIClient.failureReason(error)
        }
        await refreshRulerQuestions(force: true)
        return nil
    }

    /// The Confirm sheet's one screenshot.
    func uploadConfirmationShot(_ data: Data, filename: String, mimeType: String) async throws -> String {
        try await api.uploadAttachment(sessionID: nil, filename: filename, mimeType: mimeType, data: data)
    }

    /// The open projects a criterion can move to.
    func openProjectsForMove() async -> [ProjectSummary] {
        (try? await api.projects(status: .open)) ?? []
    }

    /// Reopen project, from the receipt — the same status door the project page's menu presses.
    func reopenProject() async {
        guard let projectID else { return }
        do {
            _ = try await api.updateProjectStatus(projectID, to: .open)
            doneRecord = nil
            doneRecordAt = nil
        } catch {
            statusMessage = "\(ProjectDone.Words(l10n).notReopened) — \(APIClient.failureReason(error))."
        }
        await refreshRulerQuestions(force: true)
    }

    /// "Ask the coordinator to handle it": the card's own facts — the blocked criteria, what each is
    /// waiting on and what would clear them — as one ordinary turn to this conversation's agent
    /// (web's `delegateProjectSettlement`). The facts are the whole message; the card stays.
    func askCoordinatorAboutDone() async {
        guard let subject = projectDone else { return }
        await send(overrideText: ProjectDone.settlementContext(subject))
    }

    /// Whether a STARTED project's criteria moved since the owner confirmed them, and the server
    /// can say what moved — the change card's question (`CriteriaChanges.held`), read off the same
    /// two documents as the card below.
    private var criteriaChangeHeld: Bool {
        CriteriaChanges.held(acceptanceConfirmation, projectStatus: projectStatus,
                             criteriaCount: projectCriteria.count, taskCount: projectTaskCount,
                             started: projectStarted)
    }

    /// Open this conversation's "Tasks created here" list — the start card's "View tasks ›" — and
    /// say whether there was one to open.
    @discardableResult
    func openCreatedTasks() -> Bool {
        guard let tasks = createdTasks.snapshot, SessionCreatedTasksCopy.line(tasks) != .hidden
        else { return false }
        createdTasksOpenTick &+= 1
        return true
    }

    /// Whether a STARTED project is running on a plan nobody has confirmed — the older confirmation
    /// card's question, which is all it asks now.
    ///
    /// A project nobody has started is not asked here. It used to be, as soon as it held one task:
    /// the count was this condition's guess at when a plan was ready, and it put `Start the
    /// project` in front of a coordinator still deciding how to split the work. It is asked by the
    /// start card now, and only once its coordinator says the plan is ready (`adoptStartRequest`).
    /// And a started project whose set moved is asked by the change card while the server can say
    /// what moved (`criteriaChangeHeld`) — this card is what is left for one it cannot.
    ///
    /// The facts: the project is OPEN, it states criteria, it holds at least one task, it has been
    /// started, and the set standing now has not been confirmed. `satisfied` is deliberately absent —
    /// waiting for every criterion to be met by its work put the question at the moment it could
    /// only be agreed with, because answering "no" then annuls work already done. Web reads the same
    /// facts off the same two documents (`settlementHeldOnConfirmation` in
    /// `AcceptanceConfirmationCard.tsx`).
    ///
    /// The task count stays among them: a project with nothing filed under it is not one whose plan
    /// anybody is running. `projectTaskCount` is read off the same document (`_count.tasks`), and a
    /// document that did not say it is read as none for the same reason
    /// `AcceptanceConfirmations.answerable` refuses a standing it does not have: a gate that cannot
    /// establish its fact stays shut.
    private var settlementHeldOnConfirmation: Bool {
        guard AcceptanceConfirmations.answerable(acceptanceConfirmation) else { return false }
        guard projectStatus == "OPEN" else { return false }
        guard !projectCriteria.isEmpty else { return false }
        guard projectStarted == true, !criteriaChangeHeld else { return false }
        return projectTaskCount > 0
    }

    /// Let the confirmation card back in when the version standing is not the one a press here
    /// confirmed. The press closes the card for this window (`closedCards`), which is right for the
    /// version it signed and wrong for the next one: the set can move again after it — the owner's
    /// own yes to a held proposal moves it — and that version asks the same question again.
    /// 2026-09-27: the account owner confirmed on their iPhone at 21:42 UTC and approved an edit to
    /// criterion 7 there at 21:54; the conversation then drew nothing to press while its row in the
    /// list read "Waiting for approval". A read still showing the signed version — one that left
    /// before the press landed — changes nothing.
    private func reopenConfirmationForANewVersion() {
        guard let signed = confirmedHereDigest,
              let standing = acceptanceConfirmation?.currentVersion.digest,
              standing != signed else { return }
        confirmedHereDigest = nil
        closedCards.remove(DeliveredDecisionCard(kind: .acceptanceConfirmation).id)
        // The change card is the same question about a started project's newer version.
        closedCards.remove(DeliveredDecisionCard(kind: .criteriaChange).id)
    }

    /// Put a question into this conversation once, anchored where OrbitKit's rule puts it: where it
    /// arrived, or trailing the tail for the one card whose delivery is triggered by the control
    /// plane rather than by this transcript, and which was therefore drawn above the report it asks
    /// about (`DeliveryAnchor`).
    private func deliver(_ kind: DeliveredDecisionCard.Kind) {
        deliver(kind, anchoredAt: DeliveryAnchor.onArrival(of: kind, items: state.items))
    }

    /// …or where it happened, for a card that carries a moment of its own — a receipt, and the two
    /// owner cards that became the owner's at a time the read can name (`DeliveryAnchor.exception`):
    /// drawn at the point in the conversation they belong to rather than where the reader happened
    /// to be looking when the read brought them back.
    private func deliver(_ kind: DeliveredDecisionCard.Kind, anchoredAt anchor: String?) {
        deliver(kind, placement: .onArrival(afterItemID: anchor))
    }

    /// The same, for a card whose whole placement the caller worked out (`DeliveryAnchor`).
    /// This conversation's owner requests (`OwnerRequestsModel.forSession`), each placed by its own
    /// `createdAt` — where it was asked — and drawn from the account's read on every render: whole
    /// while pending, one line once ended. Which are still pending is kept for the needs-you bar.
    func adoptOwnerRequests(_ requests: [OwnerRequest]) {
        pendingOwnerRequests = Set(requests.filter { $0.state == .pending }.map { PublicID.storageKey($0.id) })
        let allowLiveTail = initialOwnerRequestsAdopted
        for request in requests {
            deliverTimeline(.ownerRequest(requestID: request.id),
                            at: request.createdAt,
                            allowLiveTail: allowLiveTail)
        }
        initialOwnerRequestsAdopted = true
        // The press that named one of these waited for exactly this read; re-issue it now that
        // its row is drawn, or jump via `?around=` when the request lies outside the loaded window.
        if let request = ownerRequestRequest {
            if placedDecisionCards.contains(where: { $0.id == request.rowID }) {
                scrollTick += 1
                ownerRequestRequest = ScrollRequest(rowID: request.rowID, tick: scrollTick)
            } else if (canPageOlder || detached),
                      let matched = requests.first(where: {
                          DeliveredDecisionCard(kind: .ownerRequest(requestID: $0.id)).id == request.rowID
                      }) {
                ownerRequestRequest = nil
                openRecord(TimelineMarker.id(kind: .ownerRequest, refId: PublicID.toPublic(matched.id)))
            }
        }
        followPendingWaitingCard()
    }

    /// The owner requests of this conversation still pending, by storage key.
    private(set) var pendingOwnerRequests: Set<String> = []

    // MARK: scheduled tasks (docs/scheduled-tasks-design.md §8.1, §4, §7.4)

    /// The scheduled tasks' cards this conversation asked and the changes it made, as last read.
    private(set) var scheduleCards: SessionScheduleCardsResponse?
    /// A change conversation's opening (§8.2): Orbit's first message, as the schedule was when the conversation
    /// was opened; nil for every other session.
    private(set) var scheduleChangeOpening: ScheduleChangeOpening?
    /// The scheduled task's run this session is, from its own read; nil for every other session.
    private(set) var scheduleRunID: String?
    /// That run and its schedule, once found; the detail for whether its finding was new and told.
    private(set) var scheduleRun: (schedule: ScheduleView, run: ScheduleRunView)?
    private(set) var scheduleRunDetail: ScheduleDetailResponse?
    /// The card this session shows in place of its run's report and the composer, when the run did not get under way
    /// here (board scheduled-run-not-started ②③④); nil for every other session.
    var scheduleRunCard: ScheduleRunStatus.Kind? {
        guard let run = scheduleCards?.run else { return nil }
        return ScheduleRunStatus.kind(run: run, status: scheduleCards?.runStatus)
    }
    private var loadingScheduleCards = false
    private var lastScheduleRead = Date.distantPast

    func scheduleCard(_ requestID: String) -> ScheduleCard? {
        let key = PublicID.storageKey(requestID)
        return scheduleCards?.cards.first { PublicID.storageKey($0.id) == key }
    }

    func scheduleRecord(scheduleID: String, revision: Int) -> ScheduleChangeRecord? {
        let key = PublicID.storageKey(scheduleID)
        return scheduleCards?.records.first { PublicID.storageKey($0.scheduleId) == key && $0.revision == revision }
    }

    /// Read the conversation's schedule cards and records, and draw each where it happened (its `createdAt`),
    /// in the order they happened; a run's session also gets its strip at the head and its report after its end.
    /// Runs when the session's context loads, with the evidence reads (reconnect, a row's waiting count moving),
    /// and after every press on one of them.
    func refreshScheduleCards(force: Bool = false) async {
        guard !isDraft else { return }
        if owedWhileHidden("schedule-cards", { await $0.refreshScheduleCards(force: true) }) { return }
        guard !loadingScheduleCards else { return }
        if !force, Date().timeIntervalSince(lastScheduleRead) < Self.rulerReadThrottle { return }
        lastScheduleRead = Date()
        loadingScheduleCards = true
        defer { loadingScheduleCards = false }
        let read = try? await api.sessionScheduleCards(sessionID: sessionID)
        if let read {
            if scheduleCards != read { scheduleCards = read }
            // A change conversation opens with Orbit's message, before the person's first words (§8.2):
            // rendered as an explicit `!canPageOlder` prologue row in `TranscriptRows`.
            if let change = read.change {
                if scheduleChangeOpening != change { scheduleChangeOpening = change }
            }
            var said: [(at: String, kind: DeliveredDecisionCard.Kind)] = []
            for card in read.cards {
                said.append((at: card.createdAt, kind: DeliveredDecisionCard.Kind.scheduleCard(requestID: card.id)))
            }
            for record in read.records {
                said.append((at: record.createdAt,
                             kind: DeliveredDecisionCard.Kind.scheduleRecord(scheduleID: record.scheduleId,
                                                                             revision: record.revision)))
            }
            let allowLiveTail = lastScheduleRead > .distantPast
            let order: (String) -> Date = { RelativeTime.parse($0) ?? Date.distantPast }
            for item in said.sorted(by: { order($0.at) < order($1.at) }) {
                deliverTimeline(item.kind, at: item.at, allowLiveTail: allowLiveTail)
            }
        }
        if let run = read?.run {
            await adoptScheduleRun(run)
        } else {
            await findScheduleRun()
        }
    }

    /// The run the session read named (W2): its schedule and findings from the schedule's own read.
    private func adoptScheduleRun(_ run: ScheduleRunView) async {
        guard let detail = try? await api.schedule(run.scheduleId) else { return }
        scheduleRun = (detail.schedule, run)
        scheduleRunDetail = detail
        if let ended = run.endedAt, ScheduleDisplay.runEnded(run.state) {
            deliverTimeline(.scheduleRunReport(runID: run.id), at: ended,
                            allowLiveTail: lastScheduleRead > .distantPast)
        }
    }

    /// The run this session is, found among the account's schedules, for a server whose session read names no run
    /// (a run's session is in no list: it is reached from the schedule's history or a notification, §7.4).
    private func findScheduleRun() async {
        guard let runID = scheduleRunID else { return }
        let key = PublicID.storageKey(runID)
        var found: (ScheduleView, ScheduleRunView)?
        if let current = scheduleRun, PublicID.storageKey(current.run.id) == key {
            if let runs = try? await api.scheduleRuns(current.schedule.id),
               let run = runs.first(where: { PublicID.storageKey($0.id) == key }) {
                found = (current.schedule, run)
            }
        } else if let schedules = try? await api.schedules(state: "all") {
            for schedule in schedules {
                if let last = schedule.lastRun, PublicID.storageKey(last.id) == key {
                    found = (schedule, last)
                    break
                }
                guard let runs = try? await api.scheduleRuns(schedule.id) else { continue }
                if let run = runs.first(where: { PublicID.storageKey($0.id) == key }) {
                    found = (schedule, run)
                    break
                }
            }
        }
        guard let found else { return }
        scheduleRun = (found.0, found.1)
        scheduleRunDetail = try? await api.schedule(found.0.id)
        if let ended = found.1.endedAt, ScheduleDisplay.runEnded(found.1.state) {
            deliverTimeline(.scheduleRunReport(runID: found.1.id), at: ended,
                            allowLiveTail: lastScheduleRead > .distantPast)
        }
    }

    // MARK: cross-project requests into this project

    /// The project's handoffs as last read, both directions; nil while unread.
    private(set) var crossings: [ProjectCrossing]?
    /// Batches this process saw with a row still pending, by batch id.
    private var crossingBatchesSeenLive: Set<String> = []
    /// Batches pressed in this process, and when.
    private var crossingBatchesPressedAt: [String: Date] = [:]
    /// The door's refusal of the last answer sent for a row, by row id.
    private(set) var crossingRefusals: [String: ProjectCrossings.Refusal] = [:]
    /// The batch door's refusal of the last answer sent for a whole move batch, by batch id. One
    /// answer, so one refusal — it names every move whose crossing key no longer matched.
    private(set) var crossingBatchRefusals: [String: ProjectCrossings.Refusal] = [:]
    /// Move batches read from `GET /sessions/:id/task-moves`: the ones this conversation asked
    /// for, and (for a coordinator) the ones into its project when the handoffs read has not
    /// loaded yet. Keyed by the card id, which is the same row the handoffs read groups by.
    private(set) var sessionMoveBatches: [String: CrossingBatch] = [:]
    private var loadingTaskMoves = false
    private var lastTaskMovesRead = Date.distantPast
    /// The row facts the move read follows; a change is a reason to ask again.
    private var taskMovesSignal = ""

    /// The batches this conversation draws, oldest first: the crossings into the project it
    /// coordinates, and the move batches it asked for. A batch both reads serve is one card — the
    /// project read's, whose copy says "this project".
    var crossingBatches: [CrossingBatch] {
        var out: [CrossingBatch] = []
        if let crossings, let projectID {
            out = CrossingBatches.batches(crossings, projectID: projectID)
        }
        let seen = Set(out.map(\.id))
        // A session batch already represented by a project batch — same card id, or the same
        // waiting rows in a card the project read grouped from an earlier first row — is not drawn
        // twice. (The two reads are the same request seen from its two ends.)
        let drawnPending = Set(out.flatMap { $0.pending.map(\.id) })
        out += sessionMoveBatches.values.filter { batch in
            guard !seen.contains(batch.id) else { return false }
            return batch.pending.isEmpty || !batch.pending.map(\.id).allSatisfy(drawnPending.contains)
        }
        return out.enumerated()
            .sorted { CrossingBatches.isEarlier($0.element.moment, $1.element.moment)
                || ($0.element.moment == $1.element.moment && $0.offset < $1.offset) }
            .map(\.element)
    }

    func crossingBatch(_ batchID: String) -> CrossingBatch? {
        crossingBatches.first { $0.id == batchID }
    }

    func crossingStanding(_ batch: CrossingBatch) -> CrossingBatches.Standing {
        CrossingBatches.standing(batch, sawLive: crossingBatchesSeenLive.contains(batch.id),
                                 pressedAt: crossingBatchesPressedAt[batch.id])
    }

    /// Adopt a handoffs read: remember which batches were seen waiting, and put one card per batch
    /// where its first row was asked.
    private func adoptCrossings(_ rows: [ProjectCrossing]) {
        let hadPrevious = crossings != nil
        crossings = rows
        for batch in crossingBatches {
            if batch.isLive { crossingBatchesSeenLive.insert(batch.id) }
            deliverTimeline(.crossingBatch(batchID: batch.id), at: batch.moment,
                            allowLiveTail: hadPrevious)
        }
    }

    /// Adopt a `GET /sessions/:id/task-moves` read: the batches this conversation draws as the
    /// asking session (and, before the handoffs read lands, as the target's coordinator). Each is
    /// placed strictly by server-projected `crossing_batch` marker `afterSeq`.
    private func adoptTaskMoveBatches(_ reads: [TaskMoveBatch]) {
        let allowLiveTail = lastTaskMovesRead > .distantPast
        var next: [String: CrossingBatch] = [:]
        for read in reads {
            let inTarget = read.drawnAs.contains("TARGET_COORDINATOR")
            guard let batch = CrossingBatches.batch(from: read, inTarget: inTarget) else { continue }
            next[batch.id] = batch
        }
        // An answered card this conversation already drew stays even when the read's window slides
        // past it: a record that disappeared would be a decision the conversation forgot.
        for (id, old) in sessionMoveBatches where !old.isLive && next[id] == nil {
            next[id] = old
        }
        sessionMoveBatches = next
        for batch in next.values {
            if batch.isLive { crossingBatchesSeenLive.insert(batch.id) }
            deliverTimeline(.crossingBatch(batchID: batch.id), at: batch.moment,
                            allowLiveTail: allowLiveTail)
        }
    }

    /// Read the moves this conversation draws. Safe for every conversation — a session that neither
    /// asked for a move nor coordinates a project answers `[]` — and throttled like the project
    /// reads, because a recycled card re-fires its own `.task` every time it comes back on screen.
    func refreshTaskMoves(force: Bool = false) async {
        guard !isDraft, !loadingTaskMoves else { return }
        if !force, Date().timeIntervalSince(lastTaskMovesRead) < Self.rulerReadThrottle { return }
        loadingTaskMoves = true
        defer { loadingTaskMoves = false }
        if let reads = try? await api.sessionTaskMoves(sessionID: sessionID) {
            adoptTaskMoveBatches(reads)
        }
        lastTaskMovesRead = Date()
    }

    /// Answer every row of the batch still pending.
    ///
    /// A MOVE_TASK batch goes through the session's own batch door in ONE POST — every waiting move
    /// with the crossing key the card was drawn from; the server writes nothing if any of them names
    /// another crossing, and its 409 is kept on the card. Any other kind keeps the per-row decision
    /// the project page uses, a refused POST keeping its refusal on its row. Then both reads run
    /// again — the project's handoffs, and the moves this session is served.
    func decideCrossingBatch(_ batchID: String, _ decision: ProjectCrossingDecision) async {
        guard let batch = crossingBatch(batchID), batch.isLive else { return }
        let pressedAt = Date()
        if batch.kind == ProjectCrossings.moveKind {
            do {
                _ = try await api.decideTaskMoveBatch(sessionID: sessionID, moves: batch.pending,
                                                      decision)
                crossingBatchRefusals[batchID] = nil
                crossingBatchesPressedAt[batchID] = pressedAt
            } catch {
                crossingBatchRefusals[batchID] = ProjectCrossings.refusal(error)
            }
        } else {
            guard let projectID else { return }
            var taken = 0
            for (row, _) in CrossingBatches.requests(batch, decision) {
                do {
                    try await api.decideProjectCrossing(projectID: projectID, crossing: row, decision)
                    crossingRefusals[row.id] = nil
                    taken += 1
                } catch {
                    crossingRefusals[row.id] = ProjectCrossings.refusal(error)
                }
            }
            if taken > 0 { crossingBatchesPressedAt[batchID] = pressedAt }
        }
        if let projectID, let rows = try? await api.projectCrossings(projectID: projectID) {
            adoptCrossings(rows)
        }
        await refreshTaskMoves(force: true)
    }

    private func deliver(_ kind: DeliveredDecisionCard.Kind,
                         placement: DeliveredDecisionCard.Placement) {
        let card = DeliveredDecisionCard(kind: kind, placement: placement)
        guard !closedCards.contains(card.id) else { return }
        if let idx = decisionCards.firstIndex(where: { $0.id == card.id }) {
            let existing = decisionCards[idx].placement
            if existing != placement {
                switch (existing, placement) {
                case (.onArrival(.some), .onArrival(.some)):
                    break
                default:
                    decisionCards[idx] = card
                }
            }
            return
        }
        decisionCards.append(card)
        // A card arriving by a read of its own — an owner request comes from the account's list, not
        // from a publish or the ruler's read — may be the one a project row's tap is waiting for.
        followPendingWaitingCard()
    }

    /// Put the answers this project's read publishes into the conversation as records, and let go of
    /// the question each one answers.
    ///
    /// The receipt is the record of what the owner did — drawn where the decision HAPPENED, the last
    /// item at or before the door's own clock — and it survives a relaunch that never saw the card,
    /// which the in-memory line it replaces did not (the account owner's report, 2026-09-16, about
    /// the browser client, whose receipt was state in the page for the same reason).
    ///
    /// The question card is dropped in the same pass rather than left to dim into "answered at
    /// another end": the record says which way it went, which is the thing the dimmed card could not
    /// say (the owner's complaint of 2026-09-11), and two rows about one answer is one row too many.
    /// A question whose answer the read does NOT name keeps its card, dimmed, and that heading is
    /// then the only thing left that can explain what happened to it.
    ///
    /// Anchors are captured once: a receipt already delivered keeps the place it was given, so a
    /// read coming round again cannot walk it down the conversation. One whose moment is older than
    /// everything loaded, but since conversation creation, leads at the HEAD of the window
    /// — see `ReceiptAnchor.Placement`.
    private func adoptReceipts(_ queue: PendingCriteriaDecisionQueue) {
        let receipts = CriteriaDecisions.receipts(queue: queue)
        let answered = Set(receipts.map(\.settled.intentId))
        guard !answered.isEmpty else { return }
        let hadOpenQuestion = Set(decisionCards.compactMap { card -> String? in
            if case .criteriaDecision(let id) = card.kind { return id }
            return nil
        })
        decisionCards.removeAll { card in
            guard case .criteriaDecision(let intentID) = card.kind else { return false }
            return answered.contains(intentID)
        }
        let allowLiveTail = lastRulerRead > .distantPast
        for receipt in receipts where !decisionCards.contains(where: { $0.id == receipt.id }) {
            deliverTimeline(.criteriaDecisionReceipt(settled: receipt.settled),
                            at: receipt.moment,
                            allowLiveTail: allowLiveTail,
                            recordLiveTail: hadOpenQuestion.contains(receipt.settled.intentId))
        }
    }

    private func adoptEvidenceReceipts(_ queue: EvidenceDecisionQueue) {
        let receipts = EvidenceDecisions.receipts(queue: queue)
        let answered = Set(receipts.map { "\($0.decided.taskId)@\($0.decided.evidenceRevision)" })
        guard !answered.isEmpty else { return }
        let hadOpenQuestion = Set(decisionCards.compactMap { card -> String? in
            if case .evidenceDecision(let taskID, let rev) = card.kind { return "\(taskID)@\(rev)" }
            return nil
        })
        decisionCards.removeAll { card in
            guard case .evidenceDecision(let taskID, let evidenceRevision) = card.kind else {
                return false
            }
            return answered.contains("\(taskID)@\(evidenceRevision)")
        }
        // Its own read, never the ruler's: the two answer in either order, and a first evidence read
        // that came second took every decision ever made here for one that had just arrived.
        let allowLiveTail = lastEvidenceRead > .distantPast
        for receipt in receipts where !decisionCards.contains(where: { $0.id == receipt.id }) {
            let key = "\(receipt.decided.taskId)@\(receipt.decided.evidenceRevision)"
            deliverTimeline(.evidenceDecisionReceipt(decided: receipt.decided),
                            at: receipt.moment,
                            allowLiveTail: allowLiveTail,
                            recordLiveTail: hadOpenQuestion.contains(key))
        }
    }

    private func adoptAcceptanceReceipt() {
        guard let receipt = AcceptanceConfirmations.receipt(standing: acceptanceConfirmation)
        else { return }
        guard !closedCards.contains(receipt.id) else { return }
        if let drawn = decisionCards.firstIndex(where: { $0.id == receipt.id }) {
            guard case .acceptanceConfirmationReceipt(let confirmed) = decisionCards[drawn].kind,
                  confirmed != receipt.confirmation else { return }
            decisionCards.remove(at: drawn)
        }
        deliverTimeline(.acceptanceConfirmationReceipt(confirmed: receipt.confirmation),
                        at: receipt.moment,
                        allowLiveTail: lastRulerRead > .distantPast,
                        recordLiveTail: confirmedHereDigest == receipt.confirmation.criteriaDigest)
    }

    private func adoptOwnerReceipts(_ read: OwnerConfirmationView) {
        let allowLiveTail = lastOwnerRead > .distantPast
        for receipt in OwnerConfirmations.receipts(read, sessionID: sessionID) {
            guard !closedCards.contains(receipt.id),
                  !decisionCards.contains(where: { $0.id == receipt.id }) else { continue }
            deliverTimeline(.ownerDecisionReceipt(taskID: receipt.taskId, decisionID: receipt.decided.id),
                            at: receipt.moment,
                            allowLiveTail: allowLiveTail)
        }
    }

    private func adoptPromotionReceipts(_ merged: [ProjectPromotionView]) {
        mergedPromotions = merged
        let allowLiveTail = lastRulerRead > .distantPast
        for receipt in PromotionCards.receipts(merged: merged) {
            guard !closedCards.contains(receipt.id),
                  !decisionCards.contains(where: { $0.id == receipt.id }) else { continue }
            deliverTimeline(.promotionReceipt(promotion: receipt.promotion),
                            at: receipt.moment,
                            allowLiveTail: allowLiveTail)
        }
    }

    private func adoptQuestionRecords(_ items: ProjectOpenItemsView) {
        for receipt in CoordinatorQuestions.receipts(items) {
            adoptQuestionRecord(receipt.record)
        }
    }

    private func adoptQuestionRecord(_ record: ProjectClosedQuestion) {
        let hadOpenQuestion = decisionCards.contains { $0.kind == .coordinatorQuestion(itemID: record.itemId) }
        decisionCards.removeAll { $0.kind == .coordinatorQuestion(itemID: record.itemId) }
        let receipt = CoordinatorQuestions.Receipt(record: record)
        let kind = DeliveredDecisionCard.Kind.coordinatorQuestionRecord(record: record)
        let card = DeliveredDecisionCard(kind: kind, placement: .afterSeq(.head, at: receipt.moment))
        if !detached && markerIndex.marker(for: kind) == nil {
            let isNew = !decisionCards.contains { $0.id == card.id }
            if hadOpenQuestion || questionsAnsweredHere.contains(record.itemId)
                || (isNew && lastRulerRead > .distantPast && initialPageLoaded) {
                holdAtLiveTail(card.id, at: receipt.moment)
            }
        }
        if let drawn = decisionCards.firstIndex(where: { $0.id == receipt.id }) {
            if decisionCards[drawn] != card { decisionCards[drawn] = card }
        } else {
            decisionCards.append(card)
        }
        followPendingMarkerFocus()
    }

    /// The record one question became, once it has ended — the row this conversation draws for it,
    /// else the read's — or nil while it is still a question. What its card and its review sheet
    /// draw instead of the question.
    func questionRecord(_ itemID: String) -> ProjectClosedQuestion? {
        for card in decisionCards {
            if case .coordinatorQuestionRecord(let record) = card.kind, record.itemId == itemID {
                return record
            }
        }
        return openItems?.closedQuestions.first { $0.itemId == itemID }
    }

    /// Every ended question this conversation holds, by item key, read as `questionRecord` reads one
    /// (`CoordinatorQuestions.held`): what a turn handing one's answer to the coordinator is drawn as
    /// (`OwnerAnswerLineView`), instead of its line.
    var answeredQuestions: [String: ProjectClosedQuestion] {
        CoordinatorQuestions.held(drawn: decisionCards, read: openItems)
    }

    /// The project's recorded start confirmation (`startedWith != nil`), handed down to
    /// `ProjectStartedCardView` so the start turn folds `What this confirmed · N criteria` inline.
    var startConfirmation: StartConfirmationContext? {
        guard let projectID,
              let confirmed = acceptanceConfirmation?.confirmation,
              confirmed.startedWith != nil else { return nil }
        return StartConfirmationContext(projectId: projectID, confirmation: confirmed)
    }

    /// The words the turn of this conversation that handed one question's answer to its coordinator
    /// told it (`OwnerAnswer.handover`) — folded at the foot of that question's sheet. Nil where no
    /// turn here did.
    func questionTold(_ itemID: String) -> OwnerAnswerTold? {
        guard let turn = OwnerAnswer.handover(of: itemID, in: state), let card = turn.ownerAnswer else { return nil }
        return OwnerAnswerTold(card: card, text: turn.text)
    }

    /// Where one delivered proposal stands right now — the whole of what decides whether its
    /// buttons may be pressed, and never a frame this card kept.
    func criteriaStanding(_ intentID: String) -> CriteriaDecisionStanding {
        CriteriaDecisions.standing(queue: criteriaDecisions, intentId: intentID)
    }

    /// Answer one held proposal, with this device's own credential and the proposal's one-time key.
    ///
    /// The card is NOT dropped optimistically, unlike an approval: the interesting outcomes here
    /// are the door's refusals, and a card that vanished before the answer landed would take the
    /// explanation with it. It goes when the door says it went.
    func decideCriteria(_ row: PendingCriteriaDecisionRow, _ decision: CriteriaDecisionAnswer) async {
        guard let projectID else { return }
        do {
            let result = try await api.decideCriteriaChange(
                projectID: projectID, intentID: row.intentId,
                CriteriaDecisions.request(row: row, decision: decision))
            answeredDecisions[DeliveredDecisionCard(kind: .criteriaDecision(intentID: row.intentId)).id] =
                .criteria(row, decision, resultingSeal: result.applied ? result.resultingSeal : nil, at: Date())
            criteriaReplies[row.intentId] = result.reply
            close(.criteriaDecision(intentID: row.intentId))
            // The card that was answered HERE gives way to its receipt, which the re-read below
            // draws where the decision happened (`adoptReceipts`). Nothing is written locally: left
            // as a card it would go stale into "answered at another end" — the one reading of its
            // own answer this window can be sure is wrong — and left as an in-memory line it would
            // not survive the console being opened again.
        } catch {
            statusMessage = "\(l10n.t(OrbitL10n.Projects.criteriaDecisionNotRecorded)) — \(APIClient.failureReason(error))."
        }
        await refreshRulerQuestions(force: true)
    }

    /// Re-read what this conversation's task is waiting on from its owner.
    ///
    /// A read of its own, beside the project's questions rather than inside them: an OWNER_CONFIRMED
    /// task may be filed under no project at all, and its run's session still owes its owner the
    /// card. Nothing here needs a project, so nothing here may be gated on one.
    ///
    /// What it may never do is remove a card: a read that fails leaves the standing `unread`, which
    /// is a card saying it could not check — and a card that vanished mid-read is indistinguishable,
    /// to the person reading it, from a render that broke.
    func refreshOwnerConfirmation(force: Bool = false) async {
        guard !isDraft, taskID != nil else { return }
        if owedWhileHidden("owner-confirmation", { await $0.refreshOwnerConfirmation(force: true) }) { return }
        guard let taskID, !loadingOwnerConfirmation else { return }
        if !force, Date().timeIntervalSince(lastOwnerRead) < Self.rulerReadThrottle { return }
        loadingOwnerConfirmation = true
        defer { loadingOwnerConfirmation = false }

        if let read = try? await api.ownerConfirmation(taskID: taskID) {
            ownerConfirmation = read
            scheduleReviewDueRead(read)
            if let waiting = OwnerConfirmations.waitingIn(read, sessionID: sessionID) {
                deliver(.ownerConfirmation(taskID: taskID, requestID: waiting.requestId))
            }
            // A report its reviewer sent back is drawn as the record its card became (contract
            // §8 B6): in place, where this console drew the card while it waited, or — on a device
            // that never saw it waiting — at the moment it was sent back.
            for returned in OwnerConfirmations.reviewerReturnsIn(read, sessionID: sessionID) {
                deliverTimeline(.ownerConfirmation(taskID: taskID, requestID: returned.requestId),
                                at: returned.review.returned?.recordedAt ?? returned.requestedAt,
                                allowLiveTail: lastOwnerRead > .distantPast)
            }
            // The receipts this conversation has recorded — from the read rather than from the
            // press, so a reload or another device shows them too. Each is drawn where it was
            // DECIDED (`adoptOwnerReceipts`), and the line names that moment itself
            // ("Confirm done · rev 2 · 19/9/26, 11:47 AM").
            adoptOwnerReceipts(read)
        }
        lastOwnerRead = Date()
    }

    /// Nothing on the server moves a review out of "under review" when its window runs out — it reads
    /// as not reviewed from then on (contract §5 N5), and the clock is only ever read — so a card
    /// showing one reads again a second after it is due, rather than at the next nudge.
    private func scheduleReviewDueRead(_ read: OwnerConfirmationView) {
        reviewDueRead?.cancel()
        reviewDueRead = nil
        guard let review = OwnerConfirmations.waitingIn(read, sessionID: sessionID)?.review,
              review.state == .underReview, let due = review.dueAt.flatMap(RelativeTime.parse) else { return }
        let wait = max(0, due.timeIntervalSinceNow + 1)
        reviewDueRead = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            guard !Task.isCancelled else { return }
            await self?.refreshOwnerConfirmation(force: true)
        }
    }

    /// Where one delivered confirmation card stands right now — re-derived from the read on every
    /// call, never a frame the card kept.
    func ownerStanding(_ taskID: String, _ requestID: String) -> OwnerConfirmationStanding {
        OwnerConfirmations.standing(ownerConfirmation, sessionID: sessionID, requestID: requestID)
    }

    /// The receipt one recorded decision draws, when the read still publishes it.
    func ownerReceipt(_ taskID: String, _ decisionID: String) -> RecordedOwnerDecision? {
        OwnerConfirmations.receipt(ownerConfirmation, decisionID: decisionID)
    }

    /// Answer the question this conversation's task is waiting on, at the owner-confirmation door
    /// with this device's own credential — no agent between the press and the door, and no session
    /// header on the request (the door refuses any that carries one).
    ///
    /// Not dropped optimistically, for the reason `decideEvidence` gives: the door's refusals are
    /// the outcomes worth explaining, and the re-read below is what explains them. The receipt the
    /// answer leaves comes back with that read, so what is drawn is the record rather than a guess.
    func decideOwnerConfirmation(_ waiting: OwnerConfirmationWaiting, _ decision: OwnerDecision,
                                 note: String? = nil, review: OwnerDecisionReview? = nil,
                                 sendAsWritten: Bool = false) async {
        guard let taskID,
              let drafted = OwnerConfirmations.request(waiting: waiting, decision: decision,
                                                       note: note, review: review) else { return }
        let request = OwnerDecisionRequest(decision: drafted.decision, requestId: drafted.requestId,
                                           note: drafted.note, reviewRecordId: drafted.reviewRecordId,
                                           answers: drafted.answers, sendAsWritten: sendAsWritten)
        ownerDecisionsRefusedUntranslated[waiting.requestId] = nil
        do {
            _ = try await api.decideOwnerConfirmation(taskID: taskID, request)
            if decision == .confirm {
                answeredDecisions[DeliveredDecisionCard(kind: .ownerConfirmation(taskID: taskID,
                                                                                 requestID: waiting.requestId)).id] =
                    .ownerConfirmed(ownerConfirmation, waiting, at: Date())
            }
            close(.ownerConfirmation(taskID: taskID, requestID: waiting.requestId))
            // Left on screen, the card would go stale into "a later report is waiting", which is
            // the one reading of its own answer this window can be sure is wrong.
            appendDecisionLine(decision == .confirm
                               ? OwnerConfirmations.Words(l10n).confirmedHeading
                               : OwnerConfirmations.Words(l10n).sentBackHeading)
        } catch {
            if OwnerCardTranslations.refused(error) {
                // The owner's words could not be translated, so nothing was recorded: the card offers
                // Retry and Send as written with the same answer.
                ownerDecisionsRefusedUntranslated[waiting.requestId] =
                    RefusedOwnerDecision(waiting: waiting, decision: decision, note: note, review: review)
            } else {
                // A refusal for staleness is said as such: the card stays and re-derives, and the
                // sentence tells the reader which refusal the press met rather than "it failed".
                let title = OwnerConfirmations.refusalTitle(code: APIClient.refusalCode(error), l10n: l10n)
                statusMessage = "\(title) — \(APIClient.failureReason(error))."
            }
        }
        await refreshOwnerConfirmation(force: true)
    }

    /// An owner-confirmation answer refused with 422 TRANSLATION_FAILED, by the report it answers:
    /// what to send again on Retry or Send as written.
    struct RefusedOwnerDecision {
        let waiting: OwnerConfirmationWaiting
        let decision: OwnerDecision
        let note: String?
        let review: OwnerDecisionReview?
    }
    var ownerDecisionsRefusedUntranslated: [String: RefusedOwnerDecision] = [:]

    /// Reopen task, from a receipt whose late review found problems (contract §9 L4): the task
    /// panel's own write (`TaskReopen.request`), not a door of its own. The read that follows is
    /// what takes the button away again.
    func reopenOwnerConfirmedTask() async {
        guard let taskID else { return }
        do {
            _ = try await api.updateTask(taskID, TaskReopen.request)
        } catch {
            statusMessage = "Task status was not changed — \(APIClient.failureReason(error))."
        }
        await refreshOwnerConfirmation(force: true)
    }

    /// Where one delivered evidence card stands right now — re-derived from the read on every call,
    /// never a frame the card kept.
    func evidenceStanding(_ taskID: String, _ evidenceRevision: String) -> EvidenceDecisionStanding {
        EvidenceDecisions.standing(queue: evidenceDecisions, projectId: projectID, sessionId: sessionID,
                                   taskId: taskID, evidenceRevision: evidenceRevision)
    }

    /// Re-read the evidence decisions this conversation draws cards for — in EVERY conversation,
    /// not only a project's coordinator. A coordinator draws its project's rows; a task a session
    /// dispatched outside any project has its owner card in that session, or in the task's run once
    /// that one is in Trash, and the read names which (`EvidenceDecisionRow.ownerCard`). Asked with
    /// the ruler's reads (`refreshRulerQuestions`), and on its own where those are not made.
    ///
    /// A forced read is asked for because something just moved, and the read on its way may have been
    /// answered before it did. So it is owed rather than dropped: nothing else re-reads until the next
    /// event, and there may not be one.
    func refreshEvidenceDecisions(force: Bool = false) async {
        guard !isDraft else { return }
        if owedWhileHidden("evidence", { await $0.refreshEvidenceDecisions(force: true) }) { return }
        // The schedule cards ride every door this read does: a card is asked or a change made while the reader
        // is elsewhere, and only reading again finds it.
        Task { [weak self] in await self?.refreshScheduleCards() }
        if loadingEvidence {
            if force { evidenceReadOwed = true }
            return
        }
        if !force, Date().timeIntervalSince(lastEvidenceRead) < Self.rulerReadThrottle { return }
        loadingEvidence = true
        defer { loadingEvidence = false }
        repeat {
            evidenceReadOwed = false
            // Scoped to THIS session: every row says whether the door would take an answer from here.
            if let queue = try? await api.pendingEvidenceDecisions(decidingSessionID: sessionID) {
                evidenceDecisions = queue
                adoptEvidenceQueue(queue)
                lastEvidenceRead = Date()
                followPendingWaitingCard()
            }
        } while evidenceReadOwed && !Task.isCancelled
    }

    /// Draw what a read of the queue lists for this conversation. Which rows those are depends on
    /// the project as well, which arrives by a read of its own in either order, so `loadContext`
    /// asks for this again when the project lands.
    private func adoptEvidenceQueue(_ queue: EvidenceDecisionQueue) {
        for row in EvidenceDecisions.cardRows(queue: queue, projectId: projectID, sessionId: sessionID) {
            let kind = DeliveredDecisionCard.Kind.evidenceDecision(taskID: row.taskId,
                                                                   evidenceRevision: row.evidenceRevision)
            engagedEvidence.insert(DeliveredDecisionCard(kind: kind).id)
            deliver(kind)
        }
        // A revision nobody else can move, offering the owner Restart the task, is drawn on the same
        // card at the same address: a card that was a question becomes the restart offer in place.
        for row in EvidenceRestart.rows(queue: queue) {
            let kind = DeliveredDecisionCard.Kind.evidenceDecision(taskID: row.taskId,
                                                                   evidenceRevision: row.evidenceRevision)
            engagedEvidence.insert(DeliveredDecisionCard(kind: kind).id)
            deliver(kind)
        }
        // Delivery receipts share the evidence card's address.
        for sent in EvidenceDecisions.sentRows(queue: queue, projectId: projectID) {
            deliver(.evidenceDecision(taskID: sent.taskId, evidenceRevision: sent.evidenceRevision))
        }
        decisionCards.removeAll { card in
            guard case .evidenceDecision(let taskID, let evidenceRevision) = card.kind else { return false }
            return EvidenceDecisions.letsGo(evidenceStanding(taskID, evidenceRevision),
                                            engaged: engagedEvidence.contains(card.id))
        }
        adoptEvidenceReceipts(queue)
    }

    /// Answer one revision of a task's evidence at the decision door, FROM this session and with
    /// this device's own credential.
    ///
    /// Not dropped optimistically, for the reason `decideCriteria` gives: the door's refusals are
    /// the outcomes worth explaining, and the re-read below is what explains them.
    func decideEvidence(_ row: EvidenceDecisionRow, _ decision: EvidenceDecisionAnswer,
                        note: String? = nil, sendAsWritten: Bool = false) async {
        guard let drafted = EvidenceDecisions.request(row: row, decision: decision, note: note,
                                                      decidingSessionID: sessionID) else { return }
        let request = EvidenceDecisionRequest(decidingSessionId: drafted.decidingSessionId,
                                              evidenceRevision: drafted.evidenceRevision,
                                              decision: drafted.decision, note: drafted.note,
                                              sendAsWritten: sendAsWritten)
        evidenceNotesRefusedUntranslated[row.id] = nil
        do {
            _ = try await api.decideEvidence(taskID: row.taskId, request)
            if decision == .confirm {
                answeredDecisions[DeliveredDecisionCard(kind: .evidenceDecision(
                    taskID: row.taskId, evidenceRevision: row.evidenceRevision)).id] = .evidence(row, at: Date())
            }
            close(.evidenceDecision(taskID: row.taskId, evidenceRevision: row.evidenceRevision))
            // The card gives way to its receipt, which the re-read below draws where the decision
            // happened (`adoptEvidenceReceipts`) — and which survives the console being opened
            // again, unlike the in-memory line it replaces.
        } catch {
            if OwnerCardTranslations.refused(error), let note {
                // The reason could not be translated, so it was not sent: the card offers Retry and
                // Send as written with it.
                evidenceNotesRefusedUntranslated[row.id] = note
            } else {
                statusMessage = "That decision was not recorded — \(APIClient.failureReason(error))."
            }
        }
        await refreshRulerQuestions(force: true)
    }

    /// A send-back's reason refused with 422 TRANSLATION_FAILED, by evidence row: the evidence card
    /// shows "Couldn't translate, so it wasn't sent · Retry · Send as written" with it.
    var evidenceNotesRefusedUntranslated: [String: String] = [:]

    /// Restart the task from a card offering it (`EvidenceRestart`): one Run press, named at the
    /// gesture. Nil is a start; otherwise the refusal, for the card to show. The read is asked again
    /// either way: a started task leaves the owner's group, and a refusal means the read moved.
    func restartFromEvidence(_ row: EvidenceDecisionRow) async -> Error? {
        var failure: Error?
        do {
            _ = try await api.restartTaskFromEvidence(taskID: row.taskId,
                                                      evidenceRevision: row.evidenceRevision,
                                                      triggerId: PublicID.newToken())
        } catch {
            failure = error
        }
        await refreshEvidenceDecisions(force: true)
        return failure
    }

    /// Where this console's read of what one version of evidence cites stands: the card and the page it
    /// opens read one list, and a List re-creates a card's row as it scrolls.
    func evidenceFileRead(taskID: String, revision: String) -> EvidenceFileRead {
        evidenceFileReads["\(taskID)#\(revision)"] ?? EvidenceFileRead()
    }

    /// The list's first page, once it is read, and otherwise another go. A card with no FILE citation
    /// never reaches here (`EvidenceFiles.citesFiles`).
    func readEvidenceFiles(taskID: String, revision: String) async {
        let key = "\(taskID)#\(revision)"
        let read = evidenceFileRead(taskID: taskID, revision: revision)
        guard read.list == nil, !read.reading else { return }
        evidenceFileReads[key] = EvidenceFileRead(unread: read.unread, reading: true)
        do {
            let page = try await api.evidenceFiles(taskID: taskID, revision: revision)
            evidenceFileReads[key] = EvidenceFileRead(list: EvidenceFileList(page))
        } catch {
            evidenceFileReads[key] = EvidenceFileRead(unread: true)
        }
    }

    /// The list's next page, on the press that asks for it: nothing is cut, and what was read stays.
    func readMoreEvidenceFiles(taskID: String, revision: String) async {
        let key = "\(taskID)#\(revision)"
        let read = evidenceFileRead(taskID: taskID, revision: revision)
        guard let list = read.list, let offset = list.nextOffset, !read.reading else { return }
        evidenceFileReads[key] = EvidenceFileRead(list: list, reading: true)
        do {
            let page = try await api.evidenceFiles(taskID: taskID, revision: revision, offset: offset)
            // The list as it stands now: a pin pressed while the page was on its way stays.
            let current = evidenceFileRead(taskID: taskID, revision: revision).list ?? list
            evidenceFileReads[key] = EvidenceFileRead(list: current.appending(page))
        } catch {
            let current = evidenceFileRead(taskID: taskID, revision: revision).list ?? list
            evidenceFileReads[key] = EvidenceFileRead(list: current, unread: true)
        }
    }

    /// Press a file's pin, either way. A file can be cited by several versions of its task, so the answer
    /// goes into every list read of that task. Told its bytes have gone since the list was read, the file
    /// stops offering a pin. False when the press did not go through, which the caller says out loud.
    func pressEvidenceFilePin(taskID: String, file: EvidenceFile) async -> Bool {
        guard !pinningEvidenceFiles.contains(file.id) else { return true }
        pinningEvidenceFiles.insert(file.id)
        defer { pinningEvidenceFiles.remove(file.id) }
        do {
            let answer = try await api.setAttachmentPinned(file.id, pinned: !EvidenceFiles.isPinned(file))
            changeEvidenceFile(taskID: taskID, file.id) { $0.withPin(answer) }
            await attachments.cameBack(file.id)
            return true
        } catch {
            if ExpiredAttachment(error) != nil { changeEvidenceFile(taskID: taskID, file.id) { $0.notPinnable() } }
            return false
        }
    }

    private func changeEvidenceFile(taskID: String, _ id: String, _ change: (EvidenceFile) -> EvidenceFile) {
        for (key, read) in evidenceFileReads where key.hasPrefix("\(taskID)#") {
            guard let list = read.list else { continue }
            evidenceFileReads[key] = EvidenceFileRead(list: list.updating(id, change), unread: read.unread, reading: read.reading)
        }
    }

    /// Confirm the standard set as it stands. The digest is what makes this a confirmation of the
    /// wording just read: an edit landing in between is refused rather than signed unread.
    ///
    /// What the press leaves in the conversation is the RECORD, drawn from the door's own reads by
    /// the refresh below (`adoptAcceptanceReceipt`) and not written here: a line left by the window
    /// that pressed is the one thing that does not survive the console being opened again, which is
    /// what the criteria decision next door was fixed for on 2026-09-16.
    func confirmStandardSet() async {
        guard let projectID, let digest = acceptanceConfirmation?.currentVersion.digest else { return }
        do {
            let asked = acceptanceConfirmation
            let standing = try await api.confirmAcceptanceCriteria(projectID: projectID,
                                                                   criteriaDigest: digest)
            if let asked {
                answeredDecisions[DeliveredDecisionCard(kind: .acceptanceConfirmation).id] =
                    .acceptance(asked, criteria: projectCriteria.sorted { $0.ordinal < $1.ordinal },
                                started: projectStarted != true, at: Date())
            }
            acceptanceConfirmation = standing
            confirmedHereDigest = digest
            close(.acceptanceConfirmation)
        } catch {
            statusMessage = "\(l10n.t(OrbitL10n.Projects.confirmNotRecorded)) — \(APIClient.failureReason(error))."
        }
        await refreshRulerQuestions(force: true)
    }

    /// Start the project on the request the start card was drawn for: the criteria confirmed by the
    /// seal the coordinator asked about, and every setting as the card shows it, in one write
    /// (`POST /projects/:id/start`, `StartProject.body`).
    ///
    /// Sent only while the request still stands: a seal that moved, or a request replaced, starts
    /// nothing a reader agreed to — and the door refuses the same things with a 409 that writes
    /// nothing, which the re-read below explains on the card. What the start leaves is drawn from
    /// the reads that follow it — the receipt, with the settings it recorded, and the project now
    /// started — and not written here.
    func startProject(itemID: String) async {
        guard let projectID, let row = startRequestRow, row.itemId == itemID,
              let request = row.startRequest, startStanding(itemID) == .live else { return }
        let draft = startDraft(for: row)
        guard draft.complete else { return }
        let asked = StartedHere(projectTitle: projectTitle, askedAt: row.waitingSince, request: request,
                                criteria: projectCriteria.sorted { $0.ordinal < $1.ordinal },
                                plan: StartProject.planView(graph: projectGraph, fallbackCount: projectTaskCount),
                                branches: startIntegration?.branches,
                                lastMainBranch: startIntegration?.lastMainBranch,
                                draft: draft, graph: projectGraph)
        do {
            try await api.startProject(projectID: projectID,
                                       StartProject.body(request: request, draft: draft,
                                                         requestId: itemID))
            answeredDecisions[DeliveredDecisionCard(kind: .startProject(itemID: itemID)).id] =
                .started(asked, at: Date())
            close(.startProject(itemID: itemID))
        } catch {
            statusMessage = "\(StartProject.notRecorded) — \(APIClient.failureReason(error))."
        }
        await refreshRulerQuestions(force: true)
    }

    /// Confirm the criteria a started project moved to — the change card's press. The same door as
    /// the confirmation above, which for a started project only confirms; what the press changed is
    /// on the answer the door returns (`confirmation.changes`), which the receipt reads.
    func confirmCriteriaChange() async {
        guard let projectID, let standing = acceptanceConfirmation,
              CriteriaChanges.answerable(standing),
              let changes = standing.changesSinceConfirmed else { return }
        let digest = standing.currentVersion.digest
        do {
            let next = try await api.confirmAcceptanceCriteria(projectID: projectID,
                                                               criteriaDigest: digest)
            answeredDecisions[DeliveredDecisionCard(kind: .criteriaChange).id] =
                .criteriaChange(standing, criteria: projectCriteria.sorted { $0.ordinal < $1.ordinal },
                                changes: CriteriaChanges.counts(changes), at: Date())
            acceptanceConfirmation = next
            confirmedHereDigest = digest
            close(.criteriaChange)
        } catch {
            statusMessage = "\(l10n.t(OrbitL10n.Projects.confirmNotRecorded)) — \(APIClient.failureReason(error))."
        }
        await refreshRulerQuestions(force: true)
    }

    // MARK: the project's two owner cards — the merge to confirm, and the question it asked

    /// The owner card a "needs you" press is on its way to, until its row exists to scroll to.
    ///
    /// The press arrives before the read does: the bar is derived from the session LIST, which
    /// carries the items, while the card is drawn from this conversation's own read of them. So the
    /// press is remembered and spent by the first read that produces its row — and dropped if that
    /// read says the card is not here, because a scroll to a row nothing draws is a silent no-op
    /// that would leave the reader looking at wherever they happened to be.
    private var pendingOwnerItem: SessionOwnerItem?

    /// The owner request a link, a push's action or a reminder is on its way to, by its row. Its own
    /// request, like `recordRequest`, so a console the press creates still follows it: the row is
    /// drawn from the account's request read (`adoptOwnerRequests`), which lands after the press.
    private(set) var ownerRequestRequest: ScrollRequest?

    /// Point this conversation at one owner request's row. The door holds only the request's id;
    /// the row is `owner-request-<key>`, the same address the transcript draws.
    func focus(ownerRequestID: String) {
        let publicID = PublicID.toPublic(ownerRequestID)
        let rowID = DeliveredDecisionCard(kind: .ownerRequest(requestID: publicID)).id
        if !placedDecisionCards.contains(where: { $0.id == rowID }) && (canPageOlder || detached) {
            openRecord(TimelineMarker.id(kind: .ownerRequest, refId: publicID))
            return
        }
        scrollTick += 1
        ownerRequestRequest = ScrollRequest(rowID: rowID, tick: scrollTick)
    }

    /// The transcript followed (or dropped) the pending owner-request press.
    func ownerRequestRequestFollowed() {
        ownerRequestRequest = nil
    }

    /// Point this conversation at one of the four owner items (§7.6 V13). Called by the banner's
    /// press, which knows which item it named.
    func focus(ownerItem: SessionOwnerItem) {
        pendingOwnerItem = ownerItem
        // Spent by the read below and never here, even when the card is already on screen: this
        // runs BEFORE the navigation that puts the console on screen, and a scroll requested while
        // no view is listening is a scroll nobody makes — and the request, once spent, would not
        // come back. The read is a round-trip, so by the time it answers the console is mounted.
        Task { await refreshRulerQuestions(force: true) }
    }

    /// The start card a project page's Review is on its way to — the same wait as an owner item's,
    /// for the card the coordinator's request to start the project is answered on.
    private var pendingStartCard = false

    /// Point this conversation at its start card: the project page's Review on the coordinator's
    /// request, the way `focus(ownerItem:)` points it at an owner item's card — spent by the read,
    /// for the same reason.
    func focusStartCard() {
        pendingStartCard = true
        Task { await refreshRulerQuestions(force: true) }
    }

    /// When this conversation was opened from a project row whose line says it is waiting on you, to
    /// land on its waiting card (`focusWaitingCard`). The request lapses after
    /// `TranscriptLanding.waitingRequestLifetime` with no such card drawn (web parity: 10 s), so a card
    /// that appears later cannot move a reader who has moved on. The reader's own scroll or send ends
    /// it sooner (`readerTookOver`).
    private var pendingWaitingCardAt: Date?
    /// The waiting card's row, for the transcript to open at its top. Its own request, apart from
    /// `scrollRequest` (the bar's, which centres the card and opens its review) and `recordRequest`
    /// (a link's, which marks the row): this one only places the reader at the card's header.
    private(set) var cardRequest: ScrollRequest?

    /// Open this conversation at the top of the card it is waiting on you with (owner 2026-11-14: a
    /// project row's tap on "Waiting on you · <member>"), not at the transcript's end — a card taller
    /// than the screen would otherwise show its buttons with its title above the fold. Spent by the
    /// first publish or read that has the card; the reads run as the console opens.
    func focusWaitingCard() {
        pendingWaitingCardAt = Date()
        followPendingWaitingCard()
        Task { await refreshRulerQuestions(force: true) }
    }

    private func followPendingWaitingCard() {
        guard let asked = pendingWaitingCardAt else { return }
        guard TranscriptLanding.waitingRequestStands(askedAt: asked, now: Date()) else {
            pendingWaitingCardAt = nil
            return
        }
        let rows = TranscriptRows.build(state: state, statusCards: localStatusCards, canPageOlder: canPageOlder,
                                        showWorkingIndicator: false,
                                        decisionCards: placedDecisionCards + permissionModeCards,
                                        detached: detached, liveBlockerIDs: liveBlockerCardIDs,
                                        conversationCreatedAt: conversationCreatedAt)
        if let rowID = SessionProjectSheet.waitingCardRowID(rows: rows, openCards: openBelowRows + waitingLandingRows) {
            pendingWaitingCardAt = nil
            scrollTick += 1
            cardRequest = ScrollRequest(rowID: rowID, tick: scrollTick)
        } else if let offWindowTarget = openBelowRows.first?.aroundTarget {
            pendingWaitingCardAt = nil
            openRecord(offWindowTarget)
        }
    }

    /// The transcript placed the reader at the card: consume the request, so a transcript appearing
    /// again later does not jump back to it.
    func cardRequestFollowed() {
        cardRequest = nil
    }

    /// The reader moved the list or sent something before the card was reached: the conversation is
    /// theirs now, and a card read after this does not move them.
    func readerTookOver() {
        pendingWaitingCardAt = nil
        cardRequest = nil
    }

    /// Spend the pending press, if the card it names is on screen now.
    private func scrollToPendingOwnerItem() {
        // The start card by whichever request it is drawn for: a project holds at most one, and the
        // page's row names the card rather than the request, which a newer one may have replaced.
        if pendingStartCard, let card = decisionCards.first(where: {
            if case .startProject = $0.kind { return true }
            return false
        }) {
            pendingStartCard = false
            requestScroll(to: card.id)
        }
        guard let item = pendingOwnerItem, let rowID = rowID(forOwnerItem: item) else { return }
        pendingOwnerItem = nil
        if !placedDecisionCards.contains(where: { $0.id == rowID }) && (canPageOlder || detached) {
            switch item.kind {
            case .escalated, .landedWithoutConfirmation, .fusePaused:
                openRecord(TimelineMarker.id(kind: .openItem, refId: PublicID.toPublic(item.itemId)))
                return
            default:
                break
            }
        }
        requestScroll(to: rowID)
    }

    /// Which row draws one owner item here: the question by its own address, and a merge approval
    /// by the candidate on screen — a project has at most one live candidate, and the item names
    /// the card rather than the candidate.
    private func rowID(forOwnerItem item: SessionOwnerItem) -> String? {
        switch item.kind {
        case .coordinatorQuestion:
            let id = DeliveredDecisionCard(kind: .coordinatorQuestion(itemID: item.itemId)).id
            return decisionCards.contains { $0.id == id } ? id : nil
        case .promotionApproval:
            if let legacy = decisionCards.first(where: {
                if case .promotionApproval = $0.kind { return true }
                return false
            })?.id {
                return legacy
            }
            return LandingCandidateCall.mountedItemID(candidateID: item.itemId, in: state.items)
                ?? mountedAwaitingLandingItemID
                ?? decisionCards.last {
                    if case .landingCandidate = $0.kind { return true }
                    return false
                }?.id
        // The exception that became the owner's, and the pause they lift: both by their own item's
        // id, which is the address the card was delivered under (`ExceptionCards.cards`). A pause
        // is drawn as the pause card because that is the card it is; every other item the owner's
        // group holds is the escalation one.
        case .escalated:
            let id = DeliveredDecisionCard(kind: .escalatedItem(itemID: item.itemId)).id
            return decisionCards.contains { $0.id == id } ? id : nil
        // Work that reached main without the owner's confirmation is in the owner's group too, so
        // it is drawn on the same card, under its own item's id (`ExceptionCards.cards`).
        case .landedWithoutConfirmation:
            let id = DeliveredDecisionCard(kind: .escalatedItem(itemID: item.itemId)).id
            return decisionCards.contains { $0.id == id } ? id : nil
        case .fusePaused:
            let id = DeliveredDecisionCard(kind: .fusePause(itemID: item.itemId)).id
            return decisionCards.contains { $0.id == id } ? id : nil
        case .unknown:
            return nil
        }
    }


    /// Where one delivered question stands right now, re-derived from the read on every call.
    func questionStanding(_ itemID: String) -> CoordinatorQuestionStanding {
        CoordinatorQuestions.standing(items: openItems, itemId: itemID)
    }

    /// The same for one delivered exception card, from the same read.
    #if DEBUG
    /// Test-only: what the project's read would have published, so a card can be drawn without a server.
    func seedOpenItemsForTesting(_ items: ProjectOpenItemsView, projectID: String, title: String) {
        self.projectID = projectID
        projectDocumentTitle = title
        openItems = items
    }
    #endif

    func ownerItemStanding(_ itemID: String) -> OwnerItemStanding {
        ExceptionCards.standing(items: openItems, itemId: itemID)
    }

    /// Where one exception card stands for the iPhone's settled-items fold: open, ended (with the
    /// receipt a press here drew), or not read yet.
    func settledFoldStanding(_ itemID: String) -> SettledExceptionFold.Standing {
        if let receipt = ownerItemReceipts[itemID] { return .settled(receipt: receipt) }
        switch ownerItemStanding(itemID) {
        case .open: return .open
        case .gone: return .settled(receipt: nil)
        case .unread: return .other
        }
    }

    /// The candidate one delivered merge card is about, or nil when the read no longer publishes
    /// it: a newer candidate superseded this one, and a card that drew the new candidate's numbers
    /// under the old one's question would be describing a merge nobody was asked about.
    func promotionStanding(_ promotionID: String) -> ProjectPromotionView? {
        promotion?.promotionId == promotionID ? promotion : nil
    }

    /// How much of this project's ruler the work has met, for the merge card's Criteria row. Nil
    /// until the criteria have been read — "0 of 0 met" would be a claim nobody checked.
    var criteriaMet: (met: Int, total: Int)? {
        guard !projectCriteria.isEmpty else { return nil }
        return (projectCriteria.filter { $0.satisfied == true }.count, projectCriteria.count)
    }

    /// Answer the coordinator's question, with this device's own credential — no agent between the
    /// press and the door, and no session header on the request (§5.2 R10).
    ///
    /// The card becomes the record of the answer at once, drawn from what was sent and where the
    /// door says it went (`CoordinatorQuestions.answeredHere`); the read that follows replaces it
    /// with the server's copy of the same record, so nothing stands empty between the press and
    /// the read. A refusal leaves the card standing and says which refusal it met.
    func answerQuestion(_ row: ProjectOpenItemRow, chosen: CoordinatorQuestionChoice?,
                        text: String, sendAsWritten: Bool = false, readerID: String? = nil) async -> OwnerAnswerReceipt? {
        guard let projectID, let question = row.question,
              let drafted = CoordinatorQuestions.request(question: question, chosen: chosen, text: text)
        else { return nil }
        let request = OwnerAnswerRequest(option: drafted.option, text: drafted.text, sendAsWritten: sendAsWritten)
        do {
            let receipt = try await api.answerOpenItem(projectID: projectID, itemID: row.itemId,
                                                       request)
            answersRefusedUntranslated[row.itemId] = nil
            questionsAnsweredHere.insert(row.itemId)
            adoptQuestionRecord(CoordinatorQuestions.answeredHere(row: row, question: question,
                                                                  request: request, receipt: receipt,
                                                                  readerID: readerID))
            await refreshRulerQuestions(force: true)
            return receipt
        } catch {
            // Words that could not be translated were not sent (decision 2A): the card offers Retry and
            // Send as written in place of a failure line.
            if OwnerCardTranslations.refused(error) {
                answersRefusedUntranslated[row.itemId] = SessionTranslation.refusedAnswerFoot(after: error, l10n: l10n)
                return nil
            }
            answersRefusedUntranslated[row.itemId] = nil
            statusMessage = "That answer was not recorded — \(APIClient.failureReason(error))."
            return nil
        }
    }

    /// The coordinator questions whose last answer was refused with 422 TRANSLATION_FAILED, with the
    /// line their card shows: why ("…, so your answer wasn't sent", or the generic "Couldn't translate,
    /// so it wasn't sent"), then Retry and Send as written.
    var answersRefusedUntranslated: [String: [SessionTranslation.FootPart]] = [:]

    /// Start a new coordinator from an ended or failed coordinator's recovery strip, returning the new session id on success.
    func startReplacementCoordinator() async -> String? {
        guard let projectID else { return nil }
        do {
            let opened = try await api.replaceProjectCoordinator(projectID)
            await refreshRulerQuestions(force: true)
            return opened.sessionId
        } catch {
            statusMessage = l10n.t(OrbitL10n.Projects.projectReplaceFailed,
                                   ["reason": .text(APIClient.failureReason(error))]) + "."
            return nil
        }
    }

    /// Resume a failed or ended coordinator from the recovery strip: re-sends the failed user message
    /// when one is present, otherwise sends the platform's continue message using the current composer pick.
    func resumeCoordinator(failed: Bool) async {
        guard !sending, !retryInFlight else { return }
        if failed {
            await refreshRetryText()
            let readers = retryWordsAreTheReaders
            let last = lastUserMessage
            switch RetryRoute.of(loadedText: readers ? last.text : "",
                                 loadedSender: readers ? last.sessionMessage : nil,
                                 serverText: serverRetryText, serverSender: serverRetrySender,
                                 serverRepliedTo: serverRetryRepliedTo,
                                 serverExternalSender: serverRetryExternalSender) {
            case .nothing:
                await send(overrideText: AutoRetryLogic.continueMessage, overrideAttachments: [])
            case .serverResend, .send:
                await retryLastMessage()
            }
        } else {
            await send(overrideText: AutoRetryLogic.continueMessage, overrideAttachments: [])
        }
    }

    /// Mark a silent landing as handled by hand, with the reason the door requires (§4.7, mock 7 方案 B).
    /// The owner's ending for an item nobody has to act on any more — and the reason is the whole of
    /// what the record gains, because nothing on the line could verify the ending for itself.
    ///
    /// The press is refused here rather than sent and refused, for the same reason the browser holds
    /// the same line: a reason the door would reject is not a press, and the field it came from is
    /// still on screen when this returns nil.
    func markItemHandled(_ row: ProjectOpenItemRow, note: String) async -> OpenItemResolved? {
        guard let projectID, let request = ExceptionCards.markHandledRequest(note) else { return nil }
        do {
            let receipt = try await api.resolveOpenItem(projectID: projectID, itemID: row.itemId,
                                                        request)
            // Before the read that drops the item: the settled-items fold names how it ended.
            ownerItemReceipts[row.itemId] = cardWords.handled
            await refreshRulerQuestions(force: true)
            return receipt
        } catch {
            statusMessage = "\(cardWords.notMarkedHandled) — \(APIClient.failureReason(error))."
            return nil
        }
    }

    /// Run the work the item is about again (§4.7 H1, T5): the owner's own route through the doors
    /// the browser's RETRY sends through — a candidate's failed check for a row that names one, a
    /// failed task landing otherwise, and on a FAILED task (`taskFailureDoors`) the task itself.
    ///
    /// The reason the door requires is the item's own sentence about what failed
    /// (`ExceptionCards.retryReason`), so a press never travels empty and the rerun's record says
    /// why it was made. A refusal leaves the card standing and says which refusal it met; a taken
    /// press re-reads the item list, which is where the rerun shows itself — the item is being
    /// handled from then on, and the bar over its card says so (§4.7 H1–H3).
    @discardableResult
    func retryIntegration(_ row: ProjectOpenItemRow) async -> IntegrationRetryReceipt? {
        guard let projectID, ExceptionCards.addressed(row, .retry) else { return nil }
        // A failed task's Retry is the run-again door, and the owner's own route for it is Run
        // now's (`POST /tasks/:id/execute`): it starts a new run and clears the failure. The
        // integration retry cannot stand in — a landing delivers a finished task's work, so that
        // door answers 409 for every task that is not DONE, by design (J-T1b).
        if row.kind == .taskFailed {
            guard let taskID = row.taskId else { return nil }
            do {
                try await api.executeTask(taskID, triggerId: PublicID.newToken())
                await refreshRulerQuestions(force: true)
                return nil
            } catch {
                statusMessage = "\(cardWords.notRunAgain) — \(APIClient.failureReason(error))."
                return nil
            }
        }
        let reason = ExceptionCards.retryReason(row)
        let headline = row.promotionId != nil ? cardWords.notRerunCheck
                                              : cardWords.notRetriedLanding
        do {
            let receipt: IntegrationRetryReceipt
            if let promotionID = row.promotionId {
                receipt = try await api.retryPromotionCheck(
                    projectID: projectID, promotionID: promotionID,
                    IntegrationRetryRequest(reason: reason))
            } else if let taskID = row.taskId {
                receipt = try await api.retryTaskIntegration(
                    projectID: projectID, taskID: taskID,
                    IntegrationRetryRequest(reason: reason))
            } else {
                return nil
            }
            await refreshRulerQuestions(force: true)
            return receipt
        } catch {
            statusMessage = "\(headline) — \(APIClient.failureReason(error))."
            return nil
        }
    }

    /// End the timed-out attempt an X-E5 item is about (J-T10): the card's own lead door. The item
    /// and the project's landings are read again afterwards, as the Retry does.
    func abandonIntegration(_ row: ProjectOpenItemRow) async {
        guard let projectID, let jobID = row.integrationJobId, !jobID.isEmpty,
              ExceptionCards.addressed(row, .abandon) else { return }
        do {
            try await api.abandonIntegrationJob(projectID: projectID, jobID: jobID)
            await refreshRulerQuestions(force: true)
        } catch {
            statusMessage = "\(cardWords.abandonFailed) — \(APIClient.failureReason(error))."
        }
    }

    /// Cancel task: recorded as cancelled, and the exceptions it opened close with it.
    func cancelItemTask(_ row: ProjectOpenItemRow) async {
        guard let taskID = row.taskId, ExceptionCards.addressed(row, .cancelTask) else { return }
        do {
            _ = try await api.updateTask(taskID, UpdateTaskRequest(status: .cancelled))
            await refreshRulerQuestions(force: true)
        } catch {
            statusMessage = "\(ExceptionCards.taskNotCancelled) — \(APIClient.failureReason(error))."
        }
    }

    /// Bring a delivered exception's card into view.
    func revealItem(_ itemID: String) {
        requestScroll(to: DeliveredDecisionCard(kind: .escalatedItem(itemID: itemID)).id)
    }

    /// Accept (§10.8): the owner's answer to work that reached main without their confirmation. It
    /// stays where it landed and the item ends ACCEPTED; undoing it is not a door but a task the
    /// coordinator files when Chat about this asks it to. The read that follows publishes the item
    /// gone; a refusal says so in the browser's own headline, over the server's words.
    func acceptItem(_ row: ProjectOpenItemRow) async -> Bool {
        guard let projectID, ExceptionCards.addressed(row, .accept) else { return false }
        do {
            try await api.acceptOpenItem(projectID: projectID, itemID: row.itemId)
            // Before the read that drops the item: the settled-items fold names how it ended.
            ownerItemReceipts[row.itemId] = cardWords.accepted
            await refreshRulerQuestions(force: true)
            return true
        } catch {
            statusMessage = "\(cardWords.notAccepted) — \(APIClient.failureReason(error))."
            return false
        }
    }

    /// Observe again (§10.8, O-T5): look at the project's line once more — the project's door, with
    /// the reason it requires. Nothing closes at the press: the item stays open and the read that
    /// follows shows the observation handling it (`ExceptionCards.handlingRows`). A reason the door
    /// would refuse is not a press, as `markItemHandled` holds the same line.
    func observeIntegration(reason: String) async -> Bool {
        guard let projectID, let request = ExceptionCards.observeRequest(reason) else { return false }
        do {
            try await api.observeIntegration(projectID: projectID, request)
            await refreshRulerQuestions(force: true)
            return true
        } catch {
            statusMessage = "\(cardWords.notObserved) — \(APIClient.failureReason(error))."
            return false
        }
    }

    /// The merge candidate whose card this conversation has delivered, or nil when it has none.
    ///
    /// The browser's `currentPromotionId`, which is what decides whether a `Review` door is drawn
    /// at all (`ExceptionCards.addressed`): reviewing means reading the merge card, so the door
    /// exists exactly where that card is on screen — and a card delivered for an older candidate,
    /// which the read has since superseded, is not this one.
    var mergeCardPromotionID: String? {
        decisionCards.compactMap { card in
            if case .promotionApproval(let promotionID) = card.kind { return promotionID }
            return nil
        }.first
    }

    /// Scroll to the merge card a `Review` press names. Nothing happens when that card is not on
    /// screen: the door is drawn only where it is, and a press that raced the read would otherwise
    /// scroll to a row nothing draws.
    func revealPromotionCard(_ promotionID: String) {
        guard let card = decisionCards.first(where: {
            if case .promotionApproval(let id) = $0.kind { return id == promotionID }
            return false
        }) else { return }
        requestScroll(to: card.id)
    }

    /// Scroll to an exception item's own card in this conversation, where the read still draws one —
    /// the delivery card's `Go to the item card ↑` (board card-ui-polish ②). False when the
    /// conversation holds no card for the item, which is what the delivery card then says.
    @discardableResult
    func revealOpenItemCard(_ itemID: String) -> Bool {
        guard let card = decisionCards.first(where: {
            switch $0.kind {
            case .escalatedItem(let id), .fusePause(let id): return id == itemID
            default: return false
            }
        }) else { return false }
        if !placedDecisionCards.contains(where: { $0.id == card.id }) && (canPageOlder || detached) {
            openRecord(TimelineMarker.id(kind: .openItem, refId: PublicID.toPublic(itemID)))
            return true
        }
        requestScroll(to: card.id)
        return true
    }

    /// Lift the pause (§6.3 F-T4, mock 6 ①) — the owner's alone, and the one press that starts a
    /// stopped conversation again. The episode the card was drawn from rides along, so a press
    /// made after the pause was lifted is refused by the door rather than resuming the next one.
    func resumeFuse(_ row: ProjectOpenItemRow) async -> FuseResumed? {
        guard let projectID, let episodeID = row.fuseEpisodeId else { return nil }
        do {
            let resumed = try await api.resumeProjectFuse(projectID: projectID, episodeID: episodeID)
            // Before the read that drops the item: the settled-items fold names how it ended.
            ownerItemReceipts[row.itemId] = cardWords.resumed
            await refreshRulerQuestions(force: true)
            return resumed
        } catch {
            statusMessage = "\(cardWords.notResumed) — \(APIClient.failureReason(error))."
            return nil
        }
    }

    /// M-T4: merge it. The candidate's own source SHA rides along, so a card rendered before a
    /// newer candidate superseded it is refused rather than merging whatever is on the branch now.
    ///
    /// The card is not dropped: the interesting outcomes are the door's refusals and the states
    /// that follow (it goes to CONFIRMED, then RECHECKING or MERGED), and the card is where a
    /// reader watches that happen.
    @discardableResult
    func confirmMergeToMain(_ view: ProjectPromotionView) async -> String? {
        guard let projectID else { return nil }
        var failure: String?
        do {
            promotion = try await api.confirmPromotion(projectID: projectID,
                                                       promotionID: view.promotionId,
                                                       sourceSha: view.sourceSha)
        } catch {
            failure = l10n.t(OrbitL10n.Projects.mergeNotConfirmedWhy, ["reason": .text(APIClient.failureReason(error))])
            statusMessage = failure
        }
        await refreshRulerQuestions(force: true)
        return failure
    }

    /// M-T10: call it back, while the landing job has not reached the push. The card stays: what
    /// the door answers is the state it left the candidate in, which is what the reader watches.
    @discardableResult
    func cancelMergeToMain(_ view: ProjectPromotionView) async -> String? {
        guard let projectID else { return nil }
        var failure: String?
        do {
            promotion = try await api.cancelPromotion(projectID: projectID,
                                                      promotionID: view.promotionId)
        } catch {
            failure = l10n.t(OrbitL10n.Projects.mergeNotCalledBackWhy, ["reason": .text(APIClient.failureReason(error))])
            statusMessage = failure
        }
        await refreshRulerQuestions(force: true)
        return failure
    }

    /// M-T5: not now. The branch is left exactly where it is, and the next landing offers it again.
    @discardableResult
    func declineMergeToMain(_ view: ProjectPromotionView) async -> String? {
        guard let projectID else { return nil }
        var failure: String?
        do {
            promotion = try await api.declinePromotion(projectID: projectID,
                                                       promotionID: view.promotionId)
            close(.promotionApproval(promotionID: view.promotionId))
        } catch {
            failure = l10n.t(OrbitL10n.Projects.mergeNotRecordedWhy, ["reason": .text(APIClient.failureReason(error))])
            statusMessage = failure
        }
        await refreshRulerQuestions(force: true)
        return failure
    }

    private func close(_ kind: DeliveredDecisionCard.Kind) {
        let id = DeliveredDecisionCard(kind: kind).id
        closedCards.insert(id)
        decisionCards.removeAll { $0.id == id }
    }

    /// Whether this window is the one that answered the card — the same "answered or set aside
    /// HERE" set the transcript reads (`closedCards`), read by the review sheet presenting the
    /// card: it leaves with its own press instead of drawing the card's answer back as somebody
    /// else's ("recorded somewhere else", "approved at another end").
    func answeredHere(_ card: DeliveredDecisionCard) -> Bool {
        closedCards.contains(card.id)
    }

    /// The card as it was answered here, when this window pressed it (`answeredDecisions`).
    func answeredDecision(_ card: DeliveredDecisionCard) -> AnsweredDecision? {
        answeredDecisions[card.id]
    }

    /// One decision card as this window answered it: what it showed at the press, and the press.
    enum AnsweredDecision {
        case evidence(EvidenceDecisionRow, at: Date)
        case criteria(PendingCriteriaDecisionRow, CriteriaDecisionAnswer, resultingSeal: String?, at: Date)
        case ownerConfirmed(OwnerConfirmationView?, OwnerConfirmationWaiting, at: Date)
        /// `started`: the press started the project as well — a project not yet handing work out is
        /// started by confirming what done means.
        case acceptance(StandardSetConfirmationStanding, criteria: [ProjectCriteriaDocument.Item],
                        started: Bool, at: Date)
        case criteriaChange(StandardSetConfirmationStanding, criteria: [ProjectCriteriaDocument.Item],
                            changes: String, at: Date)
        case started(StartedHere, at: Date)
    }

    /// What the start card was drawn from at the press — the request, the plan and the settings —
    /// all of which the read stops offering once the project has started.
    struct StartedHere {
        let projectTitle: String
        let askedAt: String?
        let request: ProjectStartRequest
        let criteria: [ProjectCriteriaDocument.Item]
        let plan: StartPlanView
        let branches: ProjectBranchCandidates?
        let lastMainBranch: ProjectLastMainBranch?
        let draft: StartSettingsDraft
        let graph: ProjectDependencyGraph?
    }

    /// What a decision leaves behind, in the flow, where it happened — the same place web's
    /// `DecisionLog` line goes. "Now it is true" is a fact about the project; "this is what
    /// happened" is an event in this conversation.
    private func appendDecisionLine(_ line: String) {
        let card = LocalStatusCard(rows: [ComposerStatusRow(label: "Decision", value: line)],
                                   afterItemID: state.items.last?.id)
        localStatusCards = Array((localStatusCards + [card]).suffix(5))
    }

    /// Somebody else was put in charge of this conversation's work: who its cards answer to is read again.
    func rereadCards() async {
        await refreshApprovals()
        await refreshScheduleCards(force: true)
    }

    /// Fetch durable pending approvals (the REST source of truth) and reconcile them into the
    /// reducer. This both *surfaces* a prompt that predates the stream (or whose seq-0 nudge landed
    /// during a reconnect gap — those nudges aren't replayed) and *clears* a card resolved elsewhere
    /// (e.g. answered on the web client) while this socket was suspended, whose `approval_resolved`
    /// we likewise never received. The `knownBefore` snapshot is captured before the await so a live
    /// nudge that folds in during the fetch isn't mistaken for a stale card and dropped.
    private func refreshApprovals() async {
        if owedWhileHidden("approvals", { await $0.refreshApprovals() }) { return }
        let knownBefore = Set(reducer.state.pendingApprovals.map(\.id))
        guard let infos = try? await api.approvals(sessionID: sessionID) else { return }
        reducer.reconcileApprovals(infos.map {
            PendingApproval(id: $0.id, kind: Approvals.kind(toolName: $0.toolName),
                            toolName: $0.toolName, input: $0.input,
                            translation: ApprovalTranslation.parse($0.translation),
                            toolUseId: $0.toolUseId, subagentRunId: $0.subagentRunId, decider: $0.decider)
        }, knownBefore: knownBefore)
        publishStateNow()
    }

    /// Fetch and reconcile the server's user turns no transcript event draws yet — the accepted head
    /// and the queue behind it. The generation fence makes a burst of add/withdraw nudges monotonic:
    /// an older, slower response cannot repaint a turn a newer response already observed as
    /// cancelled or leased. `knownBefore` deliberately contains only turn ids learned from the
    /// server, the accepted head's among them, so a head the listing no longer names goes too; an
    /// untagged local POST still in flight survives a snapshot that raced just ahead of its commit.
    private var queuedTurnsFetchGeneration = 0
    private func refreshQueuedTurns() async {
        if owedWhileHidden("queued-turns", { await $0.refreshQueuedTurns() }) { return }
        queuedTurnsFetchGeneration &+= 1
        let generation = queuedTurnsFetchGeneration
        let knownBefore = reducer.state.listedTurnIDs
        guard let turns = try? await api.queuedTurns(sessionID: sessionID),
              generation == queuedTurnsFetchGeneration else { return }
        reducer.reconcileQueuedTurns(turns, knownBefore: knownBefore)
        publishStateNow()
    }

    /// Wall-clock time of the last successful `/background` fetch, for the reconnect throttle below.
    private var lastBackgroundFetch: Date?

    /// Fetch the session's authoritative background-shell list (GET /sessions/:id/background) and seed
    /// it into the reducer. This surfaces every shell the session launched — including older ones whose
    /// launch has scrolled out of (or never entered) the loaded event window — and recovers the output
    /// of agent shells whose live `background_output` tail is broadcast-only and so never persisted.
    /// `seedBackground` merges live-preservingly, so this is safe to call on open and on every reconnect.
    ///
    /// `/background` scans the session's whole tool-event history (no seq bound), so on a long
    /// web-accumulated session it's the priciest per-open query — and `run()` re-kicks it on EVERY
    /// reconnect, including the frequent clean-end-of-turn ones. So throttle to at most once per 30s: a
    /// real suspension gap (the only reconnect that can change the shell set unobserved) is virtually
    /// always longer than that, while an end-of-turn reconnect is seconds. `force` bypasses the throttle
    /// for a cold-open seed (nothing cached yet). Failures don't stamp the clock, so they re-fetch freely.
    private func refreshBackground(force: Bool = false) async {
        if owedWhileHidden("background", { await $0.refreshBackground(force: force) }) { return }
        let now = Date()
        if !force, let last = lastBackgroundFetch, now.timeIntervalSince(last) < 30 { return }
        guard let dtos = try? await api.backgroundShells(sessionID: sessionID) else { return }
        lastBackgroundFetch = now
        reducer.seedBackground(dtos.map { $0.asBackgroundProc() }, progress: dtos.compactMap(\.taskProgress))
        publishStateNow()
    }

}

/// Downsample an image to a small PNG for the composer's thumbnail chip. Done once at attach time
/// so SwiftUI isn't decoding the full-resolution source on every body pass — a multi-MB screenshot
/// re-decoded per keystroke would jank typing. Best-effort: nil falls back to a name + size chip.
func composerThumbnail(from data: Data, maxDimension: CGFloat = 96) -> Data? {
    guard let source = PlatformImage(data: data) else { return nil }
    let size = source.size
    guard size.width > 0, size.height > 0 else { return nil }
    let scale = min(1, maxDimension / max(size.width, size.height))
    let target = CGSize(width: max(1, size.width * scale), height: max(1, size.height * scale))
    #if os(macOS)
    let thumb = NSImage(size: target)
    thumb.lockFocus()
    source.draw(in: NSRect(origin: .zero, size: target),
                from: NSRect(origin: .zero, size: size), operation: .copy, fraction: 1)
    thumb.unlockFocus()
    guard let tiff = thumb.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) else { return nil }
    return rep.representation(using: .png, properties: [:])
    #elseif os(iOS)
    let renderer = UIGraphicsImageRenderer(size: target)
    return renderer.pngData { _ in source.draw(in: CGRect(origin: .zero, size: target)) }
    #endif
}

/// Writes a staged video's bytes to a temporary file, named with the extension its type names because
/// AVFoundation tells a container by it, for its thumbnail to read the first frame from and to play.
/// Off the main actor: a video can be tens of MB.
func writeStagedVideo(_ data: Data, id: String, mimeType: String, filename: String) async -> URL? {
    let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("orbit-staged-video-\(id)")
        .appendingPathExtension(ChatAttachmentVideo.fileExtension(mime: mimeType, name: filename))
    return (try? data.write(to: url, options: .atomic)) != nil ? url : nil
}

/// The chip's own copy of a video Drive is uploading from a file it will remove: a hard link where it can
/// be (no bytes copied), a copy otherwise. Off the main actor: a copy can be hundreds of MB.
func copyStagedVideo(_ file: URL, id: String, mimeType: String, filename: String) async -> URL? {
    let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("orbit-staged-video-\(id)")
        .appendingPathExtension(ChatAttachmentVideo.fileExtension(mime: mimeType, name: filename))
    if (try? FileManager.default.linkItem(at: file, to: url)) != nil { return url }
    return (try? FileManager.default.copyItem(at: file, to: url)) != nil ? url : nil
}

/// A staged video's first frame as a small PNG for the composer chip. Best-effort: nil leaves the
/// name + size chip.
func composerVideoPoster(url: URL, maxDimension: CGFloat = 96) async -> Data? {
    let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: maxDimension, height: maxDimension)
    guard let frame = try? await generator.image(at: .zero).image else { return nil }
    #if os(macOS)
    return NSBitmapImageRep(cgImage: frame).representation(using: .png, properties: [:])
    #elseif os(iOS)
    return UIImage(cgImage: frame).pngData()
    #endif
}

/// What a wiki chat's panel hands the console whose composer it draws (board 43): the page and the selection its
/// attachment row shows, frozen as a message goes; what to do once the server took them; and, on a new chat's draft,
/// the create its first message goes through instead of a session's.
struct WikiChatComposing {
    let context: @MainActor () -> WikiChatContext?
    /// A Drive chat's folder and files (board drive-chat 02), beside the words; nil on the Wiki.
    var driveContext: @MainActor () -> DriveChatContext? = { nil }
    /// A Scheduled page chat's workspace filter and schedule chip (board scheduled-chat 01), beside the words.
    var scheduleContext: @MainActor () -> SchedulePageChatContext? = { nil }
    let accepted: @MainActor () -> Void
    /// True once the chat is made; false when it was refused, which the panel says.
    var create: (@MainActor (WikiChatLogic.FirstMessage) async -> Bool)?
}
