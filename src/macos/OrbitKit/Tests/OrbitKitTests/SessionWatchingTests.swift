import Foundation
import XCTest
@testable import OrbitKit

/// The screenshot this work started from: a session monitoring other sessions and tasks read
/// "Background process running · 3m ago" — a polling shell, stamped with its last turn. Waiting on a
/// watch instead, the same parked session reads as Watching, with the progress and the evaluator's
/// last look, and the Background process wording stays with real shells.
final class SessionWatchingTests: XCTestCase {
    private typealias F = WatchFixture
    private let now = WatchFixture.now

    private func session(_ runState: SessionRunState, id: String = "S1", pendingApprovals: Int? = nil,
                         runningBgCount: Int? = nil, engineTurnActive: Bool? = nil,
                         lastTurnAt: String? = nil) -> Session {
        Session(id: id, title: "Coordinator", status: .awaitingInput, runState: runState,
                agentId: nil, assignedRunnerId: nil, pendingApprovals: pendingApprovals, branch: nil,
                updatedAt: nil, runningBgCount: runningBgCount, engineTurnActive: engineTurnActive,
                lastTurnAt: lastTurnAt)
    }

    /// Seven tasks, three of them finished, looked at 20 seconds ago, resuming S1 — each standing where
    /// a current server says it does, which is what the list row's line counts.
    private var sevenTasks: [Watch] {
        let targets = F.tasks(7, met: 3).enumerated().map { index, target -> [String: Any] in
            var target = target
            target["targetStatus"] = ["status": index < 3 ? "DONE" : "OPEN", "running": false, "queued": false]
            return target
        }
        return [F.watch(observer: "S1", targets: targets, lastEvaluatedAt: F.ago(20))]
    }

    private func summary(_ watches: [Watch], for id: String = "S1") -> WatchSessionSummary? {
        WatchSessionSummary(sessionID: id, watches: watches)
    }

    func testTheScreenshotSessionReadsAsWatchingNotAsABackgroundProcess() throws {
        // It still has a shell up and last had a turn three minutes ago: what the old header stamped.
        let s = session(.awaitingInput, runningBgCount: 1, lastTurnAt: F.ago(180))
        XCTAssertEqual(SessionHeader.subtitle(for: s, now: now), "Background process running · Open · 3m ago")

        let watching = try XCTUnwrap(summary(sevenTasks))
        XCTAssertEqual(SessionHeader.statusWord(for: s, watching: watching, now: now), "Watching 7 targets")
        XCTAssertEqual(SessionHeader.subtitle(for: s, watching: watching, now: now),
                       "Watching 7 targets · Open · 3 of 7 finished · Last evaluated just now")
        // The row says what the strip above the composer says (`rowLine`, held to the browser's by
        // `WatchStripCopyParityTests`): what the wait needs, then where the targets stand.
        XCTAssertEqual(SessionLine.make(for: s, live: true, watching: watching),
                       SessionLine(text: "Watching all 7 tasks · 3/7 done", tone: .watching))
        XCTAssertEqual(SessionStatusGlyph.make(for: s, watching: watching, now: now),
                       SessionStatusGlyph(shape: .symbol("eye"), tone: .neutral, label: "Watching 7 targets"))
    }

    func testWorkAndAnyoneWaitingOnYouOutrankTheWatch() throws {
        let watching = try XCTUnwrap(summary(sevenTasks))
        XCTAssertEqual(SessionHeader.statusWord(for: session(.running), watching: watching), "Running")
        XCTAssertEqual(SessionHeader.statusWord(for: session(.queued), watching: watching), "Queued")
        // The wake a watch queued is running on the parked session: that's the agent working.
        XCTAssertEqual(SessionHeader.statusWord(for: session(.awaitingInput, engineTurnActive: true),
                                                watching: watching), "Running")
        // Parked with a question for you: the watch doesn't hide it. In the waiting words, which is
        // what the row next to it has always said — the header used to answer "Waiting for your
        // reply" over a parked session holding a question, and web's `statusLabel` (which this
        // mirrors) has never done that: the pending count is read before the run state there, and
        // the count is not held open by the turn the way a blocked tool call is.
        let asking = session(.awaitingInput, pendingApprovals: 1)
        XCTAssertEqual(SessionHeader.statusWord(for: asking, watching: watching), "Waiting for approval")
        XCTAssertEqual(SessionLine.make(for: asking, live: true, watching: watching).tone, .approval)
        XCTAssertNotEqual(SessionStatusGlyph.make(for: asking, watching: watching).label, "Watching 7 targets")
        // A Trash row is static.
        XCTAssertNotEqual(SessionLine.make(for: session(.awaitingInput), live: false, watching: watching).tone,
                          .watching)
    }

    func testAPausedWatchSaysSoAndHasNoLookToReport() throws {
        let watching = try XCTUnwrap(summary([F.watch(state: "PAUSED", targets: F.tasks(7, met: 3))]))
        let s = session(.awaitingInput)
        XCTAssertEqual(SessionHeader.statusWord(for: s, watching: watching), "Watch paused")
        XCTAssertEqual(SessionHeader.subtitle(for: s, watching: watching, now: now),
                       "Watch paused · Open · 3 of 7 finished")
    }

    func testSeveralWatchesCountEachTargetOnceAndReportTheStalestLook() throws {
        let first = F.watch(id: "W1", targets: [F.target("T1"), F.target("T2"), F.target("G", state: "GONE")],
                            lastEvaluatedAt: F.ago(20))
        let second = F.watch(id: "W2", targets: [F.target("T2"), F.target("T3")], lastEvaluatedAt: F.ago(600))
        let watching = try XCTUnwrap(summary([first, second]))
        XCTAssertEqual(watching.word, "Watching 3 targets")
        XCTAssertEqual(watching.progress, "2 watches")
        XCTAssertEqual(watching.lastEvaluated(now: now), "Last evaluated 10m ago")
        XCTAssertEqual(summary([F.watch(id: "W4", state: "PAUSED"), F.watch(id: "W5", state: "PAUSED")])?.word,
                       "2 watches paused")
    }

    func testTheStripsOneLineProjectsTheLoneTargetOrTheCount() throws {
        // One watch over one target that still exists names it: where it stands is its own pill,
        // and the deadline is the opened sentence's (`WatchStripCopyParityTests`).
        let lone = try XCTUnwrap(summary([
            F.watch(id: "W1", targets: [F.target("T0")], expiresAt: F.ago(-3 * 3600)),
        ]))
        XCTAssertEqual(lone.lineTarget?.targetResourceId, "T0")
        XCTAssertEqual(lone.lineTargetCount, 1)
        // Several targets: Tasks created here's sentence over where each of them stands — so two looks
        // at the same watch, one task further on, never read alike.
        var done = F.target("T0")
        done["targetStatus"] = ["status": "DONE", "running": false, "queued": false]
        var running = F.target("T1")
        running["targetStatus"] = ["status": "OPEN", "running": true, "queued": false]
        XCTAssertEqual(try XCTUnwrap(summary([
            F.watch(id: "W1", targets: [done, running, F.target("T2"), F.target("T3")]),
        ])).lineParts.map(\.text), ["1 running", "1/4 done"])
        // A deleted target is out of the set, in the single branch too — and out of the count.
        let gone = try XCTUnwrap(summary([
            F.watch(id: "W1", targets: [F.target("T0"), F.target("G", state: "GONE")]),
        ]))
        XCTAssertEqual(gone.lineTarget?.targetResourceId, "T0")
        // A lone watch over several targets says what its own condition asks for, in the noun the
        // card's rows count in: "4 targets" is what the watch covers, "all 4 tasks" is what it waits
        // for, and an ANY watch over the same four is done after one of them.
        let severalTargets = try XCTUnwrap(summary([F.watch(id: "W1", targets: F.tasks(4))]))
        XCTAssertNil(severalTargets.lineTarget, "four targets are counted, not named")
        XCTAssertEqual(severalTargets.lineTargetWord, "all 4 tasks")
        XCTAssertEqual(try XCTUnwrap(summary([
            F.watch(id: "W1", predicate: F.any("TASK_TERMINAL"), targets: F.tasks(4)),
        ])).lineTargetWord, "any 1 of 4 tasks")
        // A quorum (predicateVersion 2) states its own count, as the browser's line does: the watch
        // matches at two, so "2 of 4 tasks" is what the wait needs.
        XCTAssertEqual(try XCTUnwrap(summary([
            F.watch(id: "W1", predicate: ["kind": "AT_LEAST", "count": 2, "over": "ALL_TARGETS",
                                          "leaf": "TASK_TERMINAL"],
                    targets: F.tasks(4), predicateVersion: 2),
        ])).lineTargetWord, "2 of 4 tasks")
        // A leaf a later grammar added is read like any other: ALL of them is all four.
        XCTAssertEqual(try XCTUnwrap(summary([
            F.watch(id: "W1", predicate: ["kind": "ALL", "over": "ALL_TARGETS",
                                          "leaf": "TASK_PROGRESS_AT_LEAST", "params": ["percent": 50]],
                    targets: F.tasks(4), predicateVersion: 2),
        ])).lineTargetWord, "all 4 tasks")
        // A condition this build can't read states no threshold: the line counts the targets it can
        // see and stops there. "all 4 tasks" would be a requirement of this line's own, said about a
        // condition the card beside it refuses to show.
        XCTAssertEqual(try XCTUnwrap(summary([
            F.watch(id: "W1", predicate: ["kind": "ALL", "over": "ALL_TARGETS", "leaf": "TASK_REOPENED"],
                    targets: F.tasks(4), predicateVersion: 5),
        ])).lineTargetWord, "4 tasks")
        // A composite this build does read is not that case: nothing reduced it to one threshold, so
        // it asks for the whole set — the browser's `thresholdOf` rule for it too.
        XCTAssertEqual(try XCTUnwrap(summary([
            F.watch(id: "W1", predicate: ["kind": "ALL_OF", "operands": [
                ["kind": "ALL", "over": "ALL_TARGETS", "leaf": "TASK_TERMINAL"],
            ]],
                    targets: F.tasks(4)),
        ])).lineTargetWord, "all 4 tasks")
        // Anything else counts the distinct targets: T2 appears on both watches and is counted once,
        // and G is gone.
        let several = try XCTUnwrap(summary([
            F.watch(id: "W1", targets: [F.target("T1"), F.target("T2")], expiresAt: F.ago(-4 * 3600)),
            F.watch(id: "W2", targets: [F.target("T2"), F.target("G", state: "GONE")],
                    expiresAt: F.ago(-6 * 3600)),
        ]))
        XCTAssertNil(several.lineTarget)
        XCTAssertEqual(several.lineTargetCount, 2)
        XCTAssertEqual(several.lineTargetWord, "2 tasks")
        // Counted once each, and a target nobody could read is only counted.
        XCTAssertEqual(several.lineParts.map(\.text), ["0/2 done"])
        // Two watches over the same single target name it: one target is left, however many watches
        // wait on it (`WatchStripCopyParityTests`' fold cases, a task and its run session among them).
        XCTAssertEqual(summary([
            F.watch(id: "W1", targets: [F.target("T1")]),
            F.watch(id: "W2", targets: [F.target("T1")]),
        ])?.lineTarget?.targetResourceId, "T1")
    }

    /// The list row's line, from the projection the strip already draws: a lone target by the name
    /// the watch carries for it — by kind and short id when it carries none, as the strip names it —
    /// and paused, the paused word ahead of it, since nothing is being watched while it is paused.
    func testTheRowNamesALoneTargetTheWayTheStripDoes() throws {
        var titled = F.target("T0")
        titled["targetTitle"] = "Fix the login redirect"
        XCTAssertEqual(try XCTUnwrap(summary([F.watch(targets: [titled])])).rowLine,
                       "Watching Fix the login redirect")
        XCTAssertEqual(try XCTUnwrap(summary([F.watch(targets: [F.target("T0")])])).rowLine,
                       "Watching Task T0")
        XCTAssertEqual(try XCTUnwrap(summary([F.watch(state: "PAUSED", targets: [titled])])).rowLine,
                       "Watch paused · Fix the login redirect")
    }

    func testOnlyLiveWatchesThatResumeTheSessionCount() throws {
        let sessionID = PublicID.newToken()
        let watches = [
            F.watch(id: "ended", state: "MATCHED", observer: sessionID),
            F.watch(id: "notify", action: "NOTIFY_USER", observer: nil),
            // The shape the runner door actually files: every watch an agent makes names the calling
            // session as its observer, NOTIFY_USER included. A notifying watch waits on the person,
            // not on this session, so it is out for the same reason the observer-less one is — and
            // this is the case the browser's set used to include, drawing a strip for a wait that
            // would never wake it.
            F.watch(id: "notify-mine", action: "NOTIFY_USER", observer: sessionID),
            F.watch(id: "other", observer: PublicID.newToken()),
            // The same session, spelled as its UUID.
            F.watch(id: "mine", observer: try XCTUnwrap(PublicID.toUUID(sessionID))),
        ]
        XCTAssertEqual(WatchIndex.observing(sessionID: sessionID, in: watches).map(\.id), ["mine"])
        XCTAssertNil(summary(Array(watches.prefix(3)), for: sessionID))
        let index = WatchIndex.summariesByObserver(watches)
        XCTAssertEqual(index[PublicID.storageKey(sessionID)]?.watches.map(\.id), ["mine"])
        XCTAssertEqual(index.count, 2)   // "mine" and "other"
    }
}
