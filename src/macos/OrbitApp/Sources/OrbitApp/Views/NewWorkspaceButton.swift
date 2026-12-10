import SwiftUI
import OrbitKit

/// The Workspaces group's + (docs/mocks/new-workspace-form/02-apple-entry, owner A 2026-11-20): New workspace on a
/// machine. A menu of the account's machines, each with what it holds, or straight to the page with only one machine.
/// Nothing while the account has none.
struct NewWorkspaceButton: View {
    let machines: [NewWorkspaceMachine]
    var visible: Bool = true
    let open: (String) -> Void

    var body: some View {
        if machines.count == 1, let only = machines.first {
            Button { open(only.id) } label: { plus.opacity(visible ? 1 : 0) }
                .buttonStyle(.borderless)
                .accessibilityLabel(NewWorkspaceCopy.NEW_WORKSPACE)
                .accessibilityIdentifier("new-workspace")
        } else if !machines.isEmpty {
            OrbitMenu(align: .leading, minWidth: 240) {
                OrbitMenuSection(NewWorkspaceCopy.NEW_WORKSPACE_ON) {
                    for machine in machines {
                        OrbitMenuAction(
                            machine.name,
                            subtitle: NewWorkspaceCopy.machineDetail(workspaces: machine.workspaces, online: machine.online),
                            icon: .dot(machine.online ? .ok : .quiet)
                        ) {
                            open(machine.id)
                        }
                    }
                }
            } label: { isOpen in plus.opacity(visible || isOpen ? 1 : 0) }
            #if os(macOS)
            .fixedSize()
            #endif
            .accessibilityLabel(NewWorkspaceCopy.NEW_WORKSPACE)
            .accessibilityIdentifier("new-workspace")
        }
    }

    private var plus: some View {
        Image(systemName: "plus")
            .font(.orbitLabel.weight(.semibold))
            .foregroundStyle(Color.accentColor)
            .frame(width: 24, height: 22)
            .contentShape(Rectangle())
    }
}
