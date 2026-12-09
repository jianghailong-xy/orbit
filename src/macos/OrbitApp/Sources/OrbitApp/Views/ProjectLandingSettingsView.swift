import SwiftUI
import OrbitKit

/// Project Settings -> `LANDING` (docs/design/agent-first-landing.md §11.1, mockup 01):
/// Target + transport chip, Into `main` `[ Automatic | Ask me ]`, editable Landing Policy card,
/// and collapsed optional `Hard guardrails` (`None ›`, D1). Zero `Escalate after` in `LANDING`.
struct ProjectLandingSettingsView: View {
    let policy: ProjectLandingPolicy?
    let integration: ProjectIntegrationView?
    let busy: Bool
    let now: Date
    let onPickTarget: () -> Void
    let onUpdatePolicy: (UpdateProjectLandingPolicyBody) async -> String?
    let onNotice: (String?) -> Void

    @State private var editingPolicy = false
    @State private var policyDraft = ""
    @State private var guardrailsExpanded = false
    @State private var requireGithubPr = false
    @State private var shellGuardrails: [ShellGuardrailDraft] = []
    @State private var newGuardrailName = ""
    @State private var newGuardrailCommand = ""

    private struct ShellGuardrailDraft: Identifiable, Equatable {
        let id = UUID()
        var name: String
        var command: String
        var cwd: String?
        var expectedExitCode: Int?
    }

    private var targetBranch: String {
        if let ref = policy?.upstreamRef, !ref.isEmpty {
            return InlineLandingCopy.shortBranch(ref)
        }
        return integration.flatMap(RunSettings.storedMainBranch) ?? RunSettings.defaultMainBranch
    }

    private var currentAuthority: LandingAuthority {
        policy?.authority ?? .askOwner
    }

    private var transportChip: String {
        LandingSettingsCopy.transportChip(policy: policy, deliveryMode: integration?.deliveryMode)
    }

    private var effectiveGuardrailCount: Int {
        policy?.effectiveHardGuardrails.count ?? 0
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            targetRow
            Divider()
            authorityRow
            Divider()
            policyCardRow
            Divider()
            hardGuardrailsRow
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("project-landing-settings")
    }

    // MARK: Target + transport badge

    private var targetRow: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                Text(LandingSettingsCopy.target)
                    .font(.orbitProse.weight(.medium))
                Spacer(minLength: 8)
                if integration?.locked == true {
                    Label(targetBranch, systemImage: "lock.fill")
                        .font(.orbitMono)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                } else {
                    Button {
                        PlatformHaptics.tap()
                        onPickTarget()
                    } label: {
                        HStack(spacing: 4) {
                            Text(targetBranch)
                                .font(.orbitMono)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Image(systemName: "chevron.down")
                                .font(.orbitMeta.weight(.semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 7))
                        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Color.secondary.opacity(0.22), lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                    .accessibilityIdentifier("landing-target-picker")
                }
                Text(transportChip)
                    .font(.orbitMeta.weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Color.secondary.opacity(0.10), in: Capsule())
                    .lineLimit(1)
                    .accessibilityIdentifier("landing-transport-badge")
            }
            Text(LandingSettingsCopy.targetHint)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Into main [ Automatic | Ask me ]

    private var authorityRow: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                Text(LandingSettingsCopy.intoTarget(targetBranch))
                    .font(.orbitProse.weight(.medium))
                Spacer(minLength: 8)
                Picker(LandingSettingsCopy.intoTarget(targetBranch), selection: Binding(
                    get: { currentAuthority },
                    set: { next in
                        guard next != currentAuthority else { return }
                        PlatformHaptics.tap()
                        Task {
                            let err = await onUpdatePolicy(UpdateProjectLandingPolicyBody(authority: next))
                            onNotice(err)
                        }
                    }
                )) {
                    Text(LandingSettingsCopy.authorityAutomatic).tag(LandingAuthority.automatic)
                    Text(LandingSettingsCopy.authorityAskMe).tag(LandingAuthority.askOwner)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .frame(maxWidth: 210)
                .disabled(busy)
                .accessibilityIdentifier("landing-authority-picker")
            }
            Text(LandingSettingsCopy.authorityHint(currentAuthority))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Editable Landing policy card

    private var policyCardRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(LandingSettingsCopy.landingPolicy)
                .font(.orbitProse.weight(.medium))

            if editingPolicy {
                VStack(alignment: .leading, spacing: 8) {
                    TextEditor(text: $policyDraft)
                        .font(.orbitProse)
                        .frame(minHeight: 110)
                        .padding(6)
                        .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: 8))
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.accentColor.opacity(0.45), lineWidth: 1))
                        .accessibilityIdentifier("landing-policy-editor")
                    HStack(spacing: 10) {
                        Button(LandingSettingsCopy.savePolicy) {
                            let trimmed = policyDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                            Task {
                                let err = await onUpdatePolicy(UpdateProjectLandingPolicyBody(policyText: trimmed))
                                onNotice(err)
                                if err == nil { editingPolicy = false }
                            }
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .disabled(busy)
                        .accessibilityIdentifier("landing-policy-save")

                        Button(LandingSettingsCopy.cancelEdit) {
                            editingPolicy = false
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(busy)
                        Spacer(minLength: 0)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    let text = policy?.policyText.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    Text(text.isEmpty ? LandingSettingsCopy.policyEmptyNote : text)
                        .font(.orbitSubtext)
                        .foregroundStyle(text.isEmpty ? .secondary : .primary)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))

                    HStack(spacing: 8) {
                        let confirmed = policy?.isConfirmed == true
                        Text(confirmed ? LandingSettingsCopy.yourPolicyBadge : LandingSettingsCopy.draftPolicyBadge)
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(confirmed ? Color.accentColor : Color.orange)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 2)
                            .background((confirmed ? Color.accentColor : Color.orange).opacity(0.12), in: Capsule())
                        if let confirmedAt = policy?.confirmedAt {
                            Text(LandingSettingsCopy.confirmed(ago: RelativeTime.ago(confirmedAt, now: now)))
                                .font(.orbitMeta)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        Button(LandingSettingsCopy.editPolicy) {
                            PlatformHaptics.tap()
                            policyDraft = policy?.policyText ?? ""
                            editingPolicy = true
                        }
                        .buttonStyle(.borderless)
                        .font(.orbitLabel.weight(.semibold))
                        .disabled(busy)
                        .accessibilityIdentifier("landing-policy-edit")
                    }
                }
            }

            Text(LandingSettingsCopy.policyWikiHint)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Collapsed optional Hard guardrails (D1)

    private var hardGuardrailsRow: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                PlatformHaptics.tap()
                withAnimation(.easeInOut(duration: 0.15)) {
                    if !guardrailsExpanded { loadGuardrailDrafts() }
                    guardrailsExpanded.toggle()
                }
            } label: {
                HStack(alignment: .center, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(LandingSettingsCopy.hardGuardrails)
                            .font(.orbitProse.weight(.medium))
                            .foregroundStyle(.primary)
                        Text(LandingSettingsCopy.hardGuardrailsHint)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 8)
                    HStack(spacing: 4) {
                        Text(LandingSettingsCopy.hardGuardrailsCount(effectiveGuardrailCount))
                            .font(.orbitSubtext.weight(.medium))
                            .foregroundStyle(.secondary)
                        Image(systemName: guardrailsExpanded ? "chevron.down" : "chevron.right")
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.secondary.opacity(0.04), in: RoundedRectangle(cornerRadius: 10))
                .overlay(
                    RoundedRectangle(cornerRadius: 10)
                        .strokeBorder(Color.secondary.opacity(0.24), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("landing-hard-guardrails-toggle")

            if guardrailsExpanded {
                guardrailsEditor
            }
        }
    }

    private var guardrailsEditor: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let legacy = policy?.legacyMergeCheckGuardrail, case let .shell(name, command, _, _) = legacy {
                VStack(alignment: .leading, spacing: 3) {
                    Text(name).font(.orbitLabel.weight(.semibold))
                    Text(command).font(.orbitMono).foregroundStyle(.secondary)
                    Text(LandingSettingsCopy.legacyGuardrailNote)
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                }
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
            }

            Toggle(isOn: $requireGithubPr) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(LandingSettingsCopy.requireGithubPr).font(.orbitSubtext.weight(.medium))
                    Text(LandingSettingsCopy.requireGithubPrHint)
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                }
            }
            .disabled(busy)

            ForEach(shellGuardrails) { item in
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.name).font(.orbitSubtext.weight(.semibold))
                        Text(item.command).font(.orbitMono).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 8)
                    Button(LandingSettingsCopy.removeGuardrail, role: .destructive) {
                        shellGuardrails.removeAll { $0.id == item.id }
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitMeta)
                    .disabled(busy)
                }
                .padding(8)
                .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(LandingSettingsCopy.addShellGuardrail)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(.secondary)
                TextField(LandingSettingsCopy.guardrailNamePlaceholder, text: $newGuardrailName)
                    .textFieldStyle(.roundedBorder)
                    .font(.orbitSubtext)
                    .disabled(busy)
                HStack(spacing: 8) {
                    TextField(LandingSettingsCopy.guardrailCommandPlaceholder, text: $newGuardrailCommand)
                        .textFieldStyle(.roundedBorder)
                        .font(.orbitMono)
                        .disabled(busy)
                    Button("Add") {
                        let name = newGuardrailName.trimmingCharacters(in: .whitespacesAndNewlines)
                        let cmd = newGuardrailCommand.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !name.isEmpty, !cmd.isEmpty else { return }
                        shellGuardrails.append(ShellGuardrailDraft(name: name, command: cmd, cwd: nil, expectedExitCode: nil))
                        newGuardrailName = ""
                        newGuardrailCommand = ""
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(busy
                              || newGuardrailName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                              || newGuardrailCommand.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }

            HStack(spacing: 10) {
                Button(LandingSettingsCopy.saveGuardrails) {
                    var specs: [HardGuardrailSpec] = []
                    if requireGithubPr { specs.append(.requireGithubPr) }
                    for item in shellGuardrails {
                        specs.append(.shell(name: item.name, command: item.command, cwd: item.cwd,
                                            expectedExitCode: item.expectedExitCode))
                    }
                    Task {
                        let err = await onUpdatePolicy(UpdateProjectLandingPolicyBody(hardGuardrails: specs))
                        onNotice(err)
                        if err == nil { guardrailsExpanded = false }
                    }
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(busy)
                .accessibilityIdentifier("landing-hard-guardrails-save")

                Button(LandingSettingsCopy.cancelEdit) {
                    guardrailsExpanded = false
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(busy)
                Spacer(minLength: 0)
            }
        }
        .padding(10)
        .background(Color.secondary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityIdentifier("landing-hard-guardrails-editor")
    }

    private func loadGuardrailDrafts() {
        let stored = policy?.hardGuardrails ?? []
        requireGithubPr = stored.contains { $0 == .requireGithubPr }
        shellGuardrails = stored.compactMap { spec in
            if case let .shell(name, command, cwd, expectedExitCode) = spec {
                return ShellGuardrailDraft(name: name, command: command, cwd: cwd, expectedExitCode: expectedExitCode)
            }
            return nil
        }
        newGuardrailName = ""
        newGuardrailCommand = ""
    }
}
