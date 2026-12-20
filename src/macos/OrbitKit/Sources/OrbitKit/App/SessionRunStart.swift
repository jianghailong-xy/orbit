import Foundation

/// The card a session page draws when no engine ever ran on the session — the native half of the
/// "this run never started" design (`docs/mocks/source-refused/01` and `02`).
///
/// A session whose run never began has an empty transcript, so every card the app already has is
/// unreachable: the transcript's repair cards are drawn from turns that arrived, and the status
/// glyph can only say `Starting` while the row still holds a claim. This is the one surface that
/// answers "why is nothing happening" for a run that produced nothing.
///
/// TWO TIERS, ONE CARD.
///
/// 1. **A refused SOURCE** (`sourceState == "REFUSED"`, §6.1 T4/T8). The run never reached a
///    checkout, the refusal is terminal and a refused session never re-resolves (SR34), so the
///    way on is a NEW run — hence "Start it again". The card carries the code, the ref it could
///    not resolve and the runner's own words, all of which the server already wrote down; the
///    next step is §10.1's `fixAction`, which travels WITH the code precisely so this client does
///    not re-derive it (SR49).
/// 2. **A machine-side reason** (`session.error`). Nothing about the work is wrong; the runner
///    could not start an engine on it. The conversation itself is resumable, so the way on is a
///    re-send — hence "Send it again".
///
/// WHY THE SENTENCES ARE WHERE THEY ARE. Every sentence this card shows already exists somewhere,
/// and this file reads it from there rather than saying it a second time:
///
/// - the engine repairs come from `EngineAuth` and `DshRuntime`, the two modules that hold the
///   words web's `Transcript.tsx` repair cards show (web is the source; the Swift modules mirror
///   it and their own tests compare them character for character);
/// - the claim's sentences are the server's `runner-api/runner-provider-support.ts` ones, which
///   are what the row's `error` actually says — the card quotes the version the server names
///   rather than carrying a number of its own that would go stale;
/// - `Disconnected — runner went offline` is `SessionStatusGlyph`'s (web's `WorkspaceView.tsx`);
/// - the one sentence that is new to Swift is a refusal's NEXT STEP, and it is not written here
///   either: it is the server's own `dispatchRefusalNextStep` (`tasks/task-dispatch-refusal.ts`),
///   the sentence the task's comment and the coordinator's message already give, ported so a phone
///   gives the same advice. `SessionRunStartCopyParityTests` reads that file back and compares.
///
/// NOT CLAIMED HERE, deliberately: an Antigravity or DeepSeek Harness engine that is missing or
/// refusing to start. Both already have a card of their own on this page —
/// `AntigravityRepairCardView` and `DshRepairCardView`, drawn above the composer — which carry
/// machinery this one does not (the sign-in relay, the install poll). One fact, one card: those
/// return nil here, and the reasons this card DOES claim are the ones nothing else draws.
public enum SessionRunStart {
    /// The card's title, both tiers, exactly as the design spells it.
    public static let title = "This run never started"

    /// What the session page draws. `why` and `body` are the two lines of prose; `lines` are the
    /// machine facts under them, drawn monospaced.
    public struct Card: Equatable, Sendable {
        public let why: String
        public let body: String
        public let lines: [String]
        /// The next step: what the design draws as buttons. The first is the primary press.
        public let actions: [Action]
        /// The run's own epitaph under the card.
        public let footer: String?
        /// A page the body cites, linked after it (the region check's Supported regions).
        public let link: Link?

        public init(why: String, body: String, lines: [String] = [], actions: [Action] = [],
                    footer: String? = nil, link: Link? = nil) {
            self.why = why
            self.body = body
            self.lines = lines
            self.actions = actions
            self.footer = footer
            self.link = link
        }
    }

    /// A link after the card's body: its words and where it goes.
    public struct Link: Equatable, Sendable {
        public let label: String
        public let url: String

        public init(label: String, url: String) {
            self.label = label
            self.url = url
        }
    }

    /// A press the card offers. The kind is what the view wires; the label is what it says.
    public struct Action: Equatable, Sendable {
        public enum Kind: String, Equatable, Sendable {
            /// A new run on the task (SR34's recovery) — the task tier.
            case startItAgain
            /// Re-send the last message: the conversation is resumable — the ordinary tier.
            case sendItAgain
            /// Open the runner this session is assigned to.
            case openRunner
            /// Hand the composer a reply about this run.
            case chatAboutThis
            /// The region check's three ways out (board 03): the same Claude Code on a credential
            /// Anthropic isn't behind, a workspace on another machine, and a check now.
            case otherProvider
            case moveSession
            case checkAgain
        }

        public let kind: Kind
        public let label: String

        public init(kind: Kind, label: String) {
            self.kind = kind
            self.label = label
        }

        /// The press that answers the card, rather than the one that only looks around.
        public var primary: Bool { kind == .startItAgain || kind == .sendItAgain || kind == .otherProvider }
    }

    /// §6.1's terminal state, as the DB spells it (`session_source_state_chk`).
    public static let refusedState = "REFUSED"

    /// §10.3 SR50's one project blocker kind, which every SOURCE refusal routes to — this one
    /// spells the session state, that one routes the project's page.
    public static let unresolvedBlockerKind = "SOURCE_UNRESOLVED"

    /// The card for a session whose engine never ran, or nil for a session this card has nothing
    /// to say about — one that never claimed a run, or one whose reason another card owns.
    /// `region` is where the session's machine's Claude connection last came out (`Runner.region`):
    /// the place a region refusal names, never read out of its sentence.
    public static func card(for session: Session, runnerName: String? = nil,
                            runnerVersion: String? = nil, region: RunnerRegionView? = nil,
                            now: Date = Date(), timeZone: TimeZone = .current) -> Card? {
        card(error: session.error, sourceState: session.sourceState,
             sourceRefusalCode: session.sourceRefusalCode,
             sourceRefusalDetail: session.sourceRefusalDetail,
             status: session.effectiveRunStatus, engineStartedAt: session.engineStartedAt,
             runnerName: runnerName, runnerVersion: runnerVersion, region: region,
             now: now, timeZone: timeZone)
    }

    /// The same card from the facts themselves, for a caller that holds them one by one rather
    /// than holding the whole row (the console adopts the fields it needs by name).
    public static func card(error: String?, sourceState: String?, sourceRefusalCode: String?,
                            sourceRefusalDetail: SourceRefusalDetail?, status: RunStatus,
                            engineStartedAt: String? = nil,
                            runnerName: String? = nil, runnerVersion: String? = nil,
                            region: RunnerRegionView? = nil,
                            now: Date = Date(), timeZone: TimeZone = .current) -> Card? {
        // A refusal is terminal (§6.1 T8) and says so from its own column, whatever the run's
        // status is — which is the whole point: the bug this card exists for is a refused session
        // sitting on its claim forever, reading `Starting`.
        if let refused = refusalCard(sourceState: sourceState, code: sourceRefusalCode,
                                     detail: sourceRefusalDetail, runnerName: runnerName) {
            return refused
        }
        guard machineReasonStands(status: status) else { return nil }
        return machineCard(error: error, runnerName: runnerName, runnerVersion: runnerVersion,
                           status: status, engineStartedAt: engineStartedAt, region: region,
                           now: now, timeZone: timeZone)
    }

    /// Whether a machine-side reason is still this session's news.
    ///
    /// A failed or queued run is where such a reason lives. A session that is running again has
    /// left it behind, and the row does not say so by itself: a claim keeps the previous run's
    /// `error` (the claim SQL clears it for two named sentences only), so the status is what says
    /// whether the reason still describes the state of things.
    public static func machineReasonStands(status: RunStatus) -> Bool {
        status == .failed || status == .pending
    }

    // MARK: - the refused SOURCE

    /// The refusal's card, from the row the server wrote: the code, the ref and the runner's own
    /// words. Nothing here is inferred from `error` — a refusal is a column, not a sentence.
    static func refusalCard(sourceState: String?, code: String?,
                            detail: SourceRefusalDetail?, runnerName: String? = nil) -> Card? {
        guard sourceState == refusedState else { return nil }
        let fixAction = detail?.fixAction
        let ref = detail?.ref

        // The design's words for the one code the incident that prompted this card actually had
        // (`BASE_REF_NOT_FOUND`, whose fixAction is FIX_REF): a project's integration line is
        // created by its first landing, so before that landing the ref does not exist.
        let prose = refusalProse(fixAction)
        var lines: [String] = []
        if let code { lines.append(code) }
        if let ref { lines.append(ref) }
        if let said = detail?.said { lines.append(said) }

        if fixAction == "CLONE_WORKSPACE_REPO" {
            return Card(why: "The work folder on \(machineName(runnerName)) is not a git checkout of the project’s repository.",
                        body: nextStep(fixAction: fixAction, ref: ref), lines: lines,
                        actions: [Action(kind: .chatAboutThis, label: chatAction)],
                        footer: "No engine ran — the task is still open.")
        }
        return Card(why: prose.why, body: prose.body, lines: lines,
                    actions: [Action(kind: .startItAgain, label: "Start it again"),
                              Action(kind: .chatAboutThis, label: chatAction)],
                    footer: "No engine ran — the task is still open.")
    }

    /// The two lines of prose, by §10.1's `fixAction` — the same key the next step is on, so the
    /// card cannot pair one action's explanation with another's advice.
    static func refusalProse(_ fixAction: String?) -> (why: String, body: String) {
        switch fixAction {
        case "FIX_REF":
            return ("Its baseline is a branch that doesn't exist yet",
                    "This project's integration line has not been created.")
        case "SYNC_INTEGRATION_LINE":
            return ("The line hasn't absorbed what the prerequisite landed",
                    "The commit this run needed has landed upstream, and this project's line has not caught up with it.")
        case "RESTORE_COMMIT":
            return ("This run's commit isn't in the runner's repository",
                    "The commit is pinned, so the machine that was going to start from it has to have it.")
        case "ENABLE_ISOLATION":
            return ("The runner couldn't make an isolated checkout",
                    "This run needed its own worktree on the pinned commit, and the workspace wouldn't give it one.")
        case "BIND_CODEBASE":
            return ("This project has no repository bound to it",
                    "A task that produces code starts from a commit, and nothing says which repository this project's code lives in.")
        case "FIX_WORKSPACE_REPO":
            return ("This workspace's checkout isn't this project's repository",
                    "The run starts from the project's repository, and the machine it was handed checks out a different one.")
        case "RETRY_OR_FIX_CREDENTIALS":
            return ("The runner couldn't reach the repository",
                    "Asking the authority for this ref failed — the network or the credentials.")
        case "CLONE_WORKSPACE_REPO":
            return ("The work folder is not a git checkout of the project’s repository.", nextStep(fixAction: fixAction, ref: nil))
        case "FIX_WORKSPACE_REMOTE":
            return ("This checkout has no matching git remote",
                    "The project reads from a git remote that is not configured in this machine's checkout.")
        case "FIX_CODEBASE_CONFIG":
            return ("This project's repository binding isn't usable",
                    "A ref name or a commit in it is written in a form the server won't resolve.")
        default:
            return ("This run's baseline couldn't be resolved",
                    "The start stopped before an engine was given anything to do, and starting it again alone would meet the same refusal.")
        }
    }

    /// §10.1's one sentence for the next step, in the server's own words.
    ///
    /// A port of `dispatchRefusalNextStep` (`src/apiserver/src/tasks/task-dispatch-refusal.ts`),
    /// which is what the task's comment and the coordinator's message say about the same refusal.
    /// Ported rather than restated: Swift cannot import the TypeScript, so
    /// `SessionRunStartCopyParityTests` reads that file and compares every sentence below.
    public static func nextStep(fixAction: String?, ref: String?) -> String {
        let again = "Until then, a new start meets the same refusal."
        let line = ref.map { "the integration line \(branchName($0))" } ?? "the line this run starts from"
        switch fixAction {
        case "SYNC_INTEGRATION_LINE":
            return "The dependency has landed — what is missing is its landed commit on \(line): the dependency's work "
                + "reached upstream, and this line has not taken in upstream yet. Bring this line up to date with "
                + "upstream first (the main sync at the next task landing does that; if it cannot wait, merge upstream "
                + "into this line from its tip and push it back, with no rebase and no force push), then start it. "
                + "Until then, a new start meets the same refusal: it begins from the same tip and asks for the same "
                + "commits."
        case "FIX_REF":
            return "The repository had no \(ref.map { "`\($0)`" } ?? "ref for this run to start from") when "
                + "it was resolved: it does not exist yet, it was deleted, or it does not match the name in the "
                + "project's binding. Create it first (this project's first landing on this line creates it), or "
                + "change the binding's integrationRef to the one that exists, then start it. " + again
        case "RESTORE_COMMIT":
            return "The repository of the runner that runs it does not have the pinned commit: fetch or restore it "
                + "into that repository, then start it. " + again
        case "ENABLE_ISOLATION":
            return "The runner could not create a separate worktree at the pinned commit: check that "
                + "this workspace's workDir is a git repository and that worktree isolation is not turned off, "
                + "and work through the `git worktree add` error in "
                + "the runner's own words above, then start it. " + again
        case "RETRY_OR_FIX_CREDENTIALS":
            return "The runner could not reach the repository or its credentials were refused. Check the network "
                + "connection and the runner's git credentials for this repository, then start it. " + again
        case "CLONE_WORKSPACE_REPO":
            return "Clone the project repository into the work folder, point the workspace at a clone, or remove the project’s codebase binding."
        case "FIX_WORKSPACE_REMOTE":
            return "The checkout on this machine does not have the git remote this project reads from. Add the "
                + "missing remote in that checkout, choose another machine, or mark the task as not needing code, then start it. " + again
        default:
            return "Check the refusal details above, fix the repository or workspace setup, then start it. " + again
        }
    }

    /// The branch a full ref names, the way the server spells it (`branchName`,
    /// `projects/project-criterion-landing.ts`): a ref outside `refs/heads/` comes back whole.
    static func branchName(_ ref: String) -> String {
        ref.hasPrefix("refs/heads/") ? String(ref.dropFirst("refs/heads/".count)) : ref
    }

    // MARK: - the machine side

    /// Every reason here is the runner's own sentence arriving as `session.error`, recognized
    /// rather than composed. The sentences themselves are read from `EngineAuth` / `DshRuntime`
    /// (the modules that mirror web's repair cards) and from the server's own claim errors
    /// (`runner-provider-support.ts`), so a row and this card cannot drift apart.
    static func machineCard(error rawError: String?, runnerName: String?,
                            runnerVersion: String?, status: RunStatus = .failed,
                            engineStartedAt: String? = nil,
                            region: RunnerRegionView? = nil,
                            now: Date = Date(), timeZone: TimeZone = .current) -> Card? {
        guard let error = rawError?.trimmingCharacters(in: .whitespacesAndNewlines),
              !error.isEmpty else { return nil }

        let machine = machineName(runnerName)

        // Before anything read by pattern: the region refusal is the only reason here with a code of
        // its own, and the machine's name in its sentence could hold any of the words the tests below
        // look for (web's `machineCause`).
        if ClaudeRegion.isRegionError(error) {
            return regionCard(error: error, machine: machine, status: status, region: region, now: now,
                              timeZone: timeZone)
        }

        // Also before the patterns, for the path it quotes (web's `PROJECT_CONFIG_REFUSED`). Orbit refused on
        // purpose, and the same message is refused the same way until the checkout or the mode changes, so
        // sending it again is not offered. A run whose engine spoke before the refusal did start, and a queued
        // row can still carry the last run's: neither is this card's, and the transcript has the refusal.
        if let named = projectConfigRefused(error) {
            // Not a refusal: a checkout the runner could not read ("cannot safely inspect …") is re-sent, on the
            // transcript's auto-retry card.
            if EngineErrors.isUsageLimitErrorText(error) || EngineErrors.isRetryableApiErrorText(error) { return nil }
            guard status == .failed, engineStartedAt == nil else { return nil }
            return Card(why: "Orbit refused to start Antigravity because of \(named)",
                        body: error,
                        actions: [Action(kind: .openRunner, label: "Open the runner")],
                        footer: waitingFoot)
        }

        // An Antigravity or DeepSeek Harness engine repair already has a card of its own on this
        // page. One fact, one card (see the type's note).
        if EngineAuth.antigravityRepair(error) != nil || DshRuntime.repair(error) != nil { return nil }

        if isRunnerOffline(error) {
            return Card(why: "The runner holding this session went offline",
                        body: "\(machine) stopped reporting while this run was starting. "
                            + "Nothing was produced, and nothing was sent anywhere.",
                        lines: [SessionStatusGlyph.offlineLabel],
                        actions: [Action(kind: .sendItAgain, label: "Send it again"),
                                  Action(kind: .chatAboutThis, label: chatAction)],
                        footer: "No engine ran — your message is still here.")
        }

        if isRuntimeNotInitialized(error) {
            return Card(why: "The engine died before it could read your message",
                        body: "\(machine) started the engine, and it stopped before reporting ready — nothing about your message caused it.",
                        lines: [error],
                        actions: [Action(kind: .sendItAgain, label: "Send it again"),
                                  Action(kind: .openRunner, label: "Open the runner")],
                        footer: endedFoot)
        }

        if let upgrade = runnerUpgrade(error) {
            return Card(why: EngineAuth.antigravityTitle(.updateRunner, runnerName: runnerName),
                        body: "\(machine) runs Orbit runner \(runnerVersion?.isEmpty == false ? runnerVersion! : "an unknown version")"
                            + "; \(upgrade.engine) needs \(upgrade.needs). "
                            + "The runner updates itself when no session is running on it, and this run starts then.",
                        actions: [Action(kind: .openRunner, label: "Open the runner")],
                        footer: "No engine ran — your message is still here.")
        }

        if let engine = notInstalled(error) {
            return Card(why: "\(engine) isn't installed on \(machine)",
                        body: installAdvice,
                        actions: [Action(kind: .openRunner, label: "Open the runner")],
                        footer: "No engine ran — your message is still here.")
        }

        return nil
    }

    /// The runner's refusal to start Antigravity on a checkout's own `.agents` configuration, and what it names:
    /// runner-go `inspectAntigravityProjectConfig`'s three sentences, read as the web card reads them.
    static let projectConfigSentences = [
        #"^Antigravity didn't start\. (.+) defines .+ that run outside this session's permission checks\."#,
        #"^cannot safely inspect (the checkout's \.agents configuration): "#,
        #"^cannot safely inspect (.+[\\/]\.agents[\\/](?:hooks\.json|mcp_config\.json|plugins\.json|plugins)): "#,
    ]

    /// What an Antigravity `.agents` refusal names — the file, or the configuration as a whole — or nil for any
    /// other error.
    static func projectConfigRefused(_ error: String) -> String? {
        for sentence in projectConfigSentences {
            if let regex = try? NSRegularExpression(pattern: sentence),
               let match = regex.firstMatch(in: error, range: NSRange(error.startIndex..., in: error)),
               let named = Range(match.range(at: 1), in: error) {
                return String(error[named])
            }
        }
        return nil
    }

    // MARK: - the Claude region

    /// The web card's two feet, word for word (`RunNeverStartedCard.tsx`'s `waitingFoot` and
    /// `endedFoot`): the region card's, whose message still waits — or, from a control plane that
    /// predates the hold, whose run it failed.
    static let waitingFoot = "No engine ran · your message is still here"
    static let endedFoot = "Ended · no engine ran · 0 turns"

    /// An Anthropic-bound Claude turn this machine's runner refused because its connection to
    /// Anthropic is in a region Anthropic doesn't offer Claude in (docs/claude-region-check-contract.md
    /// §9–§11): the control plane holds the session in the queue, with the refusal in its error. The
    /// web's `regionUnsupported`, board 03's card.
    ///
    /// The code says which reason this is; the place comes from `region`, never from the sentence. Its
    /// ways out are the board's three: another provider for the same Claude Code, another machine, or a
    /// check now. A runner whose region no longer reads blocked — a check passed, the hold is about to
    /// release — keeps the server's own words, without the code, rather than a place it no longer
    /// reports. A turn stopped by a confirmed flip ran: on a control plane that predates the hold it is
    /// a failed run whose engine spoke, and its sentence stands in the transcript instead (web parity).
    static func regionCard(error: String, machine: String, status: RunStatus, region: RunnerRegionView?,
                           now: Date, timeZone: TimeZone) -> Card? {
        if status == .failed && ClaudeRegion.isStoppedSentence(error) { return nil }
        var lines: [String] = []
        let body: String
        if let region, region.blocked, let name = region.name, !name.isEmpty {
            // Ukraine's excluded regions carry their own code (UA-43): the country alone is a listed one.
            lines.append(ClaudeRegionCopy.claudeRegionSubject(code: region.regionCode ?? region.country))
            if let checked = region.checkedAt,
               let when = ProviderPools.formatResetTime(checked, now: now, timeZone: timeZone) {
                lines.append(ClaudeRegionCopy.claudeRegionChecked(when: when, region: name,
                                                                  viaProxy: region.viaProxy == true))
            }
            body = ClaudeRegionCopy.claudeRegionConnectionIsIn(machine: machine, region: name)
        } else {
            lines.append(ClaudeRegionCopy.claudeRegionSubject(code: nil))
            let colon = error.firstIndex(of: ":").map { error.index(after: $0) } ?? error.startIndex
            body = error[colon...].trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return Card(why: ClaudeRegionCopy.claudeRegionCantUseAnthropicOn(machine: machine),
                    body: body, lines: lines,
                    actions: [Action(kind: .otherProvider, label: ClaudeRegionCopy.CLAUDE_REGION_USE_ANOTHER_PROVIDER),
                              Action(kind: .moveSession, label: ClaudeRegionCopy.CLAUDE_REGION_MOVE_TO_ANOTHER_MACHINE),
                              Action(kind: .checkAgain, label: ClaudeRegionCopy.CLAUDE_REGION_CHECK_AGAIN)],
                    // Held, the message is still queued; a control plane that predates the hold failed the run.
                    footer: status == .failed ? endedFoot : waitingFoot,
                    link: Link(label: ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS,
                               url: ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS_URL))
    }

    /// The word web and this client both use for a run the reaper ended because the machine
    /// stopped reporting (`SessionStatusGlyph`, `WorkspaceView.tsx`). A reaped run's `error` is
    /// the server's bare `runner offline`.
    static func isRunnerOffline(_ error: String) -> Bool {
        error.lowercased().contains("offline")
    }

    /// Reaper startup watchdog (`<engine> runtime not initialized`, e.g. `antigravity runtime not initialized`):
    /// the engine process never reported its initial conversation id within the startup budget (web's `ENGINE_DIED`).
    static func isRuntimeNotInitialized(_ error: String) -> Bool {
        error.lowercased().hasSuffix(" runtime not initialized")
    }

    /// The same advice every not-installed card in the app gives, character for character
    /// (`EngineAuth.antigravityBody(.notInstalled)`, `DshRuntime.Repair.notInstalled.detail`).
    static let installAdvice = "Install it from the Machines & models page, then send your message again."

    /// The engine a not-installed failure names, when that is what the runner said. The runner's
    /// sentence is `<name> isn't installed on this runner and installing it failed (…)`, and the
    /// name in it is the CLI's own — taken from the sentence rather than from a second list here.
    static func notInstalled(_ error: String) -> String? {
        guard let range = error.range(of: " isn't installed on this runner") else { return nil }
        let name = String(error[error.startIndex..<range.lowerBound])
        return name.isEmpty ? nil : name
    }

    /// The engine and the release it wants, out of the server's claim sentences
    /// (`runner-provider-support.ts`): `OpenCode requires Orbit runner 0.1.82 or newer; update this
    /// runner first`, and Antigravity's and Harness's unversioned twins. Reading the number out of
    /// the sentence keeps the card from carrying a version of its own that would go stale.
    static func runnerUpgrade(_ error: String) -> (engine: String, needs: String)? {
        let suffix = "; update this runner first"
        guard error.hasSuffix(suffix),
              let marker = error.range(of: " requires ") else { return nil }
        let engine = String(error[error.startIndex..<marker.lowerBound])
        guard !engine.isEmpty else { return nil }
        let requirement = String(error[marker.upperBound..<error.index(error.endIndex, offsetBy: -suffix.count)])
        if let version = requirement.range(of: "Orbit runner "), requirement.hasSuffix(" or newer") {
            let number = String(requirement[version.upperBound..<requirement.index(requirement.endIndex, offsetBy: -" or newer".count)])
            return (engine, "\(number) or newer")
        }
        return (engine, "a newer release")
    }

    /// What the view prints for a session's machine, in the words the rest of the app uses
    /// (`EngineAuth`'s own fallback).
    static func machineName(_ name: String?) -> String {
        name?.isEmpty == false ? name! : "this runner"
    }

    /// `Approvals.chatAction` — the same press, with the same word, as every other card that hands
    /// a reply to the composer.
    public static let chatAction = Approvals.chatAction
}
