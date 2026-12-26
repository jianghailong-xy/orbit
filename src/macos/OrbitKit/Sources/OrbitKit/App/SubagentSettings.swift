import Foundation

// SubAgents settings and the Model routing page's tier cells (docs/subagent-design.md §7, board
// docs/mocks/subagent/05.png). The wire shapes mirror src/shared/src/dto.ts `SubagentTiersResponse`;
// the words and the small rules both clients draw alike live here so they are testable off Apple.

/// One model of a provider in GET /providers/subagent-tiers: the tiers routeSubagent reads for it.
public struct ProviderModelTier: Codable, Equatable, Sendable, Identifiable {
    public let model: String
    /// The tiers this model fills, lowest first ("S", "M", "L", "XL"). Empty: not routed.
    public let levels: [String]
    /// `catalogue`, `owner`, or nil when nobody has set one.
    public let source: String?
    /// The owner may set or clear it: a key's model (PATCH /providers/mine/:providerId/model-tier), or any model
    /// of a built-in engine's catalogue (PATCH /providers/builtin/:slug/model-tier).
    public let editable: Bool
    /// USD per million output tokens, when known.
    public let outputPricePerMTok: Double?
    /// The model tier table row whose tiers this model takes as a later version, by name: its tiers are unmeasured.
    /// Absent on every other model, and on an older server.
    public let inheritedFrom: String?
    /// How well this model completed work, for display only (docs/subagent-design.md §7.1). Absent on an older
    /// server: read as no runs. Pooled over every row of the same `identity`, on any provider or engine.
    public let quality: ModelQuality
    /// Which model this is on any provider or engine: rows with one key are one model. Absent on an older server.
    public let identity: ModelIdentity?
    /// What performance did to this model's tiers: the tiers it added, or, when it added none, the ones it took away.
    /// Empty on every other model, and from an older server. Display only.
    public let learned: [LearnedTier]

    public var id: String { model }

    public init(model: String, levels: [String], source: String? = nil, editable: Bool = false,
                outputPricePerMTok: Double? = nil, inheritedFrom: String? = nil, quality: ModelQuality = .none,
                identity: ModelIdentity? = nil, learned: [LearnedTier] = []) {
        self.model = model
        self.levels = levels
        self.source = source
        self.editable = editable
        self.outputPricePerMTok = outputPricePerMTok
        self.inheritedFrom = inheritedFrom
        self.quality = quality
        self.identity = identity
        self.learned = learned
    }

    private enum CodingKeys: String, CodingKey {
        case model, levels, source, editable, outputPricePerMTok, inheritedFrom, quality, identity, learned
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        model = try c.decode(String.self, forKey: .model)
        levels = try c.decodeIfPresent([String].self, forKey: .levels) ?? []
        source = try c.decodeIfPresent(String.self, forKey: .source)
        editable = try c.decodeIfPresent(Bool.self, forKey: .editable) ?? false
        outputPricePerMTok = try c.decodeIfPresent(Double.self, forKey: .outputPricePerMTok)
        inheritedFrom = try c.decodeIfPresent(String.self, forKey: .inheritedFrom)
        quality = (try? c.decodeIfPresent(ModelQuality.self, forKey: .quality)) ?? .none
        identity = try? c.decodeIfPresent(ModelIdentity.self, forKey: .identity)
        // A mark this build cannot read costs the mark, never the list.
        learned = ((try? c.decodeIfPresent([LearnedTier].self, forKey: .learned)) ?? nil) ?? []
    }
}

/// One tier of a model that performance set (shared ProviderModelTierLearned, docs/model-tier-adaptive-design.md §7.6):
/// added to the model, or `removed` from it, on the strength of `runs` first runs.
public struct LearnedTier: Codable, Equatable, Sendable {
    public let tier: String
    /// Absent on a tier the model now serves.
    public let removed: Bool?
    public let runs: Int

    public init(tier: String, removed: Bool? = nil, runs: Int) {
        self.tier = tier
        self.removed = removed
        self.runs = runs
    }
}

/// Which model a row is on any provider or engine (shared ProviderModelTier.identity): `key` names the model, `name`
/// is its vendor name, nil when none is known.
public struct ModelIdentity: Codable, Equatable, Sendable {
    public let key: String
    public let name: String?

    public init(key: String, name: String? = nil) {
        self.key = key
        self.name = name
    }
}

/// A model's Quality on one line (web's qualitySummary): the figures there are, "Not enough data" with neither, "No runs
/// yet" with no run at all. `detail` is its tooltip: both lines in full, and who rated.
public struct QualitySummary: Equatable, Sendable {
    public let text: String
    public let muted: Bool
    public let detail: String?
}

/// Who rated a model's SubAgent runs: a parent session's own model, and how many ratings it gave (shared ModelQualityRater).
public struct ModelQualityRater: Codable, Equatable, Sendable {
    public let engine: String?
    public let provider: String
    public let model: String?
    /// The model's name as the owner's tables give it; nil when the parent named no model.
    public let label: String?
    public let count: Int

    public init(engine: String? = nil, provider: String, model: String? = nil, label: String? = nil, count: Int) {
        self.engine = engine
        self.provider = provider
        self.model = model
        self.label = label
        self.count = count
    }
}

/// SubAgent runs on a model in the last 90 days and the parents' ratings of them; no average below 5 ratings.
public struct ModelSubagentQuality: Codable, Equatable, Sendable {
    public let averageRating: Double?
    public let ratedCount: Int
    public let runCount: Int
    public let raters: [ModelQualityRater]

    public init(averageRating: Double? = nil, ratedCount: Int = 0, runCount: Int = 0, raters: [ModelQualityRater] = []) {
        self.averageRating = averageRating
        self.ratedCount = ratedCount
        self.runCount = runCount
        self.raters = raters
    }
}

/// Done tasks first run on a model in the last 90 days and how many passed first time; no rate below 10.
public struct ModelTaskQuality: Codable, Equatable, Sendable {
    public let firstPassRate: Double?
    public let firstPassTaskCount: Int
    public let completedTaskCount: Int

    public init(firstPassRate: Double? = nil, firstPassTaskCount: Int = 0, completedTaskCount: Int = 0) {
        self.firstPassRate = firstPassRate
        self.firstPassTaskCount = firstPassTaskCount
        self.completedTaskCount = completedTaskCount
    }
}

/// A model's Quality (shared ModelQuality): shown beside its tier, never read by routing.
public struct ModelQuality: Codable, Equatable, Sendable {
    public let subagent: ModelSubagentQuality
    public let tasks: ModelTaskQuality

    public init(subagent: ModelSubagentQuality = .init(), tasks: ModelTaskQuality = .init()) {
        self.subagent = subagent
        self.tasks = tasks
    }

    public static let none = ModelQuality()
}

/// One line of the Quality cell: its figure, or why there is none (muted).
public struct QualityLine: Equatable, Sendable {
    public let text: String
    public let muted: Bool
}

/// The Quality cell (board docs/mocks/model-quality/01-board.png, owner's A1·B1·C1): a SubAgents line and a Tasks line,
/// or "No runs yet" alone when the model has neither; `raters` is the SubAgents line's tooltip.
public struct QualityLines: Equatable, Sendable {
    public let empty: Bool
    public let subagents: QualityLine
    public let raters: String?
    public let tasks: QualityLine
}

/// One provider as the SubAgents settings and the Tier column list it, in the owner's provider order.
public struct ProviderTierRow: Codable, Equatable, Sendable, Identifiable {
    /// What `UserPreferences.subagentBlockedProviders` names.
    public let slug: String
    public let label: String
    /// `builtin`, `key` or `pool`.
    public let kind: String
    /// A key of the owner's own: the id the tier write takes.
    public let providerId: String?
    /// `subscription` or `key`.
    public let billing: String
    public let models: [ProviderModelTier]

    public var id: String { slug }

    public init(slug: String, label: String, kind: String = "key", providerId: String? = nil,
                billing: String = "key", models: [ProviderModelTier] = []) {
        self.slug = slug
        self.label = label
        self.kind = kind
        self.providerId = providerId
        self.billing = billing
        self.models = models
    }

    private enum CodingKeys: String, CodingKey { case slug, label, kind, providerId, billing, models }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slug = try c.decode(String.self, forKey: .slug)
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? slug
        kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? "key"
        providerId = try c.decodeIfPresent(String.self, forKey: .providerId)
        billing = try c.decodeIfPresent(String.self, forKey: .billing) ?? "key"
        models = try c.decodeIfPresent([ProviderModelTier].self, forKey: .models) ?? []
    }
}

/// GET /providers/subagent-tiers
public struct SubagentTiersResponse: Codable, Equatable, Sendable {
    public let providers: [ProviderTierRow]
    public init(providers: [ProviderTierRow]) { self.providers = providers }
}

/// PATCH /providers/mine/:id/model-tier or /providers/builtin/:slug/model-tier: set or clear (nil, sent as JSON
/// null) the owner's tier for one model.
public struct ProviderModelTierUpdate: Encodable, Sendable {
    public let model: String
    public let tier: String?
    public init(model: String, tier: String?) {
        self.model = model
        self.tier = tier
    }

    private enum CodingKeys: String, CodingKey { case model, tier }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(model, forKey: .model)
        // Explicit null clears: an omitted key would not.
        try c.encode(tier, forKey: .tier)
    }
}

public enum SubagentSettings {
    private static let en = OrbitL10n(.en)

    // MARK: words

    public static var groupTitle: String { en.t(OrbitL10n.Settings.subagentsGroup) }
    public static var enabledTitle: String { en.t(OrbitL10n.Settings.subagentsGroup) }
    public static var enabledDetail: String { en.t(OrbitL10n.Settings.subagentsEnabledDetail) }
    /// Board docs/mocks/subagent-workflow part 5 (docs/subagent-workflow-design.md §6).
    public static var workflowsTitle: String { en.t(OrbitL10n.Settings.subagentsWorkflows) }
    public static var workflowsDetail: String { en.t(OrbitL10n.Settings.subagentsWorkflowsDetail) }
    /// Workflows' line while SubAgents is off (board docs/mocks/workspace-settings-redesign).
    public static var workflowsNeedsSubagents: String { en.t(OrbitL10n.Settings.subagentsWorkflowsNeedsSubagents) }
    public static var providers: String { en.t(OrbitL10n.Settings.subagentsProviders) }
    public static var providersDetail: String { en.t(OrbitL10n.Settings.subagentsProvidersDetailAccountWide) }
    public static var accountProvidersTitle: String { en.t(OrbitL10n.Settings.subagentBlockedProviders) }
    public static var accountProvidersDescription: String { en.t(OrbitL10n.Settings.subagentBlockedProvidersDescription) }
    public static var edit: String { en.t(OrbitL10n.Common.edit) }
    public static var providersLoadFailed: String { en.t(OrbitL10n.Settings.subagentsProvidersLoadFailed) }
    public static var saveBlockedFailed: String { en.t(OrbitL10n.Settings.subagentsSaveBlockedFailed) }

    public static var columnModel: String { en.t(OrbitL10n.Settings.modelRoutingColModel) }
    public static var columnTier: String { en.t(OrbitL10n.Settings.modelRoutingColTier) }
    public static var columnPrice: String { en.t(OrbitL10n.Settings.modelRoutingColPrice) }
    public static var notSet: String { en.t(OrbitL10n.Settings.subagentsNotSet) }
    public static var allLevels: String { en.t(OrbitL10n.Settings.subagentsAllLevels) }
    public static var subscription: String { en.t(OrbitL10n.Settings.subagentsSubscription) }
    public static let noPrice = "—"
    public static var clear: String { en.t(OrbitL10n.Common.clear) }
    /// The tag after a tier the owner set (board 2026-11-20).
    public static var yours: String { en.t(OrbitL10n.Settings.subagentsYours) }
    public static var tierSaveFailed: String { en.t(OrbitL10n.Settings.subagentsTierSaveFailed) }
    public static var columnQuality: String { en.t(OrbitL10n.Settings.modelRoutingColQuality) }
    public static var notEnoughRatings: String { en.t(OrbitL10n.Settings.subagentsNotEnoughRatings) }
    public static var notEnoughTasks: String { en.t(OrbitL10n.Settings.subagentsNotEnoughTasks) }
    public static var noRunsYet: String { en.t(OrbitL10n.Settings.subagentsNoRunsYet) }
    public static var notEnoughData: String { en.t(OrbitL10n.Settings.subagentsNotEnoughData) }
    /// A model's Tier or Price when its accounts differ.
    public static var varies: String { en.t(OrbitL10n.Settings.subagentsVaries) }
    public static var qualityFooter: String { en.t(OrbitL10n.Settings.subagentsQualityFoot) }

    /// The tiers a model can be given, lowest first.
    public static let tiers = ["S", "M", "L", "XL"]

    // MARK: workspace fields

    /// What the Workflows switch shows: it follows SubAgents, since every call of a workflow is a SubAgent, so it reads
    /// off (and cannot be turned on) while SubAgents is off, and its own stored value otherwise.
    public static func workflowsOn(subagentsEnabled: Bool, workflowsEnabled: Bool) -> Bool {
        subagentsEnabled && workflowsEnabled
    }

    // MARK: providers

    /// How many of the listed providers SubAgents may use — every one not blocked.
    public static func allowedCount(_ providers: [ProviderTierRow], blocked: [String]) -> Int {
        let set = Set(blocked)
        return providers.filter { !set.contains($0.slug) }.count
    }

    /// The Providers row's line (board docs/mocks/workspace-settings-redesign): "5 of 6 enabled providers. Block one to
    /// keep SubAgents off it. Applies account-wide.", or the general line until the providers are read. Its button says Edit.
    public static func providersLine(_ providers: [ProviderTierRow]?, blocked: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let providers else { return l10n.t(OrbitL10n.Settings.subagentsProvidersDetailAccountWide) }
        return l10n.t(OrbitL10n.Settings.subagentsProvidersLineAccountWide, [
            "allowed": .number(allowedCount(providers, blocked: blocked)),
            "total": .number(providers.count),
        ])
    }

    /// The Account Settings Model routing row's line (`SubAgent providers`).
    public static func accountProvidersLine(_ providers: [ProviderTierRow]?, blocked: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let providers else { return l10n.t(OrbitL10n.Settings.subagentBlockedProvidersDescription) }
        return l10n.t(OrbitL10n.Settings.subagentsAccountProvidersLine, [
            "allowed": .number(allowedCount(providers, blocked: blocked)),
            "total": .number(providers.count),
        ])
    }

    /// The blocked list after one provider's switch moves: on removes it, off adds it (once).
    public static func blocked(_ blocked: [String], slug: String, allowed: Bool) -> [String] {
        let rest = blocked.filter { $0 != slug }
        return allowed ? rest : rest + [slug]
    }

    // MARK: tiers table

    /// A model's Quality on one line (web's qualitySummary).
    public static func qualitySummary(_ quality: ModelQuality) -> QualitySummary {
        qualitySummary(quality, l10n: en)
    }

    public static func qualitySummary(_ quality: ModelQuality, l10n: OrbitL10n) -> QualitySummary {
        let lines = qualityLines(quality, l10n: l10n)
        if lines.empty { return QualitySummary(text: l10n.t(OrbitL10n.Settings.subagentsNoRunsYet), muted: true, detail: nil) }
        var parts: [String] = []
        if let rating = quality.subagent.averageRating {
            parts.append(l10n.t(OrbitL10n.Settings.subagentsQualityRatedShort, [
                "rating": .text(String(format: "%.1f", rating)),
                "count": .number(quality.subagent.ratedCount),
            ]))
        }
        if let rate = quality.tasks.firstPassRate {
            parts.append(l10n.t(OrbitL10n.Settings.subagentsQualityTasksLine, [
                "percent": .number(Int((rate * 100).rounded())),
                "count": .number(quality.tasks.completedTaskCount),
            ]))
        }
        let detail = ([
            l10n.t(OrbitL10n.Settings.subagentsQualityDetailSubagents, ["text": .text(lines.subagents.text)]),
            l10n.t(OrbitL10n.Settings.subagentsQualityDetailTasks, ["text": .text(lines.tasks.text)]),
        ] + (lines.raters.map { [$0] } ?? [])).joined(separator: "\n")
        return parts.isEmpty
            ? QualitySummary(text: l10n.t(OrbitL10n.Settings.subagentsNotEnoughData), muted: true, detail: detail)
            : QualitySummary(text: parts.joined(separator: " · "), muted: false, detail: detail)
    }

    /// A model's Tier cell: "Not set", "S–XL by effort", or the levels joined ("L · XL").
    public static func tierText(_ levels: [String]) -> String {
        tierText(levels, l10n: en)
    }

    public static func tierText(_ levels: [String], l10n: OrbitL10n) -> String {
        if levels.isEmpty { return l10n.t(OrbitL10n.Settings.subagentsNotSet) }
        if Set(levels) == Set(tiers) { return l10n.t(OrbitL10n.Settings.subagentsAllLevels) }
        return levels.joined(separator: " · ")
    }

    /// A model's Tier cell: `tierText`, and for a later version that inherits its row's tiers
    /// "<tiers> · Inherits <row> · Unmeasured" (docs/model-tier-table-design.md §6).
    public static func modelTierText(_ model: ProviderModelTier) -> String {
        modelTierText(model, l10n: en)
    }

    public static func modelTierText(_ model: ProviderModelTier, l10n: OrbitL10n) -> String {
        let text = tierText(model.levels, l10n: l10n)
        if tierIsInherited(model), let row = model.inheritedFrom {
            return l10n.t(OrbitL10n.Settings.subagentsInheritsUnmeasured, ["tiers": .text(text), "row": .text(row)])
        }
        return text
    }

    /// Whether the Tier cell warns: a model with no tier ranks after every tiered one.
    public static func tierIsUnset(_ levels: [String]) -> Bool { levels.isEmpty }

    /// Whether the Tier cell reads Inherits (a warning): tiers taken from a model tier table row, unmeasured for this model.
    public static func tierIsInherited(_ model: ProviderModelTier) -> Bool { !model.levels.isEmpty && model.inheritedFrom != nil }

    /// A model's Price / M out cell.
    public static func priceText(_ model: ProviderModelTier, billing: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let price = model.outputPricePerMTok { return "$" + String(format: "%.2f", price) }
        return billing == "subscription" ? l10n.t(OrbitL10n.Settings.subagentsSubscription) : noPrice
    }

    /// Whether the tier menu offers Clear: a key's model with a tier, or a built-in engine's model the owner tiered
    /// (a catalogue tier there has nothing to clear).
    public static func menuOffersClear(_ provider: ProviderTierRow, _ model: ProviderModelTier) -> Bool {
        provider.kind == "builtin" ? model.source == "owner" : !model.levels.isEmpty
    }

    /// Where a model's tier is written: a built-in engine's catalogue, or a key of the owner's own; nil when the
    /// model's tier is not the owner's to set.
    public static func tierPath(_ provider: ProviderTierRow, _ model: ProviderModelTier) -> String? {
        guard model.editable else { return nil }
        if provider.kind == "builtin" { return "providers/builtin/\(provider.slug)/model-tier" }
        return provider.providerId.map { "providers/mine/\($0)/model-tier" }
    }

    /// Whether the Tier cell carries the Yours tag: a tier the owner set.
    public static func showsYours(_ model: ProviderModelTier) -> Bool { model.source == "owner" }

    /// The mark of each tier performance set on a model (web learnedTexts): "L · learned from 32 runs", or
    /// "XL removed · learned from 16 runs".
    public static func learnedTexts(_ model: ProviderModelTier) -> [String] {
        learnedTexts(model, l10n: en)
    }

    public static func learnedTexts(_ model: ProviderModelTier, l10n: OrbitL10n) -> [String] {
        model.learned.map { mark in
            l10n.t(
                mark.removed == true ? OrbitL10n.Settings.subagentsLearnedRemoved : OrbitL10n.Settings.subagentsLearnedAdded,
                ["tier": .text(mark.tier), "count": .number(mark.runs)]
            )
        }
    }

    /// A model's Quality cell, as web's qualityLines reads it: "4.2 · 18 rated of 40" and "82% first pass · 34 tasks",
    /// each "Not enough …" below its minimum, and "Rated by Opus 5.5 (18)" for the tooltip where there is an average.
    public static func qualityLines(_ quality: ModelQuality) -> QualityLines {
        qualityLines(quality, l10n: en)
    }

    public static func qualityLines(_ quality: ModelQuality, l10n: OrbitL10n) -> QualityLines {
        let subagent = quality.subagent
        let tasks = quality.tasks
        let raters = subagent.raters.map { "\($0.label ?? $0.provider) (\($0.count))" }.joined(separator: " · ")
        let subagents: QualityLine = subagent.averageRating.map {
            QualityLine(
                text: l10n.t(OrbitL10n.Settings.subagentsQualitySubagentsLine, [
                    "rating": .text(String(format: "%.1f", $0)),
                    "rated": .number(subagent.ratedCount),
                    "runs": .number(subagent.runCount),
                ]),
                muted: false
            )
        } ?? QualityLine(text: l10n.t(OrbitL10n.Settings.subagentsNotEnoughRatings), muted: true)
        let taskLine: QualityLine = tasks.firstPassRate.map {
            QualityLine(
                text: l10n.t(OrbitL10n.Settings.subagentsQualityTasksLine, [
                    "percent": .number(Int(($0 * 100).rounded())),
                    "count": .number(tasks.completedTaskCount),
                ]),
                muted: false
            )
        } ?? QualityLine(text: l10n.t(OrbitL10n.Settings.subagentsNotEnoughTasks), muted: true)
        return QualityLines(
            empty: subagent.runCount == 0 && tasks.completedTaskCount == 0,
            subagents: subagents,
            raters: subagent.averageRating != nil && !raters.isEmpty
                ? l10n.t(OrbitL10n.Settings.subagentsQualityRatedBy, ["raters": .text(raters)])
                : nil,
            tasks: taskLine)
    }
}
