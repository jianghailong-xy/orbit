#if os(macOS)
import XCTest
import OrbitKit
@testable import OrbitApp

/// Session settings belong to the conversation they were opened on (matching web `WorkspaceView.tsx`):
/// switching to another session or leaving the conversation closes the panel rather than carrying it over.
@MainActor
final class MacSessionSettingsTests: XCTestCase {
    func testSwitchingSessionsClosesSessionSettings() {
        let app = AppModel()
        app.selectedAgentSessionID = "s1"
        app.toggleMacSessionSettings()
        XCTAssertEqual(app.macSessionSettingsID, "s1")
        XCTAssertTrue(app.macSessionSettingsOpen)

        app.selectedAgentSessionID = "s2"
        XCTAssertNil(app.macSessionSettingsID)
        XCTAssertFalse(app.macSessionSettingsOpen)

        // Returning to the first session keeps the panel closed.
        app.selectedAgentSessionID = "s1"
        XCTAssertNil(app.macSessionSettingsID)
        XCTAssertFalse(app.macSessionSettingsOpen)
    }

    func testLeavingConversationClosesSessionSettings() {
        let app = AppModel()
        app.selectedAgentSessionID = "s1"
        app.toggleMacSessionSettings()
        XCTAssertEqual(app.macSessionSettingsID, "s1")

        // Entering compose closes it and returning to the session does not reopen it.
        app.nav.path = [.compose(agentID: "a1", folderID: nil)]
        XCTAssertNil(app.macSessionSettingsID)
        XCTAssertFalse(app.macSessionSettingsOpen)

        app.selectedAgentSessionID = "s1"
        XCTAssertNil(app.macSessionSettingsID)

        // Switching sections closes it too.
        app.toggleMacSessionSettings()
        XCTAssertEqual(app.macSessionSettingsID, "s1")
        app.selectedSection = .tasks
        XCTAssertNil(app.macSessionSettingsID)
        XCTAssertFalse(app.macSessionSettingsOpen)

        app.selectedSection = .agents
        XCTAssertNil(app.macSessionSettingsID)

        // Clearing the selected session closes it.
        app.toggleMacSessionSettings()
        XCTAssertEqual(app.macSessionSettingsID, "s1")
        app.selectedAgentSessionID = nil
        XCTAssertNil(app.macSessionSettingsID)
        XCTAssertFalse(app.macSessionSettingsOpen)
    }

    func testSwitchingSessionsClearsPendingRenameFocus() {
        let app = AppModel()
        app.selectedAgentSessionID = "s1"
        app.renameInMacSessionSettings()
        XCTAssertEqual(app.macSessionSettingsID, "s1")
        XCTAssertTrue(app.macSessionSettingsFocusName)

        app.selectedAgentSessionID = "s2"
        XCTAssertNil(app.macSessionSettingsID)
        XCTAssertFalse(app.macSessionSettingsOpen)
        XCTAssertFalse(app.macSessionSettingsFocusName)
    }

    func testOpeningWithoutASessionDoesNotArmSettings() {
        let app = AppModel()
        app.toggleMacSessionSettings()
        XCTAssertFalse(app.macSessionSettingsOpen)
        app.renameInMacSessionSettings()
        XCTAssertFalse(app.macSessionSettingsOpen)
        XCTAssertFalse(app.macSessionSettingsFocusName)

        app.selectedAgentSessionID = "s1"
        XCTAssertNil(app.macSessionSettingsID)
    }
}
#endif
