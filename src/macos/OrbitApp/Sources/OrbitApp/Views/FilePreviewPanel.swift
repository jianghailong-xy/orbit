#if os(macOS)
import SwiftUI
import AppKit
import WebKit
import PDFKit
import OrbitKit

/// Back button target shown in the file preview header when the preview opened over a Project Sessions column
/// (mirrors web `HtmlFilePanel` `back: { label, onBack }`).
struct FilePreviewBackTarget {
    let label: String
    let onBack: () -> Void
}

/// Right-hand file preview panel beside a conversation (mirrors web `HtmlFileView.tsx` `HtmlFilePanel`):
/// header with optional `‹ <Project>` back link, filename, `<Kind> · <path or Attached to this conversation>`,
/// HTML Fit/100% zoom segmented control, Download (with quarantine mark), Expand/Restore toggle, and Close;
/// body rendering HTML, Markdown, PDF, or syntax-highlighted code/text with pinned line numbers.
struct FilePreviewPanel: View {
    let file: FilePreviewRequest
    var back: FilePreviewBackTarget? = nil
    var expanded: Bool = false
    var onExpandedChange: ((Bool) -> Void)? = nil
    let onClose: () -> Void
    var isDialog: Bool = false
    /// Test-only fixture bytes so screenshot tests render the live panel without hitting the network.
    var preloadedData: Data? = nil

    @Environment(AppModel.self) private var app: AppModel?
    @Environment(AttachmentImageStore.self) private var envStore: AttachmentImageStore?
    private var store: AttachmentImageStore? { envStore ?? app?.consoleRegistry?.attachments }

    @State private var data: Data?
    @State private var failed = false
    @State private var attempt = 0
    @State private var zoom: FilePreviewZoom
    @State private var bodyWidth: CGFloat = 0
    /// Docked (or expanded) beside the conversation: the name, its line and the buttons stand on the window bar above
    /// the card, and the back link starts the card. Floating, or as a dialog, the whole head heads the card.
    @Environment(\.macRightCardHeadOnBar) private var headOnBar

    init(
        file: FilePreviewRequest,
        back: FilePreviewBackTarget? = nil,
        expanded: Bool = false,
        onExpandedChange: ((Bool) -> Void)? = nil,
        onClose: @escaping () -> Void,
        isDialog: Bool = false,
        preloadedData: Data? = nil,
        initialZoom: FilePreviewZoom = .fit
    ) {
        self.file = file
        self.back = back
        self.expanded = expanded
        self.onExpandedChange = onExpandedChange
        self.onClose = onClose
        self.isDialog = isDialog
        self.preloadedData = preloadedData
        _zoom = State(initialValue: initialZoom)
    }

    /// The line over a page that links stylesheets it was not attached with (FilePreviewLogic.unattachedStylesheets).
    private var missingStylesNote: String? {
        guard file.kind == .html, let data else { return nil }
        return FilePreviewLogic.missingStylesNote(names: FilePreviewLogic.unattachedStylesheets(html: FilePreviewLogic.decodeString(data)))
    }

    private var subtitle: String {
        FilePreviewLogic.subtitle(name: file.name, path: file.path, mime: file.mime)
    }

    var body: some View {
        VStack(spacing: 0) {
            if headOnBar && !isDialog {
                headRow(showsBack: false)
                    .padding(.trailing, OrbitTokens.Space.paneGutter)
                    .macWindowBarHead(leading: OrbitTokens.Space.paneGutter)
                VStack(spacing: 0) {
                    if let back {
                        FilePreviewBackButton(label: back.label, action: back.onBack)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, OrbitTokens.Space.paneGutter)
                            .padding(.bottom, 8)
                    }
                    cardBody
                }
                .padding(.top, 12)
                // The card's white under the head, not across the window bar it stands on.
                .background(OrbitTokens.Palette.bgBase, ignoresSafeAreaEdges: [])
            } else {
                header
                cardBody
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(headOnBar && !isDialog ? Color.clear : OrbitTokens.Palette.bgBase)
        .task(id: "\(file.key):\(attempt)") { await load() }
        .onChange(of: file.key) { _, _ in
            zoom = .fit
        }
    }

    @ViewBuilder private var cardBody: some View {
        if let note = missingStylesNote {
            Text(note)
                .font(.orbitSubtext)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(OrbitTokens.Palette.warningBg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .strokeBorder(OrbitTokens.Palette.warningBorder, lineWidth: 1)
                }
                .padding(.horizontal, OrbitTokens.Space.paneGutter)
                .padding(.bottom, 10)
        }
        bodyContainer
            .padding(.horizontal, OrbitTokens.Space.paneGutter)
            .padding(.bottom, 12)
    }

    private var header: some View {
        headRow(showsBack: true)
            .padding(.horizontal, OrbitTokens.Space.paneGutter)
            .padding(.top, back != nil ? 10 : 12)
            .padding(.bottom, 10)
            .background(OrbitTokens.Palette.bgBase)
    }

    /// The name and its line (under the back link when `showsBack`), the zoom, Download, Expand and Close.
    private func headRow(showsBack: Bool) -> some View {
        HStack(alignment: .center, spacing: 6) {
            VStack(alignment: .leading, spacing: 2) {
                if showsBack, let back {
                    FilePreviewBackButton(label: back.label, action: back.onBack)
                }
                Text(file.name)
                    .font(.orbitCardTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(subtitle)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text4)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .help(subtitle)
            }
            .padding(.leading, 2)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)

            Spacer(minLength: 8)

            if file.kind == .html {
                Picker("Zoom", selection: $zoom) {
                    Text("Fit").tag(FilePreviewZoom.fit)
                    Text("100%").tag(FilePreviewZoom.actual)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .controlSize(.small)
                .frame(width: 104)
                .accessibilityLabel("Zoom")
            }

            FilePreviewHeaderIconButton(
                systemImage: "arrow.down.to.line",
                font: .orbitGlyph,
                label: "Download \(file.name)",
                disabled: data == nil,
                action: {
                    if let data { download(data) }
                }
            )

            if !isDialog, let onExpandedChange {
                FilePreviewHeaderIconButton(
                    systemImage: expanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                    font: .orbitMeta.weight(.semibold),
                    label: expanded ? "Show the conversation" : "Expand over the conversation",
                    active: expanded,
                    action: { onExpandedChange(!expanded) }
                )
            }

            FilePreviewHeaderIconButton(
                systemImage: "xmark",
                font: .orbitMeta.weight(.semibold),
                label: "Close",
                action: onClose
            )
            .padding(.trailing, -6)
        }
    }

    private var bodyContainer: some View {
        Group {
            if let data {
                loadedBody(data)
            } else if failed {
                stateView {
                    HStack(spacing: 8) {
                        Text(FilePreviewLogic.loadFailedMessage(name: file.name))
                            .font(.orbitSubtext)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                        Button("Try again") { attempt += 1 }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                    }
                }
            } else {
                stateView {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(FilePreviewLogic.loadingMessage(name: file.name))
                            .font(.orbitSubtext)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(file.kind == .html ? Color.white : OrbitTokens.Palette.bgRaised)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { w in
            if abs(bodyWidth - w) > 0.5 { bodyWidth = w }
        }
    }

    @ViewBuilder
    private func loadedBody(_ bytes: Data) -> some View {
        switch file.kind {
        case .html:
            MacHtmlFileView(
                html: FilePreviewLogic.decodeString(bytes),
                zoom: zoom,
                panelWidth: bodyWidth
            )
        case .pdf:
            if bytes.count > FilePreviewLogic.pdfPreviewBytes {
                stateView {
                    Text(FilePreviewLogic.pdfTooLargeNote(totalBytes: bytes.count))
                        .font(.orbitSubtext)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
            } else {
                MacPdfFileView(data: bytes, fileName: file.name)
            }
        case .markdown:
            let decoded = FilePreviewLogic.decodeTextPreview(data: bytes)
            VStack(spacing: 0) {
                ScrollView {
                    MarkdownView(source: decoded.text)
                        .font(.orbitProse)
                        .foregroundStyle(Color.transcriptInk)
                        .textSelection(.enabled)
                        .padding(.vertical, 20)
                        .padding(.horizontal, 24)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if decoded.truncated {
                    FilePreviewTruncatedNote(totalBytes: decoded.totalBytes)
                }
            }
        case .text:
            let decoded = FilePreviewLogic.decodeTextPreview(data: bytes)
            VStack(spacing: 0) {
                MacCodeScrollView(
                    text: decoded.text,
                    fileName: file.name,
                    wrapLines: false,
                    colorize: FilePreviewLogic.shouldColorize(text: decoded.text)
                )
                if decoded.truncated {
                    FilePreviewTruncatedNote(totalBytes: decoded.totalBytes)
                }
            }
        case .image:
            if bytes.count > FilePreviewLogic.imagePreviewBytes {
                stateView {
                    Text(FilePreviewLogic.pdfTooLargeNote(totalBytes: bytes.count))
                        .font(.orbitSubtext)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
            } else if let image = NSImage(data: bytes) {
                ScrollView([.vertical, .horizontal]) {
                    Image(nsImage: image)
                        .resizable()
                        .scaledToFit()
                        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                        .padding(20)
                        .frame(maxWidth: max(0, bodyWidth - 2), alignment: .center)
                }
            } else {
                stateView {
                    Text(FilePreviewLogic.loadFailedMessage(name: file.name))
                        .font(.orbitSubtext)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
            }
        }
    }

    private func stateView<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading) {
            content()
            Spacer(minLength: 0)
        }
        .padding(.vertical, 24)
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    @MainActor
    private func load() async {
        if let preloadedData {
            data = preloadedData
            failed = false
            return
        }
        data = nil
        failed = false
        guard let store else {
            failed = true
            return
        }
        let fetched: Data?
        switch file.source {
        case .attachment(let id):
            if attempt == 0, let cached = store.cachedAttachmentData(for: id) {
                fetched = cached
            } else {
                fetched = await store.data(for: id)
            }
            if fetched == nil, store.expiry(id) != nil {
                onClose()
                return
            }
        case .artifact(let sessionID, let path):
            fetched = await store.artifactData(sessionID: sessionID, path: path)
        }
        guard !Task.isCancelled else { return }
        if let fetched {
            data = fetched
        } else {
            failed = true
        }
    }

    private func download(_ bytes: Data) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = FileHandoff.safeName(file.name)
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try DownloadMark.write(bytes, to: url)
        } catch {
            app?.showToast("Couldn't save file", detail: APIClient.failureReason(error), tone: .error)
        }
    }
}

/// Fallback dialog sheet when a previewable file is opened outside a desktop conversation panel
/// (e.g., Guest session or Task detail), matching web's `Dialog` fallback in `Transcript.tsx`.
struct FilePreviewDialogSheet: View {
    let file: FilePreviewRequest
    @Environment(\.dismiss) private var dismiss
    @State private var size = Self.sheetSize(over: NSApp.keyWindow ?? NSApp.mainWindow)

    private static func sheetSize(over window: NSWindow?) -> CGSize {
        let room = window?.contentLayoutRect.size ?? CGSize(width: 1200, height: 820)
        return CGSize(
            width: max(680, min(1100, room.width * 0.94)),
            height: max(520, min(860, room.height * 0.82))
        )
    }

    var body: some View {
        FilePreviewPanel(file: file, onClose: { dismiss() }, isDialog: true)
            .frame(width: size.width, height: size.height)
            // A file opens over this sheet: the transcript's own viewer is under it.
            .environment(\.openTextFilePreview, nil)
    }
}

private struct FilePreviewTruncatedNote: View {
    let totalBytes: Int

    var body: some View {
        VStack(spacing: 0) {
            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
            Text(FilePreviewLogic.truncatedNote(totalBytes: totalBytes))
                .font(.orbitLabel)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 10)
                .padding(.horizontal, 16)
                .background(OrbitTokens.Palette.bgSunken)
        }
    }
}

private struct FilePreviewBackButton: View {
    let label: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 3) {
                Image(systemName: "chevron.left")
                    .font(.orbitBadge.weight(.semibold))
                Text(label)
                    .font(.orbitMeta)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .foregroundStyle(hovering ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help("Back to \(label)")
        .accessibilityLabel("Back to \(label)")
    }
}

private struct FilePreviewHeaderIconButton: View {
    let systemImage: String
    let font: Font
    let label: String
    var disabled: Bool = false
    var active: Bool = false
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(font)
                .foregroundStyle(active ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                .opacity(disabled ? 0.4 : 1)
                .frame(width: 28, height: 28)
                .background(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                        .fill(active ? OrbitTokens.Palette.brandTint
                              : (hovering && !disabled ? OrbitTokens.Palette.bgHoverStrong : Color.clear))
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .onHover { hovering = $0 }
        .help(label)
        .accessibilityLabel(label)
    }
}

// MARK: - Code / text viewer (pinned line numbers + DiffSyntax highlighting + native Find bar)

/// Allows a SwiftUI toolbar button (such as `MonospaceOutputViewer`'s Find button) to trigger AppKit's find bar.
final class MacCodeTextActions {
    weak var textView: NSTextView?

    func openFind() {
        guard let textView else { return }
        let item = NSMenuItem()
        item.tag = NSTextFinder.Action.showFindInterface.rawValue
        textView.performTextFinderAction(item)
    }
}

/// AppKit code/text viewport with a pinned left line-number gutter, syntax highlighting via `DiffSyntax`,
/// 4-space tab stops, 13pt / 1.6 line height matching web `.file-preview-code`, and native ⌘F Find bar.
struct MacCodeScrollView: NSViewRepresentable {
    let text: String
    var fileName: String? = nil
    var wrapLines: Bool = false
    var colorize: Bool = false
    var font: NSFont = NSFont.monospacedSystemFont(ofSize: OrbitTextScale.points(13), weight: .regular)
    var actions: MacCodeTextActions? = nil

    final class Coordinator {
        var text: String?
        var fileName: String?
        var wrapLines: Bool?
        var colorize: Bool?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> MacCodeContainerNSView {
        let container = MacCodeContainerNSView(font: font)
        actions?.textView = container.textView
        return container
    }

    func updateNSView(_ container: MacCodeContainerNSView, context: Context) {
        actions?.textView = container.textView
        let contentChanged = context.coordinator.text != text
            || context.coordinator.fileName != fileName
            || context.coordinator.colorize != colorize
        if contentChanged {
            context.coordinator.text = text
            context.coordinator.fileName = fileName
            context.coordinator.colorize = colorize
            context.coordinator.wrapLines = wrapLines
            container.update(text: text, fileName: fileName, colorize: colorize, wrapLines: wrapLines)
            return
        }
        if context.coordinator.wrapLines != wrapLines {
            context.coordinator.wrapLines = wrapLines
            container.applyWrapping(wrapLines, force: true)
        }
    }
}

/// Hosts a pinned `MacLineNumberGutterNSView` beside an `NSScrollView` + TextKit 1 `NSTextView`.
/// Keeping the gutter outside the horizontal scroll view pins line numbers on the left (matching web
/// `.file-preview-lines { position: sticky; left: 0 }`) while eliminating horizontal leading-edge clipping.
final class MacCodeContainerNSView: NSView {
    let gutterView = MacLineNumberGutterNSView()
    let scrollView = NSScrollView()
    let textView: NSTextView

    private let textStorage = NSTextStorage()
    private let layoutManager = NSLayoutManager()
    private let textContainer = NSTextContainer(containerSize: NSSize(width: CGFloat.greatestFiniteMagnitude,
                                                                      height: CGFloat.greatestFiniteMagnitude))
    private var currentWrap = false
    private var lastAppliedWidth: CGFloat = 0
    private var boundsObserver: NSObjectProtocol?
    private let codeFont: NSFont
    private let lineHeight: CGFloat

    override var isFlipped: Bool { true }

    init(frame frameRect: NSRect = .zero, font: NSFont = NSFont.monospacedSystemFont(ofSize: 13, weight: .regular)) {
        self.codeFont = font
        self.lineHeight = max(18, (font.pointSize * 1.6).rounded(.toNearestOrEven))
        textStorage.addLayoutManager(layoutManager)
        layoutManager.allowsNonContiguousLayout = true
        textContainer.lineFragmentPadding = 0
        layoutManager.addTextContainer(textContainer)

        textView = NSTextView(frame: .zero, textContainer: textContainer)
        super.init(frame: frameRect)

        textView.isEditable = false
        textView.isSelectable = true
        textView.isRichText = true
        textView.drawsBackground = false
        textView.usesFindBar = true
        textView.isIncrementalSearchingEnabled = true
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = true
        textView.textContainerInset = NSSize(width: 0, height: 16)
        textView.minSize = .zero
        textView.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        textView.font = codeFont
        textView.textColor = Self.baseColor

        scrollView.documentView = textView
        scrollView.drawsBackground = false
        scrollView.hasVerticalScroller = true
        scrollView.hasHorizontalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.contentView.postsBoundsChangedNotifications = true

        gutterView.scrollView = scrollView
        gutterView.textView = textView
        gutterView.layoutManager = layoutManager
        gutterView.textContainer = textContainer
        gutterView.font = codeFont
        gutterView.lineHeight = lineHeight

        addSubview(gutterView)
        addSubview(scrollView)

        boundsObserver = NotificationCenter.default.addObserver(
            forName: NSView.boundsDidChangeNotification,
            object: scrollView.contentView,
            queue: .main
        ) { [weak self] _ in
            self?.gutterView.needsDisplay = true
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    deinit {
        if let boundsObserver { NotificationCenter.default.removeObserver(boundsObserver) }
    }

    func update(text: String, fileName: String?, colorize: Bool, wrapLines: Bool) {
        let index = MonospaceLineIndex(text: text)
        gutterView.lineIndex = index
        gutterView.isEmptyDocument = text.isEmpty

        let lang = colorize ? fileName.flatMap { DiffSyntax.language(forPath: $0) } : nil
        let attributed = Self.buildAttributedText(text, language: lang, font: codeFont, lineHeight: lineHeight)
        textStorage.setAttributedString(attributed)

        needsLayout = true
        layoutSubtreeIfNeeded()
        applyWrapping(wrapLines, force: true)

        scrollView.contentView.scroll(to: .zero)
        scrollView.reflectScrolledClipView(scrollView.contentView)
        gutterView.needsDisplay = true
    }

    func applyWrapping(_ wrap: Bool, force: Bool = false) {
        let gutterW = gutterView.preferredWidth()
        let scrollW = max(1, bounds.width - gutterW)
        let widthChanged = abs(lastAppliedWidth - scrollW) > 0.5
        guard force || wrap != currentWrap || widthChanged else { return }
        currentWrap = wrap
        lastAppliedWidth = scrollW

        let clipSize = scrollView.contentSize
        let contentW = max(1, clipSize.width > 1 ? clipSize.width : scrollW)
        let minHeight = max(clipSize.height, bounds.height)
        textView.isHorizontallyResizable = false
        textContainer.widthTracksTextView = false
        if wrap {
            scrollView.hasHorizontalScroller = false
            let wrapWidth = max(1, contentW - 24)
            textContainer.containerSize = NSSize(width: wrapWidth, height: CGFloat.greatestFiniteMagnitude)
            textView.minSize = NSSize(width: contentW, height: minHeight)
            textView.maxSize = NSSize(width: contentW, height: CGFloat.greatestFiniteMagnitude)
            textView.frame = NSRect(origin: .zero, size: NSSize(width: contentW, height: max(minHeight, textView.frame.height)))
            if scrollView.contentView.bounds.origin.x != 0 {
                scrollView.contentView.scroll(to: NSPoint(x: 0, y: scrollView.contentView.bounds.origin.y))
                scrollView.reflectScrolledClipView(scrollView.contentView)
            }
        } else {
            let charAdvance = ("M" as NSString).size(withAttributes: [.font: codeFont]).width
            // Keep 24pt+ trailing breathing room matching web `.file-preview-source { padding-right: 24px }`.
            let naturalWidth = ceil(CGFloat(gutterView.lineIndex.maxLineColumns) * charAdvance) + 48
            let containerWidth = min(max(contentW, naturalWidth), 32_000)
            scrollView.hasHorizontalScroller = containerWidth > contentW + 1
            textContainer.containerSize = NSSize(width: containerWidth, height: CGFloat.greatestFiniteMagnitude)
            textView.minSize = NSSize(width: containerWidth, height: minHeight)
            textView.maxSize = NSSize(width: containerWidth, height: CGFloat.greatestFiniteMagnitude)
            textView.frame = NSRect(origin: .zero, size: NSSize(width: containerWidth, height: max(minHeight, textView.frame.height)))
        }
        // Trigger TextKit vertical size adjustment for the visible viewport without forcing full-document layout.
        let visibleGlyphRange = layoutManager.glyphRange(forBoundingRect: scrollView.documentVisibleRect, in: textContainer)
        layoutManager.ensureLayout(forGlyphRange: visibleGlyphRange)
        let used = layoutManager.usedRect(for: textContainer)
        let exactUnwrappedH: CGFloat = wrap ? 0
            : ceil(CGFloat(max(1, gutterView.lineIndex.lineCount)) * lineHeight + textView.textContainerInset.height * 2)
        let fittedH = max(minHeight, ceil(used.height + textView.textContainerInset.height * 2), exactUnwrappedH)
        if abs(textView.frame.height - fittedH) > 1 {
            textView.frame.size.height = fittedH
        }
        gutterView.needsDisplay = true
    }

    override func layout() {
        super.layout()
        let gutterW = gutterView.preferredWidth()
        gutterView.frame = NSRect(x: 0, y: 0, width: gutterW, height: bounds.height)
        scrollView.frame = NSRect(x: gutterW, y: 0, width: max(0, bounds.width - gutterW), height: bounds.height)
        applyWrapping(currentWrap, force: false)
        gutterView.needsDisplay = true
    }

    // MARK: attributed syntax builder

    private static func dynamicColor(light: UInt32, dark: UInt32) -> NSColor {
        NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let hex = isDark ? dark : light
            return NSColor(
                srgbRed: CGFloat((hex >> 16) & 0xFF) / 255,
                green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: 1
            )
        }
    }

    private static let baseColor = dynamicColor(light: 0x1F2329, dark: 0xC9CED5)

    private static func tokenColor(_ token: DiffSyntax.Token) -> NSColor {
        switch token {
        case .keyword: return dynamicColor(light: 0xD73A49, dark: 0xFF7B72)
        case .literal: return dynamicColor(light: 0x005CC5, dark: 0xFF7B72)
        case .number: return dynamicColor(light: 0x005CC5, dark: 0x79C0FF)
        case .string: return dynamicColor(light: 0x032F62, dark: 0xA5D6FF)
        case .comment: return dynamicColor(light: 0x6A737D, dark: 0x8B949E)
        case .function: return dynamicColor(light: 0x6F42C1, dark: 0xD2A8FF)
        }
    }

    private static func makeParagraphStyle(font: NSFont, lineHeight: CGFloat) -> NSParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.minimumLineHeight = lineHeight
        style.maximumLineHeight = lineHeight
        let charW = (" " as NSString).size(withAttributes: [.font: font]).width
        style.tabStops = []
        style.defaultTabInterval = max(1, charW * 4)
        return style
    }

    private static func buildAttributedText(_ text: String, language: DiffSyntax.Language?,
                                            font: NSFont, lineHeight: CGFloat) -> NSAttributedString {
        let baseAttrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: baseColor,
            .paragraphStyle: makeParagraphStyle(font: font, lineHeight: lineHeight),
        ]
        guard let language, !text.isEmpty else {
            return NSAttributedString(string: text, attributes: baseAttrs)
        }
        let result = NSMutableAttributedString(string: text, attributes: baseAttrs)
        let ns = text as NSString
        var cursor = 0
        while cursor < ns.length {
            var lineStart = 0
            var lineEnd = 0
            var contentsEnd = 0
            ns.getLineStart(&lineStart, end: &lineEnd, contentsEnd: &contentsEnd,
                            for: NSRange(location: cursor, length: 0))
            if contentsEnd > lineStart {
                let line = ns.substring(with: NSRange(location: lineStart, length: contentsEnd - lineStart))
                var offset = lineStart
                for seg in DiffSyntax.segments(line, language) {
                    let segLen = (seg.text as NSString).length
                    if let token = seg.token, segLen > 0 {
                        result.addAttribute(.foregroundColor, value: tokenColor(token),
                                            range: NSRange(location: offset, length: segLen))
                    }
                    offset += segLen
                }
            }
            if lineEnd <= cursor { break }
            cursor = lineEnd
        }
        return result
    }
}

/// Pinned left line-number gutter matching web `.file-preview-lines` (`min-width: 48px; padding: 0 16px 0 12px;`).
final class MacLineNumberGutterNSView: NSView {
    weak var scrollView: NSScrollView?
    weak var textView: NSTextView?
    weak var layoutManager: NSLayoutManager?
    weak var textContainer: NSTextContainer?

    var lineIndex = MonospaceLineIndex(text: "") {
        didSet { needsDisplay = true }
    }
    var isEmptyDocument = true {
        didSet { needsDisplay = true }
    }
    var font: NSFont = NSFont.monospacedSystemFont(ofSize: 13, weight: .regular) {
        didSet { needsDisplay = true }
    }
    var lineHeight: CGFloat = 20.8 {
        didSet { needsDisplay = true }
    }

    private static let gutterTextColor = NSColor(name: nil) { appearance in
        let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        return isDark
            ? NSColor(srgbRed: 0x6E / 255, green: 0x73 / 255, blue: 0x7B / 255, alpha: 1)
            : NSColor(srgbRed: 0x8F / 255, green: 0x95 / 255, blue: 0x9E / 255, alpha: 1)
    }

    override var isFlipped: Bool { true }

    func preferredWidth() -> CGFloat {
        let digits = max(2, lineIndex.gutterDigits)
        let sample = String(repeating: "8", count: digits) as NSString
        let digitsW = ceil(sample.size(withAttributes: [.font: font]).width)
        return max(48, digitsW + 28) // 12pt leading + 16pt trailing matching web
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let scrollView, let textView, let layoutManager, let textContainer else { return }

        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: Self.gutterTextColor,
        ]
        let rightEdge = bounds.width - 16
        let insetTop = textView.textContainerInset.height
        let visibleRect = scrollView.documentVisibleRect

        if isEmptyDocument || lineIndex.isEmpty {
            let label = "1" as NSString
            let size = label.size(withAttributes: attrs)
            let y = insetTop - visibleRect.minY + (lineHeight - size.height) * 0.5
            label.draw(at: NSPoint(x: max(4, rightEdge - size.width), y: y), withAttributes: attrs)
            return
        }

        let textRect = NSRect(
            x: 0,
            y: max(0, visibleRect.minY - insetTop - 40),
            width: max(1, textContainer.containerSize.width),
            height: visibleRect.height + 80
        )
        let glyphRange = layoutManager.glyphRange(forBoundingRect: textRect, in: textContainer)
        var lastDrawnLine = -1

        layoutManager.enumerateLineFragments(forGlyphRange: glyphRange) { lineRect, _, _, fragGlyphRange, _ in
            let charRange = layoutManager.characterRange(forGlyphRange: fragGlyphRange, actualGlyphRange: nil)
            if charRange.location >= self.lineIndex.utf16Length { return }
            let lineNum = self.lineIndex.lineNumber(forUTF16Offset: charRange.location)
            guard lineNum > 0, lineNum != lastDrawnLine else { return }
            lastDrawnLine = lineNum

            let label = "\(lineNum)" as NSString
            let size = label.size(withAttributes: attrs)
            let y = lineRect.minY + insetTop - visibleRect.minY + (lineRect.height - size.height) * 0.5
            let x = max(4, rightEdge - size.width)
            label.draw(at: NSPoint(x: x, y: y), withAttributes: attrs)
        }
    }
}

// MARK: - HTML viewer (sandboxed non-persistent WKWebView + Fit / 100% zoom)

private struct MacHtmlFileView: NSViewRepresentable {
    let html: String
    let zoom: FilePreviewZoom
    let panelWidth: CGFloat

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var loadedHTML: String?
        private var initialLoadAllowed = false

        func load(_ html: String, into webView: MacHtmlPreviewWebView) {
            loadedHTML = html
            initialLoadAllowed = true
            webView.loadHTMLString(html, baseURL: nil)
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if initialLoadAllowed {
                initialLoadAllowed = false
                decisionHandler(.allow)
                return
            }
            // Allow same-document anchor jumps (`about:blank#...`) and inert inline subframes; cancel external navigation.
            if let url = navigationAction.request.url,
               url.scheme?.lowercased() == "about",
               (url.fragment != nil || navigationAction.targetFrame?.isMainFrame == false) {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            (webView as? MacHtmlPreviewWebView)?.applyZoom()
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            guard let html = loadedHTML, let preview = webView as? MacHtmlPreviewWebView else { return }
            load(html, into: preview)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            nil
        }

        func webView(_ webView: WKWebView,
                     runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping () -> Void) {
            completionHandler()
        }

        func webView(_ webView: WKWebView,
                     runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping (Bool) -> Void) {
            completionHandler(false)
        }

        func webView(_ webView: WKWebView,
                     runJavaScriptTextInputPanelWithPrompt prompt: String,
                     defaultText: String?,
                     initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping (String?) -> Void) {
            completionHandler(nil)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> MacHtmlPreviewWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let webView = MacHtmlPreviewWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.underPageBackgroundColor = .white
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsMagnification = false
        webView.zoomMode = zoom
        webView.fallbackPanelWidth = panelWidth
        context.coordinator.load(html, into: webView)
        return webView
    }

    func updateNSView(_ webView: MacHtmlPreviewWebView, context: Context) {
        webView.zoomMode = zoom
        webView.fallbackPanelWidth = panelWidth
        if context.coordinator.loadedHTML != html {
            context.coordinator.load(html, into: webView)
        }
    }
}

/// `WKWebView` subclass that keeps `pageZoom` synced with its bounds width in `Fit` mode
/// (`width / 1440`) on layout, resize, and load completion.
private final class MacHtmlPreviewWebView: WKWebView {
    var zoomMode: FilePreviewZoom = .fit {
        didSet {
            guard oldValue != zoomMode else { return }
            applyZoom()
        }
    }

    var fallbackPanelWidth: CGFloat = 0 {
        didSet {
            guard abs(oldValue - fallbackPanelWidth) > 0.5 else { return }
            applyZoom()
        }
    }

    override func layout() {
        super.layout()
        applyZoom()
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        applyZoom()
    }

    func applyZoom() {
        let width = bounds.width > 0 ? bounds.width : fallbackPanelWidth
        let scale = FilePreviewLogic.htmlFitScale(panelWidth: Double(width), zoom: zoomMode)
        if abs(pageZoom - scale) > 0.0005 {
            pageZoom = scale
        }
    }
}

// MARK: - PDF viewer (PDFKit)

private struct MacPdfFileView: View {
    let data: Data
    let fileName: String

    var body: some View {
        if let document = PDFDocument(data: data) {
            MacPdfKitRepresentable(document: document)
        } else {
            VStack(alignment: .leading) {
                Text(FilePreviewLogic.loadFailedMessage(name: fileName))
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                Spacer(minLength: 0)
            }
            .padding(.vertical, 24)
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}

struct MacPdfKitRepresentable: NSViewRepresentable {
    let document: PDFDocument

    func makeNSView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displaysPageBreaks = true
        view.backgroundColor = NSColor(OrbitTokens.Palette.bgRaised)
        view.document = document
        return view
    }

    func updateNSView(_ view: PDFView, context: Context) {
        if view.document !== document {
            view.document = document
        }
    }
}
#endif
