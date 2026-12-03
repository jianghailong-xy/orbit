import Foundation
import XCTest
@testable import OrbitKit

/// The Mac's Following card says what the web's card says (`WatchCard.tsx` over `lib/watches.ts`):
/// `WatchProjection`'s `card…` readings, each held to the web's words. The older readings beside them
/// (`condition`, `progress`, `expiresIn`), which the iPhone shows, are `WatchProjectionTests`'.
final class WatchCardCopyTests: XCTestCase {
    private typealias F = WatchFixture
    private let now = WatchFixture.now
    private static let webWatches = "src/web/src/lib/watches.ts"
    private static let webCard = "src/web/src/components/WatchCard.tsx"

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
        // A term newer than this build's grammar is said to be unreadable, never guessed at.
        XCTAssertEqual(heading(["kind": "AT_LEAST", "count": 2, "leaf": "TASK_TERMINAL"], F.tasks(4)),
                       "When a condition this version of Orbit can't show")
        XCTAssertEqual(heading(F.all("SESSION_QUIESCENT"), sessions(1)),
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
                        "join(p.kind === 'ALL_OF' ? ', and ' : ', or ')", "`When ${phrase(predicate)}`"] {
            XCTAssertTrue(source.contains(written), "\(Self.webWatches) no longer writes \(written)")
        }
    }

    // MARK: progress

    func testProgressCountsMetOverEveryTargetAsTheWebsCardDoes() throws {
        func progress(_ predicate: [String: Any], _ targets: [[String: Any]]) -> String {
            WatchProjection.cardProgress(for: F.watch(predicate: predicate, targets: targets))
        }
        XCTAssertEqual(progress(F.all("TASK_TERMINAL"), F.tasks(1)), "0 met")
        XCTAssertEqual(progress(F.all("SESSION_LIFECYCLE_TERMINAL"), sessions(1)), "0 met")
        XCTAssertEqual(progress(F.all("TASK_DONE"), F.tasks(7, met: 3)), "3 of 7 met")
        // The card passes no threshold, so an ANY watch still counts against every target.
        XCTAssertEqual(progress(F.any("TASK_FAILED"), F.tasks(4, met: 1)), "1 of 4 met")
        XCTAssertEqual(progress(F.all("TASK_TERMINAL"), F.tasks(2, met: 1) + [F.target("G", state: "GONE")]),
                       "1 of 3 met · 1 deleted")
        XCTAssertEqual(progress(F.all("TASK_TERMINAL"), []), "No targets")

        let card = try web(Self.webCard)
        XCTAssertTrue(card.contains("{describeProgress(progress)}"),
                      "\(Self.webCard) no longer draws describeProgress(progress) with its default threshold")
        let source = try web(Self.webWatches)
        for written in ["'No targets'", "`${p.met} of ${threshold.needed} met`", "`${p.met} met`", "`${p.gone} deleted`"] {
            XCTAssertTrue(source.contains(written), "\(Self.webWatches) no longer writes \(written)")
        }
    }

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

    // MARK: the deadline

    func testExpiryGivesTheSpanAndTheDate() throws {
        let utc = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let english = Locale(identifier: "en_US")
        func expiry(_ watch: Watch) -> WatchProjection.CardExpiry? {
            WatchProjection.cardExpiry(for: watch, now: now, locale: english, timeZone: utc)
        }
        // Newer ICU puts a narrow no-break space before AM; the words are what is compared.
        func plain(_ text: String?) -> String? {
            text?.replacingOccurrences(of: "\u{202F}", with: " ").replacingOccurrences(of: "\u{00A0}", with: " ")
        }
        // `now` is 2026-09-14 10:00 UTC.
        let week = try XCTUnwrap(expiry(F.watch(expiresAt: F.ago(-(6 * 86_400 + 80_000)))))
        XCTAssertEqual([week.label, week.text], ["Expires", "in 6d"])
        XCTAssertFalse(week.soon)
        XCTAssertEqual(plain(week.date), "Sep 21, 08:13 AM")

        let soon = try XCTUnwrap(expiry(F.watch(expiresAt: F.ago(-1_800))))
        XCTAssertEqual([soon.label, soon.text], ["Expires", "in 30m"])
        XCTAssertTrue(soon.soon)
        XCTAssertEqual(plain(soon.date), "Sep 14, 10:30 AM")

        let due = try XCTUnwrap(expiry(F.watch(state: "PAUSED", expiresAt: F.ago(5))))
        XCTAssertEqual([due.label, due.text], ["Expires", "now"])
        XCTAssertTrue(due.soon)

        let expired = try XCTUnwrap(expiry(F.watch(state: "EXPIRED", expiresAt: F.ago(7_200))))
        XCTAssertEqual([expired.label, expired.text], ["Expired", "2h ago"])
        XCTAssertFalse(expired.soon)
        XCTAssertEqual(plain(expired.date), "Sep 14, 08:00 AM")

        // Every other end has no deadline left to show.
        for state in ["MATCHED", "CANCELLED", "REVOKED", "UNRESOLVABLE"] {
            XCTAssertNil(expiry(F.watch(state: state)), state)
        }

        // The web's own format: short month, day, two-digit hour and minute, in the reader's locale.
        let card = try web(Self.webCard)
        XCTAssertTrue(card.contains("{ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }"),
                      "\(Self.webCard) no longer formats absTime as month, day, hour and minute")
    }
}
