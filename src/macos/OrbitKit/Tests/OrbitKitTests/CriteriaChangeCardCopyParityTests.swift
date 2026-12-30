import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words on "Confirm the new criteria?", by the same catalog keys, and
/// this is the tripwire that keeps them saying them.
///
/// The browser draws the card's sentences from the shared catalog (`projects.criteriaChange…`) in
/// `lib/projectStart.ts`, `CriteriaChangeCard.tsx` and `CriteriaChangeList.tsx`; this client draws the
/// same keys (`CriteriaChanges`). They share no compiler, so this reads the other end's source, and
/// holds both ends' renders in English and in Simplified Chinese. A counterpart it cannot find is a
/// FAILURE, never an `XCTSkip`.
///
/// One thing this end says that the browser says only to a screen reader, deliberately: the head
/// over the list. The browser labels the list `What changed` for assistive technology; a phone draws
/// it as the card's section head, with how many rows it holds, the way the start card's own heads
/// count theirs (`CriteriaChanges.whatChangedHead`) — which is what the phone mock of the card
/// draws. The words are the same key.
final class CriteriaChangeCardCopyParityTests: XCTestCase {

    private static let words = "src/web/src/lib/projectStart.ts"
    private static let card = "src/web/src/components/CriteriaChangeCard.tsx"
    /// The rows themselves, shared by the change card and the receipt of its confirmation.
    private static let rows = "src/web/src/components/CriteriaChangeList.tsx"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/CriteriaChange.swift"

    private static let title = "Aurora"
    private static let seal = "qqqqzzzzqqqq"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        var description: String {
            switch self {
            case .noRepo:
                return "\(CriteriaChangeCardCopyParityTests.words) was not found above this test "
                    + "file. The native change card is one half of a pair; if the web half moved, "
                    + "move this check with it rather than deleting it."
            case .missing(let relative):
                return "\(relative) was not found. If it moved, move this check with it rather than "
                    + "deleting it."
            }
        }
    }

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.words).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo
    }

    /// One web source with its string literals put back together, for
    /// `StartProjectCardCopyParityTests.flat`'s reason.
    private func flat(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw ParityError.missing(relative)
        }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*'", with: "= '", options: .regularExpression)
    }

    /// One web source as it is, for what the joining above would damage: a mark spelled `'+'` is
    /// exactly the shape it takes out.
    private func raw(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw ParityError.missing(relative)
        }
        return try String(contentsOf: url, encoding: .utf8)
    }

    // MARK: the card

    func testBothEndsDrawTheCardFromTheSameCatalogKeys() throws {
        let web = try flat(Self.words) + flat(Self.card) + flat(Self.rows)
        let swift = try raw(Self.swiftCopy)
        for key in ["criteriaChangeTitle", "criteriaChangeWhatChanged", "criteriaChangeNew", "criteriaChangeStricter",
                    "criteriaChangeRevised", "criteriaChangeExplains", "criteriaChangeWas", "criteriaChangeMeta",
                    "criteriaChangeUnchanged", "criteriaChangeRemoved", "criteriaChangeConfirmLabel",
                    "criteriaChangeCountNew", "criteriaChangeCountStricter", "criteriaChangeCountRevised",
                    "doneCardShowAll"] {
            XCTAssertTrue(web.contains("'projects.\(key)'"), "the web no longer draws projects.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "CriteriaChange.swift no longer draws OrbitL10n.Projects.\(key)")
        }
        XCTAssertTrue(web.contains("t('sessions.ownerRequestListSeparator')"))
        XCTAssertTrue(swift.contains("OrbitL10n.Sessions.ownerRequestListSeparator"))
    }

    func testTheCardsWordsRenderInEnglishAndSimplifiedChinese() throws {
        XCTAssertEqual([CriteriaChanges.title, CriteriaChanges.whatChanged, CriteriaChanges.newKind,
                        CriteriaChanges.stricterKind, CriteriaChanges.revisedKind, CriteriaChanges.running,
                        CriteriaChanges.chatPlaceholder],
                       ["Confirm the new criteria?", "What changed", "New", "Stricter check", "Changed", "running",
                        "What should change about these?"])
        XCTAssertEqual(CriteriaChanges.explains,
                       "The project keeps running. Orbit marks it done only against criteria you’ve confirmed, so "
                           + "until you confirm these it stays open even if every task finishes.")
        XCTAssertEqual(CriteriaChanges.was("METHOD"), "was: METHOD")
        XCTAssertEqual(CriteriaChanges.kind(23, "KIND"), "23 · KIND")
        XCTAssertEqual(CriteriaChanges.meta(projectTitle: Self.title, confirmedCount: 23, count: 29, seal: Self.seal),
                       "Aurora · running · 23 → 29 criteria · seal qqqqzzzzqqqq")
        XCTAssertEqual(CriteriaChanges.showAll(23), "Show all 23")
        XCTAssertEqual(CriteriaChanges.confirmLabel(23), "Confirm 23 criteria")
        XCTAssertEqual(CriteriaChanges.confirmLabel(1), "Confirm 1 criterion")
        XCTAssertEqual(CriteriaChanges.whatChangedHead(3), "What changed · 3")

        let zh = OrbitL10n(.zhHans)
        let words = CriteriaChanges.Words(zh)
        for (chinese, english) in [(words.title, CriteriaChanges.title), (words.whatChanged, CriteriaChanges.whatChanged),
                                   (words.newKind, CriteriaChanges.newKind), (words.stricterKind, CriteriaChanges.stricterKind),
                                   (words.explains, CriteriaChanges.explains),
                                   (words.chatPlaceholder, CriteriaChanges.chatPlaceholder)] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(words.title, zh.t(OrbitL10n.Projects.criteriaChangeTitle))
        XCTAssertEqual(CriteriaChanges.meta(projectTitle: Self.title, confirmedCount: 23, count: 29, seal: Self.seal, l10n: zh),
                       zh.t(OrbitL10n.Projects.criteriaChangeMeta,
                            ["title": .text(Self.title), "before": 23, "count": 29, "seal": .text(Self.seal)]))
        XCTAssertEqual(CriteriaChanges.confirmLabel(23, l10n: zh),
                       zh.t(OrbitL10n.Projects.criteriaChangeConfirmLabel, ["count": .number(23)]))
    }

    /// The line under the list — the ones that read as confirmed, by number, and the ones that are
    /// gone, counted — and what a press confirmed, counted for its receipt.
    func testTheCountedLinesAreBuiltFromTheWebsWords() throws {
        let web = try flat(Self.words)
        XCTAssertTrue(web.contains("return [same, gone].filter(Boolean).join(' · ');"))
        XCTAssertEqual(CriteriaChanges.unchanged([1, 3, 4], removed: 1), "1, 3, 4 unchanged · 1 removed")
        XCTAssertTrue(web.contains("].filter(Boolean).join(t('sessions.ownerRequestListSeparator'));"),
                      "the web no longer joins what a press confirmed with the catalog's list separator")
        XCTAssertEqual(CriteriaChanges.summary(added: 1, stricter: 1, revised: 1, removed: 1),
                       "1 new, 1 stricter, 1 changed, 1 removed")
        let zh = OrbitL10n(.zhHans)
        XCTAssertNotEqual(CriteriaChanges.unchanged([1, 3, 4], removed: 1, l10n: zh),
                          CriteriaChanges.unchanged([1, 3, 4], removed: 1))
        XCTAssertEqual(CriteriaChanges.summary(added: 1, stricter: 0, revised: 0, removed: 0, l10n: zh),
                       zh.t(OrbitL10n.Projects.criteriaChangeCountNew, ["count": .number(1)]))
    }

    /// The marks each row carries, in the order the rows are listed: new, stricter, changed.
    func testTheMarksAndTheOrderOfTheRowsAreTheWebs() throws {
        let rows = try raw(Self.rows)
        let card = try raw(Self.card)
        let new = try XCTUnwrap(rows.range(of: "mark: '\(CriteriaChanges.Row.Mark.new.rawValue)'"),
                                "the web no longer marks a new criterion `+`")
        let stricter = try XCTUnwrap(rows.range(of: "mark: '\(CriteriaChanges.Row.Mark.stricter.rawValue)'"),
                                     "the web no longer marks a stricter check `↑`")
        let revised = try XCTUnwrap(rows.range(of: "mark: '\(CriteriaChanges.Row.Mark.revised.rawValue)'"),
                                    "the web no longer marks a changed criterion `~`")
        XCTAssertLessThan(new.lowerBound, stricter.lowerBound)
        XCTAssertLessThan(stricter.lowerBound, revised.lowerBound)
        // The stricter row's words are its check now, with the one it replaced under it.
        XCTAssertTrue(rows.contains("text: change.verificationMethod,"))
        XCTAssertTrue(rows.contains("was: criteriaChangeWas(change.confirmedVerificationMethod, t),"))
        // And the second action is the word the other composer handoffs share.
        XCTAssertTrue(card.contains("{t('sessions.ownerRequestChat')}"))
        // A refused press is said in the confirmation card's words at both ends.
        XCTAssertTrue(card.contains("title={t('projects.confirmNotRecorded')}"))
    }
}
