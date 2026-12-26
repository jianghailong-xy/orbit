import SwiftUI
import OrbitKit

// SubAgents (docs/subagent-design.md §7, board docs/mocks/subagent/05.png, its Workflows row from board
// docs/mocks/subagent-workflow part 5): an Agent's SubAgents group, the provider list it opens, and the Quality cell
// the Model routing page draws (`ModelRoutingViews.swift`). Words and rules are OrbitKit's `SubagentSettings`.

/// An Agent's SubAgents group. The workspace fields are the form's working copy, written by Done with the
/// rest; the blocked providers are the account's, written as each switch moves (the sheet).
struct SubagentSettingsSection: View {
    let agents: AgentsModel
    @Binding var enabled: Bool
    @Binding var workflowsEnabled: Bool
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @State private var editingProviders = false

    private var blocked: [String] { app.user?.preferences?.subagentBlockedProviders ?? [] }

    var body: some View {
        Section(l10n.t(OrbitL10n.Settings.subagentsGroup)) {
            Toggle(isOn: $enabled) {
                SubagentRowLabel(title: l10n.t(OrbitL10n.Settings.subagentsGroup),
                                 detail: l10n.t(OrbitL10n.Settings.subagentsEnabledDetail))
            }

            // It follows SubAgents: off and not to be turned on while SubAgents is off (SubagentSettings.workflowsOn).
            Toggle(isOn: Binding(
                get: { SubagentSettings.workflowsOn(subagentsEnabled: enabled, workflowsEnabled: workflowsEnabled) },
                set: { workflowsEnabled = $0 }
            )) {
                // Under SubAgents (board docs/mocks/workspace-settings-redesign), and saying why while it is off.
                SubagentRowLabel(title: "↳ " + l10n.t(OrbitL10n.Settings.subagentsWorkflows),
                                 detail: l10n.t(enabled ? OrbitL10n.Settings.subagentsWorkflowsDetail : OrbitL10n.Settings.subagentsWorkflowsNeedsSubagents))
            }
            .disabled(!enabled)
            .padding(.leading, 16)
            .accessibilityIdentifier("subagents.workflows")

            HStack(spacing: 12) {
                SubagentRowLabel(title: l10n.t(OrbitL10n.Settings.subagentsProviders),
                                 detail: SubagentSettings.providersLine(agents.subagentTiers?.providers, blocked: blocked, l10n: l10n))
                Spacer(minLength: 8)
                Button(l10n.t(OrbitL10n.Common.edit)) { editingProviders = true }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("subagents.providers")
                    // On the button, not the Section: a Section hands its modifiers to every row, and four
                    // sheets on one binding present none.
                    .sheet(isPresented: $editingProviders) {
                        SubagentProvidersSheet(agents: agents)
                    }
                    .task { if agents.subagentTiers == nil { await agents.loadSubagentTiers() } }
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
    @Environment(\.l10n) private var l10n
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
                        Text(l10n.t(OrbitL10n.Settings.subagentsProvidersLoadFailed)).foregroundStyle(.secondary)
                    } else {
                        ProgressView()
                    }
                } footer: {
                    Text(l10n.t(OrbitL10n.Settings.subagentsProvidersDetail))
                }
            }
            .formStyle(.grouped)
            .navigationTitle(l10n.t(OrbitL10n.Settings.subagentsProviders))
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }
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

// MARK: - Quality

/// A model's Quality cell (docs/subagent-design.md §7.1), on one line as web draws it (SubagentSettings.qualitySummary):
/// the figures there are, "Not enough data" or "No runs yet". Both lines in full and who rated are its tooltip on the
/// Mac and a popover a tap opens on the phone.
struct ModelQualityCell: View {
    let quality: ModelQuality
    @Environment(\.l10n) private var l10n
    @State private var showsDetail = false

    var body: some View {
        let summary = SubagentSettings.qualitySummary(quality, l10n: l10n)
        let text = Text(summary.text)
            .monospacedDigit()
            #if os(macOS)
            // The web's `.model-tiers-muted` as it draws: 12, in --text-2.
            .font(summary.muted ? .orbitLabel : .orbitTableCell)
            .foregroundStyle(summary.muted ? OrbitTokens.Palette.text2 : Color.primary)
            #else
            .foregroundStyle(summary.muted ? .secondary : .primary)
            #endif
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
