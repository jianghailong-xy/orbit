import SwiftUI
import OrbitKit
#if os(macOS)
import AppKit
#elseif os(iOS)
import Photos
#endif

// The full-screen image viewer (iOS) / dark preview sheet (macOS) any thumbnail opens, the
// presentation helper that hosts it, and the menu a long press on its image opens. Split out of
// ConsoleView.swift.

/// One page of the image viewer. An attachment resolves through the shared `AttachmentImageStore` —
/// the pager may open on a page whose bytes the bounded cache evicted, and only the store can fetch
/// them back. A tool-result image and a staged composer draft already hold their decoded bytes, so
/// they carry them directly.
enum PreviewImage: Identifiable {
    /// `id` names the page (spelled as `SessionPreviewImages` spells it); `attachmentID` is the store's.
    case attachment(id: String, attachmentID: String, title: String? = nil)
    case inline(id: String, image: PlatformImage, title: String? = nil)
    case landingEvidence(LandingEvidenceGallery.Page,
                         download: () -> LandingEvidenceDownload<PlatformImage>, retry: () -> Void)

    /// Doubles as the iOS-18 zoom-transition source id, so it has to match the `imageTap` of the
    /// thumbnail this page belongs to.
    var id: String {
        switch self {
        case .attachment(let id, _, _): return id
        case .inline(let id, _, _): return id
        case .landingEvidence(let page, _, _): return page.id
        }
    }

    /// Optional filename or caption shown in the macOS preview sheet's header.
    var title: String? {
        switch self {
        case .attachment(_, _, let title): return title
        case .inline(_, _, let title): return title
        case .landingEvidence: return nil
        }
    }

    var caption: LandingEvidenceGallery.Caption? {
        guard case .landingEvidence(let page, _, _) = self else { return nil }
        return page.caption
    }

    var isDiscarded: Bool {
        guard case .landingEvidence(_, let download, _) = self else { return false }
        return download().isDiscarded
    }

    /// The decoded bytes, for a page that already carries them. Nil for a store-backed attachment,
    /// whose image is whatever the store currently holds.
    var inlineImage: PlatformImage? {
        if case .inline(_, let image, _) = self { return image }
        if case .landingEvidence(_, let download, _) = self, case .ready(let image) = download() { return image }
        return nil
    }

    /// A page of the session's viewer. Nil for tool-result bytes that don't decode as an image, which
    /// the card shows no thumbnail for either.
    init?(_ ref: PreviewImageRef) {
        switch ref.source {
        case .attachment(let attachmentID):
            self = .attachment(id: ref.key, attachmentID: attachmentID)
        case .data(let data):
            guard let image = PlatformImage(data: data) else { return nil }
            self = .inline(id: ref.key, image: image)
        }
    }
}

/// The image a tap opened the full-screen pager on: `index` seeds the starting page; `id` (the
/// tapped image's `PreviewImage.id`) is the iOS-18 zoom-transition source so the viewer zooms back
/// to the right thumbnail.
struct ImagePreviewTarget: Identifiable {
    let index: Int
    let id: String
}

private struct LandingEvidencePosition: View {
    let index: Int
    let total: Int
    @Environment(\.l10n) private var l10n

    var body: some View {
        Text("\(index + 1) / \(total)")
            .monospacedDigit()
            .foregroundStyle(.white.opacity(0.92))
            .fixedSize()
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.transcriptImageOf,
                                       ["index": .number(index + 1), "count": .number(total)]))
    }
}

private struct LandingEvidenceCaptionName: View {
    let caption: LandingEvidenceGallery.Caption
    static let fill = Color(red: 24 / 255, green: 24 / 255, blue: 27 / 255)

    var body: some View {
        if let name = caption.name {
            HStack(spacing: 6) {
                LandingEvidenceStatusMark(status: caption.status)
                Text(name).font(.orbitSubtext.weight(.semibold)).foregroundStyle(.white).lineLimit(1)
            }
            .accessibilityElement(children: .combine)
        }
    }
}

private struct LandingEvidenceExpandedCaption: View {
    let text: String
    let height: CGFloat
    @State private var contentHeight: CGFloat = 0

    var body: some View {
        ScrollView {
            Text(text)
                .font(.orbitSubtext)
                .foregroundStyle(.white.opacity(0.86))
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16).padding(.vertical, 12)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
        }
        .frame(height: min(max(contentHeight, 1), max(height, 1)))
    }
}

private struct LandingEvidenceViewerRetry: View {
    let retry: () -> Void
    @Environment(\.l10n) private var l10n

    var body: some View {
        VStack(spacing: 12) {
            Text(l10n.t(OrbitL10n.Drive.viewerPictureFailed))
                .font(.orbitProse).foregroundStyle(.white.opacity(0.72))
            Button(action: retry) {
                Text(l10n.t(OrbitL10n.Common.retry))
                    .font(.orbitSubtext.weight(.semibold)).foregroundStyle(.white)
                    .padding(.horizontal, 18).padding(.vertical, 8)
                    .background(.white.opacity(0.1), in: Capsule())
                    .overlay(Capsule().strokeBorder(.white.opacity(0.24), lineWidth: 1))
            }
            .buttonStyle(.plain)
        }
    }
}

/// The console's one full-screen viewer, handed down its transcript. A thumbnail there opens it over
/// every image in the session — paging across messages, tool calls and thinking blocks — instead of
/// hosting a pager over its own message's images. Absent outside the console (task pages, the
/// composer's drafts), where a thumbnail keeps its own.
struct SessionImagePreview: Equatable {
    /// The console this viewer belongs to, and — with `ns` — all of its identity. The console rebuilds
    /// this value on every render, which while a reply streams is several times a second; compared by
    /// its closures it would never be equal, and every thumbnail and tool card reading it would
    /// re-render with the console.
    let consoleID: ObjectIdentifier
    /// The session these images belong to, for the one thing a transcript asks *about* a session
    /// rather than of its console: a file an agent named by path, which the control plane fetches
    /// from that session's runner (the artifact route). Read by the chip a path falls back to and by
    /// a prose link to one.
    let sessionID: String
    /// The zoom-transition namespace the viewer presents in; a thumbnail marks itself in it.
    let ns: Namespace.ID
    /// Opens on the page `key` names. A thumbnail the session's images don't list — Markdown in a tool
    /// card or an approval, a message still queued — pages through `fallback` from `fallbackIndex`.
    let open: (_ key: String, _ fallback: [PreviewImage], _ fallbackIndex: Int) -> Void
    /// An open tool card hands over the screenshot bytes it fetched back, so they join the pages.
    let rememberToolImages: (_ cardID: String, _ images: [Data]) -> Void
    /// The same bytes, read back: a card asks here before it asks the server (see
    /// `ToolCardView.resolveFull`). nil outside the console, and for a card that has fetched
    /// nothing back — the answer then being "ask the server", not "there is nothing".
    var toolImages: (_ cardID: String) -> [Data]? = { _ in nil }

    static func == (lhs: SessionImagePreview, rhs: SessionImagePreview) -> Bool {
        lhs.consoleID == rhs.consoleID && lhs.ns == rhs.ns
    }
}

private struct SessionImagePreviewKey: EnvironmentKey {
    static let defaultValue: SessionImagePreview? = nil
}

/// The transcript item whose Markdown is being rendered, so an image in it can name its page.
private struct PreviewOwnerIDKey: EnvironmentKey {
    static let defaultValue: String? = nil
}

extension EnvironmentValues {
    var sessionImagePreview: SessionImagePreview? {
        get { self[SessionImagePreviewKey.self] }
        set { self[SessionImagePreviewKey.self] = newValue }
    }

    var previewOwnerID: String? {
        get { self[PreviewOwnerIDKey.self] }
        set { self[PreviewOwnerIDKey.self] = newValue }
    }
}

extension View {
    /// Present the image viewer for `target`: on iOS the full-screen `ImagePagerView` zooming out of
    /// the tapped thumbnail on iOS 18+; on macOS a borderless transparent child panel covering the full
    /// hosting window (including its titlebar and toolbar) with `MacImagePreviewSheet`. Every clickable
    /// image is presented through here, so the viewer is the same wherever you click; what differs is
    /// only how far you can page — the console's viewer spans the whole session (`SessionImagePreview`),
    /// a pager elsewhere the images of the one surface you clicked into (the staged drafts, a task's
    /// Markdown). `store` is needed only for `.attachment` pages; a list of already-decoded images
    /// passes nil.
    @ViewBuilder
    func imagePreview(_ target: Binding<ImagePreviewTarget?>, images: [PreviewImage],
                      ns: Namespace.ID, store: AttachmentImageStore? = nil) -> some View {
        #if os(iOS)
        self.fullScreenCover(item: target) { t in
            let startIndex = images.first?.caption == nil ? t.index : images.firstIndex { $0.id == t.id } ?? t.index
            Group {
                if #available(iOS 18.0, *) {
                    ImagePagerView(images: images, startIndex: startIndex)
                        .navigationTransition(.zoom(sourceID: t.id, in: ns))
                } else {
                    ImagePagerView(images: images, startIndex: startIndex)
                }
            }
            .environment(store)
            .onDisappear { FullScreenCoverHold.shared.end() }
        }
        // Before the cover is presented, not on its content's appear: the split re-picks its
        // columns as the presentation starts.
        .onChange(of: target.wrappedValue?.id) { _, now in
            if now != nil { FullScreenCoverHold.shared.begin() }
        }
        #else
        self.background(
            MacImagePreviewPresenter(target: target, images: images, store: store)
                .allowsHitTesting(false)
        )
        #endif
    }

    /// Make an image thumbnail clickable/tappable to open the image viewer, and (iOS 18+) mark it as
    /// the zoom-transition source so the preview grows out of / shrinks back into this thumbnail —
    /// the WeChat-style expand animation.
    @ViewBuilder
    func imageTap(_ onTap: @escaping () -> Void, sourceID: String, ns: Namespace.ID) -> some View {
        #if os(iOS)
        let tappable = self.contentShape(Rectangle()).onTapGesture(perform: onTap)
        if #available(iOS 18.0, *) {
            tappable.matchedTransitionSource(id: sourceID, in: ns)
        } else {
            tappable
        }
        #else
        self.contentShape(Rectangle()).onTapGesture(perform: onTap)
        #endif
    }
}

#if os(iOS)
/// Full-screen, swipeable viewer over a group of images — in the console every image in the session,
/// elsewhere the images of the surface tapped. Swipe left/right to move between them; pinch or
/// double-tap to zoom, drag to pan while zoomed; drag down at fit scale to dismiss (the image shrinks
/// and the transcript shows through). A single `DragGesture` routes by direction — horizontal ⇒ page,
/// vertical ⇒ dismiss (or scroll, on a long image), any drag while zoomed ⇒ pan — so paging, dismissing
/// and panning never fight each other.
///
/// An image proportionally taller than the screen — a long screenshot — opens filling the width, top
/// edge first, since fitted whole it would be a sliver down the middle. A vertical drag scrolls it, and
/// only a pull down from its top dismisses (`ImageViewerGeometry` has the arithmetic). Holding a finger
/// on the image opens the image menu: Save to Photos, Copy, Share.
struct ImagePagerView: View {
    private let sourceImages: [PreviewImage]
    /// Set for a pager between a viewer's own bars rather than over the whole screen
    /// (`EvidenceFileViewer`): the counter and the status bar are then that viewer's to decide.
    struct Inset {
        /// `ImageViewerGeometry.longerThan`: the viewport here is not the screen.
        let longerThan: Double
        /// Told the page on screen, so that viewer can say where it is.
        let onPage: (Int) -> Void
    }
    private let inset: Inset?
    /// Only `.attachment` pages need it, so it's read optionally: a pager over in-memory images is
    /// presented without a store in its environment.
    @Environment(AttachmentImageStore.self) private var store: AttachmentImageStore?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n

    @State private var pageIndex: Int
    @State private var evidencePageID: String?
    @State private var captionHeight: CGFloat = 0
    @State private var captionExpanded = false
    @State private var pageDX: CGFloat = 0      // live horizontal paging drag
    @State private var dismissDY: CGFloat = 0   // live downward dismiss drag (fit scale only)
    @GestureState private var pinch: CGFloat = 1
    @State private var scale: CGFloat = 1        // committed zoom of the current page
    @State private var pan: CGSize = .zero       // committed pan of the current page, from where it rests
    @State private var panLive: CGSize = .zero   // live pan translation
    @State private var mode: DragMode = .idle
    /// Set when a long press opens the image menu. Lifting that finger can still complete the single
    /// tap, which would close the viewer — and the menu with it — the moment the menu appears.
    @State private var swallowTap = false
    /// The image a long press opened the menu for; nil while the menu is closed.
    @State private var menuImage: PlatformImage?
    @State private var notice: SaveNotice?

    private enum DragMode { case idle, page, dismiss, pan, scroll }
    private static let gap: CGFloat = 24

    init(images: [PreviewImage], startIndex: Int, inset: Inset? = nil) {
        sourceImages = images
        self.inset = inset
        _pageIndex = State(initialValue: startIndex)
        if images.indices.contains(startIndex), images[startIndex].caption != nil {
            _evidencePageID = State(initialValue: images[startIndex].id)
        }
    }

    private var images: [PreviewImage] {
        sourceImages.first?.caption == nil ? sourceImages : sourceImages.filter { !$0.isDiscarded }
    }
    private var index: Int {
        if let evidencePageID, let selected = images.firstIndex(where: { $0.id == evidencePageID }) {
            return selected
        }
        return min(pageIndex, max(0, images.count - 1))
    }
    private var currentItem: PreviewImage? { images.indices.contains(index) ? images[index] : nil }
    private var liveScale: CGFloat { max(1, scale * pinch) }
    private var zoomed: Bool { liveScale > 1.01 }
    private var dismissProgress: CGFloat { min(1, dismissDY / 260) }

    /// The current page's image, once its bytes have landed.
    private var currentImage: PlatformImage? {
        guard let currentItem else { return nil }
        if case .attachment(_, let attachmentID, _) = currentItem { return store?.image(for: attachmentID) }
        return currentItem.inlineImage
    }

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width
            let stride = w + Self.gap
            let caption = currentItem?.caption.flatMap { caption in
                images.count > 1 || caption.name != nil || caption.conclusion != nil ? caption : nil
            }
            let captionLimit = geo.size.height * 0.45
            let reservedHeight = caption == nil ? 0 : min(captionHeight, captionLimit)
            let stageSize = CGSize(width: w, height: geo.size.height - reservedHeight)
            // The picture is laid out above the caption at every zoom, so nothing jumps; zooming hides
            // the caption, and the picture then draws and takes touches over the caption's space too.
            let visibleHeight = zoomed ? geo.size.height : stageSize.height
            let shortSide = min(w, geo.size.height)
            let longerThan = caption != nil && shortSide > 0 ? Double(max(w, geo.size.height) / shortSide) : nil
            let fitsWhole = inset == nil && caption != nil && UIDevice.current.userInterfaceIdiom == .pad
            let fit = geometry(currentImage, in: stageSize, longerThan: longerThan, fitsWhole: fitsWhole)

            let drag = DragGesture()
                .onChanged { v in
                    // The finger that long-pressed the menu open can go on to drag; the image stays put.
                    guard menuImage == nil else { return }
                    if mode == .idle {
                        captionExpanded = false
                        if zoomed { mode = .pan }
                        else if abs(v.translation.width) > abs(v.translation.height) { mode = .page }
                        // A long image scrolls — until it's back at its top, where pulling down dismisses.
                        else if fit.travel > 0, v.translation.height < 0 || pan.height < -0.5 { mode = .scroll }
                        else if v.translation.height > 0 { mode = .dismiss }
                        else { mode = .page }
                    }
                    switch mode {
                    case .page:
                        var dx = v.translation.width
                        if (index == 0 && dx > 0) || (index == images.count - 1 && dx < 0) { dx *= 0.35 }
                        pageDX = dx
                    case .dismiss: dismissDY = max(0, v.translation.height)
                    case .pan: panLive = v.translation
                    case .scroll:
                        let y = fit.rubberBanded(Double(pan.height + v.translation.height))
                        panLive = CGSize(width: 0, height: CGFloat(y) - pan.height)
                    case .idle: break
                    }
                }
                .onEnded { v in
                    guard menuImage == nil else {
                        mode = .idle
                        return
                    }
                    switch mode {
                    case .page:
                        var next = index
                        if v.translation.width < -w * 0.25, index < images.count - 1 { next += 1 }
                        else if v.translation.width > w * 0.25, index > 0 { next -= 1 }
                        if next != index { scale = 1; pan = .zero; panLive = .zero }
                        withAnimation(.interactiveSpring(response: 0.34, dampingFraction: 0.86)) {
                            if images.indices.contains(next) {
                                pageIndex = next
                                if evidencePageID != nil { evidencePageID = images[next].id }
                            }
                            pageDX = 0
                        }
                    case .dismiss:
                        if v.translation.height > 150 { dismiss() }
                        else { withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) { dismissDY = 0 } }
                    case .pan:
                        pan.width += panLive.width
                        pan.height += panLive.height
                        panLive = .zero
                    case .scroll:
                        // A flick carries on the way a scroll view's does, and stops at either end.
                        let y = fit.clampedScroll(Double(pan.height + v.predictedEndTranslation.height))
                        withAnimation(.spring(response: 0.45, dampingFraction: 0.9)) {
                            pan.height = CGFloat(y)
                            panLive = .zero
                        }
                    case .idle: break
                    }
                    mode = .idle
                }

            // Committed without animation: `pinch` snaps back to 1 in the same frame, so animating
            // `scale` would first shrink the image back and then grow it again.
            let magnify = MagnificationGesture()
                .updating($pinch) { value, state, _ in state = value }
                .onEnded { value in
                    let next = min(max(1, scale * value), 6)
                    zoom(to: next < 1.01 ? 1 : next, fit: fit)
                }

            // Held still for a moment, a finger opens the image menu. Simultaneous like the pinch:
            // left to compete, it would lose the touch to the drag and taps and never fire.
            let longPress = LongPressGesture(minimumDuration: 0.4)
                .onEnded { _ in
                    guard menuImage == nil, let image = currentImage else { return }
                    swallowTap = true
                    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                    withAnimation(Self.menuAnimation) { menuImage = image }
                }

            let stage = HStack(spacing: Self.gap) {
                ForEach(Array(images.enumerated()), id: \.element.id) { i, item in
                    Group {
                        // Only the page on screen and the two a swipe can reveal are built.
                        if abs(i - index) <= 1 {
                            page(item, isCurrent: i == index, size: stageSize, longerThan: longerThan, fitsWhole: fitsWhole)
                        } else {
                            Color.clear
                        }
                    }
                    .frame(width: w, height: stageSize.height)
                }
            }
            .offset(x: -CGFloat(index) * stride + pageDX)
            .frame(width: w, height: stageSize.height, alignment: .leading)

            ZStack {
                // The clear presentation background lets the transcript show through as the image peels away.
                Color.black.opacity(1 - dismissProgress).ignoresSafeArea()
                Group {
                    if caption != nil {
                        stage.frame(height: visibleHeight, alignment: .top).clipped()
                    } else {
                        stage
                    }
                }
                .offset(y: dismissDY)
                .scaleEffect(1 - dismissProgress * 0.12)
            }
            .frame(height: caption == nil ? nil : visibleHeight)
            .contentShape(Rectangle())
            .gesture(drag)
            .simultaneousGesture(magnify)
            .simultaneousGesture(longPress)
            .onTapGesture(count: 2) {
                withAnimation(.easeOut(duration: 0.22)) {
                    zoom(to: zoomed ? 1 : 2.6, fit: fit)
                }
            }
            // A single tap anywhere dismisses the preview (no on-screen close button).
            .onTapGesture {
                if swallowTap { swallowTap = false } else { dismiss() }
            }
            .frame(maxHeight: .infinity, alignment: .top)
            .background(alignment: .bottom) {
                if caption != nil {
                    Color.black.opacity(1 - dismissProgress).frame(height: reservedHeight)
                }
            }
            .overlay(alignment: .bottom) {
                if let caption, let id = currentItem?.id {
                    evidenceFooter(caption, limit: captionLimit, viewerHeight: geo.size.height)
                        .id(id)
                        .opacity(zoomed ? 0 : 1 - dismissProgress)
                        .allowsHitTesting(!zoomed && dismissDY == 0)
                        .accessibilityElement(children: .contain)
                        .accessibilityHidden(zoomed)
                }
            }
        }
        .ignoresSafeArea()
        .overlay(alignment: .bottom) { if inset == nil && currentItem?.caption == nil { pageCounter } }
        .overlay { imageMenu }
        .overlay(alignment: .top) { noticeCard }
        .statusBarHidden(inset == nil)
        .presentationBackground(.clear)
        // The zoom transition closes on a pinch in, and it takes that pinch before ours does: a zoomed
        // image could only be shrunk by closing the viewer. While zoomed, the pinch is ours to zoom out.
        .interactiveDismissDisabled(zoomed)
        .onChange(of: notice) { _, new in
            if let new { AccessibilityNotification.Announcement(l10n.t(new.saved ? OrbitL10n.Sessions.transcriptPhotoSaved : OrbitL10n.Sessions.transcriptPhotoSaveFailed)).post() }
        }
        .onChange(of: index) { _, new in inset?.onPage(new) }
        .onChange(of: currentItem?.id) { _, _ in captionExpanded = false }
    }

    private func evidenceFooter(_ caption: LandingEvidenceGallery.Caption, limit: CGFloat,
                                viewerHeight: CGFloat) -> some View {
        // The collapsed footer continues to measure the picture's viewport while
        // the expanded footer overlays it and grows up over the picture.
        let collapsed = evidenceFooterContent(caption, expanded: Binding(
            get: { false }, set: { captionExpanded = $0 }
        ))
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { captionHeight = $0 }

        return ZStack(alignment: .bottom) {
            Group {
                if captionHeight > limit {
                    ScrollView { collapsed }.frame(height: limit)
                } else {
                    collapsed
                }
            }
            .background(LandingEvidenceCaptionName.fill.opacity(0.92))
            .opacity(captionExpanded ? 0 : 1)
            .allowsHitTesting(!captionExpanded)
            .accessibilityHidden(captionExpanded)

            if captionExpanded {
                evidenceFooterContent(caption, expanded: $captionExpanded)
                    // Fill behind the content: the frame itself always grows to its maximum.
                    .background(LandingEvidenceCaptionName.fill.opacity(0.92))
                    .frame(maxHeight: viewerHeight * 0.4, alignment: .bottom)
            }
        }
        .environment(\.colorScheme, .dark)
    }

    private func evidenceFooterContent(_ caption: LandingEvidenceGallery.Caption,
                                       expanded: Binding<Bool>) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            LandingEvidencePosition(index: index, total: images.count)
                .font(.subheadline.weight(.semibold))
                .padding(.horizontal, 12).padding(.vertical, 4)
                .background(.white.opacity(0.16), in: Capsule())
                .frame(maxWidth: .infinity)
                .padding(.bottom, 6)
            LandingEvidenceCaptionName(caption: caption)
            if let text = caption.conclusion, !text.isEmpty {
                LandingEvidenceConclusion(text: text, name: caption.name, placement: .phoneViewer,
                                          expanded: expanded)
            }
        }
        .frame(maxWidth: 640, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 30)
        .frame(maxWidth: .infinity)
    }

    /// Commits a new zoom for the current page, keeping the point at the centre of the screen where
    /// it is.
    private func zoom(to next: CGFloat, fit: ImageViewerGeometry) {
        let p = fit.pan(x: Double(pan.width), y: Double(pan.height),
                        rescaledFrom: Double(scale), to: Double(next))
        pan = CGSize(width: p.x, height: p.y)
        scale = next
    }

    private func geometry(_ image: PlatformImage?, in size: CGSize, longerThan: Double? = nil,
                          fitsWhole: Bool = false) -> ImageViewerGeometry {
        ImageViewerGeometry(imageWidth: Double(image?.size.width ?? 0),
                            imageHeight: Double(image?.size.height ?? 0),
                            viewportWidth: Double(size.width),
                            viewportHeight: Double(size.height),
                            fitsWhole: fitsWhole,
                            longerThan: inset?.longerThan ?? longerThan)
    }

    @ViewBuilder
    private func page(_ item: PreviewImage, isCurrent: Bool, size: CGSize, longerThan: Double?,
                      fitsWhole: Bool) -> some View {
        Group {
            switch item {
            case .attachment(_, let attachmentID, _): attachmentPage(attachmentID, isCurrent: isCurrent, size: size)
            case .inline(_, let img, _): pageBody(img, isCurrent: isCurrent, size: size, longerThan: longerThan, fitsWhole: fitsWhole)
            case .landingEvidence(_, let download, let retry):
                switch download() {
                case .ready(let img):
                    pageBody(img, isCurrent: isCurrent, size: size, longerThan: longerThan, fitsWhole: fitsWhole)
                case .failed:
                    LandingEvidenceViewerRetry(retry: retry)
                case .loading, .discarded:
                    ProgressView().tint(.white)
                }
            }
        }
        .frame(width: size.width, height: size.height)
    }

    /// A store-backed page: shows a spinner until the bytes land, and keeps asking for them for as
    /// long as the page exists (the cache is bounded and may have dropped this id).
    @ViewBuilder
    private func attachmentPage(_ attachmentID: String, isCurrent: Bool, size: CGSize) -> some View {
        if let store {
            Group {
                if let img = store.image(for: attachmentID) {
                    pageBody(img, isCurrent: isCurrent, size: size)
                } else if let expired = store.expiry(attachmentID) {
                    Text(l10n.expiredLine(expired.expiredAt))
                        .font(.orbitProse).foregroundStyle(.white.opacity(0.6))
                } else if store.isNotImage(attachmentID) {
                    // The answer is in and there is no picture: a spinner would wait for ever.
                    Image(systemName: "photo").font(.orbitHeroGlyph).foregroundStyle(.white.opacity(0.4))
                } else {
                    ProgressView().tint(.white)
                }
            }
            .loadsAttachmentImage(attachmentID, from: store)
        } else {
            ProgressView().tint(.white)
        }
    }

    private func pageBody(_ img: PlatformImage, isCurrent: Bool, size: CGSize, longerThan: Double? = nil,
                          fitsWhole: Bool = false) -> some View {
        let fit = geometry(img, in: size, longerThan: longerThan, fitsWhole: fitsWhole)
        return Image(platformImage: img)
            .resizable()
            .frame(width: CGFloat(fit.restWidth), height: CGFloat(fit.restHeight))
            .scaleEffect(isCurrent ? liveScale : 1)
            .offset(isCurrent ? liveOffset(fit) : CGSize(width: 0, height: CGFloat(fit.restOffsetY)))
    }

    /// Where the current page draws: its rest position plus the committed pan — carried through a
    /// live pinch so the point at the centre of the screen stays put — plus any drag under way.
    private func liveOffset(_ fit: ImageViewerGeometry) -> CGSize {
        let k = liveScale / scale
        let rest = CGFloat(fit.restOffsetY)
        return CGSize(width: pan.width * k + panLive.width,
                      height: (rest + pan.height) * k + panLive.height)
    }

    /// "3 / 12" under the image. A counter rather than a dot per page: a session's images outrun the
    /// width of the screen long before they outrun a number.
    @ViewBuilder
    private var pageCounter: some View {
        if images.count > 1 {
            Text("\(index + 1) / \(images.count)")
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(.white.opacity(0.92))
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .background(.white.opacity(0.16), in: Capsule())
                .padding(.bottom, 30)
                .opacity(1 - dismissProgress)
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.transcriptImageOf,
                                           ["index": .text("\(index + 1)"), "count": .text("\(images.count)")]))
        }
    }

    private static let menuAnimation = Animation.spring(response: 0.32, dampingFraction: 0.9)
    private static let menuGroupShape = RoundedRectangle(cornerRadius: 22, style: .continuous)
    private static let menuFill = Color(white: 0.17).opacity(0.94)

    /// The menu a long press opens: Save to Photos, Copy and Share over a separate Cancel, rising
    /// full-width from the bottom edge over the dimmed image. Drawn here rather than presented as a
    /// system action sheet, which from iOS 26 no longer looks like this — it floats as a narrow panel
    /// by its source with no Cancel or, given no source, sits centred like an alert. Dark whatever the
    /// app's appearance, like the viewer under it; tapping the dimmed image closes it, as Cancel does.
    private var imageMenu: some View {
        ZStack(alignment: .bottom) {
            if menuImage != nil {
                Color.black.opacity(0.45)
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture { closeMenu() }
                    .accessibilityHidden(true)
                    .transition(.opacity)
            }
            if let image = menuImage {
                VStack(spacing: 8) {
                    VStack(spacing: 0) {
                        menuRow(l10n.t(OrbitL10n.Sessions.transcriptPhotoSave)) {
                            Task { await saveToPhotos(image, l10n: l10n) { notice = SaveNotice(saved: $0) } }
                        }
                        menuDivider
                        menuRow(l10n.t(OrbitL10n.Sessions.ownerRequestStepCopy)) {
                            UIPasteboard.general.image = image
                            PlatformHaptics.success()
                        }
                        menuDivider
                        menuRow(l10n.t(OrbitL10n.Sessions.listShareEllipsis)) { shareImage(image) }
                    }
                    .background(Self.menuFill, in: Self.menuGroupShape)
                    .clipShape(Self.menuGroupShape)
                    menuRow(l10n.t(OrbitL10n.Common.cancel), weight: .semibold) {}
                        .background(Self.menuFill, in: Self.menuGroupShape)
                        .clipShape(Self.menuGroupShape)
                }
                .frame(maxWidth: 500)
                .padding(.horizontal, 8)
                .padding(.bottom, 8)
                .environment(\.colorScheme, .dark)
                .accessibilityElement(children: .contain)
                .accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape) { closeMenu() }
                .transition(.move(edge: .bottom))
            }
        }
    }

    private var menuDivider: some View {
        Rectangle().fill(Color.white.opacity(0.16)).frame(height: 0.5)
    }

    /// One row of the menu. Every row closes the menu before acting, so what an action presents — the
    /// share sheet, the Photos-access alert — comes up over the viewer, not over the menu.
    private func menuRow(_ title: String, weight: Font.Weight = .regular,
                         action: @escaping () -> Void) -> some View {
        Button {
            closeMenu()
            action()
        } label: {
            Text(title)
                .font(.title3.weight(weight))
                .foregroundStyle(Color.blue)
                .frame(maxWidth: .infinity, minHeight: 57)
                .contentShape(Rectangle())
        }
        .buttonStyle(MenuRowStyle())
    }

    private func closeMenu() {
        withAnimation(Self.menuAnimation) { menuImage = nil }
        swallowTap = false
    }

    /// What a save from the image menu came to.
    private struct SaveNotice: Equatable {
        let saved: Bool
        let id = UUID()
    }

    /// The card a save leaves at the top of the viewer — the look of `ToastHost`'s, which can't show
    /// here: it floats at the shell root, underneath this full-screen cover. Dark to match the black
    /// backdrop, pass-through, and gone after two seconds.
    private var noticeCard: some View {
        ZStack(alignment: .top) {
            if let notice {
                HStack(spacing: 12) {
                    Image(systemName: notice.saved ? "checkmark.circle.fill" : "xmark.circle.fill")
                        .font(.title3)
                        .foregroundStyle(notice.saved ? Color.green : Color.red)
                        .accessibilityHidden(true)
                    Text(l10n.t(notice.saved ? OrbitL10n.Sessions.transcriptPhotoSaved : OrbitL10n.Sessions.transcriptPhotoSaveFailed))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                .background {
                    let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
                    shape.fill(.regularMaterial)
                        .overlay(shape.strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.7))
                        .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
                }
                .frame(maxWidth: 560)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .environment(\.colorScheme, .dark)
                .transition(.move(edge: .top).combined(with: .opacity))
                .task(id: notice.id) {
                    do {
                        try await Task.sleep(for: .seconds(2))
                        self.notice = nil
                    } catch {
                        // Cancelled: a newer notice replaced this one and runs its own clock.
                    }
                }
            }
        }
        .animation(.snappy, value: notice)
        .allowsHitTesting(false)
    }
}

/// A menu row's pressed state: the row lights up under the finger, as a system action sheet's does.
private struct MenuRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(Color.white.opacity(configuration.isPressed ? 0.12 : 0))
    }
}

/// Hands the image to the system share sheet — Messages, WeChat, AirDrop, Save Image — over the viewer.
@MainActor
private func shareImage(_ image: UIImage) {
    guard let host = frontmostViewController() else { return }
    let share = UIActivityViewController(activityItems: [image], applicationActivities: nil)
    anchorAtBottom(share.popoverPresentationController, of: host.view)
    host.present(share, animated: true)
}

/// Adds the image to the photo library, asking for add-only access the first time — all a save needs
/// (`NSPhotoLibraryAddUsageDescription` in Info.plist). A refusal gets the way to Settings rather than
/// nothing, since it's the one failure the user can fix.
@MainActor
private func saveToPhotos(_ image: UIImage, l10n: OrbitL10n, onSaved: @escaping (Bool) -> Void) async {
    let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
    guard status == .authorized || status == .limited else {
        let alert = UIAlertController(title: l10n.t(OrbitL10n.Sessions.transcriptPhotoDenied),
                                      message: l10n.t(OrbitL10n.Sessions.transcriptPhotoAllow),
                                      preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: l10n.t(OrbitL10n.Common.cancel), style: .cancel))
        alert.addAction(UIAlertAction(title: l10n.t(OrbitL10n.Sessions.transcriptPhotoSettings), style: .default) { _ in
            if let url = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(url)
            }
        })
        frontmostViewController()?.present(alert, animated: true)
        return
    }
    do {
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetChangeRequest.creationRequestForAsset(from: image)
        }
        PlatformHaptics.success()
        onSaved(true)
    } catch {
        onSaved(false)
    }
}

/// The topmost presented view controller of the active window — the viewer's own cover while it's up.
/// Also what `FileHandoff` presents the share sheet from, which is why it isn't private.
@MainActor
func frontmostViewController() -> UIViewController? {
    let scene = UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .first { $0.activationState == .foregroundActive }
    guard let window = scene?.windows.first(where: { $0.isKeyWindow }) ?? scene?.windows.first,
          var top = window.rootViewController else { return nil }
    while let presented = top.presentedViewController { top = presented }
    return top
}

/// iPad shows the share sheet as a popover, which traps without an anchor: pin it, arrowless, to the
/// bottom centre of the viewer. `FileHandoff` anchors its sheet the same way.
@MainActor
func anchorAtBottom(_ popover: UIPopoverPresentationController?, of view: UIView) {
    guard let popover else { return }
    popover.sourceView = view
    popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 1, width: 1, height: 1)
    popover.permittedArrowDirections = []
}
#endif

#if os(macOS)
/// Live state for an open macOS image preview overlay. Kept observable so parent transcript updates
/// (e.g. streaming messages) refresh `images` or `cornerRadius` without recreating the `NSHostingView`
/// or resetting the user's current page, zoom, or pan.
@MainActor @Observable
final class MacImagePreviewSession {
    var images: [PreviewImage]
    var store: AttachmentImageStore?
    var cornerRadius: CGFloat

    init(images: [PreviewImage], store: AttachmentImageStore?, cornerRadius: CGFloat = 0) {
        self.images = images
        self.store = store
        self.cornerRadius = cornerRadius
    }
}

/// The image preview on macOS, laid out and sized as the web lightbox is: the entire window behind
/// (including its titlebar and toolbar) dimmed under a 45% black mask, the picture at its actual size
/// (or enlarged to the fit, see `LightboxGeometry`), a close button in the top-right corner, arrows at
/// the sides, and under the picture the position and the zoom controls. The scroll wheel moves a picture
/// larger than the window, ⌘ with the wheel or a pinch zooms, a drag moves it, a double click goes
/// between the actual size and the fit, ←/→ page, and Esc or a click on the dimmed window closes it.
/// The context menu copies the picture.
struct MacImagePreviewSheet: View {
    let session: MacImagePreviewSession
    let onDismiss: (() -> Void)?
    @Environment(AttachmentImageStore.self) private var envStore: AttachmentImageStore?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n

    @State private var index: Int
    @State private var evidencePageID: String?
    @State private var captionExpanded = false
    /// The scale and offset the reader set; nil until they zoom or move it, when the picture rests where
    /// it opens.
    @State private var scale: CGFloat?
    @State private var offset: CGSize?
    @GestureState private var pinch: CGFloat = 1
    @State private var panLive: CGSize = .zero
    @State private var area: CGSize = .zero
    @State private var footerHeight: CGFloat = 0
    @State private var overlayWindow = OverlayWindowBox()
    @State private var wheelMonitor: Any?
    @State private var keyMonitor: Any?

    init(session: MacImagePreviewSession, startIndex: Int, onDismiss: (() -> Void)? = nil) {
        self.session = session
        self.onDismiss = onDismiss
        let clamped = session.images.isEmpty ? 0 : min(max(0, startIndex), session.images.count - 1)
        _index = State(initialValue: clamped)
        if session.images.indices.contains(clamped), session.images[clamped].caption != nil {
            _evidencePageID = State(initialValue: session.images[clamped].id)
        }
    }

    init(images: [PreviewImage], startIndex: Int, onDismiss: (() -> Void)? = nil, cornerRadius: CGFloat = 0) {
        self.init(session: MacImagePreviewSession(images: images, store: nil, cornerRadius: cornerRadius),
                  startIndex: startIndex, onDismiss: onDismiss)
    }

    private var images: [PreviewImage] {
        let source = session.images
        return source.first?.caption == nil ? source : source.filter { !$0.isDiscarded }
    }
    private var store: AttachmentImageStore? { session.store ?? envStore }

    private var clampedIndex: Int {
        guard !images.isEmpty else { return 0 }
        if let evidencePageID, let selected = images.firstIndex(where: { $0.id == evidencePageID }) {
            return selected
        }
        return min(max(0, index), images.count - 1)
    }

    private var current: PreviewImage? {
        images.indices.contains(clampedIndex) ? images[clampedIndex] : nil
    }

    private var currentImage: PlatformImage? {
        guard let current else { return nil }
        if case .attachment(_, let attachmentID, _) = current { return store?.image(for: attachmentID) }
        return current.inlineImage
    }

    private var backingScale: Double {
        Double(overlayWindow.window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2)
    }

    /// The picture's size at scale 1: its pixels over the screen's.
    private func geometry(_ image: PlatformImage) -> LightboxGeometry {
        let backing = backingScale
        let pixels = image.representations
            .filter { $0.pixelsWide > 0 && $0.pixelsHigh > 0 }
            .max { $0.pixelsWide < $1.pixelsWide }
            .map { CGSize(width: $0.pixelsWide, height: $0.pixelsHigh) }
            ?? CGSize(width: image.size.width * backing, height: image.size.height * backing)
        // The controls bar's top, less the web's 16 px gap.
        let visibleBottom = footerHeight > 0 ? Double(area.height - Self.footerInset - footerHeight - 16) : nil
        return LightboxGeometry(imageWidth: Double(pixels.width) / backing, imageHeight: Double(pixels.height) / backing,
                                areaWidth: Double(area.width), areaHeight: Double(area.height),
                                visibleBottom: visibleBottom, backingScale: backing,
                                fitsWhole: current?.caption != nil)
    }

    private func restingScale(_ g: LightboxGeometry) -> Double {
        scale.map { g.clampedScale(Double($0)) } ?? g.openingScale
    }

    private func restingOffset(_ g: LightboxGeometry) -> (x: Double, y: Double) {
        guard let offset else { return g.openingOffset }
        return g.rested(scale: restingScale(g), x: Double(offset.width), y: Double(offset.height))
    }

    private static let footerInset: CGFloat = 24

    private func close() {
        if let onDismiss {
            onDismiss()
        } else {
            dismiss()
        }
    }

    var body: some View {
        ZStack {
            // The web's mask: the entire window behind, dimmed; a click on it closes the preview.
            Color.black.opacity(current?.caption == nil ? 0.45 : 1)
                .contentShape(Rectangle())
                .onTapGesture { close() }

            if let current {
                pageContent(current)
            }

            if images.count > 1 {
                HStack {
                    arrow("chevron.left", key: .leftArrow, to: clampedIndex - 1)
                    Spacer(minLength: 0)
                    arrow("chevron.right", key: .rightArrow, to: clampedIndex + 1)
                }
                .padding(.horizontal, 12)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
        .background(GeometryReader { geo in
            Color.clear
                .onAppear { area = geo.size }
                .onChange(of: geo.size) { _, size in area = size }
        })
        .overlay(alignment: .topTrailing) { closeButton.padding(12) }
        .overlay(alignment: .bottom) {
            footer
                .background(GeometryReader { geo in
                    Color.clear
                        .onAppear { footerHeight = geo.size.height }
                        .onChange(of: geo.size.height) { _, height in footerHeight = height }
                })
                .overlay(alignment: .top) {
                    if captionExpanded, let text = current?.caption?.conclusion {
                        LandingEvidenceExpandedCaption(text: text, height: area.height * 0.4)
                            .frame(maxWidth: min(520, max(0, area.width - 128)))
                            .background(LandingEvidenceCaptionName.fill, in: RoundedRectangle(cornerRadius: 14))
                            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(.white.opacity(0.12), lineWidth: 1))
                            .padding(.bottom, 8)
                            // Stand on the footer's top edge: an alignment guide is lost inside this `if`.
                            .frame(height: 0, alignment: .bottom)
                    }
                }
                .padding(.bottom, Self.footerInset)
        }
        .clipShape(RoundedRectangle(cornerRadius: session.cornerRadius, style: .continuous))
        .background(OverlayWindowProbe(box: overlayWindow))
        .environment(\.colorScheme, .dark)
        .onChange(of: index) { _, _ in resetZoom() }
        .onChange(of: current?.id) { _, _ in
            if evidencePageID != nil {
                resetZoom()
                captionExpanded = false
            }
        }
        .onAppear {
            installWheelMonitor()
            installKeyMonitor()
        }
        .onDisappear {
            if let wheelMonitor { NSEvent.removeMonitor(wheelMonitor) }
            wheelMonitor = nil
            if let keyMonitor { NSEvent.removeMonitor(keyMonitor) }
            keyMonitor = nil
        }
    }

    private var closeButton: some View {
        Button { close() } label: {
            Image(systemName: "xmark")
                .font(.orbitHeading(3)).foregroundStyle(.white)
                .frame(width: 36, height: 36)
                .controlDisc(Circle())
        }
        .buttonStyle(.plain)
        .focusEffectDisabled()
        .keyboardShortcut(.cancelAction)
        .help(l10n.t(OrbitL10n.Common.close))
        .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
    }

    /// The web's footer: the position and the title above a pill of zoom controls.
    private var footer: some View {
        VStack(spacing: 8) {
            if let caption = current?.caption {
                if images.count > 1 || caption.name != nil || caption.conclusion != nil {
                    evidenceCaption(caption)
                        .id(current?.id)
                }
            } else if images.count > 1 || current?.title?.isEmpty == false {
                HStack(spacing: 8) {
                    if images.count > 1 {
                        Text("\(clampedIndex + 1) / \(images.count)").monospacedDigit()
                    }
                    if let title = current?.title, !title.isEmpty {
                        Text(title).lineLimit(1).truncationMode(.middle)
                    }
                }
                .font(.orbitLabel)
                .foregroundStyle(.white)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .controlDisc(Capsule())
            }

            if let image = currentImage {
                let g = geometry(image)
                let s = restingScale(g)
                let actual = abs(s - 1) < 0.001
                HStack(spacing: 4) {
                    zoomButton("minus.magnifyingglass", label: l10n.t(OrbitL10n.Settings.zoomOut), key: "-", disabled: s <= g.minScale + 0.001) {
                        zoom(g, to: s / LightboxGeometry.step)
                    }
                    Button("\(Int((s * 100).rounded()))%") { toggleActualSize(g) }
                        .buttonStyle(.plain)
                        .focusEffectDisabled()
                        .font(.orbitLabel).monospacedDigit()
                        .foregroundStyle(.white.opacity(0.85))
                        .frame(minWidth: 44)
                        .keyboardShortcut("0", modifiers: .command)
                        .help(l10n.t(actual ? OrbitL10n.Sessions.transcriptImageFit : OrbitL10n.Sessions.transcriptImageActualSize))
                    zoomButton("plus.magnifyingglass", label: l10n.t(OrbitL10n.Settings.zoomIn), key: "=", disabled: s >= LightboxGeometry.maxScale) {
                        zoom(g, to: s * LightboxGeometry.step)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .controlDisc(Capsule())
            }
        }
        .padding(.horizontal, 64)
    }

    private func evidenceCaption(_ caption: LandingEvidenceGallery.Caption) -> some View {
        HStack(spacing: 12) {
            LandingEvidencePosition(index: clampedIndex, total: images.count)
                .font(.orbitLabel)
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(.white.opacity(0.1), in: Capsule())
            if caption.name != nil || caption.conclusion != nil {
                VStack(alignment: .leading, spacing: 2) {
                    LandingEvidenceCaptionName(caption: caption)
                    if let text = caption.conclusion, !text.isEmpty {
                        LandingEvidenceConclusion(text: text, name: caption.name, placement: .macViewer,
                                                  expanded: $captionExpanded)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .frame(maxWidth: 520)
        .background(LandingEvidenceCaptionName.fill.opacity(0.84), in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(.white.opacity(0.12), lineWidth: 1))
    }

    @ViewBuilder
    private func pageContent(_ item: PreviewImage) -> some View {
        switch item {
        case .inline(_, let image, _):
            imageStage(image)
        case .landingEvidence(_, let download, let retry):
            switch download() {
            case .ready(let image): imageStage(image)
            case .failed: LandingEvidenceViewerRetry(retry: retry)
            case .loading, .discarded: ProgressView().tint(.white)
            }
        case .attachment(_, let attachmentID, _):
            Group {
                if let store {
                    Group {
                        if let image = store.image(for: attachmentID) {
                            imageStage(image)
                        } else if let expired = store.expiry(attachmentID) {
                            Text(l10n.expiredLine(expired.expiredAt))
                                .font(.orbitProse).foregroundStyle(.white.opacity(0.6))
                        } else if store.isNotImage(attachmentID) {
                            Image(systemName: "photo")
                                .font(.orbitHeroGlyph).foregroundStyle(.white.opacity(0.4))
                        } else {
                            ProgressView()
                        }
                    }
                    .loadsAttachmentImage(attachmentID, from: store)
                } else {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    @ViewBuilder
    private func imageStage(_ image: PlatformImage) -> some View {
        if area != .zero {
            let g = geometry(image)
            let s = restingScale(g)
            let o = restingOffset(g)
            // A pinch scales around the area's centre, so the offset scales with it.
            let live = s * Double(pinch)
            let magnify = MagnificationGesture()
                .updating($pinch) { value, state, _ in state = value }
                .onEnded { value in zoom(g, to: s * Double(value), animated: false) }
            let drag = DragGesture()
                .onChanged { value in panLive = value.translation }
                .onEnded { value in
                    let to = g.rested(scale: s, x: o.x + Double(value.translation.width),
                                      y: o.y + Double(value.translation.height))
                    withAnimation(.easeOut(duration: 0.2)) {
                        offset = CGSize(width: to.x, height: to.y)
                        panLive = .zero
                    }
                }

            Image(platformImage: image)
                .resizable()
                .interpolation(.high)
                .frame(width: CGFloat(g.imageWidth * live), height: CGFloat(g.imageHeight * live))
                .contentShape(Rectangle())
                .offset(x: CGFloat(o.x * Double(pinch)) + panLive.width,
                        y: CGFloat(o.y * Double(pinch)) + panLive.height)
                .gesture(drag)
                .simultaneousGesture(magnify)
                .onTapGesture(count: 2) { toggleActualSize(g) }
                .contextMenu {
                    Button(l10n.t(OrbitL10n.Sessions.transcriptImageCopy)) {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.writeObjects([image])
                    }
                }
                .frame(width: area.width, height: area.height)
        }
    }

    /// The web's double click: from the actual size to the fit, from anything else back to the actual
    /// size, and a picture whose fit is its actual size zooms in.
    private func toggleActualSize(_ g: LightboxGeometry) {
        let s = restingScale(g)
        if abs(s - 1) < 0.001 {
            if abs(g.fit - 1) > 0.001 {
                withAnimation(.easeOut(duration: 0.2)) {
                    let to = g.rested(scale: g.fit, x: 0, y: 0)
                    scale = CGFloat(g.fit)
                    offset = CGSize(width: to.x, height: to.y)
                }
            } else {
                zoom(g, to: s * LightboxGeometry.step)
            }
        } else {
            zoom(g, to: 1)
        }
    }

    /// Zoom around the area's centre to `newScale`, held between the fit and the maximum.
    private func zoom(_ g: LightboxGeometry, to newScale: Double, animated: Bool = true) {
        let s = restingScale(g)
        let o = restingOffset(g)
        let next = g.clampedScale(newScale)
        let to = g.zoomed(from: s, to: next, x: o.x, y: o.y)
        withAnimation(animated ? .easeOut(duration: 0.2) : nil) {
            scale = CGFloat(next)
            offset = CGSize(width: to.x, height: to.y)
        }
    }

    /// The wheel over the preview: with ⌘ it zooms, else it scrolls a picture larger than the window.
    private func installWheelMonitor() {
        guard wheelMonitor == nil else { return }
        wheelMonitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { event in
            guard let window = overlayWindow.window, event.window === window,
                  let image = currentImage, area != .zero else { return event }
            let g = geometry(image)
            let s = restingScale(g)
            if event.modifierFlags.contains(.command) {
                let dy = Double(event.scrollingDeltaY)
                guard dy != 0 else { return nil }
                let ratio = 1 + min(abs(dy) / 100, 1) * (LightboxGeometry.step - 1)
                zoom(g, to: dy > 0 ? s * ratio : s / ratio, animated: false)
            } else {
                let unit = event.hasPreciseScrollingDeltas ? 1.0 : 16.0
                let o = restingOffset(g)
                let to = g.rested(scale: s, x: o.x + Double(event.scrollingDeltaX) * unit,
                                  y: o.y + Double(event.scrollingDeltaY) * unit)
                offset = CGSize(width: to.x, height: to.y)
            }
            return nil
        }
    }

    /// Keyboard handling scoped to the overlay panel: Esc closes (unless a context menu is tracking),
    /// ←/→ page without leaking to the parent window or beeping, and ⌘0/⌘−/⌘= control zoom.
    private func installKeyMonitor() {
        guard keyMonitor == nil else { return }
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard let window = overlayWindow.window, event.window === window else { return event }
            if RunLoop.current.currentMode == .eventTracking { return event }
            let mods = event.modifierFlags.intersection([.command, .control, .option, .shift])
            if mods.isEmpty {
                switch event.keyCode {
                case 53: // Esc
                    close()
                    return nil
                case 123: // Left arrow
                    if images.indices.contains(clampedIndex - 1) { openPage(clampedIndex - 1) }
                    return nil
                case 124: // Right arrow
                    if images.indices.contains(clampedIndex + 1) { openPage(clampedIndex + 1) }
                    return nil
                default:
                    return event
                }
            }
            guard mods == .command || mods == [.command, .shift],
                  let image = currentImage, area != .zero,
                  let chars = event.charactersIgnoringModifiers else { return event }
            let g = geometry(image)
            let s = restingScale(g)
            switch chars {
            case "0" where mods == .command:
                toggleActualSize(g)
                return nil
            case "-" where mods == .command:
                if s > g.minScale + 0.001 { zoom(g, to: s / LightboxGeometry.step) }
                return nil
            case "=", "+":
                if s < LightboxGeometry.maxScale { zoom(g, to: s * LightboxGeometry.step) }
                return nil
            default:
                return event
            }
        }
    }

    private func arrow(_ symbol: String, key: KeyEquivalent, to page: Int) -> some View {
        Button { openPage(page) } label: {
            Image(systemName: symbol)
                .font(.orbitHeading(2)).foregroundStyle(.white)
                .frame(width: 36, height: 36)
                .controlDisc(Circle())
        }
        .buttonStyle(.plain)
        .focusEffectDisabled()
        .keyboardShortcut(key, modifiers: [])
        .disabled(!images.indices.contains(page))
        .opacity(images.indices.contains(page) ? 1 : 0.3)
    }

    private func openPage(_ page: Int) {
        guard images.indices.contains(page) else { return }
        index = page
        if evidencePageID != nil { evidencePageID = images[page].id }
    }

    private func zoomButton(_ symbol: String, label: String, key: KeyEquivalent,
                            disabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.orbitProse)
                .foregroundStyle(.white.opacity(disabled ? 0.3 : 0.85))
                .frame(width: 24, height: 24)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focusEffectDisabled()
        .keyboardShortcut(key, modifiers: .command)
        .disabled(disabled)
        .help(label)
        .accessibilityLabel(label)
    }

    private func resetZoom() {
        scale = nil
        offset = nil
        panLive = .zero
    }
}

/// The preview's own window, once it has one: the scroll and key monitors answer only for it.
private final class OverlayWindowBox {
    weak var window: NSWindow?
}

/// Captures the hosting `NSWindow` for `MacImagePreviewSheet`'s monitors and backing scale.
private struct OverlayWindowProbe: NSViewRepresentable {
    let box: OverlayWindowBox

    final class Probe: NSView {
        var box: OverlayWindowBox?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            box?.window = window
        }
    }

    func makeNSView(context: Context) -> Probe {
        let view = Probe()
        view.box = box
        return view
    }

    func updateNSView(_ view: Probe, context: Context) {
        view.box = box
        if let window = view.window { box.window = window }
    }
}

/// Borderless transparent child panel covering the entire parent window (including its titlebar and
/// toolbar) so the real window content shows dimmed behind a 45% black mask without macOS `.sheet`
/// platter chrome, rounded inner seams, or initial button focus rings.
private final class MacImagePreviewPanel: NSPanel {
    var onCancel: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        onCancel?()
    }
}

/// Hosts one `MacImagePreviewSheet` inside a borderless transparent child `NSPanel` aligned to its
/// parent `NSWindow`'s full frame (including titlebar/toolbar) and tracks resizes, moves, and full
/// screen transitions automatically. Exposed internally so `OrbitAppTests` can exercise it directly.
@MainActor
final class MacImagePreviewOverlayController {
    private(set) var panel: NSPanel?
    private weak var parentWindow: NSWindow?
    private var session: MacImagePreviewSession?
    private var presentedTargetID: String?
    private var observers: [NSObjectProtocol] = []

    /// Outer corner radius to clip the overlay to so square corners never poke past the parent
    /// window's rounded corners (0 in native full screen).
    static func windowCornerRadius(for window: NSWindow) -> CGFloat {
        if window.styleMask.contains(.fullScreen) { return 0 }
        if let frameRadius = window.contentView?.superview?.layer?.cornerRadius, frameRadius > 0 {
            return frameRadius
        }
        if let contentRadius = window.contentView?.layer?.cornerRadius, contentRadius > 0 {
            return contentRadius
        }
        if #available(macOS 26.0, *) {
            return 16
        }
        return 10
    }

    func present(targetID: String, startIndex: Int, images: [PreviewImage],
                 store: AttachmentImageStore?, over parent: NSWindow,
                 l10n: OrbitL10n = OrbitL10n(.en), onDismiss: @escaping () -> Void) {
        if presentedTargetID == targetID, let session, parentWindow === parent, panel != nil {
            session.images = images
            session.store = store
            syncFrame()
            return
        }

        dismiss(restoreParentKey: false)

        let session = MacImagePreviewSession(
            images: images,
            store: store,
            cornerRadius: Self.windowCornerRadius(for: parent)
        )
        let closeAction: () -> Void = { [weak self] in
            self?.dismiss(restoreParentKey: true)
            onDismiss()
        }

        let selected = images.first?.caption == nil ? startIndex : images.firstIndex { $0.id == targetID } ?? startIndex
        let rootView = MacImagePreviewSheet(session: session, startIndex: selected, onDismiss: closeAction)
            .environment(store)
            .environment(\.l10n, l10n)
        let host = NSHostingView(rootView: rootView)
        host.sizingOptions = []
        host.autoresizingMask = [.width, .height]
        host.frame = NSRect(origin: .zero, size: parent.frame.size)
        host.wantsLayer = true
        host.layer?.backgroundColor = NSColor.clear.cgColor

        let panel = MacImagePreviewPanel(
            contentRect: parent.frame,
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.level = parent.level
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        panel.onCancel = closeAction
        panel.contentView = host

        self.panel = panel
        self.parentWindow = parent
        self.session = session
        self.presentedTargetID = targetID

        parent.addChildWindow(panel, ordered: .above)
        panel.setFrame(parent.frame, display: true)
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(nil)
        installObservers(for: parent, onParentClose: closeAction)
    }

    func syncFrame() {
        guard let panel, let parent = parentWindow else { return }
        if panel.frame != parent.frame {
            panel.setFrame(parent.frame, display: true)
        }
        let radius = Self.windowCornerRadius(for: parent)
        if session?.cornerRadius != radius {
            session?.cornerRadius = radius
        }
    }

    func dismiss(restoreParentKey: Bool = true) {
        removeObservers()
        guard let panel else {
            parentWindow = nil
            session = nil
            presentedTargetID = nil
            return
        }
        let wasKey = panel.isKeyWindow
        let parent = parentWindow
        if let previewPanel = panel as? MacImagePreviewPanel {
            previewPanel.onCancel = nil
        }
        parent?.removeChildWindow(panel)
        panel.orderOut(nil)
        self.panel = nil
        self.parentWindow = nil
        self.session = nil
        self.presentedTargetID = nil
        if restoreParentKey, wasKey, let parent, parent.isVisible {
            parent.makeKey()
        }
    }

    private func installObservers(for parent: NSWindow, onParentClose: @escaping () -> Void) {
        removeObservers()
        let nc = NotificationCenter.default
        let syncNames: [Notification.Name] = [
            NSWindow.didResizeNotification,
            NSWindow.didMoveNotification,
            NSWindow.didEnterFullScreenNotification,
            NSWindow.didExitFullScreenNotification,
        ]
        for name in syncNames {
            observers.append(nc.addObserver(forName: name, object: parent, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.syncFrame() }
            })
        }
        observers.append(nc.addObserver(forName: NSWindow.didBecomeKeyNotification, object: parent, queue: .main) { [weak self] _ in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let self, let panel = self.panel, panel.isVisible,
                          let parent = self.parentWindow, parent.attachedSheet == nil else { return }
                    panel.makeKey()
                    panel.makeFirstResponder(nil)
                }
            }
        })
        observers.append(nc.addObserver(forName: NSWindow.willCloseNotification, object: parent, queue: .main) { _ in
            MainActor.assumeIsolated { onParentClose() }
        })
    }

    private func removeObservers() {
        let nc = NotificationCenter.default
        for token in observers { nc.removeObserver(token) }
        observers.removeAll()
    }
}

/// Bridges a SwiftUI `ImagePreviewTarget?` binding to `MacImagePreviewOverlayController`, anchored to
/// the exact `NSWindow` hosting the view that opened the preview.
private struct MacImagePreviewPresenter: NSViewRepresentable {
    @Binding var target: ImagePreviewTarget?
    let images: [PreviewImage]
    let store: AttachmentImageStore?

    @MainActor
    final class Coordinator {
        let controller = MacImagePreviewOverlayController()
        weak var anchorView: AnchorView?
        var target: ImagePreviewTarget?
        var images: [PreviewImage] = []
        var store: AttachmentImageStore?
        var l10n = OrbitL10n(.en)
        var clearTarget: () -> Void = {}
        var isDismantled = false
        private var syncScheduled = false

        func scheduleSync() {
            guard !isDismantled, !syncScheduled else { return }
            syncScheduled = true
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.syncScheduled = false
                guard !self.isDismantled else { return }
                self.reconcile()
            }
        }

        func reconcile() {
            guard let target else {
                controller.dismiss()
                return
            }
            let hostWindow = anchorView?.window ?? NSApp.keyWindow ?? NSApp.mainWindow
                ?? NSApp.orderedWindows.first { $0.isVisible && $0.sheetParent == nil }
            guard let hostWindow else { return }
            controller.present(
                targetID: target.id,
                startIndex: target.index,
                images: images,
                store: store,
                over: hostWindow,
                l10n: l10n,
                onDismiss: { [weak self] in self?.clearTarget() }
            )
        }
    }

    final class AnchorView: NSView {
        var onWindowAvailable: (() -> Void)?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil { onWindowAvailable?() }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> AnchorView {
        let view = AnchorView()
        context.coordinator.anchorView = view
        return view
    }

    func updateNSView(_ view: AnchorView, context: Context) {
        let coordinator = context.coordinator
        coordinator.anchorView = view
        coordinator.target = target
        coordinator.images = images
        coordinator.store = store
        coordinator.l10n = context.environment.l10n
        coordinator.clearTarget = { self.target = nil }
        view.onWindowAvailable = { [weak coordinator] in
            coordinator?.scheduleSync()
        }
        coordinator.scheduleSync()
    }

    static func dismantleNSView(_ view: AnchorView, coordinator: Coordinator) {
        view.onWindowAvailable = nil
        coordinator.isDismantled = true
        coordinator.controller.dismiss()
    }
}

private extension View {
    /// The preview's controls sit on the image: dark with a light rim, so they read over a light image
    /// as well as a dark one.
    func controlDisc<S: InsettableShape>(_ shape: S) -> some View {
        background(.black.opacity(0.55), in: shape)
            .overlay(shape.strokeBorder(.white.opacity(0.25), lineWidth: 1))
    }
}
#endif

#if os(iOS)
/// Whether a full-screen image viewer is up, or has just closed. On iPad, presenting and dismissing a
/// `fullScreenCover` over the `NavigationSplitView` can make UIKit re-pick the split's display mode,
/// which arrives as a `columnVisibility` change nobody asked for — the sidebar opened after closing
/// an image. `MainView` reads `holding` to put the columns back as the reader left them.
@MainActor @Observable
final class FullScreenCoverHold {
    static let shared = FullScreenCoverHold()
    private(set) var holding = false
    private var release: Task<Void, Never>?

    func begin() {
        release?.cancel()
        release = nil
        holding = true
    }

    /// Holds just long enough for the split to settle after it turned or was replaced by another. A cover
    /// that is up keeps its own hold, which lasts until it is dismissed.
    func holdBriefly() {
        guard !holding || release != nil else { return }
        begin()
        end()
    }

    /// Keeps holding a moment past the dismissal: the split settles its columns after the cover's
    /// content has gone.
    func end() {
        release?.cancel()
        release = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            self?.holding = false
        }
    }
}
#endif
