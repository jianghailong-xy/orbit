import SwiftUI
import Foundation
import Observation
import OrbitKit
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

// A dedicated viewport for a raw tool result or source file that is too large to live inside one
// transcript List cell. The iOS implementation deliberately uses a scroll-enabled UITextView
// without asking it for its full fitted height: TextKit 2 lays out only the visible viewport
// incrementally, while SwiftUI's `Text` would synchronously turn a 15k-line result into a
// several-hundred-thousand-point cell.
//
// Because TextKit 2's `contentSize` is only an estimate of laid-out text, the iOS viewer indexes
// UTF-16 line starts once (`MonospaceLineIndex`) to drive the pinned line-number gutter, drift-free
// track scrubbing with a live line HUD, and exact end jumps.

/// Width of the iOS scrub rail, and the right text inset that keeps output from running under it.
private let outputRailWidth: CGFloat = 24

/// A fetched file opened in `MonospaceOutputViewer` (see `textFilePreview`). A surface inside a recycled
/// list cell (an inline prose link, an attachment chip) hands it to `openTextFilePreview` instead of
/// hosting the presentation itself.
struct TextFilePreviewTarget: Identifiable {
    let id = UUID()
    let preview: TextFilePreview
    let data: Data
    let title: String
    /// The session the file belongs to, set by a presenter outside the transcript's environment.
    var sessionPreview: SessionImagePreview? = nil
}

private struct OpenTextFilePreviewKey: EnvironmentKey {
    static let defaultValue: EquatableAction<TextFilePreviewTarget>? = nil
}

extension EnvironmentValues {
    var openTextFilePreview: EquatableAction<TextFilePreviewTarget>? {
        get { self[OpenTextFilePreviewKey.self] }
        set { self[OpenTextFilePreviewKey.self] = newValue }
    }
}

extension View {
    /// The one text-file viewer: a transcript's host presents it for every row, and a chip or file link
    /// outside a transcript presents its own.
    func textFilePreview(_ target: Binding<TextFilePreviewTarget?>, app: AppModel?) -> some View {
        let file = target.wrappedValue
        let l10n = app?.l10n ?? OrbitL10n(.en)
        return monospaceOutputViewer(
            isPresented: Binding(
                get: { target.wrappedValue != nil },
                set: { if !$0 { target.wrappedValue = nil } }
            ),
            text: file?.preview.text ?? "",
            lineCount: file?.preview.lineCount ?? 0,
            title: file?.title ?? l10n.t(OrbitL10n.Common.shareFileItem),
            previewKind: file?.preview.kind ?? .plain,
            sessionPreview: file?.sessionPreview,
            onOpenFile: {
                if let file, !FileHandoff.deliver(file.data, named: file.title, app: app) {
                    app?.showToast(l10n.t(OrbitL10n.Sessions.transcriptOpenFailed), detail: file.title, tone: .error)
                }
            }
        )
    }

    @ViewBuilder
    func monospaceOutputViewer(
        isPresented: Binding<Bool>,
        text: String,
        lineCount: Int,
        title: String,
        isMarkdown: Bool = false,
        previewKind: TextFilePreview.Kind? = nil,
        sessionPreview: SessionImagePreview? = nil,
        onOpenFile: (() -> Void)? = nil
    ) -> some View {
        let resolvedKind = previewKind ?? (isMarkdown ? .markdown : .plain)
        #if os(iOS)
        fullScreenCover(isPresented: isPresented) {
            MonospaceOutputViewer(text: text, lineCount: lineCount, title: title,
                                  previewKind: resolvedKind, sessionPreview: sessionPreview,
                                  onOpenFile: onOpenFile)
        }
        #else
        sheet(isPresented: isPresented) {
            MonospaceOutputViewer(text: text, lineCount: lineCount, title: title,
                                  previewKind: resolvedKind, sessionPreview: sessionPreview,
                                  onOpenFile: onOpenFile)
        }
        #endif
    }
}

private struct MonospaceOutputViewer: View {
    let text: String
    let lineCount: Int
    let title: String
    let previewKind: TextFilePreview.Kind
    let sessionPreview: SessionImagePreview?
    let onOpenFile: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.sessionImagePreview) private var envSessionPreview
    @Environment(\.l10n) private var l10n
    @State private var copied = false
    @State private var copyResetTask: Task<Void, Never>?
    @State private var showingSource = false
    @State private var wrapLines = false
    @State private var previewTarget: ImagePreviewTarget?
    @State private var previewImages: [PreviewImage] = []
    @Namespace private var previewNS
    #if os(iOS)
    // Held, never read here: only the rail, subheader line label, and right-edge fade read
    // observable scroll properties, so a flick's per-frame updates never rebuild the text view's
    // representable or discard TextKit 2's layout.
    @State private var scroll = OutputScroll()
    #elseif os(macOS)
    @State private var macActions = MacCodeTextActions()
    #endif

    private var supportsPreview: Bool {
        previewKind != .plain
    }

    private var showingTextSource: Bool {
        !supportsPreview || showingSource
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                subheader
                Divider()
                output
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                #if os(iOS)
                ToolbarItemGroup(placement: .topBarLeading) {
                    copyButton
                    if let onOpenFile {
                        Button(l10n.t(OrbitL10n.Sessions.listShareEllipsis), systemImage: "square.and.arrow.up", action: onOpenFile)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }
                }
                #else
                ToolbarItem(placement: .cancellationAction) {
                    copyButton
                }
                if let onOpenFile {
                    ToolbarItem(placement: .primaryAction) {
                        Button(l10n.t(OrbitL10n.Sessions.transcriptFileOpen), systemImage: "arrow.up.forward.app", action: onOpenFile)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }
                }
                #endif
            }
        }
        #if os(macOS)
        .frame(minWidth: 720, minHeight: 520)
        #endif
        .onChange(of: text) {
            copyResetTask?.cancel()
            copied = false
        }
        .onDisappear {
            copyResetTask?.cancel()
        }
        .imagePreview($previewTarget, images: previewImages, ns: previewNS)
    }

    private var copyButton: some View {
        Button {
            PlatformPasteboard.copyString(text)
            PlatformHaptics.success()
            copied = true
            copyResetTask?.cancel()
            copyResetTask = Task {
                try? await Task.sleep(for: .seconds(1.8))
                guard !Task.isCancelled else { return }
                copied = false
            }
        } label: {
            Label(l10n.t(copied ? OrbitL10n.Sessions.transcriptCopied : OrbitL10n.Sessions.transcriptCopyAll),
                  systemImage: copied ? "checkmark" : "doc.on.doc")
        }
    }

    private var subheader: some View {
        HStack(spacing: 8) {
            #if os(iOS)
            if showingTextSource {
                SubheaderLineLabel(scroll: scroll, fallbackLineCount: lineCount)
            } else {
                Text(MonospaceLineIndex.headerLabel(lineCount: lineCount, activeLine: nil, isScrolledOrScrubbing: false, l10n: l10n))
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            }
            #else
            Text(MonospaceLineIndex.headerLabel(lineCount: lineCount, activeLine: nil, isScrolledOrScrubbing: false, l10n: l10n))
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
            #endif
            Spacer(minLength: 0)
            if supportsPreview {
                Picker(l10n.t(OrbitL10n.Sessions.transcriptFileDisplay), selection: $showingSource) {
                    Text(l10n.t(OrbitL10n.Common.preview)).tag(false)
                    Text(l10n.t(OrbitL10n.Sessions.transcriptFileSource)).tag(true)
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .frame(maxWidth: 168)
            }
            // Keep the source tools' space in Preview so the Preview/Source picker doesn't shift on switch.
            Group {
                wrapTogglePill
                findButtonPill
            }
            .opacity(showingTextSource ? 1 : 0)
            .disabled(!showingTextSource)
            .accessibilityHidden(!showingTextSource)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
    }

    private var wrapTogglePill: some View {
        Button {
            wrapLines.toggle()
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "arrow.turn.down.left")
                    .font(.orbitPillGlyph.weight(wrapLines ? .semibold : .medium))
                Text(l10n.t(OrbitL10n.Sessions.transcriptWrap))
                    .font(.orbitMeta.weight(wrapLines ? .semibold : .regular))
            }
            .foregroundStyle(wrapLines ? Color.accentColor : Color.secondary)
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(
                Capsule().fill(wrapLines ? Color.accentColor.opacity(0.14) : Color.secondary.opacity(0.11))
            )
            .overlay(
                Capsule().strokeBorder(wrapLines ? Color.accentColor.opacity(0.38) : Color.secondary.opacity(0.18),
                                       lineWidth: 0.75)
            )
        }
        .buttonStyle(.plain)
        .contentShape(Capsule())
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.transcriptWrapLines))
        .accessibilityValue(l10n.t(wrapLines ? OrbitL10n.Common.on : OrbitL10n.Common.off))
    }

    private var findButtonPill: some View {
        Button {
            #if os(iOS)
            scroll.toggleFind()
            #elseif os(macOS)
            macActions.openFind()
            #endif
        } label: {
            Image(systemName: "magnifyingglass")
                .font(.orbitChipLabel.weight(.medium))
                .foregroundStyle(Color.secondary)
                .frame(width: 28, height: 23)
                .background(Capsule().fill(Color.secondary.opacity(0.11)))
                .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.18), lineWidth: 0.75))
        }
        .buttonStyle(.plain)
        .contentShape(Capsule())
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.transcriptFileFind))
        #if os(macOS)
        .help(l10n.t(OrbitL10n.Sessions.transcriptFileFind))
        #endif
    }

    /// Images in a file open above this reader, which already covers the console's own presenter.
    /// Keep the session identity so images named by artifact path remain fetchable.
    private var fileImagePreview: SessionImagePreview? {
        guard let sessionPreview = sessionPreview ?? envSessionPreview else { return nil }
        return SessionImagePreview(
            consoleID: sessionPreview.consoleID, sessionID: sessionPreview.sessionID, ns: previewNS,
            open: { key, images, index in
                previewImages = images
                previewTarget = ImagePreviewTarget(index: index, id: key)
            },
            rememberToolImages: sessionPreview.rememberToolImages,
            toolImages: sessionPreview.toolImages
        )
    }

    /// macOS already has a real, draggable scroller on its `NSScrollView`, so only iOS overlays one.
    @ViewBuilder
    private var output: some View {
        if previewKind == .markdown && !showingSource {
            ScrollView {
                MarkdownView(source: text, base: .body, ink: .primary)
                    .environment(\.sessionImagePreview, fileImagePreview)
                    .font(.orbitProse)
                    .foregroundStyle(.primary)
                    .textSelection(.enabled)
                    .padding(20)
            }
        } else if previewKind == .html && !showingSource {
            HTMLPreviewWebView(html: text, allowsScripts: true)
                .ignoresSafeArea(.container, edges: .bottom)
        } else {
            #if os(iOS)
            ScrollableMonospaceText(text: text, wrapLines: wrapLines, scroll: scroll)
                .overlay(alignment: .trailing) { RightOverflowFade(scroll: scroll, wrapLines: wrapLines) }
                .overlay { ScrubRail(scroll: scroll) }
            #else
            MacCodeScrollView(
                text: text,
                wrapLines: wrapLines,
                font: NSFont.monospacedSystemFont(ofSize: OrbitTextScale.points(OrbitTokens.TypeSize.mono), weight: .regular),
                actions: macActions
            )
            #endif
        }
    }
}

#if os(iOS)
/// Isolated subheader reader so live line updates only invalidate this single label.
private struct SubheaderLineLabel: View {
    @Environment(\.l10n) private var l10n
    let scroll: OutputScroll
    let fallbackLineCount: Int

    var body: some View {
        let total = scroll.lineCount > 0 ? scroll.lineCount : fallbackLineCount
        Text(MonospaceLineIndex.headerLabel(
            lineCount: total,
            activeLine: scroll.activeLine,
            isScrolledOrScrubbing: scroll.isScrubbing || scroll.isScrolled,
            l10n: l10n
        ))
        .font(.orbitMeta)
        .monospacedDigit()
        .foregroundStyle(.secondary)
        .lineLimit(1)
    }
}

/// Subtle right-edge fade when unwrapped lines extend past the viewport, parked clear of the rail.
private struct RightOverflowFade: View {
    let scroll: OutputScroll
    let wrapLines: Bool

    var body: some View {
        if !wrapLines && scroll.showsRightFade {
            LinearGradient(
                colors: [Color(.systemBackground).opacity(0), Color(.systemBackground).opacity(0.92)],
                startPoint: .leading,
                endPoint: .trailing
            )
            .frame(width: 22)
            .padding(.trailing, outputRailWidth)
            .allowsHitTesting(false)
        }
    }
}

/// Owns the viewer's container & text view so the rail, gutter, and Find button can drive it, and
/// republishes viewport position so the handle, line HUD, and transient jump puck follow finger
/// scrolling too.
@Observable
private final class OutputScroll {
    /// Position of the viewport in the output, 0…1.
    var progress: Double = 0
    /// Whether the document overflows the viewport vertically. Hides rail & jump puck on short files.
    var canScrollVertically: Bool = false
    /// Raised while the user is actively dragging the scrub rail.
    var isScrubbing: Bool = false
    /// 1-based line shown in the scrub HUD and scrolled subheader.
    var activeLine: Int = 1
    /// Total logical lines indexed from the current text.
    var lineCount: Int = 0
    /// True once the user has scrolled away from the top.
    var isScrolled: Bool = false
    /// Shown transiently while scrolling or scrubbing, then fades away so code stays unobstructed.
    var showsJumpPuck: Bool = false
    /// True when unwrapped lines extend horizontally past the current right edge.
    var showsRightFade: Bool = false

    @ObservationIgnored weak var container: MonospaceContainerView?
    @ObservationIgnored var view: UITextView? { container?.textView }
    @ObservationIgnored var lineIndex = MonospaceLineIndex(text: "")
    @ObservationIgnored var wrapLines = false
    @ObservationIgnored private var lastVisibleSpan: Int = 32
    @ObservationIgnored private var ignoresScrollFeedback = false
    @ObservationIgnored private var hidePuckWork: DispatchWorkItem?
    @ObservationIgnored private var lastScrubEdge: Int?
    @ObservationIgnored private let impactFeedback = UIImpactFeedbackGenerator(style: .light)
    @ObservationIgnored private let selectionFeedback = UISelectionFeedbackGenerator()

    func configure(text: String, wrapLines: Bool) {
        let index = MonospaceLineIndex(text: text)
        self.lineIndex = index
        self.wrapLines = wrapLines
        self.lastVisibleSpan = max(1, min(32, max(1, index.lineCount)))
        // Defer @Observable writes past `updateUIView` to avoid mutating state during view update.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            if self.lineCount != index.lineCount { self.lineCount = index.lineCount }
            self.refreshMetrics()
        }
    }

    func updateWrapping(_ wrapLines: Bool) {
        self.wrapLines = wrapLines
        DispatchQueue.main.async { [weak self] in
            self?.refreshMetrics()
        }
    }

    func toggleFind() {
        guard let view else { return }
        if view.findInteraction?.isFindNavigatorVisible == true {
            view.findInteraction?.dismissFindNavigator()
        } else {
            view.findInteraction?.presentFindNavigator(showingReplace: false)
        }
    }

    func publish(fromUserScroll: Bool = true) {
        guard view != nil, !ignoresScrollFeedback else { return }
        container?.gutterView.setNeedsDisplay()
        refreshMetrics()
        if fromUserScroll && canScrollVertically {
            revealJumpPuck(autoHideAfter: nil)
        }
    }

    func handleScrollSettled() {
        guard !isScrubbing else { return }
        scheduleJumpPuckHide()
    }

    func refreshMetrics() {
        guard let view else { return }
        let minY = Self.minOffset(view)
        let maxY = Self.maxOffset(view)
        let verticalScrollable = (maxY - minY) > 4
        let atTop = Double(view.contentOffset.y) <= minY + 1.5
        let atBottom = verticalScrollable && Double(view.contentOffset.y) >= maxY - 2

        let visibleRange = visibleLogicalLines(in: view)
        let topLine = visibleRange?.top ?? 1
        let bottomLine = visibleRange?.bottom ?? max(1, lineIndex.lineCount)
        if let visibleRange {
            lastVisibleSpan = max(1, visibleRange.bottom - visibleRange.top + 1)
        }

        let nextCanScroll = verticalScrollable || (lineIndex.lineCount > 1 && (topLine > 1 || bottomLine < lineIndex.lineCount))
        if canScrollVertically != nextCanScroll { canScrollVertically = nextCanScroll }

        let nextProgress: Double
        if !nextCanScroll {
            nextProgress = 0
        } else if let lineProgress = lineIndex.progress(
            topVisibleLine: topLine,
            bottomVisibleLine: bottomLine,
            atTop: atTop,
            atBottom: atBottom
        ) {
            nextProgress = lineProgress
        } else {
            nextProgress = ScrubRailGeometry.progress(
                offset: Double(view.contentOffset.y),
                minOffset: minY,
                maxOffset: maxY
            )
        }
        if abs(progress - nextProgress) > 0.0001 { progress = nextProgress }

        let nextLine = atBottom ? max(1, lineIndex.lineCount) : topLine
        if activeLine != nextLine { activeLine = nextLine }

        let nextScrolled = nextCanScroll && !atTop
        if isScrolled != nextScrolled { isScrolled = nextScrolled }

        if !nextCanScroll && showsJumpPuck {
            hidePuckWork?.cancel()
            showsJumpPuck = false
        }

        let horizontalRange = view.contentSize.width + view.adjustedContentInset.right - view.bounds.width
        let canScrollX = !wrapLines && horizontalRange > 4
        let atRightEdge = view.contentOffset.x >= horizontalRange - 2
        let nextRightFade = canScrollX && !atRightEdge
        if showsRightFade != nextRightFade { showsRightFade = nextRightFade }
    }

    func beginScrub(atProgress target: Double) {
        guard let view else { return }
        // Cancel any coasting momentum so grabbing the rail takes crisp control immediately.
        view.setContentOffset(view.contentOffset, animated: false)
        if !isScrubbing {
            isScrubbing = true
            lastScrubEdge = nil
            impactFeedback.prepare()
            impactFeedback.impactOccurred(intensity: 0.55)
        }
        revealJumpPuck(autoHideAfter: nil)
        scrub(toProgress: target)
    }

    func scrub(toProgress target: Double) {
        guard let view else { return }
        let clamped = target.isFinite ? min(1, max(0, target)) : 0
        let hudLine = lineIndex.lineNumber(forProgress: clamped)
        if abs(progress - clamped) > 0.0001 { progress = clamped }
        if activeLine != hudLine { activeLine = hudLine }
        let scrolled = clamped > 0.001
        if isScrolled != scrolled { isScrolled = scrolled }

        let edge: Int? = clamped <= 0.001 ? 0 : (clamped >= 0.999 ? 1 : nil)
        if let edge, edge != lastScrubEdge {
            lastScrubEdge = edge
            selectionFeedback.selectionChanged()
        } else if edge == nil {
            lastScrubEdge = nil
        }

        ignoresScrollFeedback = true
        defer {
            ignoresScrollFeedback = false
            container?.gutterView.setNeedsDisplay()
        }

        let currentX = view.contentOffset.x
        if clamped <= 0 {
            view.setContentOffset(CGPoint(x: currentX, y: Self.minOffset(view)), animated: false)
            return
        }
        if clamped >= 1 {
            pinToEnd(view, preserveX: currentX)
            return
        }

        if lineIndex.lineCount > 1,
           let layoutManager = view.textLayoutManager,
           let contentManager = layoutManager.textContentManager {
            let topLine = lineIndex.targetTopLine(forProgress: clamped, visibleLineSpan: max(1, lastVisibleSpan))
            let utf16Offset = lineIndex.utf16Offset(forLine: topLine)
            if let location = contentManager.location(contentManager.documentRange.location, offsetBy: utf16Offset) {
                layoutManager.ensureLayout(for: NSTextRange(location: location))
                if let fragment = layoutManager.textLayoutFragment(for: location) {
                    let rawY = Double(fragment.layoutFragmentFrame.minY + view.textContainerInset.top - view.adjustedContentInset.top)
                    let minY = Self.minOffset(view)
                    let maxY = Self.maxOffset(view)
                    let y = min(maxY, max(minY, rawY))
                    view.setContentOffset(CGPoint(x: currentX, y: y), animated: false)
                    return
                }
            }
        }

        // Single giant wrapped line fallback.
        let y = ScrubRailGeometry.offset(
            forProgress: clamped,
            minOffset: Self.minOffset(view),
            maxOffset: Self.maxOffset(view)
        )
        view.setContentOffset(CGPoint(x: currentX, y: y), animated: false)
    }

    func endScrub(atProgress target: Double) {
        let clamped = target.isFinite ? min(1, max(0, target)) : 0
        if clamped >= 0.999 {
            scrollToEnd()
        } else if clamped <= 0.001 {
            scrollToTop(animated: false)
        } else {
            scrub(toProgress: clamped)
        }
        isScrubbing = false
        scheduleJumpPuckHide()
    }

    func scrollToTop(animated: Bool = true) {
        guard let view else { return }
        let currentX = view.contentOffset.x
        if animated {
            view.setContentOffset(CGPoint(x: currentX, y: Self.minOffset(view)), animated: true)
            scheduleJumpPuckHide()
        } else {
            ignoresScrollFeedback = true
            view.setContentOffset(CGPoint(x: currentX, y: Self.minOffset(view)), animated: false)
            progress = 0
            activeLine = 1
            isScrolled = false
            ignoresScrollFeedback = false
            container?.gutterView.setNeedsDisplay()
            scheduleJumpPuckHide()
        }
    }

    /// The end of the output is not `contentSize`: TextKit 2 has only measured the part it laid out,
    /// so the last line of a 15k-line result sits below whatever height the scroll view currently
    /// advertises. Reveal the final text position first — laying the tail out — then pin to the
    /// bottom the now-measured content reports, and again next runloop once that height has settled.
    func scrollToEnd() {
        guard let view else { return }
        let currentX = view.contentOffset.x
        view.scrollRangeToVisible(NSRange(location: lineIndex.utf16Length, length: 0))
        pinToEnd(view, preserveX: currentX)
        DispatchQueue.main.async { [weak self] in
            guard let self, let view = self.view else { return }
            self.pinToEnd(view, preserveX: currentX)
            self.scheduleJumpPuckHide()
        }
    }

    /// Called from `updateUIView`, so observable state updates wait a runloop.
    func resetToTop(_ view: UITextView) {
        ignoresScrollFeedback = true
        view.setContentOffset(CGPoint(x: -view.adjustedContentInset.left, y: Self.minOffset(view)), animated: false)
        hidePuckWork?.cancel()
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.progress = 0
            self.activeLine = 1
            self.isScrolled = false
            self.showsJumpPuck = false
            self.ignoresScrollFeedback = false
            self.container?.gutterView.setNeedsDisplay()
            self.refreshMetrics()
        }
    }

    private func pinToEnd(_ view: UITextView, preserveX: CGFloat) {
        ignoresScrollFeedback = true
        view.setContentOffset(CGPoint(x: preserveX, y: Self.maxOffset(view)), animated: false)
        progress = 1
        activeLine = max(1, lineIndex.lineCount)
        isScrolled = canScrollVertically
        ignoresScrollFeedback = false
        container?.gutterView.setNeedsDisplay()
    }

    private func revealJumpPuck(autoHideAfter delay: TimeInterval?) {
        hidePuckWork?.cancel()
        if !showsJumpPuck { showsJumpPuck = true }
        if let delay {
            scheduleJumpPuckHide(after: delay)
        }
    }

    private func scheduleJumpPuckHide(after delay: TimeInterval = 1.8) {
        hidePuckWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.isScrubbing else { return }
            self.showsJumpPuck = false
        }
        hidePuckWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func visibleLogicalLines(in view: UITextView) -> (top: Int, bottom: Int)? {
        guard !lineIndex.isEmpty,
              let layoutManager = view.textLayoutManager,
              let contentManager = layoutManager.textContentManager else { return nil }
        let insetTop = view.textContainerInset.top
        let visibleTop = max(0, view.contentOffset.y - insetTop)
        let visibleBottom = max(visibleTop, view.contentOffset.y + view.bounds.height - insetTop)
        let startLocation =
            layoutManager.textViewportLayoutController.viewportRange?.location
            ?? layoutManager.textLayoutFragment(for: CGPoint(x: 0, y: visibleTop))?.rangeInElement.location
            ?? contentManager.documentRange.location
        let docStart = contentManager.documentRange.location

        var firstLine: Int?
        var lastLine: Int?
        layoutManager.enumerateTextLayoutFragments(from: startLocation, options: []) { fragment in
            let frame = fragment.layoutFragmentFrame
            if frame.minY > visibleBottom { return false }
            if frame.maxY < visibleTop { return true }
            let offset = contentManager.offset(from: docStart, to: fragment.rangeInElement.location)
            if offset >= lineIndex.utf16Length { return true }
            let line = lineIndex.lineNumber(forUTF16Offset: offset)
            if firstLine == nil { firstLine = line }
            lastLine = line
            return true
        }
        guard let top = firstLine, let bottom = lastLine else { return nil }
        return (top, bottom)
    }

    private static func minOffset(_ view: UIScrollView) -> Double {
        -Double(view.adjustedContentInset.top)
    }

    private static func maxOffset(_ view: UIScrollView) -> Double {
        max(minOffset(view),
            Double(view.contentSize.height + view.adjustedContentInset.bottom - view.bounds.height))
    }
}

/// Trailing-edge track-wide scrub rail, floating line HUD pill while dragging, and a transient
/// jump-to-end / jump-to-top puck that stays out of the way while reading.
private struct ScrubRail: View {
    @Environment(\.l10n) private var l10n
    let scroll: OutputScroll

    private let restThumbHeight: CGFloat = 42
    private let activeThumbHeight: CGFloat = 54
    private let trackPaddingV: CGFloat = 8
    private let space: NamedCoordinateSpace = .named("orbit.monospaceOutput.rail")

    var body: some View {
        if scroll.canScrollVertically {
            GeometryReader { geo in
                let thumbH = scroll.isScrubbing ? activeThumbHeight : restThumbHeight
                let trackHeight = max(0, Double(geo.size.height - trackPaddingV * 2))
                let rail = ScrubRailGeometry(trackHeight: trackHeight, thumbHeight: Double(thumbH))
                let thumbTop = trackPaddingV + CGFloat(rail.thumbTop(forProgress: scroll.progress))
                let hudHeight: CGFloat = 30
                let hudTop = min(
                    max(trackPaddingV, thumbTop + (thumbH - hudHeight) / 2),
                    max(trackPaddingV, geo.size.height - trackPaddingV - hudHeight)
                )

                ZStack(alignment: .topTrailing) {
                    // Track-wide interactive strip pinned strictly inside the right text inset.
                    railStrip(rail: rail, thumbTop: thumbTop, thumbHeight: thumbH, totalHeight: geo.size.height)

                    if scroll.isScrubbing && scroll.lineCount > 0 {
                        scrubHUD
                            .padding(.trailing, outputRailWidth + 10)
                            .offset(y: hudTop)
                            .allowsHitTesting(false)
                            .transition(.opacity.combined(with: .scale(scale: 0.94, anchor: .trailing)))
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                .overlay(alignment: .bottomTrailing) {
                    if scroll.showsJumpPuck {
                        jumpPuck
                            .transition(.opacity.combined(with: .scale(scale: 0.88)))
                    }
                }
                .animation(.easeOut(duration: 0.16), value: scroll.isScrubbing)
                .animation(.easeOut(duration: 0.18), value: scroll.showsJumpPuck)
                .coordinateSpace(space)
            }
        }
    }

    private func railStrip(
        rail: ScrubRailGeometry,
        thumbTop: CGFloat,
        thumbHeight: CGFloat,
        totalHeight: CGFloat
    ) -> some View {
        ZStack(alignment: .top) {
            if scroll.isScrubbing {
                Capsule()
                    .fill(.primary.opacity(0.08))
                    .frame(width: 6, height: max(0, totalHeight - trackPaddingV * 2))
                    .padding(.top, trackPaddingV)
            }
            Capsule()
                .fill(.primary.opacity(scroll.isScrubbing ? 0.82 : 0.28))
                .frame(width: scroll.isScrubbing ? 7 : 4, height: thumbHeight)
                .offset(y: thumbTop)
        }
        .frame(width: outputRailWidth, height: totalHeight, alignment: .top)
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 0, coordinateSpace: space)
                .onChanged { value in
                    let localY = Double(value.location.y - trackPaddingV)
                    let target = rail.progress(forThumbCenter: localY)
                    if scroll.isScrubbing {
                        scroll.scrub(toProgress: target)
                    } else {
                        scroll.beginScrub(atProgress: target)
                    }
                }
                .onEnded { value in
                    let localY = Double(value.location.y - trackPaddingV)
                    let target = rail.progress(forThumbCenter: localY)
                    scroll.endScrub(atProgress: target)
                }
        )
        .accessibilityHidden(true)
    }

    private var scrubHUD: some View {
        Text(MonospaceLineIndex.scrubHUDLabel(line: scroll.activeLine, lineCount: scroll.lineCount, l10n: l10n))
            .font(.orbitMeta.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(Color(.systemBackground))
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background { Capsule().fill(Color(.label).opacity(0.92)) }
            .shadow(color: .black.opacity(0.18), radius: 8, y: 2)
            .fixedSize()
    }

    private var jumpPuck: some View {
        let nearBottom = scroll.progress >= 0.98
        return Button {
            if nearBottom {
                scroll.scrollToTop()
            } else {
                scroll.scrollToEnd()
            }
        } label: {
            Image(systemName: nearBottom ? "arrow.up.to.line" : "arrow.down.to.line")
                .font(.orbitControlGlyph)
                .foregroundStyle(.primary)
                .frame(width: 40, height: 40)
                .background { Circle().fill(Color.floatingDiscSurface) }
                .overlay { Circle().strokeBorder(.primary.opacity(0.08), lineWidth: 0.75) }
                .shadow(color: .black.opacity(0.14), radius: 7, y: 2)
        }
        .buttonStyle(.plain)
        .contentShape(Circle())
        .accessibilityLabel(l10n.t(nearBottom ? OrbitL10n.Sessions.transcriptJumpToTop : OrbitL10n.Sessions.transcriptJumpToEnd))
        .padding(.trailing, outputRailWidth + 6)
        .padding(.bottom, 16)
    }
}

/// Renders visible line numbers synchronously alongside `UITextView` using TextKit 2's laid-out
/// fragments. Pinned horizontally on the left so horizontal panning keeps line numbers in view, and
/// wrapped continuation lines stay blank automatically.
private final class LineNumberGutterView: UIView {
    weak var textView: UITextView?
    var lineIndex = MonospaceLineIndex(text: "") {
        didSet { setNeedsDisplay() }
    }
    var gutterFont: UIFont = UIFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular) {
        didSet { setNeedsDisplay() }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        contentMode = .redraw
        isUserInteractionEnabled = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func preferredWidth() -> CGFloat {
        guard !lineIndex.isEmpty else { return 0 }
        let sample = String(repeating: "8", count: lineIndex.gutterDigits) as NSString
        let digitsWidth = ceil(sample.size(withAttributes: [.font: gutterFont]).width)
        return digitsWidth + 16
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext(),
              let textView,
              let layoutManager = textView.textLayoutManager,
              let contentManager = layoutManager.textContentManager,
              !lineIndex.isEmpty else { return }

        UIColor.secondarySystemBackground.withAlphaComponent(0.6).setFill()
        ctx.fill(rect)

        let hairline = 1.0 / max(1.0, traitCollection.displayScale)
        UIColor.separator.withAlphaComponent(0.45).setFill()
        ctx.fill(CGRect(x: bounds.width - hairline, y: rect.minY, width: hairline, height: rect.height))

        let insetTop = textView.textContainerInset.top
        let offsetY = textView.contentOffset.y
        let visibleTopInContainer = max(0, offsetY - insetTop)
        let visibleBottomInContainer = max(visibleTopInContainer, offsetY + bounds.height - insetTop)

        let startLocation: NSTextLocation =
            layoutManager.textViewportLayoutController.viewportRange?.location
            ?? layoutManager.textLayoutFragment(for: CGPoint(x: 0, y: visibleTopInContainer))?.rangeInElement.location
            ?? contentManager.documentRange.location

        let docStart = contentManager.documentRange.location
        let attrs: [NSAttributedString.Key: Any] = [
            .font: gutterFont,
            .foregroundColor: UIColor.tertiaryLabel
        ]
        let rightEdge = bounds.width - 8
        var lastDrawnLine = -1

        layoutManager.enumerateTextLayoutFragments(from: startLocation, options: [.ensuresLayout]) { fragment in
            let frame = fragment.layoutFragmentFrame
            if frame.minY > visibleBottomInContainer + 40 {
                return false
            }
            if frame.maxY < visibleTopInContainer - 40 {
                return true
            }

            let utf16Offset = contentManager.offset(from: docStart, to: fragment.rangeInElement.location)
            if utf16Offset >= lineIndex.utf16Length {
                return true
            }
            let lineNum = lineIndex.lineNumber(forUTF16Offset: utf16Offset)
            guard lineNum > 0, lineNum != lastDrawnLine else { return true }
            lastDrawnLine = lineNum

            let firstLineRect = fragment.textLineFragments.first?.typographicBounds
                ?? CGRect(x: 0, y: 0, width: 0, height: frame.height)
            let lineHeight = firstLineRect.height > 0 ? firstLineRect.height : frame.height
            let label = "\(lineNum)" as NSString
            let size = label.size(withAttributes: attrs)
            let y = frame.minY + firstLineRect.minY + insetTop - offsetY + (lineHeight - size.height) * 0.5
            let x = max(4, rightEdge - size.width)
            label.draw(at: CGPoint(x: x, y: y), withAttributes: attrs)
            return true
        }
    }
}

/// Hosts the pinned left gutter and the TextKit 2 `UITextView` in one UIKit layout pass so
/// scrolling, wrapping, and rotation stay in exact pixel alignment.
private final class MonospaceContainerView: UIView {
    let gutterView = LineNumberGutterView()
    let textView = UITextView(usingTextLayoutManager: true)

    private var currentWrap = false
    private var lastAppliedTextWidth: CGFloat = 0
    private var lineIndex = MonospaceLineIndex(text: "")
    private var onLayoutMetrics: (() -> Void)?

    init(font: UIFont, onLayoutMetrics: @escaping () -> Void) {
        self.onLayoutMetrics = onLayoutMetrics
        super.init(frame: .zero)
        backgroundColor = .clear

        textView.isEditable = false
        textView.isSelectable = true
        textView.isScrollEnabled = true
        textView.isFindInteractionEnabled = true
        textView.alwaysBounceVertical = true
        textView.alwaysBounceHorizontal = false
        textView.backgroundColor = .clear
        textView.textColor = .label
        // Bottom inset clears the transient jump puck and home indicator; right inset clears the rail.
        textView.textContainerInset = UIEdgeInsets(top: 12, left: 10, bottom: 72, right: outputRailWidth)
        textView.textContainer.lineFragmentPadding = 0
        textView.adjustsFontForContentSizeCategory = false
        textView.showsVerticalScrollIndicator = false
        textView.font = font

        gutterView.textView = textView
        gutterView.gutterFont = Self.gutterFont(for: font)

        addSubview(textView)
        addSubview(gutterView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func updateFont(_ font: UIFont) {
        textView.font = font
        gutterView.gutterFont = Self.gutterFont(for: font)
        setNeedsLayout()
        applyWrapping(currentWrap, force: true)
    }

    func updateText(_ text: String, lineIndex: MonospaceLineIndex, wrapLines: Bool) {
        self.lineIndex = lineIndex
        gutterView.lineIndex = lineIndex
        textView.text = text
        setNeedsLayout()
        applyWrapping(wrapLines, force: true)
    }

    func applyWrapping(_ wrap: Bool, force: Bool = false) {
        let gutterW = gutterView.preferredWidth()
        let textWidth = max(1, bounds.width - gutterW)
        let widthChanged = abs(lastAppliedTextWidth - textWidth) > 0.5
        guard force || wrap != currentWrap || widthChanged else { return }
        currentWrap = wrap
        lastAppliedTextWidth = textWidth

        let horizontalInsets = textView.textContainerInset.left + textView.textContainerInset.right
        let viewportTextWidth = max(1, textWidth - horizontalInsets)
        if wrap {
            textView.textContainer.widthTracksTextView = true
            textView.textContainer.lineBreakMode = .byWordWrapping
            textView.textContainer.size = CGSize(width: viewportTextWidth, height: .greatestFiniteMagnitude)
            textView.showsHorizontalScrollIndicator = false
            if textView.contentOffset.x != -textView.adjustedContentInset.left {
                textView.setContentOffset(
                    CGPoint(x: -textView.adjustedContentInset.left, y: textView.contentOffset.y),
                    animated: false
                )
            }
        } else {
            let activeFont = textView.font ?? UIFont.monospacedSystemFont(ofSize: 12.5, weight: .regular)
            let charAdvance = ("M" as NSString).size(withAttributes: [.font: activeFont]).width
            let naturalWidth = ceil(CGFloat(lineIndex.maxLineColumns) * charAdvance) + 24
            // Cap extreme single-line minified blobs so CoreAnimation never allocates a giant layer.
            let containerWidth = min(max(viewportTextWidth, naturalWidth), 24_000)
            textView.textContainer.widthTracksTextView = false
            textView.textContainer.lineBreakMode = .byClipping
            textView.textContainer.size = CGSize(width: containerWidth, height: .greatestFiniteMagnitude)
            textView.showsHorizontalScrollIndicator = containerWidth > viewportTextWidth + 1
        }
        gutterView.setNeedsDisplay()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let gutterW = gutterView.preferredWidth()
        gutterView.frame = CGRect(x: 0, y: 0, width: gutterW, height: bounds.height)
        textView.frame = CGRect(x: gutterW, y: 0, width: max(0, bounds.width - gutterW), height: bounds.height)
        applyWrapping(currentWrap, force: false)
        gutterView.setNeedsDisplay()
        onLayoutMetrics?()
    }

    private static func gutterFont(for bodyFont: UIFont) -> UIFont {
        UIFont.monospacedDigitSystemFont(ofSize: max(10, bodyFont.pointSize - 1.5), weight: .regular)
    }
}

private struct ScrollableMonospaceText: UIViewRepresentable {
    let text: String
    let wrapLines: Bool
    let scroll: OutputScroll
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    final class Coordinator: NSObject, UITextViewDelegate {
        let scroll: OutputScroll
        var text: String?
        var wrapLines: Bool?
        var appliedDynamicTypeSize: DynamicTypeSize?

        init(scroll: OutputScroll) { self.scroll = scroll }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            scroll.publish(fromUserScroll: scrollView.isTracking || scrollView.isDragging || scrollView.isDecelerating)
        }

        func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
            if !decelerate {
                scroll.handleScrollSettled()
            }
        }

        func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
            scroll.handleScrollSettled()
        }

        func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
            scroll.publish(fromUserScroll: false)
            scroll.handleScrollSettled()
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(scroll: scroll) }

    func makeUIView(context: Context) -> MonospaceContainerView {
        let container = MonospaceContainerView(font: resolvedFont) { [weak scroll] in
            DispatchQueue.main.async { scroll?.refreshMetrics() }
        }
        container.textView.delegate = context.coordinator
        context.coordinator.appliedDynamicTypeSize = dynamicTypeSize
        scroll.container = container
        return container
    }

    func updateUIView(_ container: MonospaceContainerView, context: Context) {
        if context.coordinator.appliedDynamicTypeSize != dynamicTypeSize {
            context.coordinator.appliedDynamicTypeSize = dynamicTypeSize
            container.updateFont(resolvedFont)
        }

        if context.coordinator.text != text {
            context.coordinator.text = text
            context.coordinator.wrapLines = wrapLines
            scroll.configure(text: text, wrapLines: wrapLines)
            container.updateText(text, lineIndex: scroll.lineIndex, wrapLines: wrapLines)
            scroll.resetToTop(container.textView)
            return
        }

        if context.coordinator.wrapLines != wrapLines {
            context.coordinator.wrapLines = wrapLines
            container.applyWrapping(wrapLines, force: true)
            scroll.updateWrapping(wrapLines)
        }
    }

    private var resolvedFont: UIFont {
        _ = dynamicTypeSize
        let pointSize = UIFont.preferredFont(forTextStyle: .footnote).pointSize
        return UIFont.monospacedSystemFont(ofSize: pointSize, weight: .regular)
    }
}
#endif
