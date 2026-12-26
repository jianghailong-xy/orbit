import SwiftUI
import OrbitKit

// Shared by the Mac's Storage (DriveViews.swift, macOS only) and the iPhone's (DrivePhoneViews.swift, iOS only), so it
// lives outside either file's platform guard.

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
