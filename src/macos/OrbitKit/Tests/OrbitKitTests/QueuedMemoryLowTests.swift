import Foundation
import XCTest
@testable import OrbitKit

/// A session held by its Cloud Runner's memory (`queuedReason == "runner_memory_low"`).
/// Copy matches web `src/web/src/lib/runnerSlots.ts` (`MEMORY_LOW_TITLE`, `MEMORY_LOW_WAIT`).
final class QueuedMemoryLowTests: XCTestCase {
    private func repoSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "QueuedMemoryLowTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "\(relative) not found"])
    }

    func testHeldByMemoryLowAndNoOtherGate() throws {
        XCTAssertTrue(QueuedMemoryLow.holds(try QueuedCapacityTests.row("runner_memory_low")))
        XCTAssertTrue(QueuedMemoryLow.holds(status: .pending, queuedReason: "runner_memory_low"))
        for reason in ["disk_below_floor", "runner_at_capacity", "runner_updating", "runner_offline", nil] {
            XCTAssertFalse(QueuedMemoryLow.holds(try QueuedCapacityTests.row(reason)), String(describing: reason))
            XCTAssertFalse(QueuedMemoryLow.holds(status: .pending, queuedReason: reason))
        }
        XCTAssertFalse(QueuedMemoryLow.holds(try QueuedCapacityTests.row(
            "runner_memory_low", status: "RUNNING", runState: "RUNNING")))
        XCTAssertFalse(QueuedMemoryLow.holds(status: .running, queuedReason: "runner_memory_low"))
        XCTAssertFalse(QueuedMemoryLow.holds(status: .failed, queuedReason: "runner_memory_low"))
    }

    func testTheWordsAreTheWebs() throws {
        let web = try repoSource("src/web/src/lib/runnerSlots.ts")
        XCTAssertTrue(web.contains("export const MEMORY_LOW_TITLE = '\(QueuedMemoryLow.title)';"))
        XCTAssertTrue(web.contains("export const MEMORY_LOW_WAIT = '\(QueuedMemoryLow.wait)';"))
        XCTAssertTrue(web.contains("case '\(QueuedMemoryLow.reason)':"))
    }

    func testInSessionWaitCardIsWired() throws {
        let views = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/RunnerUpdatingViews.swift")
        XCTAssertTrue(views.contains("struct MemoryLowCardView: View"))
        XCTAssertTrue(views.contains("Text(QueuedMemoryLow.title)"))
        XCTAssertTrue(views.contains("Text(QueuedMemoryLow.wait)"))
        XCTAssertTrue(views.contains(".accessibilityIdentifier(\"memory-low-card\")"))

        let consoleView = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertTrue(consoleView.contains("QueuedMemoryLow.holds(status: console.sessionStatus, queuedReason: console.sessionQueuedReason)"))
        XCTAssertTrue(consoleView.contains("MemoryLowCardView()"))
    }
}
