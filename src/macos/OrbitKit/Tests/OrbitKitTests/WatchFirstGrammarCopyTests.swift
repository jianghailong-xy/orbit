import Foundation
import XCTest
@testable import OrbitKit

/// The conditions of the first grammar (ALL, ANY, ALL_OF and ANY_OF over the seven leaves that declare no
/// `sinceVersion`) read word for word as they did before this build learned the later grammars. Every
/// sentence here was written down from the build that read grammar 1 alone, and this file uses nothing
/// that build lacks, so the same file passes on both: on the iPhone's rows and detail sheet
/// (`condition`, `progress`), on the Mac's card (`cardCondition`), on the console's strip
/// (`stripSentence`, the line's threshold) and on a wake's reason.
final class WatchFirstGrammarCopyTests: XCTestCase {
    private typealias F = WatchFixture

    private struct Said {
        let leaf: WatchLeaf
        let one: String, all: String, any: String
        let met: String
        let cardOne: String, cardAll: String, cardAny: String
        let stripOne: String, stripAll: String, stripAny: String
        let reason: String
    }

    private let said: [Said] = [
        Said(leaf: .sessionTurnSettled,
             one: "The session finishes its turn", all: "All sessions finish their turn",
             any: "Any session finishes its turn", met: "finished their turn",
             cardOne: "When the session finishes its turn", cardAll: "When all 3 sessions finish their turns",
             cardAny: "When any 1 of these 3 sessions finishes its turn",
             stripOne: "it finishes its turn", stripAll: "all of them finish their turns",
             stripAny: "any of them finishes its turn", reason: "finished their turn"),
        Said(leaf: .sessionRunTerminal,
             one: "The session ends its run", all: "All sessions end their run", any: "Any session ends its run",
             met: "ended",
             cardOne: "When the session ends", cardAll: "When all 3 sessions end",
             cardAny: "When any 1 of these 3 sessions ends",
             stripOne: "it ends", stripAll: "all of them end", stripAny: "any of them ends", reason: "ended"),
        Said(leaf: .sessionLifecycleTerminal,
             one: "The session is completed or trashed", all: "All sessions are completed or trashed",
             any: "Any session is completed or trashed", met: "completed or trashed",
             cardOne: "When the session is moved to Completed or Trash",
             cardAll: "When all 3 sessions are moved to Completed or Trash",
             cardAny: "When any 1 of these 3 sessions is moved to Completed or Trash",
             stripOne: "it is moved to Completed or Trash", stripAll: "all of them are moved to Completed or Trash",
             stripAny: "any of them is moved to Completed or Trash", reason: "filed away"),
        Said(leaf: .sessionNeedsAttention,
             one: "The session needs attention", all: "All sessions need attention",
             any: "Any session needs attention", met: "need attention",
             cardOne: "When the session asks for an approval", cardAll: "When all 3 sessions ask for an approval",
             cardAny: "When any 1 of these 3 sessions asks for an approval",
             stripOne: "it asks for an approval", stripAll: "all of them ask for an approval",
             stripAny: "any of them asks for an approval", reason: "asked for approval"),
        Said(leaf: .taskTerminal,
             one: "The task finishes", all: "All tasks finish", any: "Any task finishes", met: "finished",
             cardOne: "When the task finishes", cardAll: "When all 3 tasks finish",
             cardAny: "When any 1 of these 3 tasks finishes",
             stripOne: "it finishes", stripAll: "all of them finish", stripAny: "any of them finishes",
             reason: "finished"),
        Said(leaf: .taskFailed,
             one: "The task fails", all: "All tasks fail", any: "Any task fails", met: "failed",
             cardOne: "When the task fails", cardAll: "When all 3 tasks fail",
             cardAny: "When any 1 of these 3 tasks fails",
             stripOne: "it fails", stripAll: "all of them fail", stripAny: "any of them fails", reason: "failed"),
        Said(leaf: .taskDone,
             one: "The task is done", all: "All tasks are done", any: "Any task is done", met: "done",
             cardOne: "When the task is done", cardAll: "When all 3 tasks are done",
             cardAny: "When any 1 of these 3 tasks is done",
             stripOne: "it is done", stripAll: "all of them are done", stripAny: "any of them is done",
             reason: "done"),
    ]

    private func targets(_ leaf: WatchLeaf, _ n: Int, met: Int = 0) -> [[String: Any]] {
        (0..<n).map { F.target("X\($0)", kind: leaf.targetKind == .session ? "SESSION" : "TASK",
                               state: $0 < met ? "SATISFIED" : "OBSERVED") }
    }

    /// The strip's sentence between its lead and its deadline: "it finishes", "all of them finish".
    private func strip(_ watch: Watch) -> String {
        let sentence = WatchProjection.stripSentence(for: watch, now: F.now)
        return String(sentence.dropFirst("Resumes this session when ".count).prefix { $0 != "," })
    }

    func testEveryLeafReadsAsItDidUnderAllAndAny() {
        XCTAssertEqual(said.count, 7)
        for row in said {
            let name = row.leaf.rawValue
            let all = F.all(name), any = F.any(name)
            // The iPhone's rows and the detail sheet.
            XCTAssertEqual(WatchProjection.condition(.all(row.leaf), targetCount: 1), row.one, name)
            XCTAssertEqual(WatchProjection.condition(.any(row.leaf), targetCount: 1), row.one, name)
            XCTAssertEqual(WatchProjection.condition(.all(row.leaf), targetCount: 3), row.all, name)
            XCTAssertEqual(WatchProjection.condition(.any(row.leaf), targetCount: 3), row.any, name)
            XCTAssertEqual(WatchProjection.progress(for: F.watch(predicate: all, targets: targets(row.leaf, 3, met: 1))),
                           "1 of 3 \(row.met)", name)
            XCTAssertEqual(WatchProjection.progress(for: F.watch(predicate: any, targets: targets(row.leaf, 3, met: 1))),
                           "1 \(row.met)", name)
            // The Mac's card.
            XCTAssertEqual(WatchProjection.cardCondition(for: F.watch(predicate: all, targets: targets(row.leaf, 1))),
                           row.cardOne, name)
            XCTAssertEqual(WatchProjection.cardCondition(for: F.watch(predicate: all, targets: targets(row.leaf, 3))),
                           row.cardAll, name)
            XCTAssertEqual(WatchProjection.cardCondition(for: F.watch(predicate: any, targets: targets(row.leaf, 3))),
                           row.cardAny, name)
            // The console's strip.
            XCTAssertEqual(strip(F.watch(predicate: all, targets: targets(row.leaf, 1))), row.stripOne, name)
            XCTAssertEqual(strip(F.watch(predicate: all, targets: targets(row.leaf, 3))), row.stripAll, name)
            XCTAssertEqual(strip(F.watch(predicate: any, targets: targets(row.leaf, 3))), row.stripAny, name)
            // A wake's reason.
            XCTAssertEqual(WatchWakeCard.describeReason("ALL \(name) 2/3"), "2 of 3 \(row.reason)", name)
        }
    }

    func testTheCompositesReadAsTheyDid() {
        let orAnyFails: WatchPredicate = .anyOf([.all(.taskTerminal), .any(.taskFailed)])
        XCTAssertEqual(WatchProjection.condition(orAnyFails, targetCount: 3), "All tasks finish, or any task fails")
        XCTAssertEqual(WatchProjection.condition(orAnyFails, targetCount: 1), "The task finishes, or the task fails")
        XCTAssertEqual(WatchProjection.condition(.allOf([.all(.taskDone), .anyOf([.any(.taskFailed), .all(.taskTerminal)])]),
                                                 targetCount: 3),
                       "All tasks are done and (any task fails, or all tasks finish)")
        let wire: [String: Any] = ["kind": "ANY_OF", "operands": [F.all("TASK_TERMINAL"), F.any("TASK_FAILED")]]
        let watch = F.watch(predicate: wire, targets: F.tasks(3, met: 1))
        XCTAssertEqual(watch.predicate, orAnyFails)
        XCTAssertEqual(WatchProjection.progress(for: watch), "1 of 3 finished")
        XCTAssertEqual(WatchProjection.cardCondition(for: watch), "When all 3 tasks finish, or any 1 of these 3 tasks fails")
        XCTAssertEqual(WatchProjection.cardProgress(for: watch), "1 of 3 met")
        XCTAssertEqual(strip(watch), "all of them finish or any of them fails")
        XCTAssertEqual(strip(F.watch(predicate: wire, targets: F.tasks(1))), "it finishes")
        XCTAssertEqual(WatchWakeCard.describeReason("ANY_OF(ALL TASK_TERMINAL 2/3, ANY TASK_FAILED 1/3)"),
                       "2 of 3 finished · 1 of 3 failed")
        // The line's threshold, and what the Edit sheet offers and sends.
        XCTAssertEqual(WatchProjection.thresholdLabel(.all(.taskTerminal), targets: watch.targets, watches: [watch]),
                       "all 3 tasks")
        XCTAssertEqual(WatchProjection.thresholdLabel(.any(.taskFailed), targets: watch.targets, watches: [watch]),
                       "any 1 of 3 tasks")
        XCTAssertEqual(WatchProjection.thresholdLabel(orAnyFails, targets: watch.targets, watches: [watch]), "all 3 tasks")
        XCTAssertEqual(WatchEditing.conditions(for: watch).first, orAnyFails)
        XCTAssertEqual(WatchEditing.request(for: watch, condition: .all(.taskDone), ttlSeconds: nil),
                       UpdateWatchRequest(predicate: .all(.taskDone)))
        // A term no grammar this build reads has is still said to be unreadable.
        XCTAssertEqual(WatchProjection.condition(.unknown("NONE_OF"), targetCount: 2),
                       "A condition this version of Orbit can't show")
        XCTAssertEqual(WatchProjection.cardCondition(for: F.watch(predicate: ["kind": "NONE_OF", "operands": [] as [Any]])),
                       "When a condition this version of Orbit can't show")
    }
}
