import Foundation

// Settings → Providers → Model routing on the Apple clients (Infrastructure on the Mac): the account's two routing
// switches — Route by tier, and Optimize For under it — then every model with the tier it is routed at beside how its
// SubAgent runs went in the period. Web parity: `pages/settings/ModelRoutingPage.tsx` and `lib/routingReport.ts`,
// whose words these are (`ModelRoutingCopyParityTests` reads them back out of those files). The report's Workflows view
// and its Agent filter are drawn on the Mac only (task 357cgCLFGGIRATNqKEUgC); the iPhone shows the SubAgents view.

/// One row of `GET /tasks/model-routing/report/subagents` (shared `SubagentReportGroup`): the SubAgent runs routed at
/// one tier onto one provider and model, workflow calls included.
public struct SubagentReportGroup: Codable, Equatable, Sendable {
    /// `S`…`XL`, `named` when the call named its model, `not-routed` when Route by tier was off.
    public let tier: String
    public let provider: String?
    public let providerLabel: String?
    public let model: String?
    public let modelLabel: String?
    public let runs: Int
    public let workflowCalls: Int
    public let ended: Int
    public let done: Int
    public let costUsd: Double
    public let movedOn: Int
    public let noSize: Int

    public init(tier: String, provider: String?, providerLabel: String? = nil, model: String?, modelLabel: String? = nil,
                runs: Int, workflowCalls: Int = 0, ended: Int = 0, done: Int = 0, costUsd: Double = 0,
                movedOn: Int = 0, noSize: Int = 0) {
        self.tier = tier
        self.provider = provider
        self.providerLabel = providerLabel
        self.model = model
        self.modelLabel = modelLabel
        self.runs = runs
        self.workflowCalls = workflowCalls
        self.ended = ended
        self.done = done
        self.costUsd = costUsd
        self.movedOn = movedOn
        self.noSize = noSize
    }

    private enum CodingKeys: String, CodingKey {
        case tier, provider, providerLabel, model, modelLabel, runs, workflowCalls, ended, done, costUsd, movedOn, noSize
    }

    /// Read leniently: a figure this build cannot read counts as 0 rather than costing the whole report.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tier = try c.decode(String.self, forKey: .tier)
        provider = (try? c.decodeIfPresent(String.self, forKey: .provider)) ?? nil
        providerLabel = (try? c.decodeIfPresent(String.self, forKey: .providerLabel)) ?? nil
        model = (try? c.decodeIfPresent(String.self, forKey: .model)) ?? nil
        modelLabel = (try? c.decodeIfPresent(String.self, forKey: .modelLabel)) ?? nil
        func int(_ key: CodingKeys) -> Int { ((try? c.decodeIfPresent(Int.self, forKey: key)) ?? nil) ?? 0 }
        runs = int(.runs)
        workflowCalls = int(.workflowCalls)
        ended = int(.ended)
        done = int(.done)
        costUsd = ((try? c.decodeIfPresent(Double.self, forKey: .costUsd)) ?? nil) ?? 0
        movedOn = int(.movedOn)
        noSize = int(.noSize)
    }
}

/// One row of the report's Workflows view (shared `WorkflowReportGroup`): the runs of one workflow in the period.
public struct WorkflowReportGroup: Decodable, Equatable, Sendable, Identifiable {
    public let name: String
    /// The newest description its runs gave; nil when none gave one.
    public let description: String?
    public let runs: Int
    /// Of `runs`, those still running.
    public let running: Int
    public let calls: Int
    /// Calls that ended without finishing: failed, interrupted or stopped.
    public let failedCalls: Int
    public let costUsd: Double
    /// The median time its ended runs took, in milliseconds; nil while none has ended.
    public let durationP50Ms: Double?
    public var id: String { name }

    public init(name: String, description: String? = nil, runs: Int, running: Int = 0, calls: Int = 0,
                failedCalls: Int = 0, costUsd: Double = 0, durationP50Ms: Double? = nil) {
        self.name = name
        self.description = description
        self.runs = runs
        self.running = running
        self.calls = calls
        self.failedCalls = failedCalls
        self.costUsd = costUsd
        self.durationP50Ms = durationP50Ms
    }

    private enum CodingKeys: String, CodingKey {
        case name, description, runs, running, calls, failedCalls, costUsd, durationP50Ms
    }

    /// Read leniently, as `SubagentReportGroup` is: a figure this build cannot read counts as 0.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        description = (try? c.decodeIfPresent(String.self, forKey: .description)) ?? nil
        func int(_ key: CodingKeys) -> Int { ((try? c.decodeIfPresent(Int.self, forKey: key)) ?? nil) ?? 0 }
        runs = int(.runs)
        running = int(.running)
        calls = int(.calls)
        failedCalls = int(.failedCalls)
        costUsd = ((try? c.decodeIfPresent(Double.self, forKey: .costUsd)) ?? nil) ?? 0
        durationP50Ms = (try? c.decodeIfPresent(Double.self, forKey: .durationP50Ms)) ?? nil
    }
}

/// `GET /tasks/model-routing/report/subagents?since=&agentId=`: the SubAgents view's rows and the Workflows view's.
/// An older server sends no `workflows`: that reads as none.
public struct SubagentRoutingReport: Decodable, Equatable, Sendable {
    public let subagents: [SubagentReportGroup]
    public let workflows: [WorkflowReportGroup]
    public init(subagents: [SubagentReportGroup], workflows: [WorkflowReportGroup] = []) {
        self.subagents = subagents
        self.workflows = workflows
    }
    private enum CodingKeys: String, CodingKey { case subagents, workflows }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        subagents = try c.decodeIfPresent([SubagentReportGroup].self, forKey: .subagents) ?? []
        workflows = (try? c.decodeIfPresent([WorkflowReportGroup].self, forKey: .workflows)) ?? []
    }
}

/// `GET /tasks/model-routing/report?since=&agentId=`, the task runs' report, of which the Model routing page reads how
/// many first runs went to a subscription behind pace (docs/model-routing-design.md §6.1).
public struct TaskRoutingReport: Decodable, Equatable, Sendable {
    public let quotaPaceRuns: Int
}

/// The report's period: the web's `REPORT_PERIODS`, Last 30 days by default.
public enum ModelRoutingPeriod: String, CaseIterable, Identifiable, Sendable {
    case last7 = "7d"
    case last30 = "30d"
    case all

    public static let `default`: ModelRoutingPeriod = .last30
    public var id: String { rawValue }

    public var label: String { label(l10n: OrbitL10n(.en)) }

    public func label(l10n: OrbitL10n) -> String {
        switch self {
        case .last7:  return l10n.t(OrbitL10n.Settings.modelRoutingPeriod7d)
        case .last30: return l10n.t(OrbitL10n.Settings.modelRoutingPeriod30d)
        case .all:    return l10n.t(OrbitL10n.Settings.modelRoutingPeriodAll)
        }
    }

    private var days: Int? {
        switch self {
        case .last7:  return 7
        case .last30: return 30
        case .all:    return nil
        }
    }

    /// Where the period starts, as the report's `since`: none for All time.
    public func since(now: Date) -> String? {
        guard let days else { return nil }
        return RelativeTime.isoString(from: now.addingTimeInterval(-Double(days) * 86_400), fractionalSeconds: true)
    }

    /// The period in a sentence's words: `in the last 30 days`, or `yet` for All time.
    public var phrase: String { days.map { "in the last \($0) days" } ?? "yet" }
}

/// How one model's runs went, summed over the report rows that picked it.
public struct RoutingRunFigures: Equatable, Sendable {
    public var runs = 0
    public var ended = 0
    public var done = 0
    public var costUsd: Double = 0
    public var movedOn = 0

    public init() {}

    static func sum(_ figures: [RoutingRunFigures]) -> RoutingRunFigures {
        figures.reduce(into: RoutingRunFigures()) { total, part in
            total.runs += part.runs
            total.ended += part.ended
            total.done += part.done
            total.costUsd += part.costUsd
            total.movedOn += part.movedOn
        }
    }

    static func sum(_ groups: [SubagentReportGroup]) -> RoutingRunFigures {
        groups.reduce(into: RoutingRunFigures()) { total, group in
            total.runs += group.runs
            total.ended += group.ended
            total.done += group.done
            total.costUsd += group.costUsd
            total.movedOn += group.movedOn
        }
    }
}

/// What a model's or an account's run figures are read from: Ran at, Runs, Done, Cost and the outside-tier flag.
public protocol RoutingRuns {
    var figures: RoutingRunFigures { get }
    /// The tiers its runs were routed at, S to XL; empty for named or unrouted runs.
    var tiers: [RoutingTierRuns] { get }
    /// Of its runs, those routed at a tier it is not set to now.
    var outsideRuns: Int { get }
}

/// One tier a model was routed at: its runs there, and whether that tier is one the model is set to now.
public struct RoutingTierRuns: Equatable, Sendable, Identifiable {
    public let tier: String
    public let figures: RoutingRunFigures
    public let outside: Bool
    public var id: String { tier }
}

/// One account of a model in the Models list (web `RoutingModelRow`): a provider's model as the tier list names it (nil
/// when the list no longer has it, as for a removed key), with the runs routing gave it in the period.
public struct RoutingModelRow: Equatable, Sendable, Identifiable, RoutingRuns {
    public let key: String
    public let provider: ProviderTierRow?
    public let model: ProviderModelTier?
    public let modelLabel: String
    public let providerLabel: String?
    public let figures: RoutingRunFigures
    /// The tiers it was routed at, S to XL; empty for a row of named or unrouted runs.
    public let tiers: [RoutingTierRuns]
    /// Of its runs, those routed at a tier it is not set to now (all of them for a model with no tier).
    public let outsideRuns: Int
    public var id: String { key }
}

/// One model in a section (web `RoutingModelBlock`): its accounts, the providers listing it by the tier list's
/// `identity`, and their runs summed. One account's model draws as a single row; several open, closed at first, to a
/// row per account.
public struct RoutingModelBlock: Equatable, Sendable, Identifiable, RoutingRuns {
    /// Its first account's key.
    public let key: String
    /// The vendor's name where an account has one, else its first account's label.
    public let modelLabel: String
    /// Most runs first, then the tier list's order.
    public let accounts: [RoutingModelRow]
    public let figures: RoutingRunFigures
    /// The accounts' runs by tier, S to XL; a tier is outside when any account ran there outside its own tiers.
    public let tiers: [RoutingTierRuns]
    public let outsideRuns: Int
    public var id: String { key }
    /// The account, when there is only one.
    public var single: RoutingModelRow? { accounts.count == 1 ? accounts[0] : nil }
    /// The Quality the model shows: its first listed account's, pooled by the server over every account.
    public var quality: ModelQuality? { accounts.lazy.compactMap(\.model).first?.quality }
}

/// The Models list's models, in its sections.
public struct RoutingSections: Equatable, Sendable {
    /// Every model with a tier, and every model routed at one, by name. A model's accounts with no tier and no runs
    /// are listed with it here rather than folded away.
    public let tiered: [RoutingModelBlock]
    /// Runs that named their model, so routing picked no tier.
    public let named: [RoutingModelBlock]
    /// Runs routing left alone.
    public let notRouted: [RoutingModelBlock]
    /// Models with no tier that ran nothing in the period, folded away.
    public let idle: [RoutingModelBlock]

    public var isEmpty: Bool { tiered.isEmpty && named.isEmpty && notRouted.isEmpty && idle.isEmpty }
}

public enum ModelRouting {
    private static let en = OrbitL10n(.en)

    // MARK: words

    public static var title: String { en.t(OrbitL10n.Settings.pageModelRouting) }
    public static var description: String { en.t(OrbitL10n.Settings.modelRoutingDescription) }
    public static var routingHeader: String { en.t(OrbitL10n.Settings.modelRoutingSectionRouting) }
    public static var modelsHeader: String { en.t(OrbitL10n.Settings.modelRoutingSectionModels) }
    public static var period: String { en.t(OrbitL10n.Settings.modelRoutingPeriod) }
    public static var routedByTier: String { en.t(OrbitL10n.Settings.modelRoutingRoutedByTier) }
    public static var calledByName: String { en.t(OrbitL10n.Settings.modelRoutingCalledByName) }
    public static var calledByNameNote: String { en.t(OrbitL10n.Settings.modelRoutingCalledByNameNote) }
    public static var notRouted: String { en.t(OrbitL10n.Settings.modelRoutingNotRouted) }
    public static var named: String { en.t(OrbitL10n.Settings.modelRoutingNamed) }
    public static var noRuns: String { en.t(OrbitL10n.Settings.modelRoutingNoRuns) }
    public static var ranAt: String { en.t(OrbitL10n.Settings.modelRoutingColRanAt) }
    public static var columnRuns: String { en.t(OrbitL10n.Settings.modelRoutingColRuns) }
    public static var columnDone: String { en.t(OrbitL10n.Settings.modelRoutingColDone) }
    public static var columnCost: String { en.t(OrbitL10n.Settings.modelRoutingColCost) }
    public static var outsideItsTier: String { en.t(OrbitL10n.Settings.modelRoutingOutsideItsTier) }
    public static var retry: String { en.t(OrbitL10n.Common.retry) }
    public static var off: String { en.t(OrbitL10n.Common.off) }

    /// `▸ No tier, no runs · 3 models`, the folded section's row.
    public static func noTierNoRuns(_ count: Int, open: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(open ? "▾" : "▸") \(l10n.t(OrbitL10n.Settings.modelRoutingNoTierNoRuns, ["count": .number(count)]))"
    }

    public static func loadFailed(_ reason: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.modelRoutingLoadFailed, ["reason": .text(reason)])
    }

    public static func nothingRan(_ period: ModelRoutingPeriod, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let key: String
        switch period {
        case .last7:  key = OrbitL10n.Settings.modelRoutingNoSubagents7d
        case .last30: key = OrbitL10n.Settings.modelRoutingNoSubagents30d
        case .all:    key = OrbitL10n.Settings.modelRoutingNoSubagentsAll
        }
        return l10n.t(key)
    }

    public static func noWorkflowsRan(_ period: ModelRoutingPeriod, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let key: String
        switch period {
        case .last7:  key = OrbitL10n.Settings.modelRoutingNoWorkflows7d
        case .last30: key = OrbitL10n.Settings.modelRoutingNoWorkflows30d
        case .all:    key = OrbitL10n.Settings.modelRoutingNoWorkflowsAll
        }
        return l10n.t(key)
    }

    public static var subagentsFoot: String { en.t(OrbitL10n.Settings.modelRoutingSubagentsFoot) }

    /// What Settings' row to the page says of it, as the web's account menu does: Off while Route by tier is off, else
    /// the Optimize For it routes by (Balance for an account that never chose).
    public static func rowValue(_ preferences: UserPreferences?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard preferences?.smartModelSelection ?? true else { return l10n.t(OrbitL10n.Common.off) }
        return OptimizeFor(stored: preferences?.optimizeFor).label(l10n: l10n)
    }

    // MARK: figures

    public static func plural(_ count: Int, _ word: String) -> String { "\(count) \(word)\(count == 1 ? "" : "s")" }

    /// The line over the tabs: how many task runs went to a subscription behind pace instead of their Agent's own
    /// engine in the period (web `quotaPaceSentence`). A count of none is said too.
    public static func quotaPaceSentence(runs: Int, period: ModelRoutingPeriod, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let key: String
        switch period {
        case .last7:  key = OrbitL10n.Settings.modelRoutingQuotaPace7d
        case .last30: key = OrbitL10n.Settings.modelRoutingQuotaPace30d
        case .all:    key = OrbitL10n.Settings.modelRoutingQuotaPaceAll
        }
        return l10n.t(key, ["count": .number(runs)])
    }

    public static func costText(_ usd: Double) -> String { String(format: "$%.2f", usd) }

    /// `part` of `whole` as a whole percentage, rounded half up as the web's Math.round; nil when there is no whole.
    public static func percent(_ part: Int, _ whole: Int) -> Int? {
        whole > 0 ? Int((Double(part) / Double(whole) * 100).rounded(.toNearestOrAwayFromZero)) : nil
    }

    /// Beside a model's name: its provider when it has one account, else how many.
    public static func accountsText(_ block: RoutingModelBlock, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        block.single.map { $0.providerLabel ?? "—" }
            ?? l10n.t(OrbitL10n.Settings.modelRoutingAccountsCount, ["count": .number(block.accounts.count)])
    }

    /// A model's Tier, its accounts' when they all agree, else "Varies"; `—` for an account the list no longer has.
    public static func blockTierText(_ block: RoutingModelBlock, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let texts = Set(block.accounts.map { $0.model.map { SubagentSettings.modelTierText($0, l10n: l10n) } ?? "—" })
        return texts.count == 1 ? texts.first! : l10n.t(OrbitL10n.Settings.subagentsVaries)
    }

    /// A model's Price, its accounts' when they all agree, else "Varies"; `—` for an account the list no longer has.
    public static func blockPriceText(_ block: RoutingModelBlock, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let texts = Set(block.accounts.map { account in
            account.provider.flatMap { provider in account.model.map { SubagentSettings.priceText($0, billing: provider.billing, l10n: l10n) } } ?? "—"
        })
        return texts.count == 1 ? texts.first! : l10n.t(OrbitL10n.Settings.subagentsVaries)
    }

    /// The Done figure: `75%`, or `—` while none of its runs has ended.
    public static func doneText(_ figures: RoutingRunFigures) -> String {
        percent(figures.done, figures.ended).map { "\($0)%" } ?? "—"
    }

    /// The Cost figure: `$0.42`, or `—` for a model that ran nothing.
    public static func rowCostText(_ figures: RoutingRunFigures) -> String {
        figures.runs == 0 ? "—" : costText(figures.costUsd)
    }

    /// A routed model's or account's Ran at: the tiers its runs were routed at with their counts (`S 3 · L 1`), or
    /// `No runs`.
    public static func ranAtText(_ runs: some RoutingRuns, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        runs.figures.runs == 0 || runs.tiers.isEmpty
            ? l10n.t(OrbitL10n.Settings.modelRoutingNoRuns)
            : runs.tiers.map { "\($0.tier) \($0.figures.runs)" }.joined(separator: " · ")
    }

    /// The warning under a routed model whose runs went to a tier it is not set to now; nil when none did. One
    /// account's model says what its account does; several say how many runs, each account its own when opened.
    public static func flag(_ block: RoutingModelBlock, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard block.outsideRuns > 0 else { return nil }
        if let single = block.single { return flag(single, l10n: l10n) }
        return l10n.t(OrbitL10n.Settings.modelRoutingRunsOutsideTier, ["count": .number(block.outsideRuns)])
    }

    /// The warning under a routed account whose runs went to a tier it is not set to now; nil when none did.
    public static func flag(_ row: RoutingModelRow, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard row.outsideRuns > 0 else { return nil }
        if let model = row.model, model.levels.isEmpty {
            return l10n.t(OrbitL10n.Settings.modelRoutingNoTierRoutedTimes, ["count": .number(row.outsideRuns)])
        }
        let outside = row.tiers.filter(\.outside).map(\.tier).joined(separator: " · ")
        return l10n.t(OrbitL10n.Settings.modelRoutingRunsAtOutside, [
            "count": .number(row.outsideRuns),
            "at": .text(outside),
            "tiers": .text(SubagentSettings.tierText(row.model?.levels ?? [], l10n: l10n)),
        ])
    }

    // MARK: the join

    private static func rowKey(_ provider: String?, _ model: String?) -> String { "\(provider ?? "")\n\(model ?? "")" }

    /// A model id with an engine's wrapping taken off, as the server's modelRuleKey (apiserver model-identity.ts) and the
    /// web's spell it: lower case, a `["vendor", "model"]` token read as its model, a `[variant]` dropped, a `vendor/`
    /// prefix dropped, a dot between digits written as a dash. For a report row the tier list does not have, so has no
    /// identity: `gpt-6.2-sol` there is still GPT-6.2 Sol's `gpt-6-2-sol`.
    public static func modelRuleKey(_ model: String) -> String {
        var id = model.trimmingCharacters(in: .whitespacesAndNewlines)
        if id.hasPrefix("["), let data = id.data(using: .utf8),
           let parts = try? JSONSerialization.jsonObject(with: data) as? [Any], let last = parts.last as? String {
            id = last
        }
        id = id.lowercased().replacingOccurrences(of: "\\[.*\\]$", with: "", options: .regularExpression)
        if let slash = id.lastIndex(of: "/") { id = String(id[id.index(after: slash)...]) }
        id = id.replacingOccurrences(of: "(\\d)\\.(?=\\d)", with: "$1-", options: .regularExpression)
        return id.isEmpty ? model : id
    }

    /// The tier list and the report, joined on provider slug and model id (web `routingSections`): a report row names
    /// the provider and model routing picked, which are the tier list's slug and model. Each section's accounts are
    /// then gathered into one block per model, by the tier list's identity.
    public static func sections(_ providers: [ProviderTierRow], _ groups: [SubagentReportGroup]) -> RoutingSections {
        var listed: [String: (provider: ProviderTierRow, model: ProviderModelTier, order: Int)] = [:]
        var listedOrder: [String] = []
        for provider in providers {
            for model in provider.models {
                let key = rowKey(provider.slug, model.model)
                guard listed[key] == nil else { continue }
                listed[key] = (provider, model, listedOrder.count)
                listedOrder.append(key)
            }
        }
        // Which model a row is: the tier list's identity, so one model's accounts on every provider are one block. A row
        // the tier list does not have falls back to its id's rule key, so it still joins its model.
        func identityOf(_ key: String) -> String {
            if let identity = listed[key]?.model.identity?.key { return identity }
            let model = key.firstIndex(of: "\n").map { String(key[key.index(after: $0)...]) } ?? key
            return modelRuleKey(model)
        }

        var routed: [String: [SubagentReportGroup]] = [:], routedOrder: [String] = []
        var named: [String: [SubagentReportGroup]] = [:], namedOrder: [String] = []
        var notRouted: [String: [SubagentReportGroup]] = [:], notRoutedOrder: [String] = []
        for group in groups {
            let key = rowKey(group.provider, group.model)
            switch group.tier {
            case "named":
                if named[key] == nil { namedOrder.append(key) }
                named[key, default: []].append(group)
            case "not-routed":
                if notRouted[key] == nil { notRoutedOrder.append(key) }
                notRouted[key, default: []].append(group)
            default:
                if routed[key] == nil { routedOrder.append(key) }
                routed[key, default: []].append(group)
            }
        }

        func row(_ key: String, _ picked: [SubagentReportGroup]) -> RoutingModelRow {
            let entry = listed[key]
            let first = picked.first
            let levels = entry?.model.levels
            let tiers: [RoutingTierRuns] = SubagentSettings.tiers.compactMap { tier in
                let at = picked.filter { $0.tier == tier }
                // A model the list no longer has cannot be said to be outside its tier.
                return at.isEmpty ? nil
                    : RoutingTierRuns(tier: tier, figures: .sum(at), outside: levels.map { !$0.contains(tier) } ?? false)
            }
            return RoutingModelRow(
                key: key, provider: entry?.provider, model: entry?.model,
                // The model's vendor name where the tier list knows it, as web's Model routing names a block.
                modelLabel: entry?.model.identity?.name ?? first?.modelLabel ?? entry?.model.model ?? en.t(OrbitL10n.Settings.modelRoutingNoModel),
                providerLabel: entry?.provider.label ?? first?.providerLabel,
                figures: .sum(picked), tiers: tiers,
                outsideRuns: tiers.reduce(0) { $0 + ($1.outside ? $1.figures.runs : 0) })
        }
        func order(_ key: String) -> Int { listed[key]?.order ?? Int.max }
        // A section's accounts as one block per model: the accounts most runs first, then the tier list's order (stable,
        // as the web's Array.sort is); the first names the block, the accounts' runs are summed; the models by name.
        func blocks(_ rows: [RoutingModelRow]) -> [RoutingModelBlock] {
            let sorted = rows.enumerated().sorted { a, b in
                if a.element.figures.runs != b.element.figures.runs { return a.element.figures.runs > b.element.figures.runs }
                let oa = order(a.element.key), ob = order(b.element.key)
                return oa != ob ? oa < ob : a.offset < b.offset
            }.map(\.element)
            var modelOrder: [String] = []
            var byModel: [String: [RoutingModelRow]] = [:]
            for row in sorted {
                let identity = identityOf(row.key)
                if byModel[identity] == nil { modelOrder.append(identity) }
                byModel[identity, default: []].append(row)
            }
            let built = modelOrder.map { identity -> RoutingModelBlock in
                let accounts = byModel[identity] ?? []
                let tiers: [RoutingTierRuns] = SubagentSettings.tiers.compactMap { tier in
                    let at = accounts.flatMap { $0.tiers.filter { $0.tier == tier } }
                    return at.isEmpty ? nil : RoutingTierRuns(tier: tier, figures: .sum(at.map(\.figures)),
                                                               outside: at.contains(where: \.outside))
                }
                return RoutingModelBlock(
                    key: accounts[0].key,
                    // The vendor's name where an account has one, so an unlisted account's id does not name the model.
                    modelLabel: accounts.lazy.compactMap { $0.model?.identity?.name }.first ?? accounts[0].modelLabel,
                    accounts: accounts, figures: .sum(accounts.map(\.figures)), tiers: tiers,
                    outsideRuns: accounts.reduce(0) { $0 + $1.outsideRuns })
            }
            // Model names in reading order, the numbers in them as numbers: GPT-5.6 Sol, GPT-6.1 Sol, GPT-6.2 Sol.
            return built.enumerated().sorted { a, b in
                let order = a.element.modelLabel.localizedStandardCompare(b.element.modelLabel)
                return order != .orderedSame ? order == .orderedAscending : a.offset < b.offset
            }.map(\.element)
        }

        var tiered: [RoutingModelRow] = []
        var idle: [RoutingModelRow] = []
        for key in listedOrder where routed[key] == nil {
            guard let entry = listed[key] else { continue }
            let ranAtAll = named[key] != nil || notRouted[key] != nil
            if !entry.model.levels.isEmpty { tiered.append(row(key, [])) }
            else if !ranAtAll { idle.append(row(key, [])) }
        }
        for key in routedOrder { tiered.append(row(key, routed[key] ?? [])) }
        // An idle account of a model that has a tiered block is one of that model's accounts, not a model of its own.
        let tieredModels = Set(tiered.map { identityOf($0.key) })
        return RoutingSections(
            tiered: blocks(tiered + idle.filter { tieredModels.contains(identityOf($0.key)) }),
            named: blocks(namedOrder.map { row($0, named[$0] ?? []) }),
            notRouted: blocks(notRoutedOrder.map { row($0, notRouted[$0] ?? []) }),
            idle: blocks(idle.filter { !tieredModels.contains(identityOf($0.key)) }))
    }
}
