import Foundation
import XCTest
import OrbitKit
@testable import OrbitApp

/// The Mac app's Sparkle channel follows the account (docs/runner-beta-updates-design.md, D2): `beta` is allowed only
/// while the signed-in account has Beta updates on; signed out, or before the first read, the value last read is used,
/// and off when none was ever read. The Mac's own Receive beta updates switch is gone.
final class BetaUpdatesChannelTests: XCTestCase {
    private var suiteName = ""
    private var defaults: UserDefaults!

    override func setUp() {
        super.setUp()
        suiteName = "BetaUpdatesChannelTests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suiteName)
        defaults = nil
        super.tearDown()
    }

    private func user(_ preferences: String?) throws -> User {
        let prefs = preferences.map { #","preferences":\#($0)"# } ?? ""
        let json = #"{"id":"u1","email":"owner@orbit.test","name":"Owner","role":"USER""# + prefs + "}"
        return try JSONDecoder().decode(User.self, from: Data(json.utf8))
    }

    func testTheAccountOnAllowsBeta() throws {
        let channel = BetaUpdatesChannel(defaults: defaults)
        channel.accountRead(try user(#"{"acceptBetaUpdates": true}"#))
        XCTAssertTrue(channel.allowsBeta)
        XCTAssertEqual(channel.allowedChannels, ["beta"])
    }

    func testTheAccountOffAllowsNoBeta() throws {
        let channel = BetaUpdatesChannel(defaults: defaults)
        channel.accountRead(try user(#"{"acceptBetaUpdates": true}"#))
        channel.accountRead(try user("{}"))
        XCTAssertFalse(channel.allowsBeta, "absent is off, and the account decides")
        XCTAssertEqual(channel.allowedChannels, [])
        channel.accountRead(try user(#"{"acceptBetaUpdates": false}"#))
        XCTAssertEqual(channel.allowedChannels, [])
    }

    /// A later launch, signed out (or before its first read of the account), uses the value the Mac last read.
    func testSignedOutWithAStoredTrueUsesIt() throws {
        BetaUpdatesChannel(defaults: defaults).accountRead(try user(#"{"acceptBetaUpdates": true}"#))
        let nextLaunch = BetaUpdatesChannel(defaults: defaults)
        XCTAssertTrue(nextLaunch.allowsBeta)
        XCTAssertEqual(nextLaunch.allowedChannels, ["beta"])
    }

    /// Never read: off — and the old Mac-only switch's default is not the source any more.
    func testSignedOutWithNothingStoredIsOff() {
        defaults.set(true, forKey: "ReceiveBetaUpdates")
        let channel = BetaUpdatesChannel(defaults: defaults)
        XCTAssertFalse(channel.allowsBeta)
        XCTAssertEqual(channel.allowedChannels, [])
    }

    /// An answer with no preferences in it says nothing about Beta updates: the last value read stays.
    func testAnAnswerWithoutPreferencesKeepsTheLastValue() throws {
        let channel = BetaUpdatesChannel(defaults: defaults)
        channel.accountRead(try user(#"{"acceptBetaUpdates": true}"#))
        channel.accountRead(try user(nil))
        XCTAssertTrue(channel.allowsBeta)
    }

    // MARK: the Mac's own switch is gone

    private func appSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<8 {
            let candidate = dir.appendingPathComponent("Sources/OrbitApp").appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "BetaUpdatesChannelTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "no \(relative)"])
    }

    func testTheMacsOwnSwitchIsGone() throws {
        // SettingsMacPage.swift holds the page list that SettingsAdminView.swift used to.
        for file in ["Views/SettingsMacPage.swift", "Views/SettingsMacCorePages.swift", "Views/SettingsMacShell.swift"] {
            let text = try appSource(file)
            XCTAssertFalse(text.contains("Receive beta updates"), "\(file) still draws the Mac's own switch")
            XCTAssertFalse(text.contains("betaChannel"), "\(file) still binds the Mac's own switch")
            XCTAssertFalse(text.contains("SettingsMacUpdatesPage"), "\(file) still has the Mac's Updates page")
        }
        XCTAssertFalse(SettingsMacPage.allCases.map(\.rawValue).contains("updates"), "Settings has no Updates page of the Mac's own")
        let updater = try appSource("UpdaterModel.swift")
        XCTAssertFalse(updater.contains("\"ReceiveBetaUpdates\""), "the old default is no longer read")
        XCTAssertFalse(updater.contains("var betaChannel"), "no switch of the Mac's own to bind")
        XCTAssertTrue(updater.contains("channel.allowedChannels"), "Sparkle asks the account-driven channel")
    }

    /// Every read of the account reaches the updater, from launch on (the snapshot's account included).
    func testTheAppHandsEachReadOfTheAccountToTheUpdater() throws {
        let app = try appSource("OrbitApp.swift")
        XCTAssertTrue(app.contains(".onChange(of: model.user, initial: true) { _, user in\n"
                                   + "                    if let user { updater.accountRead(user) }"))
    }
}
