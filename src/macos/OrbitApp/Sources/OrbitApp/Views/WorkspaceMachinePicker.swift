import SwiftUI
import OrbitKit

struct WorkspaceMachinePicker: View {
    let console: ConsoleModel
    let workspace: Agent
    let agents: AgentsModel
    /// On iOS the new-session hero draws it centred under the place pill, as "Runs on <machine>"
    /// (docs/mocks/ios-machine-picker, option A); elsewhere it sits above the composer. On the Mac the pill
    /// itself is `ComposerMachinePill`, in the composer's toolbar; this view keeps the no-machine notice and the read.
    var inHero = false
    @Environment(AppModel.self) private var app
    @State private var adding = false
    #if os(iOS)
    @State private var choosingMachine = false
    #endif

    private struct Query: Equatable {
        let workspace: Agent
        let parameters: [String: String]
    }

    var body: some View {
        let query = Query(workspace: workspace, parameters: console.placementParameters)
        VStack(alignment: inHero ? .center : .leading, spacing: 4) {
            if workspace.hasNoMachines {
                Text("No machines attached. Add a machine to start new sessions in this workspace.")
                    .multilineTextAlignment(inHero ? .center : .leading)
                Button("Add a machine") { adding = true }
            }
            #if os(iOS)
            iosPlacement
            #endif
        }
        .font(.orbitLabel)
        .frame(maxWidth: .infinity, alignment: inHero ? .center : .leading)
        .sheet(isPresented: $adding) { WorkspaceAttachSheet(agents: agents, workspaceID: workspace.id) }
        .task(id: query) {
            console.updatePlacement(for: workspace, runners: agents.runnerRows)
            guard let machines = workspace.machines, !machines.isEmpty,
                  machines.count > 1 || !query.parameters.isEmpty else { return }
            while !Task.isCancelled {
                await console.refreshMachinePreview(for: workspace.id, parameters: query.parameters, agents: agents)
                await VisibilityGate.app.pause(60)
            }
        }
    }

    #if os(iOS)
    /// The machine sits under the place chip as a quiet line that opens the Run on sheet
    /// ("Pick for me · <machine>" when automatic, "<machine> 📌" when pinned, with a Full badge when
    /// all slots on the automatic pick are busy). The same line and sheet serve wiki chat and the
    /// states where the hero gives way to the pending bubble or status cards.
    @ViewBuilder
    private var iosPlacement: some View {
        if let machines = workspace.machines, machines.count > 1 {
            Button { choosingMachine = true } label: {
                HStack(spacing: 6) {
                    Image(systemName: machineIcon)
                        .font(.orbitLabel.weight(.medium))
                        .foregroundStyle(lineInk)
                    Text(copy.iosLabel)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .foregroundStyle(copy.noMachineReady ? pillWarning : pillText)
                    if console.explicitMachine != nil {
                        Image(systemName: "pin.fill")
                            .font(.orbitMeta.weight(.medium))
                            .foregroundStyle(lineInk)
                    }
                    if copy.full != nil {
                        Text(WorkspaceMachinePickerCopy.fullBadge)
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(pillWarning)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(pillWarning.opacity(0.14),
                                        in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                    }
                    Image(systemName: "chevron.down")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(lineInk)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(copy.accessibility)
            .accessibilityHint("Opens machine choices")
            .sheet(isPresented: $choosingMachine) {
                WorkspaceRunOnSheet(console: console, workspace: workspace, agents: agents,
                                    managed: app.managedRunner?.status) { id in
                    choose(id)
                }
            }
        }
        // Why no machine can be picked, as a line: the iPhone only. The Mac says it on the pill's tooltip and its
        // Pick for me row, as the web does.
        if console.explicitMachine == nil, let refusal = console.machinePreview?.message {
            Text(refusal).foregroundStyle(.secondary)
                .multilineTextAlignment(inHero ? .center : .leading)
        }
    }

    private var machineIcon: String {
        copy.noMachineReady ? "exclamationmark.triangle" : "desktopcomputer"
    }

    private var lineInk: Color { copy.noMachineReady ? pillWarning : pillQuiet }
    private var pillWarning: Color { .orange }
    private var pillText: Color { .primary }
    private var pillQuiet: Color { .secondary }
    private var copy: MachinePillCopy { MachinePillCopy(console: console, agents: agents, app: app) }

    private func choose(_ id: String?) {
        console.selectMachine(id, runners: agents.runnerRows)
    }
    #endif
}

#if os(macOS)
/// The machine pill in the composer's toolbar, after the mode (web parity: `ComposerMachinePicker`, a
/// `.composer-pill` between the Mode pill and the spacer): borderless, a faint fill on hover, a chevron.
/// `WorkspaceMachinePicker` above the box keeps only the notices and the placement read.
struct ComposerMachinePill: View {
    let console: ConsoleModel
    let workspace: Agent
    let agents: AgentsModel
    @Environment(AppModel.self) private var app
    @State private var hovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        if let machines = workspace.machines, machines.count > 1 {
            let copy = MachinePillCopy(console: console, agents: agents, app: app)
            OrbitMenu(side: .top, align: .leading, minWidth: 210, maxWidth: 352, wrapLabels: true) {
                OrbitMenuSection {
                    OrbitMenuAction("Pick for me", subtitle: copy.autoDetail,
                                    selected: console.explicitMachine == nil) { choose(nil) }
                    for machine in machines {
                        OrbitMenuAction(machine.name, subtitle: copy.detail(machine),
                                        selected: console.explicitMachine?.id == machine.id) { choose(machine.id) }
                    }
                }
            } label: { isOpen in
                MaxWidthLayout(maxWidth: 224) {
                    HStack(spacing: 5) {
                        Image(systemName: copy.noMachineReady ? "exclamationmark.triangle" : "desktopcomputer")
                            .foregroundStyle(copy.noMachineReady ? OrbitTokens.Palette.warning : OrbitTokens.Palette.text3)
                        Text(copy.label)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .foregroundStyle(copy.noMachineReady ? OrbitTokens.Palette.warning : OrbitTokens.Palette.text2)
                        if console.explicitMachine != nil {
                            Image(systemName: "pin.fill")
                                .font(.orbitMicroLabel)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                        }
                        Image(systemName: "chevron.down")
                            .font(.orbitChevron)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                    // The Mode pill's own padding and fill: both are `.composer-pill`s on the web.
                    .padding(.horizontal, 13)
                    .padding(.vertical, 4)
                    .background(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(isOpen ? OrbitTokens.Palette.fillMuted
                                  : ((hovering || isFocused) ? OrbitTokens.Palette.bgHover : Color.clear))
                    )
                    .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .onHover { hovering = $0 }
                }
            }
            .focused($isFocused)
            // The toolbar's HStack uses 8pt spacing, while web's `.composer-toolbar` uses `gap: 4px`.
            .padding(.leading, -4)
            .accessibilityLabel(copy.accessibility)
            .help(copy.help)
            // After the model's 1: on a full row the model keeps its name longest, then the machine's.
            .layoutPriority(0.75)
        }
    }

    private func choose(_ id: String?) {
        console.selectMachine(id, runners: agents.runnerRows)
    }
}

/// CSS `max-width`: hugs its child's natural width and caps it at `maxWidth` instead of
/// expanding to fill the cap as SwiftUI's `.frame(maxWidth:)` does.
private struct MaxWidthLayout: Layout {
    let maxWidth: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let child = subviews.first else { return .zero }
        let capped = ProposedViewSize(
            width: proposal.width.map { min($0, maxWidth) } ?? maxWidth,
            height: proposal.height
        )
        return child.sizeThatFits(capped)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, anchor: .topLeading,
                              proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
    }
}
#endif

/// The machine pill's words, shared by the Mac toolbar pill and the iPhone's (web: `ComposerMachinePicker`).
@MainActor
private struct MachinePillCopy {
    let console: ConsoleModel
    let agents: AgentsModel
    let app: AppModel

    /// The pill names the machine itself — the permission mode beside it already says Auto (Fable review, 2026-12-15).
    /// Pinned and automatic both name a machine, so the pin glyph tells them apart; with none ready the pill warns.
    var noMachineReady: Bool {
        console.explicitMachine == nil && console.automaticMachine == nil
    }

    var full: WorkspaceMachinePreview.SlotUse? {
        WorkspaceMachinePickerCopy.activeFull(explicit: console.explicitMachine, automatic: console.automaticMachine,
                                              preview: console.machinePreview)
    }

    var label: String {
        console.explicitMachine?.name ?? console.automaticMachine?.name ?? WorkspaceMachinePickerCopy.noMachineReady
    }

    var iosLabel: String {
        WorkspaceMachinePickerCopy.iosLabel(explicit: console.explicitMachine, automatic: console.automaticMachine)
    }

    var accessibility: String {
        WorkspaceMachinePickerCopy.accessibility(explicit: console.explicitMachine,
                                                 automatic: console.automaticMachine, full: full)
    }

    var help: String {
        if let explicit = console.explicitMachine { return "Runs on \(explicit.name), pinned to this machine." }
        if let automatic = console.automaticMachine {
            if let full {
                return "Runs on \(automatic.name). All \(full.total) slots are busy, so this session waits for one. No other machine can take it; open the menu to see why."
            }
            return "Runs on \(automatic.name). Orbit picks the first ready machine for this model; choose one to pin it."
        }
        return console.machinePreview?.message ?? "No machine ready. Choose a machine to run this session on."
    }

    var autoDetail: String? {
        WorkspaceMachinePickerCopy.autoDetail(automatic: console.automaticMachine, preview: console.machinePreview,
                                              full: full)
    }

    func detail(_ machine: WorkspaceMachine) -> String {
        let row = agents.runnerRow(machine.runnerId) ?? machine.runner
        let presence = ManagedRunnerLogic.row(runnerID: machine.runnerId, status: app.managedRunner?.status)?.label
            ?? (row.map(AgentListLogic.isOnline) == true ? "Online" : "Offline")
        return WorkspaceMachinePickerCopy.machineDetail(machine: machine, presence: presence,
                                                        automatic: console.automaticMachine,
                                                        preview: console.machinePreview, full: full)
    }
}

#if os(iOS)
/// The "Run on" sheet on iOS (iOS machine picker board, direction A frame 3): Pick for me with the
/// current recommendation, then the machines under "Pin for this session". Rows carry the same live
/// detail the menu does; offline machines stay listed, dimmed and pinnable.
private struct WorkspaceRunOnSheet: View {
    let console: ConsoleModel
    let workspace: Agent
    let agents: AgentsModel
    let managed: ManagedRunnerStatus?
    let onPick: (String?) -> Void
    @Environment(\.dismiss) private var dismiss

    private var machines: [WorkspaceMachine] { workspace.machines ?? [] }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Text("Run on").font(.headline)
                Spacer()
            }
            .overlay(alignment: .trailing) {
                Button { dismiss() } label: {
                    Image(systemName: "xmark")
                        .font(.orbitLabel.weight(.semibold))
                        .frame(width: 28, height: 28)
                        .background(Color.secondary.opacity(0.14), in: Circle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .accessibilityLabel("Close")
            }
            .padding(.horizontal, 18)
            .padding(.top, 18)
            .padding(.bottom, 10)

            ScrollView {
                VStack(spacing: 0) {
                    autoRow
                    Text("Pin for this session")
                        .font(.caption2.weight(.semibold))
                        .tracking(0.6)
                        .textCase(.uppercase)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 20)
                        .padding(.top, 18)
                        .padding(.bottom, 6)
                    ForEach(machines) { machine in
                        machineRow(machine)
                    }
                    Text("Choosing a machine pins this session to it. Orbit tries the machines in the order set under Workspace → Machines.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 22)
                        .padding(.top, 16)
                        .padding(.bottom, 12)
                }
                .padding(.horizontal, 8)
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var full: WorkspaceMachinePreview.SlotUse? {
        WorkspaceMachinePickerCopy.activeFull(explicit: console.explicitMachine, automatic: console.automaticMachine,
                                              preview: console.machinePreview)
    }

    private var autoDetail: String? {
        WorkspaceMachinePickerCopy.autoDetail(automatic: console.automaticMachine, preview: console.machinePreview,
                                              full: full)
    }

    private var automaticSelected: Bool { console.explicitMachine == nil }

    private var autoRow: some View {
        Button { onPick(nil); dismiss() } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Pick for me")
                        .font(.body.weight(automaticSelected ? .semibold : .regular))
                        .foregroundStyle(.primary)
                    if let autoDetail {
                        Text(autoDetail)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 8)
                if automaticSelected { selectedCheck }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(automaticSelected ? Color.primary.opacity(0.06) : Color.clear,
                        in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(automaticSelected ? .isSelected : [])
    }

    private func machineRow(_ machine: WorkspaceMachine) -> some View {
        let selected = console.explicitMachine?.id == machine.id
        return Button { onPick(machine.id); dismiss() } label: {
            HStack(spacing: 12) {
                if let runner = agents.runnerRow(machine.runnerId) ?? machine.runner {
                    MachineOSMark(runner: runner).frame(width: 22)
                } else {
                    Image(systemName: "desktopcomputer")
                        .foregroundStyle(.secondary)
                        .frame(width: 22)
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(machine.name)
                        .font(.body.weight(selected ? .semibold : .regular))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    HStack(spacing: 5) {
                        Circle()
                            .fill(statusColor(machine))
                            .frame(width: 6, height: 6)
                        Text(detail(machine))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 8)
                if selected { selectedCheck }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(presence(machine) == "Offline" ? 0.55 : 1)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var selectedCheck: some View {
        Image(systemName: "checkmark")
            .font(.orbitGlyph.weight(.semibold))
            .foregroundStyle(Color.accentColor)
            .accessibilityHidden(true)
    }

    private func runner(_ machine: WorkspaceMachine) -> Runner? {
        agents.runnerRow(machine.runnerId) ?? machine.runner
    }

    private func presence(_ machine: WorkspaceMachine) -> String {
        let row = runner(machine)
        return ManagedRunnerLogic.row(runnerID: machine.runnerId, status: managed)?.label
            ?? (row.map(AgentListLogic.isOnline) == true ? "Online" : "Offline")
    }

    private func detail(_ machine: WorkspaceMachine) -> String {
        WorkspaceMachinePickerCopy.machineDetail(machine: machine, presence: presence(machine),
                                                 automatic: console.automaticMachine,
                                                 preview: console.machinePreview, full: full)
    }

    private func statusColor(_ machine: WorkspaceMachine) -> Color {
        if machine.cloneState == "FAILED" { return .red }
        if machine.cloneState == "CLONING" { return .orange }
        if presence(machine) == "Offline" { return .secondary }
        return (runner(machine).map(AgentListLogic.isOnline) == true) ? .green : .secondary
    }
}
#endif
