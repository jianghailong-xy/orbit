import SwiftUI
import OrbitKit

/// Pinned waiting-items strip in the composer band for a coordinator session that cannot currently
/// receive work: failed with no auto-retry armed (shown only when items wait) or paused for
/// `COORDINATOR_ENDED` (web `CoordinatorWaitingStrip.tsx`).
struct CoordinatorWaitingStripView: View {
    let mode: CoordinatorWaitingMode
    let entries: [CoordinatorWaitingEntry]
    let onOpenTask: (String) -> Void
    let onStartNewCoordinator: (() -> Void)?
    let startingCoordinator: Bool

    @State private var expanded = true

    private var isEnded: Bool { mode == .ended }

    var body: some View {
        if mode == .failed && entries.isEmpty {
            EmptyView()
        } else {
            let hasEvidence = entries.contains { $0.isEvidence }
            let title = isEnded
                ? CoordinatorWaitingCopy.endedTitle(count: entries.count)
                : CoordinatorWaitingCopy.failedTitle(count: entries.count, hasEvidence: hasEvidence)
            let hint = isEnded
                ? CoordinatorWaitingCopy.endedHint(count: entries.count)
                : CoordinatorWaitingCopy.failedHint(count: entries.count)
            let borderColor: Color = isEnded ? Color.orange.opacity(0.45) : Color.secondary.opacity(0.25)
            let bgColor: Color = isEnded ? Color.orange.opacity(0.09) : Color.secondary.opacity(0.07)

            VStack(alignment: .leading, spacing: 0) {
                Button {
                    expanded.toggle()
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: isEnded ? "pause.circle.fill" : "exclamationmark.circle.fill")
                            .font(.orbitMeta)
                            .foregroundStyle(isEnded ? Color.orange : Color.red)
                        Text(title)
                            .font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(isEnded ? Color.orange : Color.primary)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(expanded ? "\(CoordinatorWaitingCopy.hide) ▴" : "\(CoordinatorWaitingCopy.show) ▾")
                            .font(.orbitMeta)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 11)
                    .padding(.vertical, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if expanded {
                    VStack(alignment: .leading, spacing: 7) {
                        Text(hint)
                            .font(.orbitMeta)
                            .foregroundStyle(.secondary)

                        if !entries.isEmpty {
                            VStack(alignment: .leading, spacing: 5) {
                                ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                                    if index > 0 { Divider() }
                                    HStack(spacing: 7) {
                                        Text(entry.kindLabel)
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(.secondary)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(Color.secondary.opacity(0.14), in: RoundedRectangle(cornerRadius: 4))
                                            .lineLimit(1)
                                        Text(entry.title)
                                            .font(.orbitMeta.weight(.medium))
                                            .foregroundStyle(.primary)
                                            .lineLimit(1)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                        if let age = CoordinatorWaiting.elapsedLabel(entry.waitingSince) {
                                            Text(age)
                                                .font(.caption2)
                                                .foregroundStyle(.secondary)
                                                .monospacedDigit()
                                        }
                                        if let taskID = entry.taskId {
                                            Button(CoordinatorWaitingCopy.taskLink) {
                                                onOpenTask(taskID)
                                            }
                                            .buttonStyle(.plain)
                                            .font(.caption2.weight(.medium))
                                            .foregroundStyle(Color.accentColor)
                                        }
                                    }
                                    .padding(.vertical, 1)
                                }
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 6)
                            .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: 7))
                        }

                        if isEnded, let onStartNewCoordinator {
                            Button(startingCoordinator ? CoordinatorWaitingCopy.startingCoordinator : CoordinatorWaitingCopy.startNewCoordinator) {
                                onStartNewCoordinator()
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(startingCoordinator)
                        }
                    }
                    .padding(.horizontal, 11)
                    .padding(.bottom, 10)
                }
            }
            .background(bgColor, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(borderColor, lineWidth: 1))
            .accessibilityIdentifier("coordinator-waiting-strip")
        }
    }
}
