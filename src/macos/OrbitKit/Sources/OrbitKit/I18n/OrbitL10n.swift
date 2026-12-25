import Foundation

public enum UiLanguage: String, Codable, CaseIterable, Identifiable, Sendable {
    case en
    case zhHans = "zh-Hans"

    public var id: String { rawValue }
}

public enum UiLanguagePreference: String, Codable, CaseIterable, Identifiable, Sendable {
    case system
    case en
    case zhHans = "zh-Hans"

    public var id: String { rawValue }

    /// Display label in Settings → Appearance and SETTINGS_CHANGE cards: `"System"`, `"English"`, or `"简体中文"`.
    public var displayName: String {
        switch self {
        case .system: return "System"
        case .en: return UiLanguage.en.nativeName
        case .zhHans: return UiLanguage.zhHans.nativeName
        }
    }

    /// An absent or unknown stored preference reads as `.system`.
    public init(stored: String?) {
        self = UiLanguagePreference(rawValue: stored ?? "") ?? .system
    }
}

public func matchUiLanguage(_ candidates: [String]) -> UiLanguage {
    for candidate in candidates {
        let tag = candidate.lowercased()
        func matches(_ prefix: String) -> Bool { tag == prefix || tag.hasPrefix(prefix + "-") }
        if ["en", "zh-hant", "zh-tw", "zh-hk", "zh-mo"].contains(where: matches) { return .en }
        if tag == "zh" || ["zh-hans", "zh-cn", "zh-sg"].contains(where: matches) { return .zhHans }
    }
    return .en
}

public struct OrbitL10n: Sendable {
    public let language: UiLanguage
    public init(_ language: UiLanguage) { self.language = language }

    public enum Argument: Sendable, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral {
        case text(String)
        case number(Int)

        public init(stringLiteral value: String) { self = .text(value) }
        public init(integerLiteral value: Int) { self = .number(value) }

        var text: String {
            switch self {
            case .text(let value): return value
            case .number(let value): return String(value)
            }
        }
    }

    public indirect enum Segment: Equatable, Sendable {
        case text(String)
        case tag(Int, [Segment])

        var plainText: String {
            switch self {
            case .text(let value): return value
            case .tag(_, let children): return children.map(\.plainText).joined()
            }
        }
    }

    // Only generated catalog tables construct nodes.
    indirect enum Node: Sendable {
        case text(String)
        case arg(String)
        case plural(String, [String: [Node]])
        case tag(Int, [Node])
    }

    public func segments(_ key: String, _ params: [String: Argument] = [:]) -> [Segment] {
        guard let message = Self.message(key, language: language) else {
            preconditionFailure("Unknown message key: \(key)")
        }
        return format(message, params)
    }

    public func t(_ key: String, _ params: [String: Argument] = [:]) -> String {
        segments(key, params).map(\.plainText).joined()
    }

    private func format(_ nodes: [Node], _ params: [String: Argument]) -> [Segment] {
        nodes.flatMap { node -> [Segment] in
            switch node {
            case .text(let value): return [.text(value)]
            case .arg(let name):
                guard let value = params[name] else { preconditionFailure("Missing message argument: \(name)") }
                return [.text(value.text)]
            case .tag(let index, let children):
                return [.tag(index, format(children, params))]
            case .plural(let name, let branches):
                guard case .number(let count)? = params[name] else { preconditionFailure("Invalid plural count: \(name)") }
                let category = language == .en && abs(Double(count)) == 1 ? "one" : "other"
                let branch = branches["=\(count)"] ?? branches[category] ?? branches["other"]!
                return format(branch, params)
            }
        }
    }
}

/// Synchronous account-scoped preference, available before a launch snapshot is decoded.
public enum UiLanguageCache {
    private static func activeKey(_ server: URL) -> String { "orbit.uiLanguage.account.\(server.absoluteString)" }
    private static func preferenceKey(_ server: URL, _ userID: String) -> String {
        "orbit.uiLanguage.\(server.absoluteString)|\(userID)"
    }

    public static func preference(for server: URL, defaults: UserDefaults = .standard) -> UiLanguagePreference? {
        guard let userID = defaults.string(forKey: activeKey(server)),
              let value = defaults.string(forKey: preferenceKey(server, userID)) else { return nil }
        return UiLanguagePreference(stored: value)
    }

    public static func save(_ preference: UiLanguagePreference, server: URL, userID: String,
                            defaults: UserDefaults = .standard) {
        defaults.set(preference.rawValue, forKey: preferenceKey(server, userID))
        defaults.set(userID, forKey: activeKey(server))
    }

    public static func clearActive(server: URL, defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: activeKey(server))
    }

    public static func resolved(for server: URL) -> UiLanguage {
        let preference = preference(for: server) ?? .system
        return UiLanguage(rawValue: preference.rawValue) ?? matchUiLanguage(Locale.preferredLanguages)
    }
}

#if canImport(SwiftUI)
import SwiftUI

private struct OrbitL10nKey: EnvironmentKey {
    static let defaultValue = OrbitL10n(.en)
}

public extension EnvironmentValues {
    var l10n: OrbitL10n {
        get { self[OrbitL10nKey.self] }
        set { self[OrbitL10nKey.self] = newValue }
    }
}
#endif
