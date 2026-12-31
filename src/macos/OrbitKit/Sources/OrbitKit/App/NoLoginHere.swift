import Foundation

/// Why a team's run waits: the one who asked for it is not signed in there (docs/team-design.md §6.2). A hand copy of
/// `@orbit/shared`'s `noLoginHere.ts`: the server stores and sends these sentences in English, the catalogue's own, and
/// a client reads what each names back out of it and says it in the reader's language.
public enum NoLoginHere {
    /// What such a stored sentence names: the engine, and `key`, the sentence it is.
    public struct Named: Equatable, Sendable {
        public let engine: String
        public let key: String

        /// Whether it ends once the member who asked for it signs in on the runner.
        public var signInHelps: Bool { key == OrbitL10n.Sessions.noLoginHereNotTheirs }

        public func text(_ l10n: OrbitL10n) -> String { l10n.t(key, ["engine": .text(engine)]) }
    }

    private static let en = OrbitL10n(.en)
    private static let keys = [OrbitL10n.Sessions.noLoginHereNotTheirs, OrbitL10n.Sessions.noLoginHereNobodyAsked,
                               OrbitL10n.Sessions.noLoginHereMembersOwn]

    /// `error` as one of those sentences; nil for any other.
    public static func of(_ error: String?) -> Named? {
        guard let error else { return nil }
        for key in keys {
            let around = Named(engine: "\0", key: key).text(en).components(separatedBy: "\0")
            if error.count > around[0].count + around[1].count, error.hasPrefix(around[0]), error.hasSuffix(around[1]) {
                return Named(engine: String(error.dropFirst(around[0].count).dropLast(around[1].count)), key: key)
            }
        }
        return nil
    }

    /// The router's `reason` for leaving a provider out, in the reader's language where it is that whoever asked is not
    /// signed in, else as the server wrote it.
    public static func routeReason(_ reason: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let around = en.t(OrbitL10n.Sessions.subagentRemovedNotSignedIn, ["engine": .text("\0"), "where": .text("\0")])
            .components(separatedBy: "\0")
        guard reason.hasPrefix(around[0]) else { return reason }
        let rest = reason.dropFirst(around[0].count)
        // An engine is one word (`claude`), so the first `around[1]` ends it, whatever the machine is called.
        guard let on = rest.range(of: around[1]), on.lowerBound > rest.startIndex else { return reason }
        return l10n.t(OrbitL10n.Sessions.subagentRemovedNotSignedIn,
                      ["engine": .text(String(rest[..<on.lowerBound])), "where": .text(String(rest[on.upperBound...]))])
    }
}
