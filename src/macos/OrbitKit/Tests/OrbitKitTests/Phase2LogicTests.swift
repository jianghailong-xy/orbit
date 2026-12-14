import XCTest
@testable import OrbitKit

final class Phase2LogicTests: XCTestCase {

    // MARK: bash prefix (mirrors the web's bashPrefix)

    func testBashPrefix() {
        XCTAssertEqual(Approvals.bashPrefix("git commit -m \"x\""), "git commit")
        XCTAssertEqual(Approvals.bashPrefix("ls -la"), "ls")
        XCTAssertEqual(Approvals.bashPrefix("FOO=bar git push"), "git push")   // skip env assignment
        XCTAssertEqual(Approvals.bashPrefix("  npm   test  "), "npm test")      // collapse whitespace
        XCTAssertEqual(Approvals.bashPrefix("./script.sh --flag"), "./script.sh") // flag isn't a subcmd
        XCTAssertEqual(Approvals.bashPrefix("git -C /repo status"), "git")      // -C isn't a subcmd word
        XCTAssertNil(Approvals.bashPrefix("   "))
        XCTAssertNil(Approvals.bashPrefix("|| true"))                           // no clean program word
    }

    // MARK: remember-rule

    func testRememberRules() {
        let bash = Approvals.rememberRules(toolName: "Bash",
                                           input: .object(["command": .string("git commit -m x")]))
        XCTAssertEqual(bash, [PermissionRule(toolName: "Bash", ruleContent: "git commit:*")])
        XCTAssertEqual(Approvals.rememberLabel(bash), "git commit")

        XCTAssertEqual(Approvals.rememberRules(toolName: "AskUserQuestion", input: .null), [])
        XCTAssertEqual(Approvals.rememberRules(toolName: "ExitPlanMode", input: .null), [])
        XCTAssertEqual(Approvals.rememberRules(toolName: "Bash",
                                               input: .object(["command": .string("(cd /x && ls)")])), [])
        XCTAssertEqual(Approvals.rememberRules(toolName: "Bash",
                                               input: .object(["command": .string("/bin/bash -lc 'git status'")])), [])
        XCTAssertEqual(Approvals.rememberRules(toolName: "Bash", input: .null), [])

        let edit = Approvals.rememberRules(toolName: "Edit", input: .null)
        XCTAssertEqual(edit, [PermissionRule(toolName: "Edit")])
        XCTAssertEqual(Approvals.rememberLabel(edit), "Edit")
    }

    // MARK: AskUserQuestion parsing

    func testParseQuestions() {
        let input: JSONValue = .object([
            "questions": .array([
                .object([
                    "header": .string("Auth method"),
                    "question": .string("Which auth?"),
                    "multiSelect": .bool(false),
                    "options": .array([
                        .object(["label": .string("JWT"), "description": .string("stateless")]),
                        .object(["label": .string("Session"), "description": .string("cookie")]),
                    ]),
                ]),
            ]),
        ])
        let qs = Approvals.parseQuestions(from: input)
        XCTAssertEqual(qs.count, 1)
        XCTAssertEqual(qs[0].header, "Auth method")
        XCTAssertEqual(qs[0].question, "Which auth?")
        XCTAssertFalse(qs[0].multiSelect)
        XCTAssertEqual(qs[0].options.map(\.label), ["JWT", "Session"])
        XCTAssertEqual(qs[0].options[0].description, "stateless")

        XCTAssertTrue(Approvals.parseQuestions(from: .object(["foo": .string("bar")])).isEmpty)
    }

    // MARK: approval kind classification (keyed on toolName — data is nested under `input`)

    func testApprovalKind() {
        XCTAssertEqual(Approvals.kind(toolName: "AskUserQuestion"), .question)
        XCTAssertEqual(Approvals.kind(toolName: "ExitPlanMode"), .plan)
        XCTAssertEqual(Approvals.kind(toolName: "Bash"), .tool)
        XCTAssertEqual(Approvals.kind(toolName: "Edit"), .tool)
        XCTAssertEqual(Approvals.kind(toolName: nil), .tool)
    }

    // MARK: AskUserQuestion answers — picked options + free text

    private func q(_ text: String, _ labels: [String], multi: Bool = false, header: String? = nil) -> AskQuestion {
        AskQuestion(header: header, question: text,
                    options: labels.map { AskOption(label: $0, description: nil) }, multiSelect: multi)
    }

    func testAnswersCombinePicksAndFreeText() {
        let qs = [q("Q1", ["A", "B"]), q("Q2", ["X"], multi: true)]

        // Nothing picked/typed → incomplete.
        XCTAssertFalse(Approvals.allAnswered(qs, selections: [:], custom: [:]))

        // Q1 picks an option; Q2 picks an option AND appends trimmed free text (multi-select).
        let sel: [String: Set<String>] = ["Q1": ["A"], "Q2": ["X"]]
        let custom = ["Q2": "  extra  "]
        XCTAssertTrue(Approvals.allAnswered(qs, selections: sel, custom: custom))
        let answers = Approvals.buildAnswers(qs, selections: sel, custom: custom)
        XCTAssertEqual(answers["Q1"], ["A"])
        XCTAssertEqual(Set(answers["Q2"] ?? []), ["X", "extra"])   // Set source → order-agnostic
    }

    func testFreeTextAloneAnswersAQuestion() {
        let qs = [q("Q1", ["A"])]
        XCTAssertTrue(Approvals.isAnswered(question: "Q1", selections: [:], custom: ["Q1": "typed"]))
        XCTAssertEqual(Approvals.buildAnswers(qs, selections: [:], custom: ["Q1": "typed"])["Q1"], ["typed"])
        // Whitespace-only text doesn't count, and a blank question is skipped from the payload.
        XCTAssertFalse(Approvals.isAnswered(question: "Q1", selections: [:], custom: ["Q1": "   "]))
        XCTAssertTrue(Approvals.buildAnswers(qs, selections: [:], custom: ["Q1": "   "]).isEmpty)
    }

    func testChatReplyLabel() {
        XCTAssertEqual(Approvals.chatReplyLabel([q("Which?", [], header: "Auth method")]), "Auth method")
        XCTAssertEqual(Approvals.chatReplyLabel([q("Which?", [])]), "Which?")   // no header → question
        XCTAssertEqual(Approvals.chatReplyLabel([]), "")
        // What ✦ Optimize is told a chat reply answers (web `questionReplyContext`).
        XCTAssertEqual(Approvals.chatReplyContext([q("Which way?", ["Yes", "No"], header: "Runner full")]),
                       "Runner full: Which way?\n- Yes\n- No")
        XCTAssertEqual(Approvals.chatReplyContext([]), "")
    }

    // MARK: composer gating

    func testSendAvailability() {
        XCTAssertEqual(ComposerLogic.availability(status: .awaitingInput), .sendNow)
        XCTAssertEqual(ComposerLogic.availability(status: .running), .queue)
        XCTAssertEqual(ComposerLogic.availability(status: .pending), .queue)
        XCTAssertEqual(ComposerLogic.availability(status: .succeeded), .sendNow)
        XCTAssertTrue(ComposerLogic.shouldResume(status: .cancelled))
        XCTAssertFalse(ComposerLogic.shouldResume(status: .awaitingInput))
    }

    func testCompletedResumeNoticeHonorsAuthoritativeCapability() {
        let allowed = SessionCapabilities(canSend: true, canResume: true,
                                          canComplete: false, canRestore: true)
        let blocked = SessionCapabilities(canSend: false, canResume: false,
                                          resumeBlockedReason: .missingContext,
                                          canComplete: false, canRestore: true)

        XCTAssertTrue(ComposerLogic.showsCompletedResumeNotice(
            lifecycleState: .completed, capabilities: allowed))
        XCTAssertTrue(ComposerLogic.showsCompletedResumeNotice(
            lifecycleState: .completed, capabilities: nil))
        XCTAssertFalse(ComposerLogic.showsCompletedResumeNotice(
            lifecycleState: .completed, capabilities: blocked))
        XCTAssertFalse(ComposerLogic.showsCompletedResumeNotice(
            lifecycleState: .open, capabilities: allowed))
        XCTAssertFalse(ComposerLogic.showsCompletedResumeNotice(
            lifecycleState: .trash, capabilities: allowed))
    }

    func testCapabilitiesAuthoritativelyGateSendAndResume() {
        let resumable = SessionCapabilities(canSend: true, canResume: true,
                                            canComplete: true, canRestore: false)
        XCTAssertEqual(ComposerLogic.availability(status: .succeeded,
                                                  capabilities: resumable), .sendNow)
        XCTAssertTrue(ComposerLogic.shouldResume(status: .succeeded, capabilities: resumable))
        XCTAssertNil(ComposerLogic.blockedMessage(status: .succeeded, capabilities: resumable))

        // Status alone used to produce a false-positive /resume. The server knows the persisted
        // context is gone, so the send is blocked with useful copy instead of changing endpoints.
        let missing = SessionCapabilities(canSend: false, canResume: false,
                                          resumeBlockedReason: .missingContext,
                                          canComplete: true, canRestore: false)
        XCTAssertEqual(ComposerLogic.availability(status: .succeeded,
                                                  capabilities: missing), .blocked)
        XCTAssertFalse(ComposerLogic.shouldResume(status: .succeeded, capabilities: missing))
        XCTAssertEqual(ComposerLogic.blockedMessage(status: .succeeded, capabilities: missing),
                       "The previous session context is no longer available.")

        // A cached live state must not POST /turns while the server is already ending the run.
        let ending = SessionCapabilities(canSend: false, canResume: false,
                                         resumeBlockedReason: .ending,
                                         canComplete: false, canRestore: false)
        XCTAssertEqual(ComposerLogic.availability(status: .running,
                                                  capabilities: ending), .blocked)
        XCTAssertFalse(ComposerLogic.shouldResume(status: .running, capabilities: ending))
        XCTAssertEqual(ComposerLogic.blockedMessage(status: .running, capabilities: ending),
                       "This session is ending and cannot accept messages right now.")

        // If only the local terminal bit is stale, the denied resume becomes a normal turn — the
        // server is saying the session is live, and it is the one that knows. Blocking instead
        // wedged the composer for good: the stream latches terminal on a FAILED turn_end (a
        // sign-in that expired mid-session is how this is reached in practice), the live→terminal
        // →live transitions are never replayed, and `reconcileStatus` only moves toward terminal —
        // so the disagreement could not resolve and every send was refused. Web, which dispatches
        // off the fetched record, sends here too.
        let stillLive = SessionCapabilities(canSend: true, canResume: false,
                                            resumeBlockedReason: .notTerminal,
                                            canComplete: true, canRestore: false)
        XCTAssertEqual(ComposerLogic.availability(status: .failed,
                                                  capabilities: stillLive), .sendNow)
        XCTAssertFalse(ComposerLogic.shouldResume(status: .failed, capabilities: stillLive))
        XCTAssertNil(ComposerLogic.blockedMessage(status: .failed, capabilities: stillLive))
    }

    func testCapabilitiesKeepLegacyFallbackAndForwardCompatibleCopy() {
        XCTAssertEqual(ComposerLogic.availability(status: .cancelled, capabilities: nil), .sendNow)
        XCTAssertTrue(ComposerLogic.shouldResume(status: .cancelled, capabilities: nil))
        XCTAssertNil(ComposerLogic.blockedMessage(status: .cancelled, capabilities: nil))

        let future = SessionCapabilities(canSend: false, canResume: false,
                                         resumeBlockedReason: .unknown,
                                         canComplete: false, canRestore: false)
        XCTAssertEqual(ComposerLogic.blockedMessage(status: .cancelled, capabilities: future),
                       "This session cannot be resumed right now.")
        XCTAssertEqual(ComposerLogic.sendBlockedMessage(reason: .runnerOffline),
                       "The assigned runner is offline, so this session cannot accept messages.")
    }

    func testReconcileStatus() {
        // The bug: the stream missed the (un-replayable) terminal broadcast and still looks
        // live, but the server says the session ended — trust the server so the composer resumes
        // instead of 409-ing on POST /turns.
        XCTAssertEqual(ComposerLogic.reconcileStatus(stream: .awaitingInput, server: .cancelled), .cancelled)
        XCTAssertEqual(ComposerLogic.reconcileStatus(stream: .running, server: .succeeded), .succeeded)
        XCTAssertEqual(ComposerLogic.reconcileStatus(stream: .interrupted, server: .cancelled), .cancelled)
        XCTAssertEqual(ComposerLogic.reconcileStatus(stream: .running, server: .failed), .failed)
        // Only upgrades toward terminal: a stale terminal/non-terminal snapshot never overrides a
        // freshly-live stream (e.g. a resume just re-spawned the session, so the server is PENDING).
        XCTAssertEqual(ComposerLogic.reconcileStatus(stream: .running, server: .pending), .running)
        XCTAssertEqual(ComposerLogic.reconcileStatus(stream: .awaitingInput, server: .running), .awaitingInput)
        // No server status (not yet fetched) → keep the stream status verbatim.
        XCTAssertEqual(ComposerLogic.reconcileStatus(stream: .awaitingInput, server: nil), .awaitingInput)
        // Both terminal → the stream's own terminal value stands (no spurious change).
        XCTAssertEqual(ComposerLogic.reconcileStatus(stream: .succeeded, server: .cancelled), .succeeded)
    }

    func testIsLive() {
        // Live (config edits PATCH immediately) = the non-terminal set, the complement of shouldResume.
        for s in [RunStatus.running, .pending, .awaitingInput, .interrupted] {
            XCTAssertTrue(ComposerLogic.isLive(status: s), "\(s) should be live")
        }
        for s in [RunStatus.succeeded, .failed, .cancelled] {
            XCTAssertFalse(ComposerLogic.isLive(status: s), "\(s) should not be live")
        }
    }

    /// A session record for the composer predicates — only the fields the stop decision reads.
    private func session(_ status: RunStatus, engineTurnActive: Bool? = nil,
                         subagents: Int? = nil, bg: Int? = nil) -> Session {
        Session(id: "s1", title: "t", status: status, agentId: nil, assignedRunnerId: nil,
                pendingApprovals: nil, branch: nil, updatedAt: nil,
                runningBgCount: bg, runningSubagentCount: subagents, engineTurnActive: engineTurnActive)
    }

    func testShowsInterrupt() {
        // Convenience: the idle-composer case (nothing staged to send), which is when the single
        // button morphs to Stop.
        func idle(session s: Session?, stream: RunStatus) -> Bool {
            ComposerLogic.showsInterrupt(session: s, stream: stream,
                                         hasText: false, hasAttachments: false, replying: false)
        }
        // The authoritative session record wins: a running session morphs to Stop even when the
        // stream status is stale — the exact cold-open case (opening an already-running session
        // never replays a `.running` event into the reducer, so the old `state.status`-only gate
        // hid the button and interrupting was impossible).
        XCTAssertTrue(idle(session: session(.running), stream: .awaitingInput))
        XCTAssertTrue(idle(session: session(.running), stream: .pending))
        XCTAssertTrue(idle(session: session(.running), stream: .running))
        // A turn the ENGINE started for itself (AWAITING_INPUT + engineTurnActive) streams tools and
        // replies for its whole duration while the status stays parked, and the runner asks the
        // engine to interrupt unconditionally for exactly this case — so it gets the Stop too
        // (web's `isGenerating`).
        XCTAssertTrue(idle(session: session(.awaitingInput, engineTurnActive: true), stream: .awaitingInput))
        // Work that outlives a parked turn — a sub-agent/workflow or a background process still
        // running — also gets a Stop. DELIBERATE (web's `outlivingSessionWork`), not an oversight.
        XCTAssertTrue(idle(session: session(.awaitingInput, subagents: 1), stream: .awaitingInput))
        XCTAssertTrue(idle(session: session(.awaitingInput, bg: 2), stream: .awaitingInput))
        // A genuinely idle authoritative record stays Send — parked with nothing generating and
        // nothing left running — even if the stream is a stale `.running` (e.g. the turn just ended
        // but the reducer missed the un-replayed terminal transition).
        XCTAssertFalse(idle(session: session(.awaitingInput), stream: .running))
        XCTAssertFalse(idle(session: session(.awaitingInput, engineTurnActive: false), stream: .running))
        XCTAssertFalse(idle(session: session(.awaitingInput, subagents: 0, bg: 0), stream: .awaitingInput))
        XCTAssertFalse(idle(session: session(.cancelled), stream: .running))
        // No session record yet (a fresh deep link before the list loads): fall back to the stream.
        XCTAssertTrue(idle(session: nil, stream: .running))
        XCTAssertFalse(idle(session: nil, stream: .awaitingInput))

        // Anything staged to send keeps it a Send button (web parity) so a follow-up queues mid-turn,
        // even while the session is running.
        XCTAssertFalse(ComposerLogic.showsInterrupt(session: session(.running), stream: .running,
                                                    hasText: true, hasAttachments: false, replying: false))
        XCTAssertFalse(ComposerLogic.showsInterrupt(session: session(.running), stream: .running,
                                                    hasText: false, hasAttachments: true, replying: false))
        XCTAssertFalse(ComposerLogic.showsInterrupt(session: session(.running), stream: .running,
                                                    hasText: false, hasAttachments: false, replying: true))
    }

    func testWillQueue() {
        // The authoritative session status wins: a send during a running (or still-PENDING) turn is
        // queued → "Queued", even when the stream-reconciled status is a stale `.awaitingInput` — the
        // exact cold-open case (opening an already-running session never replays a `.running` event,
        // so the old `sessionStatus`-only gate mislabeled it "Sending…" and split the reply).
        XCTAssertTrue(ComposerLogic.willQueue(authoritative: .running, reconciled: .awaitingInput))
        XCTAssertTrue(ComposerLogic.willQueue(authoritative: .pending, reconciled: .awaitingInput))
        XCTAssertTrue(ComposerLogic.willQueue(authoritative: .running, reconciled: .running))
        // A non-queueing authoritative status delivers now (→ "Sending…"/inline), even if the stream
        // is a stale `.running` (the turn just ended but the reducer missed the un-replayed terminal).
        XCTAssertFalse(ComposerLogic.willQueue(authoritative: .awaitingInput, reconciled: .running))
        XCTAssertFalse(ComposerLogic.willQueue(authoritative: .succeeded, reconciled: .running))
        // No session record yet (a fresh deep link before the list loads): fall back to the reconciled
        // stream status.
        XCTAssertTrue(ComposerLogic.willQueue(authoritative: nil, reconciled: .running))
        XCTAssertTrue(ComposerLogic.willQueue(authoritative: nil, reconciled: .pending))
        XCTAssertFalse(ComposerLogic.willQueue(authoritative: nil, reconciled: .awaitingInput))
        XCTAssertFalse(ComposerLogic.willQueue(authoritative: nil, reconciled: .cancelled))
    }

    /// A message the server queued because the turn ahead of it was still starting goes into that turn
    /// once it runs (web parity: `steerWhenStarted`); nothing else the server queued does.
    func testAMessageQueuedBehindAStartingTurnGoesIntoIt() {
        func steers(queueForNextTurn: Bool = false, shell: Bool = false, runningAtSend: Bool = false,
                    placement: String? = "queued", kind: String? = "message") -> Bool {
            ComposerLogic.steersWhenTurnStarts(queueForNextTurn: queueForNextTurn, shell: shell,
                                               runningAtSend: runningAtSend, placement: placement, kind: kind)
        }
        XCTAssertTrue(steers())
        XCTAssertFalse(steers(queueForNextTurn: true), "queued from Send's menu waits on purpose")
        XCTAssertFalse(steers(shell: true), "a `!` command has no turn to join")
        XCTAssertFalse(steers(runningAtSend: true), "sent while a turn ran: the server placed it already")
        XCTAssertFalse(steers(placement: "accepted"), "it opens a turn of its own")
        XCTAssertFalse(steers(placement: "steer", kind: "steer"), "already in the turn")
        XCTAssertFalse(steers(placement: nil), "an older server that says nothing")
    }

    func testEffortLabelsAndRawValues() {
        XCTAssertEqual(Effort.allCases, [.default, .minimal, .low, .medium, .high, .xhigh, .max, .ultra])
        XCTAssertEqual(Effort.allCases.map(\.label),
                       ["Default", "Minimal", "Low", "Medium", "High", "xHigh", "Max", "Ultra"])
        XCTAssertEqual(Effort.default.rawValue, "")
        XCTAssertEqual(Effort.max.rawValue, "max")
        XCTAssertEqual(Effort.ultra.rawValue, "ultra")
        XCTAssertEqual(Effort.xhigh.rawValue, "xhigh")
    }

    func testPlanUsageRows() {
        let u = PlanUsage(fiveHour: .init(utilization: 12.4, resetsAt: "2026-06-26T10:00:00Z"),
                          sevenDay: nil,
                          sevenDayOpus: .init(utilization: 91.6, resetsAt: nil),
                          sevenDaySonnet: nil, fetchedAt: nil)
        // Absent windows are skipped; present ones keep /usage order (5-hour first).
        XCTAssertEqual(u.rows.map(\.key), ["fiveHour", "sevenDayOpus"])
        XCTAssertEqual(u.rows.map(\.percent), [12, 92])
        // The one number is the window that stops the login — Opus's week, closest to its limit —
        // not the first window. (The 5-hour reading is past its reset by now, so it reads 0% too.)
        XCTAssertEqual(u.flatSnapshot.bindingRow()?.key, "sevenDayOpus")
        XCTAssertEqual(u.flatSnapshot.bindingRow()?.percent, 92)
        XCTAssertNil(u.snapshot(for: "opencode"))      // never show Claude quota for OpenCode
        XCTAssertNil(u.snapshot(for: "antigravity"))   // …nor for Antigravity, which has no plan usage
        XCTAssertNil(AgentDefaults.planUsage(engine: "antigravity", provider: "antigravity", runner: u, configured: nil))
        XCTAssertNil(PlanUsage(fiveHour: nil, sevenDay: nil, sevenDayOpus: nil,
                               sevenDaySonnet: nil, fetchedAt: nil).flatSnapshot.bindingRow())

        let codex = PlanUsage(provider: "codex", rateLimits: [
            PlanUsageRateLimit(limitId: "codex",
                               primary: .init(utilization: 22, windowDurationMins: 300),
                               secondary: .init(utilization: 35, windowDurationMins: 10_080)),
            PlanUsageRateLimit(limitId: "codex-other",
                               primary: .init(utilization: 90, windowDurationMins: 60))
        ])
        XCTAssertEqual(codex.rows.map(\.label), ["5h limit", "Weekly limit", "codex-other Usage limit"])
        XCTAssertEqual(codex.rows.map(\.percent), [22, 35, 90])
    }

    /// Web's `bindingPlanUsageRow` over `currentPlanUsageRows`, for the composer's pill and /status.
    func testPlanUsageBindingRowIsTheWindowThatStopsTheLogin() {
        let now = Date(timeIntervalSince1970: 1_790_960_178)   // 2026-10-02T16:56:18Z
        let at = { (hours: Double) in
            ISO8601DateFormatter().string(from: now.addingTimeInterval(hours * 3600))
        }
        // jianghailong.rd on wikova: a 5-hour reading from before that window rolled over, and a
        // week that is spent until Monday.
        let rd = PlanUsageSnapshot(provider: "claude",
                                   fiveHour: .init(utilization: 6, resetsAt: at(-5.5)),
                                   sevenDay: .init(utilization: 100, resetsAt: at(66)))
        XCTAssertEqual(rd.currentRows(at: now).map(\.percent), [0, 100])
        XCTAssertNil(rd.currentRows(at: now).first?.window.resetsAt)
        XCTAssertEqual(rd.currentRows(at: now.addingTimeInterval(-6 * 3600)).map(\.percent), [6, 100])
        XCTAssertEqual(rd.bindingRow(at: now)?.key, "sevenDay")

        // Two spent: the login is back when the later one resets.
        let both = PlanUsageSnapshot(provider: "claude",
                                     fiveHour: .init(utilization: 100, resetsAt: at(0.5)),
                                     sevenDay: .init(utilization: 100, resetsAt: at(66)))
        XCTAssertEqual(both.bindingRow(at: now)?.key, "sevenDay")
        // None spent: the one closest to its limit, a tie going to the first.
        XCTAssertEqual(PlanUsageSnapshot(provider: "claude", fiveHour: .init(utilization: 1),
                                         sevenDay: .init(utilization: 59)).bindingRow(at: now)?.key, "sevenDay")
        XCTAssertEqual(PlanUsageSnapshot(provider: "claude", fiveHour: .init(utilization: 40),
                                         sevenDay: .init(utilization: 40)).bindingRow(at: now)?.key, "fiveHour")
        // A spent window past its reset stops nothing; the runner's own fractional-second stamps read.
        let rolledOver = PlanUsageSnapshot(provider: "claude",
                                           fiveHour: .init(utilization: 100, resetsAt: "2026-10-02T11:29:59.657029+00:00"),
                                           sevenDay: .init(utilization: 59, resetsAt: at(100)))
        XCTAssertEqual(rolledOver.bindingRow(at: now)?.key, "sevenDay")
        XCTAssertEqual(rolledOver.bindingRow(at: now)?.percent, 59)
    }

    func testPlanUsageSelectsKimiWithoutClaudeFallback() {
        let legacyClaude = PlanUsage(
            fiveHour: .init(utilization: 17),
            sevenDay: .init(utilization: 42))
        XCTAssertEqual(legacyClaude.snapshot(for: "claude")?.rows.first?.percent, 17)
        XCTAssertNil(legacyClaude.snapshot(for: "kimi"))

        let kimi = PlanUsageSnapshot(provider: "kimi", primary: .init(utilization: 63))
        let nested = PlanUsage(
            claude: .init(provider: "claude", fiveHour: .init(utilization: 11)),
            codex: .init(provider: "codex", primary: .init(utilization: 22)),
            kimi: kimi)
        XCTAssertEqual(nested.snapshot(for: "kimi"), kimi)
        XCTAssertEqual(nested.snapshots.map(\.0), ["Claude quota", "Codex quota", "Kimi quota"])

        let flatKimi = PlanUsage(provider: "kimi", primary: .init(utilization: 71))
        XCTAssertEqual(flatKimi.snapshot(for: "kimi")?.rows.first?.percent, 71)
        XCTAssertNil(flatKimi.snapshot(for: "claude"))
        XCTAssertEqual(flatKimi.snapshots.first?.0, "Kimi quota")
    }

    /// A session on a configured (BYOK) provider spends that row's credential, so the gauge shows
    /// that row's quota — never the runner login's Claude numbers (web's `sessionPlanUsage`).
    func testSessionPlanUsageFollowsTheCredentialSpent() {
        let runner = PlanUsage(fiveHour: .init(utilization: 100), sevenDay: .init(utilization: 80))
        let byok = ConfiguredProvider(slug: "anthropic-2", label: "Anthropic (Claude)",
                                      runtime: "claude",
                                      planUsage: .init(provider: "claude",
                                                       fiveHour: .init(utilization: 9)))
        let metered = ConfiguredProvider(slug: "deepseek", label: "DeepSeek", runtime: "claude")
        let configured = [byok, metered]

        // Claude Code's own sign-in runs on the runner's own login.
        XCTAssertEqual(AgentDefaults.planUsage(engine: "claude", provider: "claude", runner: runner,
                                               configured: configured)?.bindingRow()?.percent, 100)
        // A configured Anthropic account reports its own subscription.
        XCTAssertEqual(AgentDefaults.planUsage(engine: "claude", provider: "anthropic-2", runner: runner,
                                               configured: configured)?.bindingRow()?.percent, 9)
        // A metered key has no window at all — no gauge, rather than the runner's — on whichever engine
        // runs it.
        for engine in ["claude", "opencode", "dsh"] {
            XCTAssertNil(AgentDefaults.planUsage(engine: engine, provider: "deepseek", runner: runner,
                                                 configured: configured))
        }
        // A slug no longer configured is the same: nothing to report.
        XCTAssertNil(AgentDefaults.planUsage(engine: "claude", provider: "removed", runner: runner,
                                             configured: configured))
        // OpenCode's own configuration and the legacy built-in `dsh` report none either.
        XCTAssertNil(AgentDefaults.planUsage(engine: "opencode", provider: "opencode", runner: runner,
                                             configured: configured))
        XCTAssertNil(AgentDefaults.planUsage(engine: "dsh", provider: "dsh", runner: runner, configured: configured))
    }

    func testMakeTurn() {
        let msg = ComposerLogic.makeTurn(clientTurnId: "c1", text: "hi", shell: false, attachmentIds: [])
        XCTAssertEqual(msg.kind, "message")
        XCTAssertNil(msg.attachmentIds)

        let shell = ComposerLogic.makeTurn(clientTurnId: "c2", text: "ls", shell: true, attachmentIds: ["a1"])
        XCTAssertEqual(shell.kind, "shell")
        XCTAssertEqual(shell.attachmentIds, ["a1"])
    }

    func testParseShell() {
        // Plain text: not a shell command, trimmed.
        XCTAssertEqual(ComposerLogic.parseShell("  hello  ").text, "hello")
        XCTAssertFalse(ComposerLogic.parseShell("hello").shell)
        // `!`-prefixed: shell command with the bang stripped and re-trimmed.
        let cmd = ComposerLogic.parseShell("  !ls -la ")
        XCTAssertTrue(cmd.shell)
        XCTAssertEqual(cmd.text, "ls -la")
        // A bare `!` is a shell no-op (empty text), so send() clears without dispatching.
        let bare = ComposerLogic.parseShell("!")
        XCTAssertTrue(bare.shell)
        XCTAssertEqual(bare.text, "")
    }

    // MARK: `/` autocomplete (mirrors the web composer's slash menu)

    func testSlashToken() {
        XCTAssertNil(ComposerSlash.token(in: ""))
        XCTAssertNil(ComposerSlash.token(in: "hello"))
        XCTAssertNil(ComposerSlash.token(in: "hello/foo"))      // `/` not at a word boundary
        XCTAssertNil(ComposerSlash.token(in: "/foo bar"))       // token isn't the trailing word
        XCTAssertEqual(ComposerSlash.token(in: "/"), "")
        XCTAssertEqual(ComposerSlash.token(in: "/foo"), "foo")
        XCTAssertEqual(ComposerSlash.token(in: "hello /com"), "com")
        XCTAssertEqual(ComposerSlash.token(in: "hi\n/de"), "de") // newline counts as whitespace
    }

    func testSlashScopedAndMatches() {
        let items = [
            SlashCommandInfo(name: "status", description: nil, type: "local", agentId: nil),
            SlashCommandInfo(name: "commit", description: nil, type: "command", agentId: nil),
            SlashCommandInfo(name: "deploy", description: nil, type: "command", agentId: "a1"),
            SlashCommandInfo(name: "review", description: nil, type: "skill", agentId: "a2"),
            SlashCommandInfo(name: "compose", description: nil, type: "skill", agentId: nil),
        ]
        // host-level + this agent's assets only
        let scoped = ComposerSlash.scoped(items: items, agentID: "a1")
        XCTAssertEqual(scoped.map(\.name).sorted(), ["commit", "compose", "deploy", "status"])

        // prefix-matches sort ahead of substring matches; capped to scope
        let m = ComposerSlash.matches(items: scoped, token: "com", scope: nil)
        XCTAssertEqual(m.map(\.name), ["commit", "compose"])

        let onlyCommands = ComposerSlash.matches(items: scoped, token: "", scope: "command")
        XCTAssertEqual(onlyCommands.map(\.name).sorted(), ["commit", "deploy"])

        let local = ComposerSlash.matches(items: scoped, token: "sta", scope: nil)
        XCTAssertEqual(local.map(\.name), ["status"])

        XCTAssertTrue(ComposerSlash.matches(items: scoped, token: nil, scope: nil).isEmpty)
    }

    /// Runtime-owned registries are isolated by the session's engine: Codex, OpenCode, Antigravity and
    /// DeepSeek Harness only keep local Orbit commands, Kimi only sees tagged Kimi entries, and Claude
    /// Code accepts legacy nil + Claude tags — whichever key it runs on (web `slashAssetMatchesEngine`).
    func testSlashForEngine() {
        let items = ComposerHostCommand.slashItems + [
            SlashCommandInfo(name: "commit", type: "command"),
            SlashCommandInfo(name: "loop", type: "skill", builtin: true, provider: "claude"),
            SlashCommandInfo(name: "deploy", type: "command", provider: "kimi"),
        ]
        XCTAssertEqual(ComposerSlash.forEngine(items: items, engine: "codex").map(\.name),
                       ["status"])
        XCTAssertEqual(ComposerSlash.forEngine(items: items, engine: "opencode").map(\.name),
                       ["status"])
        // agy is started with --disable-slash-commands: slash text is an ordinary prompt there.
        XCTAssertEqual(ComposerSlash.forEngine(items: items, engine: "antigravity").map(\.name),
                       ["status"])
        XCTAssertEqual(ComposerSlash.forEngine(items: items, engine: "dsh").map(\.name),
                       ["status"])
        XCTAssertEqual(ComposerSlash.forEngine(items: items, engine: "claude").map(\.name),
                       ["status", "commit", "loop"])
        XCTAssertEqual(ComposerSlash.forEngine(items: items, engine: "kimi").map(\.name),
                       ["status", "deploy"])
        // An unset engine is Claude Code's (the default everywhere else in the composer).
        XCTAssertEqual(ComposerSlash.forEngine(items: items, engine: nil).map(\.name),
                       ["status", "commit", "loop"])
        // Asked of the engine, never the key's slug: a DeepSeek key on Claude Code has Claude Code's
        // commands, and the same key on DeepSeek Harness none of them.
        let configured = [ConfiguredProvider(slug: "deepseek", label: "DeepSeek", runtime: "claude",
                                             engines: ["claude", "opencode", "dsh"])]
        for (engine, names) in [("claude", ["status", "commit", "loop"]), ("dsh", ["status"]), ("opencode", ["status"])] {
            let shown = ProviderEngines.sessionEngine(engine, provider: "deepseek", configured: configured)
            XCTAssertEqual(ComposerSlash.forEngine(items: items, engine: shown).map(\.name), names)
        }

        let claudeID = SlashCommandInfo(name: "same", type: "command", provider: "claude").id
        let kimiID = SlashCommandInfo(name: "same", type: "command", provider: "kimi").id
        XCTAssertNotEqual(claudeID, kimiID)
    }

    /// The CLI's own registry (built-in skills, plugin skills, namespaced commands) rides the
    /// same list, so it must rank below the user's assets — but a prefix match still wins.
    func testSlashBuiltinsRankLast() {
        let items = [
            SlashCommandInfo(name: "loop", type: "skill", builtin: true),
            SlashCommandInfo(name: "commit", type: "command"),
            SlashCommandInfo(name: "clear", type: "command", builtin: true),
            SlashCommandInfo(name: "release", type: "skill"),
        ]
        XCTAssertEqual(ComposerSlash.matches(items: items, token: "", scope: nil).map(\.name),
                       ["commit", "release", "clear", "loop"])
        XCTAssertEqual(ComposerSlash.matches(items: items, token: "lo", scope: nil).map(\.name),
                       ["loop"])
    }

    func testHostSlashCommandParsingAndStatusSummary() {
        XCTAssertNil(ComposerHostCommand.commandName(in: "hello /status"))
        XCTAssertEqual(ComposerHostCommand.commandName(in: "/status"), "status")
        XCTAssertEqual(ComposerHostCommand.commandName(in: " /status now "), "status")
        XCTAssertEqual(ComposerHostCommand.commandName(in: "/"), "")
        XCTAssertTrue(ComposerHostCommand.isLocal("STATUS"))

        // Slash-led prose is text, not a command: a path, a comment or non-ASCII after the
        // slash must send as typed instead of tripping the unsupported-command guard.
        XCTAssertNil(ComposerHostCommand.commandName(in: "/tmp/orbit-codex-usage-state 删掉吧"))
        XCTAssertNil(ComposerHostCommand.commandName(in: "/root/orbit"))
        XCTAssertNil(ComposerHostCommand.commandName(in: "// TODO: fix this"))
        XCTAssertNil(ComposerHostCommand.commandName(in: "/删掉这个目录"))
        XCTAssertEqual(ComposerHostCommand.commandName(in: "/code-review"), "code-review")
        XCTAssertEqual(ComposerHostCommand.commandName(in: "/plugin:skill arg"), "plugin:skill")

        let rows = ComposerHostCommand.statusRows(ComposerStatusSnapshot(
            surface: "App", sessionTitle: "Current session", sessionStatus: "RUNNING",
            model: "gpt-5.6-sol", effort: "", contextTokens: 94_500, contextWindow: 372_000,
            planUsageLabel: "Primary limit", planUsagePercent: 41))
        XCTAssertTrue(rows.contains(ComposerStatusRow(label: "Context", value: "25% (95k / 372k tokens)")))
        XCTAssertTrue(rows.contains(ComposerStatusRow(label: "Reasoning", value: "Default")))

        let codexRows = ComposerHostCommand.statusRows(ComposerStatusSnapshot(
            surface: "App", planUsageLabel: "5h limit", planUsagePercent: 22))
        XCTAssertTrue(codexRows.contains(ComposerStatusRow(label: "Plan usage", value: "5h limit 22%")))

        let unreported = ComposerHostCommand.statusRows(ComposerStatusSnapshot(surface: "App"))
        XCTAssertTrue(unreported.contains(ComposerStatusRow(label: "Context", value: "not reported yet")))

        // Occupancy measured, window unknown (a runner too old to report one, on a model no table
        // covers): the count is a fact and still shown; the percentage would be against nothing.
        let noWindow = ComposerHostCommand.statusRows(ComposerStatusSnapshot(
            surface: "App", model: "vendor-model", contextTokens: 94_500))
        XCTAssertTrue(noWindow.contains(
            ComposerStatusRow(label: "Context", value: "95k tokens (window not reported)")))

        // Fast mode is named only while it is ON, and a snapshot that never set it draws nothing:
        // off is what a session with no fast lane reads as too, so a row saying "off" would name a
        // setting where none exists. Web parity (`localStatusRows`).
        let inTheLane = ComposerHostCommand.statusRows(ComposerStatusSnapshot(
            surface: "App", effort: "max", fastMode: true))
        XCTAssertTrue(inTheLane.contains(ComposerStatusRow(label: "Fast mode", value: "on")))
        XCTAssertFalse(ComposerHostCommand.statusRows(ComposerStatusSnapshot(
            surface: "App", effort: "max")).contains { $0.label == "Fast mode" })

        // The engine and the credential are two rows, the engine first (web `localStatusRows`).
        let pair = ComposerHostCommand.statusRows(ComposerStatusSnapshot(
            surface: "App", engine: "DeepSeek Harness", provider: "DeepSeek 2"))
        XCTAssertEqual(pair.filter { ["Engine", "Provider"].contains($0.label) },
                       [ComposerStatusRow(label: "Engine", value: "DeepSeek Harness"),
                        ComposerStatusRow(label: "Provider", value: "DeepSeek 2")])
    }

    func testSlashPickAndOpening() {
        XCTAssertEqual(ComposerSlash.pick(text: "/com", name: "commit"), "/commit ")
        XCTAssertEqual(ComposerSlash.pick(text: "hello /com", name: "commit"), "hello /commit ")
        XCTAssertEqual(ComposerSlash.pick(text: "no token", name: "commit"), "no token")

        XCTAssertEqual(ComposerSlash.opening(text: ""), "/")
        XCTAssertEqual(ComposerSlash.opening(text: "hi "), "hi /")
        XCTAssertEqual(ComposerSlash.opening(text: "hi"), "hi /")
    }

    // MARK: attachment limits

    func testAttachmentLimits() {
        XCTAssertTrue(Attachments.isInlineImage(mimeType: "image/png"))
        XCTAssertFalse(Attachments.isInlineImage(mimeType: "application/pdf"))
        XCTAssertNil(Attachments.rejectReason(mimeType: "image/png", byteCount: 1_000))
        XCTAssertEqual(Attachments.rejectReason(mimeType: "image/png", byteCount: 0), "File is empty")
        XCTAssertEqual(Attachments.rejectReason(mimeType: "image/png", byteCount: 6 * 1024 * 1024),
                       "Image exceeds the 5MB limit")
        XCTAssertEqual(Attachments.rejectReason(mimeType: "application/zip", byteCount: 26 * 1024 * 1024),
                       "File exceeds the 25MB limit")
        XCTAssertNil(Attachments.rejectReason(mimeType: "application/zip", byteCount: 20 * 1024 * 1024))
    }

    // MARK: multipart

    func testMultipartBody() {
        let body = Multipart.body(boundary: "B", fieldName: "file", filename: "a.png",
                                  mimeType: "image/png", fileData: Data("PNG".utf8))
        let s = String(decoding: body, as: UTF8.self)
        XCTAssertTrue(s.hasPrefix("--B\r\n"))
        XCTAssertTrue(s.contains("Content-Disposition: form-data; name=\"file\"; filename=\"a.png\""))
        XCTAssertTrue(s.contains("Content-Type: image/png\r\n\r\n"))
        XCTAssertTrue(s.contains("PNG"))
        XCTAssertTrue(s.hasSuffix("\r\n--B--\r\n"))
    }

    // MARK: diff decode + defaults

    func testFilePatchDecode() throws {
        let json = #"{"patches":[{"path":"a.swift","patch":"@@ -1 +1 @@","truncated":false},{"path":"b.txt"}]}"#
        let diff = try JSONDecoder().decode(SessionDiff.self, from: Data(json.utf8))
        XCTAssertEqual(diff.patches.count, 2)
        XCTAssertEqual(diff.patches[0].path, "a.swift")
        XCTAssertEqual(diff.patches[0].truncated, false)
        XCTAssertNil(diff.patches[1].patch)
    }

    func testAgentDefaults() {
        XCTAssertEqual(AgentDefaults.friendlyName("claude-opus-5"), "claude-opus-5")
        XCTAssertEqual(AgentDefaults.friendlyName("unknown-model"), "unknown-model")
        XCTAssertEqual(AgentDefaults.label(.bypass), "Bypass")
        XCTAssertEqual(AgentDefaults.defaultModelID, "claude-opus-5")
    }

    func testSessionDecodesStoredConfigAndResumeEncodesEffort() throws {
        let json = #"{"id":"s1","status":"RUNNING","model":"claude-sonnet-4-6","permissionMode":"plan","effort":"high","agent":{"id":"a1","name":"claude"}}"#
        let s = try JSONDecoder().decode(Session.self, from: Data(json.utf8))
        XCTAssertEqual(s.model, "claude-sonnet-4-6")
        XCTAssertEqual(s.permissionMode, "plan")
        XCTAssertEqual(s.effort, "high")
        XCTAssertEqual(s.agent?.name, "claude")

        // Reviving carries effort, including an explicit empty string to clear a stale variant.
        let data = try JSONEncoder().encode(
            ResumeRequest(clientTurnId: "c1", content: "go", model: "m", permissionMode: "auto", effort: "max"))
        XCTAssertTrue(String(decoding: data, as: UTF8.self).contains("\"effort\":\"max\""))
        let cleared = try JSONEncoder().encode(
            ResumeRequest(clientTurnId: "c2", content: "go", model: "m", effort: ""))
        XCTAssertTrue(String(decoding: cleared, as: UTF8.self).contains("\"effort\":\"\""))
    }

    /// Fast mode is stored on the session row the composer seeds from, and named on both requests
    /// that can change it. The decode is `decodeIfPresent`, so a server that never heard of the
    /// field leaves it nil — which the console reads as off, not as an error.
    func testSessionDecodesFastModeAndTheRequestsCarryIt() throws {
        let stored = try JSONDecoder().decode(
            Session.self,
            from: Data(#"{"id":"s1","status":"RUNNING","model":"claude-opus-5-5","fastMode":true}"#.utf8))
        XCTAssertEqual(stored.fastMode, true)
        let silent = try JSONDecoder().decode(
            Session.self, from: Data(#"{"id":"s1","status":"RUNNING"}"#.utf8))
        XCTAssertNil(silent.fastMode)

        // A resume is the one moment a dormant session can leave the lane, so the value travels in
        // both directions there — unlike the create, which sends it only while it is on.
        let joined = try jsonObject(ResumeRequest(clientTurnId: "c1", content: "go", fastMode: true))
        XCTAssertEqual(joined["fastMode"] as? Bool, true)
        let left = try jsonObject(ResumeRequest(clientTurnId: "c2", content: "go", fastMode: false))
        XCTAssertEqual(left["fastMode"] as? Bool, false)

        // The mid-session push names it the way the other pills are named, and an untouched field
        // stays omitted rather than being sent as a value the user never picked.
        let pushed = try jsonObject(ConfigUpdateRequest(fastMode: false))
        XCTAssertEqual(pushed["fastMode"] as? Bool, false)
        XCTAssertFalse(pushed.keys.contains("provider"))
        let untouched = try jsonObject(ConfigUpdateRequest(model: "m"))
        XCTAssertFalse(untouched.keys.contains("fastMode"))
    }

    /// Reviving a dormant session must carry staged image ids so the server links them to the
    /// reviving turn (else the image is dropped and only the text survives). A text-only resume
    /// omits the key via synthesized `encodeIfPresent`.
    func testResumeEncodesAttachmentIds() throws {
        let withImages = try jsonObject(
            ResumeRequest(clientTurnId: "c1", content: "look", attachmentIds: ["att-1", "att-2"]))
        XCTAssertEqual(withImages["attachmentIds"] as? [String], ["att-1", "att-2"])

        let textOnly = try jsonObject(ResumeRequest(clientTurnId: "c1", content: "hi"))
        XCTAssertFalse(textOnly.keys.contains("attachmentIds"), "text-only resume must omit attachmentIds")
    }
}
