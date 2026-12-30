import XCTest
@testable import OrbitKit

/// The server's sentences for a run that waits for a member's sign-in, said in the reader's language.
final class NoLoginHereTests: XCTestCase {
    private let zh = OrbitL10n(.zhHans)
    private static let rule = "Not signed in to Claude Code on this runner. A session runs only on a login of the member who asked for it, "

    private func card(_ error: String, l10n: OrbitL10n = OrbitL10n(.en)) -> SessionRunStart.Card? {
        SessionRunStart.card(error: error, sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil, status: .pending,
                             requestedByReader: true, l10n: l10n)
    }

    /// As apiserver's `providers/runner-logins.ts` stores each, whether signing in ends it, and how it reads in Chinese.
    func testEachSentenceIsReadBackAndSaidInTheReadersLanguage() throws {
        for (stored, signInHelps, chinese) in [
            (Self.rule + "never on another member's. It starts once they sign in on the runner's page, or with one of the team's keys.", true,
             "未在此运行器上登录 Claude Code。会话只使用其发起成员的登录，绝不使用其他成员的登录。该成员在运行器页面登录后，会话就会开始；也可以使用团队的密钥启动。"),
            (Self.rule + "and nobody asked for this one. It starts with one of the team's keys.", false,
             "未在此运行器上登录 Claude Code。会话只使用其发起成员的登录，而此会话没有发起成员。使用团队的密钥即可启动。"),
            (Self.rule + "and this runner is another member's own. It starts with one of the team's keys, or on another machine.", false,
             "未在此运行器上登录 Claude Code。会话只使用其发起成员的登录，而此运行器属于另一位成员。使用团队的密钥或换一台机器即可启动。"),
        ] {
            let read = try XCTUnwrap(card(stored, l10n: zh))
            XCTAssertEqual(read.title, "正在等待登录")
            XCTAssertEqual(read.body, chinese)
            XCTAssertEqual(read.actions.map(\.label), signInHelps ? [zh.t(OrbitL10n.Sessions.failureActionOpenTheRunner)] : [])
            XCTAssertEqual(card(stored)?.body, stored, "English is the server's own words")
        }
    }

    func testAWordingThisBuildDoesNotKnowIsDrawnAsItWasSent() {
        let later = Self.rule + "and a later server says why."
        XCTAssertNil(NoLoginHere.of(later))
        XCTAssertNil(NoLoginHere.of(nil))
        XCTAssertEqual(card(later, l10n: zh)?.body, later)
    }

    func testAProviderLeftOutForASignInSaysSoInTheReadersLanguage() {
        let sent = "whoever asked for this work is not signed in to claude on build on mini"
        XCTAssertEqual(NoLoginHere.routeReason(sent, l10n: zh), "发起此工作的人未在 build on mini 上登录 claude")
        XCTAssertEqual(NoLoginHere.routeReason(sent), sent)
        for other in ["quota used up", "whoever asked for this work is not signed in to claude", ""] {
            XCTAssertEqual(NoLoginHere.routeReason(other, l10n: zh), other)
        }
    }
}
