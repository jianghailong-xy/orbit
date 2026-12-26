import Foundation
import XCTest
@testable import OrbitKit

/// The screenshot this work started from: a wake a watch queued, drawn on iOS as a message the user
/// had typed — a raw UUID on the first line, the sentence saying a watch queued it, and the whole
/// JSON payload as the body, filling the phone. Nothing on either client read that text as anything
/// but prose, because nothing on this end read it at all.
///
/// These are the two halves of the fix: reading the message the delivery worker writes, and the card
/// the reading becomes. `WatchWakeCopyParityTests` is what holds the words to the browser's.
final class WatchWakeTests: XCTestCase {
    private typealias F = WatchFixture
    private let now = WatchFixture.now

    // MARK: reading the turn

    func testReadsAMatchWakeAndWhatChanged() throws {
        let wake = try XCTUnwrap(WatchWakeText.parse(F.matchWake()))
        XCTAssertEqual(wake.watchId, F.wakeWatchID)
        XCTAssertEqual(wake.kind, .matched)
        XCTAssertEqual(wake.generation, 1)
        XCTAssertEqual(wake.reason, F.wakeReason)
        XCTAssertEqual(wake.changedTargets,
                       [WatchWakeTarget(kind: .task, id: F.wakeTaskID, state: "SATISFIED", status: "FAILED")])
    }

    /// A CONTINUOUS watch's last wake puts a line between the head and the mark. The head is one
    /// line, not the first paragraph, so that extra sentence doesn't hide the whole wake.
    func testReadsTheLastWakeOfAContinuousBudget() throws {
        let reason = "ANY TASK_PROGRESS_AT_LEAST(5) 1/1; 2 crossings since 2026-09-14T11:58:40.000Z; wake 5 of 5"
        let wake = try XCTUnwrap(WatchWakeText.parse(
            F.matchWake(generation: 5, reason: reason, changed: [], last: true)))
        XCTAssertEqual(wake.generation, 5)
        XCTAssertEqual(wake.reason, reason)
        XCTAssertTrue(wake.changedTargets.isEmpty)
    }

    func testReadsTheThreeUnmatchedEnds() throws {
        XCTAssertEqual(WatchWakeText.parse(F.expiryWake())?.kind, .expired)
        for end in ["REVOKED", "UNRESOLVABLE"] {
            let wake = try XCTUnwrap(WatchWakeText.parse(F.endWake(end)), end)
            XCTAssertEqual(wake.kind.rawValue, end)
            // None of the three is a Match, so neither a generation nor a reason is claimed.
            XCTAssertNil(wake.generation, end)
            XCTAssertNil(wake.reason, end)
            XCTAssertTrue(wake.changedTargets.isEmpty, end)
        }
    }

    /// All three parts have to be there and agree, so a person quoting one of them keeps their own
    /// bubble — which is the whole reason the server writes the mark at all.
    func testLeavesAPersonTheirOwnBubbleWhenAnyPartIsMissingOrDisagrees() {
        let text = F.matchWake()
        // The head line alone: no payload.
        XCTAssertNil(WatchWakeText.parse(String(text.prefix(while: { $0 != "`" }))))
        XCTAssertNil(WatchWakeText.parse(
            text.replacingOccurrences(of: "This turn was queued by the watch", with: "I queued this")))
        // A payload naming another watch is not this turn's.
        XCTAssertNil(WatchWakeText.parse(F.matchWake(payloadWatchID: "another")))
        XCTAssertNil(WatchWakeText.parse("Orbit Watch is great\n\n\(F.fenced(["watchId": "x"]))"))
        XCTAssertNil(WatchWakeText.parse("look at what the watch said:\n\n\(text)"))
        XCTAssertNil(WatchWakeText.parse(""))
    }

    // MARK: the card it becomes

    func testTheCardNamesWhatHappenedAndWhyForEveryKind() throws {
        let titles = WatchWakeKind.allCases.map { WatchWakeCard.title($0) }
        XCTAssertEqual(titles, ["Watch triggered", "Watch expired", "Watch stopped: access lost",
                                "Watch stopped: every target is gone"])
        // Each end says, in its own words, that this session will not be woken by it again.
        for kind in WatchWakeKind.allCases where kind != .matched {
            let wake = WatchWake(watchId: "w", kind: kind, generation: nil, reason: nil, changedTargets: [])
            XCTAssertFalse(WatchWakeCard.why(wake).isEmpty, kind.rawValue)
        }
        let expired = try XCTUnwrap(WatchWakeText.parse(F.expiryWake()))
        XCTAssertEqual(WatchWakeCard.why(expired),
                       "Its deadline passed before its condition held. It will not wake this session again.")
        let revoked = try XCTUnwrap(WatchWakeText.parse(F.endWake("REVOKED")))
        XCTAssertEqual(WatchWakeCard.why(revoked),
                       "This account can no longer read one of its targets, so it reports nothing about them.")
        let unresolvable = try XCTUnwrap(WatchWakeText.parse(F.endWake("UNRESOLVABLE")))
        XCTAssertEqual(WatchWakeCard.why(unresolvable),
                       "Every target it watched was deleted, so its condition can never be decided.")
    }

    /// The Match's own account — `ALL TASK_DONE 2/2` — read back into the words a person waits in.
    func testTheCardReadsAMatchReasonInWords() throws {
        let done = try XCTUnwrap(WatchWakeText.parse(F.matchWake(reason: "ALL TASK_DONE 2/2")))
        XCTAssertEqual(WatchWakeCard.why(done), "2 of 2 done")
        let both = try XCTUnwrap(WatchWakeText.parse(F.matchWake()))
        XCTAssertEqual(WatchWakeCard.why(both), "2 of 3 finished · 1 of 3 failed")
        XCTAssertEqual(WatchWakeCard.describeReason("ALL SESSION_TURN_SETTLED 3/3"), "3 of 3 finished their turn")
        // A leaf of a later grammar is read in the browser's word for it.
        XCTAssertEqual(WatchWakeCard.describeReason("ALL SESSION_QUIESCENT 1/1"), "1 of 1 finished all their work")
        XCTAssertEqual(WatchWakeCard.describeReason("ANY TASK_NO_PROGRESS_FOR 1/3"), "1 of 3 stalled")
        // A reason in any other shape, or naming a leaf this build doesn't have, is shown as it is
        // rather than guessed at.
        XCTAssertEqual(WatchWakeCard.describeReason("because I said so"), "because I said so")
        XCTAssertEqual(WatchWakeCard.describeReason("ANY TASK_REOPENED 1/1"), "ANY TASK_REOPENED 1/1")
        // A Match with no reason at all still says something true.
        let bare = WatchWake(watchId: "w", kind: .matched, generation: 1, reason: nil, changedTargets: [])
        XCTAssertEqual(WatchWakeCard.why(bare), "Its condition held.")
    }

    func testTheCardNamesChangedTargetsAndCountsTheRest() throws {
        let many = (0..<7).map { F.change(id: "T\($0)", status: $0 == 0 ? "DONE" : nil) }
        let wake = try XCTUnwrap(WatchWakeText.parse(F.matchWake(changed: many)))
        let shown = WatchWakeCard.changes(wake)
        XCTAssertEqual(shown.shown.count, 5)
        XCTAssertEqual(shown.more, 2)
        XCTAssertEqual(WatchProjection.moreTargets(shown.more), "+2 more")
        // The status is the point of the line: what that target is NOW.
        XCTAssertEqual(WatchWakeCard.changedLine(shown.shown[0]), "Task T0 is now DONE")
        XCTAssertEqual(WatchWakeCard.changedLine(shown.shown[1]), "Task T1")
        // A title where this client holds one — a phone card full of ids names nothing.
        XCTAssertEqual(WatchWakeCard.changedLine(shown.shown[0], name: "Land the redirect fix"),
                       "Task Land the redirect fix is now DONE")
        // Where it holds none, the END of the id: the start of a UUIDv7 is the minute it was made in,
        // so the owner's phone read "Task 01a11e30" for a task every sibling of that minute shared.
        XCTAssertEqual(
            WatchWakeCard.changedLine(WatchWakeTarget(kind: .session, id: "01a11e30-5f2c-7d41-9b2e-8c3f4a5b6c7d",
                                                      status: "ENDED")),
            "Session 4a5b6c7d is now ENDED")
    }

    func testTheFoldSaysNobodyTypedItAndKeepsTheOriginalBehindIt() throws {
        let wake = try XCTUnwrap(WatchWakeText.parse(F.matchWake(generation: 3)))
        // When is on the line itself, so the fold says only who queued it.
        XCTAssertEqual(WatchWakeCard.meta(wake), "Queued by a watch, not typed by you · generation 3")
        // An end has no generation.
        let expired = try XCTUnwrap(WatchWakeText.parse(F.expiryWake()))
        XCTAssertEqual(WatchWakeCard.meta(expired), "Queued by a watch, not typed by you")
        XCTAssertEqual(OrbitL10n(.en).t(WatchWakeCard.rawSummary), "What the agent received")
        XCTAssertEqual(OrbitL10n(.en).t(WatchWakeCard.undelivered), "The session has not confirmed it received this.")
        XCTAssertEqual(OrbitL10n(.zhHans).t(WatchWakeCard.rawSummary), "智能体收到的内容")
        XCTAssertEqual(OrbitL10n(.zhHans).t(WatchWakeCard.undelivered), "会话尚未确认已收到此消息。")
    }

    /// Withdrawing a wake is not Cancel: nothing folds back into the composer and nothing sends it
    /// again, so the action says what it does and the confirmation it asks for says what follows.
    func testTheQueuedFootSaysWhatWithdrawingCosts() {
        let en = OrbitL10n(.en), zh = OrbitL10n(.zhHans)
        XCTAssertEqual(en.t(WatchWakeQueue.status), "Queued for next turn")
        XCTAssertEqual(en.t(WatchWakeQueue.withdraw), "Withdraw wake")
        XCTAssertEqual(en.t(WatchWakeQueue.consequence),
                       "If withdrawn, this session is not woken this time, and the watch won't send it again.")
        XCTAssertEqual(en.t(WatchWakeQueue.confirmTitle), "Withdraw this wake?")
        XCTAssertEqual(en.t(WatchWakeQueue.keep), "Keep it queued")
        for key in [WatchWakeQueue.status, WatchWakeQueue.withdraw, WatchWakeQueue.consequence,
                    WatchWakeQueue.confirmTitle, WatchWakeQueue.keep] {
            XCTAssertNotEqual(zh.t(key), en.t(key), key)
            XCTAssertNotEqual(zh.t(key), key, "\(key) has no Chinese")
        }
    }

    // MARK: the line the card became

    /// The screenshot this line answers (2026-10-09): one task done, drawn as a card between two halves
    /// of the agent's answer. As a line it is the task's name and how it came out, in the watch's eye.
    func testALoneTargetIsTheLinesNameAndItsStatusTheClosingWord() throws {
        let wake = try XCTUnwrap(WatchWakeText.parse(F.matchWake(changed: [F.change(id: "T1", status: "DONE")])))
        XCTAssertEqual(WatchWakeCard.lineName(wake, name: "Keep the question once it is answered"),
                       "Keep the question once it is answered")
        XCTAssertEqual(WatchWakeCard.lineName(wake), "Task T1", "no title held: its kind and id")
        XCTAssertEqual(WatchWakeCard.lineName(wake, name: ""), "Task T1", "an empty title is none")
        XCTAssertEqual(WatchWakeCard.lineStatus(wake), "DONE")
        XCTAssertFalse(WatchWakeCard.isFailed(wake), "done is no failure")
        // A lone target is the line itself: nothing of it stays out of the fold.
        XCTAssertTrue(WatchWakeCard.failures(wake).shown.isEmpty)
        XCTAssertEqual(OrbitL10n(.en).t(WatchWakeCard.details), "Details")
        XCTAssertEqual(OrbitL10n(.zhHans).t(WatchWakeCard.details), "详情")
    }

    /// The fixture's Match: one task FAILED. The line takes the error tone a failed job's line takes.
    func testAFailedTargetTakesTheErrorTone() throws {
        let wake = try XCTUnwrap(WatchWakeText.parse(F.matchWake()))
        XCTAssertTrue(WatchWakeCard.isFailed(wake))
        XCTAssertEqual(WatchWakeCard.lineStatus(wake), "FAILED")
        // A watch that ran out, or lost its targets, failed at nothing.
        for end in [F.expiryWake(), F.endWake("REVOKED"), F.endWake("UNRESOLVABLE")] {
            let ended = try XCTUnwrap(WatchWakeText.parse(end))
            XCTAssertFalse(WatchWakeCard.isFailed(ended), "\(ended.kind)")
            XCTAssertNil(WatchWakeCard.lineName(ended), "\(ended.kind) names no target")
            XCTAssertNil(WatchWakeCard.lineStatus(ended), "\(ended.kind) closes on no word")
        }
    }

    /// Several targets: counted on the line, the failures kept out of the fold — up to the card's
    /// count, with how many more.
    func testSeveralTargetsAreCountedAndTheirFailuresStayInView() throws {
        let changed = (0..<8).map { F.change(id: "T\($0)", status: $0 == 1 ? "DONE" : "FAILED") }
        let wake = try XCTUnwrap(WatchWakeText.parse(F.matchWake(changed: changed)))
        XCTAssertEqual(WatchWakeCard.lineName(wake, name: "ignored for several"), "8 tasks")
        XCTAssertEqual(WatchWakeCard.lineStatus(wake), "7 of 8 failed")
        let failures = WatchWakeCard.failures(wake)
        XCTAssertEqual(failures.shown.map(\.id), ["T0", "T2", "T3", "T4", "T5"])
        XCTAssertEqual(failures.more, 2)
        // None failed: nothing stays out, and the line closes on no word.
        let done = try XCTUnwrap(WatchWakeText.parse(F.matchWake(changed: [
            F.change(id: "T1", status: "DONE"), F.change(id: "T2", status: "DONE"),
        ])))
        XCTAssertTrue(WatchWakeCard.failures(done).shown.isEmpty)
        XCTAssertNil(WatchWakeCard.lineStatus(done))
    }

    // MARK: the card a watch reads as

    func testTheWatchingCardsRowsReadOffTheProjection() {
        let watch = F.watch(targets: F.tasks(7, met: 3), lastEvaluatedAt: F.ago(240))
        XCTAssertEqual(WatchProjection.progress(for: watch), "3 of 7 finished")
        XCTAssertEqual(WatchProjection.checked(for: watch, now: now), "checked 4m ago")
        XCTAssertEqual(WatchProjection.action(for: watch, observerTitle: "Coordinator: release"),
                       "Resume Coordinator: release")
        // The label is said once: under EXPIRES the deadline is a span, not a sentence repeating it.
        XCTAssertEqual(WatchProjection.expiresIn(for: watch, now: now), "in 1h")
        XCTAssertEqual(WatchProjection.expiresIn(for: F.watch(expiresAt: F.ago(-(3 * 3_600 + 20 * 60))),
                                                 now: now), "in 3h 20m")
        XCTAssertEqual(WatchProjection.expiresIn(for: F.watch(expiresAt: F.ago(5)), now: now), "now")
        // Nothing waits on an ended watch, so it has no deadline row to draw.
        XCTAssertNil(WatchProjection.expiresIn(for: F.watch(state: "EXPIRED", expiresAt: F.ago(60)), now: now))
        XCTAssertEqual(WatchProjection.checked(for: F.watch(lastEvaluatedAt: nil), now: now), "never checked")
        // A watch nobody is resuming says so rather than naming a session it hasn't got.
        XCTAssertEqual(WatchProjection.action(for: F.watch(action: "NOTIFY_USER", observer: nil),
                                              observerTitle: nil),
                       "Notify you")
    }

    /// A card that can't name what it waits on leaves several watches looking identical, which is
    /// what sent the account owner into the detail sheet to tell them apart.
    func testAWatchingCardNamesItsTargetsAndFallsBackToAShortId() {
        XCTAssertEqual(WatchProjection.targetTitle(kind: .task, id: F.wakeTaskID, name: "Land the redirect fix"),
                       "Land the redirect fix")
        XCTAssertEqual(WatchProjection.targetTitle(kind: .task, id: F.wakeTaskID, name: nil), "Task 0195c0de")
        XCTAssertEqual(WatchProjection.targetTitle(kind: .session, id: F.wakeTaskID, name: ""),
                       "Session 0195c0de")
        XCTAssertEqual(WatchProjection.targetTitle(kind: .unknown, id: "x", name: nil), "x")
    }
}
