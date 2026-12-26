import Foundation
import XCTest
@testable import OrbitKit

/// The two clients fold the same turns into the same words, by the same `sessions.*` catalog keys, and
/// this is the tripwire that keeps them doing it.
///
/// `OrbitExchangeFold.swift` is a hand-copy of the browser's fold (`lib/orbitExchangeFold.ts`, the
/// rows in `components/OrbitExchangeFold.tsx`, the rules in `components/Transcript.tsx`). Neither end
/// compiles the other, so a key changed at one end is one screen disagreeing with the other about the
/// same conversation. A missing counterpart is a FAILURE and never an `XCTSkip`.
final class OrbitExchangeFoldCopyParityTests: XCTestCase {
    private static let webLib = "src/web/src/lib/orbitExchangeFold.ts"
    private static let webFold = "src/web/src/components/OrbitExchangeFold.tsx"
    private static let webTranscript = "src/web/src/components/Transcript.tsx"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/Transcript/OrbitExchangeFold.swift"

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webLib).path) { return dir }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(Self.webLib) was not found above this test file. If the web half moved, move this check with it.")
        throw CocoaError(.fileNoSuchFile)
    }

    private func source(_ relative: String) throws -> String {
        try String(contentsOf: repoRoot().appendingPathComponent(relative), encoding: .utf8)
    }

    func testTheLengthAShortAnswerFoldsAtIsTheWebs() throws {
        let lib = try source(Self.webLib)
        XCTAssertTrue(lib.contains("export const WATCH_FOLDS_BELOW = \(OrbitExchangeFold.watchFoldsBelow);"))
        XCTAssertTrue(lib.contains("export const OTHER_FOLDS_BELOW = \(OrbitExchangeFold.otherFoldsBelow);"))
        XCTAssertTrue(lib.contains("if (category === 'reply') return false;"), "a reply folds by length on the web")
    }

    func testTheGroupAndBranchWordsAreTheWebs() throws {
        let web = try source(Self.webFold) + source(Self.webLib)
        let swift = try source(Self.swiftCopy)
        for key in ["exchangeUpdatesHandled", "exchangeUpdates", "exchangeDownstream", "exchangeLast",
                    "exchangeNotAboutTask", "exchangeTaskShort", "transcriptListSeparator"] {
            XCTAssertTrue(web.contains("t('sessions.\(key)'"), "the web's fold is missing sessions.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Sessions.\(key)"), "OrbitExchangeFold.swift is missing OrbitL10n.Sessions.\(key)")
        }
        XCTAssertEqual(OrbitExchangeFold.groupCount(7), "7 Orbit updates handled")
        XCTAssertEqual(OrbitExchangeFold.updates(1), "1 update")
        XCTAssertEqual(OrbitExchangeFold.updates(3), "3 updates")
        XCTAssertEqual(OrbitExchangeFold.otherBranchTitle, "Not about a task")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(OrbitExchangeFold.groupCount(7, l10n: zh),
                       zh.t(OrbitL10n.Sessions.exchangeUpdatesHandled, ["count": .text("7")]))
        XCTAssertNotEqual(OrbitExchangeFold.groupCount(7, l10n: zh), OrbitExchangeFold.groupCount(7))
        XCTAssertNotEqual(OrbitExchangeFold.updates(3, l10n: zh), OrbitExchangeFold.updates(3))
    }

    func testEveryKindIsCountedInTheWebsWordsAndOrder() throws {
        let lib = try source(Self.webLib)
        let zh = OrbitL10n(.zhHans)
        // `['evidence', 'sessions.exchangeKindEvidence'],` … in the web's table, in this order.
        var cursor = lib.startIndex
        for (category, kind, one, many) in [
            (ExchangeCategory.evidence, "Evidence", "evidence", "evidence"), (.ready, "Ready", "can start", "can start"),
            (.project, "Project", "project update", "project updates"), (.watch, "Watch", "watch", "watches"),
            (.job, "Job", "background job", "background jobs"), (.notice, "Notice", "run notice", "run notices"),
            (.message, "Message", "message", "messages"), (.reply, "Reply", "reply", "replies"),
        ] {
            let entry = "['\(category.rawValue)', 'sessions.exchangeKind\(kind)']"
            guard let range = lib.range(of: entry, range: cursor..<lib.endIndex) else {
                return XCTFail("\(entry) is not in \(Self.webLib), or not in this order")
            }
            cursor = range.upperBound
            let exchange = OrbitExchange(id: "a", ts: nil, what: "", reply: "", category: category, target: nil)
            XCTAssertEqual(OrbitExchangeFold.kinds([exchange]), "1 \(one)")
            XCTAssertEqual(OrbitExchangeFold.kinds([exchange, exchange]), "2 \(many)")
            XCTAssertEqual(OrbitExchangeFold.kinds([exchange], l10n: zh), zh.t("sessions.exchangeKind\(kind)", ["count": .number(1)]))
            XCTAssertNotEqual(OrbitExchangeFold.kinds([exchange], l10n: zh), "1 \(one)")
        }
        XCTAssertEqual(Set(ExchangeCategory.allCases.map(\.rawValue)),
                       ["evidence", "ready", "project", "watch", "job", "notice", "message", "reply"])
    }

    func testTheSameDeliveriesStayInView() throws {
        let transcript = try source(Self.webTranscript)
        guard let line = transcript.components(separatedBy: "\n").first(where: { $0.contains("const LOUD_DELIVERIES") }) else {
            return XCTFail("LOUD_DELIVERIES is not declared in \(Self.webTranscript)")
        }
        let re = try NSRegularExpression(pattern: "'([A-Z_]+)'")
        let web = Set(re.matches(in: line, range: NSRange(line.startIndex..., in: line)).compactMap {
            Range($0.range(at: 1), in: line).map { String(line[$0]) }
        })
        XCTAssertEqual(web, Set(OrbitExchangeFold.loudDeliveries.map(\.rawValue)))
    }

    func testAReplyAndAnAskingCallReadTheSame() throws {
        let transcript = try source(Self.webTranscript)
        // Another session's reply, a task run's message and a run notice, by the web's keys.
        for words in ["what: t('sessions.exchangeReplyFrom', { title: reply.fromTitle })",
                      "what: t('sessions.exchangeMessageFrom', { title: task ?? card.fromTitle })",
                      "whatInTask: t('sessions.exchangeMessage')", "card.fromTitle.replace(/^Task: /, '')",
                      "t('sessions.exchangeRunNoticeNamed', { title: notice.taskTitle })",
                      "whatInTask: t('sessions.exchangeRunNotice')"] {
            XCTAssertTrue(transcript.contains(words), "\(words) is not in \(Self.webTranscript)")
        }
        let zh = OrbitL10n(.zhHans)
        for (category, english, inTask, chinese) in [
            (ExchangeCategory.message, "Message from B1", "Message", OrbitL10n.Sessions.exchangeMessageFrom),
            (.notice, "Run notice: B1", "Run notice", OrbitL10n.Sessions.exchangeRunNoticeNamed),
            (.reply, "Reply from B1", "Reply from B1", OrbitL10n.Sessions.exchangeReplyFrom),
        ] {
            let exchange = OrbitExchange(id: "a", ts: nil, what: english, reply: "", category: category,
                                         target: .task(id: "t", title: "B1"))
            XCTAssertEqual(exchange.title(inTask: false), english)
            XCTAssertEqual(exchange.title(inTask: true), inTask)
            XCTAssertEqual(exchange.title(inTask: false, l10n: zh), zh.t(chinese, ["title": .text("B1")]))
            XCTAssertNotEqual(exchange.title(inTask: false, l10n: zh), english)
        }
        let lib = try source(Self.webLib)
        for words in ["<orbit-run-notice task=", "A run of the task “", "” used notify", "</orbit-run-notice>"] {
            XCTAssertTrue(lib.contains(words), "\(words) is not in \(Self.webLib)")
        }
        XCTAssertTrue(transcript.contains("(ask_owner|request_owner_action)"))
    }
}
