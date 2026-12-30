import Foundation

/// Orbit's own models in these apps (docs/orbit-models-design.md §3; web `lib/orbitModels.ts`): the offer a first
/// message with no model of the person's own waits under, the model's name in the composer, and the reasons they stop a
/// turn. `OrbitModelsTests` holds the values here to `src/shared/src/orbitModels.ts`. Nothing here is a way to pay.
public enum OrbitModels {
    /// What a session on them stores as its provider.
    public static let provider = "orbit-models"
    /// How much use is free, and for how many days from its acceptance.
    public static let freeUse = "$0.50"
    public static let creditDays = 30
    /// Their name as a provider, in the words of the provider menu's group.
    public static func name(l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Sessions.pickerGroupOrbit) }
    static let names = ["deepseek-flash": "DeepSeek V4.1 Flash"]

    /// The model as the composer names it. Orbit comes first, so a narrow screen cuts the model's name and not Orbit's.
    public static func label(_ model: String, fallback: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.orbitModelLabel, ["model": .text(names[model] ?? fallback)])
    }
}

/// GET /api/free-model-trial, of which these apps use Orbit's own models alone. A server without them, or with them
/// off, sends no `orbitModels`.
public struct FreeModelTrialAnswer: Decodable, Equatable, Sendable {
    public let orbitModels: OrbitModelsEligibility?
}

/// Whether a first message on a machine may be offered Orbit's models (shared `OrbitModelsEligibility`).
public struct OrbitModelsEligibility: Decodable, Equatable, Sendable {
    public let eligible: Bool
    /// The person accepted the free credit already: a new session starts on them with no card.
    public var accepted: Bool
    public let provider: String
    public let models: [ConfiguredProviderModel]
    public let defaultModel: String

    /// What a new session starts on for a person with no model of their own, or nil for anyone else.
    public var start: OrbitModelsStart? {
        guard eligible, let model = models.first(where: { $0.value == defaultModel }) ?? models.first else { return nil }
        return OrbitModelsStart(
            model: model, accepted: accepted,
            row: ConfiguredProvider(slug: provider, label: "Orbit", runtime: "opencode", models: models,
                                    defaultModel: defaultModel, runsOnOpenCode: true, engines: ["opencode"]))
    }
}

public struct OrbitModelsStart: Equatable, Sendable {
    public let model: ConfiguredProviderModel
    public let accepted: Bool
    /// Orbit's models as GET /providers lists them once the credit is accepted.
    public let row: ConfiguredProvider
    public var pick: EnginePick { EnginePick(engine: "opencode", provider: row.slug) }
}

/// Why Orbit's models stopped a turn: the code on its error event and on the failed session (shared
/// `ORBIT_MODELS_FREE_REFUSALS`).
public enum OrbitModelsStop: String, Codable, Equatable, Sendable, CaseIterable {
    case notAccepted = "ORBIT_MODELS_CREDIT_NONE"
    case usedUp = "ORBIT_MODELS_CREDIT_USED_UP"
    case ended = "ORBIT_MODELS_CREDIT_ENDED"
    case held = "ORBIT_MODELS_CREDIT_HELD"
    case dailyLimit = "ORBIT_MODELS_FREE_DAILY_LIMIT"

    public init?(code: String?) {
        guard let code else { return nil }
        self.init(rawValue: code)
    }

    public func title(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch self {
        case .notAccepted: return l10n.t(OrbitL10n.Sessions.orbitStopNoneTitle)
        case .usedUp: return l10n.t(OrbitL10n.Sessions.orbitStopFinishedTitle)
        case .ended: return l10n.t(OrbitL10n.Sessions.orbitStopEndedTitle)
        case .held: return l10n.t(OrbitL10n.Sessions.orbitStopHeldTitle)
        case .dailyLimit: return l10n.t(OrbitL10n.Sessions.orbitStopDailyTitle)
        }
    }

    public func body(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch self {
        case .notAccepted: return l10n.t(OrbitL10n.Sessions.orbitStopNoneBody)
        case .usedUp: return l10n.t(OrbitL10n.Sessions.orbitStopFinishedBody)
        case .ended:
            return l10n.t(OrbitL10n.Sessions.orbitStopEndedBody, ["days": .text(String(OrbitModels.creditDays))])
        case .held: return l10n.t(OrbitL10n.Sessions.orbitStopHeldBody)
        case .dailyLimit: return l10n.t(OrbitL10n.Sessions.orbitStopDailyBody)
        }
    }
}

/// A turn Orbit's models stopped, as the transcript draws it. `stale` once the conversation has moved on.
public struct OrbitModelsStopNotice: Equatable, Sendable, Codable, Identifiable {
    public let id: String
    public let stop: OrbitModelsStop
    /// The gateway's own sentence.
    public let message: String
    public let seq: Int
    public let ts: String?
    public var stale = false
}
