import Foundation
import XCTest
@testable import OrbitKit

/// Shared catalog-key parity between Web `src/web/src/lib/runnerSlots.ts` (runner_updating half) and
/// OrbitKit's `RunnerUpdating`, verifying identical `settings.*` catalog keys and `en`/`zh-Hans` output.
final class RunnerUpdatingCopyParityTests: XCTestCase {
    private static let webCopy = "src/web/src/lib/runnerSlots.ts"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/RunnerUpdating.swift"

    private static let sharedKeys: [String] = [
        "runnerUpdatingTitle",
        "runnerUpdatingTag",
        "runnerStoppingTitle",
        "runnerStoppingTag",
        "runnerUpdatingQueued",
        "runnerUpdatingTheRunner",
        "runnerUpdatingIt",
        "runnerUpdatingTurnsFinish",
        "runnerUpdatingMoreTurns",
        "runnerUpdatingStoppingLead",
        "runnerUpdatingToVersionLead",
        "runnerUpdatingBareLead",
        "runnerUpdatingStartsNoNewWork",
        "runnerUpdatingTurnsEnd",
        "runnerUpdatingSessionStartsRightAfter",
        "runnerUpdatingSessionStartsOnceBack",
        "runnerUpdatingMessageStopsAfterTurns",
        "runnerUpdatingMessageStopsNow",
        "runnerUpdatingMessageUpdatesToAfterTurns",
        "runnerUpdatingMessageUpdatesAfterTurns",
        "runnerUpdatingMessageUpdatesToNow",
        "runnerUpdatingMessageUpdatesNow",
        "runnerUpdatingWaitingLessThanMinute",
        "runnerUpdatingWaitingMinutes",
        "runnerUpdatingWaitingHours",
        "runnerUpdatingWaitingHoursMinutes",
        "runnerAccountInUseUntitled",
        "poolListSeparator",
        "poolListLastSeparator",
    ]

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webCopy).path) { return dir }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "RunnerUpdatingCopyParityTests", code: 1)
    }

    private func source(_ relative: String) throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(relative), encoding: .utf8)
    }

    func testSharedCatalogKeysMatchAcrossWebAndSwift() throws {
        let web = try source(Self.webCopy)
        let swift = try source(Self.swiftCopy)
        for key in Self.sharedKeys {
            XCTAssertTrue(web.contains("settings.\(key)"), "Web runnerSlots.ts missing settings.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Settings.\(key)"), "Swift RunnerUpdating.swift missing OrbitL10n.Settings.\(key)")
        }
        XCTAssertTrue(web.contains("gate?.queuedReason === '\(RunnerUpdating.reason)'"))
        XCTAssertTrue(web.contains("gate?.queuedRunnerUpdate?.stopping === true"))
    }

    func testUpdatingAndStoppingRenderInEnglishAndSimplifiedChinese() {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)

        let board = RunnerUpdatingTests.held()
        XCTAssertEqual(RunnerUpdating.title(board, l10n: en), "Runner updating")
        XCTAssertEqual(RunnerUpdating.title(board, l10n: zh), zh.t(OrbitL10n.Settings.runnerUpdatingTitle))
        XCTAssertNotEqual(RunnerUpdating.title(board, l10n: en), RunnerUpdating.title(board, l10n: zh))

        let enPlain = RunnerUpdating.plain(RunnerUpdating.description(board, machine: "studio-mac", l10n: en))
        let zhPlain = RunnerUpdating.plain(RunnerUpdating.description(board, machine: "studio-mac", l10n: zh))
        XCTAssertEqual(
            enPlain,
            "studio-mac is updating to 0.1.254. It starts no new work until 2 turns finish: Backfill missing shard rows and Why are 11-08 metrics zero. This session starts right after."
        )
        XCTAssertTrue(zhPlain.contains("studio-mac"))
        XCTAssertTrue(zhPlain.contains("0.1.254"))
        XCTAssertNotEqual(enPlain, zhPlain)

        let stopping = RunnerUpdatingTests.held(active: 2, version: nil, stopping: true)
        XCTAssertEqual(RunnerUpdating.title(stopping, l10n: en), "Runner stopping")
        XCTAssertEqual(RunnerUpdating.title(stopping, l10n: zh), zh.t(OrbitL10n.Settings.runnerStoppingTitle))
        XCTAssertEqual(
            RunnerUpdating.messageText(stopping, machine: "HPC", l10n: en),
            "HPC starts no new turns until 2 turns finish, then stops. This message is sent once it is back."
        )
        XCTAssertNotEqual(
            RunnerUpdating.messageText(stopping, machine: "HPC", l10n: en),
            RunnerUpdating.messageText(stopping, machine: "HPC", l10n: zh)
        )

        XCTAssertEqual(RunnerUpdating.waited(board, now: RunnerUpdatingTests.now, l10n: en), "Waiting 38 min")
        XCTAssertEqual(
            RunnerUpdating.waited(board, now: RunnerUpdatingTests.now, l10n: zh),
            zh.t(OrbitL10n.Settings.runnerUpdatingWaitingMinutes, ["minutes": .text("38")])
        )
    }
}
