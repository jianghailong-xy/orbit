import Foundation
import XCTest
@testable import OrbitKit

/// The two clients read one `sessionMessage` payload the same way and say the same words about it, by
/// the same catalog keys, and this is the tripwire that keeps them doing it.
///
/// `SessionMessage.swift` is a hand-copy of the browser's reading of the payload and of the card
/// (`lib/sessionMessage.ts`, `components/SessionMessageCard.tsx`). The Swift client and the browser
/// bundle share no compiler, so a key changed at one end would simply never reach the other.
///
/// Shaped after `TaskStartCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`.
final class SessionMessageCopyParityTests: XCTestCase {

    private static let webLib = "src/web/src/lib/sessionMessage.ts"
    private static let webCard = "src/web/src/components/SessionMessageCard.tsx"
    private static let shared = "src/shared/src/session-message.ts"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/Transcript/SessionMessage.swift"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        case notDeclared(what: String, file: String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(SessionMessageCopyParityTests.webLib) was not found above this test file. "
                    + "OrbitKit's session-message card is one half of a pair; if the web half moved, "
                    + "move this check with it rather than deleting it."
            case .missing(let path):
                return "\(path) was not found. Either it moved — then point this check at its new "
                    + "home — or it is gone, and this client is now mirroring something that no "
                    + "longer exists."
            case .notDeclared(let what, let file):
                return "\(what) was not found in \(file). Either it was renamed — then rename it here "
                    + "too, which is what this check is for — or it is gone."
            }
        }
    }

    /// The repo root, found by walking up from this file until the web's reader is under foot.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webLib).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    /// A web source with its string literals put back together — where TypeScript wraps a sentence
    /// is a formatting decision, the words are the contract.
    private func flat(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw ParityError.missing(relative)
        }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*(['\"`])", with: "= $1", options: .regularExpression)
    }

    private func captures(_ source: String, _ pattern: String) throws -> [String] {
        let re = try NSRegularExpression(pattern: pattern)
        return re.matches(in: source, range: NSRange(source.startIndex..., in: source)).compactMap {
            guard $0.numberOfRanges > 1, let range = Range($0.range(at: 1), in: source) else { return nil }
            return String(source[range])
        }
    }

    private func section(_ source: String, from: String, to: String, _ file: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw ParityError.notDeclared(what: "\(from) … \(to)", file: file)
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    // MARK: the payload

    func testEveryFieldOfTheCardIsCalledWhatSharedCallsIt() throws {
        let shared = try flat(Self.shared)
        let body = try section(shared, from: "export interface SessionMessageCard {", to: "\n}", Self.shared)
        let theirs = try captures(body, "(?m)^  (\\w+)\\??:")
        let mine = Mirror(reflecting: SessionMessage(fromSessionId: "s")).children.compactMap(\.label)

        XCTAssertFalse(theirs.isEmpty, "no field of the interface was captured — the check is asleep")
        XCTAssertEqual(mine, theirs, "SessionMessageCard's fields drifted — first is this client's (in "
                           + "declaration order), second is the interface in \(Self.shared).")
    }

    func testTheReaderRequiresTheSameOneKey() throws {
        let web = try flat(Self.webLib)
        XCTAssertTrue(web.contains("typeof card.fromSessionId !== 'string' || card.fromSessionId === ''"))
        XCTAssertTrue(web.contains("typeof card.fromTaskId === 'string' && card.fromTaskId !== ''"),
                      "an empty task is no task at both ends")
        XCTAssertNil(SessionMessage.parse(.object(["sessionMessage": .object(["fromTitle": .string("x")])])))
        XCTAssertNotNil(SessionMessage.parse(.object(["sessionMessage": .object(["fromSessionId": .string("s")])])))
    }

    // MARK: the words

    func testSharedCatalogKeysMatchAcrossWebAndSwift() throws {
        let web = try flat(Self.webLib) + flat(Self.webCard)
        let swift = try flat(Self.swiftCopy)
        for key in ["messageFrom", "listUntitled", "messageFromSession", "messageItsTask", "messageUndelivered",
                    "messageNarrower", "messageShowMore", "pickerModeDefault", "pickerModePlan",
                    "pickerModeAcceptEdits", "pickerModeAuto", "pickerModeDontAsk", "pickerModeBypass"] {
            XCTAssertTrue(web.contains("'sessions.\(key)'"), "Web's session-message card is missing sessions.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Sessions.\(key)"), "SessionMessage.swift is missing OrbitL10n.Sessions.\(key)")
        }
        XCTAssertTrue(web.contains("'common.showLess'"))
        XCTAssertTrue(swift.contains("OrbitL10n.Common.showLess"))
    }

    func testTheCardsWordsRenderInEnglishAndSimplifiedChinese() {
        XCTAssertEqual([SessionMessageCard.from, SessionMessageCard.untitled, SessionMessageCard.notYou,
                        SessionMessageCard.openTask, SessionMessageCard.undelivered,
                        SessionMessageCard.showMore, SessionMessageCard.showLess],
                       ["From", "Untitled session", "Sent by another Orbit session, not by you", "Its task ↗",
                        "The session has not confirmed it received this.", "Show more", "Show less"])
        let l10n = OrbitL10n(.zhHans)
        let zh = SessionMessageCard.Words(l10n)
        XCTAssertEqual(zh.notYou, l10n.t(OrbitL10n.Sessions.messageFromSession))
        for (chinese, english) in [(zh.from, SessionMessageCard.from), (zh.untitled, SessionMessageCard.untitled),
                                   (zh.notYou, SessionMessageCard.notYou), (zh.openTask, SessionMessageCard.openTask),
                                   (zh.undelivered, SessionMessageCard.undelivered),
                                   (zh.showMore, SessionMessageCard.showMore), (zh.showLess, SessionMessageCard.showLess)] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(SessionMessageCard.narrower(from: "acceptEdits", to: "bypassPermissions", l10n: l10n),
                       l10n.t(OrbitL10n.Sessions.messageNarrower,
                              ["from": .text(l10n.t(OrbitL10n.Sessions.pickerModeAcceptEdits)),
                               "to": .text(l10n.t(OrbitL10n.Sessions.pickerModeBypass))]))
    }

    /// A narrower sender gets the same line at both ends, and the same block is left out of the fold.
    func testTheNarrowerLineAndTheBlockLeftOutAreTheWebs() throws {
        let web = try flat(Self.webLib)
        XCTAssertTrue(web.contains("t('sessions.messageNarrower', { from: modeLabel(from, t), to: modeLabel(to, t) })"),
                      "the narrower sender's line drifted from \(Self.webLib)")
        XCTAssertTrue(web.contains("/<orbit-session-message\\b[^>]*>[\\s\\S]*?<\\/orbit-session-message>/g"),
                      "the web no longer leaves the same block out")
        XCTAssertTrue(web.contains("/The sender runs in (\\S+), which is narrower than this session's (\\S+)\\./"),
                      "the web reads the narrower sentence differently")
    }

    /// The foot line opens with the time, then the task, the same way at both ends; who this is not
    /// is the sender line's tooltip (docs/mocks/session-message-bubble).
    func testTheFootLineIsBuiltTheSameWay() throws {
        let card = try flat(Self.webCard)
        let tip = try XCTUnwrap(card.range(of: "<Tooltip content={t('sessions.messageFromSession')}"),
                                "who this is not is no longer the sender line's tooltip")
        let head = try XCTUnwrap(card.range(of: "<div className=\"smc-head\">"), "the sender line drifted")
        XCTAssertTrue(tip.lowerBound < head.lowerBound, "the not-you tooltip no longer wraps the sender line")
        XCTAssertTrue(card.contains("const sentAt = ts ? relTime(ts, t) : null;"), "the foot line's time drifted")
        let foot = try section(card, from: "<div className=\"smc-meta\">", to: "</div>", Self.webCard)
        let time = try XCTUnwrap(foot.range(of: "{sentAt && <span>{sentAt}</span>}"), "the foot line no longer opens with the time")
        let task = try XCTUnwrap(foot.range(of: "{t('sessions.messageItsTask')}"), "the foot line no longer links the task")
        XCTAssertTrue(time.lowerBound < task.lowerBound, "the foot line's time and task swapped")
        XCTAssertFalse(foot.contains("sessions.messageFromSession"), "the foot line says who this is not again")
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        XCTAssertEqual(SessionMessageCard.meta(ts: "2026-10-01T15:40:00.000Z", now: now),
                       RelativeTime.format("2026-10-01T15:40:00.000Z", now: now))
    }

    /// A long message folds at the same height, to the same lines, behind the same words at both ends.
    func testALongMessageFoldsTheSameWay() throws {
        let card = try flat(Self.webCard)
        XCTAssertTrue(card.contains("SESSION_MESSAGE_CLAMP_LINES = \(SessionMessageCard.clampLines);"),
                      "the folded line count drifted from \(Self.webCard)")
        XCTAssertTrue(card.contains("SESSION_MESSAGE_CLAMP_FROM = \(SessionMessageCard.clampFrom);"),
                      "the line count a message folds past drifted from \(Self.webCard)")
        XCTAssertTrue(card.contains("{expanded ? t('common.showLess') : t('sessions.messageShowMore')}"))
        XCTAssertTrue(card.contains("el.scrollHeight > line * SESSION_MESSAGE_CLAMP_FROM"),
                      "the web no longer folds by measured height")
        XCTAssertFalse(SessionMessageCard.folds(height: 120, lineHeight: 20), "six lines show whole")
        XCTAssertTrue(SessionMessageCard.folds(height: 121, lineHeight: 20))
        XCTAssertFalse(SessionMessageCard.folds(height: 900, lineHeight: 0), "nothing measured folds nothing")
    }
}
