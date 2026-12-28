import Foundation
import XCTest
@testable import OrbitKit

/// A DeepSeek key's balance says on the phone what it says on the web, wherever the two say the same
/// thing: `DeepSeekBalance`'s words are looked up in the web source they came from. A missing
/// counterpart is a FAILURE, never an `XCTSkip`.
///
/// Deliberately not compared: the footnote under the balance, which the phone shortens for its width,
/// and the words only a phone has to say — that its key is changed on the web, that the top-up opens
/// in Safari, the rows a phone lays the balance out in (Updated, Last tried, Balance: Unknown), the
/// row's "Unavailable", where the web's list has room for the reason, and the key page's "Runs on",
/// one row holding the engines the web lists under Works with.
final class DeepSeekBalanceCopyParityTests: XCTestCase {
    private static let component = "src/web/src/components/DeepSeekBalance.tsx"
    private static let lib = "src/web/src/lib/deepseekBalance.ts"
    private static let keys = "src/web/src/components/ProviderKeyCards.tsx"
    private static let editPage = "src/web/src/pages/ProviderConnectPage.tsx"

    private struct Missing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) was not found above this test file. The balance on iOS is one half of a pair; "
                + "if the web half moved, move this check with it rather than deleting it."
        }
    }

    /// The web file with every run of whitespace made one space: where JSX breaks a sentence's line
    /// is layout, the words are the contract.
    private func web(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(path: relative)
    }

    private func assertSays(_ source: String, _ literal: String, in file: String,
                            file testFile: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(source.contains(literal), "\(file) no longer says \(literal)", file: testFile, line: line)
    }

    func testTheSectionSaysWhatTheEditPageSays() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let page = try web(Self.component)
        let keys: [(String, String)] = [
            (OrbitL10n.Settings.deepseekBalanceTitle, DeepSeekBalance.title),
            (OrbitL10n.Settings.deepseekTopUp, DeepSeekBalance.topUp),
            (OrbitL10n.Settings.deepseekFailedTitle, DeepSeekBalance.failedTitle),
            (OrbitL10n.Settings.deepseekLowTitle, DeepSeekBalance.lowTitle),
            (OrbitL10n.Settings.deepseekMultiCurrency, DeepSeekBalance.multiCurrency),
            (OrbitL10n.Settings.deepseekChecking, DeepSeekBalance.checking),
            (OrbitL10n.Settings.deepseekTotal, DeepSeekBalance.total),
            (OrbitL10n.Settings.deepseekGranted, DeepSeekBalance.granted),
            (OrbitL10n.Settings.deepseekToppedUp, DeepSeekBalance.toppedUp),
            (OrbitL10n.Settings.deepseekRefresh, DeepSeekBalance.refresh),
            (OrbitL10n.Common.retry, DeepSeekBalance.retry),
        ]
        for (key, value) in keys {
            assertSays(page, "t('\(key)')", in: Self.component)
            XCTAssertEqual(en.t(key), value)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        assertSays(page, "t('settings.deepseekLowDetailWeb')", in: Self.component)
        XCTAssertTrue(en.t(OrbitL10n.Settings.deepseekLowDetailWeb).contains(DeepSeekBalance.lowDetail))
        XCTAssertFalse(zh.t(OrbitL10n.Settings.deepseekLowDetail).isEmpty)
        assertSays(page, "'settings.deepseekSameAccountOne'", in: Self.component)
        assertSays(page, "'settings.deepseekSameAccountMany'", in: Self.component)
        XCTAssertFalse(zh.t(OrbitL10n.Settings.deepseekSameAccountLead).isEmpty)
        XCTAssertFalse(zh.t(OrbitL10n.Settings.deepseekSameAccountTailOne).isEmpty)
        XCTAssertFalse(zh.t(OrbitL10n.Settings.deepseekSameAccountTailMany).isEmpty)
    }

    func testAKeyThatWentSaysWhatTheEditPageSays() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        assertSays(try web(Self.editPage), "t('settings.providersKeyGone')", in: Self.editPage)
        XCTAssertEqual(en.t(OrbitL10n.Settings.providersKeyGone), ProvidersOverview.keyGone)
        XCTAssertFalse(zh.t(OrbitL10n.Settings.providersKeyGone).isEmpty)
    }

    func testTheTopUpGoesWhereTheWebSendsIt() throws {
        assertSays(try web(Self.lib), "'\(DeepSeekBalance.topUpURL.absoluteString)'", in: Self.lib)
    }

    /// A key's line is every engine it runs on, as the server lists them (`engines`, default first): a
    /// key made from the retired DeepSeek Harness preset runs on Claude Code and OpenCode too.
    func testAHarnessKeysLineIsWhereItRunsAsTheWebSaysIt() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        // Machines & models' API keys: each engine by its CLI's name, a dot between (web's `KeyEngines`).
        let keys = try web(Self.keys)
        assertSays(keys, "{row.engines.map((engine, index) => (", in: Self.keys)
        // Each engine is one span since the settings-buttons landing, the separator riding with it so a
        // wrapped line never ends on one.
        assertSays(keys, "{index > 0 && <>{' '}<span className=\"prov-engine-sep\">·</span>{' '}</>}", in: Self.keys)
        assertSays(keys, "<EngineTile engine={engine} size={12} /> {ENGINE_CLI_NAMES[engine]}", in: Self.keys)
        XCTAssertEqual(ProvidersOverview.keyLine(ConfiguredProvider(slug: "h", label: "H", runtime: "dsh",
                                                                    engines: ["dsh", "claude", "opencode"])),
                       "DeepSeek Harness · Claude Code · OpenCode")
        // A Claude subscription token: Anthropic's protocol on Claude Code alone, and said to be one.
        assertSays(keys, "keyDialect(row.runtime) === 'anthropic' && row.engines.length === 1 && row.engines[0] === AgentProvider.CLAUDE",
                   in: Self.keys)
        assertSays(keys, "t('settings.providersSubscriptionTokenOnly')", in: Self.keys)
        XCTAssertTrue(en.t(OrbitL10n.Settings.providersSubscriptionTokenOnly).hasPrefix(ProvidersOverview.subscriptionToken))
        XCTAssertFalse(zh.t(OrbitL10n.Settings.providersSubscriptionToken).isEmpty)
        XCTAssertEqual(ProvidersOverview.keyLine(ConfiguredProvider(slug: "max", label: "Claude Max", runtime: "claude",
                                                                    engines: ["claude"])),
                       "Claude Code · subscription token")
        // From a server that doesn't list them yet, the engine its runtime names.
        XCTAssertEqual(DeepSeekBalance.engine(of: ConfiguredProvider(slug: "h", label: "H", runtime: "dsh")), "DeepSeek Harness")
        // The key's page lists the same engines under Works with, a row each (web's `WorksWith`).
        let page = try web(Self.editPage)
        assertSays(page, "<div className=\"provider-works-head\"> {t('settings.providersWorksWith')} <small>", in: Self.editPage)
        XCTAssertEqual(en.t(OrbitL10n.Settings.providersWorksWith), DeepSeekBalance.worksWith)
        XCTAssertFalse(zh.t(OrbitL10n.Settings.providersWorksWith).isEmpty)
        assertSays(page, "<EngineTile engine={engine} size={18} /> {ENGINE_CLI_NAMES[engine]}", in: Self.editPage)
        XCTAssertEqual(DeepSeekBalance.engines(of: ConfiguredProvider(slug: "d", label: "D", runtime: "claude",
                                                                      engines: ["claude", "opencode", "dsh"])),
                       ["Claude Code", "OpenCode", "DeepSeek Harness"])
    }
}
