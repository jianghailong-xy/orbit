import Foundation
import XCTest
@testable import OrbitKit

/// Invitation sheet copy matches the literals on main and the catalogue in zh-Hans (`team-invite-copy.fixture.json`).
final class TeamInviteCopyParityTests: XCTestCase {

    private static let webPage = "src/web/src/pages/TeamInvitePage.tsx"
    private static let swift = "src/macos/OrbitKit/Sources/OrbitKit/App/TeamAccounts.swift"
    private static let fixturePath = "src/shared/src/team-invite-copy.fixture.json"

    private enum ParityError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let file):
                return "\(file) was not found above this test file. Invitation copy is one half of a pair; "
                    + "if the web half moved, move this check with it rather than deleting it."
            }
        }
    }

    private struct Fixture {
        let sampleEmail: String
        let sampleTeam: String
        let sheetEn: [String: String]
        let sheetZh: [String: String]
        let refusals: [String: [String: Any]]
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.missing(relative)
    }

    private func fixture() throws -> Fixture {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let file = dir.appendingPathComponent(Self.fixturePath)
            if FileManager.default.fileExists(atPath: file.path) {
                let root = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any] ?? [:]
                let sheet = root["sheet"] as? [String: Any] ?? [:]
                return Fixture(
                    sampleEmail: root["sampleEmail"] as? String ?? "",
                    sampleTeam: root["sampleTeam"] as? String ?? "",
                    sheetEn: sheet["en"] as? [String: String] ?? [:],
                    sheetZh: sheet["zhHans"] as? [String: String] ?? [:],
                    refusals: root["refusals"] as? [String: [String: Any]] ?? [:]
                )
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.missing(Self.fixturePath)
    }

    private func refusalStrings(_ block: [String: Any], lang: String) -> (title: String, text: String) {
        let pair = block[lang] as? [String: String] ?? [:]
        return (pair["title"] ?? "", pair["text"] ?? "")
    }

    func testTheWebPageDrawsRefusalsAndTheMissingLinkFromTheCatalog() throws {
        let web = try source(Self.webPage)
        for key in [
            "settings.teamJoinAgainTitle", "settings.teamJoinAgainText", "settings.teamAskHome",
            "settings.teamJoinRefuseOtherTitle", "settings.teamJoinRefuseOtherText",
            "settings.teamJoinRefuseExpiredTitle", "settings.teamJoinRefuseExpiredText",
            "settings.teamJoinRefuseNotFoundTitle", "settings.teamJoinRefuseNotFoundText",
            "settings.teamJoinNotNow", "settings.teamJoinOtherAccount",
        ] {
            XCTAssertTrue(web.contains("'\(key)'"), "\(Self.webPage) should draw \(key)")
        }
    }

    func testInviteCopySaysWhatMainSaidInEnglishAndChinese() throws {
        let fx = try fixture()
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let swift = try source(Self.swift)
        XCTAssertTrue(swift.contains("OrbitL10n.Settings.teamInviteSheetTitle"))

        XCTAssertEqual(TeamAccounts.InviteCopy.title(en), fx.sheetEn["title"])
        XCTAssertEqual(TeamAccounts.InviteCopy.title(zh), fx.sheetZh["title"])

        XCTAssertEqual(TeamAccounts.InviteCopy.body(email: nil, en), fx.sheetEn["body"])
        XCTAssertEqual(TeamAccounts.InviteCopy.body(email: nil, zh), fx.sheetZh["body"])

        let signedEn = "You are signed in as \(fx.sampleEmail). " + (fx.sheetEn["body"] ?? "")
        let signedZh = zh.t(OrbitL10n.Settings.teamInviteSheetSignedIn, ["email": .text(fx.sampleEmail)]) + " "
            + (fx.sheetZh["body"] ?? "")
        XCTAssertEqual(TeamAccounts.InviteCopy.body(email: fx.sampleEmail, en), signedEn)
        XCTAssertEqual(TeamAccounts.InviteCopy.body(email: fx.sampleEmail, zh), signedZh)

        XCTAssertEqual(TeamAccounts.InviteCopy.join(en), fx.sheetEn["join"])
        XCTAssertEqual(TeamAccounts.InviteCopy.join(zh), fx.sheetZh["join"])
        XCTAssertEqual(TeamAccounts.InviteCopy.notNow(en), fx.sheetEn["notNow"])
        XCTAssertEqual(TeamAccounts.InviteCopy.notNow(zh), fx.sheetZh["notNow"])
        XCTAssertEqual(TeamAccounts.InviteCopy.signIn(en), fx.sheetEn["signIn"])
        XCTAssertEqual(TeamAccounts.InviteCopy.signIn(zh), fx.sheetZh["signIn"])
        XCTAssertEqual(TeamAccounts.InviteCopy.useAnotherAccount(en), fx.sheetEn["useAnotherAccount"])
        XCTAssertEqual(TeamAccounts.InviteCopy.useAnotherAccount(zh), fx.sheetZh["useAnotherAccount"])
        XCTAssertEqual(TeamAccounts.InviteCopy.joined(team: fx.sampleTeam, en), fx.sheetEn["joined"])
        XCTAssertEqual(TeamAccounts.InviteCopy.joined(team: fx.sampleTeam, zh), fx.sheetZh["joined"])

        let cases: [(String, Int, String)] = [
            ("TEAM_INVITE_OTHER_EMAIL", 403, "TEAM_INVITE_OTHER_EMAIL"),
            ("TEAM_INVITE_EXPIRED", 410, "TEAM_INVITE_EXPIRED"),
            ("TEAM_INVITE_NOT_FOUND", 404, "TEAM_INVITE_NOT_FOUND"),
        ]
        for (key, status, code) in cases {
            let block = fx.refusals[key] ?? [:]
            let expectEn = refusalStrings(block, lang: "en")
            let expectZh = refusalStrings(block, lang: "zhHans")
            let err = APIError.http(status: status, body: #"{"code":"\#(code)","message":"x"}"#)
            XCTAssertEqual(TeamAccounts.InviteCopy.refusal(err, en)?.title, expectEn.title)
            XCTAssertEqual(TeamAccounts.InviteCopy.refusal(err, en)?.body, expectEn.text)
            XCTAssertEqual(TeamAccounts.InviteCopy.refusal(err, zh)?.title, expectZh.title)
            XCTAssertEqual(TeamAccounts.InviteCopy.refusal(err, zh)?.body, expectZh.text)
        }
    }
}