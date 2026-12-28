import Foundation
import XCTest
@testable import OrbitKit

/// The welcome card says what the web's says (docs/mocks/new-user-onboarding): each sentence of
/// `src/web/src/lib/welcomeCopy.ts` and `WelcomeCopy`'s of the same name are one key of the shared catalog
/// (`sessions.welcome*`), the examples in the web's order. A missing web file is a failure, never an `XCTSkip`.
final class WelcomeCopyParityTests: XCTestCase {

    private static let webCopy = "src/web/src/lib/welcomeCopy.ts"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/WelcomeCopy.swift"

    private enum ParityError: Error { case noRepo }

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

    private func captures(_ text: String, _ pattern: String) throws -> [String] {
        let re = try NSRegularExpression(pattern: pattern, options: [.anchorsMatchLines])
        return re.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match in
            Range(match.range(at: 1), in: text).map { String(text[$0]) }
        }
    }

    private let zh = WelcomeCopy.Words(OrbitL10n(.zhHans))

    /// The web's constant, its catalog key, its English, and what this client says for it.
    private static let shared: [(name: String, key: String, english: String, value: String)] = [
        ("WELCOME_LEAD", OrbitL10n.Sessions.welcomeLead,
         "Orbit gives a coding agent a computer and a task, and keeps the conversation and its results here — on the web and on your phone.",
         WelcomeCopy.WELCOME_LEAD),
        ("WELCOME_COMPUTER", OrbitL10n.Sessions.welcomeComputer, "A computer to work on", WelcomeCopy.WELCOME_COMPUTER),
        ("WELCOME_COMPUTER_OWN", OrbitL10n.Sessions.welcomeComputerOwn,
         "Connect the computer you want the agent to work on. If Claude Code, Codex, or Kimi is on it, paste this there and it does the setup:",
         WelcomeCopy.WELCOME_COMPUTER_OWN),
        ("WELCOME_COPY_PROMPT", OrbitL10n.Sessions.welcomeCopyPrompt, "Copy prompt", WelcomeCopy.WELCOME_COPY_PROMPT),
        ("WELCOME_RUN_YOURSELF", OrbitL10n.Sessions.welcomeRunYourself, "Or run this there yourself:",
         WelcomeCopy.WELCOME_RUN_YOURSELF),
        ("WELCOME_WAITING_CONNECT", OrbitL10n.Sessions.welcomeWaitingConnect,
         "Waiting for it to connect… approve it in the browser tab that opens, and this page moves on by itself.",
         WelcomeCopy.WELCOME_WAITING_CONNECT),
        ("WELCOME_NO_BROWSER", OrbitL10n.Sessions.welcomeNoBrowser, "No browser on that machine? Enter its code",
         WelcomeCopy.WELCOME_NO_BROWSER),
        ("WELCOME_HAVING_TROUBLE", OrbitL10n.Sessions.welcomeHavingTrouble, "Having trouble?", WelcomeCopy.WELCOME_HAVING_TROUBLE),
        ("WELCOME_MODEL", OrbitL10n.Sessions.welcomeModel, "A model to think with", WelcomeCopy.WELCOME_MODEL),
        ("WELCOME_MODEL_HELP", OrbitL10n.Sessions.welcomeModelHelp,
         "Sign in with your Claude or ChatGPT subscription, or use an API key. The sign-in stays on that computer.",
         WelcomeCopy.WELCOME_MODEL_HELP),
        ("WELCOME_AFTER_STEP_ONE", OrbitL10n.Sessions.welcomeAfterStepOne, "Opens after step 1", WelcomeCopy.WELCOME_AFTER_STEP_ONE),
        ("WELCOME_FIRST", OrbitL10n.Sessions.welcomeFirst, "Your first message", WelcomeCopy.WELCOME_FIRST),
        ("WELCOME_FIRST_HELP", OrbitL10n.Sessions.welcomeFirstHelp, "Pick one to try, or write your own below.",
         WelcomeCopy.WELCOME_FIRST_HELP),
        ("WELCOME_PLACEHOLDER", OrbitL10n.Sessions.welcomePlaceholder, "Describe a task for the agent…",
         WelcomeCopy.WELCOME_PLACEHOLDER),
    ]

    private static let examples: [(key: String, english: String)] = [
        (OrbitL10n.Sessions.welcomeExampleWeather, "Build a one-page site that shows today’s weather for a city"),
        (OrbitL10n.Sessions.welcomeExampleRepo, "Read github.com/owner/repo and explain how it is put together"),
        (OrbitL10n.Sessions.welcomeExamplePhotos, "Write a script that renames my photos by the date they were taken"),
    ]

    /// The catalog key as the generated Swift names it.
    private func constant(_ key: String) -> String { "OrbitL10n.Sessions.\(key.dropFirst("sessions.".count))" }

    func testEveryConstantIsTheWebsKeyOfTheSameName() throws {
        let web = try source(Self.webCopy), swift = try source(Self.swiftCopy)
        for (name, key, english, value) in Self.shared {
            XCTAssertTrue(web.contains("export const \(name) = englishT('\(key)');"), "welcomeCopy.ts declares no \(name) from \(key)")
            XCTAssertTrue(swift.contains(constant(key)), "WelcomeCopy.swift does not draw \(key)")
            XCTAssertEqual(value, english, name)
        }
    }

    /// The title is a function on the web: its two outcomes, and the first word of the name.
    func testTheTitleGreetsByTheFirstWordAsTheWebDoes() throws {
        let raw = try source(Self.webCopy)
        XCTAssertTrue(raw.contains("return first ? t('sessions.welcomeTitleNamed', { name: first }) : t('sessions.welcomeTitle');"),
                      "welcomeTitle changed shape")
        XCTAssertTrue(raw.contains("(name ?? '').trim().split(/\\s+/)[0]"), "welcomeTitle takes another word")
        XCTAssertEqual(WelcomeCopy.welcomeTitle(name: "Mia Chen"), "Welcome to Orbit, Mia")
        XCTAssertEqual(WelcomeCopy.welcomeTitle(name: "  Mia\tChen "), "Welcome to Orbit, Mia")
        XCTAssertEqual(WelcomeCopy.welcomeTitle(name: ""), "Welcome to Orbit")
        XCTAssertEqual(WelcomeCopy.welcomeTitle(name: "   "), "Welcome to Orbit")
        XCTAssertEqual(WelcomeCopy.welcomeTitle(name: nil), "Welcome to Orbit")
        XCTAssertEqual(zh.title(name: "Mia Chen"), zh.l10n.t(OrbitL10n.Sessions.welcomeTitleNamed, ["name": .text("Mia")]))
        XCTAssertEqual(zh.title(name: nil), zh.l10n.t(OrbitL10n.Sessions.welcomeTitle))
    }

    /// The agent's prompt is a template on the web: the same sentence around the server's origin, in English
    /// whatever language the card is in.
    func testTheAgentPromptIsTheWebsTemplate() throws {
        let raw = try source(Self.webCopy)
        XCTAssertTrue(raw.contains("`Add this machine to my Orbit at ${origin}. Follow ${origin}/runner-setup.md and tell me when it needs my approval.`"),
                      "welcomeAgentPrompt changed in welcomeCopy.ts")
        XCTAssertEqual(WelcomeCopy.welcomeAgentPrompt(origin: "https://orbit.example.com"),
                       "Add this machine to my Orbit at https://orbit.example.com. Follow https://orbit.example.com/runner-setup.md and tell me when it needs my approval.")
    }

    func testTheExamplesAreTheWebsInItsOrder() throws {
        let raw = try source(Self.webCopy)
        let block = try XCTUnwrap(raw.range(of: "export const WELCOME_EXAMPLES = [").map { start in
            raw[start.upperBound...].prefix { $0 != "]" }
        })
        XCTAssertEqual(try captures(String(block), "^\\s*englishT\\('([^'\\n]*)'\\),$"), Self.examples.map(\.key))
        XCTAssertEqual(WelcomeCopy.WELCOME_EXAMPLES, Self.examples.map(\.english))
        XCTAssertEqual(zh.examples, Self.examples.map { zh.l10n.t($0.key) })
    }

    /// The card reads in Simplified Chinese from the same keys.
    func testTheCardReadsInSimplifiedChinese() {
        let said = [zh.lead, zh.computer, zh.computerOwn, zh.copyPrompt, zh.runYourself, zh.waitingConnect, zh.noBrowser,
                    zh.havingTrouble, zh.model, zh.modelHelp, zh.afterStepOne, zh.first, zh.firstHelp, zh.placeholder]
        XCTAssertEqual(said, Self.shared.map { zh.l10n.t($0.key) })
        XCTAssertTrue(Set(said + zh.examples).isDisjoint(with: Self.shared.map(\.english) + Self.examples.map(\.english)))
    }

    /// Every sentence at either end has its counterpart.
    func testBothEndsDeclareTheSameSentencesUnderTheSameNames() throws {
        let web = Set(try captures(try source(Self.webCopy), "^export const (\\w+)"))
        // `WelcomeCopy` alone: the rules (`Welcome`) follow it in the same file.
        let swift = try source(Self.swiftCopy)
        let copy = String(swift[..<(try XCTUnwrap(swift.range(of: "public enum Welcome {"))).lowerBound])
        XCTAssertEqual(Set(try captures(copy, "public static (?:var|func) (\\w+)")), web)
        let listed = Set(Self.shared.map(\.name)).union(["welcomeTitle", "welcomeAgentPrompt", "WELCOME_EXAMPLES"])
        XCTAssertEqual(listed, web, "list every shared sentence above")
    }
}

/// The card's rules, the web's `WelcomeCard.tsx` and `WorkspaceView`'s wiring (board 03).
final class WelcomeTests: XCTestCase {
    /// Rule 1: both lists answered empty; anything else — a row, or a read that failed — is not new.
    func testANewAccountIsTwoEmptyLists() {
        XCTAssertTrue(Welcome.isNewAccount(openRows: 0, completedRows: 0))
        XCTAssertFalse(Welcome.isNewAccount(openRows: 1, completedRows: 0))
        XCTAssertFalse(Welcome.isNewAccount(openRows: 0, completedRows: 1))
        XCTAssertFalse(Welcome.isNewAccount(openRows: nil, completedRows: 0))
        XCTAssertFalse(Welcome.isNewAccount(openRows: 0, completedRows: nil))
        XCTAssertFalse(Welcome.isNewAccount(openRows: nil, completedRows: nil))
    }

    func testAnExampleIsPickedWhileTheComposerHoldsItUntouched() {
        let example = WelcomeCopy.WELCOME_EXAMPLES[0]
        XCTAssertTrue(Welcome.picked(example, example))
        XCTAssertTrue(Welcome.picked(" \(example)\n", example))
        XCTAssertFalse(Welcome.picked(example + " in Paris", example))
        XCTAssertFalse(Welcome.picked("", example))
    }

}
