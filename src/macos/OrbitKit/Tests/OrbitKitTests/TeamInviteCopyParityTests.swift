import Foundation
import XCTest
@testable import OrbitKit

/// The invitation page and sheet say what the web and each client's catalog say (docs/mocks/team-accounts ㉓ and ㉔).
final class TeamInviteCopyParityTests: XCTestCase {

    private static let webPage = "src/web/src/pages/TeamInvitePage.tsx"
    private static let swift = "src/macos/OrbitKit/Sources/OrbitKit/App/TeamAccounts.swift"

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

    func testTheSheetReadsTheSameCatalogKeys() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let swift = try source(Self.swift)
        XCTAssertTrue(swift.contains("OrbitL10n.Settings.teamInviteSheetTitle"))
        XCTAssertTrue(swift.contains("OrbitL10n.Settings.teamJoinRefuseExpiredTitle"))
        XCTAssertEqual(en.t(OrbitL10n.Settings.teamInviteSheetJoin), TeamAccounts.InviteCopy.join(en))
        let expired = APIError.http(status: 410, body: #"{"code":"TEAM_INVITE_EXPIRED","message":"x"}"#)
        XCTAssertEqual(en.t(OrbitL10n.Settings.teamJoinRefuseExpiredTitle),
                       TeamAccounts.InviteCopy.refusal(expired, en)?.title)
        XCTAssertNotEqual(zh.t(OrbitL10n.Settings.teamInviteSheetTitle), en.t(OrbitL10n.Settings.teamInviteSheetTitle))
        XCTAssertFalse(zh.t(OrbitL10n.Settings.teamJoinRefuseOtherText).isEmpty)
    }
}