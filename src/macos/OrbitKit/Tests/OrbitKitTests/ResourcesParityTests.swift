import XCTest
import Foundation
@testable import OrbitKit

final class ResourcesParityTests: XCTestCase {
    private func repoRoot() throws -> URL {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { url.deleteLastPathComponent() }
        return url
    }

    func testUserAndPreferencesDecodeResourcesCapabilitiesAndSwitches() throws {
        let json = """
        {
          "id": "u1",
          "email": "owner@orbit.test",
          "name": "Owner",
          "sandboxesAvailable": true,
          "previewsAvailable": true,
          "servicesAvailable": true,
          "billingAvailable": true,
          "preferences": {
            "sandboxesEnabled": true,
            "previewsEnabled": false,
            "servicesEnabled": false
          }
        }
        """
        let user = try JSONDecoder().decode(User.self, from: Data(json.utf8))
        XCTAssertEqual(user.sandboxesAvailable, true)
        XCTAssertEqual(user.previewsAvailable, true)
        XCTAssertEqual(user.servicesAvailable, true)
        XCTAssertEqual(user.billingAvailable, true)
        XCTAssertEqual(user.preferences?.sandboxesOn, true)
        XCTAssertEqual(user.preferences?.previewsOn, false)
        XCTAssertEqual(user.preferences?.servicesOn, false)

        let patch = UpdatePreferencesRequest(previewsEnabled: true, servicesEnabled: true)
        let encoded = try String(data: JSONEncoder().encode(patch), encoding: .utf8)
        XCTAssertTrue(encoded?.contains("\"previewsEnabled\":true") == true)
        XCTAssertTrue(encoded?.contains("\"servicesEnabled\":true") == true)
    }

    func testAccountBillingDecodesRealPayloadsAndFormatsPlanBalanceAndNotice() throws {
        struct Bucket: Decodable {
            let view: AccountBillingView
            let entries: [BillingEntryView]
        }
        let data = try Data(contentsOf: try repoRoot().appendingPathComponent("src/web/src/test/billingStates.json"))
        let states = try JSONDecoder().decode([String: Bucket].self, from: data)

        let proYuan = try XCTUnwrap(states["proYuan"])
        XCTAssertEqual(AccountBilling.planTitle(proYuan.view.plan), "Pro")
        XCTAssertEqual(AccountBilling.planDescription(proYuan.view), "¥99 a month. Renews on Feb 14.")
        XCTAssertEqual(AccountBilling.moneyText(75, currency: "CNY"), "¥75.00")
        XCTAssertEqual(AccountBilling.moneyText(-3.6, currency: "CNY"), "−¥3.60")
        XCTAssertNil(AccountBilling.notice(for: proYuan.view, low: true))

        let proCap = try XCTUnwrap(states["proDollarsCap"])
        XCTAssertEqual(AccountBilling.planDescription(proCap.view), "$15 a month. Renews on Feb 14.")
        XCTAssertEqual(AccountBilling.moneyText(8.8, currency: "USD"), "$8.80")
        XCTAssertEqual(AccountBilling.balanceUseLine(try XCTUnwrap(proCap.view.money)),
                       "All of it is for extra usage, about 220 core-hours")

        let free = try XCTUnwrap(states["free"])
        XCTAssertTrue(free.view.hasMoneyField)
        XCTAssertNil(free.view.money)
        XCTAssertEqual(AccountBilling.resolvedMoney(for: free.view, hostname: "orbitd.io")?.currency, "USD")
        XCTAssertEqual(AccountBilling.resolvedMoney(for: free.view, hostname: "orbitd.work")?.currency, "CNY")
        XCTAssertEqual(AccountBilling.resolvedMoney(for: free.view, hostname: "www.orbitd.work")?.coreHourPrice, 0.2)
        XCTAssertEqual(AccountBilling.resolvedMoney(for: free.view, hostname: "sub.orbitd.work")?.currency, "USD")

        let teamMember = try XCTUnwrap(states["teamMember"])
        XCTAssertFalse(teamMember.view.hasMoneyField)
        XCTAssertNil(AccountBilling.resolvedMoney(for: teamMember.view))

        let freeEmpty = try XCTUnwrap(states["freeEmpty"])
        let notice = try XCTUnwrap(AccountBilling.notice(for: freeEmpty.view, low: false))
        XCTAssertEqual(notice.tone, .error)
        XCTAssertEqual(notice.title, "No money left for extra usage. 1 sandbox is waiting.")
        XCTAssertEqual(notice.description,
                       "An administrator of this Orbit server can add to the balance. Included core-hours come back on Feb 1.")
    }

    func testHostedServicesDecodesPayloadsAndFormatsStatesAndValidation() throws {
        struct Payloads: Decodable {
            let usage: SandboxUsage
            let services: [HostedService]
        }
        let data = try Data(contentsOf: try repoRoot().appendingPathComponent("src/web/src/test/servicePayloads.json"))
        let payloads = try JSONDecoder().decode(Payloads.self, from: data)
        XCTAssertEqual(payloads.usage.months.first?.coreHours, 14.5)
        XCTAssertEqual(payloads.usage.months.first?.services?.first?.coreHours, 12.25)
        XCTAssertEqual(payloads.usage.days?.first?.services, 2)
        XCTAssertFalse(payloads.services.isEmpty)

        let first = payloads.services[0]
        XCTAssertEqual(AccountServices.badgeInfo(first).label, "Healthy")
        XCTAssertEqual(AccountServices.badgeInfo(first).tone, .healthy)
        XCTAssertEqual(AccountServices.runningNowLine(runningCount: 1, cores: 0.5), "1 app running (0.5 core)")
        XCTAssertEqual(AccountServices.runningNowLine(runningCount: 0, cores: 0), "Nothing is running right now")

        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(AccountServices.badgeInfo(first, l10n: zh).label, "健康")
        XCTAssertEqual(AccountServices.runningNowLine(runningCount: 1, cores: 0.5, l10n: zh), "1 个应用正在运行（0.5 核）")

        XCTAssertTrue(AccountServices.isValidVariableName("LOG_LEVEL"))
        XCTAssertTrue(AccountServices.isValidVariableName("_ internal_1".replacingOccurrences(of: " ", with: "")))
        XCTAssertFalse(AccountServices.isValidVariableName("1ST"))
        XCTAssertTrue(AccountServices.isValidSecretName("API_KEY_2"))
        XCTAssertFalse(AccountServices.isValidSecretName("api_key"))
        XCTAssertFalse(AccountServices.isValidSecretName("_API_KEY"))
    }

    func testSandboxHoldAndPreviewsFormatting() throws {
        let heldRow = AccountSandbox(id: "s1", state: "QUEUED", imageRef: "ubuntu:24.04",
                                     createdAt: "2027-01-01T00:00:00Z", hold: "BALANCE_EMPTY",
                                     message: "Held until balance is added")
        XCTAssertEqual(AccountSandboxes.queuedPlaceLine(heldRow), "Held: the balance is too low for extra usage")
        XCTAssertEqual(AccountSandboxes.queuedLine(heldRow), "Held until balance is added")
        XCTAssertEqual(AccountSandboxes.runningNowLine(count: 1, cores: 2, queued: 1, held: 1),
                       "1 running now · 2 cores · adds 2 core-hours an hour · 1 waiting for room · 1 held")

        let preview = SandboxPreview(id: "p1", sandboxId: "s1", url: "https://p1.orbitd.app", port: 3000,
                                     visibility: "owner", state: "LIVE", filesReason: "RUNNER_NO_ANSWER")
        XCTAssertTrue(AccountSandboxes.previewShowsTryAgain(preview))
        XCTAssertTrue(AccountSandboxes.previewStatusLine(sandbox: heldRow, preview: preview).hasPrefix("Live · "))
    }

    func testMacOSResourcesNavAndPagesMatchWebResourcePages() throws {
        let root = try repoRoot()
        let read = { (rel: String) throws -> String in
            try String(contentsOf: root.appendingPathComponent(rel), encoding: .utf8)
        }

        let webIndex = try read("src/web/src/pages/settings/settingsIndex.ts")
        XCTAssertTrue(webIndex.contains("path: '/settings/storage'"))
        XCTAssertTrue(webIndex.contains("path: '/settings/sandboxes'"))
        XCTAssertTrue(webIndex.contains("path: '/settings/apps'"))
        XCTAssertTrue(webIndex.contains("path: '/settings/billing'"))

        let macPage = try read("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacPage.swift")
        XCTAssertTrue(macPage.contains("[.storage, .sandboxes, .services, .billing]"))
        XCTAssertTrue(macPage.contains("model.user?.servicesAvailable == true"))
        XCTAssertTrue(macPage.contains("model.user?.billingAvailable == true"))
        XCTAssertTrue(macPage.contains("OrbitL10n.Settings.pageServices"))
        XCTAssertTrue(macPage.contains("OrbitL10n.Settings.pageBilling"))

        let macShell = try read("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacShell.swift")
        XCTAssertTrue(macShell.contains("case .services: SettingsMacServicesPage(nav: nav)"))
        XCTAssertTrue(macShell.contains("case .billing: SettingsMacBillingPage()"))
        XCTAssertTrue(macShell.contains("if selectedServiceID != nil"))

        let macSandboxes = try read("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacSandboxesPage.swift")
        XCTAssertTrue(macSandboxes.contains("MacBillingNoticeView(billing: model.billing?.view, low: true)"))
        XCTAssertTrue(macSandboxes.contains(".settingRow(\"previewsEnabled\")"))
        XCTAssertTrue(macSandboxes.contains("activePreviewsSection("))

        for path in [
            "src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacBillingPage.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacServicesPage.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/MacAppPanel.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacSandboxesPage.swift",
        ] {
            let source = try read(path)
            XCTAssertFalse(source.contains(".system(size:"), "\(path) must use semantic font tokens")
            XCTAssertFalse(source.contains(".confirmationDialog("), "\(path) must use .orbitConfirmation")
        }
    }
}
