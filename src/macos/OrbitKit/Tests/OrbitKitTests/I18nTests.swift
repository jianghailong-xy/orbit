import Foundation
import XCTest
@testable import OrbitKit

final class I18nTests: XCTestCase {
    private struct MatchCase: Decodable {
        let candidates: [String]
        let expected: UiLanguage
    }

    func testLocaleFixture() throws {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let fixture = "src/shared/src/i18n-match.fixture.json"
        while directory.path != "/" {
            let candidate = directory.appendingPathComponent(fixture)
            if FileManager.default.fileExists(atPath: candidate.path) {
                let cases = try JSONDecoder().decode([MatchCase].self, from: Data(contentsOf: candidate))
                for item in cases { XCTAssertEqual(matchUiLanguage(item.candidates), item.expected, "\(item.candidates)") }
                return
            }
            directory.deleteLastPathComponent()
        }
        XCTFail("Could not find shared locale fixture")
    }

    func testSynchronousAccountLanguageCache() throws {
        let suite = "orbit-locale-test-\(UUID())"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let server = URL(string: "https://one.example")!
        let other = URL(string: "https://two.example")!
        UiLanguageCache.save(.zhHans, server: server, userID: "first", defaults: defaults)
        XCTAssertEqual(UiLanguageCache.preference(for: server, defaults: defaults), .zhHans)
        XCTAssertNil(UiLanguageCache.preference(for: other, defaults: defaults))
        UiLanguageCache.save(.en, server: server, userID: "second", defaults: defaults)
        XCTAssertEqual(UiLanguageCache.preference(for: server, defaults: defaults), .en)
        UiLanguageCache.clearActive(server: server, defaults: defaults)
        XCTAssertNil(UiLanguageCache.preference(for: server, defaults: defaults))
    }

    func testLocalizedNotificationContentAndActions() {
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(Notifications.ownerRequestActionTitle(.secret, l10n: zh), zh.t(OrbitL10n.Notifications.provideKey))
        let content = Notifications.content(for: .needsApproval(sessionID: "s1", title: "Deploy", count: 2), l10n: zh)
        XCTAssertEqual(content.title, zh.t(OrbitL10n.Notifications.needsApproval))
        XCTAssertTrue(content.body.contains("Deploy"))
        XCTAssertEqual(Notifications.ownerRequestLaterTitle, "Later")
        XCTAssertEqual(Notifications.localizedOwnerRequestLaterTitle(zh), zh.t(OrbitL10n.Notifications.later))
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Notifications.untitledSession), "Session")
        XCTAssertEqual(zh.t(OrbitL10n.Notifications.untitledSession), "会话")
    }

    func testCatalogRendering() {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(en.t(OrbitL10n.Auth.welcome, ["name": "<b>Orbit</b>"]), "Welcome, <b>Orbit</b>")
        XCTAssertEqual(zh.t(OrbitL10n.Auth.welcome, ["name": "Orbit"]), "欢迎，Orbit")
        XCTAssertEqual((0...2).map { en.t(OrbitL10n.Common.selectedCount, ["count": .number($0)]) }, ["None selected", "1 selected", "2 selected"])
        XCTAssertEqual((0...2).map { zh.t(OrbitL10n.Common.selectedCount, ["count": .number($0)]) }, ["未选择", "已选择 1 项", "已选择 2 项"])
        // selectedCount uses ICU #; dayAgo retains the explicit {count} form.
        XCTAssertEqual(en.t(OrbitL10n.Common.selectedCount, ["count": 42]), "42 selected")
        XCTAssertEqual(zh.t(OrbitL10n.Common.selectedCount, ["count": 42]), "已选择 42 项")
        XCTAssertEqual(en.t(OrbitL10n.Common.dayAgo, ["count": 1]), "1 day ago")
        XCTAssertEqual(en.t(OrbitL10n.Common.dayAgo, ["count": 2]), "2 days ago")
        XCTAssertTrue(en.segments(OrbitL10n.Auth.terms).contains(.tag(0, [.text("Terms of Service")])))
        XCTAssertTrue(zh.segments(OrbitL10n.Auth.terms).contains(.tag(1, [.text("隐私政策")])))
        XCTAssertEqual(zh.formatRelativeTime(-2, unit: .day), "2 天前")
        XCTAssertEqual(en.formatNumber(1234.5), "1,234.5")
        let date = Date(timeIntervalSince1970: 0)
        XCTAssertNotEqual(en.formatDate(date, timeZone: TimeZone(secondsFromGMT: 0)!), zh.formatDate(date, timeZone: TimeZone(secondsFromGMT: 0)!))
    }
}
