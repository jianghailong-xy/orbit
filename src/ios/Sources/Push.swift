#if os(iOS)
import UIKit
import OrbitKit

/// Bridges UIKit's remote-notification registration (an app-delegate callback) to the sign-in-scoped
/// reporter that POSTs the APNs token to the server. The delegate is created by SwiftUI before the
/// app model exists and the token can arrive before sign-in, so the token is buffered here and
/// flushed once `AppModel.enablePush()` installs the reporter.
@MainActor
final class PushRegistrar {
    static let shared = PushRegistrar()
    private init() {}

    private var pendingToken: Data?
    private var report: ((Data) async -> Void)?
    private var work: Task<Void, Never>?
    private var generation = 0

    /// The token as the server stores it: lowercase hex.
    nonisolated static func hex(_ token: Data) -> String { token.map { String(format: "%02x", $0) }.joined() }

    /// The token APNs last gave this launch, if it has given one.
    var tokenHex: String? { pendingToken.map(Self.hex) }

    /// The APNs environment this build's `aps-environment` entitlement targets. Distribution
    /// (Release/TestFlight) builds are `production`; a debug build would be `sandbox`.
    static var environment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    /// Ask iOS for the device's APNs token (arrives via `PushDelegate`). Authorization for *alerts*
    /// is requested separately by `NotificationManager.configure()`; the token itself is granted
    /// regardless, so this just kicks off registration.
    func start() {
        UIApplication.shared.registerForRemoteNotifications()
    }

    /// Install the reporter (once signed in) and flush any token that arrived before sign-in.
    func setReporter(_ reporter: @escaping (Data) async -> Void) {
        generation += 1
        report = reporter
        if let pendingToken { enqueue(pendingToken, reporter) }
    }

    /// Called by the app delegate when APNs returns the token.
    func deliver(_ token: Data) {
        pendingToken = token
        if let report { enqueue(token, report) }
    }

    func updateLocale(_ update: @escaping (Data) async -> Void) {
        if let pendingToken, report != nil { enqueue(pendingToken, update) }
    }

    func stopReporting() {
        generation += 1
        report = nil
    }

    // Registration and locale-only patches share one ordered lane, including during an APNs
    // token callback. An older completion cannot overwrite the language of a later choice.
    private func enqueue(_ token: Data, _ operation: @escaping (Data) async -> Void) {
        let previous = work
        let current = generation
        work = Task {
            await previous?.value
            guard current == generation else { return }
            await operation(token)
        }
    }
}

/// Minimal app delegate: the only reliable way to receive the APNs device token in a SwiftUI app.
/// Notification *taps* still route through `NotificationManager` (the UNUserNotificationCenter
/// delegate), so this only forwards the token.
final class PushDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in PushRegistrar.shared.deliver(deviceToken) }
    }

    func application(_ application: UIApplication,
                     didFailToRegisterForRemoteNotificationsWithError error: Error) {
        // No token this launch (e.g. no network / not provisioned). Registration retries next launch.
    }

    /// Silent badge-sync push (content-available): iOS already applied `aps.badge` on delivery. If
    /// it named sessions whose approval was handled elsewhere, drop their now-stale delivered
    /// banners too so Notification Center matches the badge. See docs/cross-platform-badge-sync.md.
    func application(_ application: UIApplication,
                     didReceiveRemoteNotification userInfo: [AnyHashable: Any],
                     fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        guard let ids = userInfo["clearSessions"] as? [String], !ids.isEmpty else {
            completionHandler(.noData)
            return
        }
        NotificationManager.removeDeliveredApprovals { notes in
            Notifications.approvalIdentifiersToClear(delivered: notes, clearIDs: ids)
        }
        completionHandler(.newData)
    }
}

extension AppModel {
    /// Register this device for "needs your reply" pushes. Call once the user is signed in: builds an
    /// API client from the current instance and reports the APNs token (hex) the delegate captures.
    /// Reads `baseURL`/`tokenStore` (both module-visible) so it doesn't need `AppModel`'s private api.
    func enablePush() {
        guard let baseURL else { return }
        // The device is the person's, whichever account it shows: its pushes are of every account they are in.
        let api = APIClient(baseURL: baseURL, tokenStore: tokenStore, account: nil)
        let bundleId = Bundle.main.bundleIdentifier ?? "io.orbitd.app"
        PushRegistrar.shared.setReporter { [weak self] tokenData in
            guard let self, self.signedIn, self.baseURL == baseURL else { return }
            let hex = PushRegistrar.hex(tokenData)
            try? await api.registerDeviceToken(
                DeviceTokenRequest(token: hex, environment: PushRegistrar.environment, bundleId: bundleId, locale: self.resolvedUiLanguage))
        }
        PushRegistrar.shared.start()
    }

    func updatePushLocale() {
        guard let baseURL else { return }
        let api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
        PushRegistrar.shared.updateLocale { [weak self] token in
            guard let self, self.signedIn, self.baseURL == baseURL else { return }
            try? await api.updateDeviceLocale(token: PushRegistrar.hex(token), locale: self.resolvedUiLanguage)
        }
    }

    /// Take this device off the account's pushes. Call from `logout` before it clears the tokens: iOS
    /// draws an alert push itself, so a signed-out app can't hold one back — only dropping the
    /// server's registration stops them. The access token is read now; the request goes out after.
    func disablePush() {
        PushRegistrar.shared.stopReporting()
        guard let baseURL, let accessToken = tokenStore.token(for: baseURL),
              let token = PushRegistrar.shared.tokenHex else { return }
        let api = APIClient(baseURL: baseURL, tokenStore: tokenStore, account: nil)
        Task { await api.unregisterDeviceToken(token: token, accessToken: accessToken) }
    }
}
#endif
