import SwiftUI
import OrbitKit

/// Open the source picker with an initial machine. The form owns the actual machine selection.
struct NewWorkspaceButton: View {
    @Environment(\.l10n) private var l10n
    let machines: [NewWorkspaceMachine]
    var visible: Bool = true
    let open: (String) -> Void

    var body: some View {
        if let initial = machines.first {
            Button { open(initial.id) } label: { plus.opacity(visible ? 1 : 0) }
                .buttonStyle(.borderless)
                .accessibilityLabel(NewWorkspaceCopy.newWorkspace(l10n))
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
