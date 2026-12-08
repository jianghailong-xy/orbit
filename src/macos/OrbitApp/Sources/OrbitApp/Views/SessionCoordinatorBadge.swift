import SwiftUI
import OrbitKit

/// Read-only Project relation metadata. It is intentionally not a SessionTag: users cannot edit
/// or filter it, and removing the Project pointer removes it authoritatively on the next summary.
struct SessionCoordinatorBadge: View {
    let session: Session

    @ViewBuilder var body: some View {
        if session.projectId != nil {
            #if os(macOS)
            Text("Coordinator")
                .font(.orbitTargetKind.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.brand)
                .padding(.horizontal, 6)
                .frame(height: 18)
                .background(OrbitTokens.Palette.brandTint, in: Capsule())
                .overlay(Capsule().strokeBorder(OrbitTokens.Palette.brandBorder, lineWidth: 1))
                .fixedSize(horizontal: true, vertical: false)
                .orbitTooltip(session.projectTitle.map { "Coordinates \($0)" }
                    ?? "Coordinates a project", delay: OrbitTooltipDefaults.textDelay)
                .accessibilityLabel("Project coordinator")
            #else
            Text("Coordinator")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.primary)
                .padding(.horizontal, 6)
                .padding(.vertical, 1)
                .background(.secondary.opacity(0.14), in: Capsule())
                .fixedSize(horizontal: true, vertical: false)
                .orbitTooltip(session.projectTitle.map { "Coordinates \($0)" }
                    ?? "Coordinates a project", delay: OrbitTooltipDefaults.textDelay)
                .accessibilityLabel("Project coordinator")
            #endif
        }
    }
}
