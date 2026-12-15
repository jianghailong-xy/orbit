import Foundation
import XCTest
@testable import OrbitKit

/// `WatchProjection`'s `card…` readings say what the web says (`lib/watches.ts`), each held to the
/// web's words. The older readings beside them
/// (`condition`, `progress`, `expiresIn`), which the iPhone shows, are `WatchProjectionTests`'.
final class WatchCardCopyTests: XCTestCase {
    private typealias F = WatchFixture
    private let now = WatchFixture.now
    private static let webWatches = "src/web/src/lib/watches.ts"
    private static let webParts = "src/web/src/components/WatchParts.tsx"

    /// A web source, found by walking up from this file. A missing file fails: a check that opts out
    /// reports green on the day the thing it watches goes missing.
    private func web(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let url = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: url.path) { return try String(contentsOf: url, encoding: .utf8) }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) was not found above this test file")
        return ""
    }

    private func sessions(_ n: Int) -> [[String: Any]] {
        (0..<n).map { F.target("S\($0)", kind: "SESSION") }
    }

    // MARK: the heading

    func testConditionIsTheWebsSentence() {
        func heading(_ predicate: [String: Any], _ targets: [[String: Any]]) -> String {
            WatchProjection.cardCondition(for: F.watch(predicate: predicate, targets: targets))
        }
        XCTAssertEqual(heading(F.all("TASK_TERMINAL"), F.tasks(1)), "When the task finishes")
        XCTAssertEqual(heading(F.all("TASK_DONE"), F.tasks(1)), "When the task is done")
        XCTAssertEqual(heading(F.all("SESSION_LIFECYCLE_TERMINAL"), sessions(1)),
                       "When the session is moved to Completed or Trash")
        XCTAssertEqual(heading(F.all("TASK_TERMINAL"), F.tasks(2)), "When both tasks finish")
        XCTAssertEqual(heading(F.all("TASK_TERMINAL"), F.tasks(7)), "When all 7 tasks finish")
        XCTAssertEqual(heading(F.any("TASK_FAILED"), F.tasks(4)), "When any 1 of these 4 tasks fails")
        XCTAssertEqual(heading(F.all("SESSION_TURN_SETTLED"), sessions(3)), "When all 3 sessions finish their turns")
        // A leaf counts the targets of its own kind, a deleted one included.
        XCTAssertEqual(heading(F.all("TASK_DONE"), F.tasks(1) + [F.target("G", state: "GONE")] + sessions(2)),
                       "When both tasks are done")
        let orAnyFails: [String: Any] = ["kind": "ANY_OF", "operands": [F.all("TASK_TERMINAL"), F.any("TASK_FAILED")]]
        XCTAssertEqual(heading(orAnyFails, F.tasks(7)), "When all 7 tasks finish, or any 1 of these 7 tasks fails")
        let both: [String: Any] = ["kind": "ALL_OF", "operands": [F.all("TASK_DONE"), F.all("SESSION_RUN_TERMINAL")]]
        XCTAssertEqual(heading(both, F.tasks(1) + sessions(1)), "When the task is done, and the session ends")
        // The later grammars: a quorum, and the leaves versions 2 to 4 added.
        let quorum: [String: Any] = ["kind": "AT_LEAST", "count": 2, "over": "ALL_TARGETS", "leaf": "TASK_DONE"]
        XCTAssertEqual(heading(quorum, F.tasks(3) + [F.target("G", state: "GONE")]),
                       "When at least 2 of 4 tasks are done")
        XCTAssertEqual(heading(quorum, F.tasks(1)), "When the task is done")
        XCTAssertEqual(heading(F.all("SESSION_QUIESCENT"), sessions(1)), "When the session finishes all its work")
        XCTAssertEqual(heading(F.any("SESSION_JOB_NO_OUTPUT_FOR"), sessions(1)),
                       "When the session has a job that goes quiet")
        XCTAssertEqual(heading(F.all("TASK_NO_PROGRESS_FOR"), F.tasks(1)), "When the task stalls")
        let marks: [String: Any] = ["kind": "ANY_OF", "operands": [
            ["kind": "ALL", "over": "ALL_TARGETS", "leaf": "TASK_PROGRESS_AT_LEAST", "params": ["percent": 80]],
            ["kind": "ANY", "over": "ALL_TARGETS", "leaf": "TASK_NO_PROGRESS_FOR", "params": ["seconds": 21_600]],
        ]]
        XCTAssertEqual(heading(marks, F.tasks(2)),
                       "When both tasks reach their progress mark, or any 1 of these 2 tasks stalls")
        // A term newer than every grammar this build reads is said to be unreadable, never guessed at.
        XCTAssertEqual(heading(["kind": "AT_LEAST", "count": 2, "leaf": "TASK_TERMINAL"], F.tasks(4)),
                       "When a condition this version of Orbit can't show")
        XCTAssertEqual(heading(F.all("TASK_REOPENED"), F.tasks(1)),
                       "When a condition this version of Orbit can't show")
    }

    func testEveryLeafVerbIsTheWebsLeafCopy() throws {
        let source = try web(Self.webWatches)
        for leaf in WatchLeaf.allCases where leaf != .unknown {
            let verb = try XCTUnwrap(WatchProjection.cardVerb(leaf), leaf.rawValue)
            let pattern = "\(leaf.rawValue): \\{\\s*one: '([^']*)',\\s*many: '([^']*)'"
            let re = try NSRegularExpression(pattern: pattern)
            let match = try XCTUnwrap(re.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
                                      "LEAF_COPY.\(leaf.rawValue) was not found in \(Self.webWatches)")
            let one = String(source[try XCTUnwrap(Range(match.range(at: 1), in: source))])
            let many = String(source[try XCTUnwrap(Range(match.range(at: 2), in: source))])
            XCTAssertEqual(verb.one, one, leaf.rawValue)
            XCTAssertEqual(verb.many, many, leaf.rawValue)
        }
        // The sentence around the verbs, as `describeCondition` builds it.
        for written in ["`the ${one} ${copy.one}`", "`any 1 of these ${n} ${many} ${copy.one}`",
                        "${n === 2 ? 'both' : `all ${n}`} ${many} ${copy.many}",
                        "`at least ${p.count} of ${n} ${many} ${copy.many}`",
                        "join(p.kind === 'ALL_OF' ? ', and ' : ', or ')", "`When ${phrase(predicate)}`"] {
            XCTAssertTrue(source.contains(written), "\(Self.webWatches) no longer writes \(written)")
        }
    }

    // MARK: progress

    func testTheBarFillsTowardWhatTheConditionNeeds() {
        func fraction(_ predicate: [String: Any], _ targets: [[String: Any]]) -> Double {
            WatchProjection.cardProgressFraction(for: F.watch(predicate: predicate, targets: targets))
        }
        XCTAssertEqual(fraction(F.all("TASK_TERMINAL"), F.tasks(1)), 0)
        XCTAssertEqual(fraction(F.all("TASK_TERMINAL"), F.tasks(3, met: 1)), 0.33)
        XCTAssertEqual(fraction(F.all("TASK_TERMINAL"), F.tasks(4, met: 4)), 1)
        // One target settles an ANY watch, and the bar never passes its track.
        XCTAssertEqual(fraction(F.any("TASK_FAILED"), F.tasks(4, met: 2)), 1)
        XCTAssertEqual(fraction(F.all("TASK_TERMINAL"), []), 0)
        // A quorum fills toward its own count.
        let quorum: [String: Any] = ["kind": "AT_LEAST", "count": 2, "over": "ALL_TARGETS", "leaf": "TASK_DONE"]
        XCTAssertEqual(fraction(quorum, F.tasks(4, met: 1)), 0.5)
        XCTAssertEqual(fraction(quorum, F.tasks(4, met: 3)), 1)
    }

    // MARK: times

    func testAgoIsTheWebsWording() {
        XCTAssertEqual(WatchProjection.cardAgo(F.ago(3), now: now), "just now")
        XCTAssertEqual(WatchProjection.cardAgo(F.ago(-30), now: now), "just now")
        XCTAssertEqual(WatchProjection.cardAgo(F.ago(20), now: now), "20s ago")
        XCTAssertEqual(WatchProjection.cardAgo(F.ago(8 * 60), now: now), "8m ago")
        XCTAssertEqual(WatchProjection.cardAgo(F.ago(3 * 3_600 + 20 * 60), now: now), "3h 20m ago")
        XCTAssertEqual(WatchProjection.cardAgo(nil, now: now), "never")
        XCTAssertEqual(WatchProjection.cardAgo("not a date", now: now), "unknown")
    }

    func testAgeNamesWhatHappenedLast() {
        XCTAssertEqual(WatchProjection.cardAge(for: F.watch(createdAt: F.ago(480)), now: now), "created 8m ago")
        XCTAssertEqual(WatchProjection.cardAge(for: F.watch(state: "PAUSED", createdAt: F.ago(480)), now: now),
                       "created 8m ago")
        let matched = F.watch(state: "MATCHED", matches: [F.match(deliveries: [])], createdAt: F.ago(7_200))
        XCTAssertEqual(WatchProjection.cardAge(for: matched, now: now), "triggered 1m ago")
        let expired = F.watch(state: "EXPIRED", createdAt: F.ago(90_000), expiresAt: F.ago(3_600))
        XCTAssertEqual(WatchProjection.cardAge(for: expired, now: now), "ended 1h ago")
        XCTAssertEqual(WatchProjection.cardAge(for: F.watch(state: "CANCELLED", createdAt: F.ago(600)), now: now),
                       "ended 10m ago")
    }

    func testUpdatedReadsTheLatestChangeAndTheLastLook() {
        var moved = F.target("T0")
        moved["lastEvaluatedAt"] = F.ago(120)
        let watch = F.watch(targets: [moved, F.target("T1")], lastEvaluatedAt: F.ago(20), createdAt: F.ago(600))
        XCTAssertEqual(WatchProjection.cardLastChange(for: watch, now: now), "Last change 2m ago")
        XCTAssertEqual(WatchProjection.cardChecked(for: watch, now: now), "checked 20s ago")
        // Nothing moved since it was made: the creation is the last change.
        XCTAssertEqual(WatchProjection.cardLastChange(for: F.watch(createdAt: F.ago(480)), now: now), "Last change 8m ago")
        // A Match is a change too.
        let matched = F.watch(state: "MATCHED", matches: [F.match(deliveries: [])], createdAt: F.ago(600))
        XCTAssertEqual(WatchProjection.cardLastChange(for: matched, now: now), "Last change 1m ago")
        let paused = F.watch(state: "PAUSED", lastEvaluatedAt: F.ago(180))
        XCTAssertEqual(WatchProjection.cardChecked(for: paused, now: now), "checked 3m ago (paused)")
        XCTAssertEqual(WatchProjection.cardChecked(for: F.watch(lastEvaluatedAt: nil), now: now), "checked never")
    }

    // MARK: what went wrong

    func testTheProblemIsTheWebsWatchProblem() throws {
        func problem(_ watch: Watch) -> [String?]? {
            WatchProjection.cardProblem(for: watch).map { [$0.tone == .error ? "error" : "warning", $0.title, $0.detail] }
        }
        func matched(_ delivery: [String: Any]) -> Watch {
            F.watch(state: "MATCHED", matches: [F.match(deliveries: [delivery])])
        }
        XCTAssertNil(problem(F.watch()))
        XCTAssertEqual(problem(F.watch(state: "REVOKED")),
                       ["error", "Stopped: this account can no longer read a target",
                        "Nothing about the targets was delivered once access was lost."])
        XCTAssertEqual(problem(F.watch(state: "UNRESOLVABLE")),
                       ["error", "Stopped: every target was deleted", "The condition can never be decided."])
        // A dead letter says whose it was, and its error without the code that leads it.
        XCTAssertEqual(problem(matched(F.delivery("DEAD_LETTER", lastError: "OBSERVER_SESSION_ENDED: the session was ended"))),
                       ["error", "The session was not woken", "The session was ended"])
        XCTAssertEqual(problem(matched(F.delivery("DEAD_LETTER", action: "NOTIFY_USER"))),
                       ["error", "The notification was not delivered", nil])
        // A wake taken back before it ran is nobody's to act on.
        XCTAssertNil(problem(matched(F.delivery("DEAD_LETTER", lastError: "WAKE_WITHDRAWN: its owner withdrew it"))))
        XCTAssertEqual(problem(matched(F.delivery("PENDING", attempts: 3, lastError: "PUSH_FAILED: gateway timed out"))),
                       ["warning", "Delivery is retrying: 3 of 8 attempts failed", "Gateway timed out"])
        XCTAssertNil(problem(matched(F.delivery("PENDING"))))
        // An expiry is a problem only when nobody was waiting to be told of it.
        XCTAssertEqual(problem(F.watch(state: "EXPIRED", action: "NOTIFY_USER", observer: nil)),
                       ["warning", "Expired before its condition held", "Nothing triggered, so no notification was sent."])
        XCTAssertNil(problem(F.watch(state: "EXPIRED")))
        // A live watch that is losing its targets.
        let gone = F.target("G", state: "GONE")
        XCTAssertEqual(problem(F.watch(targets: F.tasks(3) + [gone])),
                       ["warning", "1 of 4 targets was deleted", "A deleted target no longer counts toward the condition."])
        XCTAssertEqual(problem(F.watch(state: "PAUSED", targets: F.tasks(2) + [gone, F.target("H", state: "GONE")]))?[1],
                       "2 of 4 targets were deleted")
        XCTAssertNil(problem(F.watch(state: "CANCELLED", targets: F.tasks(3) + [gone])))

        let source = try web(Self.webWatches)
        for written in ["'Stopped: this account can no longer read a target'",
                        "'Nothing about the targets was delivered once access was lost.'",
                        "'Stopped: every target was deleted'", "'The condition can never be decided.'",
                        "'The notification was not delivered' : 'The session was not woken'",
                        "`Delivery is retrying: ${retrying.attempts} of ${WATCH_LIMITS.maxDeliveryAttempts} attempts failed`",
                        "'Expired before its condition held'", "'Nothing triggered, so no notification was sent.'",
                        "`${gone} of ${w.targets.length} targets ${gone === 1 ? 'was' : 'were'} deleted`",
                        "'A deleted target no longer counts toward the condition.'"] {
            XCTAssertTrue(source.contains(written), "\(Self.webWatches) no longer writes \(written)")
        }
    }

    // MARK: a deleted target

    func testADeletedTargetIsNamedAsDeleted() throws {
        let watch = F.watch(targets: [F.target("T0", state: "GONE"), F.target("S0", kind: "SESSION", state: "GONE"),
                                      F.target("T1")])
        XCTAssertEqual(watch.targets.map { WatchProjection.cardTargetName($0, name: "Ship the release") },
                       ["Deleted task", "Deleted session", "Ship the release"])
        XCTAssertEqual(WatchProjection.cardTargetName(watch.targets[2], name: nil), "Task T1")
        let parts = try web(Self.webParts)
        XCTAssertTrue(parts.contains("state === 'GONE' ? `Deleted ${noun.toLowerCase()}`"),
                      "\(Self.webParts) no longer names a deleted target that way")
    }
}
