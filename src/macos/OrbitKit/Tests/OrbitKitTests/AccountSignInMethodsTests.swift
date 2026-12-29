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

    /// The Mac's Profile draws the web's `SignInMethodsCard` from this field (macOS only, in a macOS-only file): the
    /// same title, rows, labels and badge words, and Change on the Password row opens Change password. For an account
    /// whose only way in is Google the two sentences differ: the web has a Set password button, the Mac has none.
    func testTheMacProfileDrawsTheWebsCardFromIt() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { root.deleteLastPathComponent() }  // src/macos
        let mac = try String(contentsOf: root.appendingPathComponent(
            "OrbitApp/Sources/OrbitApp/Views/SettingsMacCorePages.swift"), encoding: .utf8)
        let web = try String(contentsOf: root.appendingPathComponent(
            "../web/src/components/SignInMethodsCard.tsx").standardizedFileURL, encoding: .utf8)
        XCTAssertTrue(mac.hasPrefix("#if os(macOS)"))
        XCTAssertTrue(mac.contains("SettingsMacSection(title: l10n.t(OrbitL10n.Settings.signInMethods))"))
        XCTAssertFalse(mac.contains("SettingsMacSection(title: \"Security\")"))
        XCTAssertTrue(mac.contains("model.user?.signInMethods ?? AccountSignInMethods(password: true, google: nil)"))
        XCTAssertTrue(mac.contains("Button { changingPassword = true } label: { Text(l10n.t(OrbitL10n.Settings.changeAction))"))
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        for (webKey, swiftKey) in [
            ("settings.signInMethods", OrbitL10n.Settings.signInMethods),
            ("settings.passwordSetDetail", OrbitL10n.Settings.passwordSetDetail),
            ("settings.passwordNotSetDetail", OrbitL10n.Settings.passwordNotSetDetail),
            ("settings.notConnected", OrbitL10n.Settings.notConnected),
            ("settings.googleOff", OrbitL10n.Settings.googleOff),
            ("settings.statusSet", OrbitL10n.Settings.statusSet),
            ("settings.statusNotSet", OrbitL10n.Settings.statusNotSet),
            ("settings.changeAction", OrbitL10n.Settings.changeAction),
        ] {
            XCTAssertTrue(web.contains("'\(webKey)'"), "the web no longer uses \(webKey)")
            XCTAssertTrue(mac.contains("OrbitL10n.Settings.\(webKey.split(separator: ".").last!)"), "the Mac does not use \(webKey)")
            XCTAssertFalse(en.t(swiftKey).isEmpty)
            XCTAssertFalse(zh.t(swiftKey).isEmpty)
        }
        XCTAssertTrue(web.contains("'settings.googleOnlyWayInSetPassword'"), "the web no longer uses settings.googleOnlyWayInSetPassword")
        XCTAssertTrue(mac.contains("OrbitL10n.Settings.googleOnlyWayIn)"), "the Mac does not use settings.googleOnlyWayIn")
        for swiftKey in [OrbitL10n.Settings.googleOnlyWayIn, OrbitL10n.Settings.googleOnlyWayInSetPassword] {
            XCTAssertFalse(en.t(swiftKey).isEmpty)
            XCTAssertFalse(zh.t(swiftKey).isEmpty)
        }
    }
}
