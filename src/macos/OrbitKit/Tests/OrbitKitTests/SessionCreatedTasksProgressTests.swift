import XCTest
@testable import OrbitKit

/// The badge's progress decision, its wording, and which rows move — the same cases the web proves in
/// `WorkspaceView.sessionLine.test.tsx` (docs/mocks/session-row-task-progress,
/// session-row-task-motion, session-row-task-idle). The ring itself is SwiftUI; what is testable
/// without a view lives here: whether the ring shows, in which colour, and whether it animates.
final class SessionCreatedTasksProgressTests: XCTestCase {

    private func active(_ running: Int, _ queued: Int, done: Int? = nil, failed: Int? = nil,
                        total: Int? = nil) -> SessionCreatedTasksActive {
        SessionCreatedTasksActive(running: running, queued: queued, done: done, failed: failed,
                                  total: total)
    }

    // MARK: when the ring shows

    func testShowsTheRingWhileAnythingIsInFlightOrOpen() {
        // Running + one failed + two done: green half, red quarter, blue quarter.
        XCTAssertEqual(active(1, 0, done: 2, failed: 1, total: 4).progress,
                       SessionCreatedTasksProgress(done: 2, failed: 1, inFlight: 1, total: 4))
        // Queued only: still a ring, blue quarter for the queued task.
        XCTAssertEqual(active(0, 1, done: 4, failed: 0, total: 5).progress,
                       SessionCreatedTasksProgress(done: 4, failed: 0, inFlight: 1, total: 5))
        // Idle but open: a grey ring, one done and three open.
        XCTAssertEqual(active(0, 0, done: 1, failed: 0, total: 4).progress,
                       SessionCreatedTasksProgress(done: 1, failed: 0, inFlight: 0, total: 4))
        // A failure inside an open batch shows as its red share.
        XCTAssertEqual(active(0, 0, done: 0, failed: 2, total: 3).progress,
                       SessionCreatedTasksProgress(done: 0, failed: 2, inFlight: 0, total: 3))
    }

    func testShowsNothingOnceEveryTaskHasFinishedFailuresIncluded() {
        XCTAssertNil(active(0, 0, done: 2, failed: 1, total: 3).progress)
        XCTAssertNil(active(0, 0, done: 4, failed: 0, total: 4).progress)
        XCTAssertNil(active(0, 0, done: 2, failed: 0, total: 2).progress)
    }

    func testShowsNothingFromAControlPlaneWithoutTalliesOrWithoutTheKey() {
        // No tallies: progress is nil, the checkbox badge draws the count instead.
        XCTAssertNil(active(2, 1).progress)
        XCTAssertNil(active(1, 0).progress)
        // Zeros with no tallies: nothing at all.
        XCTAssertEqual(active(0, 0).count, 0)
        XCTAssertNil(active(0, 0).progress)
    }

    // MARK: the total never exceeds what the ring can hold

    func testClampsTheTotalToTheTalliesPlusInFlight() {
        XCTAssertEqual(active(2, 0, done: 1, failed: 0, total: 2).progress,
                       SessionCreatedTasksProgress(done: 1, failed: 0, inFlight: 2, total: 3))
    }

    // MARK: the wording

    func testProgressTipWordsByWhatThereIs() {
        XCTAssertEqual(active(1, 0, done: 2, failed: 1, total: 4).progressTip,
                       "2 of 4 tasks done · 1 running · 1 failed")
        XCTAssertEqual(active(0, 1, done: 4, failed: 0, total: 5).progressTip,
                       "4 of 5 tasks done · 1 queued")
        XCTAssertEqual(active(0, 0, done: 1, failed: 0, total: 4).progressTip,
                       "1 of 4 tasks done · 3 open")
        XCTAssertEqual(active(1, 0, done: 1, failed: 0, total: 4).progressTip,
                       "1 of 4 tasks done · 1 running · 2 open")
        XCTAssertEqual(active(0, 2, done: 0, failed: 0, total: 3).progressTip,
                       "0 of 3 tasks done · 2 queued · 1 open")
        XCTAssertEqual(active(0, 0, done: 0, failed: 2, total: 3).progressTip,
                       "0 of 3 tasks done · 1 open · 2 failed")
        // A single task pluralises "task".
        XCTAssertEqual(active(1, 0, done: 0, failed: 0, total: 1).progressTip,
                       "0 of 1 task done · 1 running")
    }

    func testProgressTipFallsBackToTheCheckboxTipWithoutTallies() {
        XCTAssertEqual(active(2, 1).progressTip, "2 tasks running · 1 queued")
        XCTAssertEqual(active(1, 0).progressTip, "1 task running")
    }

    // MARK: which rows move, and in which colour

    /// The colour and the motion are two reads off the same numbers: blue and moving while a task
    /// runs, grey and still while only queued, grey and still while idle, and no badge at all from a
    /// settled batch or no tallies.
    func testTheRingIsBlueAndMovingOnlyWhileRunning() {
        // Running: blue (in flight) and moving.
        let running = active(1, 0, done: 2, failed: 1, total: 4)
        XCTAssertEqual(running.progress?.inFlight, 1)
        XCTAssertTrue(running.running > 0)

        // Queued only: still (running is 0), but blue because a task is in flight.
        let queued = active(0, 1, done: 4, failed: 0, total: 5)
        XCTAssertEqual(queued.progress?.inFlight, 1)
        XCTAssertFalse(queued.running > 0)

        // Idle: grey (nothing in flight) and still.
        let idle = active(0, 0, done: 1, failed: 0, total: 4)
        XCTAssertEqual(idle.progress?.inFlight, 0)
        XCTAssertFalse(idle.running > 0)
    }

    // MARK: the flow runs only while running, off under Reduce Motion

    func testTheFlowRunsOnlyWhileRunningWithReduceMotionOffAndLiveCuesOn() {
        // Running + tallies, no reduced motion, list showing: the flow runs.
        let running = active(1, 0, done: 2, failed: 1, total: 4)
        XCTAssertTrue(running.animatesFlow(reduceMotion: false, liveCues: true))
        // Reduce Motion on: still.
        XCTAssertFalse(running.animatesFlow(reduceMotion: true, liveCues: true))
        // Queued-only: still.
        XCTAssertFalse(active(0, 1, done: 4, failed: 0, total: 5).animatesFlow(reduceMotion: false, liveCues: true))
        // Idle: still.
        XCTAssertFalse(active(0, 0, done: 1, failed: 0, total: 4).animatesFlow(reduceMotion: false, liveCues: true))
        // No tallies (checkbox badge): still, however many run.
        XCTAssertFalse(active(2, 1).animatesFlow(reduceMotion: false, liveCues: true))
        // List not the page showing: still, however many run.
        XCTAssertFalse(running.animatesFlow(reduceMotion: false, liveCues: false))
    }
}
