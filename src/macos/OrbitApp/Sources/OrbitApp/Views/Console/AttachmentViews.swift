import SwiftUI
import OrbitKit

// A user turn's attachment views: the large fitted image thumbnail, the uniform square grid tile,
// the non-image file chip, and the wrapping FlowLayout that arranges them. Split out of
// ConsoleView.swift; the full-screen viewer a thumbnail tap opens lives in ImageViewer.swift.

/// A user-turn image attachment: fetched once via the shared cache and shown as a rounded thumbnail
/// (web's `.chat-image`). Falls back to a file chip if the bytes don't decode as an image. On iOS,
/// tapping the thumbnail opens a full-screen, pinch-to-zoom viewer (web-preview parity).
struct ChatAttachmentImage: View {
    let attachment: TurnAttachment
    var onTap: () -> Void
    var sourceID: String
    var ns: Namespace.ID
    @Environment(AttachmentImageStore.self) private var store
    /// The session's known picture sizes (see `TranscriptState.imageSizes`); empty outside a console.
    @Environment(\.attachmentImageSizes) private var imageSizes

    // Thumbnail cap. iOS enlarges the sent image so a screenshot reads on a phone, and allows extra
    // height so a portrait shot isn't squeezed into a thin sliver; macOS keeps a compact 220² since
    // thumbnails sit in a wide window. A tap opens the full-screen viewer for anything finer.
    #if os(iOS)
    private static let cap = CGSize(width: 300, height: 360)
    #else
    private static let cap = CGSize(width: 220, height: 220)
    #endif

    /// Scale the source down (or up) to touch the cap while keeping its aspect ratio, and give the
    /// thumbnail that exact size. A `maxWidth/maxHeight` frame is greedy — it fills the whole cap box
    /// and letterboxes a mismatched-aspect image inside, so the rounded border wraps empty space
    /// around a portrait shot. An exact frame makes the border hug the image with no blank margin.
    /// The placeholder sized from a stored size goes through the same function, so it is the frame
    /// the picture then takes.
    private static func fitted(_ src: CGSize) -> CGSize {
        ImageFit.fitted(src, cap: cap, upscale: true)
    }

    /// The picture's size as the server stored it, when any event or the ref itself states it.
    private var knownSize: ImageSize? { imageSizes[attachment.id] ?? attachment.size }

    var body: some View {
        Group {
            if let img = store.image(for: attachment.id) {
                // From the stored size when there is one, the frame its placeholder held; else as it always was.
                let size = Self.fitted(knownSize?.cgSize ?? img.size)
                Image(platformImage: img)
                    .resizable().scaledToFit()
                    .frame(width: size.width, height: size.height)
                    .clipShape(RoundedRectangle(cornerRadius: SentImageGrid.cornerRadius))
                    .overlay {
                        RoundedRectangle(cornerRadius: SentImageGrid.cornerRadius)
                            .strokeBorder(.primary.opacity(0.12))
                    }
                    .imageTap(onTap, sourceID: sourceID, ns: ns)
                    .shadow(color: .black.opacity(0.05), radius: 3, y: 1)
            } else if let expired = store.expiry(attachment.id) {
                ExpiredAttachmentFace(at: expired.expiredAt).frame(width: 120, height: 90)
            } else if store.isNotImage(attachment.id) {
                ChatAttachmentFile(attachment: attachment)   // not an image after all
            } else {
                // Waiting for the bytes: in the picture's own box when its size is known, so nothing
                // moves when it lands.
                let size = knownSize.map { Self.fitted($0.cgSize) } ?? CGSize(width: 120, height: 90)
                RoundedRectangle(cornerRadius: SentImageGrid.cornerRadius)
                    .fill(.quaternary)
                    .frame(width: size.width, height: size.height)
            }
        }
        .loadsAttachmentImage(attachment.id, from: store)
    }
}

/// A non-image attachment: a file card (docs/mocks/chat-file-attachment, option A; web's
/// `.chat-file.is-card`) — a badge for its kind, the name, and the kind or what is happening to it
/// under the name. Tapping it fetches the bytes and previews text in-app or hands other formats to
/// the platform. A file that turns out not to decode as an image lands here too, so the card a
/// screenshot falls back to is reachable as well.
struct ChatAttachmentFile: View {
    let attachment: TurnAttachment
    @Environment(AttachmentImageStore.self) private var store
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.openTextFilePreview) private var openTextFilePreview
    @Environment(\.l10n) private var l10n
    @State private var fetching = false
    /// The viewer outside a transcript (task detail, a review sheet, a guest view), where no host opens it.
    @State private var fallbackPreview: TextFilePreviewTarget?
    @State private var resolvedAttachment: ResolvedAttachment?
    #if os(macOS)
    @State private var macFallbackPreview: FilePreviewRequest?
    #endif

    private struct ResolvedAttachment {
        let id: String
        let name: String
        let mime: String?
        let kind: FilePreviewKind?
    }

    private var resolvedHit: ResolvedAttachment? {
        guard let hit = resolvedAttachment, hit.id == attachment.id else { return nil }
        return hit
    }
    private var baseName: String { attachment.name ?? l10n.t(OrbitL10n.Sessions.transcriptUntitledFile) }
    private var name: String { resolvedHit?.name ?? baseName }
    private var effectiveMime: String? { resolvedHit?.mime ?? attachment.mime }
    private var kind: FileKind { FileKind(name: resolvedHit?.name ?? attachment.name, mime: effectiveMime) }
    #if os(macOS)
    private var previewRequest: FilePreviewRequest? {
        guard let previewKind = FilePreviewLogic.previewKind(name: name, mime: effectiveMime) ?? resolvedHit?.kind else { return nil }
        return FilePreviewRequest(
            key: "attachment:\(attachment.id)",
            name: name,
            path: nil,
            mime: effectiveMime,
            source: .attachment(id: attachment.id),
            kind: previewKind
        )
    }

    private var isOpenInPanel: Bool {
        previewRequest.map { app?.isMacFilePreviewOpen(key: $0.key) == true } ?? false
    }
    #endif

    #if os(iOS)
    private static let width: CGFloat = 260
    #else
    private static let width: CGFloat = 240
    #endif

    /// The card's face: the kind's badge, then the name over `line`.
    private func face(_ line: some View, expired: Bool = false) -> some View {
        HStack(spacing: 11) {
            FileKindIcon(kind: kind).opacity(expired ? 0.45 : 1)
            VStack(alignment: .leading, spacing: 1) {
                Text(name).font(.orbitSubtext.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                    .foregroundStyle(expired ? .secondary : .primary)
                line.font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 9).padding(.leading, 9).padding(.trailing, 12)
        .frame(width: Self.width, alignment: .leading)
        .contentShape(RoundedRectangle(cornerRadius: 14))
    }

    /// Its bytes have gone, so there is nothing to press or to try again.
    private func expiredChip(_ expired: ExpiredAttachment) -> some View {
        face(Text(l10n.expiredLine(expired.expiredAt)), expired: true)
            .background(.gray.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
            .overlay {
                RoundedRectangle(cornerRadius: 14).strokeBorder(.secondary.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
            }
    }

    var body: some View {
        if let expired = store.expiry(attachment.id) {
            expiredChip(expired)
        } else {
            chip
        }
    }

    private var chip: some View {
        #if os(macOS)
        let activeOpen = isOpenInPanel
        let chipFill = activeOpen ? OrbitTokens.Palette.brandTint : Color.orbitSurface
        let chipStroke = activeOpen ? OrbitTokens.Palette.brandBorder : Color.primary.opacity(0.12)
        let helpKey = activeOpen ? OrbitL10n.Sessions.transcriptCloseNamed
            : previewRequest != nil ? OrbitL10n.Sessions.transcriptPreviewNamed : OrbitL10n.Sessions.transcriptOpenNamed
        #else
        let chipFill = Color.orbitSurface
        let chipStroke = Color.primary.opacity(0.12)
        let helpKey = OrbitL10n.Sessions.transcriptOpenNamed
        #endif
        return Button { fetch() } label: {
            face(Group {
                if fetching {
                    HStack(spacing: 5) { ProgressView().controlSize(.mini); Text(l10n.t(OrbitL10n.Sessions.transcriptOpening)) }
                } else {
                    Text(kind.kind)
                }
            })
            .background(chipFill, in: RoundedRectangle(cornerRadius: 14))
            .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(chipStroke) }
        }
        .buttonStyle(.plain)
        .disabled(fetching)
        .help(l10n.t(helpKey, ["name": .text(name)]))
        .textFilePreview($fallbackPreview, app: app)
        #if os(macOS)
        .sheet(item: $macFallbackPreview) { target in
            FilePreviewDialogSheet(file: target)
        }
        #endif
    }

    /// Attachments and generated file links use the same text reader; other formats keep the
    /// platform's share sheet on iOS and go through `FileHandoff`'s list on a Mac.
    private func fetch() {
        #if os(macOS)
        if let request = previewRequest {
            if app?.macFilePreviewPanelAvailable == true {
                app?.openMacFilePreview(request)
            } else {
                macFallbackPreview = request
            }
            return
        }
        #endif
        guard !fetching else { return }
        fetching = true
        let requestedName = name
        let requestedMime = effectiveMime
        let shouldProbeMetadata = resolvedHit == nil && attachment.mime == nil && !FilePreviewLogic.hasFileExtension(attachment.name)
        Task {
            defer { fetching = false }
            guard let file = await store.resolveAttachmentFile(attachment.id, name: requestedName, mime: requestedMime,
                                                               probe: shouldProbeMetadata) else {
                // Told its bytes went, the chip says so; anything else may come back.
                if store.expiry(attachment.id) == nil {
                    app?.showToast(l10n.t(OrbitL10n.Sessions.transcriptOpenFailed), detail: requestedName, tone: .error)
                }
                return
            }
            if shouldProbeMetadata {
                resolvedAttachment = ResolvedAttachment(id: attachment.id, name: file.name, mime: file.mime, kind: file.kind)
                #if os(macOS)
                if let previewKind = file.kind {
                    let request = FilePreviewRequest(
                        key: "attachment:\(attachment.id)",
                        name: file.name,
                        path: nil,
                        mime: file.mime,
                        source: .attachment(id: attachment.id),
                        kind: previewKind
                    )
                    if app?.macFilePreviewPanelAvailable == true {
                        app?.openMacFilePreview(request)
                    } else {
                        macFallbackPreview = request
                    }
                    return
                }
                #endif
            }
            if let preview = TextFilePreview(data: file.data, fileName: file.name, mime: file.mime) {
                let target = TextFilePreviewTarget(preview: preview, data: file.data, title: file.name)
                if let openTextFilePreview {
                    openTextFilePreview(target)
                } else {
                    fallbackPreview = target
                }
            } else if !FileHandoff.deliver(file.data, named: file.name, app: app) {
                app?.showToast(l10n.t(OrbitL10n.Sessions.transcriptOpenFailed), detail: file.name, tone: .error)
            }
        }
    }
}

/// A sent file's icon: a page in its kind's colour, a folded corner, and the badge along its foot.
struct FileKindIcon: View {
    let kind: FileKind
    /// Smaller than a sent file's in the composer's card.
    var scale: CGFloat = 1

    private var color: Color {
        switch kind.tone {
        case .grey: Color(red: 0.557, green: 0.557, blue: 0.576)
        case .red: Color(red: 0.898, green: 0.282, blue: 0.231)
        case .brown: Color(red: 0.690, green: 0.478, blue: 0.165)
        case .green: Color(red: 0.184, green: 0.620, blue: 0.357)
        case .blue: Color(red: 0.227, green: 0.482, blue: 0.835)
        }
    }

    var body: some View {
        UnevenRoundedRectangle(topLeadingRadius: 5, bottomLeadingRadius: 5, bottomTrailingRadius: 5, topTrailingRadius: 11)
            .fill(color)
            .overlay(alignment: .topTrailing) {
                UnevenRoundedRectangle(bottomLeadingRadius: 4).fill(.white.opacity(0.45)).frame(width: 11, height: 11)
            }
            .overlay(alignment: .bottom) {
                Text(kind.badge).font(.orbitMicroBadge.weight(.bold)).tracking(0.3)
                    .foregroundStyle(.white).lineLimit(1).minimumScaleFactor(0.7)
                    .padding(.horizontal, 2).padding(.bottom, 6)
            }
            .frame(width: 34, height: 42)
            // The fold keeps inside the rounded corner.
            .clipShape(UnevenRoundedRectangle(topLeadingRadius: 5, bottomLeadingRadius: 5, bottomTrailingRadius: 5, topTrailingRadius: 11))
            .scaleEffect(scale)
            .frame(width: 34 * scale, height: 42 * scale)
            .accessibilityHidden(true)
    }
}

/// A user-turn image attachment rendered as a uniform square thumbnail — the tile used when a turn
/// carries two or more images (WeChat-style grid). A single image keeps `ChatAttachmentImage`'s
/// larger fitted look. Falls back to a file chip if the bytes don't decode.
struct ChatAttachmentThumb: View {
    let attachment: TurnAttachment
    var side: CGFloat
    var onTap: () -> Void
    var sourceID: String
    var ns: Namespace.ID
    @Environment(AttachmentImageStore.self) private var store

    var body: some View {
        Group {
            if let img = store.image(for: attachment.id) {
                Image(platformImage: img)
                    .resizable()
                    .scaledToFill()
                    .frame(width: side, height: side)
                    .clipShape(RoundedRectangle(cornerRadius: SentImageGrid.cornerRadius))
                    .overlay {
                        RoundedRectangle(cornerRadius: SentImageGrid.cornerRadius)
                            .strokeBorder(.primary.opacity(0.12))
                    }
                    .imageTap(onTap, sourceID: sourceID, ns: ns)
                    .shadow(color: .black.opacity(0.05), radius: 3, y: 1)
            } else if let expired = store.expiry(attachment.id) {
                ExpiredAttachmentFace(at: expired.expiredAt).frame(width: side, height: side)
            } else if store.isNotImage(attachment.id) {
                ChatAttachmentFile(attachment: attachment)   // not an image after all
            } else {
                RoundedRectangle(cornerRadius: SentImageGrid.cornerRadius).fill(.quaternary)
                    .frame(width: side, height: side)
            }
        }
        .loadsAttachmentImage(attachment.id, from: store)
    }
}

/// Minimal wrapping layout (like CSS `flex-wrap`): packs subviews onto rows and drops onto a new
/// row when the next one wouldn't fit (or when `maxPerRow` is reached), sizing the block to its
/// content so a trailing VStack still right-aligns it under the bubble. Setting `alignment` to
/// `.trailing` right-aligns partial rows as well (e.g. user-turn attachments above a right-aligned
/// bubble). Fixes several thumbnails / chips overflowing one HStack off the edge of a phone screen.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6
    /// The gap between rows, when it differs from the one between items (CSS `gap: 4px 14px`).
    var lineSpacing: CGFloat? = nil
    var alignment: HorizontalAlignment = .leading
    var maxPerRow: Int? = nil

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(maxWidth: proposal.width ?? .infinity, subviews: subviews)
        let width = rows.map(\.width).max() ?? 0
        let height = rows.reduce(CGFloat(0)) { $0 + $1.height } + (lineSpacing ?? spacing) * CGFloat(max(0, rows.count - 1))
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(maxWidth: bounds.width, subviews: subviews) {
            var x: CGFloat
            switch alignment {
            case .trailing: x = bounds.maxX - row.width
            case .center: x = bounds.minX + (bounds.width - row.width) / 2
            default: x = bounds.minX
            }
            for i in row.items {
                let size = subviews[i].sizeThatFits(.unspecified)
                subviews[i].place(at: CGPoint(x: x, y: y), anchor: .topLeading, proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + (lineSpacing ?? spacing)
        }
    }

    private struct Row { var items: [Int] = []; var width: CGFloat = 0; var height: CGFloat = 0 }

    private func arrange(maxWidth: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        var row = Row()
        for i in subviews.indices {
            let size = subviews[i].sizeThatFits(.unspecified)
            let needed = row.items.isEmpty ? size.width : row.width + spacing + size.width
            let hitRowLimit = maxPerRow.map { row.items.count >= $0 } ?? false
            if !row.items.isEmpty, needed > maxWidth || hitRowLimit {
                rows.append(row)
                row = Row(items: [i], width: size.width, height: size.height)
            } else {
                row.width = row.items.isEmpty ? size.width : row.width + spacing + size.width
                row.height = max(row.height, size.height)
                row.items.append(i)
            }
        }
        if !row.items.isEmpty { rows.append(row) }
        return rows
    }
}
