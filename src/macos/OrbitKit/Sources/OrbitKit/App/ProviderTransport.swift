import Foundation

/// How a built-in runtime's engine process is driven across a session's turns.
/// Mirrors `shared/src/providerTransport.ts`.
public enum ProviderTransportKind: String, Equatable, Sendable {
    case streamJson = "stream-json"
    case jsonRpc = "json-rpc"
    case oneShot = "one-shot"
}

/// Mirrors `shared/src/providerTransport.ts` — transport mode, mid-turn steering capability gating,
/// and steer withdrawal support per runtime.
public enum ProviderTransport {
    public static let sessionCodexSteerV1 = "session-codex-steer-v1"
    public static let sessionAntigravitySteerV1 = "session-antigravity-steer-v1"
    public static let sessionKimiSteerV1 = "session-kimi-steer-v1"
    public static let sessionDshSteerV1 = "session-dsh-steer-v1"
    public static let sessionPiSteerV1 = "session-pi-steer-v1"
    public static let sessionCurrentWorkRoutingV1 = "session-current-work-routing-v1"
    public static let sessionClaudeSteerWithdrawV1 = "session-claude-steer-withdraw-v1"

    public static let transports: [String: ProviderTransportKind] = [
        "claude": .streamJson,
        "codex": .jsonRpc,
        "kimi": .jsonRpc,
        "dsh": .jsonRpc,
        "cursor": .jsonRpc,
        "grok": .jsonRpc,
        "pi": .jsonRpc,
        "opencode": .oneShot,
        "antigravity": .jsonRpc,
    ]

    public static func transport(for runtime: String) -> ProviderTransportKind? {
        transports[runtime]
    }

    private enum SteerPolicy {
        case always
        case never
        case capability(String)
    }

    private static let midTurnSteer: [String: SteerPolicy] = [
        "claude": .always,
        "codex": .capability(sessionCodexSteerV1),
        "kimi": .capability(sessionKimiSteerV1),
        "dsh": .capability(sessionDshSteerV1),
        "opencode": .never,
        "antigravity": .capability(sessionAntigravitySteerV1),
        "cursor": .never,
        "grok": .never,
        "pi": .capability(sessionPiSteerV1),
    ]

    private static func hasCapability(_ token: String, in declaredCapabilities: [String]?) -> Bool {
        (declaredCapabilities ?? []).contains {
            $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == token
        }
    }

    public static func supportsSessionCurrentWorkRouting(_ declaredCapabilities: [String]? = nil) -> Bool {
        hasCapability(sessionCurrentWorkRoutingV1, in: declaredCapabilities)
    }

    public static func supportsMidTurnSteer(_ runtime: String, declaredCapabilities: [String]? = nil) -> Bool {
        guard let policy = midTurnSteer[runtime] else { return false }
        switch policy {
        case .always: return true
        case .never: return false
        case .capability(let required): return hasCapability(required, in: declaredCapabilities)
        }
    }

    public static func runtimeTakesMidTurnSteer(_ runtime: String) -> Bool {
        guard let policy = midTurnSteer[runtime] else { return false }
        if case .never = policy { return false }
        return true
    }

    public static func supportsTargetBoundCurrentWorkSteer(_ runtime: String,
                                                           declaredCapabilities: [String]? = nil) -> Bool {
        supportsSessionCurrentWorkRouting(declaredCapabilities)
            && supportsMidTurnSteer(runtime, declaredCapabilities: declaredCapabilities)
    }

    public static func supportsSteerWithdraw(_ runtime: String, declaredCapabilities: [String]? = nil) -> Bool {
        runtime == "claude" && hasCapability(sessionClaudeSteerWithdrawV1, in: declaredCapabilities)
    }
}
