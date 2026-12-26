import XCTest
@testable import OrbitKit

/// The runner and machine words in the reader's language: each English sentence is the one it always was, and the Chinese
/// is the catalog's own.
final class RunnerWordsL10nTests: XCTestCase {
    private let en = OrbitL10n(.en)
    private let zh = OrbitL10n(.zhHans)

    private func assertWords(_ english: String, _ key: String, _ args: [String: OrbitL10n.Argument] = [:],
                             file: StaticString = #filePath, line: UInt = #line, _ say: (OrbitL10n) -> String?) {
        XCTAssertEqual(say(en), english, file: file, line: line)
        XCTAssertEqual(say(zh), zh.t(key, args), file: file, line: line)
        XCTAssertNotEqual(say(zh), say(en), file: file, line: line)
    }

    func testAHeldSessionSaysWhyInTheReadersLanguage() {
        assertWords("Waiting for the clone", OrbitL10n.Projects.runnerCloneWaitTitle) { QueuedClone.waitTitle($0) }
        assertWords("Clone failed", OrbitL10n.Sessions.pickerMachineCloneFailed) { QueuedClone.failedTitle($0) }
        assertWords("Cloning acme/widgets", OrbitL10n.Projects.runnerCloneCloningRepository, ["repository": .text("acme/widgets")]) {
            QueuedClone.title(state: .cloning, repository: "acme/widgets", l10n: $0)
        }
        assertWords("Unpacking", OrbitL10n.Projects.runnerCloneUnpacking) { QueuedClone.stage(state: .cloning, progress: 95, l10n: $0) }
        assertWords("Cloning · 42%", OrbitL10n.Projects.runnerCloneProgress, ["progress": .text("42")]) { QueuedClone.rowLabel(progress: 42, l10n: $0) }
        assertWords("Low disk space", OrbitL10n.Projects.runnerDiskLow) { QueuedDiskLow.title($0) }
        assertWords("Start anyway", OrbitL10n.Projects.runnerStartAnyway) { QueuedDiskLow.startAnyway($0) }
        assertWords("Account paused", OrbitL10n.Sessions.displayAccountPaused) { QueuedAccountPaused.title($0) }
        assertWords("Work is paused, so this session is waiting. Switch it to another account to continue, or resume Work.",
                    OrbitL10n.Projects.runnerAccountPausedText, ["account": .text("Work")]) { QueuedAccountPaused.text(account: "Work", l10n: $0) }
    }

    func testThisMacsSettingsAreInTheReadersLanguage() {
        assertWords(LaunchAtLoginCopy.toggleTitle, OrbitL10n.Projects.runnerLoginOpen) { LaunchAtLoginCopy.toggleTitle($0) }
        assertWords(LaunchAtLoginCopy.sectionTitle, OrbitL10n.Projects.runnerLoginSection) { LaunchAtLoginCopy.sectionTitle($0) }
        XCTAssertTrue(LocalMacSidebarState.matches(query: zh.t(OrbitL10n.Projects.runnerLocalProxyTitle), title: "Mac", hostname: nil, l10n: zh))
        XCTAssertTrue(LocalMacSidebarState.matches(query: "proxy", title: "Mac", hostname: nil, l10n: zh), "English words still find it")
    }

    func testTheHarnessLinesAreInTheReadersLanguage() {
        assertWords(DshRuntime.keyOnlyHintWords(en), OrbitL10n.Projects.runnerDshKeyOnly) { DshRuntime.keyOnlyHintWords($0) }
        assertWords(DshRuntime.readyLineWords(en), OrbitL10n.Settings.runnerDshReady) { DshRuntime.readyLineWords($0) }
        assertWords("New workspace on", OrbitL10n.Sessions.pickerNewWorkspaceOn) { NewWorkspaceCopy.newWorkspaceOn($0) }
    }

    func testABlockedAccountsLineIsInTheReadersLanguage() throws {
        let block = AccountHealthBlock(id: "h1", engine: "cursor", kind: "ACCOUNT_ACTION_REQUIRED", said: nil, since: "", trialRunning: true)
        XCTAssertEqual(AccountHealth.line(block, now: Date()), "Needs action · Cursor refused this account · trying it now")
        XCTAssertEqual(AccountHealth.line(block, now: Date(), l10n: zh),
                       [zh.t(OrbitL10n.Settings.accountHealthNeedsActionRefused, ["product": .text("Cursor")]),
                        zh.t(OrbitL10n.Settings.accountHealthTryingNow)].joined(separator: " · "))
    }
}
