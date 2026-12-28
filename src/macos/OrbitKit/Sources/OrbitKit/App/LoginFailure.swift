import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// What the sign-in page says when `auth/login` fails, by why it failed: the server turned the
/// credentials down, the server couldn't be reached, or the server broke. A single catch-all once
/// told a user with a stray space in their email to check the instance URL and their network.
public enum LoginFailure {
    private static let en = OrbitL10n(.en)

    public static var rejected: String { en.t(OrbitL10n.Auth.errorInvalidCredentials) }
    /// The password login's budget of wrong passwords, for the address or for the account: its 429, which has no code.
    public static var tooManyAttempts: String { en.t(OrbitL10n.Auth.errorTooManyAttempts) }
    public static var unreachable: String { en.t(OrbitL10n.Auth.errorNetwork) }
    public static var serverError: String { en.t(OrbitL10n.Auth.errorServer) }
    public static var tokenNotStored: String { en.t(OrbitL10n.Auth.errorTokenNotStored) }
    public static var unexpected: String { en.t(OrbitL10n.Auth.errorUnexpected) }

    /// A Google sign-in that failed for a reason with no sentence of its own: an unknown code.
    public static var googleFailed: String { en.t(OrbitL10n.Auth.errorGoogleFailed) }
    /// The person closed the sheet, or turned Google down on its page (GOOGLE_CANCELLED).
    public static var googleCancelled: String { en.t(OrbitL10n.Auth.errorGoogleCancelled) }
    /// The sheet couldn't be shown.
    public static var googleUnavailable: String { en.t(OrbitL10n.Auth.errorGoogleUnavailable) }
    /// The answer that came back was to another sign-in: its ticket wasn't used.
    public static var googleStateMismatch: String { en.t(OrbitL10n.Auth.errorGoogleStateMismatch) }
    /// The per-address budget: the exchange's 429, which has no code, and /start's GOOGLE_RATE_LIMITED.
    public static var googleTooMany: String { en.t(OrbitL10n.Auth.errorGoogleRateLimited) }

    /// A Sign in with Apple that failed for a reason with no sentence of its own.
    public static var appleFailed: String { en.t(OrbitL10n.Auth.errorAppleFailed) }

    /// Catalog key for each refusal code the server names (docs/google-sign-in-design.md §4.1–4.3, §5.2, §5.5).
    public static let refusalKeys: [String: String] = [
        "ACCOUNT_DISABLED": OrbitL10n.Auth.errorAccountDisabled,
        "GOOGLE_NOT_CONFIGURED": OrbitL10n.Auth.errorGoogleNotConfigured,
        "GOOGLE_RATE_LIMITED": OrbitL10n.Auth.errorGoogleRateLimited,
        "GOOGLE_SIGN_IN_BUSY": OrbitL10n.Auth.errorGoogleSignInBusy,
        "GOOGLE_BAD_REQUEST": OrbitL10n.Auth.errorGoogleBadRequest,
        "GOOGLE_FLOW_EXPIRED": OrbitL10n.Auth.errorGoogleFlowExpired,
        "GOOGLE_CANCELLED": OrbitL10n.Auth.errorGoogleCancelled,
        "GOOGLE_EXCHANGE_FAILED": OrbitL10n.Auth.errorGoogleExchangeFailed,
        "GOOGLE_EMAIL_UNVERIFIED": OrbitL10n.Auth.errorGoogleEmailUnverified,
        "GOOGLE_FLOW_MISMATCH": OrbitL10n.Auth.errorGoogleFlowMismatch,
        "SETUP_REQUIRED": OrbitL10n.Auth.errorSetupRequired,
        "GOOGLE_EMAIL_AMBIGUOUS": OrbitL10n.Auth.errorGoogleEmailAmbiguous,
        "GOOGLE_ACCOUNT_MISMATCH": OrbitL10n.Auth.errorGoogleAccountMismatch,
        "GOOGLE_EMAIL_NOT_AUTHORITATIVE": OrbitL10n.Auth.errorGoogleEmailNotAuthoritative,
        "APPLE_NOT_CONFIGURED": OrbitL10n.Auth.errorAppleNotConfigured,
        "APPLE_SIGN_IN_FAILED": OrbitL10n.Auth.errorAppleSignInFailed,
        "APPLE_EMAIL_MISSING": OrbitL10n.Auth.errorAppleEmailMissing,
        "APPLE_EMAIL_AMBIGUOUS": OrbitL10n.Auth.errorAppleEmailAmbiguous,
        "APPLE_ACCOUNT_MISMATCH": OrbitL10n.Auth.errorAppleAccountMismatch,
        "APPLE_EMAIL_NOT_AUTHORITATIVE": OrbitL10n.Auth.errorAppleEmailNotAuthoritative,
        "APPLE_ACCOUNT_NOT_FOUND": OrbitL10n.Auth.errorAppleAccountNotFound,
        "GOOGLE_ACCOUNT_NOT_FOUND": OrbitL10n.Auth.errorGoogleAccountNotFound,
    ]

    /// English refusals map (derived from `refusalKeys`).
    public static var refusals: [String: String] {
        refusalKeys.mapValues { en.t($0) }
    }

    public static func message(for error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let refusal = refusal(error, l10n: l10n) { return refusal }
        if error is URLError { return l10n.t(OrbitL10n.Auth.errorNetwork) }
        if error is TokenNotStoredError { return l10n.t(OrbitL10n.Auth.errorTokenNotStored) }
        switch error as? APIError {
        case .unauthorized?:
            return l10n.t(OrbitL10n.Auth.errorInvalidCredentials)
        // 400 is the server refusing the form itself (e.g. an email it can't read as one).
        case .http(let status, _)? where [400, 401, 403, 422].contains(status):
            return l10n.t(OrbitL10n.Auth.errorInvalidCredentials)
        case .http(429, _)?:
            return l10n.t(OrbitL10n.Auth.errorTooManyAttempts)
        case .http(let status, _)? where (500..<600).contains(status):
            return l10n.t(OrbitL10n.Auth.errorServer)
        default:
            return l10n.t(OrbitL10n.Auth.errorUnexpected)
        }
    }

    /// What the page says when Continue with Google fails. Never that the password is wrong: none
    /// was asked for.
    public static func googleMessage(for error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let error = error as? GoogleSignInError {
            switch error {
            case .refused(let code): return refusalKeys[code].map { l10n.t($0) } ?? l10n.t(OrbitL10n.Auth.errorGoogleFailed)
            case .cancelled: return l10n.t(OrbitL10n.Auth.errorGoogleCancelled)
            case .unavailable: return l10n.t(OrbitL10n.Auth.errorGoogleUnavailable)
            case .stateMismatch: return l10n.t(OrbitL10n.Auth.errorGoogleStateMismatch)
            case .malformedCallback: return l10n.t(OrbitL10n.Auth.errorUnexpected)
            }
        }
        if let refusal = refusal(error, l10n: l10n) { return refusal }
        switch error as? APIError {
        case .http(429, _)?:
            return l10n.t(OrbitL10n.Auth.errorGoogleRateLimited)
        case .http(let status, _)? where status < 500:
            return l10n.t(OrbitL10n.Auth.errorGoogleFailed)
        case .unauthorized?:
            return l10n.t(OrbitL10n.Auth.errorGoogleFailed)
        default:
            return message(for: error, l10n: l10n)
        }
    }

    /// What the page says when Sign in with Apple fails. Never that the password is wrong.
    public static func appleMessage(for error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let refusal = refusal(error, l10n: l10n) { return refusal }
        switch error as? APIError {
        case .http(429, _)?:
            return l10n.t(OrbitL10n.Auth.errorAppleRateLimited)
        case .http(let status, _)? where status < 500:
            return l10n.t(OrbitL10n.Auth.errorAppleFailed)
        case .unauthorized?:
            return l10n.t(OrbitL10n.Auth.errorAppleFailed)
        default:
            return message(for: error, l10n: l10n)
        }
    }

    /// The email as it is sent: surrounding whitespace dropped, everything between left alone.
    public static func submittedEmail(_ raw: String) -> String {
        raw.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func refusal(_ error: Error, l10n: OrbitL10n) -> String? {
        APIClient.refusalCode(error).flatMap { refusalKeys[$0] }.map { l10n.t($0) }
    }
}
