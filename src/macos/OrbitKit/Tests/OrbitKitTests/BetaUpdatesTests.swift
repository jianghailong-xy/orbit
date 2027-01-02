import Foundation
import XCTest
@testable import OrbitKit

/// Beta updates on the Apple clients (docs/runner-beta-updates-design.md, D2 and "What the owner sees"): the account's
/// `acceptBetaUpdates` (absent = off) as the last row of Settings › General on iOS and the Mac, and the held card
/// ("Beta <latest> available · Beta updates are off", Beta updates…) in the Update card's place on a runner the account
/// holds back, self-managed (GET /runners) and Orbit Cloud (its managed status) alike — no Update Now, no update dot.
final class BetaUpdatesTests: XCTestCase {

    // MARK: the preference

    private func preferences(_ json: String) throws -> UserPreferences {
        try JSONDecoder().decode(UserPreferences.self, from: Data(json.utf8))
    }

    func testBetaUpdatesIsOffUnlessTheAccountSaysTrue() throws {
        XCTAssertFalse(try preferences("{}").betaUpdatesOn, "absent is off")
        XCTAssertFalse(try preferences(#"{"acceptBetaUpdates": false}"#).betaUpdatesOn)
        XCTAssertFalse(try preferences(#"{"acceptBetaUpdates": "true"}"#).betaUpdatesOn, "only a boolean true turns it on")
        XCTAssertNil(try preferences(#"{"acceptBetaUpdates": "true"}"#).acceptBetaUpdates, "a stray value never fails `me`")
        XCTAssertTrue(try preferences(#"{"acceptBetaUpdates": true}"#).betaUpdatesOn)
    }

    func testTheSwitchWritesAcceptBetaUpdatesAlone() throws {
        let on = try JSONSerialization.jsonObject(with: JSONEncoder().encode(UpdatePreferencesRequest(acceptBetaUpdates: true)))
        XCTAssertEqual(on as? [String: Bool], ["acceptBetaUpdates": true])
        let off = try JSONSerialization.jsonObject(with: JSONEncoder().encode(UpdatePreferencesRequest(acceptBetaUpdates: false)))
        XCTAssertEqual(off as? [String: Bool], ["acceptBetaUpdates": false])
    }

    // MARK: where the row is

    func testTheRowIsTheLastSectionOfGeneral() throws {
        XCTAssertEqual(SessionSettings.groups.last, .updates, "Updates ends iOS' General page, as the web's")
        let place = try XCTUnwrap(SettingsFromConversation.place("acceptBetaUpdates"))
        XCTAssertEqual(place.page, .general)
        XCTAssertEqual(place.title, "Beta updates")
        XCTAssertEqual(SettingsFromConversation.pathLabel(place), "Settings › General › Updates")
        XCTAssertEqual(SettingsFromConversation.valueLabel("acceptBetaUpdates", .bool(true)), "On")
    }

    // MARK: the held card's status

    private func runner(_ extra: String = "") throws -> Runner {
        let json = #"{"id":"R1","name":"studio","online":true,"version":"0.2.2-beta.5","runsAsRoot":true"# + extra + "}"
        return try JSONDecoder().decode(Runner.self, from: Data(json.utf8))
    }

    private func managedStatus(_ tail: String) throws -> ManagedRunnerStatus {
        let json = """
        {"contractVersion": 1, "enabled": true, "revision": 3, "managementState": "READY", "desiredState": "RUNNING",
         "runnerId": "runner-1", "workspaceId": null, "heartbeatStatus": "ONLINE", "lastHeartbeatAt": null, "usable": true,
         "reason": null, "retryAfter": null, "initialProvider": "claude",
         "actions": {"canEnsure": false, "canWake": false, "canSleep": true, "canRetry": false, "canDelete": false}\(tail)}
        """
        return try JSONDecoder().decode(ManagedRunnerStatus.self, from: Data(json.utf8))
    }

    private let available = """
        , "update": {"running": {"sha": "95884b154feb", "version": "0.2.2-beta.5"},
                     "current": {"sha": "1a2b3c4d5e6f", "version": "0.2.2-beta.7"}, "phase": "available"}
        """

    func testASelfManagedRunnerReadsItsHold() throws {
        XCTAssertEqual(RunnerBetaHeld.held(try runner(#","betaHeld":{"latest":"0.2.2-beta.7"}"#).betaHeld), "0.2.2-beta.7")
        XCTAssertNil(RunnerBetaHeld.held(try runner().betaHeld), "absent: not held")
        XCTAssertNil(RunnerBetaHeld.held(try runner(#","betaHeld":{}"#).betaHeld), "an unreadable hold is no hold, not a failed list")
    }

    /// Its version line says only the version: the card says why it stays, not that a release installs when idle.
    func testAHeldRunnersVersionLineHasNoInstallNote() throws {
        let held = try runner(#","betaHeld":{"latest":"0.2.2-beta.7"}"#)
        XCTAssertEqual(RunnerPageFormat.versionValue(held, latest: "0.2.2-beta.7", managed: false), "0.2.2-beta.5")
        XCTAssertEqual(RunnerPageFormat.versionValue(try runner(), latest: "0.2.2-beta.7", managed: false),
                       "0.2.2-beta.5 · 0.2.2-beta.7 installs when no turn is running", "an unheld runner keeps its note")
    }

    /// Orbit Cloud's hold comes on its managed status, and lights no update dot.
    func testAnOrbitCloudHoldLightsNoUpdateDot() throws {
        let held = try managedStatus(available + #", "betaHeld": {"latest": "0.2.2-beta.7"}"#)
        XCTAssertEqual(RunnerBetaHeld.held(held.betaHeld), "0.2.2-beta.7")
        XCTAssertFalse(ManagedRunnerUpdateLogic.showsDot(held), "no update dot for a held beta")
        let unheld = try managedStatus(available)
        XCTAssertNil(unheld.betaHeld)
        XCTAssertTrue(ManagedRunnerUpdateLogic.showsDot(unheld), "an unheld build still lights it")
    }

    func testTheCardSaysWhatTheWebCardSays() throws {
        XCTAssertEqual(RunnerPageCopy.runnerBetaHeldTitle(latest: "0.2.2-beta.7"), "Beta 0.2.2-beta.7 available · Beta updates are off")
        XCTAssertEqual(RunnerPageCopy.RUNNER_BETA_HELD_ACTION, "Beta updates…")
        let web = try source("src/web/src/lib/runnerCopy.ts")
        XCTAssertTrue(web.contains("settings.runnerBetaHeldTitle"))
        XCTAssertTrue(web.contains("settings.runnerBetaHeldAction"))
    }

    /// The row's words are the shared table's (`PERSONAL_SETTINGS.acceptBetaUpdates`), which web and Android draw too.
    func testTheRowSaysWhatTheSharedTableSays() throws {
        XCTAssertEqual(SettingsCopy.betaUpdates, "Beta updates")
        let shared = try source("src/shared/src/settingsIndex.ts")
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        XCTAssertTrue(shared.contains("'acceptBetaUpdates', '/settings/general', '\(SettingsCopy.betaUpdates)', '\(SettingsCopy.betaUpdatesHint)',"),
                      "settingsIndex.ts's acceptBetaUpdates row no longer says what the Apple clients say")
        let web = try source("src/web/src/pages/settings/GeneralPage.tsx")
        XCTAssertTrue(web.contains("<SettingsSection title={t('settings.updates')}>"))
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Settings.updates), SettingsCopy.updates)
    }

    // MARK: the views draw it

    /// iOS' General page: the Updates section's switch, off unless the account says true, written as `acceptBetaUpdates`.
    func testIOSGeneralDrawsTheSwitch() throws {
        let sheet = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsSheet.swift")
        let page = code(try slice(sheet, from: "private struct SessionSettingsPage: View {", to: "// MARK: - Notifications"))
        for part in ["case .updates:", "updatesSection", "Toggle(l10n.t(OrbitL10n.Settings.betaUpdates), isOn: $betaUpdates)",
                     ".settingRow(\"acceptBetaUpdates\")", "SettingsHeader(l10n.t(OrbitL10n.Settings.updates))",
                     "Text(l10n.t(OrbitL10n.Settings.betaUpdatesDescription))", "@State private var betaUpdates = false",
                     "betaUpdates = p?.betaUpdatesOn ?? false",
                     "guard (model.user?.preferences?.betaUpdatesOn ?? false) != value else { return }",
                     "UpdatePreferencesRequest(acceptBetaUpdates: value)"] {
            XCTAssertTrue(page.contains(part), "iOS' General page has no `\(part)`")
        }
    }

    /// The Mac's General page: the same switch in a last Updates section.
    func testMacGeneralDrawsTheSwitch() throws {
        let pages = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacCorePages.swift")
        let page = code(try slice(pages, from: "struct SettingsMacGeneralPage: View {", to: "\n// MARK: -"))
        let body = try slice(page, from: "SettingsMacPageBody {", to: "}")
        XCTAssertTrue(body.contains("orchestrationSection\n            updatesSection\n"), "Updates is General's last section")
        for part in ["SettingsMacSection(title: l10n.t(OrbitL10n.Settings.updates))", "SettingsMacRow(title: l10n.t(OrbitL10n.Settings.betaUpdates),",
                     "description: l10n.t(OrbitL10n.Settings.betaUpdatesDescription),", "SettingsMacSwitch(label: l10n.t(OrbitL10n.Settings.betaUpdates), isOn: $betaUpdates)",
                     "settingRowBlock(\"acceptBetaUpdates\")", "@State private var betaUpdates = false",
                     "betaUpdates = p?.betaUpdatesOn ?? false",
                     "guard (model.user?.preferences?.betaUpdatesOn ?? false) != betaUpdates else { return }",
                     "UpdatePreferencesRequest(acceptBetaUpdates: betaUpdates)"] {
            XCTAssertTrue(page.contains(part), "the Mac's General page has no `\(part)`")
        }
    }

    /// The held card stands in the Update card's place on both kinds of runner page, and offers no Update Now.
    func testTheHeldCardTakesTheUpdateCardsPlace() throws {
        let card = code(try source("src/macos/OrbitApp/Sources/OrbitApp/Views/RunnerBetaHeldSection.swift"))
        XCTAssertTrue(card.contains("Text(RunnerPageCopy.runnerBetaHeldTitle(latest: latest, l10n: l10n))"))
        XCTAssertTrue(card.contains("Text(RunnerPageCopy.betaHeldAction(l10n))"))
        XCTAssertEqual(RunnerPageCopy.betaHeldAction(OrbitL10n(.en)), RunnerPageCopy.RUNNER_BETA_HELD_ACTION)
        XCTAssertNotEqual(RunnerPageCopy.betaHeldAction(OrbitL10n(.zhHans)), RunnerPageCopy.RUNNER_BETA_HELD_ACTION)
        XCTAssertTrue(card.contains("SettingsFromConversation.place(\"acceptBetaUpdates\")"), "the button opens the Beta updates row")
        XCTAssertTrue(card.contains("model.openSettings(at: place)"))
        XCTAssertFalse(card.contains("UPDATE_NOW"), "no Update Now on a held card")

        let page = code(try source("src/macos/OrbitApp/Sources/OrbitApp/Views/SkillsRunnersView.swift"))
        let selfManaged = try slice(page, from: "ManagedRunnerUpdateSection(managedRunner: managedRunner, onNotice: show)",
                                    to: "updateSection(card)")
        XCTAssertTrue(selfManaged.contains("} else if !managedWaiting, (!teamShared || access.manages), let latest = RunnerBetaHeld.held(runner.betaHeld) {\n"
                                           + "                RunnerBetaHeldSection(latest: latest)\n"
                                           + "                    .disabled(!access.manages)\n"
                                           + "            } else if !managedWaiting, (!teamShared || access.manages), let card = RunnerPageFormat.updateCard(runner, now: now, l10n: l10n) {"),
                      "a self-managed runner's hold is drawn before, and in place of, its Update card")
        XCTAssertTrue(page.contains("RunnerPageFormat.isBehindLatest(runner, latest: runners.latestVersion), RunnerBetaHeld.held(runner.betaHeld) == nil,"),
                      "About offers no Update Runner Now for a held beta")

        let managed = code(try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ManagedRunnerUpdateSection.swift"))
        XCTAssertTrue(managed.contains("if let latest = RunnerBetaHeld.held(managedRunner.status?.betaHeld) {\n"
                                       + "            RunnerBetaHeldSection(latest: latest)\n"
                                       + "        } else if let card = ManagedRunnerUpdateLogic.card("),
                      "Orbit Cloud's hold is drawn in place of its Update card and its Update Now")
    }

    // MARK: sources

    private struct SourceMissing: Error { let path: String }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }
}
