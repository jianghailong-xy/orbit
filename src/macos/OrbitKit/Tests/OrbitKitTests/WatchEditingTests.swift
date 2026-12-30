import Foundation
import XCTest
@testable import OrbitKit

/// Follow's choices: conditions that fit the targets, and the deadlines it offers.
final class WatchEditingTests: XCTestCase {
    private typealias F = WatchFixture

    func testConditionsFitTheTargetKind() {
        XCTAssertTrue(WatchEditing.conditions(for: .task).allSatisfy { $0.leaves.allSatisfy { $0.targetKind == .task } })
        XCTAssertTrue(WatchEditing.conditions(for: .session)
            .allSatisfy { $0.leaves.allSatisfy { $0.targetKind == .session } })
        XCTAssertEqual(WatchEditing.conditions(for: .unknown), [])
        // The canonical agent request is on offer (contract vector `all-terminal-or-any-failed`).
        XCTAssertTrue(WatchEditing.conditions(for: .task).contains(.anyOf([.all(.taskTerminal), .any(.taskFailed)])))
    }

    func testDeadlineTitles() {
        XCTAssertEqual(WatchEditing.deadlineChoices.map { WatchEditing.deadlineTitle($0) },
                       ["1 hour", "6 hours", "1 day", "3 days", "7 days", "30 days"])
    }
}
