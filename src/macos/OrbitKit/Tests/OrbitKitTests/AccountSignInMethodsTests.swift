import Foundation
import XCTest
@testable import OrbitKit

/// `GET /users/me` answers the account's own sign-in methods (apiserver `users.controller.ts` `asMe`,
/// `sign-in-methods.ts` `signInMethodsOf`): whether it has a password, and the Google account linked to it.
/// The Mac's Profile › Sign-in methods card reads them, as the web's `SignInMethodsCard` does.
final class AccountSignInMethodsTests: XCTestCase {
    /// `GET /users/me` as the server answers it, with `signInMethods` in place of `<methods>`.
    private func me(_ methods: String?) throws -> User {
        let field = methods.map { #","signInMethods":\#($0)"# } ?? ""
        let json = #"""
        {"id":"2p7QMFOwEGtL5oaTxZHihm","email":"alex@example.com","name":"Alex Morgan","role":"USER",
         "createdAt":"2026-12-02T08:19:00.000Z","preferences":{},"avatarUpdatedAt":null\#(field),
         "translationAvailable":false,"translationUnavailableUntil":null,"promptOptimizerAvailable":false,
         "sandboxesAvailable":false,"changedBy":{}}
        """#
        return try JSONDecoder().decode(User.self, from: Data(json.utf8))
    }

    func testAPasswordAccountWithNoGoogle() throws {
        let user = try me(#"{"password":true,"google":null}"#)
        XCTAssertEqual(user.signInMethods, AccountSignInMethods(password: true, google: nil))
    }

    func testAnAccountLinkedToGoogle() throws {
        let user = try me(#"{"password":true,"google":{"email":"alex@gmail.com"}}"#)
        XCTAssertEqual(user.signInMethods?.password, true)
        XCTAssertEqual(user.signInMethods?.google?.email, "alex@gmail.com")
    }

    func testAGoogleOnlyAccountHasNoPassword() throws {
        let user = try me(#"{"password":false,"google":{"email":"alex@gmail.com"}}"#)
        XCTAssertEqual(user.signInMethods, AccountSignInMethods(password: false, google: .init(email: "alex@gmail.com")))
    }

    /// A server from before Google sign-in, and login's user payload, say nothing: nil, and the rest still decodes.
    func testAnOlderServerSaysNothing() throws {
        let user = try me(nil)
        XCTAssertNil(user.signInMethods)
        XCTAssertEqual(user.email, "alex@example.com")
    }

    /// The field is additive: the login payload's short user still decodes, and the memberwise init still builds a
    /// `User` without naming it.
    func testTheLoginUserAndTheMemberwiseInitAreUnchanged() throws {
        let login = try JSONDecoder().decode(User.self, from: Data(#"{"id":"u1","email":"a@b.c","name":null}"#.utf8))
        XCTAssertNil(login.signInMethods)
        let built = User(id: "u1", email: "a@b.c", name: nil, role: nil, createdAt: nil, preferences: nil,
                         avatarUpdatedAt: nil, translationAvailable: nil, translationUnavailableUntil: nil,
                         promptOptimizerAvailable: nil)
        XCTAssertNil(built.signInMethods)
    }
}
