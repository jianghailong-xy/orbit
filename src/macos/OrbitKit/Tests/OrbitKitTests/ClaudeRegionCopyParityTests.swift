import Foundation
import XCTest
@testable import OrbitKit

/// The Claude region check's words (docs/claude-region-check-contract.md, "Copy of record") are the
/// web's `claudeRegionCopy.ts`, and the sentences behind them the shared ones — the refusal and the
/// stopped sentence (`src/shared/src/claude-region-check.ts`), the code (`dto.ts`) and Anthropic's page
/// (`claude-regions.ts`). Swift cannot import any of them, so this reads the files as text and holds
/// every `ClaudeRegionCopy` declaration to the web declaration of the same name, rendering each Swift
/// template with sentinel values to compare the whole sentence. What the case file cannot carry about
/// the attention item — its detail, params and action — is asserted as the web spec asserts it
/// (`runnerAttention.test.ts`, "a machine blocked for the Claude region"). A missing counterpart is a
/// failure, never an `XCTSkip`.
final class ClaudeRegionCopyParityTests: XCTestCase {

    private static let webCopy = "src/web/src/lib/claudeRegionCopy.ts"
    private static let caseFile = "src/web/src/lib/runnerAttention.cases.json"
    private static let card = "src/web/src/components/RunNeverStartedCard.tsx"
    private static let sharedRules = "src/shared/src/claude-region-check.ts"
    private static let sharedList = "src/shared/src/claude-regions.ts"
    private static let dto = "src/shared/src/dto.ts"
    private static let webRegion = "src/web/src/lib/claudeRegion.ts"
    private static let kotlinCopy = "src/android/core/src/main/kotlin/io/orbitd/android/core/cards/ClaudeRegion.kt"
    private static let kotlinParityTest = "src/android/core/src/test/kotlin/io/orbitd/android/core/cards/ClaudeRegionCopyParityTest.kt"
    /// The web's words Android draws nowhere (its `ClaudeRegionCopyParityTest.webOnly`): the new-session hero's Details,
    /// which Android's picker has no place for.
    private static let androidLacks: Set<String> = ["CLAUDE_REGION_DETAILS"]

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case noCase(String)
        var description: String {
            switch self {
            case .noRepo:
                return "\(ClaudeRegionCopyParityTests.webCopy) was not found above this test file. "
                    + "ClaudeRegionCopy is one half of a pair; if the web half moved, move this check with it."
            case .noCase(let name):
                return "\(ClaudeRegionCopyParityTests.caseFile) has no case named \(name.debugDescription)"
            }
        }
    }

    /// The repo root, found by walking up from this file. A failure, never an `XCTSkip`, when it is not.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webCopy).path) { return dir }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo
    }

    private func source(_ relative: String) throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(relative), encoding: .utf8)
    }

    /// The file with every run of whitespace read as one space: where a declaration wraps after its
    /// `=>` is a formatting decision, while the words are the contract.
    private func flat(_ relative: String) throws -> String {
        try source(relative).replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
    }

    private func assertSays(_ said: String, _ literal: String, in file: String, line: UInt = #line) {
        XCTAssertTrue(said.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    /// Every Swift constant, by its web name and shared catalog key.
    private static let constants: [(name: String, key: String, value: String)] = [
        ("CLAUDE_REGION_SUPPORTED_REGIONS", OrbitL10n.Settings.claudeRegionSupportedRegions, ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS),
        ("CLAUDE_REGION_USE_ANOTHER_PROVIDER", OrbitL10n.Settings.claudeRegionUseAnotherProvider, ClaudeRegionCopy.CLAUDE_REGION_USE_ANOTHER_PROVIDER),
        ("CLAUDE_REGION_MOVE_TO_ANOTHER_MACHINE", OrbitL10n.Settings.claudeRegionMoveToAnotherMachine, ClaudeRegionCopy.CLAUDE_REGION_MOVE_TO_ANOTHER_MACHINE),
        ("CLAUDE_REGION_CHECK_AGAIN", OrbitL10n.Settings.claudeRegionCheckAgain, ClaudeRegionCopy.CLAUDE_REGION_CHECK_AGAIN),
        ("CLAUDE_REGION_ATTENTION", OrbitL10n.Settings.claudeRegionAttention, ClaudeRegionCopy.CLAUDE_REGION_ATTENTION),
        ("CLAUDE_REGION_NOT_SUPPORTED", OrbitL10n.Settings.claudeRegionNotSupported, ClaudeRegionCopy.CLAUDE_REGION_NOT_SUPPORTED),
        ("CLAUDE_REGION_DETAILS", OrbitL10n.Settings.claudeRegionDetails, ClaudeRegionCopy.CLAUDE_REGION_DETAILS),
        ("CLAUDE_REGION_CHECK_FAILED", OrbitL10n.Settings.claudeRegionCheckFailed, ClaudeRegionCopy.CLAUDE_REGION_CHECK_FAILED),
    ]

    /// The web's declarations this client has no surface for.
    private static let webOnly: Set<String> = []

    func testEveryConstantIsTheWebs() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try flat(Self.webCopy)
        let kotlin = try source(Self.kotlinCopy)
        let kotlinTest = try source(Self.kotlinParityTest)
        for (name, key, value) in Self.constants {
            assertSays(web, "export const \(name) = englishTranslator.t('\(key)');", in: Self.webCopy)
            if Self.androidLacks.contains(name) {
                // Android has no surface for it, and its own parity test says so.
                assertSays(kotlinTest, "\"\(name)\"", in: Self.kotlinParityTest)
            } else {
                assertSays(kotlin, "Settings.\(key.dropFirst("settings.".count))", in: Self.kotlinCopy)
            }
            XCTAssertEqual(en.t(key), value)
            XCTAssertNotEqual(zh.t(key), value, "\(key) has no Chinese of its own")
        }
    }

    /// The transcript's stopped line and a held session's status words are said in the UI language: the
    /// stopped sentence is read for its machine and place (the web's `claudeRegionErrorLine`,
    /// `projects.regionClaudeStopped`), English giving back the sentence as written.
    func testTheStoppedLineAndTheHeldWordsFollowTheLanguage() throws {
        let zh = OrbitL10n(.zhHans)
        assertSays(try flat(Self.webRegion), "t('projects.regionClaudeStopped', { machine: stopped[1], region: stopped[2] })",
                   in: Self.webRegion)
        let sentence = "Claude Code stopped on Mac mini: its connection to Anthropic is now in mainland China, "
            + "where Anthropic doesn’t offer Claude."
        let message = "\(ClaudeRegionCopy.CLAUDE_REGION_UNSUPPORTED): " + sentence
        XCTAssertEqual(ClaudeRegion.errorLine(message), .stopped(sentence))
        XCTAssertEqual(ClaudeRegion.errorLine(message, l10n: zh),
                       .stopped(zh.t(OrbitL10n.Projects.regionClaudeStopped,
                                     ["machine": "Mac mini", "region": "mainland China"])))
        XCTAssertNotEqual(ClaudeRegion.errorLine(message, l10n: zh), .stopped(sentence))
        XCTAssertEqual(ClaudeRegion.errorLine("\(ClaudeRegionCopy.CLAUDE_REGION_UNSUPPORTED): refused", l10n: zh), .refusal)
        XCTAssertEqual(ClaudeRegionCopy.anthropicUnavailableOn(machine: "Mac", l10n: zh),
                       zh.t(OrbitL10n.Settings.claudeRegionAnthropicUnavailableOn, ["machine": "Mac"]))
    }

    func testEveryTemplateIsTheWebsWholeSentence() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try flat(Self.webCopy)
        assertSays(web, "export const claudeRegionCantUseAnthropicOn = (machine: string, t?: Translator['t']): string => resolveT(t)('settings.claudeRegionCantUseOn', { machine });", in: Self.webCopy)
        assertSays(web, "export const anthropicUnavailableOn = (machine: string, t?: Translator['t']): string => resolveT(t)('settings.claudeRegionAnthropicUnavailableOn', { machine });", in: Self.webCopy)
        assertSays(web, "export const claudeRegionMachineNote = (region: string, t?: Translator['t']): string => resolveT(t)('settings.claudeRegionMachineNote', { region });", in: Self.webCopy)
        assertSays(web, "export const claudeRegionAttentionDetail = (region: string, t?: Translator['t']): string => resolveT(t)('settings.claudeRegionAttentionDetail', { region });", in: Self.webCopy)

        XCTAssertEqual(ClaudeRegionCopy.claudeRegionCantUseAnthropicOn(machine: "Mac"), en.t(OrbitL10n.Settings.claudeRegionCantUseOn, ["machine": "Mac"]))
        XCTAssertEqual(ClaudeRegionCopy.anthropicUnavailableOn(machine: "Mac"), en.t(OrbitL10n.Settings.claudeRegionAnthropicUnavailableOn, ["machine": "Mac"]))
        XCTAssertEqual(ClaudeRegionCopy.claudeRegionMachineNote(region: "CN"), en.t(OrbitL10n.Settings.claudeRegionMachineNote, ["region": "CN"]))
        XCTAssertEqual(ClaudeRegionCopy.claudeRegionAttentionDetail(region: "CN"), en.t(OrbitL10n.Settings.claudeRegionAttentionDetail, ["region": "CN"]))

        XCTAssertFalse(ClaudeRegionCopy.claudeRegionCantUseAnthropicOn(machine: "Mac", l10n: zh).isEmpty)
        XCTAssertFalse(ClaudeRegionCopy.anthropicUnavailableOn(machine: "Mac", l10n: zh).isEmpty)
        XCTAssertFalse(ClaudeRegionCopy.claudeRegionMachineNote(region: "CN", l10n: zh).isEmpty)
        XCTAssertFalse(ClaudeRegionCopy.claudeRegionAttentionDetail(region: "CN", l10n: zh).isEmpty)
    }

    /// The subject and the check line hold more than holes, so each piece is asserted as the web
    /// writes it, and the Swift sentence rebuilt from those pieces.
    func testTheSubjectAndTheCheckLineAreTheWebs() throws {
        let zh = OrbitL10n(.zhHans)
        let web = try flat(Self.webCopy)
        assertSays(web, "export const claudeRegionSubject = (code: string | null): string => "
                   + "code ? `${CLAUDE_REGION_UNSUPPORTED} · ${code}` : CLAUDE_REGION_UNSUPPORTED;", in: Self.webCopy)
        XCTAssertEqual(ClaudeRegionCopy.claudeRegionSubject(code: "CN"), "CLAUDE_REGION_UNSUPPORTED · CN")
        XCTAssertEqual(ClaudeRegionCopy.claudeRegionSubject(code: nil), "CLAUDE_REGION_UNSUPPORTED")

        assertSays(web, "viaProxy ? 'settings.claudeRegionCheckedProxy' : 'settings.claudeRegionCheckedNoProxy'",
                   in: Self.webCopy)
        for (viaProxy, words) in [(true, "through a proxy"), (false, "no proxy")] {
            XCTAssertEqual(ClaudeRegionCopy.claudeRegionChecked(when: "${when}", region: "${region}", viaProxy: viaProxy),
                           "Checked ${when} · Claude’s connection: ${region} (\(words))")
            XCTAssertFalse(ClaudeRegionCopy.claudeRegionChecked(when: "14:30", region: "CN", viaProxy: viaProxy, l10n: zh).isEmpty)
        }
    }

    /// The grouped Claude Code head's account count, singular and plural.
    func testTheAccountCountIsTheWebs() throws {
        let zh = OrbitL10n(.zhHans)
        assertSays(try flat(Self.webCopy), "export const claudeRegionAccounts = (count: number, t?: Translator['t']): string => "
                   + "resolveT(t)('settings.claudeRegionAccountsCount', { count });", in: Self.webCopy)
        XCTAssertEqual(ClaudeRegionCopy.claudeRegionAccounts(count: 1), "1 account")
        XCTAssertEqual(ClaudeRegionCopy.claudeRegionAccounts(count: 3), "3 accounts")
        XCTAssertFalse(ClaudeRegionCopy.claudeRegionAccounts(count: 2, l10n: zh).isEmpty)
    }

    /// The card's body is the refusal sentence behind its code: the web slices it off the shared
    /// writer, so the Swift sentence is held to that writer's template.
    func testTheBodyIsTheSharedRefusalWithoutItsCode() throws {
        let zh = OrbitL10n(.zhHans)
        let web = try flat(Self.webCopy)
        assertSays(web, "'settings.claudeRegionConnectionIsIn'", in: Self.webCopy)
        assertSays(web, "claudeRegionRefusedError(machine, region).slice(`${CLAUDE_REGION_UNSUPPORTED}: `.length);",
                   in: Self.webCopy)
        let shared = try flat(Self.sharedRules)
        assertSays(shared, "return `${CLAUDE_REGION_UNSUPPORTED}: "
                   + ClaudeRegionCopy.claudeRegionConnectionIsIn(machine: "${machine}", region: "${region}") + "`;",
                   in: Self.sharedRules)
        XCTAssertFalse(ClaudeRegionCopy.claudeRegionConnectionIsIn(machine: "Mac", region: "CN", l10n: zh).isEmpty)
    }

    /// The transcript reads a stopped turn by the whole shape of the shared stopped sentence.
    func testTheStoppedSentenceIsTheSharedOne() throws {
        let shared = try flat(Self.sharedRules)
        let sentence = ClaudeRegion.stoppedLead + "${machine}" + ClaudeRegion.stoppedMiddle + "${region}"
            + ClaudeRegion.stoppedTail
        let code = ClaudeRegionCopy.CLAUDE_REGION_UNSUPPORTED
        assertSays(shared, "return `" + sentence.replacingOccurrences(of: code, with: "${\(code)}") + "`;",
                   in: Self.sharedRules)
    }

    /// The code, Anthropic's page and the Anthropic preset are the shared constants.
    func testTheCodeThePageAndThePresetAreTheShared() throws {
        assertSays(try flat(Self.dto), "export const CLAUDE_REGION_UNSUPPORTED = '\(ClaudeRegionCopy.CLAUDE_REGION_UNSUPPORTED)';",
                   in: Self.dto)
        assertSays(try flat(Self.webCopy), "export const CLAUDE_REGION_SUPPORTED_REGIONS_URL = CLAUDE_REGIONS_SOURCE_URL;",
                   in: Self.webCopy)
        assertSays(try flat(Self.sharedList),
                   "export const CLAUDE_REGIONS_SOURCE_URL = '\(ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS_URL)';",
                   in: Self.sharedList)
        assertSays(try flat(Self.sharedRules), "const ANTHROPIC_PRESET = 'anthropic';", in: Self.sharedRules)
        XCTAssertTrue(ClaudeRegion.credentialIsAnthropicBound(.key(presetSlug: "anthropic")))
    }

    /// The card's feet are the web card's own: the same catalog keys, the same English.
    func testTheCardsFeetAreTheWebCards() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let card = try flat(Self.card)
        assertSays(card, "waitingFoot: t('projects.runnerNeverWaitingFoot'),", in: Self.card)
        assertSays(card, "endedFoot: t('projects.runnerNeverEndedFoot'),", in: Self.card)
        XCTAssertEqual(SessionRunStart.waitingFoot, en.t(OrbitL10n.Projects.runnerNeverWaitingFoot))
        XCTAssertEqual(SessionRunStart.endedFoot, en.t(OrbitL10n.Projects.runnerNeverEndedFoot))
        XCTAssertNotEqual(zh.t(OrbitL10n.Projects.runnerNeverWaitingFoot), SessionRunStart.waitingFoot)
        XCTAssertNotEqual(zh.t(OrbitL10n.Projects.runnerNeverEndedFoot), SessionRunStart.endedFoot)
    }

    /// A runner page's buttons are title case: its Check Again is the web's words, capitalized.
    func testTheRunnerPagesCheckAgainIsTheWebsInTitleCase() {
        XCTAssertEqual(ClaudeRegionCopy.CLAUDE_REGION_CHECK_AGAIN_TITLE, ClaudeRegionCopy.CLAUDE_REGION_CHECK_AGAIN.capitalized)
    }

    /// Every word the web file exports is either here or named as the web's alone: a sentence added at
    /// one end and not the other fails.
    func testEveryWebDeclarationIsPortedOrNamedWebOnly() throws {
        let web = try source(Self.webCopy)
        let re = try NSRegularExpression(pattern: "^export const (\\w+)", options: [.anchorsMatchLines])
        let names = re.matches(in: web, range: NSRange(web.startIndex..., in: web)).compactMap {
            Range($0.range(at: 1), in: web).map { String(web[$0]) }
        }
        let ported = Set(Self.constants.map(\.name)).union([
            "CLAUDE_REGION_SUPPORTED_REGIONS_URL", "claudeRegionCantUseAnthropicOn", "claudeRegionConnectionIsIn",
            "claudeRegionSubject", "claudeRegionChecked", "anthropicUnavailableOn", "claudeRegionMachineNote",
            "claudeRegionAttentionDetail", "claudeRegionAccounts",
        ])
        XCTAssertFalse(names.isEmpty, "no declarations read from \(Self.webCopy)")
        for name in names {
            XCTAssertTrue(ported.contains(name) || Self.webOnly.contains(name),
                          "\(Self.webCopy) declares \(name), which ClaudeRegionCopy neither ports nor names web-only")
        }
    }

    private func input(_ name: String) throws -> RunnerAttentionInput {
        let data = try Data(contentsOf: try repoRoot().appendingPathComponent(Self.caseFile))
        let all = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
        guard let found = all.first(where: { $0["name"] as? String == name }) else { throw ParityError.noCase(name) }
        let input = try XCTUnwrap(found["input"] as? [String: Any])
        return try JSONDecoder().decode(RunnerAttentionInput.self, from: JSONSerialization.data(withJSONObject: input))
    }

    func testABlockedMachineSaysWhereAndOffersCheckAgain() throws {
        let items = RunnerAttention.runnerAttention(
            try input("Claude region blocked: Claude Code can’t use Anthropic here, with Check again"))
        XCTAssertEqual(items.count, 1)
        let item = try XCTUnwrap(items.first)
        XCTAssertEqual(item.kind, .claudeRegionUnsupported)
        XCTAssertEqual(item.tone, .warn)
        XCTAssertEqual(item.short, "Claude Code can’t use Anthropic here")
        XCTAssertEqual(item.detail, "Anthropic doesn’t offer Claude in mainland China.")
        XCTAssertEqual(item.action, RunnerAttentionAction(kind: .checkRegion, engine: nil, workspaceId: nil, command: nil))
        XCTAssertEqual(item.params, [
            "country": .string("CN"),
            "regionCode": .null,
            "region": .string("mainland China"),
            "checkedAt": .string("2026-09-29T00:12:00Z"),
        ])
    }

    func testAMachineThatReadsNoRegionIsToldNothing() throws {
        let blocked = try input("Claude region blocked, Claude the only CLI and signed out: the region, not no CLI signed in")
        XCTAssertNil(RunnerAttention.noCliSignedIn(engines: blocked.runner.engines, workspaces: blocked.workspaces,
                                                   region: blocked.runner.region))
        // Without the region, the same machine is one with no CLI signed in, as before.
        XCTAssertEqual(RunnerAttention.noCliSignedIn(engines: blocked.runner.engines, workspaces: blocked.workspaces),
                       [.claude])
    }
}
