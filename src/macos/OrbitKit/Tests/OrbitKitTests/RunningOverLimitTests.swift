import Foundation
import XCTest
@testable import OrbitKit

/// A turn its owner started over its runner's limit (docs/mocks/queued-run-now ②): what the list row says, how long the
/// app keeps it, which message carries the tag, and its words, which are the web's (`queuedCapacity.ts`).
final class RunningOverLimitTests: XCTestCase {
    private func session(_ json: String) throws -> Session {
        try JSONDecoder().decode(Session.self, from: Data(json.utf8))
    }

    private func summary(_ json: String) throws -> ControlSessionSummary {
        try JSONDecoder().decode(ControlSessionSummary.self, from: Data(json.utf8))
    }

    private let row = #"{"id":"S1","status":"RUNNING","runState":"RUNNING","runningOverLimit":{"active":17,"limit":16,"runnerName":"HPC"}}"#

    func testTheListRowCarriesItAndAnOlderServerOrNullSaysNothing() throws {
        XCTAssertEqual(try session(row).runningOverLimit, RunningOverLimit(active: 17, limit: 16, runnerName: "HPC"))
        XCTAssertNil(try session(#"{"id":"S1","status":"RUNNING","runState":"RUNNING","runningOverLimit":null}"#).runningOverLimit)
        XCTAssertNil(try session(#"{"id":"S1","status":"RUNNING","runState":"RUNNING"}"#).runningOverLimit)
    }

    func testKeptWhileTheTurnRunsAndDroppedWhenItEnds() throws {
        let s = try session(row)
        let running = s.applying(try summary(#"{"id":"S1","status":"RUNNING","runState":"RUNNING","pendingApprovals":0}"#))
        XCTAssertEqual(running.runningOverLimit, s.runningOverLimit)
        let ended = s.applying(try summary(#"{"id":"S1","status":"AWAITING_INPUT","runState":"AWAITING_INPUT","pendingApprovals":0}"#))
        XCTAssertNil(ended.runningOverLimit)
    }

    func testTheTagSitsUnderTheMessageThatOpenedTheTurn() {
        let opened = TranscriptItem.user(UserBubble(id: "u1", text: "Fix it", turnId: "t1", pending: false))
        let steer = TranscriptItem.user(UserBubble(id: "u2", text: "also this", turnId: "t1", pending: false, steer: true))
        let queued = TranscriptItem.user(UserBubble(id: "u3", text: "next", pending: true, queued: true))
        XCTAssertEqual(QueuedCapacity.overLimitBubbleID([opened, steer, queued]), "u1")
        XCTAssertNil(QueuedCapacity.overLimitBubbleID([steer]))
        XCTAssertNil(QueuedCapacity.overLimitBubbleID([]))
    }

    func testTheWordsAreTheWebs() throws {
        let o = RunningOverLimit(active: 17, limit: 16, runnerName: " HPC ")
        XCTAssertEqual(QueuedCapacity.overLimitTag(o), "over limit · 17/16")
        XCTAssertEqual(QueuedCapacity.overLimitHint(o), "Started over HPC's limit by you")
        XCTAssertEqual(QueuedCapacity.overLimitHint(RunningOverLimit(active: 3, limit: 2)), "Started over the runner's limit by you")

        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var web: String?
        for _ in 0..<12 {
            let file = dir.appendingPathComponent("src/web/src/lib/queuedCapacity.ts")
            if FileManager.default.fileExists(atPath: file.path) { web = try String(contentsOf: file, encoding: .utf8); break }
            dir = dir.deletingLastPathComponent()
        }
        let source = try XCTUnwrap(web, "src/web/src/lib/queuedCapacity.ts was not found above this test file")
        for key in ["transcriptCapacityOverLimit", "transcriptCapacityStartedOverOn", "transcriptCapacityStartedOver"] {
            XCTAssertTrue(source.contains("t('sessions.\(key)'"), "the web no longer says sessions.\(key)")
        }
        let zh = OrbitL10n(.zhHans)
        XCTAssertNotEqual(QueuedCapacity.overLimitTag(o, l10n: zh), QueuedCapacity.overLimitTag(o))
        XCTAssertNotEqual(QueuedCapacity.overLimitHint(o, l10n: zh), QueuedCapacity.overLimitHint(o))
    }
}
