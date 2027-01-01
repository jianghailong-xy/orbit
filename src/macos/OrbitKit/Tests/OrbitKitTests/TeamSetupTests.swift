import XCTest
@testable import OrbitKit

/// What the pages that make a team and welcome people to it decide (docs/team-onboarding-design.md).
final class TeamSetupTests: XCTestCase {
    private let en = OrbitL10n(.en)

    func testAddressesAreReadOutOfWhatWasPasted() {
        XCTAssertEqual(TeamSetup.addresses("a@acme.com, B@Acme.com;a@acme.com\n<c@acme.com>\u{FF0C}d@acme.com "),
                       ["a@acme.com", "b@acme.com", "c@acme.com", "d@acme.com"])
        XCTAssertEqual(TeamSetup.addresses(" , \n"), [])
        XCTAssertTrue(TeamSetup.isAddress("a.b+c@mail.acme.com"))
        for not in ["mei", "mei@acme", "mei@.com", "a@b@c.com"] { XCTAssertFalse(TeamSetup.isAddress(not), not) }
    }

    func testOneRefusedAddressDoesNotStopTheOthersButALimitDoes() {
        let refused = { (status: Int, code: String) in APIError.http(status: status, body: #"{"code":"\#(code)"}"#) }
        XCTAssertFalse(TeamSetup.stopsAll(refused(409, "TEAM_ALREADY_MEMBER")))
        XCTAssertFalse(TeamSetup.stopsAll(refused(400, "")))
        XCTAssertTrue(TeamSetup.stopsAll(refused(409, "TEAM_SEATS_FULL")))
        XCTAssertTrue(TeamSetup.stopsAll(refused(429, "")))
        XCTAssertTrue(TeamSetup.stopsAll(refused(500, "")))
        XCTAssertTrue(TeamSetup.stopsAll(URLError(.notConnectedToInternet)))
    }

    func testGetStartedSaysWhatIsKnownToBeLeft() {
        let progress = { TeamSetup.Progress(people: $0, workspace: $1, shared: $2) }
        XCTAssertFalse(progress(true, nil, nil).unfinished, "still being read")
        XCTAssertTrue(progress(false, nil, nil).unfinished)
        XCTAssertEqual(progress(true, false, true).lead, OrbitL10n.Settings.teamStartLead)
        XCTAssertEqual(progress(true, true, false).lead, OrbitL10n.Settings.teamStartLeadReady)
        XCTAssertEqual(progress(true, true, nil).lead, OrbitL10n.Settings.teamStartLeadReady, "not done before that is known")
        XCTAssertEqual(progress(true, true, true).lead, OrbitL10n.Settings.teamStartLeadDone)
    }

    func testWhoCanOpenAnAccountHere() {
        let methods = { SignInMethods(password: true, google: true, googleSignup: $0, apple: true, appleSignup: $1) }
        XCTAssertEqual(TeamSetup.signupLine(methods(true, true), apple: true), OrbitL10n.Settings.teamJoinSignupBoth)
        XCTAssertEqual(TeamSetup.signupLine(methods(true, true), apple: false), OrbitL10n.Settings.teamJoinSignupGoogle)
        XCTAssertEqual(TeamSetup.signupLine(methods(false, true), apple: true), OrbitL10n.Settings.teamJoinSignupApple)
        XCTAssertEqual(TeamSetup.signupLine(.passwordOnly, apple: true), OrbitL10n.Settings.teamJoinNoSignup)
    }

    func testAMemberIsWelcomedAndAnAdminIsNot() {
        XCTAssertEqual(AccountRole.allCases.map(TeamSetup.firstPage), [.welcome, .welcome, nil, nil])
    }

    func testAnInvitationSaysWhenItEnds() throws {
        let now = try XCTUnwrap(RelativeTime.parse("2027-01-08T12:00:00.000Z"))
        let said = { TeamAccounts.expiry($0, now: now, l10n: self.en) }
        XCTAssertEqual(said("2027-01-14T00:00:00.000Z"), "expires in 6 days")
        XCTAssertEqual(said("2027-01-08T13:00:00.000Z"), "expires within a day")
        XCTAssertEqual(said("2027-01-08T11:00:00.000Z"), "expired today")
        XCTAssertEqual(said("2027-01-05T11:00:00.000Z"), "expired 3 days ago")
        XCTAssertEqual(said(nil), "invited")
    }

    func testWhoAsksToJoinIsCountedApartFromWhatTheBadgeAddsUp() throws {
        let json = #"{"id":"a","kind":"TEAM","name":"Acme","role":"ADMIN","memberCount":2,"waitingCount":1,"joinRequests":2}"#
        let team = try JSONDecoder().decode(AccountSummary.self, from: Data(json.utf8))
        XCTAssertEqual([team.waitingCount, team.joinRequests, team.waiting], [1, 2, 3])
    }
}
