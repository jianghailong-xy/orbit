import SwiftUI
import OrbitKit

/// The card and its viewer share download results, including results that arrive while paging.
@Observable
private final class LandingEvidenceDownloads {
    var results: [String: LandingEvidenceDownload<PlatformImage>] = [:]
}

struct LandingEvidenceThumbnailGrid: View {
    let items: [InlineLandingCopy.EvidenceItem]
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @State private var downloads = LandingEvidenceDownloads()
    @State private var expanded: Set<String> = []
    @State private var wide = false
    @State private var previewTarget: ImagePreviewTarget?
    @Namespace private var previewNS

    private var fileIDs: [String] {
        var seen: Set<String> = []
        return items.flatMap(\.fileIds).filter { seen.insert($0).inserted }
    }

    var body: some View {
        let discarded = Set(downloads.results.compactMap { $0.value.isDiscarded ? $0.key : nil })
        let gallery = LandingEvidenceGallery(checks: items, excluding: discarded)
        VStack(spacing: 8) {
            ForEach(gallery.rows) { row in
                evidenceRow(row, in: gallery)
            }
        }
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: Bool.self) { $0.size.width >= 480 } action: { wide = $0 }
        .task(id: fileIDs) { await loadThumbnails() }
        .imagePreview($previewTarget, images: gallery.pages.map(previewPage), ns: previewNS)
    }

    private func evidenceRow(_ row: LandingEvidenceGallery.Row, in gallery: LandingEvidenceGallery) -> some View {
        let tint: Color = row.check.isFailure ? .red : .secondary
        let count = InlineLandingCopy.Words(l10n).screenshotsLabel(row.total)
        let height: CGFloat = row.total == 1 ? (wide ? 220 : 160) : (wide ? 148 : 112)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                LandingEvidenceStatusMark(status: row.check.status)
                if let name = row.check.name {
                    Text(name).font(.orbitSubtext.weight(.semibold)).lineLimit(1)
                    Spacer(minLength: 0)
                    Text(count).font(.orbitLabel).foregroundStyle(.secondary).fixedSize()
                } else {
                    Text(count).font(.orbitSubtext.weight(.semibold)).lineLimit(1)
                }
            }
            .accessibilityElement(children: .combine)

            LazyVGrid(columns: Array(repeating: GridItem(.flexible(minimum: 0), spacing: 6),
                                     count: row.thumbnails.count), spacing: 0) {
                ForEach(Array(row.thumbnails.enumerated()), id: \.element.id) { offset, page in
                    thumbnail(page, row: row, offset: offset, height: height) {
                        guard let index = gallery.index(of: page.id) else { return }
                        PlatformHaptics.tap()
                        previewTarget = ImagePreviewTarget(index: index, id: page.id)
                    }
                }
            }

            if row.check.showsConclusion, let text = row.check.caption, !text.isEmpty {
                LandingEvidenceConclusion(text: text, name: row.check.name, placement: .row,
                                          expanded: Binding(
                                            get: { expanded.contains(row.id) },
                                            set: { if $0 { expanded.insert(row.id) } else { expanded.remove(row.id) } }
                                          ))
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(0.04), in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(tint.opacity(0.24), lineWidth: 1)
            .allowsHitTesting(false))
        .accessibilityIdentifier("landing-evidence-thumb-\(row.id)")
    }

    @ViewBuilder
    private func thumbnail(_ page: LandingEvidenceGallery.Page, row: LandingEvidenceGallery.Row,
                           offset: Int, height: CGFloat, open: @escaping () -> Void) -> some View {
        let extra = offset == 2 ? row.overflow : 0
        let label = pictureLabel(row.check.name, index: offset, count: row.total)
        let state = downloads.results[page.fileId] ?? .loading
        switch state {
        case .ready(let image):
            let showsWhole = row.total == 1 && image.size.height > image.size.width
            previewButton(page.id, action: open) {
                tile(height: height, alignment: showsWhole ? .center : .top) {
                    if showsWhole {
                        Image(platformImage: image).resizable().scaledToFit()
                    } else {
                        Image(platformImage: image).resizable().scaledToFill()
                    }
                }
                .overlay { overflowShade(extra) }
                .clipShape(RoundedRectangle(cornerRadius: 7))
            }
            .accessibilityLabel(label)
            .accessibilityIdentifier("landing-evidence-image-\(page.fileId)")
        case .loading:
            tile(height: height) { if extra == 0 { ProgressView().controlSize(.small) } }
                .overlay { overflowShade(extra) }
                .clipShape(RoundedRectangle(cornerRadius: 7))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(label)
                .accessibilityValue(l10n.t(OrbitL10n.Sessions.transcriptLoadingImage))
        case .failed:
            Button { retry(page.fileId) } label: {
                tile(height: height) {
                    VStack(spacing: 4) {
                        Text(l10n.t(OrbitL10n.Drive.viewerPictureFailed))
                            .font(.orbitMeta).foregroundStyle(.secondary)
                        Text(l10n.t(OrbitL10n.Common.retry))
                            .font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.accentColor)
                    }
                    .multilineTextAlignment(.center)
                    .padding(6)
                }
                .overlay(alignment: .topTrailing) {
                    if extra > 0 {
                        Text("+\(extra)").font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 7).padding(.vertical, 1)
                            .background(.black.opacity(0.5), in: Capsule())
                            .padding(6)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.transcriptRetryOpening, ["name": .text(label)]))
        case .discarded:
            EmptyView()
        }
    }

    private func tile<Content: View>(height: CGFloat, alignment: Alignment = .center,
                                     @ViewBuilder content: @escaping () -> Content) -> some View {
        Color.secondary.opacity(0.08)
            .frame(height: height)
            .overlay(alignment: .top) {
                // Constrain the alignment of the crop to the original top edge.
                GeometryReader { geo in
                    content()
                        .frame(width: geo.size.width, height: geo.size.height, alignment: alignment)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 7))
            .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Color.secondary.opacity(0.24), lineWidth: 1)
                .allowsHitTesting(false))
    }

    @ViewBuilder
    private func overflowShade(_ extra: Int) -> some View {
        if extra > 0 {
            Color.black.opacity(0.5)
                .overlay { Text("+\(extra)").font(.orbitLandingScreenshotOverflow).foregroundStyle(.white) }
                .allowsHitTesting(false)
        }
    }

    @ViewBuilder
    private func previewButton<Content: View>(_ id: String, action: @escaping () -> Void,
                                              @ViewBuilder label: () -> Content) -> some View {
        let button = Button(action: action) { label().contentShape(Rectangle()) }.buttonStyle(.plain)
        #if os(iOS)
        if #available(iOS 18.0, *) {
            button.matchedTransitionSource(id: id, in: previewNS)
        } else {
            button
        }
        #else
        button
        #endif
    }

    private func pictureLabel(_ name: String?, index: Int, count: Int) -> String {
        var args: [String: OrbitL10n.Argument] = ["index": .number(index + 1), "count": .number(count)]
        if let name {
            args["check"] = .text(name)
            return l10n.t(OrbitL10n.Projects.landingShotOf, args)
        }
        return l10n.t(OrbitL10n.Sessions.transcriptImageOf, args)
    }

    private func previewPage(_ page: LandingEvidenceGallery.Page) -> PreviewImage {
        .landingEvidence(page, download: { downloads.results[page.fileId] ?? .loading },
                         retry: { retry(page.fileId) })
    }

    private func loadThumbnails() async {
        guard let baseURL = app.baseURL else { return }
        let api = APIClient(baseURL: baseURL, tokenStore: app.tokenStore)
        let pending = fileIDs.filter { downloads.results[$0] == nil }
        await withTaskGroup(of: (String, Result<FetchedAttachment, Error>).self) { group in
            for id in pending {
                group.addTask {
                    do { return (id, .success(try await api.downloadAttachmentWithMetadata(id))) }
                    catch { return (id, .failure(error)) }
                }
            }
            for await (id, result) in group where !Task.isCancelled {
                downloads.results[id] = LandingEvidenceDownload(result, decode: { PlatformImage(data: $0) })
            }
        }
    }

    private func retry(_ id: String) {
        guard let baseURL = app.baseURL, downloads.results[id]?.startRetry() == true else { return }
        let api = APIClient(baseURL: baseURL, tokenStore: app.tokenStore)
        Task {
            let result: Result<FetchedAttachment, Error>
            do { result = .success(try await api.downloadAttachmentWithMetadata(id)) }
            catch { result = .failure(error) }
            downloads.results[id] = LandingEvidenceDownload(result, decode: { PlatformImage(data: $0) })
        }
    }
}

struct LandingEvidenceStatusMark: View {
    let status: LandingEvidenceGallery.Status
    @Environment(\.l10n) private var l10n

    var body: some View {
        let mark: (symbol: String, tint: Color, key: String)
        switch status {
        case .failed: mark = ("xmark.circle.fill", .red, OrbitL10n.Projects.landingCardStepFailed)
        case .needsDecision: mark = ("diamond.fill", .orange, OrbitL10n.Projects.landingReviewNeedsADecision)
        case .passed: mark = ("checkmark.circle.fill", .green, OrbitL10n.Projects.landingCardStepPassed)
        }
        return Image(systemName: mark.symbol)
            .font(.orbitLabel)
            .foregroundStyle(mark.tint)
            .frame(width: 14)
            .accessibilityLabel(l10n.t(mark.key))
    }
}

/// Measures the actual truncation, including at narrow widths and larger text sizes.
struct LandingEvidenceConclusion: View {
    enum Placement { case row, phoneViewer, macViewer }

    let text: String
    let name: String?
    let placement: Placement
    @Binding var expanded: Bool
    @Environment(\.l10n) private var l10n
    @State private var shownHeight: CGFloat = 0
    @State private var fullHeight: CGFloat = 0

    var body: some View {
        if placement == .macViewer {
            HStack(spacing: 10) {
                conclusion
                if canExpand { toggle }
            }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                if placement == .phoneViewer && expanded {
                    ViewThatFits(in: .vertical) {
                        expandedConclusion
                        ScrollView { expandedConclusion }
                    }
                } else {
                    conclusion
                }
                if canExpand { toggle }
            }
        }
    }

    private var canExpand: Bool { expanded || fullHeight > shownHeight + 1 }

    private var expandedConclusion: some View {
        Text(text)
            .font(.orbitLabel)
            .foregroundStyle(.white.opacity(0.86))
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var conclusion: some View {
        let lineLimit: Int? = expanded && placement == .row ? nil : (placement == .macViewer ? 1 : 2)
        return Text(text)
            .lineLimit(lineLimit)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shownHeight = $0 }
            .background(alignment: .topLeading) {
                Text(text)
                    .fixedSize(horizontal: false, vertical: true)
                    .hidden()
                    .accessibilityHidden(true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
            }
            .font(.orbitLabel)
            .foregroundStyle(placement == .row ? Color.secondary : .white.opacity(0.72))
    }

    private var toggle: some View {
        let label = l10n.t(expanded ? OrbitL10n.Common.showLess : OrbitL10n.Projects.landingChangeShowMore)
        let key = expanded ? OrbitL10n.Projects.landingShotShowLessOf : OrbitL10n.Projects.landingShotShowMoreOf
        #if os(iOS)
        let touchHeight: CGFloat = 44
        #else
        let touchHeight: CGFloat = 24
        #endif
        let title = Text(label)
            .font(.orbitLabel.weight(.semibold))
            .foregroundStyle(placement == .row ? Color.accentColor : .white)
            .fixedSize()
        // Center the hit area on the title. The conclusion and the row's padding
        // give it room on both sides without changing the row or caption height.
        return title.hidden().accessibilityHidden(true)
            .overlay {
                Button { expanded.toggle() } label: {
                    title
                        .frame(minHeight: touchHeight)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(name.map { l10n.t(key, ["check": .text($0)]) } ?? label)
            }
    }
}
