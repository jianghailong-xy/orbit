import Foundation

/// A pause is independent of authentication, quota and a contributor's enabled switch.
public enum AccountPause {
    public static func isPaused(_ until: String?, now: Date = Date()) -> Bool {
        guard let until, let date = RelativeTime.parse(until) else { return false }
        return date > now
    }

    /// What the pause sheet offers, on every client: until the account's quota resets, a preset, or a
    /// time of the reader's own.
    public enum Choice: Hashable, Sendable {
        case reset
        case preset(minutes: Int)
        case custom
    }

    public static func presets(_ l10n: OrbitL10n = OrbitL10n(.en)) -> [(minutes: Int, title: String)] {
        [
            (60, l10n.t(OrbitL10n.Projects.runnerPausePreset1h)),
            (8 * 60, l10n.t(OrbitL10n.Projects.runnerPausePreset8h)),
            (24 * 60, l10n.t(OrbitL10n.Projects.runnerPausePreset1d)),
            (3 * 24 * 60, l10n.t(OrbitL10n.Projects.runnerPausePreset3d)),
        ]
    }

    public static let presets: [(minutes: Int, title: String)] = presets()

    /// The longest pause the server takes: 7 days.
    public static let maxMinutes = 7 * 24 * 60

    /// When an account's quota resets, and the window that does.
    public struct Reset: Equatable, Sendable {
        public let label: String
        public let at: Date
    }

    /// The reset a pause can wait for: the weekly window's, else any other's, that a pause can reach. Of
    /// several, the last — the quota is whole again only then. Nil when none is known.
    public static func reset(_ rows: [PlanUsageRow], now: Date = Date()) -> Reset? {
        let known = rows.compactMap { row -> Reset? in
            guard let at = row.window.resetsAt.flatMap(RelativeTime.parse), minutes(until: at, now: now) != nil else { return nil }
            return Reset(label: row.label, at: at)
        }
        let weekly = known.filter { $0.label.lowercased().contains("weekly") }
        let candidates = weekly.isEmpty ? known : weekly
        return candidates.dropFirst().reduce(candidates.first) { last, next in
            last.map { next.at > $0.at ? next : $0 }
        }
    }

    /// The pause that ends at `date`, in whole minutes and never before it; nil when that is past or more
    /// than 7 days away.
    public static func minutes(until date: Date, now: Date = Date()) -> Int? {
        let minutes = (date.timeIntervalSince(now) / 60).rounded(.up)
        return minutes >= 1 && minutes <= Double(maxMinutes) ? Int(minutes) : nil
    }
}

/// An explicit null resumes the account; omitting the property would not mean resume.
public struct AccountPauseRequest: Encodable, Sendable {
    public let durationMinutes: Int?

    public init(durationMinutes: Int?) { self.durationMinutes = durationMinutes }

    private enum CodingKeys: CodingKey { case durationMinutes }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        if let durationMinutes {
            try container.encode(durationMinutes, forKey: .durationMinutes)
        } else {
            try container.encodeNil(forKey: .durationMinutes)
        }
    }
}

/// The body of a Default sign-out (`SignOutDefaultDto`): `force` signs out although sessions are running
/// on Default.
public struct SignOutDefaultRequest: Encodable, Sendable {
    public let force: Bool
    public init(force: Bool) { self.force = force }
}
