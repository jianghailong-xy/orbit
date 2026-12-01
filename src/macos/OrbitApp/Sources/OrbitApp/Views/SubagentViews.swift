import SwiftUI
import OrbitKit

// SubAgents (docs/subagent-design.md §7, board docs/mocks/subagent/05.png, its Workflows row from board
// docs/mocks/subagent-workflow part 5): an Agent's SubAgents group, the provider list it opens, and the
// Infrastructure page's Model tiers table. Words and rules are OrbitKit's `SubagentSettings`.

/// An Agent's SubAgents group. The workspace fields are the form's working copy, written by Done with the
/// rest; the blocked providers are the account's, written as each switch moves (the sheet).
struct SubagentSettingsSection: View {
    let agents: AgentsModel
    @Binding var enabled: Bool
    @Binding var workflowsEnabled: Bool
    @Binding var maxRunning: Int
    @Environment(AppModel.self) private var app
    @State private var editingProviders = false

    private var blocked: [String] { app.user?.preferences?.subagentBlockedProviders ?? [] }

    var body: some View {
        Section(SubagentSettings.groupTitle) {
            Toggle(isOn: $enabled) {
                SubagentRowLabel(title: SubagentSettings.enabledTitle, detail: SubagentSettings.enabledDetail)
            }

            // It follows SubAgents: off and not to be turned on while SubAgents is off (SubagentSettings.workflowsOn).
            Toggle(isOn: Binding(
                get: { SubagentSettings.workflowsOn(subagentsEnabled: enabled, workflowsEnabled: workflowsEnabled) },
                set: { workflowsEnabled = $0 }
            )) {
                SubagentRowLabel(title: SubagentSettings.workflowsTitle, detail: SubagentSettings.workflowsDetail)
            }
            .disabled(!enabled)
            .accessibilityIdentifier("subagents.workflows")

            HStack(spacing: 12) {
                SubagentRowLabel(title: SubagentSettings.providers, detail: SubagentSettings.providersDetail)
                Spacer(minLength: 8)
                Button {
                    editingProviders = true
                } label: {
                    Text(agents.subagentTiers.map {
                        SubagentSettings.providersButton($0.providers, blocked: blocked)
                    } ?? SubagentSettings.edit)
                    .monospacedDigit()
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("subagents.providers")
                // On the button, not the Section: a Section hands its modifiers to every row, and four
                // sheets on one binding present none.
                .sheet(isPresented: $editingProviders) {
                    SubagentProvidersSheet(agents: agents)
                }
                .task { if agents.subagentTiers == nil { await agents.loadSubagentTiers() } }
            }

            Stepper(value: $maxRunning, in: SubagentSettings.maxRunningRange) {
                HStack {
                    SubagentRowLabel(title: SubagentSettings.runningAtOnce,
                                     detail: SubagentSettings.runningAtOnceDetail)
                    Spacer(minLength: 8)
                    Text("\(maxRunning)").monospacedDigit()
                }
            }
        }
    }
}

private struct SubagentRowLabel: View {
    let title: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
            Text(detail)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// Every provider, each with a switch: on, SubAgents may use it. A switch writes the account's whole
/// blocked list at once (PATCH /users/me/preferences `subagentBlockedProviders`).
struct SubagentProvidersSheet: View {
    let agents: AgentsModel
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var blocked: [String] = []

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if let tiers = agents.subagentTiers {
                        ForEach(tiers.providers) { provider in
                            Toggle(isOn: binding(provider.slug)) {
                                HStack(spacing: 12) {
                                    ProviderMark(provider: provider.slug, size: 26, label: provider.label)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(provider.label)
                                        if provider.label != provider.slug {
                                            Text(provider.slug)
                                                .font(.orbitListSubtitle)
                                                .foregroundStyle(.secondary)
                                        }
                                    }
                                }
                            }
                        }
                    } else if agents.subagentTiersFailed {
                        Text(SubagentSettings.providersLoadFailed).foregroundStyle(.secondary)
                    } else {
                        ProgressView()
                    }
                } footer: {
                    Text(SubagentSettings.providersDetail)
                }
            }
            .formStyle(.grouped)
            .navigationTitle(SubagentSettings.providers)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .onAppear { blocked = app.user?.preferences?.subagentBlockedProviders ?? [] }
        .task { if agents.subagentTiers == nil { await agents.loadSubagentTiers() } }
    }

    private func binding(_ slug: String) -> Binding<Bool> {
        Binding(
            get: { !blocked.contains(slug) },
            set: { allowed in
                blocked = SubagentSettings.blocked(blocked, slug: slug, allowed: allowed)
                let list = blocked
                Task { await app.savePreferences(UpdatePreferencesRequest(subagentBlockedProviders: list)) }
            }
        )
    }
}

// MARK: - Model tiers

/// The Infrastructure page's Model tiers: each provider's models with the tier SubAgents route them by and
/// their output price. A model of the owner's own key with no catalogue tier takes one here.
struct InfrastructureModelTiersSection: View {
    let agents: AgentsModel
    @Environment(AppModel.self) private var app
    /// The models whose accounts are open; every model starts closed.
    @State private var open: Set<String> = []

    var body: some View {
        let providers = SubagentSettings.tableProviders(agents.subagentTiers?.providers ?? [])
        Section {
            if agents.subagentTiers == nil {
                if agents.subagentTiersFailed {
                    Text(SubagentSettings.providersLoadFailed).foregroundStyle(.secondary)
                } else {
                    ProgressView()
                }
            } else {
                columnHeads
                // One row per model, by name (as web's Model routing); a model on several accounts opens to a row each.
                ForEach(SubagentSettings.tableModels(providers)) { block in
                    modelRow(block)
                    if block.single == nil, open.contains(block.key) {
                        ForEach(block.accounts) { account in accountRow(account) }
                    }
                }
            }
        } header: {
            RunnerSectionHeader(SubagentSettings.modelTiers)
                // On the header, not the Section, which would hand it to every row.
                .task { await agents.loadSubagentTiers() }
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                Text(SubagentSettings.tiersFooter)
                Text(SubagentSettings.qualityFooter)
            }
        }
    }

    #if os(macOS)
    /// Wide enough for "Older · uses claude-opus-5-5": a Mac pop-up button title cannot wrap, so it would be cut.
    private static let tierWidth: CGFloat = 230
    #else
    /// A phone wraps a longer value inside this width.
    private static let tierWidth: CGFloat = 110
    #endif

    /// The room the open/closed chevron takes; a model that does not open keeps it, so every name lines up.
    private static let chevronWidth: CGFloat = 14

    private var columnHeads: some View {
        HStack(spacing: 10) {
            Text(SubagentSettings.columnModel).frame(maxWidth: .infinity, alignment: .leading)
            Text(SubagentSettings.columnTier).frame(width: Self.tierWidth, alignment: .leading)
            #if !os(iOS)
            Text(SubagentSettings.columnQuality).frame(width: 250, alignment: .leading)
            #endif
            Text(SubagentSettings.columnPrice).frame(width: 96, alignment: .trailing)
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
    }

    /// A model: its name, its provider (or how many accounts list it), Tier, Quality and Price. With one account its tier
    /// is that account's, a menu where the owner may set it; with several, Tier and Price are theirs when they agree,
    /// else "Varies", and a tap on the name opens a row per account.
    @ViewBuilder private func modelRow(_ block: ModelTierBlock) -> some View {
        #if os(iOS)
        // A phone has no Quality column: the provider and the Quality line run under the name.
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 10) {
                nameCell(block).frame(maxWidth: .infinity, alignment: .leading)
                blockTierCell(block).frame(width: Self.tierWidth, alignment: .leading)
                blockPriceCell(block)
            }
            Group {
                Text(SubagentSettings.accountsText(block)).foregroundStyle(.secondary).lineLimit(1)
                ModelQualityCell(quality: block.accounts[0].model.quality)
            }
            .font(.orbitListSubtitle)
            .padding(.leading, Self.chevronWidth + 4)
        }
        #else
        HStack(spacing: 10) {
            HStack(spacing: 6) {
                nameCell(block)
                Text(SubagentSettings.accountsText(block)).foregroundStyle(.secondary).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            blockTierCell(block).frame(width: Self.tierWidth, alignment: .leading)
            ModelQualityCell(quality: block.accounts[0].model.quality).frame(width: 250, alignment: .leading)
            blockPriceCell(block)
        }
        #endif
    }

    /// The chevron and the model's name: a button that opens its accounts when it has several.
    @ViewBuilder private func nameCell(_ block: ModelTierBlock) -> some View {
        let isOpen = open.contains(block.key)
        let label = HStack(spacing: 4) {
            Image(systemName: isOpen ? "chevron.down" : "chevron.right")
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .frame(width: Self.chevronWidth)
                .opacity(block.single == nil ? 1 : 0)
            Text(block.name)
                .font(.body.monospaced())
                .lineLimit(1)
                .truncationMode(.middle)
        }
        if block.single == nil {
            Button {
                if isOpen { open.remove(block.key) } else { open.insert(block.key) }
            } label: { label.contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .accessibilityValue(isOpen ? "Expanded" : "Collapsed")
            .accessibilityIdentifier("model.\(block.key)")
        } else {
            label
        }
    }

    @ViewBuilder private func blockTierCell(_ block: ModelTierBlock) -> some View {
        if let single = block.single {
            tierCell(single.provider, single.model)
        } else {
            let text = SubagentSettings.blockTierText(block)
            Text(text).foregroundStyle(text == SubagentSettings.varies ? .secondary : .primary)
        }
    }

    @ViewBuilder private func blockPriceCell(_ block: ModelTierBlock) -> some View {
        if let single = block.single {
            priceCell(single.provider, single.model)
        } else {
            let text = SubagentSettings.blockPriceText(block)
            Text(text)
                .monospacedDigit()
                .foregroundStyle(text == SubagentSettings.varies ? .secondary : .primary)
                .frame(width: 96, alignment: .trailing)
        }
    }

    /// One account of an open model: its provider, indented under the name, its own tier (a menu where the owner may
    /// set it) and its price.
    private func accountRow(_ account: ModelTierBlock.Account) -> some View {
        HStack(spacing: 10) {
            Text(account.provider.label)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .padding(.leading, Self.chevronWidth + 4 + 16)
                .frame(maxWidth: .infinity, alignment: .leading)
            tierCell(account.provider, account.model).frame(width: Self.tierWidth, alignment: .leading)
            #if !os(iOS)
            Color.clear.frame(width: 250, height: 1)
            #endif
            priceCell(account.provider, account.model)
        }
    }

    private func priceCell(_ provider: ProviderTierRow, _ model: ProviderModelTier) -> some View {
        Text(SubagentSettings.priceText(model, billing: provider.billing))
            .monospacedDigit()
            .foregroundStyle(model.outputPricePerMTok == nil ? .secondary : .primary)
            .frame(width: 96, alignment: .trailing)
    }

    @ViewBuilder private func tierCell(_ provider: ProviderTierRow, _ model: ProviderModelTier) -> some View {
        HStack(spacing: 6) {
            tierControl(provider, model)
            if SubagentSettings.showsYours(model) {
                // A tier the owner set (board 2026-11-20).
                Text(SubagentSettings.yours)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 5)
                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.secondary.opacity(0.35)))
                    .fixedSize()
            }
        }
    }

    @ViewBuilder private func tierControl(_ provider: ProviderTierRow, _ model: ProviderModelTier) -> some View {
        let text = Text(SubagentSettings.modelTierText(model))
            .foregroundStyle(SubagentSettings.tierIsOlder(model) ? Color.secondary
                : SubagentSettings.tierIsUnset(model.levels) ? Color.orange : Color.primary)
            // "Older · uses <model>" is longer than the 110-point Tier column: it wraps there.
            .multilineTextAlignment(.leading)
        if let path = SubagentSettings.tierPath(provider, model) {
            Menu {
                ForEach(SubagentSettings.tiers, id: \.self) { tier in
                    Button(tier) { write(path, model.model, tier) }
                }
                if SubagentSettings.menuOffersClear(provider, model) {
                    Button(SubagentSettings.clear, role: .destructive) { write(path, model.model, nil) }
                }
            } label: {
                HStack(spacing: 3) {
                    text
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                }
            }
            .menuStyle(.button)
            .buttonStyle(.borderless)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("tier.\(provider.slug).\(model.model)")
        } else {
            text
        }
    }

    private func write(_ path: String, _ model: String, _ tier: String?) {
        Task {
            if let failure = await agents.setModelTier(path: path, model: model, tier: tier) {
                app.showToast(failure, tone: .error)
            }
        }
    }
}

/// A model's Quality cell (docs/subagent-design.md §7.1), on one line as web draws it (SubagentSettings.qualitySummary):
/// the figures there are, "Not enough data" or "No runs yet". Both lines in full and who rated are its tooltip on the
/// Mac and a popover a tap opens on the phone.
struct ModelQualityCell: View {
    let quality: ModelQuality
    @State private var showsDetail = false

    var body: some View {
        let summary = SubagentSettings.qualitySummary(quality)
        let text = Text(summary.text)
            .monospacedDigit()
            .foregroundStyle(summary.muted ? .secondary : .primary)
            .lineLimit(1)
        if let detail = summary.detail {
            #if os(iOS)
            text
                .contentShape(Rectangle())
                .onTapGesture { showsDetail.toggle() }
                .accessibilityHint(detail)
                .popover(isPresented: $showsDetail) {
                    Text(detail)
                        .font(.orbitListSubtitle)
                        .padding(10)
                        .presentationCompactAdaptation(.popover)
                }
            #else
            text.help(detail)
            #endif
        } else {
            text
        }
    }
}
