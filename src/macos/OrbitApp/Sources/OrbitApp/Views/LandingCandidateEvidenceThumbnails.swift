import SwiftUI
import OrbitKit

/// Renders authenticated evidence screenshots with tap-to-inspect preview.
struct LandingEvidenceThumbnailGrid: View {
    struct Item: Identifiable, Equatable {
        let id: String
        let fileIds: [String]
        let title: String?
        let subtitle: String?
        let isFailure: Bool

        init(fileId: String, title: String, subtitle: String?, isFailure: Bool) {
            id = fileId
            fileIds = [fileId]
            self.title = title
            self.subtitle = subtitle
            self.isFailure = isFailure
        }

        init(_ evidence: InlineLandingCopy.EvidenceItem) {
            id = evidence.stepId
            fileIds = evidence.fileIds
            title = nil
            subtitle = evidence.caption
            isFailure = evidence.isFailure
        }
    }

    struct Picture {
        let image: PlatformImage
        let name: String?

        init?(_ file: FetchedAttachment?) {
            guard let file, file.mime?.hasPrefix("image/") == true,
                  let image = PlatformImage(data: file.data) else { return nil }
            self.image = image
            let name = file.fileName?.trimmingCharacters(in: .whitespacesAndNewlines)
            self.name = name?.isEmpty == false ? name : nil
        }
    }

    let items: [Item]
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @State private var pictures: [String: Picture] = [:]
    @State private var resolvedFileIds: Set<String> = []
    @State private var selected: Item?
    @State private var previewTarget: ImagePreviewTarget?
    @Namespace private var previewNS

    private var columns: [GridItem] {
        [GridItem(.adaptive(minimum: 150, maximum: 240), spacing: 8)]
    }

    var body: some View {
        let visible = items.filter { $0.fileIds.contains { pictures[$0] != nil } }
        VStack(spacing: 0) {
            if !visible.isEmpty {
                LazyVGrid(columns: columns, alignment: .leading, spacing: 8) {
                    ForEach(visible) { item in
                        let images = item.fileIds.compactMap { pictures[$0] }
                        if let cover = images.first {
                            Button {
                                PlatformHaptics.tap()
                                selected = item
                            } label: {
                                thumbnailCard(item, cover: cover, count: images.count)
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("landing-evidence-thumb-\(item.id)")
                        }
                    }
                }
            }
        }
        .task(id: items.flatMap(\.fileIds)) {
            await loadThumbnails()
        }
        .sheet(item: $selected) { item in
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(item.fileIds, id: \.self) { fileId in
                            if let picture = pictures[fileId] {
                                Image(platformImage: picture.image)
                                    .resizable()
                                    .scaledToFit()
                                    .frame(maxWidth: .infinity)
                                    .clipShape(RoundedRectangle(cornerRadius: 8))
                                    .imageTap({ openPreview(fileId, in: item) }, sourceID: fileId, ns: previewNS)
                                    .accessibilityAddTraits(.isButton)
                                    .accessibilityLabel(item.title ?? picture.name ?? InlineLandingCopy.Words(l10n).screenshotLink)
                                    .accessibilityIdentifier("landing-evidence-image-\(fileId)")
                                if let name = item.title ?? picture.name {
                                    Text(name).font(.orbitSubtext.weight(.semibold))
                                }
                            }
                        }
                        if let subtitle = item.subtitle, !subtitle.isEmpty {
                            Text(subtitle).font(.orbitLabel).foregroundStyle(.secondary)
                        }
                    }
                    .padding(16)
                }
                .navigationTitle(item.title ?? InlineLandingCopy.Words(l10n).screenshotLink)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(l10n.t(OrbitL10n.Common.done)) { selected = nil }
                    }
                }
            }
            #if os(macOS)
            .frame(minWidth: 520, minHeight: 420)
            #endif
            // On the sheet's content: the viewer has to open above the sheet, not behind it.
            .imagePreview($previewTarget, images: previewImages(item), ns: previewNS)
        }
    }

    private func previewImages(_ item: Item) -> [PreviewImage] {
        item.fileIds.compactMap { fileId in
            pictures[fileId].map { .inline(id: fileId, image: $0.image, title: item.title ?? $0.name) }
        }
    }

    private func openPreview(_ fileId: String, in item: Item) {
        guard let index = previewImages(item).firstIndex(where: { $0.id == fileId }) else { return }
        previewTarget = ImagePreviewTarget(index: index, id: fileId)
    }

    private func thumbnailCard(_ item: Item, cover: Picture, count: Int) -> some View {
        let name = item.title ?? cover.name
        let label = count > 1 ? "\(name ?? InlineLandingCopy.Words(l10n).screenshotLink) +\(count - 1)" : name
        return VStack(alignment: .leading, spacing: 6) {
            Color.clear
                .frame(height: 84)
                .overlay(alignment: .top) {
                    Image(platformImage: cover.image)
                        .resizable()
                        .scaledToFill()
                }
                .clipped()
                .clipShape(RoundedRectangle(cornerRadius: 7))
            if let label {
                Text(label)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(item.isFailure ? Color.red : Color.primary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            if let subtitle = item.subtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .font(.orbitMeta)
                    .foregroundStyle(Color.secondary)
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
        for fileId in items.flatMap(\.fileIds) where !resolvedFileIds.contains(fileId) {
            let file = try? await api.downloadAttachmentWithMetadata(fileId)
            guard !Task.isCancelled else { return }
            pictures[fileId] = Picture(file)
            resolvedFileIds.insert(fileId)
        }
    }
}
