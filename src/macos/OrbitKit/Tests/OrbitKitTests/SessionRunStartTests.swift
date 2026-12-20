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
                error: error, engineStartedAt: engineStartedAt, sourceState: sourceState, sourceRefusalCode: sourceRefusalCode,
                sourceRefusalDetail: sourceRefusalDetail)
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
        XCTAssertEqual(SessionRunStart.title, "This run never started")
        XCTAssertEqual(card.why, "Its baseline is a branch that doesn't exist yet")
        XCTAssertEqual(card.body, "This project's integration line has not been created.")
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
        XCTAssertEqual(card.body, SessionRunStart.installAdvice)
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
            XCTAssertEqual(card.why, "Orbit refused to start Antigravity because of \(path)")
            XCTAssertEqual(card.body, error)
            XCTAssertEqual(card.actions.map(\.kind), [.openRunner])
            XCTAssertEqual(card.footer, "No engine ran · your message is still here")
        }
        // The web card's words (`MACHINE_COPY.projectConfigWhy`).
        XCTAssertTrue(try source("src/web/src/components/RunNeverStartedCard.tsx")
            .contains("`Orbit refused to start Antigravity because of ${named}`"))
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
    /// Antigravity that really failed to start was not refused.
    func testOnlyARunTheRefusalKeptFromStartingDrawsIt() throws {
        let error = try runnerSays("Antigravity didn't start. ", "/srv/repo/.agents/mcp_config.json", "MCP servers", "the file")
        XCTAssertNil(SessionRunStart.card(for: session(.failed, error: error, engineStartedAt: "2026-12-18T10:00:00.000Z")))
        XCTAssertNil(SessionRunStart.card(for: session(.pending, error: error)))
        XCTAssertNil(SessionRunStart.card(for: session(.failed, error: "failed to start Antigravity: exit status 1")))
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

    /// Nothing to say: no error, or an error no reason here recognizes.
    func testASessionWithNoRecognizableReasonDrawsNothing() {
        XCTAssertNil(SessionRunStart.card(for: session(.running)))
        XCTAssertNil(SessionRunStart.card(for: session(.failed, error: "  ")))
        XCTAssertNil(SessionRunStart.card(for: session(.running, error: "rate limit exceeded")))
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
