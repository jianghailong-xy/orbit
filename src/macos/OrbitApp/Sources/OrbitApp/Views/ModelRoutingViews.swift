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
    @Environment(\.l10n) private var l10n
    /// Off where a page head above already says it (the Mac's Settings page, as on the web).
    private let showsDescription: Bool

    init(showsDescription: Bool = true) {
        self.showsDescription = showsDescription
    }

    /// Route by tier. Absent on the server means on.
    @State private var modelRouting = true
    /// Optimize For. Absent on the server means Balance.
    @State private var optimizeFor: OptimizeFor = .balance
    /// Run pinned tasks elsewhere. Absent on the server means off.
    @State private var relaxPins = false
    @State private var editingProviders = false
    @State private var seeded = false
    @State private var period: ModelRoutingPeriod = .default
    @State private var report: SubagentRoutingReport?
    @State private var reportFailure: String?
    @State private var showsIdle = false
    /// The models whose accounts are open, by section; every model starts closed.
    @State private var open: Set<String> = []

    var body: some View {
        TeamForm {
            Section {
                Toggle(l10n.t(OrbitL10n.Settings.routeByTier), isOn: $modelRouting)
                    .settingRow("modelRouting")
                SettingChangedLineView(key: "modelRouting")
            } header: {
                VStack(alignment: .leading, spacing: 10) {
                    if showsDescription {
                        Text(l10n.t(OrbitL10n.Settings.modelRoutingDescription))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(.secondary)
                            .textCase(nil)
                    }
                    RunnerSectionHeader(l10n.t(OrbitL10n.Settings.modelRoutingSectionRouting))
                }
            } footer: {
                Text(l10n.t(OrbitL10n.Settings.routeByTierFull)).routingHint()
            }
            // Only Route by tier reads it, so it shows only while that is on (owner, 2026-11-20).
            if modelRouting {
                Section {
                    Picker(l10n.t(OrbitL10n.Settings.optimizeFor), selection: $optimizeFor) {
                        ForEach(OptimizeFor.allCases) { Text($0.label(l10n: l10n)).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .settingRow("optimizeFor")
                    SettingChangedLineView(key: "optimizeFor")
                } footer: {
                    Text(l10n.t(OrbitL10n.Settings.optimizeForDescription)).routingHint()
                }
            }
            Section {
                Toggle(SettingsCopy.runPinnedElsewhere, isOn: $relaxPins)
                    .settingRow("relaxBlockedPins")
                SettingChangedLineView(key: "relaxBlockedPins")
            } footer: {
                Text(SettingsCopy.runPinnedElsewhereHint).routingHint()
            }
            if let agents = model.agents {
                Section {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(SubagentSettings.accountProvidersTitle)
                            Text(SubagentSettings.accountProvidersLine(
                                agents.subagentTiers?.providers,
                                blocked: model.user?.preferences?.subagentBlockedProviders ?? []))
                                .font(.orbitLabel)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 8)
                        Button(SubagentSettings.edit) { editingProviders = true }
                            .buttonStyle(.bordered)
                            .disabled(agents.subagentTiers?.providers == nil)
                            .accessibilityIdentifier("modelRouting.subagentProviders")
                            .sheet(isPresented: $editingProviders) {
                                SubagentProvidersSheet(agents: agents)
                            }
                    }
                    .settingRow("subagentBlockedProviders")
                    SettingChangedLineView(key: "subagentBlockedProviders")
                }
            }
            models
        }
        .formStyle(.grouped)
        .orbitRevealSurface()
        .settingsAnchorScroll()
        .navigationTitle(l10n.t(OrbitL10n.Settings.pageModelRouting))
        .onAppear(perform: seed)
        .onChange(of: modelRouting) { _, value in
            guard (model.user?.preferences?.smartModelSelection ?? true) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(modelRouting: value)) }
        }
        .onChange(of: optimizeFor) { _, value in
            guard OptimizeFor(stored: model.user?.preferences?.optimizeFor) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(optimizeFor: value.rawValue)) }
        }
        .onChange(of: relaxPins) { _, value in
            let saved = model.user?.preferences?.relaxBlockedPins ?? false
            guard saved != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(relaxBlockedPins: value)) }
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
        relaxPins = p?.relaxBlockedPins == true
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
            Picker(l10n.t(OrbitL10n.Settings.modelRoutingPeriod), selection: $period) {
                ForEach(ModelRoutingPeriod.allCases) { Text($0.label(l10n: l10n)).tag($0) }
            }
            .accessibilityIdentifier("modelRouting.period")
            if loaded { ModelRoutingColumnHeads() }
            if let failure = reportFailure ?? (agents?.subagentTiersFailed == true ? l10n.t(OrbitL10n.Settings.subagentsProvidersLoadFailed) : nil) {
                HStack {
                    Text(ModelRouting.loadFailed(failure, l10n: l10n)).foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    Button(l10n.t(OrbitL10n.Common.retry)) {
                        Task {
                            await agents?.loadSubagentTiers()
                            await loadReport()
                        }
                    }
                }
            } else if report == nil || agents?.subagentTiers == nil {
                ProgressView().frame(maxWidth: .infinity)
            } else if sections.isEmpty, report?.subagents.isEmpty != false {
                Text(ModelRouting.nothingRan(period, l10n: l10n)).foregroundStyle(.secondary)
            }
        } header: {
            RunnerSectionHeader(l10n.t(OrbitL10n.Settings.modelRoutingSectionModels))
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
                            Text(ModelRouting.noTierNoRuns(rows.idle.count, open: showsIdle, l10n: l10n))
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
                    case .tiered:    RunnerSectionHeader(l10n.t(OrbitL10n.Settings.modelRoutingRoutedByTier))
                    case .named:     RunnerSectionHeader(l10n.t(OrbitL10n.Settings.modelRoutingCalledByName))
                    case .notRouted: RunnerSectionHeader(l10n.t(OrbitL10n.Settings.modelRoutingNotRouted))
                    case .idle:      EmptyView()
                    }
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        if part == .named { Text(l10n.t(OrbitL10n.Settings.modelRoutingCalledByNameNote)) }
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
            Text(l10n.t(OrbitL10n.Settings.modelRoutingSubagentsFoot))
            Text(l10n.t(OrbitL10n.Settings.subagentsQualityFoot))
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
    @Environment(\.l10n) private var l10n

    var body: some View {
        HStack(spacing: 10) {
            Text(l10n.t(OrbitL10n.Settings.modelRoutingColModel)).frame(maxWidth: .infinity, alignment: .leading)
            Text(l10n.t(OrbitL10n.Settings.modelRoutingColTier)).frame(width: ModelRoutingColumns.tier, alignment: .leading)
            #if !os(iOS)
            Text(l10n.t(OrbitL10n.Settings.modelRoutingColQuality)).frame(width: ModelRoutingColumns.quality, alignment: .leading)
            #endif
            Text(l10n.t(OrbitL10n.Settings.modelRoutingColPrice)).frame(width: ModelRoutingColumns.price, alignment: .trailing)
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
    @Environment(\.l10n) private var l10n

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            #if os(iOS)
            // A phone, as Android's row (d462b3f916): the name on its own line, whole; under it the provider or account
            // count, Tier and Price; then the Quality line. There is no Quality column.
            VStack(alignment: .leading, spacing: 2) {
                nameCell.frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 10) {
                    Text(ModelRouting.accountsText(block, l10n: l10n))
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
                    Text(ModelRouting.accountsText(block, l10n: l10n)).foregroundStyle(.secondary).lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                tierCell.frame(width: ModelRoutingColumns.tier, alignment: .leading)
                qualityCell.frame(width: ModelRoutingColumns.quality, alignment: .leading)
                priceCell
            }
            #endif
            Group {
                if kind == .tiers, let flag = ModelRouting.flag(block, l10n: l10n) {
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
            let text = ModelRouting.blockTierText(block, l10n: l10n)
            let varies = l10n.t(OrbitL10n.Settings.subagentsVaries)
            Text(text).foregroundStyle(text == varies || text == "—" ? .secondary : .primary)
        }
    }

    @ViewBuilder private var priceCell: some View {
        if let single = block.single {
            ModelPriceCell(account: single)
        } else {
            let text = ModelRouting.blockPriceText(block, l10n: l10n)
            let varies = l10n.t(OrbitL10n.Settings.subagentsVaries)
            Text(text)
                .monospacedDigit()
                .foregroundStyle(text == varies || text == "—" ? .secondary : .primary)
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
    @Environment(\.l10n) private var l10n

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
                if kind == .tiers, let flag = ModelRouting.flag(account, l10n: l10n) {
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
    @Environment(\.l10n) private var l10n

    var body: some View {
        Group {
            if let provider = account.provider, let model = account.model {
                Text(SubagentSettings.priceText(model, billing: provider.billing, l10n: l10n))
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
    @Environment(\.l10n) private var l10n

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
            Text(l10n.t(OrbitL10n.Settings.modelRoutingColRanAt)).foregroundStyle(.secondary)
            ranAt
        }
        .fixedSize()
    }

    @ViewBuilder private var totals: some View {
        if runs.figures.runs > 0 {
            Text([l10n.t(OrbitL10n.Settings.modelRoutingRunsCount, ["count": .number(runs.figures.runs)]),
                  l10n.t(OrbitL10n.Settings.modelRoutingFiguresDone, ["done": .text(ModelRouting.doneText(runs.figures))]),
                  ModelRouting.rowCostText(runs.figures)].joined(separator: " · "))
                .monospacedDigit()
                .fixedSize()
        }
    }

    @ViewBuilder private var ranAt: some View {
        switch kind {
        case .named:     Text(l10n.t(OrbitL10n.Settings.modelRoutingNamed)).foregroundStyle(.secondary)
        case .notRouted: Text(l10n.t(OrbitL10n.Settings.modelRoutingNotRouted)).foregroundStyle(.secondary)
        case .tiers:
            if runs.figures.runs == 0 || runs.tiers.isEmpty {
                Text(l10n.t(OrbitL10n.Settings.modelRoutingNoRuns)).foregroundStyle(.secondary)
            } else {
                tiersText
                .monospacedDigit()
                .accessibilityLabel(l10n.t(OrbitL10n.Settings.modelRoutingBarAriaLabel, ["label": .text(runs.tiers.map {
                    $0.outside
                        ? l10n.t(OrbitL10n.Settings.modelRoutingBarSegmentOutside, ["tier": .text($0.tier), "runs": .number($0.figures.runs)])
                        : "\($0.tier) \($0.figures.runs)"
                }.joined(separator: ", "))]))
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
        return text ?? Text(l10n.t(OrbitL10n.Settings.modelRoutingNoRuns))
    }
}

/// A model's Tier cell: the tier it is routed at — a menu where the owner may set it — and the Yours tag on one they set.
/// A Mac has room for the mark of a tier performance set beside it; a phone draws it on a line of its own under the row.
struct ModelTierCell: View {
    let agents: AgentsModel
    let provider: ProviderTierRow
    let model: ProviderModelTier
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n

    var body: some View {
        HStack(spacing: 6) {
            control
            if SubagentSettings.showsYours(model) {
                // A tier the owner set (board 2026-11-20).
                Text(l10n.t(OrbitL10n.Settings.subagentsYours))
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
        let text = Text(SubagentSettings.modelTierText(model, l10n: l10n))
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
                        OrbitMenuAction(l10n.t(OrbitL10n.Common.clear), systemImage: "trash", role: .destructive) {
                            write(path, nil)
                        }
                    }
                }
            } label: { _ in
                #if os(macOS)
                // The web's words (`.model-tiers-set`): the tier underlined with a dashed rule in its own colour, a click
                // opening the tier menu.
                text
                    .lineLimit(2)
                    .padding(.bottom, 1)
                    .overlay(alignment: .bottom) {
                        TierUnderline()
                            .stroke(style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
                            .foregroundStyle(SubagentSettings.tierIsInherited(model) || SubagentSettings.tierIsUnset(model.levels)
                                ? Color.orange : OrbitTokens.Palette.text1)
                            .frame(height: 1)
                    }
                    .contentShape(Rectangle())
                #else
                HStack(spacing: 3) {
                    text
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                }
                #endif
            }
            #if os(macOS)
            .fixedSize()
            .help(l10n.t(OrbitL10n.Settings.subagentsTierOfHelp, ["model": .text(model.model)]))
            #else
            .fixedSize(horizontal: false, vertical: true)
            #endif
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

#if os(macOS)
/// The dashed rule under a tier the owner may set (web `border-bottom: 1px dashed currentColor`).
private struct TierUnderline: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        return path
    }
}
#endif

/// The mark of each tier performance set on a model (docs/model-tier-adaptive-design.md §7.6), a line apiece; nothing
/// for a model without one.
struct ModelLearnedMarks: View {
    let model: ProviderModelTier
    @Environment(\.l10n) private var l10n

    var body: some View {
        let texts = SubagentSettings.learnedTexts(model, l10n: l10n)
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

#if os(macOS)
// MARK: - The Mac's Settings page, as the web's (ModelRoutingPage.tsx)

/// Settings → Providers → Model routing on the Mac: the web's page. A Routing card (Route by tier, Optimize For while it
/// is on, Run pinned tasks elsewhere), then Models with its Period and Agent filters, the SubAgents and Workflows tabs
/// with their counts, and each one's table. The iPhone keeps `ModelRoutingPage`'s grouped form.
struct SettingsMacRoutingPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    enum ReportView: Hashable { case subagents, workflows }
    /// The Agent filter's value for every workspace: a public id is never this word (web `ALL_AGENTS`).
    private static let allAgents = "all"

    @State private var modelRouting = true
    @State private var optimizeFor: OptimizeFor = .balance
    /// Run pinned tasks elsewhere. Absent on the server means off.
    @State private var relaxPins = false
    @State private var editingProviders = false
    @State private var seeded = false
    @State private var period: ModelRoutingPeriod = .default
    @State private var agentID = SettingsMacRoutingPage.allAgents
    @State private var view: ReportView = .subagents
    @State private var report: SubagentRoutingReport?
    @State private var reportFailure: String?
    /// How many task runs went to a subscription behind pace; nil until read, and when it can't be.
    @State private var quotaPaceRuns: Int?
    @State private var showsIdle = false
    @State private var open: Set<String> = []

    private struct ReportKey: Hashable { let period: ModelRoutingPeriod; let agentID: String }

    var body: some View {
        SettingsMacPageBody {
            routing
            models
        }
        .settingsAnchorScroll()
        .onAppear(perform: seed)
        .onChange(of: modelRouting) { _, value in
            guard (model.user?.preferences?.smartModelSelection ?? true) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(modelRouting: value)) }
        }
        .onChange(of: optimizeFor) { _, value in
            guard OptimizeFor(stored: model.user?.preferences?.optimizeFor) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(optimizeFor: value.rawValue)) }
        }
        .onChange(of: relaxPins) { _, value in
            guard (model.user?.preferences?.relaxBlockedPins ?? false) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(relaxBlockedPins: value)) }
        }
        .task { await model.agents?.loadSubagentTiers() }
        .task(id: ReportKey(period: period, agentID: agentID)) { await loadReport() }
        .task(id: ReportKey(period: period, agentID: agentID)) { await loadQuotaPace() }
    }

    private func seed() {
        guard !seeded else { return }
        seeded = true
        let p = model.user?.preferences
        modelRouting = p?.smartModelSelection ?? true
        optimizeFor = OptimizeFor(stored: p?.optimizeFor)
        relaxPins = p?.relaxBlockedPins == true
    }

    private func loadReport() async {
        guard let agents = model.agents else { return }
        do {
            report = try await agents.subagentRoutingReport(period, agentID: agentID == Self.allAgents ? nil : agentID)
            reportFailure = nil
        } catch is CancellationError {
        } catch {
            reportFailure = APIClient.failureReason(error)
        }
    }

    private func loadQuotaPace() async {
        quotaPaceRuns = nil
        guard let agents = model.agents else { return }
        let report = try? await agents.taskRoutingReport(period, agentID: agentID == Self.allAgents ? nil : agentID)
        guard !Task.isCancelled else { return }
        quotaPaceRuns = report?.quotaPaceRuns
    }

    // MARK: Routing

    private var routing: some View {
        SettingsMacSection(title: l10n.t(OrbitL10n.Settings.modelRoutingSectionRouting)) {
            SettingsMacCard {
                SettingsMacRow(title: l10n.t(OrbitL10n.Settings.routeByTier), description: l10n.t(OrbitL10n.Settings.routeByTierShort), first: true) {
                    SettingsMacSwitch(label: l10n.t(OrbitL10n.Settings.routeByTier), isOn: $modelRouting)
                }
                .help(l10n.t(OrbitL10n.Settings.routeByTierFull))
                .settingRow("modelRouting")
                // Only Route by tier reads it, so it shows only while that is on (owner, 2026-11-20).
                if modelRouting {
                    SettingsMacRow(title: l10n.t(OrbitL10n.Settings.optimizeFor), description: l10n.t(OrbitL10n.Settings.optimizeForDescription)) {
                        MacSegmented(options: OptimizeFor.allCases.map { MacSegmented<OptimizeFor>.Option(value: $0, label: $0.label(l10n: l10n)) },
                                     selection: optimizeFor) { optimizeFor = $0 }
                            .fixedSize()
                            .accessibilityLabel(l10n.t(OrbitL10n.Settings.optimizeFor))
                    }
                    .help(l10n.t(OrbitL10n.Settings.optimizeForFull))
                    .settingRow("optimizeFor")
                }
                SettingsMacRow(title: l10n.t(OrbitL10n.Settings.runPinnedElsewhere), description: l10n.t(OrbitL10n.Settings.runPinnedElsewhereDescription)) {
                    SettingsMacSwitch(label: l10n.t(OrbitL10n.Settings.runPinnedElsewhere), isOn: $relaxPins)
                }
                .settingRow("relaxBlockedPins")
                if let agents = model.agents {
                    let blocked = model.user?.preferences?.subagentBlockedProviders ?? []
                    SettingsMacRow(title: SubagentSettings.accountProvidersTitle,
                                   description: SubagentSettings.accountProvidersLine(agents.subagentTiers?.providers, blocked: blocked)) {
                        Button(SubagentSettings.edit) { editingProviders = true }
                            .buttonStyle(MacWebButtonStyle())
                            .disabled(agents.subagentTiers?.providers == nil)
                            .sheet(isPresented: $editingProviders) { SubagentProvidersSheet(agents: agents) }
                    }
                    .settingRow("subagentBlockedProviders")
                }
            }
        }
    }

    // MARK: Models

    private var models: some View {
        let subagents = report?.subagents ?? []
        let workflows = report?.workflows ?? []
        return SettingsMacSection(title: l10n.t(OrbitL10n.Settings.modelRoutingSectionModels), action: AnyView(filters)) {
            if let quotaPaceRuns {
                // Web `.routing-report-pace`: its 13 pt lines are 21 pt apart.
                Text(ModelRouting.quotaPaceSentence(runs: quotaPaceRuns, period: period, l10n: l10n))
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .lineSpacing(5)
                    .padding(.vertical, 2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            SettingsMacTabs(tabs: [(ReportView.subagents, l10n.t(OrbitL10n.Settings.modelRoutingTabSubagents), subagents.reduce(0) { $0 + $1.runs }),
                                   (ReportView.workflows, l10n.t(OrbitL10n.Settings.modelRoutingTabWorkflows), workflows.reduce(0) { $0 + $1.runs })],
                            selection: $view)
                .padding(.bottom, 4)
            panel
        }
    }

    private var filters: some View {
        let workspaces = model.agents?.items ?? []
        return HStack(spacing: 8) {
            MacWebSelect(label: l10n.t(OrbitL10n.Settings.modelRoutingPeriod),
                         options: ModelRoutingPeriod.allCases.map { MacWebSelect<ModelRoutingPeriod>.Option(value: $0, label: $0.label(l10n: l10n)) },
                         selection: $period)
                .accessibilityIdentifier("modelRouting.period")
            MacWebSelect(label: l10n.t(OrbitL10n.Settings.modelRoutingAgent),
                         options: [MacWebSelect<String>.Option(value: Self.allAgents, label: l10n.t(OrbitL10n.Settings.modelRoutingAllAgents))]
                             + workspaces.map { MacWebSelect<String>.Option(value: $0.id, label: $0.name) },
                         selection: $agentID)
                .accessibilityIdentifier("modelRouting.agent")
        }
    }

    @ViewBuilder private var panel: some View {
        let agents = model.agents
        if let failure = reportFailure ?? (view == .subagents && agents?.subagentTiersFailed == true ? l10n.t(OrbitL10n.Settings.subagentsProvidersLoadFailed) : nil) {
            HStack(spacing: 8) {
                Text(ModelRouting.loadFailed(failure, l10n: l10n)).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
                Button(l10n.t(OrbitL10n.Common.retry)) {
                    Task {
                        await agents?.loadSubagentTiers()
                        await loadReport()
                        await loadQuotaPace()
                    }
                }
                .buttonStyle(MacWebButtonStyle(small: true))
            }
            .frame(maxWidth: .infinity).padding(.vertical, 24)
        } else if report == nil || (view == .subagents && agents?.subagentTiers == nil) {
            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 24)
        } else if let report, let agents {
            switch view {
            case .subagents: subagentsView(report, agents)
            case .workflows: workflowsView(report.workflows)
            }
        }
    }

    private func empty(_ text: String) -> some View {
        Text(text)
            .font(.orbitSubtext)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 24)
    }

    // MARK: SubAgents

    @ViewBuilder private func subagentsView(_ report: SubagentRoutingReport, _ agents: AgentsModel) -> some View {
        let groups = report.subagents
        let sections = ModelRouting.sections(agents.subagentTiers?.providers ?? [], groups)
        if groups.isEmpty && sections.tiered.isEmpty && sections.idle.isEmpty {
            empty(ModelRouting.nothingRan(period, l10n: l10n))
        } else {
            VStack(alignment: .leading, spacing: 10) {
                if groups.isEmpty {
                    Text(ModelRouting.nothingRan(period, l10n: l10n)).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
                } else {
                    totals(groups, sections)
                }
                RoutingMacTable(columns: RoutingMacColumns.models(l10n: l10n)) {
                    if !sections.tiered.isEmpty { band(l10n.t(OrbitL10n.Settings.modelRoutingRoutedByTier)) }
                    blocks(sections.tiered, agents, kind: .tiers, section: "tiered")
                    if !sections.named.isEmpty { band(l10n.t(OrbitL10n.Settings.modelRoutingCalledByName), note: l10n.t(OrbitL10n.Settings.modelRoutingCalledByNameNote)) }
                    blocks(sections.named, agents, kind: .named, section: "named")
                    if !sections.notRouted.isEmpty { band(l10n.t(OrbitL10n.Settings.modelRoutingNotRouted)) }
                    blocks(sections.notRouted, agents, kind: .notRouted, section: "not-routed")
                    if !sections.idle.isEmpty {
                        Button { showsIdle.toggle() } label: {
                            Text(ModelRouting.noTierNoRuns(sections.idle.count, open: showsIdle, l10n: l10n).uppercased())
                                .font(.orbitLabel.weight(.semibold)).kerning(0.4)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 10).padding(.vertical, 8)
                                .background(OrbitTokens.Palette.bgSunken)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("modelRouting.idle")
                        if showsIdle { blocks(sections.idle, agents, kind: .tiers, section: "idle") }
                    }
                }
                foot(l10n.t(OrbitL10n.Settings.modelRoutingSubagentsFoot))
                foot(l10n.t(OrbitL10n.Settings.subagentsQualityFoot))
            }
        }
    }

    private func boldSegments(_ key: String, _ args: [String: OrbitL10n.Argument]) -> Text {
        l10n.segments(key, args).reduce(Text("")) { acc, seg in
            switch seg {
            case .text(let s): return acc + Text(s)
            case .tag(_, let children):
                let inner = children.map { if case .text(let v) = $0 { return v } else { return "" } }.joined()
                return acc + Text(inner).bold()
            }
        }
    }

    /// `12 runs, 3 of them workflow calls · 75% done · 1 moved on · 20% without a size · 1 model ran outside its tier`.
    private func totals(_ groups: [SubagentReportGroup], _ sections: RoutingSections) -> some View {
        let runs = groups.reduce(0) { $0 + $1.runs }
        let calls = groups.reduce(0) { $0 + $1.workflowCalls }
        let done = ModelRouting.percent(groups.reduce(0) { $0 + $1.done }, groups.reduce(0) { $0 + $1.ended })
        let routed = groups.filter { $0.tier != "named" && $0.tier != "not-routed" }.reduce(0) { $0 + $1.runs }
        let noSize = ModelRouting.percent(groups.reduce(0) { $0 + $1.noSize }, routed)
        let movedOn = groups.reduce(0) { $0 + $1.movedOn }
        let outside = sections.tiered.filter { $0.outsideRuns > 0 }.count
        var line = Text(l10n.t(OrbitL10n.Settings.modelRoutingRunsCount, ["count": .number(runs)])).bold()
        if calls > 0 { line = line + Text(", " + l10n.t(OrbitL10n.Settings.modelRoutingWorkflowCallsOfThem, ["count": .number(calls)])) }
        if let done { line = line + Text(" · ") + boldSegments(OrbitL10n.Settings.modelRoutingDonePercentRich, ["percent": .number(done)]) }
        line = line + Text(" · " + l10n.t(OrbitL10n.Settings.modelRoutingMovedOnCount, ["count": .number(movedOn)]))
        if let noSize { line = line + Text(" · " + l10n.t(OrbitL10n.Settings.modelRoutingWithoutSizePercent, ["percent": .number(noSize)])) }
        if outside > 0 {
            line = line + Text(" · ") + Text(l10n.t(OrbitL10n.Settings.modelRoutingModelsOutsideTier, ["count": .number(outside)]))
                .foregroundStyle(Color.orange)
        }
        return line.font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
    }

    /// A section's band across the table (web `.model-routing-section`): its name in small capitals, and its note.
    private func band(_ title: String, note: String? = nil) -> some View {
        HStack(spacing: 8) {
            Text(title.uppercased()).font(.orbitLabel.weight(.semibold)).kerning(0.4).foregroundStyle(OrbitTokens.Palette.text2)
            if let note { Text(note).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(OrbitTokens.Palette.bgSunken)
    }

    @ViewBuilder private func blocks(_ blocks: [RoutingModelBlock], _ agents: AgentsModel, kind: ModelRoutingBlockRow.Kind,
                                     section: String) -> some View {
        ForEach(blocks) { block in
            let key = section + ":" + block.key
            let isOpen = open.contains(key)
            RoutingMacModelRow(agents: agents, block: block, kind: kind, isOpen: isOpen) {
                if isOpen { open.remove(key) } else { open.insert(key) }
            }
            if block.single == nil, isOpen {
                ForEach(block.accounts) { RoutingMacAccountRow(agents: agents, account: $0, kind: kind) }
            }
        }
    }

    // MARK: Workflows

    @ViewBuilder private func workflowsView(_ groups: [WorkflowReportGroup]) -> some View {
        if groups.isEmpty {
            empty(ModelRouting.noWorkflowsRan(period, l10n: l10n))
        } else {
            let runs = groups.reduce(0) { $0 + $1.runs }
            let calls = groups.reduce(0) { $0 + $1.calls }
            let failed = groups.reduce(0) { $0 + $1.failedCalls }
            let cost = groups.reduce(0) { $0 + $1.costUsd }
            VStack(alignment: .leading, spacing: 10) {
                boldSegments(OrbitL10n.Settings.modelRoutingWorkflowsTotals, [
                    "runs": .text(l10n.t(OrbitL10n.Settings.modelRoutingRunsCount, ["count": .number(runs)])),
                    "workflows": .text(l10n.t(OrbitL10n.Settings.modelRoutingWorkflowsCount, ["count": .number(groups.count)])),
                    "calls": .text(l10n.t(OrbitL10n.Settings.modelRoutingCallsCount, ["count": .number(calls)])),
                    "failed": .number(failed),
                    "cost": .text(ModelRouting.costText(cost)),
                ])
                    .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2)
                RoutingMacTable(columns: RoutingMacColumns.workflows(l10n: l10n)) {
                    ForEach(groups) { group in
                        HStack(alignment: .top, spacing: RoutingMacColumns.gap) {
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Text(group.name).font(.orbitTableCell.weight(.medium)).foregroundStyle(OrbitTokens.Palette.text1)
                                    if group.running > 0 {
                                        Text(l10n.t(OrbitL10n.Settings.modelRoutingRunningCount, ["count": .number(group.running)])).font(.orbitBadge).foregroundStyle(OrbitTokens.Palette.brand)
                                            .padding(.horizontal, 6).padding(.vertical, 1)
                                            .background(OrbitTokens.Palette.brandTint, in: Capsule())
                                    }
                                }
                                if let description = group.description, !description.isEmpty {
                                    Text(description).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3).lineLimit(2)
                                }
                            }
                            .settingsMacColumn(nil)
                            number("\(group.runs)", RoutingMacColumns.num)
                            number("\(group.calls)", RoutingMacColumns.num)
                            number("\(group.failedCalls)", RoutingMacColumns.num,
                                   tone: group.failedCalls > 0 ? OrbitTokens.Palette.errorSolid : OrbitTokens.Palette.text3)
                            number(ModelRouting.costText(group.costUsd), 72)
                            number(Self.durationText(group.durationP50Ms), 80)
                        }
                        .settingsMacTableRow()
                    }
                }
                foot(l10n.t(OrbitL10n.Settings.modelRoutingWorkflowsFoot))
            }
        }
    }

    private func number(_ text: String, _ width: CGFloat, tone: Color = OrbitTokens.Palette.text1) -> some View {
        Text(text).font(.orbitTableCell).monospacedDigit().foregroundStyle(tone).frame(width: width, alignment: .trailing)
    }

    /// The median run's length (web `durationText`, the wiki's duration words): `—` when none ended.
    static func durationText(_ ms: Double?) -> String {
        guard let ms else { return "—" }
        let s = max(0, Int(ms / 1000))
        if s < 60 { return "\(s)s" }
        if s < 3600 { return s % 60 == 0 ? "\(s / 60)m" : "\(s / 60)m \(s % 60)s" }
        if s < 86_400 { return (s % 3600) / 60 == 0 ? "\(s / 3600)h" : "\(s / 3600)h \((s % 3600) / 60)m" }
        return (s % 86_400) / 3600 == 0 ? "\(s / 86_400)d" : "\(s / 86_400)d \((s % 86_400) / 3600)h"
    }

    private func foot(_ text: String) -> some View {
        Text(text).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3).fixedSize(horizontal: false, vertical: true)
    }
}

/// The routing tables' frame (web `.routing-report-table`): grey heads, numbers right-aligned, then the rows, framed;
/// it scrolls sideways when the page is narrower than its columns.
private struct RoutingMacTable<Rows: View>: View {
    let columns: [RoutingMacColumn]
    @ViewBuilder let rows: Rows

    private var minimumWidth: CGFloat {
        columns.reduce(24 + CGFloat(columns.count - 1) * RoutingMacColumns.gap) { $0 + ($1.width ?? 160) }
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            // The ideal width is the minimum, so the table takes the column whenever its columns fit, not only when
            // every model name would fit untruncated.
            table.frame(minWidth: minimumWidth, idealWidth: minimumWidth, maxWidth: .infinity, alignment: .leading)
            ScrollView(.horizontal) { table.frame(width: minimumWidth) }
        }
    }

    private var table: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: RoutingMacColumns.gap) {
                ForEach(Array(columns.enumerated()), id: \.offset) { _, column in
                    Text(column.title)
                        .font(.orbitLabel.weight(.medium))
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .lineLimit(1)
                        .frame(width: column.width, alignment: column.trailing ? .trailing : .leading)
                        .frame(maxWidth: column.width == nil ? .infinity : nil, alignment: .leading)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            rows
        }
        // The web's table has no frame: its head, its bands and its row lines are all it draws.
        .background(OrbitTokens.Palette.bgBase)
    }
}

/// A routing table's column head: its words, its width (nil takes the room left) and whether it holds numbers.
private struct RoutingMacColumn {
    let title: String
    let width: CGFloat?
    var trailing = false
}

private enum RoutingMacColumns {
    // Narrow enough that the table fits the 1100 window's column unscrolled, as the web's auto layout does, with room
    // left for a model's name and its provider whole ("Claude Sonnet 5.5  Claude Code").
    static let tier: CGFloat = 104
    static let quality: CGFloat = 84
    /// ModelPriceCell's own width: it sets its words at its right edge, so a narrower column pushes them into Ran at.
    static let price: CGFloat = 96
    static let ranAt: CGFloat = 58
    static let num: CGFloat = 40
    /// The room between two columns.
    static let gap: CGFloat = 10

    static func models(l10n: OrbitL10n) -> [RoutingMacColumn] {
        [RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColModel), width: nil),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColTier), width: tier),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColQuality), width: quality),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColPrice), width: price),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColRanAt), width: ranAt),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColRuns), width: num, trailing: true),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColDone), width: num, trailing: true)]
    }

    static func workflows(l10n: OrbitL10n) -> [RoutingMacColumn] {
        [RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColWorkflow), width: nil),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColRuns), width: num, trailing: true),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColCalls), width: num, trailing: true),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColFailed), width: num, trailing: true),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColCost), width: 72, trailing: true),
         RoutingMacColumn(title: l10n.t(OrbitL10n.Settings.modelRoutingColDuration), width: 80, trailing: true)]
    }
}

/// One model as a row of the web's table: its name and provider (or account count), Tier, Quality, Price, Ran at, Runs
/// and Done, the outside-tier flag under the name.
private struct RoutingMacModelRow: View {
    let agents: AgentsModel
    let block: RoutingModelBlock
    let kind: ModelRoutingBlockRow.Kind
    let isOpen: Bool
    let toggle: () -> Void
    @Environment(\.l10n) private var l10n

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: RoutingMacColumns.gap) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    // The model's name keeps its room; the provider beside it gives way first.
                    name.layoutPriority(1)
                    Text(block.single.map { $0.providerLabel ?? "" } ?? l10n.t(OrbitL10n.Settings.modelRoutingAccountsCount, ["count": .number(block.accounts.count)]))
                        .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3).lineLimit(1)
                }
                if kind == .tiers, let flag = ModelRouting.flag(block, l10n: l10n) {
                    Text(flag).font(.orbitLabel).foregroundStyle(Color.orange).padding(.leading, 16)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Group {
                if let single = block.single, let provider = single.provider, let model = single.model {
                    ModelTierCell(agents: agents, provider: provider, model: model)
                } else {
                    RoutingMacBlockText(text: ModelRouting.blockTierText(block, l10n: l10n))
                }
            }
            .frame(width: RoutingMacColumns.tier, alignment: .leading)
            Group {
                if let quality = block.quality { ModelQualityCell(quality: quality) } else { Text("—").foregroundStyle(OrbitTokens.Palette.text3) }
            }
            .frame(width: RoutingMacColumns.quality, alignment: .leading)
            Group {
                if let single = block.single {
                    ModelPriceCell(account: single)
                } else {
                    RoutingMacBlockText(text: ModelRouting.blockPriceText(block, l10n: l10n))
                }
            }
            .frame(width: RoutingMacColumns.price, alignment: .leading)
            RoutingMacRunCells(runs: block, kind: kind)
        }
        .font(.orbitTableCell)
        .lineLimit(1)
        .settingsMacTableRow()
    }

    @ViewBuilder private var name: some View {
        let label = HStack(spacing: 4) {
            Text(isOpen ? "▾" : "▸").foregroundStyle(OrbitTokens.Palette.text3).opacity(block.single == nil ? 1 : 0)
            Text(block.modelLabel).font(.orbitInlineCode).foregroundStyle(OrbitTokens.Palette.text1).truncationMode(.middle)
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
}

/// What a model on several accounts reads in Tier or Price: the one value they share, or Varies, muted as the web's
/// `.model-tiers-muted` draws it (12, in --text-2).
private struct RoutingMacBlockText: View {
    let text: String
    @Environment(\.l10n) private var l10n

    var body: some View {
        let varies = l10n.t(OrbitL10n.Settings.subagentsVaries)
        Text(text)
            .font(text == varies ? .orbitLabel : .orbitTableCell)
            .foregroundStyle(text == varies ? OrbitTokens.Palette.text2
                : text == "—" ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
    }
}

/// One account of an open model: its provider under the name, its own tier, price and runs.
private struct RoutingMacAccountRow: View {
    let agents: AgentsModel
    let account: RoutingModelRow
    let kind: ModelRoutingBlockRow.Kind
    @Environment(\.l10n) private var l10n

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: RoutingMacColumns.gap) {
            VStack(alignment: .leading, spacing: 2) {
                Text(account.providerLabel ?? "—").foregroundStyle(OrbitTokens.Palette.text2)
                if kind == .tiers, let flag = ModelRouting.flag(account, l10n: l10n) {
                    Text(flag).font(.orbitLabel).foregroundStyle(Color.orange)
                }
            }
            .padding(.leading, 28)
            .frame(maxWidth: .infinity, alignment: .leading)
            Group {
                if let provider = account.provider, let model = account.model {
                    ModelTierCell(agents: agents, provider: provider, model: model)
                } else {
                    Text("—").foregroundStyle(OrbitTokens.Palette.text3)
                }
            }
            .frame(width: RoutingMacColumns.tier, alignment: .leading)
            Color.clear.frame(width: RoutingMacColumns.quality, height: 1)
            ModelPriceCell(account: account).frame(width: RoutingMacColumns.price, alignment: .leading)
            RoutingMacRunCells(runs: account, kind: kind)
        }
        .font(.orbitTableCell)
        .lineLimit(1)
        .settingsMacTableRow()
    }
}

/// Ran at, Runs and Done (web `RunCells`): the tiers its runs went to (`S 3 · L 1`, outside its tier in orange), or the
/// section's word.
private struct RoutingMacRunCells<Runs: RoutingRuns>: View {
    let runs: Runs
    let kind: ModelRoutingBlockRow.Kind
    @Environment(\.l10n) private var l10n

    /// `S 3 · L 1`, a tier the model is not set to now in orange.
    private var tiersText: Text {
        var text = Text("")
        for (index, tier) in runs.tiers.enumerated() {
            if index > 0 { text = text + Text(" · ").foregroundStyle(OrbitTokens.Palette.text3) }
            text = text + Text("\(tier.tier) \(tier.figures.runs)")
                .foregroundStyle(tier.outside ? Color.orange : OrbitTokens.Palette.text1)
        }
        return text
    }

    var body: some View {
        let done = ModelRouting.percent(runs.figures.done, runs.figures.ended)
        Group {
            switch kind {
            case .named: Text(l10n.t(OrbitL10n.Settings.modelRoutingNamed)).foregroundStyle(OrbitTokens.Palette.text3)
            case .notRouted: Text(l10n.t(OrbitL10n.Settings.modelRoutingNotRouted)).foregroundStyle(OrbitTokens.Palette.text3)
            case .tiers:
                if runs.figures.runs == 0 || runs.tiers.isEmpty {
                    Text(l10n.t(OrbitL10n.Settings.modelRoutingNoRuns)).foregroundStyle(OrbitTokens.Palette.text3)
                } else {
                    tiersText.monospacedDigit()
                }
            }
        }
        .frame(width: RoutingMacColumns.ranAt, alignment: .leading)
        Text("\(runs.figures.runs)").monospacedDigit()
            .foregroundStyle(runs.figures.runs == 0 ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
            .frame(width: RoutingMacColumns.num, alignment: .trailing)
        Text(done.map { "\($0)%" } ?? "—").monospacedDigit()
            .foregroundStyle(done == nil ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
            .frame(width: RoutingMacColumns.num, alignment: .trailing)
    }
}
#endif
