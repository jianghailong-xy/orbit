import SwiftUI
import OrbitKit

/// The workspace form's Machines (both platforms; the Mac's Settings page draws its own), as the board draws them
/// (docs/mocks/workspace-settings-redesign): a row a machine — its rank among the Auto machines, its name and OS, one
/// status merged from its presence and its clone, its folder and providers — with its routing and a ⋯ that moves it
/// and removes it. The rules and words are OrbitKit's `WorkspaceMachineRow`.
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
        let ranks = WorkspaceMachineRow.ranks(machines.map(\.schedulingMode))
        VStack(alignment: .leading, spacing: 10) {
            if editable {
                if machines.isEmpty {
                    Text(WorkspaceMachineRow.none)
                } else if machines.count > 1 {
                    Text(WorkspaceMachineRow.reorderLead)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                }
            } else {
                Text(WorkspaceMachineRow.localNote)
                    .font(.orbitLabel).foregroundStyle(.secondary)
            }
            ForEach(Array(machines.enumerated()), id: \.element.id) { index, machine in
                if index > 0 { Divider() }
                if editable && machines.count > 1 {
                    row(machine, rank: ranks[index], index: index)
                        .draggable(machine.id)
                        .dropDestination(for: String.self) { ids, _ in
                            guard !busy, let id = ids.first, let from = self.index(of: id),
                                  let to = self.index(of: machine.id), from != to else { return false }
                            reorder(from: from, to: to)
                            return true
                        }
                } else {
                    row(machine, rank: ranks[index], index: index)
                }
            }
            if editable {
                Button(WorkspaceMachineRow.addMachine) { adding = true }
                    .buttonStyle(.bordered)
            }
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .disabled(busy)
        .sheet(isPresented: $adding) {
            WorkspaceAttachSheet(agents: agents, workspaceID: workspace.id)
        }
    }

    private func row(_ machine: WorkspaceMachine, rank: Int?, index: Int) -> some View {
        let runner = agents.runnerRow(machine.runnerId) ?? machine.runner
        let name = runner.map { RunnerPageFormat.displayName($0) } ?? machine.name
        let online = runner.map(AgentListLogic.isOnline) == true
        let presence = ManagedRunnerLogic.row(runnerID: machine.runnerId, status: app.managedRunner?.status)?.label
            ?? (online ? "Online" : "Offline")
        let capabilities = runner?.capabilities ?? []
        let providers = WorkspaceMachineRow.providers(capabilities)
        let heard = index == 0 ? app.cloneLedger.heard(workspace.id) : nil
        let progress = machine.cloneState == "CLONING" && heard?.state == .cloning ? heard?.progress : nil
        let status = WorkspaceMachineRow.status(online: online, presence: presence, cloneState: machine.cloneState,
                                                clones: editable, progress: progress)
        let failed = editable && machine.cloneState == "FAILED"
        let last = machines.count == 1
        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 8) {
                if editable {
                    Text(rank.map(String.init) ?? "–")
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(rank == nil ? Color.secondary : Color.accentColor)
                        .frame(width: 22, height: 22)
                        .background((rank == nil ? Color.secondary : Color.accentColor).opacity(0.14), in: Circle())
                        .accessibilityLabel(rank.map { "Priority \($0)" } ?? WorkspaceMachineRow.manualRankTip)
                }
                Text(name).fontWeight(.semibold)
                if let os = WorkspaceMachineRow.os(capabilities) {
                    Text(os).font(.orbitLabel).foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                HStack(spacing: 5) {
                    Circle().fill(Self.dot(status.tone)).frame(width: 8, height: 8)
                    Text(status.label).font(.orbitLabel)
                        .foregroundStyle(status.tone == .error ? Color.red : status.tone == .off ? Color.secondary : Color.primary)
                }
            }
            if failed {
                HStack {
                    Text(WorkspaceMachineRow.cloneFailure(machine.cloneError)).font(.orbitLabel).foregroundStyle(.red)
                    Button(WorkspaceMachineRow.retry) { change(.retryClone(machineID: machine.id)) }
                        .buttonStyle(.borderless)
                        .font(.orbitLabel)
                }
            } else {
                if let path = machine.workDir {
                    Text(path).font(.orbitMono).textSelection(.enabled)
                }
                if !providers.isEmpty {
                    Text(providers.joined(separator: ", ")).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            if editable {
                HStack {
                    Picker("Scheduling", selection: Binding(get: { machine.schedulingMode }, set: {
                        change(.scheduling(machineID: machine.id, automatic: $0 == "AUTO"))
                    })) {
                        Text("Auto").tag("AUTO")
                        Text("Manual only").tag("MANUAL")
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .help(machine.schedulingMode == "MANUAL" ? WorkspaceMachineRow.manualTip : WorkspaceMachineRow.autoTip)
                    Spacer()
                    Menu {
                        if machines.count > 1 {
                            Button("Move up") { reorder(from: index, to: index - 1) }.disabled(index == 0)
                            Button("Move down") { reorder(from: index, to: index + 1) }.disabled(index + 1 == machines.count)
                            Divider()
                        }
                        Button(WorkspaceMachineRow.remove, role: .destructive) { change(.detach(machineID: machine.id)) }
                            .disabled(last)
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                    .accessibilityLabel("More for \(name)")
                    .help(last ? WorkspaceMachineRow.lastNote : "More")
                    .fixedSize()
                }
                .buttonStyle(.borderless)
                if last {
                    Text(WorkspaceMachineRow.lastNote).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.vertical, 4)
    }

    /// The web's `.wm-status::before`: green when ready, grey when off, amber while cloning, red when it failed.
    static func dot(_ tone: WorkspaceMachineRow.Tone) -> Color {
        switch tone {
        case .ready: return .green
        case .off: return .secondary
        case .busy: return .orange
        case .error: return .red
        }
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
    @Environment(AppModel.self) private var app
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
        // Orbit Cloud leads when it can be added; the rest keep the machines list's order.
        return RunnerPageFormat.managedFirst(agents.runnerRows.filter { !attached.contains($0.id) },
                                             managedRunnerID: ManagedRunnerIdentity.runnerID)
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
                    Section("Machine") {
                        ForEach(available) { runner in choice(runner) }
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
        .frame(minWidth: 420, minHeight: 380)
        #endif
    }

    /// One machine to pick, drawn as the Machines rows are (board docs/mocks/workspace-settings-redesign, web
    /// `MachineChoice`): name and OS, its providers under them, and its status dot and word at the end.
    private func choice(_ runner: Runner) -> some View {
        let picked = runner.id == target
        let capabilities = runner.capabilities ?? []
        let providers = WorkspaceMachineRow.providers(capabilities)
        let status = WorkspaceMachineRow.choiceStatus(
            online: AgentListLogic.isOnline(runner),
            managed: ManagedRunnerLogic.row(runnerID: runner.id, status: app.managedRunner?.status))
        let name = RunnerPageFormat.displayName(runner)
        return Button { selected = runner.id } label: {
            HStack(spacing: 10) {
                Image(systemName: picked ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(picked ? Color.accentColor : Color.secondary)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(name).fontWeight(.semibold).lineLimit(1)
                        if let os = WorkspaceMachineRow.os(capabilities) {
                            Text(os).font(.orbitLabel).foregroundStyle(.secondary)
                        }
                    }
                    if !providers.isEmpty {
                        Text(providers.joined(separator: ", "))
                            .font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                HStack(spacing: 5) {
                    Circle().fill(WorkspaceMachinesSection.dot(status.tone)).frame(width: 8, height: 8)
                    Text(status.label).font(.orbitLabel)
                        .foregroundStyle(status.tone == .error ? Color.red : status.tone == .off ? Color.secondary : Color.primary)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(picked ? .isSelected : [])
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
