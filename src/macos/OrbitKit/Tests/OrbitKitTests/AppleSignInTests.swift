import XCTest
@testable import OrbitKit

/// Sign in with Apple and deleting an account, as OrbitKit holds them: the nonce the app hashes into
/// Apple's request, the name it passes on, what it sends and reads, and what the page says on a failure.
final class AppleSignInTests: XCTestCase {
    func testTheNonceHashIsTheHexSha256TheServerChecks() {
        XCTAssertEqual(AppleSignIn.nonceHash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    func testEachRawNonceIsFreshAndUrlSafe() {
        let a = AppleSignIn.rawNonce(), b = AppleSignIn.rawNonce()
        XCTAssertNotEqual(a, b)
        XCTAssertEqual(a.count, 43)
        XCTAssertNil(a.rangeOfCharacter(from: CharacterSet(charactersIn: "+/=")))
    }

    func testTheNameIsGivenAndFamilyOrNothing() {
        XCTAssertEqual(AppleSignIn.displayName(given: " Ada ", family: "Lovelace"), "Ada Lovelace")
        XCTAssertEqual(AppleSignIn.displayName(given: "Ada", family: nil), "Ada")
        XCTAssertNil(AppleSignIn.displayName(given: " ", family: ""))
        XCTAssertNil(AppleSignIn.displayName(given: nil, family: nil))
    }

    func testSignInMethodsReadAppleAndAnOlderServerHasNone() throws {
        let decode = { (json: String) in try JSONDecoder().decode(SignInMethods.self, from: Data(json.utf8)) }
        let now = try decode(#"{"password":true,"google":true,"googleSignup":false,"apple":true,"appleSignup":true}"#)
        XCTAssertTrue(now.apple)
        XCTAssertTrue(now.appleSignup)
        let older = try decode(#"{"password":true,"google":true,"googleSignup":true}"#)
        XCTAssertFalse(older.apple)
        XCTAssertFalse(older.appleSignup)
        XCTAssertFalse(SignInMethods.passwordOnly.apple)
    }

    func testTheRequestCarriesWhatTheServerReads() throws {
        let body = try JSONEncoder().encode(AppleSignInRequest(identityToken: "t", nonce: "n", authorizationCode: "c", name: "Ada"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(object, ["identityToken": "t", "nonce": "n", "authorizationCode": "c", "name": "Ada"])
    }

    func testAnAppleFailureNeverSaysThePasswordIsWrong() {
        for status in [400, 401, 403, 404] {
            XCTAssertEqual(LoginFailure.appleMessage(for: APIError.http(status: status, body: "nope")), LoginFailure.appleFailed)
        }
        XCTAssertEqual(LoginFailure.appleMessage(for: APIError.unauthorized), LoginFailure.appleFailed)
        let notFound = APIError.http(status: 403, body: #"{"code":"APPLE_ACCOUNT_NOT_FOUND","message":"x"}"#)
        XCTAssertEqual(LoginFailure.appleMessage(for: notFound), LoginFailure.refusals["APPLE_ACCOUNT_NOT_FOUND"])
        XCTAssertEqual(LoginFailure.appleMessage(for: URLError(.notConnectedToInternet)), LoginFailure.unreachable)
    }

    func testDeletingSaysWhatHappensAndWhen() {
        XCTAssertTrue(SettingsCopy.deleteAccountMessage.contains("30 days"))
        XCTAssertTrue(SettingsCopy.deleteAccountMessage.contains("can't be undone"))
        let closed = try? JSONDecoder().decode(AccountClosed.self, from: Data(#"{"closed":true,"purgeBy":"2026-12-31T00:00:00.000Z"}"#.utf8))
        XCTAssertEqual(closed, AccountClosed(closed: true, purgeBy: "2026-12-31T00:00:00.000Z"))
    }
}
