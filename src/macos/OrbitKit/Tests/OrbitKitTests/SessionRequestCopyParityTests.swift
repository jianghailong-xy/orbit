import Foundation
import XCTest
@testable import OrbitKit

/// The two clients read the request payloads the same way and say the same words about them, by the same
/// catalog keys — the tripwire for `SessionRequest.swift`, which is a hand-copy of the browser's
/// `lib/sessionRequest.ts`, its two cards and the shared `SessionReplyCard` interface. The Swift client
/// and the browser bundle share no compiler, so a key changed or a field added at one end would never
/// reach the other.
///
/// Shaped after `SessionMessageCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`.
final class SessionRequestCopyParityTests: XCTestCase {

    private static let webLib = "src/web/src/lib/sessionRequest.ts"
    private static let webCards = ["src/web/src/components/SessionMessageCard.tsx", "src/web/src/components/SessionReplyCard.tsx"]
    private static let shared = "src/shared/src/session-request.ts"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/Transcript/SessionRequest.swift"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        var description: String {
            switch self {
            case .noRepo:
                return "\(SessionRequestCopyParityTests.webLib) was not found above this test file. If the "
                    + "web half moved, move this check with it rather than deleting it."
            case .missing(let what):
                return "\(what) was not found: either it moved — point this check at its new home — or "
                    + "it is gone, and this client mirrors something that no longer exists."
            }
        }
    }

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webLib).path) { return dir }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo
    }

    /// A web source with its string literals put back together.
    private func flat(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else { throw ParityError.missing(relative) }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*(['\"`])", with: "= $1", options: .regularExpression)
    }

    private func section(_ source: String, from: String, to: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw ParityError.missing("\(from) … \(to)")
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    /// The catalog key a web table gives each state, by the state's wire name.
    private func keys(_ source: String, _ table: String) throws -> [String: String] {
        let body = try section(source, from: "export const \(table)", to: "} as const")
        let re = try NSRegularExpression(pattern: "(\\w+): 'sessions\\.(\\w+)'")
        return Dictionary(uniqueKeysWithValues: re.matches(in: body, range: NSRange(body.startIndex..., in: body)).compactMap { m in
            guard let state = Range(m.range(at: 1), in: body), let key = Range(m.range(at: 2), in: body) else { return nil }
            return (String(body[state]), "sessions.\(body[key])")
        })
    }

    // MARK: the payload

    func testEveryFieldOfTheReplyCardIsCalledWhatSharedCallsIt() throws {
        let shared = try flat(Self.shared)
        let body = try section(shared, from: "export interface SessionReplyCard {", to: "\n}")
        let re = try NSRegularExpression(pattern: "(?m)^  (\\w+)\\??:")
        let theirs = re.matches(in: body, range: NSRange(body.startIndex..., in: body)).compactMap {
            Range($0.range(at: 1), in: body).map { String(body[$0]) }
        }
        let mine = Mirror(reflecting: SessionReply(requestId: "r", outcome: .replied, fromSessionId: "s"))
            .children.compactMap(\.label)
        XCTAssertFalse(theirs.isEmpty, "no field of the interface was captured — the check is asleep")
        XCTAssertEqual(mine, theirs, "SessionReplyCard's fields drifted — first is this client's (in "
                           + "declaration order), second is the interface in \(Self.shared).")
    }

    func testTheOutcomesAreTheSharedOutcomes() throws {
        let shared = try flat(Self.shared)
        let union = try section(shared, from: "export type SessionRequestOutcome =", to: ";")
        for outcome in SessionRequestOutcome.allCases {
            XCTAssertTrue(union.contains("'\(outcome.rawValue)'"), "\(outcome.rawValue) is not a shared outcome")
        }
        XCTAssertEqual(union.components(separatedBy: "'").count / 2, SessionRequestOutcome.allCases.count,
                       "the shared union and this enum hold different outcomes")
    }

    // MARK: the words

    func testSharedCatalogKeysMatchAcrossWebAndSwift() throws {
        let web = try Self.webCards.map(flat).joined()
        let swift = try flat(Self.swiftCopy)
        for key in ["messageAskedForReply", "messageReplyDue", "messageReplyFrom", "messageYouAsked", "messageLastWords",
                    "messageChose", "messageOpenRequest", "messageHandedBack", "messageNeverSeen"] {
            XCTAssertTrue(web.contains("t('sessions.\(key)'"), "Web's request cards are missing sessions.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Sessions.\(key)"), "SessionRequest.swift is missing OrbitL10n.Sessions.\(key)")
        }
    }

    func testTheCardsWordsRenderInEnglishAndSimplifiedChinese() {
        XCTAssertEqual([SessionRequestCopy.asks, SessionRequestCopy.replyFrom, SessionRequestCopy.youAsked,
                        SessionRequestCopy.lastWords, SessionRequestCopy.chose, SessionRequestCopy.openRequest,
                        SessionRequestCopy.notYou, SessionRequestCopy.neverSeen],
                       ["Asked for a reply", "Reply from", "You asked", "Its last words, not a reply", "Chose",
                        "Open the request ↗", "Handed back by Orbit, not typed by you", "The session never saw the request."])
        let l10n = OrbitL10n(.zhHans)
        let zh = SessionRequestCopy.Words(l10n)
        XCTAssertEqual(zh.asks, l10n.t(OrbitL10n.Sessions.messageAskedForReply))
        for (chinese, english) in [(zh.asks, SessionRequestCopy.asks), (zh.replyFrom, SessionRequestCopy.replyFrom),
                                   (zh.youAsked, SessionRequestCopy.youAsked), (zh.lastWords, SessionRequestCopy.lastWords),
                                   (zh.chose, SessionRequestCopy.chose), (zh.openRequest, SessionRequestCopy.openRequest),
                                   (zh.notYou, SessionRequestCopy.notYou), (zh.neverSeen, SessionRequestCopy.neverSeen)] {
            XCTAssertNotEqual(chinese, english)
        }
    }

    /// Each state and outcome is said by the key the web's table gives it, in both languages.
    func testEveryStateAndOutcomeIsCalledTheSameThing() throws {
        let web = try flat(Self.webLib)
        let states = try keys(web, "SESSION_REQUEST_STATE_KEY")
        let outcomes = try keys(web, "SESSION_REPLY_OUTCOME_KEY")
        XCTAssertEqual(Set(states.keys), Set(SessionRequestOutcome.allCases.map(\.rawValue) + ["OPEN"]))
        XCTAssertEqual(Set(outcomes.keys), Set(SessionRequestOutcome.allCases.map(\.rawValue)))
        for language in UiLanguage.allCases {
            let l10n = OrbitL10n(language)
            XCTAssertEqual(SessionRequestCopy.stateLabel(.open, l10n: l10n), l10n.t(try XCTUnwrap(states["OPEN"])))
            for outcome in SessionRequestOutcome.allCases {
                XCTAssertEqual(SessionRequestCopy.stateLabel(.closed(outcome), l10n: l10n),
                               l10n.t(try XCTUnwrap(states[outcome.rawValue])))
                XCTAssertEqual(SessionRequestCopy.outcomeLabel(outcome, l10n: l10n),
                               l10n.t(try XCTUnwrap(outcomes[outcome.rawValue])))
            }
        }
    }

    /// A deadline on another day is written in the reader's language; the clock is the same in both.
    func testTheDeadlineReadsInBothLanguages() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let now = try XCTUnwrap(RelativeTime.parse("2026-10-01T08:00:00.000Z"))
        let zh = OrbitL10n(.zhHans)
        func due(_ iso: String, _ l10n: OrbitL10n) -> String? {
            SessionRequestCopy.formatReplyBy(iso, now: now, calendar: calendar, l10n: l10n)
        }
        XCTAssertEqual(due("2026-10-01T18:00:00.000Z", zh), "18:00")
        XCTAssertEqual(due("2026-10-03T18:00:00.000Z", OrbitL10n(.en)), "Oct 3, 18:00")
        XCTAssertEqual(due("2026-10-03T18:00:00.000Z", zh)?.hasSuffix(" 18:00"), true)
        XCTAssertNotEqual(due("2026-10-03T18:00:00.000Z", zh), "Oct 3, 18:00")
    }
}
