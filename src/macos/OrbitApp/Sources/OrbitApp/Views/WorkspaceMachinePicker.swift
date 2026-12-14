import SwiftUI
import OrbitKit

struct WorkspaceMachinePicker: View {
    let console: ConsoleModel
    let workspace: Agent
    let agents: AgentsModel
    @Environment(AppModel.self) private var app
    @State private var adding = false

    private struct Query: Equatable {
        let workspace: Agent
        let parameters: [String: String]
    }

    var body: some View {
        let query = Query(workspace: workspace, parameters: console.placementParameters)
        VStack(alignment: .leading, spacing: 4) {
            if workspace.hasNoMachines {
                Text("No machines attached. Add a machine to start new sessions in this workspace.")
                Button("Add a machine") { adding = true }
            } else if let machines = workspace.machines, machines.count > 1 {
                Menu {
                    Button("Auto (priority order)") { choose(nil) }
                    ForEach(machines) { machine in
                        Button { choose(machine.id) } label: {
                            Text(machine.name)
                            Text(detail(machine))
                        }
                    }
                } label: {
                    let automatic = console.automaticMachine.map { "Auto · \($0.name)" } ?? "Auto"
                    Label(console.explicitMachine?.name ?? automatic, systemImage: "desktopcomputer")
                }
                .fixedSize()
                .accessibilityLabel("Machine")
            }
            if console.explicitMachine == nil, let refusal = console.machinePreview?.message {
                Text(refusal).foregroundStyle(.secondary)
            }
        }
        .font(.orbitLabel)
        .frame(maxWidth: .infinity, alignment: .leading)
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

    private func choose(_ id: String?) {
        console.selectMachine(id, runners: agents.runnerRows)
    }

    private func detail(_ machine: WorkspaceMachine) -> String {
        let row = agents.runnerRow(machine.runnerId) ?? machine.runner
        let presence = ManagedRunnerLogic.row(runnerID: machine.runnerId, status: app.managedRunner?.status)?.label
            ?? (row.map(AgentListLogic.isOnline) == true ? "Online" : "Offline")
        let reason = console.machinePreview?.machines?.first { $0.machineId == machine.id }?.reason
        let mode = machine.schedulingMode == "MANUAL" ? "Manual only" : nil
        let clone = machine.cloneState == "FAILED" ? "Clone failed" : machine.cloneState == "CLONING" ? "Cloning" : nil
        return [presence, clone, mode, reason].compactMap { $0 }.joined(separator: " · ")
    }
}
