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
            // The web's LEAF_COPY holds catalog keys: the same keys here, drawn in the reader's language.
            let keys = try XCTUnwrap(WatchProjection.leafCopy(leaf), leaf.rawValue)
            XCTAssertEqual(keys.one, one, leaf.rawValue)
            XCTAssertEqual(keys.many, many, leaf.rawValue)
            XCTAssertEqual(verb.one, OrbitL10n(.en).t(one), leaf.rawValue)
            XCTAssertEqual(verb.many, OrbitL10n(.en).t(many), leaf.rawValue)
        }
        XCTAssertEqual(WatchProjection.cardVerb(.taskTerminal)?.one, "finishes")
        XCTAssertEqual(WatchProjection.cardVerb(.taskTerminal, l10n: OrbitL10n(.zhHans))?.one, "结束")
        // The sentence around the verbs, as `describeCondition` builds it: the same keys on both ends.
        for written in ["t('projects.watchConditionOne', { noun: t(NOUN[kind], { count: 1 }), does })",
                        "t('projects.watchConditionAny', { total, noun, does })",
                        "t('projects.watchConditionBoth', { noun, does: many })",
                        "t('projects.watchConditionAll', { total, noun, does: many })",
                        "t('projects.watchConditionAtLeast', { count: String(p.count), total, noun, does: many })",
                        "t(p.kind === 'ALL_OF' ? 'projects.watchConditionAnd' : 'projects.watchConditionOr')",
                        "t('projects.watchConditionWhen', { condition: phrase(predicate) })"] {
            XCTAssertTrue(source.contains(written), "\(Self.webWatches) no longer writes \(written)")
        }
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(WatchProjection.cardCondition(for: F.watch(predicate: F.all("TASK_TERMINAL"), targets: F.tasks(1)), l10n: zh),
                       "当该任务结束时")
        XCTAssertEqual(WatchProjection.cardCondition(for: F.watch(predicate: F.all("TASK_TERMINAL"), targets: F.tasks(7)), l10n: zh),
                       "当全部 7 个任务都结束时")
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

        // The web's `watchProblem` draws the same catalog keys, in the same order.
        let source = try web(Self.webWatches)
        let start = try XCTUnwrap(source.range(of: "export function watchProblem("), "watchProblem is gone")
        let body = String(source[start.lowerBound...])
        var cursor = body.startIndex
        for key in ["watchProblemRevoked", "watchProblemRevokedDetail", "watchProblemUnresolvable",
                    "watchProblemUnresolvableDetail", "watchProblemNotNotified", "watchProblemNotWoken",
                    "watchProblemRetrying", "watchProblemExpired", "watchProblemExpiredDetail",
                    "watchProblemGoneOne", "watchProblemGone", "watchProblemGoneDetail"] {
            let found = body.range(of: "'projects.\(key)'", range: cursor..<body.endIndex)
            XCTAssertNotNil(found, "\(Self.webWatches)'s watchProblem no longer draws projects.\(key) where it did")
            if let found { cursor = found.upperBound }
        }
        XCTAssertTrue(body.contains("failed: String(retrying.attempts),"))
        XCTAssertTrue(body.contains("total: String(WATCH_LIMITS.maxDeliveryAttempts),"))
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(WatchProjection.cardProblem(for: F.watch(state: "REVOKED"), l10n: zh)?.title,
                       "已停止：此账号无法再读取某个目标")
        XCTAssertEqual(WatchProjection.cardProblem(for: F.watch(targets: F.tasks(3) + [gone]), l10n: zh)?.title,
                       "4 个目标中有 1 个已删除")
    }
}
