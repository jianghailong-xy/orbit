import Foundation
import XCTest
@testable import OrbitKit

/// A landing's words in the Landings window, the Landings row's and window's own, the entrances', the
/// X-E5 card's and the task page's Landing section, looked up one by one in the web source they were ported from. The web
/// defines them; OrbitKit reads the same sentences to the same readers. A missing counterpart is a
/// FAILURE, never an `XCTSkip`.
final class LandingCopyParityTests: XCTestCase {
    private static let landingPage = "src/web/src/lib/landingSession.ts"
    private static let sessionProjects = "src/web/src/lib/sessionProjects.ts"
    private static let panorama = "src/web/src/components/ProjectPanoramaHeader.tsx"
    private static let progressStatus = "src/web/src/components/ProjectProgressStatus.tsx"
    private static let landTaskStatus = "src/web/src/components/LandTaskStatus.tsx"
    private static let deliveryCard = "src/web/src/components/OpenItemDeliveryCard.tsx"
    private static let projectMerge = "src/web/src/lib/projectMerge.ts"
    private static let landingPolicy = "src/web/src/lib/landingPolicy.ts"
    private static let landingCheck = "src/web/src/lib/landingCheck.ts"
    private static let projectStart = "src/web/src/lib/projectStart.ts"
    private static let sharedProgress = "src/shared/src/project-progress.ts"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native landing page is one half of a "
                + "pair; if the web half moved, move this check with it rather than deleting it."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    private func assertSays(_ web: String, _ literal: String, in file: String,
                            line: UInt = #line) {
        XCTAssertTrue(web.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    /// Every literal the landing page adds, key for key, against the web's `LANDING_PAGE_COPY`.
    func testTheLandingPagesWordsAreTheWebsOwn() throws {
        let web = try source(Self.landingPage)
        let constants: [(String, String)] = [
            ("CHIP", LandingPageCopy.chip),
            ("RUN_BY_ORBIT", LandingPageCopy.runByOrbit),
            ("LAND", LandingPageCopy.land),
            ("MERGE_ROUND", LandingPageCopy.mergeRound),
            ("INTO_MAIN", LandingPageCopy.intoMain),
            ("LANDED", LandingPageCopy.landed),
            ("ALREADY_LANDED", LandingPageCopy.alreadyLanded),
            ("NOTHING_TO_LAND", LandingPageCopy.nothingToLand),
            ("HANDLED", LandingPageCopy.handled),
            ("DECLINED", LandingPageCopy.declined),
            ("CANCELLED", LandingPageCopy.cancelled),
            ("DELETED", LandingPageCopy.deleted),
            ("MERGED_INTO", LandingPageCopy.mergedInto),
            ("NOW_ON", LandingPageCopy.nowOn),
            ("LANDED_ON", LandingPageCopy.landedOn),
            ("ALREADY_ON", LandingPageCopy.alreadyOn),
            ("NOT_LANDED", LandingPageCopy.notLanded),
            ("NOT_MERGED", LandingPageCopy.notMerged),
            ("READY", LandingPageCopy.ready),
            ("PASSED_CHECK", LandingPageCopy.passedCheck),
            ("PASSED_ON_THE_TREE", LandingPageCopy.passedOnTheTree),
            ("LANDED_EXACTLY", LandingPageCopy.landedExactly),
            ("AS_A_MERGE_COMMIT", LandingPageCopy.asAMergeCommit),
            ("BY_FAST_FORWARD", LandingPageCopy.byFastForward),
            ("AUTOMATICALLY", LandingPageCopy.automatically),
            ("BY_YOU", LandingPageCopy.byYou),
            ("QUEUED", LandingPageCopy.queued),
            ("CANCELLING", LandingPageCopy.cancelling),
            ("TIMED_OUT", LandingPageCopy.timedOut),
            ("UPDATE_UNAVAILABLE", LandingPageCopy.updateUnavailable),
            ("TASK_ACCEPTANCE", LandingPageCopy.taskAcceptance),
            ("MERGE_CHECK", LandingPageCopy.mergeCheck),
            ("RUNNING", LandingPageCopy.running),
            ("CHECKS_FAILED", LandingPageCopy.checksFailed),
            ("EXIT", LandingPageCopy.exit),
            ("AFTER", LandingPageCopy.after),
            ("ON_THE_COMBINED_TREE", LandingPageCopy.onTheCombinedTree),
            ("NOTHING_PUSHED_CLAUSE", LandingPageCopy.nothingPushedClause),
            ("STOPPED_WITH_AN_ERROR", LandingPageCopy.stoppedWithAnError),
            ("COULD_NOT_MERGE", LandingPageCopy.couldNotMerge),
            ("CONFLICT", LandingPageCopy.conflict),
            ("STOPPED_NOT_LANDED", LandingPageCopy.stoppedNotLanded),
            ("CHECKS_TIMED_OUT", LandingPageCopy.checksTimedOut),
            ("TOOK_IT_AT", LandingPageCopy.tookItAt),
            ("STOPPED_AT", LandingPageCopy.stoppedAt),
            ("THE_RUNNER", LandingPageCopy.theRunner),
            ("RUNNER", LandingPageCopy.runner),
            ("NO_REPORT_FOR", LandingPageCopy.noReportFor),
            ("NO_REPORT_FROM", LandingPageCopy.noReportFrom),
            ("SINCE", LandingPageCopy.since),
            ("LIMIT", LandingPageCopy.limit),
            ("NOTHING_WAS_PUSHED", LandingPageCopy.nothingWasPushed),
            ("MAY_HAVE_BEEN_PUSHED", LandingPageCopy.mayHaveBeenPushed),
            ("NOTHING_PUSHED_SENTENCE", LandingPageCopy.nothingPushedSentence),
            ("MAY_HAVE_PUSHED_SENTENCE", LandingPageCopy.mayHavePushedSentence),
            ("OPEN_TASK", LandingPageCopy.openTask),
            ("OPEN_SOURCE_SESSION", LandingPageCopy.openSourceSession),
            ("OPEN_COORDINATOR", LandingPageCopy.openCoordinator),
            ("OPEN_COORDINATOR_LINK", LandingPageCopy.openCoordinatorLink),
            ("REVIEW_CARD", LandingPageCopy.reviewCard),
            ("STOP_LANDING", LandingPageCopy.stopLanding),
            ("CANCEL_MERGE", LandingPageCopy.cancelMerge),
            ("ABANDON", LandingPageCopy.abandon),
            ("RETRY", LandingPageCopy.retry),
            ("RERUN_THE_CHECK", LandingPageCopy.rerunTheCheck),
            ("BEFORE_PUSH_ONLY", LandingPageCopy.beforePushOnly),
            ("CANCEL_BEFORE_PUSH", LandingPageCopy.cancelBeforePush),
            ("ENDS_NOTHING_PUSHED", LandingPageCopy.endsNothingPushed),
            ("ENDS_MAY_HAVE_PUSHED", LandingPageCopy.endsMayHavePushed),
            ("STOP_FAILED", LandingPageCopy.stopFailed),
            ("CANCEL_FAILED", LandingPageCopy.cancelFailed),
            ("ABANDON_FAILED", LandingPageCopy.abandonFailed),
            ("RETRY_FAILED", LandingPageCopy.retryFailed),
            ("RERUN_FAILED", LandingPageCopy.rerunFailed),
            ("RERUN_END", LandingPageCopy.rerunEnd),
            ("ABANDON_END", LandingPageCopy.abandonEnd),
            ("NO_RETRY_MERGE", LandingPageCopy.noRetryMerge),
            ("LEGACY_PUSH_VARIANT", LandingPageCopy.legacyPushVariant),
            ("LOADING_LANDING", LandingPageCopy.loadingLanding),
            ("LOADING_LOG", LandingPageCopy.loadingLog),
            ("LOG_UNAVAILABLE", LandingPageCopy.logUnavailable),
            ("LOG_EMPTY", LandingPageCopy.logEmpty),
            ("SHOW_MORE", LandingPageCopy.showMore),
            ("LOG", LandingPageCopy.log),
            ("OLDER_ATTEMPTS_HIDDEN", LandingPageCopy.olderAttemptsHidden),
            ("DECISIONS_THE_COORDINATOR", LandingPageCopy.decisionsTheCoordinator),
        ]
        for (key, copy) in constants {
            assertSays(web, "\(key): '\(copy)',", in: Self.landingPage)
        }
        // The templates, in the web's own spelling.
        assertSays(web, "`Task acceptance exited ${code} (expected ${expected}) on the combined tree`",
                   in: Self.landingPage)
        assertSays(web, "`May have been pushed — it reported starting the push at ${time}, then went silent.`",
                   in: Self.landingPage)
        assertSays(web, "`${bytes} bytes omitted`", in: Self.landingPage)
        // §2.7a: a RUNNING attempt four seconds, a queued one fifteen, and nothing once settled.
        assertSays(web, "return landing.currentAttempt?.state === 'RUNNING' ? 4_000 : 15_000;",
                   in: Self.landingPage)
        XCTAssertEqual(LandingPageCopy.taskAcceptanceExited("1", expected: "0"),
                       "Task acceptance exited 1 (expected 0) on the combined tree")
        XCTAssertEqual(LandingPageCopy.bytesOmitted(4_096), "4096 bytes omitted")
    }

    /// The Landings row's and window's words (owner 2026-10-27, board docs/mocks/landings-one-window)
    /// and the source session's derived label.
    func testTheLandingsRowsAndWindowsAndSourceLabelsWordsAreTheWebsOwn() throws {
        let web = try source(Self.sessionProjects)
        for (key, copy) in [("TITLE", SessionLandingsCopy.title),
                            ("WAITING", SessionLandingsCopy.waiting),
                            ("IN_FLIGHT", SessionLandingsCopy.inFlight),
                            ("LANDED", SessionLandingsCopy.landed),
                            ("MERGED_INTO", SessionLandingsCopy.mergedInto),
                            ("TODAY", SessionLandingsCopy.today),
                            ("NOTHING_LANDED_TODAY", SessionLandingsCopy.nothingLandedToday),
                            ("NOW", SessionLandingsCopy.now),
                            ("ORBIT_RUNS_THESE_LANDINGS", SessionLandingsCopy.orbitRunsTheseLandings)] {
            assertSays(web, "\(key): '\(copy)',", in: Self.sessionProjects)
        }
        for (key, copy) in [("LANDING", SessionLandingsCopy.landing),
                            ("ON", SessionLandingsCopy.on),
                            ("NOTHING_TO_LAND", SessionLandingsCopy.sourceNothingToLand),
                            ("CHECKS_FAILED", SessionLandingsCopy.checksFailed),
                            ("CONFLICT", SessionLandingsCopy.conflict),
                            ("ERROR", SessionLandingsCopy.error),
                            ("QUEUED", SessionLandingsCopy.queued),
                            ("RUNNING", SessionLandingsCopy.running)] {
            assertSays(web, "\(key): '\(copy)',", in: Self.sessionProjects)
        }
        // The row's count sentence: a count of 0 is left out, today's two share one `today`, and all
        // four at 0 is `Nothing landed today` — the web's own expression, and the same sentences here.
        assertSays(web, "const today = [ "
                   + "counts.landed > 0 ? `${counts.landed} ${SESSION_LANDINGS_COPY.LANDED}` : null, "
                   + "counts.merged > 0 ? `${counts.merged} ${SESSION_LANDINGS_COPY.MERGED_INTO} ${main}` : null, "
                   + "].filter(Boolean).join(' · ');",
                   in: Self.sessionProjects)
        assertSays(web, "today ? `${today} ${SESSION_LANDINGS_COPY.TODAY}` : null,", in: Self.sessionProjects)
        assertSays(web, "return parts.length > 0 ? parts.join(' · ') : SESSION_LANDINGS_COPY.NOTHING_LANDED_TODAY;",
                   in: Self.sessionProjects)
        XCTAssertEqual(SessionProjectLandings.countLine(waiting: 1, inFlight: 1, landed: 3, merged: 1),
                       "1 waiting for a decision · 1 in flight · 3 landed · 1 merged into main today")
        XCTAssertEqual(SessionProjectLandings.countLine(waiting: 0, inFlight: 0, landed: 0, merged: 0),
                       "Nothing landed today")
        // The window's days are the session list's own sections, and a merge is joined with its
        // round's landing session by `landingSessionId`, both ids read in one spelling first (the
        // record's comes as a UUID, the row's as base62): here `PublicID.storageKey`.
        assertSays(web, "const days = sessionTimeSections(settled, { pinnedFirst: false, now: opts.now })",
                   in: Self.sessionProjects)
        assertSays(web, "const sessionKey = (id: string): string => routeId(id) ?? id;", in: Self.sessionProjects)
        assertSays(web, "const record = bySession.get(sessionKey(row.id)) ?? null;", in: Self.sessionProjects)
        XCTAssertEqual(SessionTimeGrouping.bucketTitles, ["Today", "Yesterday", "2–7 days ago", "8–30 days ago", "Older"])
        // A task segment is named by its task: the server's `Land · ` comes off.
        assertSays(web, "const prefix = `${LANDING_PAGE_COPY.LAND} · `;", in: Self.sessionProjects)
        XCTAssertEqual(SessionProjectLandings.taskName("Land · Ledger migration order"), "Ledger migration order")
        // The Landings group, its Earlier fold and its 24-hour window are gone from the web too.
        for gone in ["landingGroup(", "LANDINGS_SETTLED_WINDOW_MS", "landingEarlierLine(", "EARLIER: 'Earlier'"] {
            XCTAssertFalse(web.contains(gone), "\(Self.sessionProjects) still has \(gone)")
        }
        // The window drawn as a chat (owner 2026-11-02): a day's rows sent within ten minutes of the one
        // before are one group of messages, one avatar — the web's gap and comparison, and the same here.
        assertSays(web, "export const LANDINGS_GROUP_GAP_MS = 10 * 60 * 1000;", in: Self.sessionProjects)
        assertSays(web, "if (last && Number.isFinite(last.at) && Number.isFinite(row.at) "
                   + "&& row.at - last.at <= LANDINGS_GROUP_GAP_MS) {", in: Self.sessionProjects)
        XCTAssertEqual(SessionProjectLandings.groupGap * 1000, 10 * 60 * 1000)
    }

    /// The entrances (owner 2026-10-19, 方案 A): `Open landing ›`, the grey sentence, `All jobs ›`,
    /// and the merge card's `+N job queued`.
    func testTheLandingEntrancesWordsAreTheWebsOwn() throws {
        let web = try source(Self.panorama)
        assertSays(web, "LANDING_OPEN = '\(LandingPageCopy.openLanding)';", in: Self.panorama)
        assertSays(web, "LANDING_NO_PAGE = '\(LandingPageCopy.noLandingPage)';", in: Self.panorama)
        assertSays(web, "LANDING_ALL_JOBS = '\(LandingPageCopy.allJobs)';", in: Self.panorama)
        XCTAssertEqual(LandingPageCopy.moreJobsQueued(3), "+2 jobs queued")
        XCTAssertEqual(LandingPageCopy.moreJobsQueued(2), "+1 job queued")
        XCTAssertNil(LandingPageCopy.moreJobsQueued(1))
        let merge = try source(Self.projectMerge)
        assertSays(merge, "return `+${others} job${others === 1 ? '' : 's'} queued`;",
                   in: Self.projectMerge)
        assertSays(merge, "if (promotion?.landingSessionId) return promotion.landingSessionId;",
                   in: Self.projectMerge)
        // The entry's two answers are the link's own words.
        XCTAssertEqual(LandingEntry.link("s").label, LandingPageCopy.openLanding)
        XCTAssertEqual(LandingEntry.noPage.label, LandingPageCopy.noLandingPage)
    }

    /// The owner card's landing doors — their labels, consequences and J12's push half.
    func testTheOwnerCardsLandingDoorsAreTheWebsOwn() throws {
        let web = try source(Self.progressStatus)
        assertSays(web, "OPEN_LANDING: '\(ExceptionCards.openLanding)',", in: Self.progressStatus)
        assertSays(web, "ABANDON: '\(ExceptionCards.abandon)',", in: Self.progressStatus)
        for consequence in ExceptionCards.actionConsequences.values {
            // The map's one-line consequences, each the browser's own sentence.
            assertSays(web, consequence, in: Self.progressStatus)
        }
        assertSays(web, "export const ABANDON_MAY_HAVE_PUSHED = '\(ExceptionCards.abandonMayHavePushed)';",
                   in: Self.progressStatus)
        assertSays(web, "export const ABANDON_FAILED = '\(ExceptionCards.abandonFailed)';",
                   in: Self.progressStatus)
        // §4.6 X-E5: escalated at birth, its heading counts the claim's silence.
        assertSays(web, "'Now yours — no report from the runner'", in: Self.progressStatus)
        assertSays(web, "`Now yours — no report from the runner for ${silent}m`",
                   in: Self.progressStatus)
        assertSays(web, "`Owner: you · ${waited}`", in: Self.progressStatus)
    }

    /// The task page's Landing section: the badge words, `generation N`, `stopped while …`, and the
    /// six fact rows.
    func testTheTaskPagesLandingWordsAreTheWebsOwn() throws {
        let web = try source(Self.landTaskStatus)
        for (state, label) in TaskLandingCopy.labels {
            assertSays(web, "\(state): '\(label)',", in: Self.landTaskStatus)
        }
        assertSays(web, "generation {job.generation}", in: Self.landTaskStatus)
        assertSays(web, "`stopped while ${step}`", in: Self.landTaskStatus)
        assertSays(web, "Task {taskStatus}", in: Self.landTaskStatus)
        assertSays(web, "`On ${main}`", in: Self.landTaskStatus)
        assertSays(web, "Waiting to land: the landing has not been queued yet", in: Self.landTaskStatus)
        assertSays(web, "by an existing receipt.", in: Self.landTaskStatus)
        for label in [TaskLandingCopy.targetLabel, TaskLandingCopy.queueWaitLabel,
                      TaskLandingCopy.queuedLabel, TaskLandingCopy.startedLabel,
                      TaskLandingCopy.heartbeatLabel, TaskLandingCopy.finishedLabel] {
            assertSays(web, "<dt>\(label)</dt>", in: Self.landTaskStatus)
        }
        assertSays(web, "data-liveness=\"LEGACY\"", in: Self.landTaskStatus)
        let panorama = try source(Self.panorama)
        assertSays(panorama, "REPORTS_ONLY_BETWEEN_STEPS", in: Self.panorama)
        XCTAssertEqual(TaskLandingCopy.reportsOnlyBetweenSteps, ProjectPage.landingReportsOnlyBetweenSteps)
    }

    /// The X-E5 card's three lease rows and footer, and the merge card's cancelling words.
    func testTheXE5LeaseRowsAndTheCancellingWordsAreTheWebsOwn() throws {
        let web = try source(Self.progressStatus)
        for label in [ExceptionCards.landingFactLabel, ExceptionCards.runnerFactLabel,
                      ExceptionCards.stepFactLabel] {
            assertSays(web, "<FactRow label=\"\(label)\">", in: Self.progressStatus)
        }
        assertSays(web, "const generation = lease.generation != null ? `generation ${lease.generation}` : null;",
                   in: Self.progressStatus)
        assertSays(web, "reported ? `last report ${reported}` : null",
                   in: Self.progressStatus)
        assertSays(web, "expired ? `lease expired ${expired}` : null",
                   in: Self.progressStatus)
        assertSays(web, "lease.runner ?? 'The runner'", in: Self.progressStatus)
        assertSays(web, "lease.claimGeneration != null ? `claim ${lease.claimGeneration}` : null",
                   in: Self.progressStatus)
        // The round's M is the job kind's (§7.2 V6), never the lease's `checkCount`.
        assertSays(web, "const round = lease.round != null ? landingRoundClause(lease.round, lease.jobKind) : null;",
                   in: Self.progressStatus)
        // The item is escalated at birth: the footer says the wait alone.
        assertSays(web, "if (row.kind === 'LANDING_LEASE_EXPIRED') return `Owner: you · ${waited}`;",
                   in: Self.progressStatus)
        // The hand-close door is the same kind's (web `HAND_CLOSABLE_KINDS`).
        assertSays(web, "'LANDING_LEASE_EXPIRED',", in: Self.progressStatus)
        assertSays(web, "'DELIVERY_REVIEW',", in: Self.progressStatus)

        let merge = try source(Self.projectMerge)
        for (key, word) in [("CANCELLING_THE_MERGE", PromotionCards.cancellingTheMerge),
                            ("TOO_LATE_TO_CANCEL", PromotionCards.tooLateToCancel),
                            ("CANCEL_STOPS_SOON", PromotionCards.cancelStopsSoon),
                            ("CANCEL_MAY_STILL_MERGE", PromotionCards.cancelMayStillMerge),
                            ("CANCEL_REQUESTED", PromotionCards.cancelRequestedLabel),
                            ("STOP_REQUESTED", PromotionCards.stopRequestedClause),
                            ("RERUN_THE_CHECK", PromotionCards.rerunTheCheck),
                            ("RERUN_CHECK_REASON", LandingPageCopy.rerunCheckReason),
                            ("RERUN_LANDING_CHECK_REASON", LandingPageCopy.rerunLandingCheckReason),
                            ("ABANDON", PromotionCards.abandon)] {
            assertSays(merge, "export const \(key) = '\(word)';", in: Self.projectMerge)
        }
    }

    /// "round N of M": M is the most rounds one claim of the job's kind can run (§7.2 V6), the same
    /// number on both ends, and only a task's landing names it.
    func testTheRoundsPerClaimAreTheWebsOwn() throws {
        let shared = try source(Self.sharedProgress)
        assertSays(shared, "export const LAND_TASK_ROUNDS_PER_CLAIM = \(ProjectPage.landTaskRoundsPerClaim);",
                   in: Self.sharedProgress)
        XCTAssertEqual(ProjectPage.landTaskRoundsPerClaim, 3)
        let panorama = try source(Self.panorama)
        assertSays(panorama, "return kind === 'LAND_TASK' ? `${LANDING_LIVENESS_WORDS.ROUND} ${round} "
                   + "${LANDING_LIVENESS_WORDS.OF} ${LAND_TASK_ROUNDS_PER_CLAIM}` : `${LANDING_LIVENESS_WORDS.ROUND} ${round}`;",
                   in: Self.panorama)
        XCTAssertEqual(ProjectPage.landingRoundClause(2, kind: "LAND_TASK"), "round 2 of 3")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: "CHECK_PROMOTION"), "round 1")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: "LAND_PROMOTION"), "round 1")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: nil), "round 1")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: ""), "round 1")
    }

    /// The results that give the status card its red ✕ head are the web's three, read from the
    /// attempt's state; and the budget bar is the same fraction on both (the step's milliseconds over
    /// the budget's, which the web writes with the budget times 1000).
    func testTheFailureStatesAndTheBudgetFractionAreTheWebsOwn() throws {
        let web = try source(Self.landingPage)
        let states = LandingPageCopy.failureStates.map { "'\($0)'" }.joined(separator: ", ")
        assertSays(web, "export const LANDING_FAILURE_STATES: readonly string[] = [\(states)];", in: Self.landingPage)
        assertSays(web, "stoppedOnFailure: LANDING_FAILURE_STATES.includes(attempt.state),", in: Self.landingPage)
        assertSays(web, "Math.max(0, Math.min(1, (elapsedAt - stepStart) / (attempt.check.budgetSeconds * 1_000)))",
                   in: Self.landingPage)
        let panorama = try source(Self.panorama)
        assertSays(panorama, "failed ? 'cross' : 'spinner'", in: Self.panorama)
    }

    /// The delivery card's third link.
    func testTheDeliveryCardsLandingLinkIsTheWebsOwn() throws {
        let web = try source(Self.deliveryCard)
        assertSays(web, OpenItemDeliveryCard.openLanding, in: Self.deliveryCard)
        XCTAssertEqual(OpenItemDeliveryCard.openLanding, "Open the landing ↗")
    }

    /// The window's 90-second read guard and its cards' cadence are the same numbers as the web's; a
    /// cadence that drifted would poll a landing the other client leaves alone.
    func testTheCadencesAndReadGuardsMatchTheWeb() throws {
        let web = try source(Self.landingPage)
        assertSays(web, "const LEASE_STALE_MS = 90_000;", in: Self.landingPage)
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        XCTAssertTrue(LandingPageCopy.readUnavailable(now: now,
                                                      updatedAt: now.addingTimeInterval(-91), failed: false))
        XCTAssertFalse(LandingPageCopy.readUnavailable(now: now,
                                                       updatedAt: now.addingTimeInterval(-89), failed: false))
        XCTAssertTrue(LandingPageCopy.readUnavailable(now: now, updatedAt: nil, failed: true))
        assertSays(web, "export function landingRefetchMs(", in: Self.landingPage)
        // The task page's cadence: 4 s running, 15 s queued (the same two numbers).
        let running = TaskIntegrationView(state: "RUNNING", landTask: LandTaskIntegrationView(
            jobId: "j", state: "RUNNING", targetRef: "r"))
        XCTAssertEqual(TaskLandingCopy.refetchInterval(running), 4)
        let queued = TaskIntegrationView(state: "QUEUED")
        XCTAssertEqual(TaskLandingCopy.refetchInterval(queued), 15)
        XCTAssertNil(TaskLandingCopy.refetchInterval(TaskIntegrationView(state: "ON_UPSTREAM")))
    }

    // MARK: - Agent-First Landing 3-Client Copy Parity (§11.1–11.4, §12 Phase 3)

    /// Settings → `LANDING` copy locked byte-for-byte against `src/web/src/lib/landingPolicy.ts`.
    func testAgentFirstLandingSettingsCopyMatchesWebByteForByte() throws {
        let web = try source(Self.landingPolicy)
        let pairs: [(String, String)] = [
            ("SECTION", LandingSettingsCopy.sectionTitle),
            ("TARGET", LandingSettingsCopy.target),
            ("TARGET_HINT", LandingSettingsCopy.targetHint),
            ("TRANSPORT_DIRECT_PR", LandingSettingsCopy.transportDirectOrPr),
            ("TRANSPORT_GITHUB_PR", LandingSettingsCopy.transportGithubPr),
            ("TRANSPORT_PUSH_AS_ME", LandingSettingsCopy.transportPushAsMe),
            ("AUTHORITY_AUTOMATIC", LandingSettingsCopy.authorityAutomatic),
            ("AUTHORITY_ASK_OWNER", LandingSettingsCopy.authorityAskMe),
            ("AUTHORITY_AUTOMATIC_HINT", LandingSettingsCopy.authorityAutomaticHint),
            ("AUTHORITY_ASK_OWNER_HINT", LandingSettingsCopy.authorityAskMeHint),
            ("POLICY_LABEL", LandingSettingsCopy.landingPolicy),
            ("YOUR_POLICY", LandingSettingsCopy.yourPolicyBadge),
            ("CONFIRMED_AT_START", LandingSettingsCopy.confirmedAtStart),
            ("UNCONFIRMED_DRAFT", LandingSettingsCopy.draftPolicyBadge),
            ("EDIT_POLICY", LandingSettingsCopy.editPolicy),
            ("DONE_EDITING", LandingSettingsCopy.doneEditing),
            ("POLICY_PLACEHOLDER", LandingSettingsCopy.policyPlaceholder),
            ("POLICY_HINT", LandingSettingsCopy.policyWikiHint),
            ("HARD_GUARDRAILS", LandingSettingsCopy.hardGuardrails),
            ("HARD_GUARDRAILS_HINT", LandingSettingsCopy.hardGuardrailsHint),
            ("HARD_GUARDRAILS_NONE", LandingSettingsCopy.hardGuardrailsNone),
            ("GUARDRAIL_REQUIRE_PR", LandingSettingsCopy.requireGithubPr),
            ("GUARDRAIL_ADD_COMMAND", LandingSettingsCopy.addShellGuardrail),
            ("GUARDRAIL_NAME_PLACEHOLDER", LandingSettingsCopy.guardrailNamePlaceholder),
            ("GUARDRAIL_COMMAND_PLACEHOLDER", LandingSettingsCopy.guardrailCommandPlaceholder),
            ("GUARDRAIL_REMOVE", LandingSettingsCopy.removeGuardrail),
            ("LEGACY_MERGE_CHECK_NOTE", LandingSettingsCopy.legacyGuardrailNote),
        ]
        for (key, value) in pairs {
            assertSays(web, "\(key): '\(value)',", in: Self.landingPolicy)
        }
        assertSays(web, "INTO_BRANCH: (branch: string = DEFAULT_MAIN_BRANCH): string => `Into ${branch}`,", in: Self.landingPolicy)
        XCTAssertEqual(LandingSettingsCopy.intoTarget("main"), "Into main")
        assertSays(web, "HARD_GUARDRAILS_COUNT: (count: number): string => `${count} ${count === 1 ? 'guardrail' : 'guardrails'}`,", in: Self.landingPolicy)
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(0), "None")
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(1), "1 guardrail")
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(3), "3 guardrails")
    }

    /// Start Card Landing Policy & `LANDING_POLICY_CHANGE` owner request copy locked byte-for-byte.
    func testAgentFirstStartCardAndPolicyChangeCopyMatchesWebByteForByte() throws {
        let web = try source(Self.landingPolicy)
        let startPairs: [(String, String)] = [
            ("COMES_TO_YOU_POLICY", StartPolicyCopy.comesToYouBody),
            ("LANDS_INTO", StartPolicyCopy.landsInto),
            ("AUTHORITY_AUTOMATIC_VALUE", StartPolicyCopy.automaticWhenPolicyPasses),
            ("AUTHORITY_ASK_OWNER_VALUE", StartPolicyCopy.askMeBeforeMerging),
            ("LANDING_POLICY", StartPolicyCopy.landingPolicy),
            ("POLICY_PROPOSED", StartPolicyCopy.proposed),
            ("POLICY_CUSTOM", StartPolicyCopy.custom),
            ("POLICY_NONE", StartPolicyCopy.none),
            ("POLICY_EDITOR_HINT", StartPolicyCopy.proposedHint),
            ("POLICY_PLACEHOLDER", StartPolicyCopy.policyPlaceholder),
            ("SEALS_LANDING_POLICY", StartPolicyCopy.sealsLandingPolicy),
        ]
        for (key, value) in startPairs {
            assertSays(web, "\(key): '\(value)',", in: Self.landingPolicy)
        }
        XCTAssertEqual(StartPolicyCopy.intoTarget("release"), "Into release")
        assertSays(web, "`Grounded in ${count} verified Repo Wiki ${count === 1 ? 'guide' : 'guides'}`", in: Self.landingPolicy)
        XCTAssertEqual(StartPolicyCopy.groundedInWiki(1), "Grounded in 1 verified Repo Wiki guide")
        XCTAssertEqual(StartPolicyCopy.groundedInWiki(4), "Grounded in 4 verified Repo Wiki guides")

        let changePairs: [(String, String)] = [
            ("TAG", LandingPolicyChangeCopy.tag),
            ("PRIMARY", LandingPolicyChangeCopy.apply),
            ("DECLINE", LandingPolicyChangeCopy.decline),
            ("KEEP", LandingPolicyChangeCopy.keep),
            ("CHAT", LandingPolicyChangeCopy.chat),
            ("DECLINE_PLACEHOLDER", LandingPolicyChangeCopy.declinePlaceholder),
            ("CURRENT_POLICY", LandingPolicyChangeCopy.currentPolicy),
            ("PROPOSED_POLICY", LandingPolicyChangeCopy.proposedPolicy),
            ("PROPOSED_AUTHORITY", LandingPolicyChangeCopy.proposedAuthority),
            ("PROPOSED_GUARDRAILS", LandingPolicyChangeCopy.proposedGuardrails),
            ("NO_PREVIOUS_POLICY", LandingPolicyChangeCopy.noPreviousPolicy),
            ("FOOT", LandingPolicyChangeCopy.foot),
            ("STALE", LandingPolicyChangeCopy.stale),
            ("APPLIED", LandingPolicyChangeCopy.applied),
            ("DECLINED", LandingPolicyChangeCopy.declined),
        ]
        for (key, value) in changePairs {
            assertSays(web, "\(key): '\(value)',", in: Self.landingPolicy)
        }
    }

    /// Inline Coordinator Chat Landing Card & Landings Window Receipts copy locked byte-for-byte.
    func testAgentFirstInlineLandingAndReceiptCopyMatchesWebByteForByte() throws {
        let web = try source(Self.landingPolicy)
        let pairs: [(String, String)] = [
            ("TOOL_LABEL", InlineLandingCopy.landingSubmitTitle),
            ("OPEN_LANDINGS", InlineLandingCopy.openLandings),
            ("LANDINGS", InlineLandingCopy.landings),
            ("EXPAND", InlineLandingCopy.expand),
            ("COLLAPSE", InlineLandingCopy.collapse),
            ("TRANSCRIPT", InlineLandingCopy.transcriptLink),
            ("LOG", InlineLandingCopy.logLink),
            ("WATCH", InlineLandingCopy.watchLink),
            ("REPORT", InlineLandingCopy.reportLink),
            ("NOTES", InlineLandingCopy.notesLink),
            ("SCREENSHOT", InlineLandingCopy.screenshotLink),
            ("PR", InlineLandingCopy.prLink),
            ("VIEW_DIFF", InlineLandingCopy.viewDiff),
            ("OPEN_TASK_SESSION", InlineLandingCopy.openTaskSession),
            ("CANCEL", InlineLandingCopy.cancel),
            ("CANCEL_LANDING", InlineLandingCopy.cancelLanding),
            ("NOT_NOW", InlineLandingCopy.notNow),
            ("LANDING_BLOCKED", InlineLandingCopy.landingBlocked),
            ("LANDING_BLOCKED_AGENT", InlineLandingCopy.landingBlockedAgent),
            ("LANDING_BLOCKED_SHELL", InlineLandingCopy.landingBlockedShell),
            ("LANDING_BLOCKED_CONFLICT", InlineLandingCopy.landingBlockedConflict),
            ("AWAITING_APPROVAL", InlineLandingCopy.awaitingYourApproval),
            ("GATE_PASSED", InlineLandingCopy.gatePassed),
            ("HIGH_RISK_DIFF", InlineLandingCopy.highRiskDiff),
            ("WIKI_TRAP_MATCHED", InlineLandingCopy.wikiTrapMatched),
            ("FIXING_IN_AUTHOR", InlineLandingCopy.fixingInAuthorSession),
            ("POLICY_AGENT_INDEPENDENT", InlineLandingCopy.policyAgentIndependentGate),
            ("POLICY_AGENT_TURN1", InlineLandingCopy.policyAgentTurn1Plan),
            ("POLICY_AGENT_TURN2", InlineLandingCopy.policyAgentTurn2SignOff),
            ("POLICY_AGENT_ESCALATED", InlineLandingCopy.policyAgentEscalatedDepth),
            ("INTENTIONALLY_SKIPPED", InlineLandingCopy.intentionallySkippedHeader),
            ("SMART_CATCH_UP", InlineLandingCopy.smartCatchUpTitle),
            ("LIVENESS_HEALTHY_FULL", InlineLandingCopy.livenessHealthyReceipt),
            ("LIVENESS_HEALTHY", InlineLandingCopy.livenessHealthy),
            ("QUIET_BADGE", InlineLandingCopy.badgeQuiet),
            ("SHELL_BADGE", InlineLandingCopy.badgeShell),
            ("AGENT_BADGE", InlineLandingCopy.badgeAgent),
            ("GITHUB_BADGE", InlineLandingCopy.badgeGithub),
            ("REUSED_BADGE", InlineLandingCopy.badgeReused),
            ("VERIFIER_LIVE", InlineLandingCopy.readOnlyVerifierLive),
            ("PREPARE", InlineLandingCopy.stagePrepare),
            ("PLAN", InlineLandingCopy.stagePlan),
            ("VERIFY", InlineLandingCopy.stageVerify),
            ("JUDGE", InlineLandingCopy.stageJudge),
            ("LAND", InlineLandingCopy.stageLand),
            ("APPROVE", InlineLandingCopy.stageApprove),
        ]
        for (key, value) in pairs {
            assertSays(web, "\(key): '\(value)',", in: Self.landingPolicy)
        }
        // Template parity
        XCTAssertEqual(InlineLandingCopy.mergeInto("main"), "Merge into main")
        XCTAssertEqual(InlineLandingCopy.landingIntoTitle("main", taskCount: 3, batched: true), "Landing into main · 3 tasks batched")
        XCTAssertEqual(InlineLandingCopy.landingIntoTitle("main", taskCount: 1, batched: false), "Landing into main · 1 task")
        XCTAssertEqual(InlineLandingCopy.landedIntoTitle("main", sha: "8a4f2c1999", taskCount: 3), "Landed into main · 8a4f2c1 · 3 tasks")
        XCTAssertEqual(InlineLandingCopy.readyToMergeTitle("main", taskCount: 2), "Ready to merge into main · 2 tasks")
        XCTAssertEqual(InlineLandingCopy.readyForApprovalTitle("main"), "Ready for your approval · main")
        XCTAssertEqual(InlineLandingCopy.quietLabel(seconds: 900), "Quiet for 15m")
        XCTAssertEqual(InlineLandingCopy.verifiedTree("8a4f2c1999"), "verified tree 8a4f2c1")
        XCTAssertEqual(InlineLandingCopy.verifiedEqualsLanded("8a4f2c1999"), "verified tree 8a4f2c1 == landed tree 8a4f2c1")
        XCTAssertEqual(InlineLandingCopy.allChecksVerified(count: 3, treeSha: "8a4f2c1999"), "All 3 checks verified on tree 8a4f2c1")
        assertSays(web, "`Merge into ${branch}`", in: Self.landingPolicy)
        assertSays(web, "`Ready for your approval · ${branch}`", in: Self.landingPolicy)
        assertSays(web, "`Quiet for ${Math.max(1, minutes)}m`", in: Self.landingPolicy)
        assertSays(web, "`verified tree ${sha7}`", in: Self.landingPolicy)
        assertSays(web, "`verified tree ${treeSha7} == landed tree ${landedTreeSha7}`", in: Self.landingPolicy)
        assertSays(web, "`All ${count} ${count === 1 ? 'check' : 'checks'} verified on tree ${sha7}`", in: Self.landingPolicy)
        assertSays(web, "`nothing pushed to ${branch}`", in: Self.landingPolicy)
    }

    /// Dead v1 landing-check controls and copy constants stay pruned from Web & Apple.
    func testDeadV1LandingControlsAndCopyStayPruned() throws {
        let check = try source(Self.landingCheck)
        for pruned in ["LANDING_MODE_COPY", "LANDING_CHECK_ORIGIN_COPY", "CHANGES_COPY", "TASK_EXEMPT_COPY",
                       "Timeout (seconds)", "Uses merge check", "Who can set it", "Set at start"] {
            XCTAssertFalse(check.contains(pruned), "\(Self.landingCheck) still contains pruned v1 token \(pruned)")
        }
        let start = try source(Self.projectStart)
        for pruned in ["RUN_ESCALATE_AFTER", "RUN_ESCALATE_HINT", "RUN_MERGE_CHECK_TIMEOUT", "RUN_LANDING_CHECK_NOT_USED"] {
            XCTAssertFalse(start.contains(pruned), "\(Self.projectStart) still contains pruned v1 token \(pruned)")
        }
    }
}
