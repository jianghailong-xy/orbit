import Foundation
import XCTest
@testable import OrbitKit

final class AccountMenuLogicTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_790_640_900)

    private func decodeUser(_ json: String) throws -> User {
        try JSONDecoder().decode(User.self, from: Data(json.utf8))
    }

    private func decodeRunner(_ object: [String: Any]) throws -> Runner {
        let data = try JSONSerialization.data(withJSONObject: object)
        return try JSONDecoder().decode(Runner.self, from: data)
    }

    private func managedState(_ name: String) throws -> ManagedRunnerStatus {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var source: URL?
        for _ in 0..<12 {
            let candidate = directory.appendingPathComponent("src/shared/src/managed-runner-states.fixture.json")
            if FileManager.default.fileExists(atPath: candidate.path) { source = candidate; break }
            directory.deleteLastPathComponent()
        }
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: XCTUnwrap(source))) as? [String: Any]
        let states = try XCTUnwrap(object?["states"] as? [[String: Any]])
        let entry = try XCTUnwrap(states.first { $0["name"] as? String == name }, name)
        let data = try JSONSerialization.data(withJSONObject: XCTUnwrap(entry["status"]))
        return try JSONDecoder().decode(ManagedRunnerStatus.self, from: data)
    }

    // MARK: - Profile row

    func testProfileRowUsesNameAndEmailOrFallsBackToViewProfile() throws {
        let named = try decodeUser(#"{"id":"u1","email":"alice@orbit.dev","name":"Alice"}"#)
        XCTAssertEqual(AccountMenuLogic.profile(user: named), .init(title: "Alice", subtitle: "alice@orbit.dev"))

        let sameAsEmail = try decodeUser(#"{"id":"u1","email":"alice@orbit.dev","name":"alice@orbit.dev"}"#)
        XCTAssertEqual(AccountMenuLogic.profile(user: sameAsEmail), .init(title: "alice@orbit.dev", subtitle: "View profile"))

        let unnamed = try decodeUser(#"{"id":"u1","email":"alice@orbit.dev","name":"   "}"#)
        XCTAssertEqual(AccountMenuLogic.profile(user: unnamed), .init(title: "alice@orbit.dev", subtitle: "View profile"))

        XCTAssertEqual(AccountMenuLogic.profile(user: nil), .init(title: "Profile", subtitle: "View profile"))
    }

    // MARK: - Appearance

    func testCurrentThemeReadsPreferenceAndDefaultsToSystem() throws {
        let none = try decodeUser(#"{"id":"u1","email":"a@b.c"}"#)
        XCTAssertEqual(AccountMenuLogic.currentTheme(none.preferences), .system)

        let light = try decodeUser(#"{"id":"u1","email":"a@b.c","preferences":{"theme":"light"}}"#)
        XCTAssertEqual(AccountMenuLogic.currentTheme(light.preferences), .light)

        let dark = try decodeUser(#"{"id":"u1","email":"a@b.c","preferences":{"theme":"dark"}}"#)
        XCTAssertEqual(AccountMenuLogic.currentTheme(dark.preferences), .dark)

        let unknown = try decodeUser(#"{"id":"u1","email":"a@b.c","preferences":{"theme":"solarized"}}"#)
        XCTAssertEqual(AccountMenuLogic.currentTheme(unknown.preferences), .system)
    }

    func testCurrentLanguageReadsPreferenceAndDefaultsToSystem() throws {
        let none = try decodeUser(#"{"id":"u1","email":"a@b.c"}"#)
        XCTAssertEqual(AccountMenuLogic.currentLanguage(none.preferences), .system)

        let en = try decodeUser(#"{"id":"u1","email":"a@b.c","preferences":{"uiLanguage":"en"}}"#)
        XCTAssertEqual(AccountMenuLogic.currentLanguage(en.preferences), .en)

        let zh = try decodeUser(#"{"id":"u1","email":"a@b.c","preferences":{"uiLanguage":"zh-Hans"}}"#)
        XCTAssertEqual(AccountMenuLogic.currentLanguage(zh.preferences), .zhHans)

        let unknown = try decodeUser(#"{"id":"u1","email":"a@b.c","preferences":{"uiLanguage":"fr"}}"#)
        XCTAssertEqual(AccountMenuLogic.currentLanguage(unknown.preferences), .system)
    }

    // MARK: - Machines

    func testMachinesSummaryHandlesEmptyAllOnlineAndPartial() throws {
        let empty = AccountMenuLogic.machines(runners: [], managedRunnerID: nil, managedStatus: nil, now: now)
        XCTAssertTrue(empty.isEmpty)
        XCTAssertEqual(empty.summary, "None")

        let mbp = try decodeRunner([
            "id": "r1", "name": "mbp", "displayName": "MacBook Pro",
            "status": "ONLINE", "online": true, "lastHeartbeatAt": "2026-09-29T00:14:52Z",
            "capabilities": ["session-worktree-ops-v1", "os:darwin"]
        ])
        let hpc = try decodeRunner([
            "id": "r2", "name": "hpc", "status": "ONLINE", "online": true,
            "lastHeartbeatAt": "2026-09-29T00:14:52Z", "capabilities": ["os:linux"]
        ])
        let offline = try decodeRunner([
            "id": "r3", "name": "old-win", "status": "OFFLINE", "online": false,
            "capabilities": ["os:windows"]
        ])

        let allOnline = AccountMenuLogic.machines(runners: [mbp, hpc], managedRunnerID: nil, managedStatus: nil, now: now)
        XCTAssertEqual(allOnline.summary, "All online")
        XCTAssertEqual(allOnline.onlineCount, 2)
        XCTAssertEqual(allOnline.rows.map(\.os), ["darwin", "linux"])
        XCTAssertEqual(allOnline.rows.map(\.offlineLabel), [nil, nil])

        let partial = AccountMenuLogic.machines(runners: [mbp, hpc, offline], managedRunnerID: nil, managedStatus: nil, now: now)
        XCTAssertEqual(partial.summary, "2 of 3 online")
        XCTAssertEqual(partial.onlineCount, 2)
        XCTAssertEqual(partial.rows.last?.ready, false)
        XCTAssertEqual(partial.rows.last?.offlineLabel, "Offline")
        XCTAssertEqual(partial.rows.last?.os, "windows")
    }

    func testMachinesPinsOrbitCloudFirstAndUsesManagedState() throws {
        let sleeping = try managedState("sleeping")
        let cloudID = try XCTUnwrap(sleeping.runnerId)

        let mbp = try decodeRunner([
            "id": "r1", "name": "mbp", "displayName": "MacBook Pro",
            "status": "ONLINE", "online": true, "lastHeartbeatAt": "2026-09-29T00:14:52Z",
            "capabilities": ["os:darwin"]
        ])
        let cloud = try decodeRunner([
            "id": cloudID, "name": "orbit-cloud", "status": "OFFLINE", "online": false,
            "managed": true, "capabilities": ["os:linux"]
        ])

        let withOwn = AccountMenuLogic.machines(
            runners: [mbp, cloud],
            managedRunnerID: cloudID,
            managedStatus: sleeping,
            now: now
        )
        XCTAssertEqual(withOwn.rows.map(\.name), ["Orbit Cloud", "MacBook Pro"])
        XCTAssertEqual(withOwn.managedRow?.isManaged, true)
        XCTAssertEqual(withOwn.managedRow?.ready, false)
        XCTAssertEqual(withOwn.managedRow?.offlineLabel, "Asleep")
        XCTAssertEqual(withOwn.ownRows.map(\.name), ["MacBook Pro"])
        XCTAssertEqual(withOwn.summary, "1 of 2 online")

        let available = try managedState("available")
        let availableID = try XCTUnwrap(available.runnerId)
        let cloudOnly = try decodeRunner([
            "id": availableID, "name": "orbit-cloud", "status": "ONLINE", "online": true,
            "managed": true
        ])
        let sole = AccountMenuLogic.machines(
            runners: [cloudOnly],
            managedRunnerID: availableID,
            managedStatus: available,
            now: now
        )
        XCTAssertEqual(sole.rows.map(\.name), ["Orbit Cloud"])
        XCTAssertEqual(sole.managedRow?.ready, true)
        XCTAssertNil(sole.managedRow?.offlineLabel)
        XCTAssertEqual(sole.summary, "All online")
    }

    func testMachinesPinsAndDeduplicatesLocalMacAndPreservesWindowsOS() throws {
        let now = Date(timeIntervalSince1970: 1_790_640_900) // 2026-09-29T00:15:00Z
        let cloud = try decodeRunner([
            "id": "r-cloud", "name": "orbit-cloud", "status": "ONLINE", "online": true,
            "managed": true, "capabilities": ["os:linux"]
        ])
        let hpc = try decodeRunner([
            "id": "r-hpc", "name": "HPC", "status": "ONLINE", "online": true,
            "lastHeartbeatAt": "2026-09-29T00:14:55Z", "capabilities": ["os:linux"]
        ])
        let winBox = try decodeRunner([
            "id": "r-win", "name": "win-dev", "displayName": "Windows Workstation",
            "status": "ONLINE", "online": true,
            "lastHeartbeatAt": "2026-09-29T00:14:55Z", "capabilities": ["os:windows"]
        ])
        let localMacRunner = try decodeRunner([
            "id": "r-mac", "name": "longdeMac-mini.local", "displayName": "long’s Mac mini",
            "status": "ONLINE", "online": true,
            "lastHeartbeatAt": "2026-09-29T00:14:55Z", "capabilities": ["os:darwin"]
        ])

        // Connected: Orbit Cloud 1st, unified local Mac 2nd (deduplicated from bottom), then HPC and Windows.
        let connectedLocal = LocalMacSidebarState(
            title: "long’s Mac mini", trailingTag: "This Mac", indicator: .online, runnerID: "r-mac"
        )
        let menu = AccountMenuLogic.machines(
            runners: [hpc, winBox, cloud, localMacRunner],
            managedRunnerID: "r-cloud",
            managedStatus: nil,
            localMac: connectedLocal,
            now: now
        )
        XCTAssertEqual(menu.rows.map(\.name), ["Orbit Cloud", "long’s Mac mini", "HPC", "Windows Workstation"])
        XCTAssertEqual(menu.rows[1].isLocalMac, true)
        XCTAssertEqual(menu.rows[1].tag, "This Mac")
        XCTAssertEqual(menu.rows[1].runnerID, "r-mac")
        XCTAssertEqual(menu.rows[1].localIndicator, .online)
        XCTAssertEqual(menu.rows[3].os, "windows")
        XCTAssertEqual(menu.summary, "All online")

        // Not connected with zero server runners: still surfaces "This Mac · Off" in the submenu.
        let notConnected = LocalMacSidebarState(
            title: "This Mac", trailingTag: "Off", indicator: .notConnected, runnerID: nil
        )
        let emptyMenu = AccountMenuLogic.machines(
            runners: [],
            managedRunnerID: nil,
            managedStatus: nil,
            localMac: notConnected,
            now: now
        )
        XCTAssertFalse(emptyMenu.isEmpty)
        XCTAssertEqual(emptyMenu.rows.count, 1)
        XCTAssertEqual(emptyMenu.rows[0].name, "This Mac")
        XCTAssertEqual(emptyMenu.rows[0].tag, "Off")
        XCTAssertNil(emptyMenu.rows[0].runnerID)
        XCTAssertEqual(emptyMenu.summary, "None")
    }

    // MARK: - Model routing

    func testModelRoutingValueMatchesPreferences() throws {
        let defaultUser = try decodeUser(#"{"id":"u1","email":"a@b.c"}"#)
        XCTAssertEqual(AccountMenuLogic.modelRoutingValue(defaultUser.preferences), "Balance")

        let cost = try decodeUser(#"{"id":"u1","email":"a@b.c","preferences":{"optimizeFor":"cost"}}"#)
        XCTAssertEqual(AccountMenuLogic.modelRoutingValue(cost.preferences), "Cost")

        let off = try decodeUser(#"{"id":"u1","email":"a@b.c","preferences":{"modelRouting":false,"optimizeFor":"intelligence"}}"#)
        XCTAssertEqual(AccountMenuLogic.modelRoutingValue(off.preferences), "Off")
    }
}
