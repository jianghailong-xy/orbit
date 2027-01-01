import Foundation
import UserNotifications
import OrbitKit

/// Thin macOS shell over `UserNotifications`. The *what/whether/text* of every notification and
/// the interpretation of a tapped action are decided by OrbitKit's `Notifications` (unit-tested);
/// this only does delivery: auth, category registration, posting, and forwarding responses.
@MainActor
final class NotificationManager: NSObject, UNUserNotificationCenterDelegate {
    /// Fired (on the main actor) when the user acts on a notification.
    var onIntent: ((AppIntent, _ accountID: String?) -> Void)?

    /// The session whose console is on screen, kept current by `AppModel.syncConsoleFocus`. The
    /// notification *logic* already skips this session (`SessionDelta.diff`'s `focusedSessionID`) —
    /// but the server's APNs approval push can't know what you are looking at, so on iOS an approval
    /// for the open session arrived as a full-width banner and a sound over the very screen already
    /// showing its card. `willPresent` consults this to keep those quiet.
    var focusedSessionID: String?

    // UNUserNotificationCenter requires a real .app bundle (a bundle identifier AND an .app
    // bundle). Under `swift run` the bundle identifier is nil; under `swift test` the host
    // `xctest` binary has `com.apple.dt.xctest.tool` yet is not an `.app`, so touching
    // `.current()` still throws `bundleProxyForCurrentProcess is nil`. Gate on both on macOS.
    private var available: Bool {
        #if os(macOS)
        Bundle.main.bundleIdentifier != nil && Bundle.main.bundleURL.pathExtension == "app"
        #else
        Bundle.main.bundleIdentifier != nil
        #endif
    }
    private var center: UNUserNotificationCenter? { available ? .current() : nil }

    private var l10n = OrbitL10n(.en)

    func configure(l10n: OrbitL10n = OrbitL10n(.en)) {
        guard let center else { return }
        center.delegate = self
        updateLocale(l10n)
        center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    func updateLocale(_ l10n: OrbitL10n) {
        self.l10n = l10n
        guard let center else { return }
        let allow = UNNotificationAction(identifier: Notifications.actionAllow, title: l10n.t(OrbitL10n.Notifications.allow),
                                         options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: Notifications.actionDeny, title: l10n.t(OrbitL10n.Notifications.deny),
                                        options: [.destructive])
        let reply = UNTextInputNotificationAction(identifier: Notifications.actionReply, title: l10n.t(OrbitL10n.Notifications.reply),
                                                  options: [], textInputButtonTitle: l10n.t(OrbitL10n.Notifications.send),
                                                  textInputPlaceholder: l10n.t(OrbitL10n.Notifications.message))
        let approval = UNNotificationCategory(identifier: Notifications.approvalCategory,
                                              actions: [allow, deny, reply], intentIdentifiers: [], options: [])
        let session = UNNotificationCategory(identifier: Notifications.sessionCategory,
                                             actions: [reply], intentIdentifiers: [], options: [])
        // An owner request's alert, one category per kind: its first action opens the card on its input
        // (foreground, so the app comes up on it), Later puts it off without opening anything. Neither
        // answers the request, and a secret has no reply path outside its card (secrets design §7.2).
        let later = UNNotificationAction(identifier: Notifications.actionOwnerRequestLater,
                                         title: l10n.t(OrbitL10n.Notifications.later), options: [])
        let ownerRequests = OwnerRequestKind.allCases.map { kind in
            UNNotificationCategory(
                identifier: Notifications.ownerRequestCategory(kind),
                actions: [UNNotificationAction(identifier: Notifications.actionOwnerRequestOpen,
                                               title: Notifications.ownerRequestActionTitle(kind, l10n: l10n),
                                               options: [.foreground, .authenticationRequired]),
                          later],
                intentIdentifiers: [], options: [])
        }
        center.setNotificationCategories(Set([approval, session] + ownerRequests))
    }

    func post(_ content: NotificationContent) {
        guard let center else { return }
        let c = UNMutableNotificationContent()
        c.title = content.title
        if let subtitle = content.subtitle { c.subtitle = subtitle }
        c.body = content.body
        c.categoryIdentifier = content.categoryIdentifier
        c.threadIdentifier = content.threadIdentifier
        c.userInfo = content.userInfo
        c.sound = .default
        // Stable identifier → re-posting the same kind for a session replaces, never stacks.
        center.add(UNNotificationRequest(identifier: content.identifier, content: c, trigger: nil))
    }

    /// The same as `post`, shown `seconds` from now: a reminder the owner asked for.
    func schedule(_ content: NotificationContent, after seconds: TimeInterval) {
        guard let center else { return }
        let c = UNMutableNotificationContent()
        c.title = content.title
        if let subtitle = content.subtitle { c.subtitle = subtitle }
        c.body = content.body
        c.categoryIdentifier = content.categoryIdentifier
        c.threadIdentifier = content.threadIdentifier
        c.userInfo = content.userInfo
        c.sound = .default
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, seconds), repeats: false)
        center.add(UNNotificationRequest(identifier: content.identifier, content: c, trigger: trigger))
    }

    func clear(identifier: String) {
        center?.removeDeliveredNotifications(withIdentifiers: [identifier])
    }

    #if os(iOS)
    /// Whether this device shows Orbit's alerts at all — the switch in the system's Settings, which
    /// no account preference can override. Nil when there is no center to ask (an unbundled build) or
    /// the question hasn't been put to the person yet.
    func alertsAllowed() async -> Bool? {
        guard let center else { return nil }
        switch await center.notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: return true
        case .denied: return false
        case .notDetermined: return nil
        @unknown default: return nil
        }
    }

    /// Put the question to the person if it has never been asked; answers what they chose. Once
    /// refused, only the system's Settings can change it — the caller sends them there.
    func askForAlerts() async -> Bool {
        guard let center else { return false }
        return (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }
    #endif

    /// Remove delivered *approval* banners chosen by `selecting`, so an approval handled on another
    /// device — including one in a hidden team session identified by `approvalID` — leaves Notification
    /// Center. The silent badge-sync push passes `Notifications.approvalIdentifiersToClear`; the
    /// foreground reconcile passes `Notifications.staleApprovalIdentifiers`.
    /// `nonisolated` so the background push delegate can call it directly. See
    /// docs/cross-platform-badge-sync.md.
    nonisolated static func removeDeliveredApprovals(
        selecting: @escaping @Sendable ([Notifications.DeliveredNotification]) -> [String]
    ) {
        guard Bundle.main.bundleIdentifier != nil else { return }
        UNUserNotificationCenter.current().getDeliveredNotifications { notes in
            let delivered = notes.map { note in
                let content = note.request.content
                let strings = Dictionary(uniqueKeysWithValues: content.userInfo.compactMap { key, value -> (String, String)? in
                    guard let k = key as? String, let v = value as? String else { return nil }
                    return (k, v)
                })
                return Notifications.DeliveredNotification(
                    identifier: note.request.identifier,
                    categoryIdentifier: content.categoryIdentifier,
                    threadIdentifier: content.threadIdentifier,
                    userInfo: strings)
            }
            let ids = selecting(delivered)
            if !ids.isEmpty {
                UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids)
            }
        }
    }

    // MARK: UNUserNotificationCenterDelegate

    /// Runs `work` on the main actor without hopping off the main thread when already on it.
    ///
    /// `UNUserNotificationCenterDelegate` is an Objective-C protocol with no `@MainActor`
    /// annotation. Implementing its `async` Swift witnesses as `nonisolated` lets Swift's
    /// concurrency bridge resume on the global cooperative pool and invoke UIKit's completion block
    /// off the main thread — tripping `-[UIApplication _performBlockAfterCATransactionCommitSynchronizes:]`'s
    /// main-thread assertion during a notification-driven scene transition. Using the completion-handler
    /// methods and routing through this helper guarantees both the work and UIKit's completion handler
    /// always run on the main thread.
    nonisolated static func runOnMain(_ work: @escaping @MainActor () -> Void) {
        if Thread.isMainThread {
            MainActor.assumeIsolated(work)
        } else {
            DispatchQueue.main.async {
                MainActor.assumeIsolated(work)
            }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let userInfo = response.notification.request.content.userInfo
        let strings = Dictionary(uniqueKeysWithValues: userInfo.compactMap { key, value -> (String, String)? in
            guard let k = key as? String, let v = value as? String else { return nil }
            return (k, v)
        })
        let text = (response as? UNTextInputNotificationResponse)?.userText
        let actionID = response.actionIdentifier
        let body = response.notification.request.content.body
        Self.runOnMain {
            // Later: the same alert comes back in an hour, on this device, where its actions still work.
            if actionID == Notifications.actionOwnerRequestLater,
               let request = strings[Notifications.keyOwnerRequest], let session = strings[Notifications.keySession],
               let kind = strings["ownerRequestKind"].flatMap(OwnerRequestKind.init(rawValue:)) {
                let reminder = Notifications.ownerRequestReminder(
                    requestID: request, kind: kind, title: body,
                    sessionID: session, l10n: self.l10n)
                self.schedule(reminder, after: OwnerRequests.laterSeconds)
            }
            if let intent = Notifications.intent(actionId: actionID,
                                                 userInfo: strings, responseText: text) {
                self.onIntent?(intent, strings[Notifications.keyAccount])
            }
            completionHandler()
        }
    }

    /// What an alert does while Orbit is the app you're looking at.
    ///
    /// **iOS: never a banner.** A pushed approval landing over the app drew a full-width system
    /// banner in the very strip the in-app toast occupies — two differently shaped cards competing
    /// for one place on screen, and, since the toast learned to be flicked away, giving the same
    /// upward swipe opposite meanings (a banner tucks itself into Notification Center; a toast is
    /// gone for good). So the foreground speaks one language. The alert is still *delivered* —
    /// `.list` keeps it in Notification Center and the badge still counts it — and an approval,
    /// the one kind that's blocking somebody, is noticed by the app's own needs-you toast, read from
    /// the needs-you rows the same snapshot brings (`AppModel.noticeNewlyWaiting`). A settled run gets no card: in the foreground that outcome is
    /// already on screen in the list, the row's status and the transcript itself.
    ///
    /// **macOS keeps the banner.** Its notifications land in a screen corner rather than over the
    /// window, so nothing competes there, and the app can be frontmost with every window closed
    /// (the menu-bar tray) — where an in-app card would have nowhere to appear at all.
    ///
    /// Either way the session already filling the screen is left alone: its console shows the
    /// approval card itself, so restating it is noise on top of the thing it announces.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let content = notification.request.content
        let session = content.userInfo[Notifications.keySession] as? String
        let strings = Dictionary(uniqueKeysWithValues: content.userInfo.compactMap { key, value -> (String, String)? in
            guard let k = key as? String, let v = value as? String else { return nil }
            return (k, v)
        })
        let delivered = Notifications.DeliveredNotification(
            identifier: notification.request.identifier,
            categoryIdentifier: content.categoryIdentifier,
            threadIdentifier: content.threadIdentifier,
            userInfo: strings)
        Self.runOnMain {
            let focused = self.focusedSessionID
            // The push spells its session as the stored UUID, the console on screen as the lists' public
            // id (`AppModel.route(to:)`), so the two are compared as ids rather than as strings.
            #if os(iOS)
            if Notifications.shouldSoundInForeground(delivered, focusedSessionID: focused) {
                // The sound stays, alone of the banner's parts: it's the one that still reaches you
                // with the app open on a desk you aren't looking at, and being audio it can't collide
                // with anything on screen. Nothing else is loud enough to warrant it — a settled run
                // is not blocking anybody.
                completionHandler([.list, .sound])
                return
            }
            completionHandler([.list])
            #else
            if let session, PublicID.storageKey(session) == focused.map(PublicID.storageKey) {
                completionHandler([.list])
                return
            }
            completionHandler([.banner, .sound, .list])
            #endif
        }
    }
}
