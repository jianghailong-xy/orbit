import SwiftUI
import OrbitKit

/// Renders authenticated evidence screenshot thumbnails for `AGENT_CHECK` verification receipts
/// and `LandingFixCard` failure attachments, with tap-to-inspect preview (macOS, iOS, iPadOS).
struct LandingEvidenceThumbnailGrid: View {
    struct Item: Identifiable, Equatable {
        let fileId: String
        let title: String
        let subtitle: String?
        let isFailure: Bool

        var id: String { fileId }
    }

    let items: [Item]
    @Environment(AppModel.self) private var app
    @State private var images: [String: PlatformImage] = [:]
    @State private var failed: Set<String> = []
    @State private var selected: Item?

    private var columns: [GridItem] {
        [GridItem(.adaptive(minimum: 150, maximum: 240), spacing: 8)]
    }

    var body: some View {
        if !items.isEmpty {
            LazyVGrid(columns: columns, alignment: .leading, spacing: 8) {
                ForEach(items) { item in
                    Button {
                        PlatformHaptics.tap()
                        selected = item
                    } label: {
                        thumbnailCard(item)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("landing-evidence-thumb-\(item.fileId)")
                }
            }
            .task(id: items.map(\.fileId)) {
                await loadThumbnails()
            }
            .sheet(item: $selected) { item in
                NavigationStack {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            if let img = images[item.fileId] {
                                Image(platformImage: img)
                                    .resizable()
                                    .scaledToFit()
                                    .frame(maxWidth: .infinity)
                                    .clipShape(RoundedRectangle(cornerRadius: 8))
                            } else {
                                ProgressView()
                                    .frame(maxWidth: .infinity, minHeight: 200)
                            }
                            Text(item.title).font(.orbitSubtext.weight(.semibold))
                            if let subtitle = item.subtitle, !subtitle.isEmpty {
                                Text(subtitle).font(.orbitLabel).foregroundStyle(.secondary)
                            }
                        }
                        .padding(16)
                    }
                    .navigationTitle(item.title)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done") { selected = nil }
                        }
                    }
                }
                #if os(macOS)
                .frame(minWidth: 520, minHeight: 420)
                #endif
            }
        }
    }

    private func thumbnailCard(_ item: Item) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ZStack {
                RoundedRectangle(cornerRadius: 7)
                    .fill(item.isFailure ? Color.red.opacity(0.08) : Color.secondary.opacity(0.08))
                    .frame(height: 84)
                if let img = images[item.fileId] {
                    Image(platformImage: img)
                        .resizable()
                        .scaledToFill()
                        .frame(maxWidth: .infinity)
                        .frame(height: 84)
                        .clipped()
                        .clipShape(RoundedRectangle(cornerRadius: 7))
                } else if failed.contains(item.fileId) {
                    Image(systemName: "photo")
                        .font(.title3)
                        .foregroundStyle(.secondary)
                } else {
                    ProgressView().controlSize(.small)
                }
            }
            Text(item.title)
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(item.isFailure ? Color.red : Color.primary)
                .lineLimit(1)
                .truncationMode(.middle)
            if let subtitle = item.subtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .font(.orbitMeta)
                    .foregroundStyle(item.isFailure ? Color.secondary : Color.green)
                    .lineLimit(2)
            }
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            (item.isFailure ? Color.red.opacity(0.04) : Color.secondary.opacity(0.04)),
            in: RoundedRectangle(cornerRadius: 10)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder((item.isFailure ? Color.red : Color.secondary).opacity(0.24), lineWidth: 1)
        )
    }

    private func loadThumbnails() async {
        guard let baseURL = app.baseURL else { return }
        let api = APIClient(baseURL: baseURL, tokenStore: app.tokenStore)
        for item in items where images[item.fileId] == nil && !failed.contains(item.fileId) {
            do {
                let data = try await api.downloadAttachment(item.fileId)
                if let img = PlatformImage(data: data) {
                    images[item.fileId] = img
                } else {
                    failed.insert(item.fileId)
                }
            } catch {
                failed.insert(item.fileId)
            }
        }
    }
}
