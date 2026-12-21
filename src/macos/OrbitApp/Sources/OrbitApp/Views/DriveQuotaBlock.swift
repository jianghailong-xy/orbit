import SwiftUI
import OrbitKit

// Shared by the Mac's Storage (DriveViews.swift, macOS only) and the iPhone's (DrivePhoneViews.swift, iOS only), so it
// lives outside either file's platform guard.

/// The account's Drive against its quota (docs/mocks/drive-account-quota/02-storage), on the Mac's Storage and the
/// phone's: "Drive" with its figures and, from 90%, a tag; a bar blue below 90%, orange from 90%, red when full; and from
/// 90% what happens and how to make room.
struct DriveQuotaBlock: View {
    @Environment(\.l10n) private var l10n
    let quota: DriveLogic.DriveQuotaState

    private var color: Color {
        switch quota.level {
        case .under: return .accentColor
        case .near: return .orange
        case .full: return .red
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(l10n.t(OrbitL10n.Settings.storageDrive)).font(.orbitLabel)
                Spacer(minLength: 8)
                Text(quota.value).font(.orbitLabel).monospacedDigit()
                    .foregroundStyle(quota.level == .full ? Color.red : Color.secondary)
                if let tag = quota.tag {
                    Text(tag).font(.orbitMeta).foregroundStyle(color)
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
                }
            }
            GeometryReader { proxy in
                Capsule().fill(color).frame(width: proxy.size.width * min(1, max(0, quota.fraction)))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.secondary.opacity(0.15), in: Capsule())
            }
            .frame(height: 6)
            if let note = quota.note {
                Text(note).font(.orbitLabel).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("drive-quota")
    }
}

/// The note beside Storage's total (docs/mocks/drive-usage-states): quiet text, with a small spinner while the figure is
/// being recomputed.
struct DriveStorageFreshness: View {
    let note: String
    let updating: Bool

    var body: some View {
        // The spinner is an overlay: a ProgressView has no text baseline, and beside the text it would pull the note
        // below the figure's.
        Text(note).font(.orbitMeta).foregroundStyle(.secondary).lineLimit(1)
            .padding(.leading, updating ? 20 : 0)
            .overlay(alignment: .leading) {
                if updating { ProgressView().controlSize(.mini) }
            }
            .accessibilityIdentifier("drive-usage-freshness")
    }
}

/// The failed read's sentence, above its Retry.
struct DriveStorageReadFailed: View {
    @Environment(\.l10n) private var l10n
    var body: some View {
        Label {
            Text(l10n.t(OrbitL10n.Settings.storageReadFailed)).font(.orbitLabel)
        } icon: {
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
        }
        .accessibilityIdentifier("drive-usage-failed")
    }
}
