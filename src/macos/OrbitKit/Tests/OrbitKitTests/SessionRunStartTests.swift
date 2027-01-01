import XCTest
@testable import OrbitKit

/// The card a session page draws when no engine ever ran: the refused SOURCE (task tier) and the
/// machine-side reasons (ordinary tier). Both tiers are asserted on the words the page prints —
/// title, why, body, the machine lines and the presses — because that is the whole of what the
/// card is: OrbitKit holds no view, and the view prints exactly this.
final class SessionRunStartTests: XCTestCase {

    private func session(_ status: RunStatus = .failed, taskId: String? = nil,
                         error: String? = nil, engineStartedAt: String? = nil, sourceState: String? = nil,
                         sourceRefusalCode: String? = nil,
                         sourceRefusalDetail: SourceRefusalDetail? = nil) -> Session {
        Session(id: "s", title: "t", status: status, agentId: nil, assignedRunnerId: nil,
                pendingApprovals: nil, taskId: taskId, branch: nil, updatedAt: nil,
                error: error, sourceState: sourceState, sourceRefusalCode: sourceRefusalCode,
                sourceRefusalDetail: sourceRefusalDetail, engineStartedAt: engineStartedAt)
    }

    // MARK: - the refused SOURCE (task tier)

    /// The incident this card exists for: a downstream task's baseline was the project's
    /// integration line, that line had never been created, and the runner's `git fetch` said so
    /// while the session sat on its claim showing `Starting`.
    private func refusedBaselineSession() -> Session {
        session(.failed, taskId: "task-1", sourceState: "REFUSED",
                sourceRefusalCode: "BASE_REF_NOT_FOUND",
                sourceRefusalDetail: SourceRefusalDetail(
                    fixAction: "FIX_REF",
                    ref: "refs/heads/project/34bZ3i4AvgJaaow5E9tH",
                    stderr: "git: fatal: couldn't find remote ref refs/heads/project/34bZ3i4AvgJaaow5E9tH"))
    }

    func testNonGitFolderNamesMachineAndFix() throws {
        let refused = session(sourceState: "REFUSED", sourceRefusalCode: "SOURCE_WORK_DIR_NOT_GIT",
                              sourceRefusalDetail: SourceRefusalDetail(fixAction: "CLONE_WORKSPACE_REPO",
                                  reason: "The work folder /repo is not a git checkout."))
        let card = try XCTUnwrap(SessionRunStart.card(for: refused, runnerName: "Machine A"))
        let copy = ([card.why, card.body] + card.lines + card.actions.map(\.label)).joined(separator: " ")
        for part in ["/repo", "Machine A", "Clone the project repository", "remove the project’s codebase binding"] {
            XCTAssertTrue(copy.contains(part))
        }
        XCTAssertFalse(copy.contains("CLONE_WORKSPACE_REPO"))
        XCTAssertFalse(copy.lowercased().contains("credential"))
        XCTAssertFalse(copy.lowercased().contains("again"))
    }

    func testARefusedRunDrawsTheNeverStartedCard() throws {
        let card = try XCTUnwrap(SessionRunStart.card(for: refusedBaselineSession()))
        XCTAssertEqual(SessionRunStart.title(), "This run never started")
        XCTAssertEqual(card.why, "Its baseline is a branch that doesn't exist yet")
        XCTAssertEqual(card.body, "This project's integration line has not been created.")

        let zh = OrbitL10n(.zhHans)
        let read = try XCTUnwrap(SessionRunStart.card(for: refusedBaselineSession(), l10n: zh))
        XCTAssertNotEqual(SessionRunStart.title(zh), SessionRunStart.title())
        XCTAssertEqual(read.why, "它的基线分支尚不存在")
        XCTAssertEqual(read.body, "此项目的集成线尚未创建。")
        XCTAssertEqual(read.lines.first, "BASE_REF_NOT_FOUND", "the refusal's own code is never translated")
    }

    /// What the card was asked to carry beyond its prose: the refusal's own code, the ref it could
    /// not resolve, and the runner's words — then the step that follows from the server's action.
    func testTheCardCarriesTheCodeTheRefAndTheRunnersWords() throws {
        let card = try XCTUnwrap(SessionRunStart.card(for: refusedBaselineSession()))
        XCTAssertEqual(card.lines, [
            "BASE_REF_NOT_FOUND",
            "refs/heads/project/34bZ3i4AvgJaaow5E9tH",
            "git: fatal: couldn't find remote ref refs/heads/project/34bZ3i4AvgJaaow5E9tH",
        ])
        let step = card.actions.map(\.label)
        XCTAssertEqual(step, ["Start it again", "Chat about this"])
        XCTAssertEqual(card.actions.first?.kind, .startItAgain)
        XCTAssertTrue(card.actions.first?.primary == true)
        XCTAssertFalse(card.actions.last?.primary == true)
        XCTAssertEqual(card.footer, "No engine ran — the task is still open.")
    }

    /// §10.1's action is the server's, and the advice is the server's own sentence for it: the one
    /// the task's comment and the coordinator's message already give.
    func testTheNextStepIsTheServersSentenceForThatAction() {
        let step = SessionRunStart.nextStep(fixAction: "FIX_REF",
                                            ref: "refs/heads/project/34bZ3i4AvgJaaow5E9tH")
        XCTAssertTrue(step.hasPrefix("The repository had no `refs/heads/project/34bZ3i4AvgJaaow5E9tH` when it was resolved:"))
        XCTAssertTrue(step.hasSuffix("Until then, a new start meets the same refusal."))
    }

    /// The ref is quoted the way a branch is spelled, and a refusal about no ref says so instead of
    /// leaving a hole where one would be.
    func testTheNextStepNamesTheLineWhenThereIsOne() {
        XCTAssertTrue(SessionRunStart.nextStep(fixAction: "SYNC_INTEGRATION_LINE", ref: "refs/heads/project/x")
            .contains("what is missing is its landed commit on the integration line project/x:"))
        XCTAssertTrue(SessionRunStart.nextStep(fixAction: "SYNC_INTEGRATION_LINE", ref: nil)
            .contains("what is missing is its landed commit on the line this run starts from:"))
        XCTAssertTrue(SessionRunStart.nextStep(fixAction: "FIX_REF", ref: nil)
            .contains("The repository had no ref for this run to start from when it was resolved:"))
        XCTAssertEqual(SessionRunStart.nextStep(fixAction: "SOMETHING_NEW", ref: nil),
                       "Check the refusal details above, fix the repository or workspace setup, then start it. Until then, a new start meets the same refusal.")
    }

    /// The prose and the step are keyed on the same field, so a card cannot pair one action's
    /// explanation with another's advice.
    func testTheProseFollowsTheActionTheServerSent() throws {
        let sync = session(.failed, sourceState: "REFUSED", sourceRefusalCode: "DEPENDENCY_BASE_NOT_LANDED",
                           sourceRefusalDetail: SourceRefusalDetail(fixAction: "SYNC_INTEGRATION_LINE",
                                                                    ref: "refs/heads/project/x"))
        let card = try XCTUnwrap(SessionRunStart.card(for: sync))
        XCTAssertEqual(card.why, "The line hasn't absorbed what the prerequisite landed")
        XCTAssertTrue(card.footer?.isEmpty == false)
        // An action this client has never heard of still draws the card, in the server's words.
        let unknown = session(.failed, sourceState: "REFUSED", sourceRefusalCode: "BASE_SHA_UNAVAILABLE",
                              sourceRefusalDetail: SourceRefusalDetail(fixAction: "INVENTED_LATER"))
        let fallback = try XCTUnwrap(SessionRunStart.card(for: unknown))
        XCTAssertEqual(fallback.why, "This run's baseline couldn't be resolved")
        XCTAssertEqual(fallback.lines, ["BASE_SHA_UNAVAILABLE"])
    }

    /// A state is not a sentence: a refusal with nothing written down still gets its card, because
    /// the state alone is the fact.
    func testARefusalWithNoDetailStillDraws() throws {
        let card = try XCTUnwrap(SessionRunStart.card(for: session(.failed, sourceState: "REFUSED")))
        XCTAssertEqual(card.why, "This run's baseline couldn't be resolved")
        XCTAssertEqual(card.lines, [])
    }

    /// `UNBOUND`, `SELECTED` and `PINNED` are not refusals, and no other session has this card.
    func testOnlyARefusedSessionGetsTheRefusalCard() {
        for state in ["UNBOUND", "SELECTED", "PINNED", nil] {
            XCTAssertNil(SessionRunStart.card(for: session(.running, sourceState: state)))
        }
    }

    // MARK: - the ordinary tier

    /// The reaper's own sentence: the server writes a bare `runner offline`, and both clients read
    /// it into the same word (`SessionStatusGlyph`, web's `WorkspaceView`).
    func testARunnerThatWentOfflineSaysSoAndOffersAResend() throws {
        let card = try XCTUnwrap(SessionRunStart.card(
            for: session(.failed, error: "runner offline"), runnerName: "longdeMac-mini.local"))
        XCTAssertEqual(card.why, "The runner holding this session went offline")
        XCTAssertEqual(card.body, "longdeMac-mini.local stopped reporting while this run was starting. "
            + "Nothing was produced, and nothing was sent anywhere.")
        XCTAssertEqual(card.lines, ["Disconnected — runner went offline"])
        XCTAssertEqual(card.actions.map(\.kind), [.sendItAgain, .chatAboutThis])
        XCTAssertEqual(card.actions.first?.label, "Send it again")
    }

    func testARuntimeThatNeverInitializedOffersAResend() throws {
        let card = try XCTUnwrap(SessionRunStart.card(
            for: session(.failed, error: "antigravity runtime not initialized"), runnerName: "Orbit Cloud"))
        XCTAssertEqual(card.why, "The engine died before it could read your message")
        XCTAssertEqual(card.lines, ["antigravity runtime not initialized"])
        XCTAssertEqual(card.actions.map(\.kind), [.sendItAgain, .openRunner])
        XCTAssertEqual(card.actions.first?.label, "Send it again")
    }

    /// An engine too old for the run: the why is the app's existing word for it, and the body names
    /// the release the SERVER's sentence names rather than a number of this file's own.
    func testAnEngineThatNeedsANewerRunnerWaitsForTheRunnersOwnUpdate() throws {
        let card = try XCTUnwrap(SessionRunStart.card(
            for: session(.failed, error: "OpenCode requires Orbit runner 0.1.82 or newer; update this runner first"),
            runnerName: "longdeMac-mini.local", runnerVersion: "0.1.120"))
        XCTAssertEqual(card.why, "Waiting for a newer runner")
        XCTAssertEqual(card.body, "longdeMac-mini.local runs Orbit runner 0.1.120; OpenCode needs 0.1.82 or newer. "
            + "The runner updates itself when no session is running on it, and this run starts then.")
        XCTAssertEqual(card.actions.map(\.kind), [.openRunner])
        XCTAssertFalse(card.actions[0].primary)
    }

    /// The unversioned twins of that sentence (Antigravity's, Harness's) still draw, and a runner
    /// whose version the client does not know does not invent one.
    func testAnUnversionedUpgradeSentenceDrawsWithoutInventingAVersion() throws {
        let card = try XCTUnwrap(SessionRunStart.card(
            for: session(.failed, error: "Gemini requires a newer Orbit runner; update this runner first"),
            runnerName: nil, runnerVersion: nil))
        XCTAssertEqual(card.body, "this runner runs Orbit runner an unknown version; Gemini needs a newer release. "
            + "The runner updates itself when no session is running on it, and this run starts then.")
    }

    /// A CLI the machine does not have: the engine's name is the runner's own word for it, taken
    /// out of its sentence, and the advice is the app's existing one for this failure.
    func testAnEngineThatIsNotInstalledNamesTheEngineAndTheMachine() throws {
        let runner = "OpenCode isn't installed on this runner and installing it failed (exit 1) "
            + "— run `orbit doctor` on that machine. Tried:  npm i -g opencode"
        let card = try XCTUnwrap(SessionRunStart.card(for: session(.failed, error: runner),
                                                      runnerName: "longdeMac-mini.local"))
        XCTAssertEqual(card.why, "OpenCode isn't installed on longdeMac-mini.local")
        XCTAssertEqual(card.body, "Install it from the Machines & models page, then send your message again.")
        XCTAssertEqual(card.body, OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptInstallFromMachines))
        XCTAssertEqual(card.actions.map(\.kind), [.openRunner])
    }

    /// Orbit's refusal to start Antigravity on a checkout's own `.agents` configuration, in the runner's
    /// sentence: the card says who refused and which file, and does not offer to send the message again.
    func testAnAntigravityProjectConfigRefusalNamesTheFileAndOffersNoResend() throws {
        for (path, noun, removal) in [
            ("/srv/repo/.agents/mcp_config.json", "MCP servers", "the file"),
            ("/srv/repo/.agents/hooks.json", "hooks", "the file"),
            ("/srv/repo/.agents/plugins", "plugins", "the directory"),
            // Words other reasons are read by, in the path.
            ("/srv/offline/.agents/mcp_config.json", "MCP servers", "the file"),
        ] {
            let error = try runnerSays("Antigravity didn't start. ", path, noun, removal)
            let card = try XCTUnwrap(SessionRunStart.card(for: session(.failed, error: error)))
            XCTAssertEqual(card.cause, .projectConfigRefused)
            XCTAssertEqual(card.why, "Orbit refused to start Antigravity because of \(path)")
            XCTAssertEqual(card.body, error)
            XCTAssertEqual(card.actions.map(\.kind), [.openRunner])
            XCTAssertEqual(card.footer, "No engine ran · your message is still here")
        }
        // The web card reads the same catalog key.
        XCTAssertTrue(try source("src/web/src/components/RunNeverStartedCard.tsx")
            .contains("t('projects.runnerNeverProjectConfig', { name: named })"))
    }

    /// A checkout the runner could not read is the transcript's auto-retry card's; one it read and refused is this card's.
    func testAConfigurationTheRunnerCouldNotReadIsLeftToTheAutoRetryCard() throws {
        for error in [
            try runnerSays("cannot safely inspect the checkout's .agents configuration: ", "input/output error"),
            try runnerSays("cannot safely inspect %s: ", "/srv/repo/.agents/hooks.json", "input/output error"),
            // Words other reasons are read by, in the path.
            try runnerSays("cannot safely inspect %s: ", "/srv/offline/.agents/plugins", "input/output error"),
        ] {
            XCTAssertTrue(EngineErrors.isRetryableApiErrorText(error))
            XCTAssertNil(SessionRunStart.card(for: session(.failed, error: error)))
        }
        let refused = try runnerSays("Antigravity didn't start. ", "/srv/repo/.agents/hooks.json", "hooks", "the file")
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText(refused))
        XCTAssertNotNil(SessionRunStart.card(for: session(.failed, error: refused)))
    }

    /// A run whose engine spoke before the refusal did start, a queued row can carry the last run's, and an
    /// Antigravity that really failed to start was not refused: that is the engine-died card's (web parity).
    func testOnlyARunTheRefusalKeptFromStartingDrawsIt() throws {
        let error = try runnerSays("Antigravity didn't start. ", "/srv/repo/.agents/mcp_config.json", "MCP servers", "the file")
        XCTAssertNil(SessionRunStart.card(for: session(.failed, error: error, engineStartedAt: "2026-12-18T10:00:00.000Z")))
        XCTAssertNil(SessionRunStart.card(for: session(.pending, error: error)))
        let died = try XCTUnwrap(SessionRunStart.card(for: session(.failed, error: "failed to start Antigravity: exit status 1")))
        XCTAssertEqual(died.cause, .engineDied)
        XCTAssertEqual(died.actions.map(\.kind), [.sendItAgain, .openRunner])
    }

    /// The runner's sentence out of its source, with its holes filled, so a rewording there fails here.
    private func runnerSays(_ start: String, _ values: String...) throws -> String {
        let go = try source("src/runner-go/antigravity_home.go")
        let from = try XCTUnwrap(go.range(of: "fmt.Errorf(\"" + start), "antigravity_home.go no longer says \(start)")
        let rest = go[go.index(from.lowerBound, offsetBy: "fmt.Errorf(\"".count)...]
        var said = String(rest.prefix { $0 != "\"" })
        for value in values {
            let hole = try XCTUnwrap(said.range(of: "%[sw]", options: .regularExpression))
            said.replaceSubrange(hole, with: value)
        }
        return said
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { dir.deleteLastPathComponent() }
        return try String(contentsOf: dir.appendingPathComponent(relative), encoding: .utf8)
    }

    /// An Antigravity or DeepSeek Harness repair is drawn by its own card on this page, with
    /// machinery this one does not carry — so this card says nothing about it.
    func testTheTwoEnginesThatAlreadyHaveACardKeepIt() {
        XCTAssertNotNil(EngineAuth.antigravityRepair("Antigravity CLI isn't installed on workstation"))
        XCTAssertNil(SessionRunStart.card(for: session(.pending, error: "Antigravity CLI isn't installed on workstation")))
        XCTAssertNotNil(DshRuntime.repair("DSH_NOT_INSTALLED: DeepSeek Harness is not installed on this runner"))
        XCTAssertNil(SessionRunStart.card(for: session(.pending,
                                                       error: "DSH_NOT_INSTALLED: DeepSeek Harness is not installed on this runner")))
    }

    /// Nothing to say: no error on a running/pending session, or a FAILED session that already ran a turn.
    func testASessionWithNoRecognizableReasonDrawsNothing() {
        XCTAssertNil(SessionRunStart.card(for: session(.running)))
        XCTAssertNil(SessionRunStart.card(for: session(.pending, error: "  ")))
        XCTAssertNil(SessionRunStart.card(for: session(.running, error: "rate limit exceeded")))
        XCTAssertNil(SessionRunStart.card(error: "unexpected failure", sourceState: nil,
                                          sourceRefusalCode: nil, sourceRefusalDetail: nil,
                                          status: .failed, numTurns: 1))
    }

    func testCheckoutTimeSourceRefusalsMatchPinnedAndSelectedOnly() throws {
        for state in ["PINNED", "SELECTED"] {
            let card = try XCTUnwrap(SessionRunStart.card(
                error: "BASE_REF_NOT_FOUND: fatal: couldn't find remote ref refs/heads/project/x",
                sourceState: state, sourceRefusalCode: nil, sourceRefusalDetail: nil,
                status: .failed, sourceRef: "refs/heads/project/x", taskId: "task-1"))
            XCTAssertEqual(card.cause, .sourceRefused)
            XCTAssertEqual(card.lines, [
                "BASE_REF_NOT_FOUND",
                "refs/heads/project/x",
                "fatal: couldn't find remote ref refs/heads/project/x",
            ])
            XCTAssertEqual(card.actions.first?.kind, .startItAgain)
        }
        // Ordinary sessions without a task get Send it again.
        let ordinary = try XCTUnwrap(SessionRunStart.card(
            error: "BASE_REPO_MISMATCH: origin does not match",
            sourceState: "PINNED", sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, taskId: nil))
        XCTAssertEqual(ordinary.cause, .sourceRefused)
        XCTAssertEqual(ordinary.actions.first?.kind, .sendItAgain)
        XCTAssertEqual(ordinary.footer, OrbitL10n(.en).t(SessionRunStart.endedFoot))

        // UNBOUND is the legacy gate: an error that looks like a code is NOT treated as a SOURCE refusal.
        let unbound = try XCTUnwrap(SessionRunStart.card(
            error: "BASE_REF_NOT_FOUND: not a source refusal",
            sourceState: "UNBOUND", sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, numTurns: 0))
        XCTAssertEqual(unbound.cause, .engineDied)
    }

    func testWorkspaceCloneFailedAndQueuedHoldSuppression() throws {
        let card = try XCTUnwrap(SessionRunStart.card(
            error: nil, sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .pending, runnerName: "mini", queuedReason: QueuedClone.failed,
            clone: SessionRunStart.CloneInfo(repository: "acme/widgets", error: "fatal: repository not found")))
        XCTAssertEqual(card.cause, .workspaceCloneFailed)
        XCTAssertEqual(card.why, "mini couldn’t clone acme/widgets")
        XCTAssertEqual(card.lines, ["fatal: repository not found"])
        XCTAssertEqual(card.actions.map(\.kind), [.retryClone, .openRunner])
        XCTAssertTrue(card.actions[0].primary)
        XCTAssertEqual(card.actions[0].label, "Retry the clone")

        let noRepo = try XCTUnwrap(SessionRunStart.card(
            error: nil, sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .pending, runnerName: nil, queuedReason: QueuedClone.failed, clone: nil))
        XCTAssertEqual(noRepo.why, "this runner couldn’t clone this workspace’s repository")
        XCTAssertEqual(noRepo.lines, [])

        for hold in [QueuedClone.cloning, QueuedDiskLow.reason, "runner_disk_busy", QueuedMemoryLow.reason,
                     SessionHoldReason.accountPaused.rawValue,
                     SessionHoldReason.noTeamKey.rawValue] {
            XCTAssertNil(SessionRunStart.card(
                error: "runner offline", sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
                status: .pending, queuedReason: hold), "expected nil while held by \(hold)")
        }
    }

    func testWorkDirTakesPrecedenceOverWordsInPath() throws {
        for err in [
            "spawn: working directory /tmp/offline-repo does not exist",
            "working directory /tmp/not installed is not a directory",
            "exec: working directory /data/work is not usable: permission denied",
        ] {
            let card = try XCTUnwrap(SessionRunStart.card(
                error: err, sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
                status: .failed, runnerName: "HPC"))
            XCTAssertEqual(card.cause, .workDir)
            XCTAssertEqual(card.why, "The working directory on HPC can’t be used")
            XCTAssertEqual(card.actions.map(\.kind), [.sendItAgain, .openRunner])
            XCTAssertEqual(card.footer, OrbitL10n(.en).t(SessionRunStart.endedFoot))
        }
    }

    func testEngineUnsupportedForDshPlatformAndNode() throws {
        for err in [
            "DSH_PLATFORM_UNSUPPORTED: freebsd is not supported",
            "DSH_NODE_UNSUPPORTED: Node 20 detected",
        ] {
            let card = try XCTUnwrap(SessionRunStart.card(
                error: err, sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
                status: .failed, runnerName: "box", engine: "dsh"))
            XCTAssertEqual(card.cause, .engineUnsupported)
            XCTAssertEqual(card.why, "DeepSeek Harness can’t run on box")
            XCTAssertEqual(card.actions.map(\.kind), [.openRunner])
        }
    }

    func testEngineSignedOutAndReadyStateAndConnectionExclusion() throws {
        let signedOut = try XCTUnwrap(SessionRunStart.card(
            error: "Failed to authenticate: token expired",
            sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, runnerName: "Mac mini", engine: "claude"))
        XCTAssertEqual(signedOut.cause, .engineSignedOut)
        XCTAssertEqual(signedOut.why, "Claude Code needs authentication")
        XCTAssertEqual(signedOut.actions.map(\.kind), [.openProviders, .sendItAgain])

        let ready = try XCTUnwrap(SessionRunStart.card(
            error: "not signed in",
            sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, runnerName: "Mac mini", engine: "codex", taskId: "t1", signedIn: true))
        XCTAssertEqual(ready.cause, .engineSignedOut)
        XCTAssertEqual(ready.why, "Codex is signed in on “Mac mini”")
        XCTAssertEqual(ready.actions.map(\.kind), [.startItAgain, .openProviders])

        // Connection failures carrying "Failed to authenticate" are NOT signed-out errors.
        let connection = SessionRunStart.card(
            error: "Failed to authenticate. API Error: 403 Attention Required! | Cloudflare",
            sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, numTurns: 0, engine: "claude")
        XCTAssertNil(connection)
    }

    func testZeroTurnFailedCatchAllAndExclusions() throws {
        let empty = try XCTUnwrap(SessionRunStart.card(
            error: nil, sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, numTurns: 0))
        XCTAssertEqual(empty.cause, .engineDied)
        XCTAssertEqual(empty.why, "The engine died before it could read your message")
        XCTAssertFalse(empty.body.isEmpty)
        XCTAssertEqual(empty.lines, [])
        XCTAssertEqual(empty.actions.map(\.kind), [.sendItAgain, .openRunner])
        XCTAssertEqual(empty.footer, OrbitL10n(.en).t(SessionRunStart.endedFoot))

        let unknown = try XCTUnwrap(SessionRunStart.card(
            error: "boom: exit status 2", sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, numTurns: 0, taskId: "t1"))
        XCTAssertEqual(unknown.cause, .engineDied)
        XCTAssertEqual(unknown.lines, ["boom: exit status 2"])
        XCTAssertEqual(unknown.actions.map(\.kind), [.startItAgain, .openRunner])

        XCTAssertNil(SessionRunStart.card(
            error: "boom", sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, numTurns: 1))
        XCTAssertNil(SessionRunStart.card(
            error: "boom", sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, numTurns: 0, engineStartedAt: "2026-12-20T00:00:00Z"))
        XCTAssertNil(SessionRunStart.card(
            error: "boom", sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, numTurns: 0, retryPending: true))
        XCTAssertNil(SessionRunStart.card(
            error: "API Error: 529 overloaded", sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, numTurns: 0))
        XCTAssertNil(SessionRunStart.card(
            error: "You've hit your session limit · resets 6:20pm",
            sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
            status: .failed, numTurns: 0))
    }

    func testStatusFailureReasonExtractsFailedOnly() {
        let failed = RunEvent(seq: 1, type: .status, payload: .object([
            "status": .string("FAILED"),
            "reason": .string("  antigravity runtime not initialized  "),
        ]))
        XCTAssertEqual(SessionRunStart.statusFailureReason(from: failed), "antigravity runtime not initialized")

        let running = RunEvent(seq: 2, type: .status, payload: .object([
            "status": .string("RUNNING"),
            "reason": .string("ignored"),
        ]))
        XCTAssertNil(SessionRunStart.statusFailureReason(from: running))

        let blank = RunEvent(seq: 3, type: .status, payload: .object([
            "status": .string("FAILED"),
            "reason": .string("   "),
        ]))
        XCTAssertNil(SessionRunStart.statusFailureReason(from: blank))
    }

    // MARK: - decoding

    /// The three columns arrive camelCase like every other field, and a payload written before
    /// they existed reads as "nothing to say" rather than failing the row.
    func testTheSourceColumnsDecodeAndAnOlderPayloadDecodesToo() throws {
        let json = """
        {"id":"s","status":"FAILED","engineStartedAt":"2026-10-07T07:45:43.000Z","sourceState":"REFUSED","sourceRefusalCode":"BASE_REF_NOT_FOUND",
         "sourceRefusalDetail":{"ref":"refs/heads/project/x","refAuthority":"REMOTE","remoteName":"origin",
                                "stderr":"fatal: couldn't find remote ref refs/heads/project/x","fixAction":"FIX_REF"}}
        """
        let decoded = try JSONDecoder().decode(Session.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.engineStartedAt, "2026-10-07T07:45:43.000Z")
        XCTAssertEqual(decoded.sourceState, "REFUSED")
        XCTAssertEqual(decoded.sourceRefusalCode, "BASE_REF_NOT_FOUND")
        XCTAssertEqual(decoded.sourceRefusalDetail?.fixAction, "FIX_REF")
        XCTAssertEqual(decoded.sourceRefusalDetail?.ref, "refs/heads/project/x")
        XCTAssertEqual(decoded.sourceRefusalDetail?.said,
                       "fatal: couldn't find remote ref refs/heads/project/x")

        let older = try JSONDecoder().decode(Session.self, from: Data(#"{"id":"s","status":"RUNNING"}"#.utf8))
        XCTAssertNil(older.sourceState)
        XCTAssertNil(older.sourceRefusalCode)
        XCTAssertNil(older.sourceRefusalDetail)
        XCTAssertNil(SessionRunStart.card(for: older))
    }

    /// `said` reads the two keys in the server's own order, and blank is unsaid.
    func testTheRunnersWordsComeFromStderrThenReason() {
        XCTAssertEqual(SourceRefusalDetail(reason: "only a reason").said, "only a reason")
        XCTAssertEqual(SourceRefusalDetail(stderr: "  ", reason: "reason").said, "reason")
        XCTAssertNil(SourceRefusalDetail(stderr: "  ").said)
        XCTAssertNil(SourceRefusalDetail().said)
        XCTAssertEqual(SessionRunStart.branchName("refs/heads/project/x"), "project/x")
        XCTAssertEqual(SessionRunStart.branchName("refs/tags/v1"), "refs/tags/v1")
    }
}
