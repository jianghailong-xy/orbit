import Foundation

/// Sign in with Apple from the iOS app. The app asks Apple itself (`ASAuthorizationAppleIDProvider`)
/// with the sha256 of a nonce only it holds, then sends the server the identity token Apple signed,
/// that raw nonce and the one-time authorization code (`POST /auth/apple`). The server checks that
/// the token's nonce is the hash of the one sent, so a token taken from another sign-in is not reused.
public enum AppleSignIn {
    /// A fresh raw nonce: 256 random bits, base64url.
    public static func rawNonce() -> String { GoogleSignIn.randomToken() }

    /// What the request to Apple carries as its `nonce`: the hex sha256 of the raw nonce.
    public static func nonceHash(_ rawNonce: String) -> String {
        RunnerDownload.sha256Hex(Data(rawNonce.utf8))
    }

    /// The name Apple gives only at an Apple ID's first sign-in to the app, as one line; nil when empty.
    public static func displayName(given: String?, family: String?) -> String? {
        let name = [given, family]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        return name.isEmpty ? nil : name
    }
}
