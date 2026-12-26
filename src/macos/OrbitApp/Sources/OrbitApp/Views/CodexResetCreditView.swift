import SwiftUI
import OrbitKit

/// The native counterpart of the web Plan usage reset-credit card, shared by macOS and iOS.
struct CodexResetCreditCard: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    /// When set (macOS floating hover popover), delegates confirmation presentation to the parent
    /// window's anchor view so the dialog never attaches to a non-activating borderless panel.
    var onRequestReset: (() -> Void)? = nil
    @State private var confirmationPresented = false
    @State private var now = Date()

    private var countLabel: String {
        if let count = console.codexResetAvailableCount { return l10n.t(OrbitL10n.Sessions.composerResetAvailable, ["count": .number(count)]) }
        return l10n.t(OrbitL10n.Sessions.composerResetCountUnknown)
    }

    private var expiryLabel: String? {
        guard let summary = console.codexResetBlock?.rateLimitResetCredits,
              summary.availableCount > 0 else { return nil }
        guard let listed = summary.credits else { return l10n.t(OrbitL10n.Sessions.composerResetExpiryUnknown) }
        let available = listed.filter { $0.status == "available" }
        let partial = available.count < summary.availableCount
        if let expiry = console.codexResetNextExpiry {
            let date = formatCodexResetDate(expiry, l10n)
            let key = partial ? OrbitL10n.Sessions.composerResetExpiresEarliest
                : summary.availableCount > 1 ? OrbitL10n.Sessions.composerResetExpiresNext : OrbitL10n.Sessions.composerResetExpires
            return l10n.t(key, ["date": .text(date)])
        }
        if available.isEmpty { return l10n.t(OrbitL10n.Sessions.composerResetExpiryUnknown) }
        return l10n.t(partial ? OrbitL10n.Sessions.composerResetNeverExpiresListed : OrbitL10n.Sessions.composerResetNeverExpires)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "checkmark.shield")
                    .font(.title2)
                    .foregroundStyle(.tint)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(l10n.t(OrbitL10n.Sessions.composerResetCredit))
                        .font(.headline)
                        .foregroundStyle(.tint)
                    Text(countLabel)
                        .font(.title3.weight(.semibold))
                    if let expiryLabel {
                        Text(expiryLabel)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    if let freshness = console.codexResetFreshnessText(now) {
                        Text(freshness)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.blue.opacity(0.10), in: RoundedRectangle(cornerRadius: 14))

            if let operation = console.codexResetOperation, operation.isActive {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(resetOperationProgress(operation, l10n))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            } else if let operation = console.codexResetOperation,
                      !operation.isActive,
                      operation.status != "" {
                Text(resetOperationResult(operation, l10n))
                    .font(.caption)
                    .foregroundStyle(operation.status == "SUCCEEDED" ? Color.green : Color.secondary)
            }

            if let reason = console.codexResetEligibilityReason,
               !console.codexResetEligible {
                Text(reason)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if let error = console.codexResetError {
                Text(error)
                    .font(.caption)
                    .foregroundStyle(.red)
            }

            Button {
                if let onRequestReset {
                    onRequestReset()
                } else {
                    confirmationPresented = true
                }
            } label: {
                HStack {
                    Spacer(minLength: 0)
                    if console.codexResetBusy {
                        ProgressView()
                            #if os(macOS)
                            .controlSize(.small)
                            #else
                            .tint(.white)
                            #endif
                    } else {
                        Text(l10n.t(OrbitL10n.Sessions.composerResetUseCredit))
                            .font(.body.weight(.semibold))
                    }
                    Spacer(minLength: 0)
                }
                #if os(iOS)
                .padding(.vertical, 10)
                #else
                .padding(.vertical, 3)
                #endif
            }
            .buttonStyle(.borderedProminent)
            .tint(.blue)
            .disabled(!console.codexResetEligible || console.codexResetBusy)
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerResetUseCredit))
            .orbitConfirmation(l10n.t(OrbitL10n.Sessions.composerResetQuestion), isPresented: $confirmationPresented) {
                Button(l10n.t(OrbitL10n.Sessions.composerResetUse)) {
                    Task { await console.useCodexReset() }
                }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
            } message: {
                Text(l10n.t(OrbitL10n.Sessions.composerResetBody))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: console.runnerID) {
            await console.loadCodexResetOperations()
            while !Task.isCancelled {
                await VisibilityGate.app.pause(30)   // not while the app cannot be seen
                if Task.isCancelled { break }
                now = Date()
                await console.loadCodexResetOperations()
            }
        }
        .accessibilityElement(children: .contain)
    }
}

private func resetOperationProgress(_ operation: CodexRateLimitResetOperation, _ l10n: OrbitL10n) -> String {
    switch operation.status {
    case "PENDING": return l10n.t(OrbitL10n.Sessions.composerResetWaiting)
    case "CONSUMING": return l10n.t(OrbitL10n.Sessions.composerResetUsing)
    case "REFRESHING":
        return operation.consumeOutcome == "reset" || operation.consumeOutcome == "alreadyRedeemed"
            ? l10n.t(OrbitL10n.Sessions.composerResetRefreshingAfter) : l10n.t(OrbitL10n.Sessions.composerResetRefreshing)
    default: return l10n.t(OrbitL10n.Sessions.composerResetRunning)
    }
}

private func resetOperationResult(_ operation: CodexRateLimitResetOperation, _ l10n: OrbitL10n) -> String {
    switch operation.status {
    case "SUCCEEDED":
        return operation.consumeOutcome == "alreadyRedeemed"
            ? l10n.t(OrbitL10n.Sessions.composerResetDoneBefore)
            : l10n.t(OrbitL10n.Sessions.composerResetDone)
    case "NOTHING_TO_RESET": return l10n.t(OrbitL10n.Sessions.composerResetNothing)
    case "NO_CREDIT": return l10n.t(OrbitL10n.Sessions.composerResetNoCredit)
    case "REFRESH_FAILED":
        return operation.consumeOutcome == "alreadyRedeemed"
            ? l10n.t(OrbitL10n.Sessions.composerResetDoneBeforeStale)
            : l10n.t(OrbitL10n.Sessions.composerResetDoneStale)
    case "NOT_ATTEMPTED": return l10n.t(OrbitL10n.Sessions.composerResetNotAttempted)
    case "UNRESOLVED": return l10n.t(OrbitL10n.Sessions.composerResetUnknown)
    default: return l10n.t(OrbitL10n.Sessions.composerResetFailed)
    }
}

/// On the Engines page's clock (`RunnerPageFormat.resetsWhen`), as the plan-usage rows above it are.
private func formatCodexResetDate(_ iso: String, _ l10n: OrbitL10n) -> String {
    guard l10n.language != .en, let at = RelativeTime.parse(iso) else {
        return RunnerPageFormat.resetsWhen(iso, now: Date(), l10n: l10n) ?? iso
    }
    let time = l10n.formatTime(at)
    return Calendar.current.isDateInToday(at) ? time : "\(l10n.formatDate(at)) \(time)"
}
