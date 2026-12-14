import Foundation
import Combine
import Sparkle
import OrbitKit

/// Owns Sparkle's updater. Exposes whether a manual "Check for Updates…" is possible right now. Stable releases
/// carry no channel (everyone gets them); beta releases are tagged `<sparkle:channel>beta</sparkle:channel>` in the
/// appcast and reach only a Mac whose account has Beta updates on (`BetaUpdatesChannel`, D2).
///
/// Like `NotificationManager`, Sparkle needs a real .app bundle — under `swift run` the binary is
/// unbundled (no bundle identifier, no SUFeedURL/SUPublicEDKey), so the updater is only started
/// when bundled. Dev runs just leave "Check for Updates…" disabled.
final class UpdaterModel: ObservableObject {
    private let controller: SPUStandardUpdaterController
    private let channelDelegate: ChannelDelegate

    @Published private(set) var canCheckForUpdates = false

    init() {
        let delegate = ChannelDelegate(channel: BetaUpdatesChannel(defaults: .standard))
        channelDelegate = delegate

        // Only start the updater when a feed is configured — release builds inject SUFeedURL;
        // dev `swift run` / unsigned local .apps have none, so the updater stays idle and the
        // menu item disabled rather than erroring on a missing feed.
        let hasFeed = Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil
        controller = SPUStandardUpdaterController(
            startingUpdater: hasFeed,
            updaterDelegate: delegate,
            userDriverDelegate: nil
        )
        controller.updater.publisher(for: \.canCheckForUpdates)
            .assign(to: &$canCheckForUpdates)
    }

    /// The signed-in account was read (`GET /users/me`, or any answer that carries it): its Beta updates decides
    /// the channel from now on, and on a later signed-out launch.
    func accountRead(_ user: User) {
        channelDelegate.channel.accountRead(user)
    }

    func checkForUpdates() {
        controller.updater.checkForUpdates()
    }
}

/// Which Sparkle channels this Mac takes (docs/runner-beta-updates-design.md, D2): `beta` only while the signed-in
/// account has Beta updates on (`UserPreferences.acceptBetaUpdates`). The Mac keeps the value it last read, so signed
/// out, or before the first read of the account, it uses that; never read, it is off. The old Mac-only switch's
/// `ReceiveBetaUpdates` default is not read: the account decides.
struct BetaUpdatesChannel {
    /// Where the last value read from the account is kept.
    static let storedKey = "AccountAcceptsBetaUpdates"

    let defaults: UserDefaults

    /// Whether Sparkle may offer `beta` items: the account's Beta updates as last read; off when never read.
    var allowsBeta: Bool { defaults.object(forKey: Self.storedKey) as? Bool ?? false }

    /// The channels Sparkle is told it may take, besides the default (stable) one.
    var allowedChannels: Set<String> { allowsBeta ? ["beta"] : [] }

    /// Keep what the account says. An answer that carries no preferences says nothing about it, so the last value stays.
    func accountRead(_ user: User) {
        guard let preferences = user.preferences else { return }
        defaults.set(preferences.betaUpdatesOn, forKey: Self.storedKey)
    }
}

/// Sparkle delegate that opts the Mac into the `beta` channel while the account has Beta updates on. Sparkle asks on
/// every check, so a change to the account takes effect at the next one.
private final class ChannelDelegate: NSObject, SPUUpdaterDelegate {
    let channel: BetaUpdatesChannel

    init(channel: BetaUpdatesChannel) { self.channel = channel }

    func allowedChannels(for updater: SPUUpdater) -> Set<String> {
        channel.allowedChannels
    }
}
