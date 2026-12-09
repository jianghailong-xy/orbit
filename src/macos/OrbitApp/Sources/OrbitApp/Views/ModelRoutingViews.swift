import SwiftUI
import OrbitKit

// Settings → Providers → Model routing (Machines & models' on a Mac and an iPad): the account's routing switches, then
// every model with its tier beside how its SubAgent runs went — what the web's ModelRoutingPage draws, in its words.
// Words and rules are OrbitKit's `ModelRouting`; a model's row is the old Model tiers table's (a12d59ff51), moved here
// with its runs added.

/// The page. The two switches are written the moment they move, each guarded against the account's own value so
/// seeding writes nothing; the period reads the report again.
struct ModelRoutingPage: View {
    @Environment(AppModel.self) private var model
    /// Off where a page head above already says it (the Mac's Settings page, as on the web).
    private let showsDescription: Bool

    init(showsDescription: Bool = true) {
        self.showsDescription = showsDescription
    }

    /// Route by tier. Absent on the server means on.
    @State private var modelRouting = true
    /// Optimize For. Absent on the server means Balance.
    @State private var optimizeFor: OptimizeFor = .balance
    @State private var seeded = false
    @State private var period: ModelRoutingPeriod = .default
    @State private var report: SubagentRoutingReport?
    @State private var reportFailure: String?
    @State private var showsIdle = false
    /// The models whose accounts are open, by section; every model starts closed.
    @State private var open: Set<String> = []

    var body: some View {
        Form {
            Section {
                Toggle(SettingsCopy.smartModelSelection, isOn: $modelRouting)
                    .settingRow("modelRouting")
                SettingChangedLineView(key: "modelRouting")
            } header: {
                VStack(alignment: .leading, spacing: 10) {
                    if showsDescription {
                        Text(ModelRouting.description)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(.secondary)
                            .textCase(nil)
                    }
                    RunnerSectionHeader(ModelRouting.routingHeader)
                }
            } footer: {
                Text(SettingsCopy.smartModelSelectionHint).routingHint()
            }
            // Only Route by tier reads it, so it shows only while that is on (owner, 2026-11-20).
            if modelRouting {
                Section {
                    Picker(SettingsCopy.optimizeFor, selection: $optimizeFor) {
                        ForEach(OptimizeFor.allCases) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .settingRow("optimizeFor")
                    SettingChangedLineView(key: "optimizeFor")
                } footer: {
                    Text(SettingsCopy.optimizeForHint).routingHint()
                }
            }
            models
        }
        .formStyle(.grouped)
        .orbitRevealSurface()
        .settingsAnchorScroll()
        .navigationTitle(ModelRouting.title)
        .onAppear(perform: seed)
        .onChange(of: modelRouting) { _, value in
            guard (model.user?.preferences?.smartModelSelection ?? true) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(modelRouting: value)) }
        }
        .onChange(of: optimizeFor) { _, value in
            guard OptimizeFor(stored: model.user?.preferences?.optimizeFor) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(optimizeFor: value.rawValue)) }
        }
        .task { await model.agents?.loadSubagentTiers() }
        .task(id: period) { await loadReport() }
    }

    private func seed() {
        guard !seeded else { return }
        seeded = true
        let p = model.user?.preferences
        modelRouting = p?.smartModelSelection ?? true
        optimizeFor = OptimizeFor(stored: p?.optimizeFor)
    }

    private func loadReport() async {
        guard let agents = model.agents else { return }
        do {
            report = try await agents.subagentRoutingReport(period)
            reportFailure = nil
        } catch is CancellationError {
        } catch {
            reportFailure = APIClient.failureReason(error)
        }
    }

    // MARK: Models

    @ViewBuilder private var models: some View {
        let agents = model.agents
        Section {
            Picker(ModelRouting.period, selection: $period) {
                ForEach(ModelRoutingPeriod.allCases) { Text($0.label).tag($0) }
            }
            .accessibilityIdentifier("modelRouting.period")
            if loaded { ModelRoutingColumnHeads() }
            if let failure = reportFailure ?? (agents?.subagentTiersFailed == true ? SubagentSettings.providersLoadFailed : nil) {
                HStack {
                    Text(ModelRouting.loadFailed(failure)).foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    Button(ModelRouting.retry) {
                        Task {
                            await agents?.loadSubagentTiers()
                            await loadReport()
                        }
                    }
                }
            } else if report == nil || agents?.subagentTiers == nil {
                ProgressView().frame(maxWidth: .infinity)
            } else if sections.isEmpty, report?.subagents.isEmpty != false {
                Text(ModelRouting.nothingRan(period)).foregroundStyle(.secondary)
            }
        } header: {
            RunnerSectionHeader(ModelRouting.modelsHeader)
        } footer: {
            if !loaded { feet }
        }
        if loaded, let agents {
            let rows = self.sections
            let drawn = drawnSections(rows)
            ForEach(drawn, id: \.self) { part in
                Section {
                    switch part {
                    case .tiered:    blocks(rows.tiered, agents, kind: .tiers, section: "tiered")
                    case .named:     blocks(rows.named, agents, kind: .named, section: "named")
                    case .notRouted: blocks(rows.notRouted, agents, kind: .notRouted, section: "not-routed")
                    case .idle:
                        Button {
                            showsIdle.toggle()
                        } label: {
                            Text(ModelRouting.noTierNoRuns(rows.idle.count, open: showsIdle))
                                .foregroundStyle(Color.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("modelRouting.idle")
                        if showsIdle { blocks(rows.idle, agents, kind: .tiers, section: "idle") }
                    }
                } header: {
                    switch part {
                    case .tiered:    RunnerSectionHeader(ModelRouting.routedByTier)
                    case .named:     RunnerSectionHeader(ModelRouting.calledByName)
                    case .notRouted: RunnerSectionHeader(ModelRouting.notRouted)
                    case .idle:      EmptyView()
                    }
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        if part == .named { Text(ModelRouting.calledByNameNote) }
                        if part == drawn.last { feet }
                    }
                }
            }
        }
    }

    private enum Part: Hashable { case tiered, named, notRouted, idle }

    /// A section's models, one row each; a model on several accounts opens, closed at first, to a row per account.
    @ViewBuilder private func blocks(_ blocks: [RoutingModelBlock], _ agents: AgentsModel, kind: ModelRoutingBlockRow.Kind,
                                     section: String) -> some View {
        ForEach(blocks) { block in
            let key = section + ":" + block.key
            let isOpen = open.contains(key)
            ModelRoutingBlockRow(agents: agents, block: block, kind: kind, isOpen: isOpen) {
                if isOpen { open.remove(key) } else { open.insert(key) }
            }
            if block.single == nil, isOpen {
                ForEach(block.accounts) { ModelRoutingAccountRow(agents: agents, account: $0, kind: kind) }
            }
        }
    }

    private var loaded: Bool {
        reportFailure == nil && report != nil && model.agents?.subagentTiers != nil && !sections.isEmpty
    }

    private var sections: RoutingSections {
        ModelRouting.sections(model.agents?.subagentTiers?.providers ?? [], report?.subagents ?? [])
    }

    private func drawnSections(_ sections: RoutingSections) -> [Part] {
        [(Part.tiered, sections.tiered), (.named, sections.named), (.notRouted, sections.notRouted), (.idle, sections.idle)]
            .filter { !$0.1.isEmpty }.map(\.0)
    }

    private var feet: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(ModelRouting.subagentsFoot)
            Text(SubagentSettings.qualityFooter)
        }
    }
}

/// The Models list's column widths, the old Model tiers table's.
private enum ModelRoutingColumns {
    #if os(macOS)
    /// Wide enough for "S–XL by effort · Inherits GPT-5.6 Terra · Unmeasured": a Mac pop-up button title cannot wrap,
    /// so it would be cut.
    static let tier: CGFloat = 340
    #else
    /// A phone wraps a longer value inside this width.
    static let tier: CGFloat = 110
    #endif
    static let quality: CGFloat = 250
    static let price: CGFloat = 96
    /// The room the open/closed chevron takes; a model that does not open keeps it, so every name lines up.
    static let chevron: CGFloat = 14
    /// An account's line starts this far in, under its model's name.
    static let account: CGFloat = chevron + 4 + 16
}

/// The columns' heads, as the web table's: Model, Tier, Quality (not on a phone, where it is the line under the name)
/// and Price; the runs are the line under each row.
struct ModelRoutingColumnHeads: View {
    var body: some View {
        HStack(spacing: 10) {
            Text(SubagentSettings.columnModel).frame(maxWidth: .infinity, alignment: .leading)
            Text(SubagentSettings.columnTier).frame(width: ModelRoutingColumns.tier, alignment: .leading)
            #if !os(iOS)
            Text(SubagentSettings.columnQuality).frame(width: ModelRoutingColumns.quality, alignment: .leading)
            #endif
            Text(SubagentSettings.columnPrice).frame(width: ModelRoutingColumns.price, alignment: .trailing)
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
    }
}

/// One model (web `ModelBlock`): its name, its provider (or how many accounts list it), Tier, Quality and Price, the
/// flag when routing took it outside its tiers, then its runs summed over its accounts — Ran at, Runs, Done, Cost. With
/// one account its tier is that account's, a menu where the owner may set it; with several, Tier and Price are theirs
/// when they agree, else "Varies", and a tap on the name opens a row per account.
struct ModelRoutingBlockRow: View {
    enum Kind { case tiers, named, notRouted }

    let agents: AgentsModel
    let block: RoutingModelBlock
    let kind: Kind
    let isOpen: Bool
    let toggle: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            #if os(iOS)
            // A phone, as Android's row (d462b3f916): the name on its own line, whole; under it the provider or account
            // count, Tier and Price; then the Quality line. There is no Quality column.
            VStack(alignment: .leading, spacing: 2) {
                nameCell.frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 10) {
                    Text(ModelRouting.accountsText(block))
                        .font(.orbitListSubtitle)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    tierCell.frame(width: ModelRoutingColumns.tier, alignment: .leading)
                    priceCell
                }
                .padding(.leading, ModelRoutingColumns.chevron + 4)
                if let model = block.single?.model {
                    ModelLearnedMarks(model: model).padding(.leading, ModelRoutingColumns.chevron + 4)
                }
                qualityCell
                    .font(.orbitListSubtitle)
                    .padding(.leading, ModelRoutingColumns.chevron + 4)
            }
            #else
            HStack(spacing: 10) {
                HStack(spacing: 6) {
                    nameCell
                    Text(ModelRouting.accountsText(block)).foregroundStyle(.secondary).lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                tierCell.frame(width: ModelRoutingColumns.tier, alignment: .leading)
                qualityCell.frame(width: ModelRoutingColumns.quality, alignment: .leading)
                priceCell
            }
            #endif
            Group {
                if kind == .tiers, let flag = ModelRouting.flag(block) {
                    Text(flag)
                        .font(.orbitLabel)
                        .foregroundStyle(.orange)
                }
                ModelRoutingFigures(runs: block, kind: kind)
            }
            .padding(.leading, ModelRoutingColumns.chevron + 4)
        }
        .padding(.vertical, 1)
    }

    /// The chevron and the model's name: a button that opens its accounts when it has several.
    @ViewBuilder private var nameCell: some View {
        let label = HStack(spacing: 4) {
            Image(systemName: isOpen ? "chevron.down" : "chevron.right")
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .frame(width: ModelRoutingColumns.chevron)
                .opacity(block.single == nil ? 1 : 0)
            Text(block.modelLabel)
                .font(.body.monospaced())
                .lineLimit(1)
                .truncationMode(.middle)
        }
        if block.single == nil {
            Button(action: toggle) { label.contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .accessibilityValue(isOpen ? "Expanded" : "Collapsed")
                .accessibilityIdentifier("model.\(block.key)")
        } else {
            label
        }
    }

    @ViewBuilder private var tierCell: some View {
        if let single = block.single, let provider = single.provider, let model = single.model {
            ModelTierCell(agents: agents, provider: provider, model: model)
        } else {
            let text = ModelRouting.blockTierText(block)
            Text(text).foregroundStyle(text == SubagentSettings.varies || text == "—" ? .secondary : .primary)
        }
    }

    @ViewBuilder private var priceCell: some View {
        if let single = block.single {
            ModelPriceCell(account: single)
        } else {
            let text = ModelRouting.blockPriceText(block)
            Text(text)
                .monospacedDigit()
                .foregroundStyle(text == SubagentSettings.varies || text == "—" ? .secondary : .primary)
                .frame(width: ModelRoutingColumns.price, alignment: .trailing)
        }
    }

    @ViewBuilder private var qualityCell: some View {
        if let quality = block.quality { ModelQualityCell(quality: quality) } else { Text("—").foregroundStyle(.secondary) }
    }
}

/// One account of an open model: its provider, indented under the name, its own tier (a menu where the owner may set
/// it) and price, its flag, and its own runs.
struct ModelRoutingAccountRow: View {
    let agents: AgentsModel
    let account: RoutingModelRow
    let kind: ModelRoutingBlockRow.Kind

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 10) {
                Text(account.providerLabel ?? "—")
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .padding(.leading, ModelRoutingColumns.account)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Group {
                    if let provider = account.provider, let model = account.model {
                        ModelTierCell(agents: agents, provider: provider, model: model)
                    } else {
                        Text("—").foregroundStyle(.secondary)
                    }
                }
                .frame(width: ModelRoutingColumns.tier, alignment: .leading)
                #if !os(iOS)
                Color.clear.frame(width: ModelRoutingColumns.quality, height: 1)
                #endif
                ModelPriceCell(account: account)
            }
            #if os(iOS)
            if let model = account.model {
                ModelLearnedMarks(model: model).padding(.leading, ModelRoutingColumns.account)
            }
            #endif
            Group {
                if kind == .tiers, let flag = ModelRouting.flag(account) {
                    Text(flag)
                        .font(.orbitLabel)
                        .foregroundStyle(.orange)
                }
                ModelRoutingFigures(runs: account, kind: kind)
            }
            .padding(.leading, ModelRoutingColumns.account)
        }
        .padding(.vertical, 1)
    }
}

/// An account's price: the tier list's, or `—` for an account it no longer has.
private struct ModelPriceCell: View {
    let account: RoutingModelRow

    var body: some View {
        Group {
            if let provider = account.provider, let model = account.model {
                Text(SubagentSettings.priceText(model, billing: provider.billing))
                    .foregroundStyle(model.outputPricePerMTok == nil ? .secondary : .primary)
            } else {
                Text(SubagentSettings.noPrice).foregroundStyle(.secondary)
            }
        }
        .monospacedDigit()
        .frame(width: ModelRoutingColumns.price, alignment: .trailing)
    }
}

/// A model's or an account's runs: `Ran at  S 3 · L 1    4 runs · 75% done · $0.42`, a tier it is not set to now in
/// orange.
struct ModelRoutingFigures<Runs: RoutingRuns>: View {
    let runs: Runs
    let kind: ModelRoutingBlockRow.Kind

    var body: some View {
        // One line where it fits; else the runs, share done and cost go under Ran at rather than lose the cost.
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                ranAtLine
                Spacer(minLength: 8)
                totals
            }
            VStack(alignment: .leading, spacing: 1) {
                ranAtLine
                totals
            }
        }
        .font(.orbitLabel)
        .lineLimit(1)
    }

    private var ranAtLine: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(ModelRouting.ranAt).foregroundStyle(.secondary)
            ranAt
        }
        .fixedSize()
    }

    @ViewBuilder private var totals: some View {
        if runs.figures.runs > 0 {
            Text([ModelRouting.plural(runs.figures.runs, "run"),
                  "\(ModelRouting.doneText(runs.figures)) \(ModelRouting.columnDone.lowercased())",
                  ModelRouting.rowCostText(runs.figures)].joined(separator: " · "))
                .monospacedDigit()
                .fixedSize()
        }
    }

    @ViewBuilder private var ranAt: some View {
        switch kind {
        case .named:     Text(ModelRouting.named).foregroundStyle(.secondary)
        case .notRouted: Text(ModelRouting.notRouted).foregroundStyle(.secondary)
        case .tiers:
            if runs.figures.runs == 0 || runs.tiers.isEmpty {
                Text(ModelRouting.noRuns).foregroundStyle(.secondary)
            } else {
                tiersText
                .monospacedDigit()
                .accessibilityLabel(ModelRouting.ranAt + " " + runs.tiers.map {
                    "\($0.tier) \($0.figures.runs)" + ($0.outside ? " (\(ModelRouting.outsideItsTier))" : "")
                }.joined(separator: ", "))
            }
        }
    }

    /// `S 3 · L 1`, a tier the model is not set to now in orange.
    private var tiersText: Text {
        var text: Text?
        for tier in runs.tiers {
            let part: Text = Text("\(tier.tier) \(tier.figures.runs)")
                .foregroundStyle(tier.outside ? Color.orange : Color.primary)
            if let sofar = text {
                text = sofar + Text(" · ").foregroundStyle(Color.secondary) + part
            } else {
                text = part
            }
        }
        return text ?? Text(ModelRouting.noRuns)
    }
}

/// A model's Tier cell: the tier it is routed at — a menu where the owner may set it — and the Yours tag on one they set.
/// A Mac has room for the mark of a tier performance set beside it; a phone draws it on a line of its own under the row.
struct ModelTierCell: View {
    let agents: AgentsModel
    let provider: ProviderTierRow
    let model: ProviderModelTier
    @Environment(AppModel.self) private var app

    var body: some View {
        HStack(spacing: 6) {
            control
            if SubagentSettings.showsYours(model) {
                // A tier the owner set (board 2026-11-20).
                Text(SubagentSettings.yours)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 5)
                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.secondary.opacity(0.35)))
                    .fixedSize()
            }
            #if !os(iOS)
            ModelLearnedMarks(model: model)
            #endif
        }
    }

    @ViewBuilder private var control: some View {
        let text = Text(SubagentSettings.modelTierText(model))
            .foregroundStyle(SubagentSettings.tierIsInherited(model) || SubagentSettings.tierIsUnset(model.levels)
                ? Color.orange : Color.primary)
            // "<tiers> · Inherits <row> · Unmeasured" is longer than a phone's Tier column: it wraps there.
            .multilineTextAlignment(.leading)
        if let path = SubagentSettings.tierPath(provider, model) {
            OrbitMenu(align: .leading, minWidth: 160) {
                OrbitMenuSection {
                    for tier in SubagentSettings.tiers {
                        OrbitMenuAction(tier, selected: model.levels.contains(tier)) {
                            write(path, tier)
                        }
                    }
                }
                if SubagentSettings.menuOffersClear(provider, model) {
                    OrbitMenuSection {
                        OrbitMenuAction(SubagentSettings.clear, systemImage: "trash", role: .destructive) {
                            write(path, nil)
                        }
                    }
                }
            } label: { _ in
                HStack(spacing: 3) {
                    text
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("tier.\(provider.slug).\(model.model)")
        } else {
            text
        }
    }

    private func write(_ path: String, _ tier: String?) {
        Task {
            if let failure = await agents.setModelTier(path: path, model: model.model, tier: tier) {
                app.showToast(failure, tone: .error)
            }
        }
    }
}

/// The mark of each tier performance set on a model (docs/model-tier-adaptive-design.md §7.6), a line apiece; nothing
/// for a model without one.
struct ModelLearnedMarks: View {
    let model: ProviderModelTier

    var body: some View {
        let texts = SubagentSettings.learnedTexts(model)
        if !texts.isEmpty {
            VStack(alignment: .leading, spacing: 1) {
                ForEach(texts, id: \.self) { Text($0) }
            }
            .font(.orbitLabel)
            .foregroundStyle(.blue)
            .accessibilityIdentifier("tier-learned.\(model.model)")
        }
    }
}

private extension View {
    /// A setting's hint under its row, on the left as on the web: a grouped Form on macOS sets a footer flush
    /// right. The iPhone's footers are already on the left.
    @ViewBuilder func routingHint() -> some View {
        #if os(macOS)
        multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
        #else
        self
        #endif
    }
}
