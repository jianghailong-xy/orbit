import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words about a project start, and this is the tripwire that keeps
/// them doing it.
///
/// `ProjectStarted.swift` is a hand-copy of the browser's card (`ProjectStartedCard.tsx`), and the two
/// share no compiler: a sentence reworded at one end turns nothing else red. So every declaration the
/// card draws from is read out of the web source here, with its string literals put back together
/// first, and compared with the native one. A sentence with a number in it is rendered here with a
/// sentinel count (23, which no sentence contains) and looked for with the web's interpolation in
/// its place, so the WHOLE sentence has to match, not the words either side of the number.
///
/// A missing counterpart is a FAILURE, never an `XCTSkip`: a check that quietly opts out reports
/// green on exactly the day the thing it watches goes missing.
final class ProjectStartedCopyParityTests: XCTestCase {

    private static let webCard = "src/web/src/components/ProjectStartedCard.tsx"
    private static let swiftCard = "src/macos/OrbitKit/Sources/OrbitKit/Transcript/ProjectStarted.swift"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case notFound(String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(ProjectStartedCopyParityTests.webCard) was not found above this test file. "
                    + "The native card is one half of a pair; if the web half moved, move this check "
                    + "with it rather than deleting it."
            case .notFound(let what):
                return "\(what) was not found in \(ProjectStartedCopyParityTests.webCard). Either it "
                    + "was reworded at one end — then say it the same way at both, which is what this "
                    + "check is for — or it was renamed, and this check moves with it."
            }
        }
    }

    private func webSource() throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let url = dir.appendingPathComponent(Self.webCard)
            if FileManager.default.fileExists(atPath: url.path) {
                // String literals put back together, and a value lifted onto the line of its `=`:
                // where TypeScript wraps a sentence is formatting, and the words are the contract.
                return try String(contentsOf: url, encoding: .utf8)
                    .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "",
                                          options: .regularExpression)
                    .replacingOccurrences(of: "=\\s*\\n\\s*(['\"`])", with: "= $1",
                                          options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo
    }

    private func expect(_ source: String, _ fragment: String) throws {
        guard source.contains(fragment) else { throw ParityError.notFound(fragment) }
    }

    private func swiftSource() throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let url = dir.appendingPathComponent(Self.swiftCard)
            if FileManager.default.fileExists(atPath: url.path) { return try String(contentsOf: url, encoding: .utf8) }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo
    }

    /// Both ends draw the card's words from the same catalog keys.
    func testBothEndsDrawTheCardFromTheSameCatalogKeys() throws {
        let web = try webSource()
        let swift = try swiftSource()
        for key in ["startStartedLabel", "startStartedSwitchedOn", "startStartedKindConfirmation",
                    "startStartedKindSwitch", "startStartedNoneHeld", "startStartedNotification",
                    "startStartedTold", "startStartedShowFewer", "startStartedHeldLead", "startStartedBySwitch",
                    "startStartedByYou", "startStartedByConfirming", "startStartedShowMore",
                    "startStartedMoreInProject"] {
            try expect(web, "'projects.\(key)'")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "ProjectStarted.swift is missing OrbitL10n.Projects.\(key)")
        }
        try expect(web, "'sessions.ownerAnswerUndelivered'")
        XCTAssertTrue(swift.contains("OrbitL10n.Sessions.ownerAnswerUndelivered"))
        try expect(web, "PROJECT_STARTED_TASKS_SHOWN = \(ProjectStartedCard.tasksShown);")
    }

    func testTheCardsWordsRenderInEnglishAndSimplifiedChinese() {
        XCTAssertEqual([ProjectStartedCard.startedLabel, ProjectStartedCard.switchedOnLabel,
                        ProjectStartedCard.kindConfirmation, ProjectStartedCard.kindSwitch,
                        ProjectStartedCard.noneHeld, ProjectStartedCard.notification,
                        ProjectStartedCard.told, ProjectStartedCard.showFewer, ProjectStartedCard.undelivered],
                       ["Project started", "Project switched on", "Criteria confirmed", "Automatic on",
                        "Every open task starts on its own.", "a notification, not an interruption",
                        "What the coordinator was told", "Show fewer",
                        "The session has not confirmed it received this."])
        let l10n = OrbitL10n(.zhHans)
        let zh = ProjectStartedCard.Words(l10n)
        XCTAssertEqual(zh.startedLabel, l10n.t(OrbitL10n.Projects.startStartedLabel))
        for (chinese, english) in [(zh.startedLabel, ProjectStartedCard.startedLabel),
                                   (zh.switchedOnLabel, ProjectStartedCard.switchedOnLabel),
                                   (zh.kindConfirmation, ProjectStartedCard.kindConfirmation),
                                   (zh.noneHeld, ProjectStartedCard.noneHeld),
                                   (zh.notification, ProjectStartedCard.notification),
                                   (zh.told, ProjectStartedCard.told), (zh.showFewer, ProjectStartedCard.showFewer),
                                   (zh.undelivered, ProjectStartedCard.undelivered)] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(ProjectStartedCard.heldLead(3, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.startStartedHeldLead, ["count": .number(3)]))
        XCTAssertNotEqual(ProjectStartedCard.heldLead(3, l10n: l10n), ProjectStartedCard.heldLead(3))
        let card = ProjectStarted(by: .confirmation, projectId: "p", projectTitle: "t", criteriaCount: 8)
        XCTAssertEqual(ProjectStartedCard.meta(card, l10n: l10n),
                       "\(l10n.t(OrbitL10n.Projects.startStartedByConfirming, ["count": .number(8)])) · \(zh.notification)")
    }

    /// The line of settings a start recorded, under the project's title: both cards draw it from
    /// the card's own settings, mark what the owner changed from the coordinator's suggestion, and
    /// say that mark aloud in the same words. The words of the line itself are `lib/projectStart.ts`'s
    /// (`StartProjectCardCopyParityTests`); what is held here is that the Project started card
    /// carries it at both ends.
    func testTheSettingsLineIsDrawnFromTheCardsOwnSettingsAtBothEnds() throws {
        let web = try webSource()
        try expect(web, "settings={card.settings}")
        try expect(web, "differs={card.differsFromRequest ?? []}")
        // The summary the web card draws says a changed setting aloud as this end's spoken line does.
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var summary: String?
        for _ in 0..<12 {
            let url = dir.appendingPathComponent("src/web/src/components/RunSettingsSummary.tsx")
            if FileManager.default.fileExists(atPath: url.path) {
                summary = try String(contentsOf: url, encoding: .utf8)
                break
            }
            dir = dir.deletingLastPathComponent()
        }
        let words = try XCTUnwrap(summary, "RunSettingsSummary.tsx was not found; if it moved, move "
                                      + "this check with it rather than deleting it")
        XCTAssertTrue(words.contains("{` (${t('projects.startRunSettingDiffers')})`}"),
                      "the web no longer says a changed setting aloud as `(Not what the coordinator "
                          + "suggested)`")
        XCTAssertTrue(words.contains("{index > 0 ? ' · ' : null}"),
                      "the web no longer separates the settings with ' · '")

        // And this end draws the same parts from the same payload.
        let card = ProjectStarted(by: .confirmation, projectId: "p", projectTitle: "t",
                                  settings: ProjectStartSettings(line: .main, automatic: true,
                                                                 maxConcurrentTasks: 3),
                                  differsFromRequest: [.line])
        XCTAssertEqual(card.settings.map { RunSettings.spokenLine($0, differs: card.differsFromRequest) },
                       "\(RunSettings.lineMain) (\(RunSettings.settingDiffers)) · 3 tasks at a "
                           + "time · \(RunSettings.summaryNoMergeCheck)")
    }

    /// The sentences with a number in them, in English, are what they always were.
    func testTheSentencesWithANumberInThemRenderInEnglish() {
        XCTAssertEqual(ProjectStartedCard.heldLead(1), "1 task is set to start by hand, so it waits for the coordinator:")
        XCTAssertEqual(ProjectStartedCard.heldLead(23),
                       "23 tasks are set to start by hand, so they wait for the coordinator:")
        XCTAssertEqual(ProjectStartedCard.showMore(23), "Show 23 more")
        XCTAssertEqual(ProjectStartedCard.moreInProject(23), "23 more in the project ↗")
        let start = { (by: ProjectStartedBy, criteria: Int?) in
            ProjectStartedCard.startedBy(ProjectStarted(by: by, projectId: "p", projectTitle: "t",
                                                        criteriaCount: criteria))
        }
        XCTAssertEqual(start(.switch, nil), "Switched on by you")
        XCTAssertEqual(start(.confirmation, nil), "Started by you")
        XCTAssertEqual(start(.confirmation, 1), "Started by you, confirming 1 criterion")
        XCTAssertEqual(start(.confirmation, 23), "Started by you, confirming 23 criteria")
    }
}
