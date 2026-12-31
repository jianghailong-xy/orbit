import SwiftUI
import OrbitKit

/// Assigned to, on the page of a team's Cloud Machine (docs/mocks/team-accounts, board 11): whose it is, and for an owner or
/// admin the way to assign it.
struct RunnerAssignedSection: View {
    let runner: Runner
    let whose: TeamMachines.Whose
    let runners: RunnersModel
    @Environment(AppModel.self) private var model
    @Environment(\.machineAccess) private var access
    @Environment(\.machineFormMinWidth) private var machineFormMinWidth
    @State private var assigning = false

    var body: some View {
        let row = TeamMachines.pageRow(whose)
        Section {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title)
                    Text(row.detail)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(Color.secondary)
                }
                #if os(macOS)
                Spacer(minLength: 8)
                if access.manages {
                    presenting(Button(TeamMachines.assignEllipsis) { assigning = true }
                        .buttonStyle(MacWebButtonStyle(small: true)))
                }
                #endif
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("runner-assigned-to")
            #if os(iOS)
            if access.manages {
                presenting(Button(TeamMachines.assignEllipsis) { assigning = true })
            }
            #endif
        } header: {
            RunnerSectionHeader(TeamMachines.assignedTo)
        }
        .modifier(MachineFormColumn(minWidth: machineFormMinWidth))
    }

    /// The sheet is the button's alone. A section hands a modifier to each of its rows: of two rows presenting one sheet, the
    /// second is refused, and what it does about that closes Settings, the sheet with it.
    private func presenting(_ button: some View) -> some View {
        button.sheet(isPresented: $assigning) {
            RunnerAssignSheet(machine: RunnerPageFormat.displayName(runner), assignment: runner.assignedTo,
                              members: model.accounts.members?.members ?? []) { userID in
                if let failure = await runners.assign(runner.id, userID: userID) { return failure }
                // The reader may have got it, or given it up.
                await model.managedRunner?.load()
                return nil
            }
            .task { await model.accounts.loadTeam() }
            #if os(iOS)
            .preferredColorScheme(model.preferredColorScheme)
            #endif
        }
    }
}

/// Who the machine goes to, and what happens then, before it is confirmed.
struct RunnerAssignSheet: View {
    let machine: String
    let members: [AccountMember]
    /// Answers why it did not go through, in the server's words.
    let assign: (String?) async -> String?

    /// As it was when the sheet opened: what a press changes shows on the page, not on a sheet on its way out.
    @State private var assignment: RunnerAssignment?
    @State private var picked: TeamMachines.Choice?
    @State private var saving = false
    @State private var failure: String?
    @Environment(\.dismiss) private var dismiss

    init(machine: String, assignment: RunnerAssignment?, members: [AccountMember], picked: TeamMachines.Choice? = nil,
         assign: @escaping (String?) async -> String?) {
        self.machine = machine
        self.members = members
        self.assign = assign
        _assignment = State(initialValue: assignment)
        _picked = State(initialValue: picked)
    }

    /// The one chosen, where it would change whose the machine is.
    private var change: TeamMachines.Choice? {
        picked.flatMap { TeamMachines.stands($0, assignment) ? nil : $0 }
    }

    var body: some View {
        #if os(iOS)
        VStack(spacing: 0) {
            ZStack {
                Text(TeamMachines.assignTitle(machine)).font(.headline).padding(.horizontal, 60)
                HStack {
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName: "xmark")
                            .font(.orbitListSubtitle.weight(.semibold))
                            .foregroundStyle(Color.primary)
                            .frame(width: 32, height: 32)
                            .background(Color.primary.opacity(0.08), in: Circle())
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Cancel")
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 20)
            ScrollView { words.padding(20) }
                .scrollBounceBehavior(.basedOnSize)
            Button(TeamMachines.assign, action: press)
                .buttonStyle(RunnerTeamConfirmStyle(faded: change == nil || saving))
                .disabled(change == nil)
                .padding(.horizontal, 20)
                .padding(.bottom, 12)
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(saving)
        .disabled(saving)
        #else
        VStack(alignment: .leading, spacing: 14) {
            Text(TeamMachines.assignTitle(machine)).font(.orbitHeader)
            // A long team scrolls; a short one is as tall as it is.
            ViewThatFits(in: .vertical) {
                words
                ScrollView { words }
            }
            .frame(maxHeight: 460)
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(MacWebButtonStyle())
                    .keyboardShortcut(.cancelAction)
                Button(TeamMachines.assign, action: press)
                    .buttonStyle(MacWebButtonStyle(kind: .primary))
                    .keyboardShortcut(.defaultAction)
                    .disabled(change == nil)
            }
        }
        .padding(20)
        .frame(width: 460)
        .disabled(saving)
        #endif
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(spacing: 6) {
                ForEach(TeamMachines.choices(assignment, members: members)) { choice in row(choice) }
            }
            if let change {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(TeamMachines.consequences(of: change, assignment), id: \.self) { line in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text("•").accessibilityHidden(true)
                            Text(line).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .foregroundStyle(Color.secondary)
            }
            if let failure {
                Text(failure)
                    .foregroundStyle(RunnerInk.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .font(.orbitControl)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func row(_ choice: TeamMachines.Choice) -> some View {
        let chosen = picked.map { $0.id == choice.id } ?? TeamMachines.stands(choice, assignment)
        return Button {
            picked = choice
            failure = nil
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(choice.name).fontWeight(.medium)
                    if let note = choice.note {
                        Text(note).font(.orbitListSubtitle).foregroundStyle(Color.secondary)
                    }
                }
                Spacer(minLength: 8)
                if chosen { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .background(Color.primary.opacity(chosen ? 0.06 : 0), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }

    private func press() {
        guard let change else { return }
        saving = true
        Task {
            failure = await assign(change.userID)
            saving = false
            if failure == nil { dismiss() }
        }
    }
}

/// Members' sign-ins, on a team's runner for its owners and admins (board 12): whose each is and since when, and nothing
/// to press.
struct RunnerMemberLoginsSection: View {
    let logins: [RunnerMemberLogin]
    @Environment(\.machineFormMinWidth) private var machineFormMinWidth

    var body: some View {
        Section {
            if logins.isEmpty {
                Text(TeamMachines.noMemberSignedIn).foregroundStyle(Color.secondary)
            }
            ForEach(TeamMachines.loginRows(logins)) { row in
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title)
                    Text(row.detail)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(Color.secondary)
                }
                .accessibilityElement(children: .combine)
            }
        } header: {
            RunnerSectionHeader(TeamMachines.membersSignIns)
        } footer: {
            Text(TeamMachines.membersSignInsFooter)
        }
        .modifier(MachineFormColumn(minWidth: machineFormMinWidth))
    }
}

/// The server's sentence for a member whose team has no Cloud Machine left for them, where Set up would be.
struct TeamSeatsTakenNote: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.orbitListSubtitle)
            .foregroundStyle(Color.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("team-seats-taken")
    }
}
