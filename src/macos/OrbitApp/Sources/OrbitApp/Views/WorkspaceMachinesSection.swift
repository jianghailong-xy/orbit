import SwiftUI
import OrbitKit

/// Shared by the workspace settings page on Mac and the workspace form on both platforms.
struct WorkspaceMachinesSection: View {
    @Environment(AppModel.self) private var app
    let agents: AgentsModel
    let workspace: Agent
    @State private var adding: Bool
    @State private var busy = false
    @State private var failure: String?

    init(agents: AgentsModel, workspace: Agent, opensAddMachine: Bool = false) {
        self.agents = agents
        self.workspace = workspace
        _adding = State(initialValue: opensAddMachine && workspace.source == "GITHUB")
    }

    private var machines: [WorkspaceMachine] { workspace.machines ?? [] }
    private var editable: Bool { workspace.source == "GITHUB" }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if editable {
                if machines.isEmpty {
                    Text("No machines attached. Add a machine to start new sessions in this workspace.")
                } else if machines.count > 1 {
                    Text("Drag to reorder. Auto uses the first eligible machine in priority order.")
                        .font(.orbitLabel).foregroundStyle(.secondary)
                }
            } else {
                Text("Local-folder workspaces run on one machine.")
                    .font(.orbitLabel).foregroundStyle(.secondary)
            }
            ForEach(machines) { machine in
                if editable && machines.count > 1 {
                    row(machine)
                        .draggable(machine.id)
                        .dropDestination(for: String.self) { ids, _ in
                            guard !busy, let id = ids.first, let from = index(of: id),
                                  let to = index(of: machine.id), from != to else { return false }
                            reorder(from: from, to: to)
                            return true
                        }
                } else {
                    row(machine)
                }
            }
            if editable {
                if machines.count == 1 {
                    Text("Cannot remove the last machine. Delete the workspace instead.")
                        .font(.orbitLabel).foregroundStyle(.secondary)
                }
                Button("Add machine") { adding = true }
                    .buttonStyle(.bordered)
            }
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .disabled(busy)
        .sheet(isPresented: $adding) {
            WorkspaceAttachSheet(agents: agents, workspaceID: workspace.id)
        }
    }

    private func row(_ machine: WorkspaceMachine) -> some View {
        let runner = agents.runnerRow(machine.runnerId) ?? machine.runner
        let presence = ManagedRunnerLogic.row(runnerID: machine.runnerId, status: app.managedRunner?.status)?.label
            ?? (runner.map(AgentListLogic.isOnline) == true ? "Online" : "Offline")
        let first = machines.first?.id == machine.id
        return VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(runner.map { RunnerPageFormat.displayName($0) } ?? machine.name).fontWeight(.semibold)
                if editable && first { Text("1st priority").font(.orbitLabel).foregroundStyle(.secondary) }
                Spacer()
                if editable, machines.count > 1, let index = index(of: machine.id) {
                    Menu {
                        Button("Move up") { reorder(from: index, to: index - 1) }.disabled(index == 0)
                        Button("Move down") { reorder(from: index, to: index + 1) }.disabled(index + 1 == machines.count)
                    } label: { Image(systemName: "line.3.horizontal") }
                    .accessibilityLabel("Reorder \(machine.name)")
                    .fixedSize()
                }
            }
            let labels = (runner?.capabilities ?? []).filter { !$0.contains("/v") && !$0.hasSuffix("-v1") }.map {
                switch $0 {
                case "os:darwin": return "macOS"
                case "os:linux": return "Linux"
                case "os:windows": return "Windows"
                case "gpu": return "GPU"
                default: return $0
                }
            }
            Text(([presence] + labels).joined(separator: " · "))
                .font(.orbitLabel).foregroundStyle(.secondary)
            if let path = machine.workDir {
                Text(path).font(.orbitMono).textSelection(.enabled)
            }
            if editable {
                if let state = machine.cloneState {
                    HStack {
                        let heard = first ? app.cloneLedger.heard(workspace.id) : nil
                        if state == "CLONING", heard?.state == .cloning, let progress = heard?.progress {
                            Text("Cloning \(progress)%")
                        } else { Text(state.capitalized) }
                        if state == "FAILED" {
                            Button("Retry") { change(.retryClone(machineID: machine.id)) }
                        }
                    }
                    .font(.orbitLabel)
                    if state == "FAILED", let error = machine.cloneError { Text(error).font(.orbitLabel) }
                }
                HStack {
                    Picker("Scheduling", selection: Binding(get: { machine.schedulingMode }, set: {
                        change(.scheduling(machineID: machine.id, automatic: $0 == "AUTO"))
                    })) {
                        Text("Auto").tag("AUTO")
                        Text("Manual only").tag("MANUAL")
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    Button("Remove", role: .destructive) { change(.detach(machineID: machine.id)) }
                        .disabled(machines.count <= 1)
                        .help(machines.count == 1 ? "Cannot remove the last machine. Delete the workspace instead." : "Detach this machine")
                }
                .buttonStyle(.borderless)
            }
        }
        .padding(.vertical, 4)
    }

    private func index(of id: String) -> Int? { machines.firstIndex { $0.id == id } }

    private func reorder(from: Int, to: Int) {
        var ids = machines.map(\.id)
        guard ids.indices.contains(from), ids.indices.contains(to) else { return }
        let moved = ids.remove(at: from)
        ids.insert(moved, at: to)
        change(.reorder(machineIDs: ids))
    }

    private func change(_ request: WorkspaceMachineChange) {
        guard !busy else { return }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do { try await agents.changeMachine(in: workspace.id, request) }
            catch { failure = APIClient.failureReason(error) }
        }
    }
}

struct WorkspaceAttachSheet: View {
    @Environment(\.dismiss) private var dismiss
    let agents: AgentsModel
    let workspaceID: String
    @State private var selected: String?
    @State private var existing = false
    @State private var folder = ""
    @State private var busy = false
    @State private var failure: String?

    private var available: [Runner] {
        guard let workspace = agents.agent(workspaceID), workspace.source == "GITHUB" else { return [] }
        let attached = Set(workspace.attachedRunnerIDs)
        return agents.runnerRows.filter { !attached.contains($0.id) }
    }

    private var target: String? {
        available.first { $0.id == selected }?.id ?? available.first?.id
    }

    private var path: String { folder.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            Form {
                if available.isEmpty {
                    Text("No unattached machines")
                } else {
                    Picker("Machine", selection: Binding(get: { target }, set: { selected = $0 })) {
                        ForEach(available) { row in Text(RunnerPageFormat.displayName(row)).tag(Optional(row.id)) }
                    }
                    Picker("Checkout", selection: $existing) {
                        Text("Clone automatically").tag(false)
                        Text("Use existing folder").tag(true)
                    }
                    if existing {
                        TextField("Folder", text: $folder)
                            .autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            #endif
                        Text("Choose a folder under home or the repos root.")
                            .font(.orbitLabel).foregroundStyle(.secondary)
                    }
                }
                if let failure { Text(failure).foregroundStyle(.red) }
            }
            .formStyle(.grouped)
            .navigationTitle("Add a machine")
            .disabled(busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") { attach() }.disabled(busy || target == nil || (existing && path.isEmpty))
                }
            }
        }
        .interactiveDismissDisabled(busy)
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 250)
        #endif
    }

    private func attach() {
        guard let target, !busy else { return }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                try await agents.changeMachine(in: workspaceID, .attach(runnerID: target, workDir: existing ? path : nil))
                dismiss()
            } catch { failure = APIClient.failureReason(error) }
        }
    }
}
