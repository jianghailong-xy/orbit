import Foundation

/// Another engine a stopped session can continue on (docs/limit-engine-switch-design.md), and the
/// credential there. Mirrors web's `lib/engineSwitch.ts`; keep the two in sync.
public struct EngineSwitchTarget: Equatable, Sendable, Identifiable {
    public let engine: String
    public let provider: String
    /// The engine's account to name in the request; nil where Orbit picks it.
    public let account: String?
    /// The model it starts on; empty when the engine picks.
    public let model: String
    public let modelLabel: String
    /// Who receives the session's history.
    public let vendor: String
    /// What is left of the tightest window, when the runner reports one.
    public let percentLeft: Int?
    /// Nothing is left, until `resetsAt` when that is known: listed, not pickable.
    public let spent: Bool
    public let resetsAt: String?
    public var id: String { engine }

    public init(engine: String, provider: String, account: String? = nil, model: String, modelLabel: String,
                vendor: String, percentLeft: Int? = nil, spent: Bool = false, resetsAt: String? = nil) {
        self.engine = engine
        self.provider = provider
        self.account = account
        self.model = model
        self.modelLabel = modelLabel
        self.vendor = vendor
        self.percentLeft = percentLeft
        self.spent = spent
        self.resetsAt = resetsAt
    }
}

public enum EngineSwitch {
    private static let signInVendors = [
        "claude": "Anthropic", "codex": "OpenAI", "antigravity": "Google", "kimi": "Moonshot", "grok": "xAI",
        "cursor": "Cursor",
    ]

    /// Whether the card of a session its last turn failed offers another engine: where its own can't
    /// answer (design D3), and the server says the session can change. Never where Orbit's own models
    /// stopped it, whichever `code` says so (docs/orbit-models-design.md §7): also one with no card here.
    public static func offered(canSwitch: Bool?, failure: String?, code: String? = nil) -> Bool {
        canSwitch == true && code?.hasPrefix("ORBIT_MODELS_") != true
            && (failure == "PROVIDER_LIMIT" || failure == "PROVIDER_UNAVAILABLE")
    }

    /// One row per engine other than `current` that can take a session on this runner: on the credential a
    /// new session there lands on, or, when that one is spent, on the first of its others with quota left.
    /// `automaticOn`: whether the session's workspace leaves that engine's account to Orbit.
    public static func targets(current: String, sources: ChoiceSources,
                               automaticOn: (String) -> Bool) -> [EngineSwitchTarget] {
        SessionProviderChoices.engines(sources: sources).compactMap { engine in
            guard engine.slug != current, let landing = engine.provider else { return nil }
            // A runner that says nothing of an engine claims nothing, which is not enough to send a session there.
            guard let health = sources.engines?.first(where: { $0.engine == engine.slug }),
                  health.installed == true else { return nil }
            let usable = ([landing] + engine.providers.filter { $0.slug != landing.slug })
                // Nothing moves to Orbit's models from here (docs/orbit-models-design.md §7); the server refuses it too.
                .filter { $0.kind != .orbit && $0.unavailable == nil && !$0.noModels }
                .map { target(engine.slug, on: $0, health: health, sources: sources, automaticOn: automaticOn) }
            return usable.first { !$0.spent } ?? usable.first
        }
    }

    private static func target(_ engine: String, on choice: ProviderChoice, health: RunnerEngineHealth,
                               sources: ChoiceSources, automaticOn: (String) -> Bool) -> EngineSwitchTarget {
        let signIn = choice.kind == .login || choice.kind == .team
        let model = AgentDefaults.defaultModel(engine: engine, provider: choice.slug, catalog: sources.catalog,
                                               configured: sources.configured, runtimeDefaults: sources.runtimeDefaults)
        let usage = CodexAccounts.usage(engine, planUsage: sources.planUsage, engines: sources.engines)
        let account = signIn
            ? CodexAccounts.toStartOn(health.accounts, usage: usage, now: sources.now,
                                      defaultRemoved: health.removedDefault != nil, model: model)
            : nil
        let snapshot = account.map { CodexAccounts.snapshot(usage, account: $0) }
            ?? (signIn ? usage : AgentDefaults.planUsage(engine: engine, provider: choice.slug,
                                                         runner: sources.planUsage, configured: sources.configured))
        let limit = engine == CursorRuntime.engine ? CursorRuntime.usageLimit(snapshot, now: sources.now) : nil
        let row = limit == nil ? snapshot?.bindingRow(at: sources.now, model: model) : nil
        let spent = limit != nil || (row?.window.utilization ?? 0) >= 100
        return EngineSwitchTarget(
            engine: engine, provider: choice.slug,
            account: automaticOn(engine) ? nil : account,
            model: model, modelLabel: choice.modelLabel,
            vendor: signIn ? signInVendors[engine] ?? ProviderEngines.cliName(engine) : choice.label,
            percentLeft: spent ? nil : row.map { max(0, Int((100 - $0.window.utilization).rounded())) },
            spent: spent,
            resetsAt: spent ? row?.window.resetsAt : nil)
    }

    // MARK: the words

    /// A row: "Codex · GPT-5.6 Sol", then what is left there.
    public static func title(_ target: EngineSwitchTarget, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(ProviderEngines.cliName(target.engine)) · \(ComposerWords(l10n).model(target.modelLabel))"
    }

    /// "71% left", "Resets 6:20 PM", "Spent" — nil where the runner reports no quota.
    public static func value(_ target: EngineSwitchTarget, now: Date, timeZone: TimeZone = .current,
                             l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if target.spent {
            return target.resetsAt.flatMap { RunnerPageFormat.resetsWhen($0, now: now, timeZone: timeZone, l10n: l10n) }
                .map { l10n.t(OrbitL10n.Sessions.composerResetsAt, ["time": .text($0)]) }
                ?? l10n.t(OrbitL10n.Settings.poolStatusSpent)
        }
        return target.percentLeft.map { l10n.t(OrbitL10n.Sessions.engineSwitchLeft, ["percent": .text(String($0))]) }
    }

    /// What the confirmation says, a paragraph each. `mode` and `effort` are the ones the session
    /// changes to, nil where it keeps its own.
    public static func message(_ target: EngineSwitchTarget, mode: PermissionMode?, effort: Effort?,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        typealias Key = OrbitL10n.Sessions
        let words = ComposerWords(l10n)
        return [
            l10n.t(Key.engineSwitchRecord, ["engine": .text(ProviderEngines.cliName(target.engine))]),
            l10n.t(Key.engineSwitchFiles),
            l10n.t(Key.engineSwitchSentTo, ["vendor": .text(target.vendor)]),
            mode.map { l10n.t(Key.engineSwitchMode, ["mode": .text(words.mode($0))]) },
            effort.map { l10n.t(Key.engineSwitchEffort, ["effort": .text(words.effort($0))]) },
        ].compactMap { $0 }.joined(separator: "\n\n")
    }
}

/// The line a conversation keeps where it went on with another engine (`noticeKind: engine-switched`).
public struct EngineSwitchLine: Equatable, Sendable, Codable, Identifiable {
    public static let noticeKind = "engine-switched"

    public let id: String
    public let from: String
    public let to: String
    public let model: String?
    public let ts: String?

    public init(id: String, from: String, to: String, model: String? = nil, ts: String? = nil) {
        self.id = id
        self.from = from
        self.to = to
        self.model = model
        self.ts = ts
    }

    public func text(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let engine = ProviderEngines.cliName(to)
        let on = model.map { l10n.t(OrbitL10n.Sessions.engineSwitchOn, ["engine": .text(engine), "model": .text($0)]) }
        return l10n.t(OrbitL10n.Sessions.engineSwitchLine,
                      ["to": .text(on ?? engine), "from": .text(ProviderEngines.cliName(from))])
    }
}
