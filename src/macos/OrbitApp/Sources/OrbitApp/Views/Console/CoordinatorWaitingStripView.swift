import SwiftUI
import OrbitKit

/// Pinned recovery & waiting-items strip in the composer band for a coordinator session that cannot
/// currently receive work: failed with no auto-retry armed (shown even with 0 waiting items so the
/// owner has direct Resume / Start-new controls) or paused for `COORDINATOR_ENDED`
/// (web `CoordinatorWaitingStrip.tsx`).
struct CoordinatorWaitingStripView: View {
    let mode: CoordinatorWaitingMode
    let entries: [CoordinatorWaitingEntry]
    let onOpenTask: (String) -> Void
    let onResumeCoordinator: (() -> Void)?
    let resumingCoordinator: Bool
    let onStartNewCoordinator: (() -> Void)?
    let startingCoordinator: Bool
    /// Whether Start on a failed coordinator asks first. Not when the press opens the New Session draft, which ends
    /// nothing until its own Send (the web strip's `confirmReplace`).
    var confirmReplace = true

    @State private var expanded = true
    @State private var confirmingReplace = false

    private var isEnded: Bool { mode == .ended }
    private var hasEntries: Bool { !entries.isEmpty }
    private var busy: Bool { resumingCoordinator || startingCoordinator }

    var body: some View {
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
            if hasEntries {
                Button {
                    expanded.toggle()
                } label: {
                    headRow(title: title, showToggle: true)
                }
                .buttonStyle(.plain)
            } else {
                headRow(title: title, showToggle: false)
            }

            if !hasEntries || expanded {
                VStack(alignment: .leading, spacing: 8) {
                    Text(hint)
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)

                    if hasEntries {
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

                    if confirmingReplace, !isEnded, let onStartNewCoordinator {
                        VStack(alignment: .leading, spacing: 7) {
                            Text(CoordinatorWaitingCopy.replaceConfirmText)
                                .font(.orbitMeta)
                                .foregroundStyle(.secondary)
                            HStack(spacing: 8) {
                                Button(startingCoordinator ? CoordinatorWaitingCopy.startingCoordinator : CoordinatorWaitingCopy.replaceConfirmAction) {
                                    confirmingReplace = false
                                    onStartNewCoordinator()
                                }
                                .buttonStyle(.borderedProminent)
                                .controlSize(.small)
                                .disabled(busy)

                                Button(CoordinatorWaitingCopy.cancel) {
                                    confirmingReplace = false
                                }
                                .buttonStyle(.plain)
                                .font(.orbitMeta)
                                .foregroundStyle(.secondary)
                                .disabled(busy)
                            }
                        }
                        .padding(.horizontal, 9)
                        .padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: 7))
                        .overlay(RoundedRectangle(cornerRadius: 7).stroke(Color.secondary.opacity(0.22), lineWidth: 1))
                    } else if onResumeCoordinator != nil || onStartNewCoordinator != nil {
                        HStack(spacing: 8) {
                            if let onResumeCoordinator {
                                Button(resumingCoordinator ? CoordinatorWaitingCopy.resumingCoordinator : CoordinatorWaitingCopy.resumeCoordinator) {
                                    onResumeCoordinator()
                                }
                                .buttonStyle(.borderedProminent)
                                .controlSize(.small)
                                .disabled(busy)
                            }
                            if let onStartNewCoordinator {
                                Button(startingCoordinator ? CoordinatorWaitingCopy.startingCoordinator : CoordinatorWaitingCopy.startNewCoordinator) {
                                    if isEnded || !confirmReplace {
                                        onStartNewCoordinator()
                                    } else {
                                        confirmingReplace = true
                                    }
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                                .disabled(busy)
                            }
                        }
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

    private func headRow(title: String, showToggle: Bool) -> some View {
        HStack(spacing: 8) {
            Image(systemName: isEnded ? "pause.circle.fill" : "exclamationmark.circle.fill")
                .font(.orbitMeta)
                .foregroundStyle(isEnded ? Color.orange : Color.red)
            Text(title)
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(isEnded ? Color.orange : Color.primary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if showToggle {
                Text(expanded ? "\(CoordinatorWaitingCopy.hide) ▴" : "\(CoordinatorWaitingCopy.show) ▾")
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }
}
