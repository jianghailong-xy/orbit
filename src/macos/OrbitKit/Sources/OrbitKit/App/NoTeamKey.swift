import Foundation

/// A session on the Team Cloud Machine held because the team has no key for its engine (`holdReason` NO_TEAM_KEY;
/// docs/mocks/team-accounts, board 14). The server stores the sentence in English, the catalogue's own, and a client reads
/// what it names back out of it, as `@orbit/shared`'s `noTeamKeyOf` does.
public enum NoTeamKey {
    public struct Named: Equatable, Sendable {
        public let team: String
        public let engine: String

        public func text(_ l10n: OrbitL10n) -> String {
            l10n.t(OrbitL10n.Sessions.noTeamKey, ["team": .text(team), "engine": .text(engine)])
        }
    }

    /// `error` as that sentence; nil for any other.
    public static func of(_ error: String?) -> Named? {
        guard let error else { return nil }
        let around = Named(team: "\0", engine: "\0").text(OrbitL10n(.en)).components(separatedBy: "\0")
        guard error.count > around[0].count + around[2].count, error.hasPrefix(around[0]), error.hasSuffix(around[2]) else { return nil }
        let middle = error.dropFirst(around[0].count).dropLast(around[2].count)
        guard let split = middle.range(of: around[1], options: .backwards),
              split.lowerBound > middle.startIndex, split.upperBound < middle.endIndex else { return nil }
        return Named(team: String(middle[..<split.lowerBound]), engine: String(middle[split.upperBound...]))
    }

    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.waitingOn == .hold && s.holdReason == .noTeamKey
    }

    /// The card's sentence. Somebody who cannot add a key is told who can.
    public static func text(_ error: String?, manages: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let why = of(error)?.text(l10n) ?? l10n.t(OrbitL10n.Sessions.noTeamKeyFallback)
        return manages ? why : "\(why) \(l10n.t(OrbitL10n.Sessions.noTeamKeyAdminHelp))"
    }
}
