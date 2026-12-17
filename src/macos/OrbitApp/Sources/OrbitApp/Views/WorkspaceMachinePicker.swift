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
            if let machines = workspace.machines, machines.count > 1 {
                Menu {
                    Button { choose(nil) } label: {
                        Text("Pick for me")
                        if let autoDetail = copy.autoDetail { Text(autoDetail) }
                    }
                    ForEach(machines) { machine in
                        Button { choose(machine.id) } label: {
                            Text(machine.name)
                            Text(copy.detail(machine))
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        if inHero && !copy.noMachineReady {
                            Text("Runs on").foregroundStyle(pillQuiet)
                        }
                        Image(systemName: copy.noMachineReady ? "exclamationmark.triangle" : "desktopcomputer")
                            .foregroundStyle(copy.noMachineReady ? pillWarning : pillQuiet)
                        Text(copy.label)
                            .foregroundStyle(copy.noMachineReady ? pillWarning : pillText)
                        if console.explicitMachine != nil {
                            Image(systemName: "pin.fill")
                                .font(.orbitMicroLabel)
                                .foregroundStyle(pillQuiet)
                        }
                        if inHero {
                            Image(systemName: "chevron.down")
                                .font(pillChevron)
                                .foregroundStyle(pillQuiet)
                        }
                    }
                }
                .fixedSize()
                .accessibilityLabel(copy.accessibility)
            }
            // Why no machine can be picked, as a line: the iPhone only. The Mac says it on the pill's tooltip and its
            // Pick for me row, as the web does.
            if console.explicitMachine == nil, let refusal = console.machinePreview?.message {
                Text(refusal).foregroundStyle(.secondary)
                    .multilineTextAlignment(inHero ? .center : .leading)
            }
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
    private var pillWarning: Color { .orange }
    private var pillText: Color { .primary }
    private var pillQuiet: Color { .secondary }
    private var pillChevron: Font { .caption2.weight(.medium) }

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
                .frame(maxWidth: 224)
                .background(
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(isOpen ? OrbitTokens.Palette.fillMuted
                              : (hovering ? OrbitTokens.Palette.bgHover : Color.clear))
                )
                .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                .onHover { hovering = $0 }
            }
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

    var label: String {
        console.explicitMachine?.name ?? console.automaticMachine?.name ?? "No machine ready"
    }

    var accessibility: String {
        if let explicit = console.explicitMachine { return "Runs on \(explicit.name), pinned" }
        if let automatic = console.automaticMachine { return "Runs on \(automatic.name), picked automatically" }
        return "No machine ready. Choose a machine"
    }

    var help: String {
        if let explicit = console.explicitMachine { return "Runs on \(explicit.name), pinned to this machine." }
        if let automatic = console.automaticMachine {
            return "Runs on \(automatic.name). Orbit picks the first ready machine for this model; choose one to pin it."
        }
        return console.machinePreview?.message ?? "No machine ready. Choose a machine to run this session on."
    }

    var autoDetail: String? {
        if let refusal = console.machinePreview?.message { return refusal }
        return console.automaticMachine.map { "Now: \($0.name) · first ready machine in priority order" }
    }

    func detail(_ machine: WorkspaceMachine) -> String {
        let row = agents.runnerRow(machine.runnerId) ?? machine.runner
        let presence = ManagedRunnerLogic.row(runnerID: machine.runnerId, status: app.managedRunner?.status)?.label
            ?? (row.map(AgentListLogic.isOnline) == true ? "Online" : "Offline")
        let reason = console.machinePreview?.machines?.first { $0.machineId == machine.id }?.reason
        let mode = machine.schedulingMode == "MANUAL" ? "Manual only" : nil
        let clone = machine.cloneState == "FAILED" ? "Clone failed" : machine.cloneState == "CLONING" ? "Cloning" : nil
        return [presence, clone, mode, reason].compactMap { $0 }.joined(separator: " · ")
    }
}
