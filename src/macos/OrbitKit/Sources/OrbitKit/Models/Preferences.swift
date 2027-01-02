import Foundation

// User preferences, mirroring users.controller `me` / `me/preferences` (UpdatePreferencesDto).
// The PATCH body is a partial set shallow-merged server-side: an omitted key keeps its value.
// Compatibility: the server still accepts `defaultModels` from older clients, but nothing reads it; this
// client neither decodes nor writes it (a draft's model is the workspace's `lastModel`).
// `theme` / `defaultPermissionMode` are kept as `String` (not enums) so an unknown future value
// decodes rather than throwing — the app maps known values and ignores the rest.

public struct UserPreferences: Codable, Equatable, Sendable {
    public let theme: String?                  // "system" | "light" | "dark"
    /// Settings › Appearance (`uiLanguage`, docs/design/language-switching.md): "system" | "en" | "zh-Hans".
    /// Independent of Session Translation (`translationLanguage` / `translationAgentLanguage`). Absent means "system".
    public let uiLanguage: String?
    public let defaultModel: String?
    public let defaultPermissionMode: String?
    /// Account-wide default reasoning effort for a new session (last-picked-wins). "" = model
    /// default; otherwise an `Effort` raw value. Synced so a value chosen on web seeds new
    /// sessions here, and vice-versa (replaces web's per-browser localStorage).
    public let defaultEffort: String?
    /// Whether this account's sessions may orchestrate — spawn and drive other sessions, and manage the
    /// account's agents and runners, via the orbit MCP tools and CLI. One switch for every workspace,
    /// enforced server-side on each claim, spawn and call. Absent means on; only opting out is ever written.
    public let enableOrchestration: Bool?
    /// Whether a session settling — finished on its own, or failed for good — pushes an alert to
    /// this account's devices. Absent means on; only opting out is ever written.
    public let notifySessionFinished: Bool?
    /// Whether an agent may push a line of its own (the `notify` tool / `orbit notify`) to this
    /// account's devices. Absent means on; only opting out is ever written.
    public let notifyAgentMessage: Bool?
    /// The account's master switch for smart model selection (docs/model-routing-design.md). On
    /// unless it is exactly `false`: absent, or anything but a boolean, decodes nil and reads as on
    /// (`smartModelSelection`), so a stray value never fails the whole `me` payload.
    public let modelRouting: Bool?
    /// Whether this account's Claude sessions offer the next message it would probably type once a
    /// turn ends (docs/prompt-suggestions-design.md). Absent means on; only opting out is ever
    /// written. Tolerant like `modelRouting`: a stray value reads as absent rather than failing `me`.
    public let promptSuggestions: Bool?
    /// Whether this account's clients show the server's rolling recap (Session.recapText, 0418) on
    /// a session's list row in place of its raw last reply. Absent means on; only opting out is ever
    /// written. Tolerant like the two above: a stray value reads as absent rather than failing `me`.
    public let recaps: Bool?
    /// Settings › Translation (@orbit/shared translation.ts): whether the owner's messages and the
    /// agent's replies are translated. Absent means off. Tolerant like the three above.
    public let translationEnabled: Bool?
    /// "Your language" (a `TranslationLanguage` raw value), kept as a String so an unknown future
    /// language decodes; `SessionTranslation.language` maps it, absent or unknown being the default pick.
    public let translationLanguage: String?
    /// "Agents work in", kept as a String like the one above; `SessionTranslation.agentLanguage` maps
    /// it, absent or unknown being English.
    public let translationAgentLanguage: String?
    /// "Show both languages": each translated message also shows the words the agent read or
    /// wrote, in the agent language. Absent means off; drawn only while `translationEnabled` is on. Tolerant like the above.
    public let translationBilingual: Bool?
    /// The providers SubAgents may not use, by slug (docs/subagent-design.md §7). Absent: none blocked.
    public let subagentBlockedProviders: [String]?
    /// Settings › Prompt optimizer (@orbit/shared prompt-optimizer.ts): whether the composer offers
    /// ✦ Optimize. Absent means on; only an explicit `false` turns it off (owner's decision of
    /// 2026-11-16) — read it through `PromptOptimizer.switchedOn`. Tolerant like the switches above.
    public let promptOptimizer: Bool?
    /// Settings › Optimize For (board docs/mocks/routing-mode-account, approved 2026-11-19): the one
    /// account-wide pick SubAgents and smart-selected tasks rank providers by — "cost", "balance" or
    /// "intelligence". Absent means Balance; kept as a String so an unknown future value decodes.
    public let optimizeFor: String?
    /// Settings › Model routing › Run pinned tasks elsewhere (docs/routing-account-health-design.md §7.5): when the
    /// account a task is pinned to can't run, let it run on another account. Absent means off. Tolerant like the above.
    public let relaxBlockedPins: Bool?
    /// Settings › Sandboxes (docs/sandbox-design.md §9): whether agents may create and wake Orbit Cloud
    /// sandboxes for this account. Absent means on; only opting out is ever written. Tolerant like the switches above.
    public let sandboxesEnabled: Bool?
    /// Settings › Sandboxes › Previews (docs/cloud-services-design.md §6): whether agents may expose a port of a
    /// running Linux sandbox on a preview URL for this account. Absent means on. Tolerant like the switches above.
    public let previewsEnabled: Bool?
    /// Settings › Apps (docs/cloud-services-design.md §6): whether agents may deploy and manage hosted apps for this
    /// account. Absent means on. Tolerant like the switches above.
    public let servicesEnabled: Bool?
    /// Settings › Orchestration (`cardFreeTaskCreates`): how many tasks a session may file without a
    /// confirmation card (0–50; absent reads as the server's default, 8). Tolerant like the switches above.
    public let cardFreeTaskCreates: Int?
    /// Settings › General › Updates (docs/runner-beta-updates-design.md): whether the account's runners, Orbit Cloud
    /// included, and the Mac app take beta releases. Absent means off; only `true` turns it on — read it through
    /// `betaUpdatesOn`. Tolerant like the switches above.
    public let acceptBetaUpdates: Bool?

    /// Resolved account UI language preference (`.system` when absent or unknown).
    public var uiLanguagePreference: UiLanguagePreference { UiLanguagePreference(stored: uiLanguage) }
    /// Whether smart model selection is on for this account — on unless explicitly turned off.
    public var smartModelSelection: Bool { modelRouting != false }
    /// Whether suggested replies are on for this account — on unless explicitly turned off.
    public var suggestedReplies: Bool { promptSuggestions != false }
    /// Whether session recaps are on for this account — on unless explicitly turned off.
    public var showRecaps: Bool { recaps != false }
    /// Whether Orbit Cloud sandboxes are on for this account — on unless explicitly turned off.
    public var sandboxesOn: Bool { sandboxesEnabled != false }
    /// Whether Orbit Cloud sandbox previews are on for this account — on unless explicitly turned off.
    public var previewsOn: Bool { previewsEnabled != false }
    /// Whether Orbit Cloud hosted apps are on for this account — on unless explicitly turned off.
    public var servicesOn: Bool { servicesEnabled != false }
    /// Whether Beta updates is on for this account — off unless explicitly turned on.
    public var betaUpdatesOn: Bool { acceptBetaUpdates == true }
    /// Effective card-free task creation allowance (0–50, defaulting to 8 when absent or out of range).
    public var cardFreeTaskAllowance: Int {
        guard let value = cardFreeTaskCreates, (0...50).contains(value) else { return 8 }
        return value
    }

    private enum CodingKeys: String, CodingKey {
        case theme, uiLanguage, defaultModel, defaultPermissionMode, defaultEffort
        case enableOrchestration, notifySessionFinished, notifyAgentMessage, modelRouting, promptSuggestions
        case recaps, translationEnabled, translationLanguage, translationAgentLanguage, translationBilingual, subagentBlockedProviders, promptOptimizer, optimizeFor, sandboxesEnabled, previewsEnabled, servicesEnabled, cardFreeTaskCreates
        case relaxBlockedPins
        case acceptBetaUpdates
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        theme = try c.decodeIfPresent(String.self, forKey: .theme)
        uiLanguage = (try? c.decodeIfPresent(String.self, forKey: .uiLanguage)) ?? nil
        defaultModel = try c.decodeIfPresent(String.self, forKey: .defaultModel)
        defaultPermissionMode = try c.decodeIfPresent(String.self, forKey: .defaultPermissionMode)
        defaultEffort = try c.decodeIfPresent(String.self, forKey: .defaultEffort)
        enableOrchestration = try c.decodeIfPresent(Bool.self, forKey: .enableOrchestration)
        notifySessionFinished = try c.decodeIfPresent(Bool.self, forKey: .notifySessionFinished)
        notifyAgentMessage = try c.decodeIfPresent(Bool.self, forKey: .notifyAgentMessage)
        modelRouting = (try? c.decodeIfPresent(Bool.self, forKey: .modelRouting)) ?? nil
        promptSuggestions = (try? c.decodeIfPresent(Bool.self, forKey: .promptSuggestions)) ?? nil
        recaps = (try? c.decodeIfPresent(Bool.self, forKey: .recaps)) ?? nil
        translationEnabled = (try? c.decodeIfPresent(Bool.self, forKey: .translationEnabled)) ?? nil
        translationLanguage = (try? c.decodeIfPresent(String.self, forKey: .translationLanguage)) ?? nil
        translationAgentLanguage = (try? c.decodeIfPresent(String.self, forKey: .translationAgentLanguage)) ?? nil
        translationBilingual = (try? c.decodeIfPresent(Bool.self, forKey: .translationBilingual)) ?? nil
        subagentBlockedProviders = (try? c.decodeIfPresent([String].self, forKey: .subagentBlockedProviders)) ?? nil
        promptOptimizer = (try? c.decodeIfPresent(Bool.self, forKey: .promptOptimizer)) ?? nil
        optimizeFor = (try? c.decodeIfPresent(String.self, forKey: .optimizeFor)) ?? nil
        relaxBlockedPins = (try? c.decodeIfPresent(Bool.self, forKey: .relaxBlockedPins)) ?? nil
        sandboxesEnabled = (try? c.decodeIfPresent(Bool.self, forKey: .sandboxesEnabled)) ?? nil
        previewsEnabled = (try? c.decodeIfPresent(Bool.self, forKey: .previewsEnabled)) ?? nil
        servicesEnabled = (try? c.decodeIfPresent(Bool.self, forKey: .servicesEnabled)) ?? nil
        cardFreeTaskCreates = (try? c.decodeIfPresent(Int.self, forKey: .cardFreeTaskCreates)) ?? nil
        acceptBetaUpdates = (try? c.decodeIfPresent(Bool.self, forKey: .acceptBetaUpdates)) ?? nil
    }
}

/// The account-wide "Optimize For" pick (`UserPreferences.optimizeFor`): what SubAgents and
/// smart-selected tasks rank providers by, in the segmented control's order.
public enum OptimizeFor: String, CaseIterable, Identifiable, Sendable {
    case cost, balance, intelligence
    public var id: String { rawValue }
    public var label: String { label(l10n: OrbitL10n(.en)) }
    public func label(l10n: OrbitL10n) -> String {
        switch self {
        case .cost: return l10n.t(OrbitL10n.Settings.optimizeCost)
        case .balance: return l10n.t(OrbitL10n.Settings.optimizeBalance)
        case .intelligence: return l10n.t(OrbitL10n.Settings.optimizeIntelligence)
        }
    }
    /// An absent or unknown value reads as Balance, the server's default.
    public init(stored: String?) { self = OptimizeFor(rawValue: stored ?? "") ?? .balance }
}

/// PATCH /users/me/preferences — only the present keys are merged; nil omits (synthesized
/// `encodeIfPresent`), matching the server's shallow-merge "keep omitted".
public struct UpdatePreferencesRequest: Encodable, Sendable {
    public var theme: String?
    /// Settings › Appearance (`uiLanguage`): "system" | "en" | "zh-Hans".
    public var uiLanguage: String?
    public var defaultModel: String?
    public var defaultPermissionMode: String?
    public var defaultEffort: String?
    public var enableOrchestration: Bool?
    public var notifySessionFinished: Bool?
    public var notifyAgentMessage: Bool?
    public var modelRouting: Bool?
    public var promptSuggestions: Bool?
    public var recaps: Bool?
    public var translationEnabled: Bool?
    public var translationLanguage: String?
    public var translationAgentLanguage: String?
    public var translationBilingual: Bool?
    /// Replaces the whole blocked list.
    public var subagentBlockedProviders: [String]?
    /// Settings › Prompt optimizer's switch.
    public var promptOptimizer: Bool?
    /// Settings › Optimize For: an `OptimizeFor` raw value.
    public var optimizeFor: String?
    /// Settings › Model routing › Run pinned tasks elsewhere.
    public var relaxBlockedPins: Bool?
    /// Settings › Sandboxes' switch.
    public var sandboxesEnabled: Bool?
    /// Settings › Sandboxes › Previews' switch.
    public var previewsEnabled: Bool?
    /// Settings › Apps' switch.
    public var servicesEnabled: Bool?
    /// Settings › Orchestration: tasks a session files without asking (0–50).
    public var cardFreeTaskCreates: Int?
    /// Settings › General › Updates' Beta updates switch.
    public var acceptBetaUpdates: Bool?
    public init(theme: String? = nil, uiLanguage: String? = nil, defaultModel: String? = nil,
                defaultPermissionMode: String? = nil,
                defaultEffort: String? = nil, enableOrchestration: Bool? = nil,
                notifySessionFinished: Bool? = nil, notifyAgentMessage: Bool? = nil,
                modelRouting: Bool? = nil, promptSuggestions: Bool? = nil, recaps: Bool? = nil,
                translationEnabled: Bool? = nil, translationLanguage: String? = nil,
                translationAgentLanguage: String? = nil,
                translationBilingual: Bool? = nil,
                subagentBlockedProviders: [String]? = nil, promptOptimizer: Bool? = nil,
                optimizeFor: String? = nil, relaxBlockedPins: Bool? = nil, sandboxesEnabled: Bool? = nil,
                previewsEnabled: Bool? = nil, servicesEnabled: Bool? = nil,
                cardFreeTaskCreates: Int? = nil, acceptBetaUpdates: Bool? = nil) {
        self.relaxBlockedPins = relaxBlockedPins
        self.acceptBetaUpdates = acceptBetaUpdates
        self.promptOptimizer = promptOptimizer
        self.optimizeFor = optimizeFor
        self.sandboxesEnabled = sandboxesEnabled
        self.previewsEnabled = previewsEnabled
        self.servicesEnabled = servicesEnabled
        self.cardFreeTaskCreates = cardFreeTaskCreates
        self.theme = theme
        self.uiLanguage = uiLanguage
        self.defaultModel = defaultModel
        self.defaultPermissionMode = defaultPermissionMode
        self.defaultEffort = defaultEffort
        self.enableOrchestration = enableOrchestration
        self.notifySessionFinished = notifySessionFinished
        self.notifyAgentMessage = notifyAgentMessage
        self.modelRouting = modelRouting
        self.promptSuggestions = promptSuggestions
        self.recaps = recaps
        self.translationEnabled = translationEnabled
        self.translationLanguage = translationLanguage
        self.translationAgentLanguage = translationAgentLanguage
        self.translationBilingual = translationBilingual
        self.subagentBlockedProviders = subagentBlockedProviders
    }
}
