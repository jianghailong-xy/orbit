import SwiftUI
import ImageIO
import Observation
import UniformTypeIdentifiers
import OrbitKit
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

// Cross-platform shims so the shared SwiftUI layer compiles for both the macOS shell (this SPM
// package) and the iOS shell (the src/ios Xcode target, which references these same files). Only
// the handful of AppKit/UIKit touch-points differ — images, the pasteboard, a dynamic colour, and
// one macOS-only menu style — so they live here behind a single alias/helper instead of being
// scattered as `#if os(...)` islands across every view.

#if os(macOS)
/// The platform bitmap image type: `NSImage` on macOS, `UIImage` on iOS. Both expose `init?(data:)`.
typealias PlatformImage = NSImage
#elseif os(iOS)
typealias PlatformImage = UIImage
#endif

extension Image {
    /// `Image(nsImage:)` / `Image(uiImage:)` behind one name.
    init(platformImage: PlatformImage) {
        #if os(macOS)
        self.init(nsImage: platformImage)
        #elseif os(iOS)
        self.init(uiImage: platformImage)
        #endif
    }
}

/// A picked or pasted image as it goes up, named `name` plus its extension. A PNG, JPEG, WebP or GIF
/// under the inline-image cap goes as it is; anything else (a HEIC camera photo, or one past the cap)
/// is redrawn upright as a JPEG no wider than `maxPixels` on its long edge. Re-encoding a camera
/// photo as a full-size PNG, as the pickers used to, made a 12–48 MP shot tens of MB, which the
/// server refused. nil when the bytes are no image.
func orbitPhotoUpload(_ data: Data, name: String = "photo",
                      maxPixels: Int = 2048) -> (data: Data, mimeType: String, filename: String)? {
    if let ext = AttachmentLink.fileExtension(sniffing: data), ext != "pdf",
       let mime = UTType(filenameExtension: ext)?.preferredMIMEType,
       Attachments.rejectReason(mimeType: mime, byteCount: data.count) == nil {
        return (data, mime, "\(name).\(ext)")
    }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                    kCGImageSourceCreateThumbnailWithTransform: true,
                                    kCGImageSourceThumbnailMaxPixelSize: maxPixels]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    let out = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(destination, image,
                               [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return (out as Data, "image/jpeg", "\(name).jpg")
}

#if os(macOS)
extension NSPasteboard {
    /// The files a ⌘V carries (copied in Finder, WeChat…), which a text field would paste as their
    /// paths. Empty when there are none, or when one is a folder, which can't be uploaded.
    func orbitPastedFiles() -> [URL] {
        let urls = readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        let hasFolder = urls.contains { (try? $0.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true }
        return hasFolder ? [] : urls
    }
}
#endif

extension PlatformImage {
    /// Re-encode to PNG. The clipboard/screenshot bytes commonly arrive as TIFF or JPEG, neither of
    /// which the server accepts as an inline image; PNG is in `Attachments.allowedImageTypes`.
    func orbitPNGData() -> Data? {
        #if os(macOS)
        guard let tiff = tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) else { return nil }
        return rep.representation(using: .png, properties: [:])
        #elseif os(iOS)
        return pngData()
        #endif
    }

    /// A profile photo as it is sent: the square `crop` of this image in its own points (the crop
    /// screen's, `AvatarCrop.cropRect`) — its middle square without one — scaled down to at most `side`
    /// pixels, as a JPEG on white. The server keeps what it is given, so the size is decided here.
    func orbitAvatarJPEG(crop: CGRect? = nil, side: Int = 512) -> Data? {
        #if os(macOS)
        guard let source = cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let pixelsPerPoint = size.width > 0 ? CGFloat(source.width) / size.width : 1
        #elseif os(iOS)
        // Redrawn first, so a camera photo's orientation is in its pixels rather than its metadata.
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        let upright = UIGraphicsImageRenderer(size: size, format: format).image { _ in draw(at: .zero) }
        guard let source = upright.cgImage else { return nil }
        let pixelsPerPoint = scale
        #endif
        let bounds = CGRect(x: 0, y: 0, width: source.width, height: source.height)
        let edge = min(source.width, source.height)
        let square = crop.map {
            CGRect(x: $0.minX * pixelsPerPoint, y: $0.minY * pixelsPerPoint,
                   width: $0.width * pixelsPerPoint, height: $0.height * pixelsPerPoint).integral.intersection(bounds)
        } ?? CGRect(x: (source.width - edge) / 2, y: (source.height - edge) / 2, width: edge, height: edge)
        guard !square.isEmpty, let cut = source.cropping(to: square) else { return nil }
        let out = min(Int(min(square.width, square.height)), side)
        guard out > 0, let context = CGContext(data: nil, width: out, height: out, bitsPerComponent: 8, bytesPerRow: 0,
                                               space: CGColorSpaceCreateDeviceRGB(),
                                               bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        let frame = CGRect(x: 0, y: 0, width: out, height: out)
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(frame)
        context.interpolationQuality = .high
        context.draw(cut, in: frame)
        guard let scaled = context.makeImage() else { return nil }
        #if os(macOS)
        return NSBitmapImageRep(cgImage: scaled).representation(using: .jpeg, properties: [.compressionFactor: 0.85])
        #elseif os(iOS)
        return UIImage(cgImage: scaled).jpegData(compressionQuality: 0.85)
        #endif
    }
}

/// Copy plain text to the system pasteboard — `NSPasteboard` on macOS, `UIPasteboard` on iOS.
enum PlatformPasteboard {
    static func copyString(_ s: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
        #elseif os(iOS)
        UIPasteboard.general.string = s
        #endif
    }
}

#if os(iOS)
/// Whether the clipboard holds an image, for the composers' "Paste image" menu item. Asking
/// `UIPasteboard.hasImages` is a synchronous XPC round-trip to the pasteboard daemon; asked from a
/// view body it ran on the main thread at every layout, and once that reply stalled during a
/// background snapshot the watchdog killed the app (0x8BADF00D). So it is asked off the main thread
/// when the app becomes active or the clipboard changes, and views read the cached answer.
@Observable
final class ClipboardImages {
    static let shared = ClipboardImages()
    private(set) var hasImages = false

    private init() {
        for name in [UIApplication.didBecomeActiveNotification, UIPasteboard.changedNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                self?.refresh()
            }
        }
        refresh()
    }

    private func refresh() {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let has = UIPasteboard.general.hasImages
            DispatchQueue.main.async { if self?.hasImages != has { self?.hasImages = has } }
        }
    }
}
#endif

/// Fire a one-shot success haptic on iOS (e.g. to confirm a copy, where there's no hover/tooltip to
/// lean on); a no-op on macOS, which has no haptic engine on the app surface.
enum PlatformHaptics {
    static func success() {
        #if os(iOS)
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        #endif
    }

    /// A light tap for a press that commits to something (an approval decision, picking an answer).
    /// Deliberately not the `.success` notification haptic: a decision is neither a success nor a
    /// failure, and an approval card is *removed the instant it's tapped* — so without this the only
    /// signal a phone gives back for "you just allowed a command to run" is the card disappearing,
    /// which looks the same whether you meant it or fumbled it.
    static func tap() {
        #if os(iOS)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        #endif
    }
}

extension Color {
    /// A colour that resolves to `light` or `dark` per the active appearance. SwiftUI has no
    /// built-in light/dark `Color`, so this bridges through the platform colour's dynamic provider.
    init(light: Color, dark: Color) {
        #if os(macOS)
        // Convert SwiftUI Colors once at init time and switch on `appearance.name` directly; calling
        // `NSColor(dark)` / `bestMatch(from: [.aqua, .darkAqua])` inside the provider ran hundreds of
        // times per render pass and dominated dynamic color resolution on macOS.
        let lightColor = NSColor(light)
        let darkColor = NSColor(dark)
        self.init(nsColor: NSColor(name: nil) { appearance in
            switch appearance.name {
            case .darkAqua, .vibrantDark, .accessibilityHighContrastDarkAqua, .accessibilityHighContrastVibrantDark:
                return darkColor
            default:
                return lightColor
            }
        })
        #elseif os(iOS)
        let lightColor = UIColor(light)
        let darkColor = UIColor(dark)
        self.init(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark ? darkColor : lightColor
        })
        #endif
    }

    /// The editor/text-field surface: macOS's `.textBackgroundColor`, and on iOS a tone that is
    /// deliberately NOT `.systemBackground`.
    ///
    /// macOS paints `orbitSurface` behind the panes — white in light mode, as the web's content is —
    /// so there the field is set off by its hairline and shadow, as the web composer is. iOS does not — `orbitPaneBackground()` is a no-op there — so the
    /// backdrop behind the composer IS `.systemBackground`, and a field filled with it is the exact
    /// colour of what it sits on. That was survivable only while a `.bar` band was painted behind the
    /// composer; with the band gone (web parity — `.workspace-composer` has no background) the field
    /// would be left to a hairline plus a drop shadow that is black-on-black in dark mode, i.e. the
    /// most important control on the screen reading fainter than the status cards above it.
    ///
    /// So iOS gets its own two-step: light recedes a hair off pure white — it cannot rise *above* the
    /// white backdrop, but it stays brighter than the 4%-grey tray/git cards, keeping the ramp
    /// backdrop > field > cards; dark lifts to a raised grey, the same trick `floatingDiscSurface`
    /// uses for the scroll puck, where a shadow can do nothing.
    static var editorSurface: Color {
        #if os(macOS)
        Color(nsColor: .textBackgroundColor)
        #else
        Color(light: Color(red: 0.980, green: 0.980, blue: 0.980),
              dark:  Color(red: 0.17,  green: 0.17,  blue: 0.18))
        #endif
    }

    /// The unified content backdrop for the middle + detail panes: white (light) / soft near-black
    /// (dark) — the web's `--bg-base` (#ffffff / #202023) — deliberately *not* the flat system
    /// `windowBackgroundColor` (a colder grey). The sidebar keeps its native translucency, so this
    /// solid tone behind the content lets the frosted sidebar read by contrast. Light used to be a
    /// warm off-white (#F6F6F4); between the white window toolbar, the session's white status bar
    /// and the white composer it read as a grey band that had not been painted over.
    static let orbitSurface = Color(
        light: .white,
        dark:  Color(red: 0.12, green: 0.12, blue: 0.13)
    )

    /// The transcript's floating scroll-to-latest puck. Light: plain white, lifted off the white
    /// transcript by its shadow alone. Dark: deliberately *not* the transcript's own near-black — an
    /// opaque black disc on a black backdrop, edged by a black shadow, is invisible — but a raised grey
    /// that reads as a disc unaided. Lighter than both dark backdrops it sits on (iOS's black system
    /// background and macOS's `orbitSurface`).
    static let floatingDiscSurface = Color(
        light: .white,
        dark:  Color(red: 0.18, green: 0.18, blue: 0.19)
    )
}

extension View {
    /// The composer's borderless menu chrome. macOS has `BorderlessButtonMenuStyle`; iOS has no
    /// equivalent, so there it falls back to the default menu style (a plain tappable label).
    @ViewBuilder func borderlessMenuStyle() -> some View {
        #if os(macOS)
        self.menuStyle(.borderlessButton)
        #else
        self
        #endif
    }

    /// macOS: paint the unified soft `orbitSurface` behind a content/detail pane, so the panes read
    /// as one calm surface and the translucent sidebar stands out by contrast. No-op on iOS/iPadOS,
    /// which keep their own native pane backgrounds — this unification is macOS-only.
    @ViewBuilder func orbitPaneBackground() -> some View {
        #if os(macOS)
        self.background(Color.orbitSurface)
        #else
        self
        #endif
    }

    /// macOS: hide a `List`/`Form`'s own scroll background so the `orbitPaneBackground` behind it
    /// shows through, unifying the pane surface. No-op on iOS/iPadOS.
    @ViewBuilder func orbitRevealSurface() -> some View {
        #if os(macOS)
        self.scrollContentBackground(.hidden)
        #else
        self
        #endif
    }

    /// macOS: a list whose rows draw the web's selection themselves (`orbitListRow`), so the table's grey/accent
    /// highlight is turned off underneath them. No-op on iOS.
    @ViewBuilder func orbitListSelectionByRows() -> some View {
        #if os(macOS)
        self.background(TableHighlightRemover())
        #else
        self
        #endif
    }

    /// macOS: a list row as the web draws one (board docs/mocks/macos-web-alignment, Shared foundation: List rows):
    /// the 14pt title, at least `minHeight` tall, filled with `--brand-tint` when selected (`--brand-tint-hover`
    /// when selected and hovered) and `--bg-hover` under the pointer, on a 6pt radius inset from the list's edges.
    /// No-op on iOS, whose rows keep the system's look.
    @ViewBuilder func orbitListRow(selected: Bool, minHeight: CGFloat = 0) -> some View {
        #if os(macOS)
        self.modifier(OrbitListRowHoverModifier(selected: selected, minHeight: minHeight))
        #else
        self
        #endif
    }

    /// macOS: same web row background as `orbitListRow(selected:minHeight:)`, driven by a caller that already
    /// tracks hover for its own hover-revealed controls (avoiding a second `.onHover` on the same row).
    @ViewBuilder func orbitListRow(selected: Bool, hovered: Bool, minHeight: CGFloat = 0) -> some View {
        #if os(macOS)
        self.modifier(OrbitListRowBackgroundModifier(selected: selected, hovered: hovered, minHeight: minHeight))
        #else
        self
        #endif
    }

    /// macOS: draws the web list row's selection/hover background pill (`--brand-tint`, `--brand-tint-hover`,
    /// `--bg-hover`) directly behind the row content instead of via `.listRowBackground(...)`, so
    /// selection and hover updates stay isolated inside `MacSessionRowHighlight` and repaint reliably.
    @ViewBuilder func orbitListRowContentBackground(selected: Bool, hovered: Bool, minHeight: CGFloat = 0) -> some View {
        #if os(macOS)
        self.font(.orbitListTitle)
            .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .fill(OrbitListRowBackgroundModifier.fill(selected: selected, hovered: hovered))
            )
            .contentShape(Rectangle())
        #else
        self
        #endif
    }

    /// macOS: the web's window (Shared foundation: Title bar and toolbar, Window frame): no window title, a toolbar
    /// with no band of its own, and the canvas grey behind everything. The traffic lights and the sidebar toggle stay.
    /// When `onFullScreenChange` is supplied, reports whether the hosting `NSWindow` is in native fullscreen so the
    /// sidebar header can collapse its traffic-light band cleanly. `onFullScreenTransition` is told, synchronously,
    /// when the window starts (`true`) and finishes (`false`) entering or leaving fullscreen. No-op on iOS.
    @ViewBuilder func orbitWebWindowChrome(onFullScreenChange: ((Bool) -> Void)? = nil,
                                           onFullScreenTransition: ((Bool) -> Void)? = nil) -> some View {
        #if os(macOS)
        self.modifier(WebWindowChromeModifier(onFullScreenChange: onFullScreenChange,
                                              onFullScreenTransition: onFullScreenTransition))
        #else
        self
        #endif
    }

    /// macOS: keeps the detail column free of a system toolbar backdrop or top scroll-edge pocket so the inset panel
    /// extends cleanly up to 8pt below the window's top on both macOS 15 and macOS 26+. No-op on iOS.
    @ViewBuilder func orbitDetailTopChrome() -> some View {
        #if os(macOS)
        self.modifier(WindowToolbarHidden())
            .modifier(DetailTopScrollEdgeHidden())
        #else
        self
        #endif
    }

    /// macOS: handles `⌘↑` / `⌘↓` in the hosting window to step between workspaces in sidebar order,
    /// yielding to editable text fields while the caret can still move in that direction. No-op on iOS.
    @ViewBuilder func onMacWorkspaceArrowStep(
        isEnabled: @escaping () -> Bool,
        onStep: @escaping (StepDirection) -> Bool
    ) -> some View {
        #if os(macOS)
        self.background(MacArrowKeyHook(mode: .workspace, isEnabled: isEnabled, onStep: onStep))
        #else
        self
        #endif
    }

    /// macOS: handles bare `↑` / `↓` in the hosting window to step through the mounted session list,
    /// yielding to editable text fields, native arrow controls, and other tables. No-op on iOS.
    @ViewBuilder func onMacSessionListArrowStep(
        isEnabled: @escaping () -> Bool,
        onStep: @escaping (StepDirection) -> Bool
    ) -> some View {
        #if os(macOS)
        self.background(MacArrowKeyHook(mode: .sessionList, isEnabled: isEnabled, onStep: onStep))
        #else
        self
        #endif
    }

    #if os(macOS)
    /// macOS: handles bare `Esc` in the hosting window, yielding to attached sheets, modal windows,
    /// visible interactive child panels (such as `OrbitMenu` or popovers), menu tracking loops,
    /// and active IME compositions.
    func onMacEscape(
        isEnabled: @escaping () -> Bool,
        onEscape: @escaping (NSWindow) -> Bool
    ) -> some View {
        self.background(MacEscapeKeyHook(isEnabled: isEnabled, onEscape: onEscape))
    }

    /// macOS: handles bare `↑` / `↓` in a focused composer field for shell-style history recall,
    /// yielding when suppressed (e.g. slash menu open), during IME composition, with active text
    /// selection, or when an overlay panel / menu owns arrows.
    func onMacComposerHistoryArrow(
        isFocused: @escaping () -> Bool,
        isSuppressed: @escaping () -> Bool,
        onStep: @escaping (StepDirection, EditableTextCaret) -> ComposerHistoryNavigator.StepResult?
    ) -> some View {
        self.background(MacComposerHistoryKeyHook(
            isFocused: isFocused,
            isSuppressed: isSuppressed,
            onStep: onStep
        ))
    }

    /// macOS: remembers and restores the backing `NSScrollView`'s scroll offset across view
    /// unmounts (such as opening Settings and returning via Esc or "Back to Orbit").
    func rememberMacScrollPosition(
        key: String,
        selectionToken: String? = nil
    ) -> some View {
        self.background(MacScrollPositionHook(key: key, selectionToken: selectionToken))
    }
    #endif

    /// Pin a `Menu`'s label to a neutral tint on iOS. Because `borderlessMenuStyle()` is a no-op there
    /// (iOS has no borderless menu style), the fallback tints the whole label with the accent color
    /// like a button — which turned the composer's footer pickers and the `+` into a patchwork of
    /// accent-blue controls jammed beside the neutral agent-name / usage metadata, and silently
    /// diverged from macOS (where `.borderlessButton` honors the label's own `.foregroundStyle`). A
    /// label-level `.foregroundStyle` can't override the menu's tint on iOS, so set the tint itself.
    /// Keeping these neutral reserves the accent for the one primary action (send) and the usage bar.
    @ViewBuilder func neutralMenuTint(_ tint: Color = .primary) -> some View {
        #if os(iOS)
        self.tint(tint)
        #else
        self
        #endif
    }

    /// Shared chrome for the composer toolbar's two pickers (permission mode / the model control). Factored
    /// out so the iOS-only rendering fix lives in one place: on iOS the `Menu` deliberately OMITS
    /// `.fixedSize()`. `.fixedSize()` on a `Menu` whose label is content-sized triggers a SwiftUI bug
    /// — after the menu is opened and dismissed the control collapses to zero width (its label stops
    /// repainting), leaving a blank gap where the picker was until some unrelated later re-render
    /// repaints it (the reported "the picker vanishes for a few seconds after I open it"). The `+`
    /// menu is immune because its label carries an explicit 32×32 frame, so it never measures zero;
    /// these labels are content-sized, so `.fixedSize()` pins them to a momentarily-zero measurement.
    /// Without it the `Menu` is content-sized normally; a layout priority keeps the labels from
    /// yielding to the toolbar's spacer (and the mode outranks the model control, whose name is what
    /// truncates when a phone runs out of room). macOS keeps
    /// `.fixedSize()` — its `.borderlessButton` style relies on it and the bug doesn't occur there.
    @ViewBuilder func footerMenuChrome() -> some View {
        #if os(iOS)
        self.borderlessMenuStyle().menuIndicator(.hidden).neutralMenuTint().layoutPriority(1)
        #else
        // A plain menu (`macPlainMenu`): the label in its own greys, as the web's footer draws them, where a
        // borderless one tinted the permission mode blue (board docs/mocks/macos-web-alignment, session row Composer).
        // Allow horizontal truncation (`truncates: true`) with layoutPriority(1) so a long model name yields
        // when the conversation narrows instead of pushing the pane wider than the window (`modeMenu` keeps
        // layoutPriority(2) so it never truncates before the model chip).
        self.macPlainMenu(truncates: true).layoutPriority(1)
        #endif
    }

    /// iOS: install the "tap outside a text field lowers the keyboard" convention the transcript was
    /// missing. A SwiftUI `simultaneousGesture` on the `List` is unreliable — the collection view's
    /// own recognizers swallow taps that land on a row, so tapping a message never fired one. A
    /// `UITapGestureRecognizer` on the host window is reliable where the SwiftUI gesture isn't. Attach
    /// once at the app root; no-op on macOS (no software keyboard). See `KeyboardDismissInstaller`.
    @ViewBuilder func dismissesKeyboardOnBackgroundTap() -> some View {
        #if os(iOS)
        self.background(KeyboardDismissInstaller())
        #else
        self
        #endif
    }

    /// iOS: taps inside this view's bounds do not trigger the window-level background-tap keyboard
    /// dismiss (`KeyboardDismissInstaller`). Attach to composer toolbar controls that present an
    /// anchored menu or popover (`addMenu`, `modeMenu`, `modelMenu`) so touch-up does not lower the
    /// keyboard out from under the presentation and leave it stranded at pre-collapse coordinates.
    /// No-op on macOS.
    @ViewBuilder func keepsKeyboardOpen() -> some View {
        #if os(iOS)
        self.background(KeyboardKeepOpenInstaller())
        #else
        self
        #endif
    }

    /// A link-style button — borderless blue text. macOS has `.link`; iOS has no `LinkButtonStyle`,
    /// so it approximates with a plain button tinted to the accent colour.
    @ViewBuilder func linkButtonStyle() -> some View {
        #if os(macOS)
        self.buttonStyle(.link)
        #else
        self.buttonStyle(.plain).foregroundStyle(Color.accentColor)
        #endif
    }

    /// Drop the hairline macOS draws under the title bar / toolbar once content scrolls beneath it,
    /// so the top chrome reads as a single seamless bar floating over the content (ChatGPT-style)
    /// instead of a boxed row with a hard rule under it. It's a window property, so setting it once
    /// at the root covers every section's toolbar. No-op on iOS (no window titlebar there).
    @ViewBuilder func hidesTitlebarSeparator() -> some View {
        #if os(macOS)
        self.background(TitlebarSeparatorRemover())
        #else
        self
        #endif
    }
}

#if os(macOS)
/// Reaches the hosting `NSWindow` to clear its title-bar separator. `viewDidMoveToWindow` is the
/// reliable hook — the window isn't attached yet inside `makeNSView`.
private struct TitlebarSeparatorRemover: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView { HookView() }
    func updateNSView(_ nsView: NSView, context: Context) {}

    private final class HookView: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            window?.titlebarSeparatorStyle = .none
        }
    }
}

/// Keeps the unified window toolbar owned exclusively by SwiftUI's `AppKitWindowController` so views with
/// `.toolbar` items never crash KVO teardown (`removeObserver:forKeyPath:context:` in `updateToolbarIfNeeded`).
/// In windowed mode a flexible spacer keeps the unified toolbar alive (52pt titlebar) so repositioned traffic
/// lights at `center_y = 30pt` are never clipped; in native fullscreen the spacer is omitted so SwiftUI detaches
/// the empty toolbar cleanly and macOS does not pin an opaque white `NSToolbarFullScreenWindow` strip.
private struct WebWindowChromeModifier: ViewModifier {
    var onFullScreenChange: ((Bool) -> Void)?
    var onFullScreenTransition: ((Bool) -> Void)?
    @State private var suppressUnifiedToolbar = false

    func body(content: Content) -> some View {
        content
            .background(
                WebWindowChrome(
                    onFullScreenChange: onFullScreenChange,
                    onFullScreenTransition: onFullScreenTransition,
                    onToolbarSuppressionChange: { suppress in
                        if suppressUnifiedToolbar != suppress {
                            suppressUnifiedToolbar = suppress
                        }
                    }
                )
            )
            .toolbar {
                if !suppressUnifiedToolbar {
                    if #available(macOS 26.0, *) {
                        ToolbarSpacer(.flexible)
                    } else {
                        ToolbarItem(placement: .automatic) {
                            Spacer()
                        }
                    }
                }
            }
            .modifier(WindowToolbarHidden())
            .modifier(WindowContainerCanvas())
            .modifier(WindowTitleRemoved())
    }
}

/// Reaches the hosting `NSWindow` to draw it as the web's: the title hidden (each page heads itself), the title
/// bar see-through, and the window's own fill the canvas the sidebar and the panel sit on. Also observes native
/// fullscreen transitions so the sidebar header can adapt when macOS hides or restores the traffic lights.
private struct WebWindowChrome: NSViewRepresentable {
    var onFullScreenChange: ((Bool) -> Void)?
    var onFullScreenTransition: ((Bool) -> Void)?
    var onToolbarSuppressionChange: ((Bool) -> Void)?

    func makeNSView(context: Context) -> NSView {
        let view = HookView()
        view.onFullScreenChange = onFullScreenChange
        view.onFullScreenTransition = onFullScreenTransition
        view.onToolbarSuppressionChange = onToolbarSuppressionChange
        return view
    }
    // SwiftUI sets the window's title again as pages change; hide it again with them.
    func updateNSView(_ nsView: NSView, context: Context) {
        guard let hook = nsView as? HookView else { return }
        hook.onFullScreenChange = onFullScreenChange
        hook.onFullScreenTransition = onFullScreenTransition
        hook.onToolbarSuppressionChange = onToolbarSuppressionChange
        hook.apply()
    }

    /// Holds NotificationCenter tokens off `@MainActor` so deallocation always unregisters cleanly.
    private final class ObserverBag {
        var tokens: [NSObjectProtocol] = []
        func replace(with next: [NSObjectProtocol]) {
            clear()
            tokens = next
        }
        func clear() {
            let nc = NotificationCenter.default
            for token in tokens { nc.removeObserver(token) }
            tokens.removeAll()
        }
        deinit { clear() }
    }

    private final class HookView: NSView {
        /// Matches `MacChromeLayout`: centres the three traffic lights on x = 20, 40, 60pt and
        /// center_y = 30pt (the exact centerline of the 8pt-inset card's 44pt header band) so they
        /// sit cleanly inside the flat interior of the 12pt-rounded card in both expanded and collapsed states.
        private static let trafficLightCenterX: CGFloat = 20
        private static let trafficLightSpacing: CGFloat = 20
        private static let trafficLightCenterYFromTop: CGFloat = 30

        var onFullScreenChange: ((Bool) -> Void)?
        var onFullScreenTransition: ((Bool) -> Void)?
        var onToolbarSuppressionChange: ((Bool) -> Void)?
        private weak var configuredWindow: NSWindow?
        /// Identity of `configuredWindow`, kept without a reference so a window whose weak reference has already
        /// been zeroed (it is deallocating) can still be recognised while `self.window` returns it.
        private var configuredWindowID: ObjectIdentifier?
        private weak var cachedSplit: NSSplitView?
        private weak var observedTitlebarView: NSView?
        private weak var observedCloseButton: NSButton?
        private let windowObservers = ObserverBag()
        private let titlebarObservers = ObserverBag()
        private var lastReportedFullScreen: Bool?
        private var lastReportedToolbarSuppression: Bool?
        private var enteringFullScreen = false
        /// The toolbar hidden for fullscreen, so leaving fullscreen shows that one again and no other.
        private weak var hiddenToolbar: NSToolbar?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            apply()
            // The split view and titlebar subviews are put in the window in the same pass; reach them once they are.
            DispatchQueue.main.async { [weak self] in self?.apply() }
        }

        /// Asked for by `positionTrafficLights` when a move did not take; runs before the frame is drawn.
        override func layout() {
            super.layout()
            if let window, window === configuredWindow { positionTrafficLights(in: window) }
        }

        func apply() {
            guard let window else {
                windowObservers.clear()
                titlebarObservers.clear()
                configuredWindowID = nil
                observedTitlebarView = nil
                lastReportedToolbarSuppression = nil
                enteringFullScreen = false
                return
            }
            // `-[NSWindow dealloc]` detaches its views, and the first-responder change it posts can make SwiftUI
            // call `updateNSView` while `self.window` still returns the dying window. Its weak reference is already
            // zeroed, and storing it again (`configuredWindow = window`) aborts in `weak_register_no_lock`.
            if configuredWindow == nil, configuredWindowID == ObjectIdentifier(window) { return }
            if !window.styleMask.contains(.fullSizeContentView) { window.styleMask.insert(.fullSizeContentView) }
            if window.titleVisibility != .hidden { window.titleVisibility = .hidden }
            if !window.titlebarAppearsTransparent { window.titlebarAppearsTransparent = true }
            if window.titlebarSeparatorStyle != .none { window.titlebarSeparatorStyle = .none }
            if configuredWindow !== window {
                configuredWindow = window
                configuredWindowID = ObjectIdentifier(window)
                cachedSplit = nil
                observedTitlebarView = nil
                lastReportedToolbarSuppression = nil
                enteringFullScreen = false
                window.backgroundColor = NSColor(OrbitTokens.Palette.canvas)
                installWindowObservers(for: window)
                reportFullScreen(window.styleMask.contains(.fullScreen))
            }
            let fullScreen = window.styleMask.contains(.fullScreen) || enteringFullScreen
            configureWindowToolbarChrome(for: window, fullScreen: fullScreen)
            if cachedSplit == nil, let content = window.contentView {
                cachedSplit = Self.firstSplitView(in: content)
            }
            if let split = cachedSplit {
                SplitDividerHiding.apply(to: split)
            }
            positionTrafficLights(in: window)
        }

        /// Configures the unified toolbar chrome without ever assigning `window.toolbar`:
        /// SwiftUI's `AppKitWindowController` owns `window.toolbar` (and KVO-observes it), so setting
        /// `window.toolbar` directly triggers an uncaught `removeObserver` exception in
        /// `updateToolbarIfNeeded` whenever any view updates `.toolbar`. Instead, `WebWindowChromeModifier`
        /// adds or omits the flexible toolbar spacer through SwiftUI based on `onToolbarSuppressionChange`.
        private func configureWindowToolbarChrome(for window: NSWindow, fullScreen: Bool, synchronousReport: Bool = false) {
            if !fullScreen {
                if window.toolbarStyle != .unified { window.toolbarStyle = .unified }
                if window.toolbar?.showsBaselineSeparator == true {
                    window.toolbar?.showsBaselineSeparator = false
                }
            }
            setToolbarHidden(fullScreen, in: window)
            reportToolbarSuppression(fullScreen, synchronous: synchronousReport)
        }

        /// A page's own toolbar items keep the toolbar attached after the spacer is gone, and fullscreen would pin it as
        /// a white strip. Hide the `NSToolbar` itself, leaving SwiftUI to own which toolbar the window has. SwiftUI's
        /// `.toolbar(.hidden, for: .windowToolbar)` is no substitute: it hides the titlebar's views, keeps the toolbar
        /// visible (so the strip stays), and shows again a toolbar hidden here.
        private func setToolbarHidden(_ hidden: Bool, in window: NSWindow) {
            if hidden {
                guard let toolbar = window.toolbar, toolbar.isVisible else { return }
                toolbar.isVisible = false
                hiddenToolbar = toolbar
            } else {
                hiddenToolbar?.isVisible = true
                hiddenToolbar = nil
            }
        }

        private func reportToolbarSuppression(_ suppressed: Bool, synchronous: Bool) {
            guard lastReportedToolbarSuppression != suppressed else { return }
            lastReportedToolbarSuppression = suppressed
            if synchronous {
                onToolbarSuppressionChange?(suppressed)
            } else {
                DispatchQueue.main.async { [weak self] in
                    self?.onToolbarSuppressionChange?(suppressed)
                }
            }
        }

        private func installWindowObservers(for window: NSWindow) {
            let nc = NotificationCenter.default
            windowObservers.replace(with: [
                nc.addObserver(forName: NSWindow.willEnterFullScreenNotification, object: window, queue: .main) { [weak self, weak window] _ in
                    MainActor.assumeIsolated {
                        self?.enteringFullScreen = true
                        if let window {
                            self?.configureWindowToolbarChrome(for: window, fullScreen: true, synchronousReport: true)
                        }
                        self?.onFullScreenTransition?(true)
                        self?.reportFullScreen(true)
                    }
                },
                nc.addObserver(forName: NSWindow.didEnterFullScreenNotification, object: window, queue: .main) { [weak self, weak window] _ in
                    MainActor.assumeIsolated {
                        self?.enteringFullScreen = false
                        self?.onFullScreenTransition?(false)
                        guard let window else { return }
                        let fullScreen = window.styleMask.contains(.fullScreen)
                        self?.configureWindowToolbarChrome(for: window, fullScreen: fullScreen, synchronousReport: true)
                        self?.reportFullScreen(fullScreen)
                        if !fullScreen {
                            self?.positionTrafficLights(in: window)
                        }
                    }
                },
                nc.addObserver(forName: NSWindow.willExitFullScreenNotification, object: window, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated {
                        self?.enteringFullScreen = false
                        self?.onFullScreenTransition?(true)
                        self?.reportFullScreen(false)
                    }
                },
                nc.addObserver(forName: NSWindow.didExitFullScreenNotification, object: window, queue: .main) { [weak self, weak window] _ in
                    MainActor.assumeIsolated {
                        self?.enteringFullScreen = false
                        self?.onFullScreenTransition?(false)
                        guard let window else { return }
                        let fullScreen = window.styleMask.contains(.fullScreen)
                        self?.configureWindowToolbarChrome(for: window, fullScreen: fullScreen, synchronousReport: true)
                        self?.reportFullScreen(fullScreen)
                        self?.positionTrafficLights(in: window)
                        DispatchQueue.main.async { [weak self, weak window] in
                            guard let window else { return }
                            self?.positionTrafficLights(in: window)
                        }
                    }
                },
                // A page opened while in fullscreen can bring a new toolbar; hide it once SwiftUI has attached it.
                nc.addObserver(forName: NSToolbar.willAddItemNotification, object: nil, queue: .main) { [weak self, weak window] _ in
                    DispatchQueue.main.async {
                        guard let self, let window,
                              self.enteringFullScreen || window.styleMask.contains(.fullScreen) else { return }
                        self.setToolbarHidden(true, in: window)
                    }
                },
                nc.addObserver(forName: NSWindow.didResizeNotification, object: window, queue: .main) { [weak self, weak window] _ in
                    MainActor.assumeIsolated {
                        guard let window else { return }
                        self?.positionTrafficLights(in: window)
                    }
                },
                nc.addObserver(forName: NSWindow.didEndLiveResizeNotification, object: window, queue: .main) { [weak self, weak window] _ in
                    MainActor.assumeIsolated {
                        guard let window else { return }
                        self?.positionTrafficLights(in: window)
                    }
                },
                nc.addObserver(forName: NSWindow.didBecomeKeyNotification, object: window, queue: .main) { [weak self, weak window] _ in
                    MainActor.assumeIsolated {
                        guard let window else { return }
                        self?.positionTrafficLights(in: window)
                    }
                },
                nc.addObserver(forName: NSWindow.didResignKeyNotification, object: window, queue: .main) { [weak self, weak window] _ in
                    MainActor.assumeIsolated {
                        guard let window else { return }
                        self?.positionTrafficLights(in: window)
                    }
                }
            ])
        }

        /// Watches the buttons as well as the titlebar: AppKit lays the titlebar out again without resizing it (folding
        /// the sidebar does), which puts the buttons back at its own spot. Hearing that move re-anchors them before the
        /// frame is drawn.
        private func installTitlebarObserver(for titlebarView: NSView, buttons: [NSButton], window: NSWindow) {
            guard observedTitlebarView !== titlebarView || observedCloseButton !== buttons[0] else { return }
            observedTitlebarView = titlebarView
            observedCloseButton = buttons[0]
            let nc = NotificationCenter.default
            titlebarObservers.replace(with: ([titlebarView] + buttons).map { view in
                view.postsFrameChangedNotifications = true
                return nc.addObserver(forName: NSView.frameDidChangeNotification, object: view, queue: .main) { [weak self, weak window] _ in
                    MainActor.assumeIsolated {
                        guard let window else { return }
                        self?.positionTrafficLights(in: window)
                    }
                }
            })
        }

        /// Centres the three standard window buttons on `(x = 20, 40, 60; center_y = 30pt)` in windowed mode.
        /// Skips repositioning in native fullscreen so macOS owns the hover-revealed fullscreen titlebar sheet.
        private func positionTrafficLights(in window: NSWindow) {
            guard !window.styleMask.contains(.fullScreen) else { return }
            guard !enteringFullScreen else { return }
            if window.toolbar?.showsBaselineSeparator == true {
                window.toolbar?.showsBaselineSeparator = false
            }
            let buttons = [
                window.standardWindowButton(.closeButton),
                window.standardWindowButton(.miniaturizeButton),
                window.standardWindowButton(.zoomButton)
            ].compactMap { $0 }
            guard buttons.count == 3, let superview = buttons[0].superview else { return }
            installTitlebarObserver(for: superview, buttons: buttons, window: window)
            guard superview.bounds.height >= 40 else { return }
            for (index, button) in buttons.enumerated() {
                let centerX = Self.trafficLightCenterX + CGFloat(index) * Self.trafficLightSpacing
                let x = (centerX - button.frame.width / 2).rounded()
                let height = button.frame.height
                let y = superview.isFlipped
                    ? Self.trafficLightCenterYFromTop - height / 2
                    : superview.bounds.height - Self.trafficLightCenterYFromTop - height / 2
                let origin = CGPoint(x: x, y: y.rounded())
                if button.frame.origin != origin {
                    button.setFrameOrigin(origin)
                    // AppKit ignores a move made while it is still placing that same button; `layout()` makes it after.
                    if button.frame.origin != origin { needsLayout = true }
                }
            }
        }

        private func reportFullScreen(_ fullScreen: Bool) {
            guard lastReportedFullScreen != fullScreen else { return }
            lastReportedFullScreen = fullScreen
            DispatchQueue.main.async { [weak self] in
                self?.onFullScreenChange?(fullScreen)
            }
        }

        /// The window's outermost split view: the shell's NavigationSplitView.
        private static func firstSplitView(in view: NSView) -> NSSplitView? {
            var queue = [view]
            while !queue.isEmpty {
                let next = queue.removeFirst()
                if let split = next as? NSSplitView { return split }
                queue.append(contentsOf: next.subviews)
            }
            return nil
        }
    }
}

/// Whether the macOS main window is currently in native fullscreen (traffic lights hidden).
private struct MacWindowFullScreenKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var macWindowFullScreen: Bool {
        get { self[MacWindowFullScreenKey.self] }
        set { self[MacWindowFullScreenKey.self] = newValue }
    }
}

/// Keeps every `NSScrollView` in Orbit on macOS's `.overlay` scroller style even when the host Mac
/// has System Settings → "Show scroll bars" set to Always or has an external scroll-wheel mouse
/// attached (under "Automatically based on mouse or trackpad", AppKit drops
/// `NSScroller.preferredScrollerStyle` to `.legacy`, which stamps a 15pt opaque gray track and
/// permanent thumb down every list, transcript, and side drawer).
///
/// Matches the web client's `.autohide-scrollbar` behavior: zero gutter at rest so list rows align
/// flush with column headers, fading in a translucent overlay pill while scrolling or hovering.
@MainActor
enum MacOverlayScrollbars {
    private static var installed = false

    /// Installs the app-wide `.overlay` scroller policy (idempotent).
    static func install() {
        guard !installed else { return }
        installed = true
        let cls: AnyClass = NSScrollView.self
        swizzle(
            cls,
            original: #selector(setter: NSScrollView.scrollerStyle),
            replacement: #selector(NSScrollView.orbit_setScrollerStyle(_:))
        )
        swizzle(
            cls,
            original: #selector(NSView.viewDidMoveToWindow),
            replacement: #selector(NSScrollView.orbit_viewDidMoveToWindow)
        )
    }

    private static func swizzle(_ cls: AnyClass, original: Selector, replacement: Selector) {
        guard let origMethod = class_getInstanceMethod(cls, original),
              let replMethod = class_getInstanceMethod(cls, replacement) else { return }
        // Add the original selector directly to `NSScrollView` if it was inherited from `NSView`
        // so we never mutate `NSView`'s own implementation.
        let added = class_addMethod(
            cls,
            original,
            method_getImplementation(replMethod),
            method_getTypeEncoding(replMethod)
        )
        if added {
            class_replaceMethod(
                cls,
                replacement,
                method_getImplementation(origMethod),
                method_getTypeEncoding(origMethod)
            )
        } else {
            method_exchangeImplementations(origMethod, replMethod)
        }
    }
}

private extension NSScrollView {
    @objc func orbit_setScrollerStyle(_ style: NSScroller.Style) {
        orbit_setScrollerStyle(.overlay)
    }

    @objc func orbit_viewDidMoveToWindow() {
        orbit_viewDidMoveToWindow()
        guard window != nil else { return }
        if scrollerStyle != .overlay {
            scrollerStyle = .overlay
        }
        if let v = verticalScroller, v.scrollerStyle != .overlay {
            v.scrollerStyle = .overlay
        }
        if let h = horizontalScroller, h.scrollerStyle != .overlay {
            h.scrollerStyle = .overlay
        }
    }
}

/// The shell's split view with no divider line (Shared foundation: Window frame): the web's rail meets its panel
/// with nothing between them, and the canvas shows where the line was. SwiftUI's NavigationSplitView offers no
/// divider style; on macOS 15 the line is AppKit's own `NSVibrantSplitDividerView` (a 1 pt vibrant strip and its
/// shade, laid over both columns — the board harness's edge.txt), so that view is made fully transparent. It is
/// still there, so dragging the divider still resizes the rail.
enum SplitDividerHiding {
    static func apply(to split: NSSplitView) {
        for view in split.subviews where NSStringFromClass(type(of: view)).hasSuffix("SplitDividerView") {
            if view.alphaValue != 0 { view.alphaValue = 0 }
        }
        if let controller = split.delegate as? NSSplitViewController {
            for item in controller.splitViewItems where item.titlebarSeparatorStyle != .none {
                item.titlebarSeparatorStyle = .none
            }
        }
    }
}

/// Hides the window toolbar's own background so the panel and canvas run seamlessly behind it.
private struct WindowToolbarHidden: ViewModifier {
    func body(content: Content) -> some View {
        if #available(macOS 15.0, *) {
            content.toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        } else {
            content.toolbarBackground(.hidden, for: .windowToolbar)
        }
    }
}

/// Paints the window's SwiftUI container backdrop with the canvas grey so no default white titlebar strip shows
/// behind the inset panel on macOS 15+.
private struct WindowContainerCanvas: ViewModifier {
    func body(content: Content) -> some View {
        if #available(macOS 15.0, *) {
            content.containerBackground(OrbitTokens.Palette.canvas, for: .window)
        } else {
            content
        }
    }
}

/// Suppresses macOS 26's top scroll-edge pocket over the detail column so scrolling content inside the panel
/// does not trigger a translucent/white band across the top of the right half.
private struct DetailTopScrollEdgeHidden: ViewModifier {
    func body(content: Content) -> some View {
        if #available(macOS 26.0, *) {
            content.scrollEdgeEffectHidden(true, for: .top)
        } else {
            content
        }
    }
}

/// The toolbar's title item, which SwiftUI draws from each page's `navigationTitle` whatever the window's own
/// title visibility says (macOS 15 and later can remove it; macOS 14 keeps it).
private struct WindowTitleRemoved: ViewModifier {
    func body(content: Content) -> some View {
        if #available(macOS 15.0, *) {
            content.toolbar(removing: .title)
        } else {
            content
        }
    }
}

/// Turns off the selection highlight of the `NSTableView` behind a SwiftUI `List`, whose rows draw the web's
/// selection themselves (`orbitListRow`). Hung behind the list via `.background(...)`, it walks up to its
/// enclosing container and matches only the foreground sibling table that sits directly over this hook's frame,
/// ignoring tables behind it (such as `ConsoleView` behind an overlay `SessionProjectPage`) or at other columns.
private struct TableHighlightRemover: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView { HookView() }
    func updateNSView(_ nsView: NSView, context: Context) {
        (nsView as? HookView)?.apply()
    }

    private final class HookView: NSView {
        private weak var cachedTable: NSTableView?
        private var highlightObservation: NSKeyValueObservation?
        private var retryScheduled = false
        private var deferredRetryScheduled = false

        private var hasLiveTable: Bool {
            guard let table = cachedTable, let window else { return false }
            return table.window === window && !table.isHiddenOrHasHiddenAncestor
        }

        private func detachTable() {
            highlightObservation?.invalidate()
            highlightObservation = nil
            cachedTable = nil
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window == nil {
                detachTable()
                return
            }
            // Apply synchronously first so `selectionHighlightStyle = .none` is set before
            // SwiftUI's OutlineListCoordinator populates and selects rows — flipping the style
            // afterwards triggers AppKit's `_reloadTableForStyleDataChange`, re-firing
            // `outlineViewSelectionDidChange` and forcing a redundant full-graph layout pass.
            apply()
            if cachedTable == nil, window != nil {
                // Fallback when the list's own table attaches later in the same pass.
                scheduleRetry()
            }
        }

        override func layout() {
            super.layout()
            if !hasLiveTable {
                apply()
                if !hasLiveTable { scheduleRetry() }
            }
        }

        override func setFrameSize(_ newSize: NSSize) {
            super.setFrameSize(newSize)
            if !hasLiveTable, newSize.width > 0, newSize.height > 0 {
                apply()
                if !hasLiveTable { scheduleRetry() }
            }
        }

        private func scheduleRetry() {
            guard window != nil, !retryScheduled else { return }
            retryScheduled = true
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.retryScheduled = false
                self.apply()
                if !self.hasLiveTable, self.window != nil, !self.deferredRetryScheduled {
                    self.deferredRetryScheduled = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(50)) { [weak self] in
                        guard let self else { return }
                        self.deferredRetryScheduled = false
                        self.apply()
                    }
                }
            }
        }

        func apply() {
            guard let window else { return }
            if hasLiveTable, let table = cachedTable {
                configure(table)
                return
            }
            if cachedTable != nil {
                detachTable()
            }
            // Only the list this hook sits behind: `.background(TableHighlightRemover())` places the
            // hook strictly before its `List` in AppKit painter's order (`subviews`), sharing its
            // horizontal frame and centre. Searching only siblings *after* this hook guarantees we
            // never latch onto a background list (such as `ConsoleView` underneath an overlay
            // `SessionProjectPage`) or an unrelated column's table.
            guard bounds.width > 0, bounds.height > 0 else { return }
            let hookRect = convert(bounds, to: nil)
            let centre = NSPoint(x: hookRect.midX, y: hookRect.midY)
            var child: NSView = self
            while let ancestor = child.superview {
                let siblings = ancestor.subviews
                if let hookIndex = siblings.firstIndex(where: { $0 === child }),
                   hookIndex + 1 < siblings.count {
                    for sibling in siblings[(hookIndex + 1)...] {
                        if let table = Self.firstTable(
                            in: sibling,
                            window: window,
                            containing: centre,
                            matchingHorizontal: hookRect
                        ) {
                            attach(table)
                            return
                        }
                    }
                }
                child = ancestor
            }
        }

        private func attach(_ table: NSTableView) {
            if cachedTable !== table {
                highlightObservation?.invalidate()
                cachedTable = table
                highlightObservation = table.observe(\.selectionHighlightStyle, options: [.new]) { [weak self] table, _ in
                    MainActor.assumeIsolated {
                        guard let self, self.cachedTable === table else { return }
                        if table.selectionHighlightStyle != .none {
                            self.configure(table)
                        }
                    }
                }
            }
            configure(table)
        }

        private func configure(_ table: NSTableView) {
            if table.selectionHighlightStyle != .none {
                table.selectionHighlightStyle = .none
                table.enumerateAvailableRowViews { rowView, _ in
                    if rowView.selectionHighlightStyle != .none {
                        rowView.selectionHighlightStyle = .none
                    }
                }
            }
            if table.identifier != MacArrowKeyHandling.selectableListTableIdentifier {
                table.identifier = MacArrowKeyHandling.selectableListTableIdentifier
            }
        }
        private static func firstTable(
            in view: NSView,
            window: NSWindow,
            containing point: NSPoint,
            matchingHorizontal hookRect: NSRect
        ) -> NSTableView? {
            var queue = [view]
            while !queue.isEmpty {
                let next = queue.removeFirst()
                if next.isHidden { continue }
                if let table = next as? NSTableView {
                    guard table.window === window, !table.isHiddenOrHasHiddenAncestor else { continue }
                    let host: NSView = table.enclosingScrollView ?? table
                    guard host.bounds.width > 0, host.bounds.height > 0 else { continue }
                    let hostRect = host.convert(host.bounds, to: nil)
                    if hostRect.contains(point),
                       abs(hostRect.minX - hookRect.minX) <= 4,
                       abs(hostRect.width - hookRect.width) <= 4 {
                        return table
                    }
                    continue
                }
                queue.append(contentsOf: next.subviews)
            }
            return nil
        }
    }
}

@Observable
fileprivate final class SessionRowHoverCell {
    var active = false
}

@Observable
fileprivate final class HeldRowHover {
    var id: UUID?
}

/// Keeps hover chrome on at most one list row at a time. Inside a `List` (`NSTableView`),
/// SwiftUI's `.onHover` can miss a row's exit event (a fast pointer, a scroll under a still
/// pointer, a menu taking the mouse), which left several rows drawn as hovered at once. A row
/// that gains hover now clears the row that held it before.
@MainActor
enum OrbitExclusiveRowHover {
    private static var owner: (id: UUID, clear: () -> Void)?
    private static var sessionHoverCells: [String: SessionRowHoverCell] = [:]
    private static var activeSessionKeys: Set<String> = []
    private static let heldRow = HeldRowHover()

    /// The pointer is on the folder row held over the list's rows (`MacPinnedFolder`). A row passing under it
    /// sees the pointer too: it keeps its own hover, but doesn't draw it until the pointer leaves the held row.
    /// Read it only from a hovered row, so that no other row redraws when it changes.
    static var isOnHeldRow: Bool { heldRow.id != nil }

    static func setOnHeldRow(_ id: UUID, hovering: Bool) {
        if hovering { heldRow.id = id } else if heldRow.id == id { heldRow.id = nil }
    }

    static func set(_ id: UUID, hovering: Bool, clear: @escaping () -> Void) {
        if hovering {
            if let owner, owner.id != id { owner.clear() }
            owner = (id, clear)
        } else if owner?.id == id {
            owner = nil
        }
    }

    /// Per-row hover cell so the row immediately above a hovered or menu-open session row hides
    /// its bottom hairline without redrawing any other row in the list.
    static func isSessionHovered(storageKey: String) -> Bool {
        if let cell = sessionHoverCells[storageKey] { return cell.active }
        let cell = SessionRowHoverCell()
        cell.active = activeSessionKeys.contains(storageKey)
        sessionHoverCells[storageKey] = cell
        return cell.active
    }

    static func setSessionHovered(storageKey: String, active: Bool) {
        if active {
            activeSessionKeys.insert(storageKey)
        } else {
            activeSessionKeys.remove(storageKey)
        }
        if let cell = sessionHoverCells[storageKey], cell.active != active {
            cell.active = active
        }
    }
}

/// Tracks hover on a macOS list row and delegates to `OrbitListRowBackgroundModifier` so unselected
/// rows take `--bg-hover` and selected rows take `--brand-tint-hover` under the pointer, matching web.
private struct OrbitListRowHoverModifier: ViewModifier {
    let selected: Bool
    let minHeight: CGFloat
    @State private var hovering = false
    @State private var hoverID = UUID()

    func body(content: Content) -> some View {
        content
            .modifier(OrbitListRowBackgroundModifier(selected: selected, hovered: hovering, minHeight: minHeight))
            .onHover { inside in
                hovering = inside
                let hovering = $hovering
                OrbitExclusiveRowHover.set(hoverID, hovering: inside) { hovering.wrappedValue = false }
            }
    }
}

/// Horizontal inset of the macOS `orbitListRow` background pill from the row content's edges.
/// Defaults to `-6` for rows using `List`'s default cell insets; full-bleed rows (`.listRowInsets(EdgeInsets())`)
/// such as the session list set `OrbitTokens.Space.paneGutter` (20pt) so their pills align flush with header controls.
private struct OrbitListRowInsetKey: EnvironmentKey {
    static let defaultValue: CGFloat = -6
}

extension EnvironmentValues {
    var orbitListRowHorizontalInset: CGFloat {
        get { self[OrbitListRowInsetKey.self] }
        set { self[OrbitListRowInsetKey.self] = newValue }
    }
}

/// Draws the web list row's selection and hover background pill (`--brand-tint`, `--brand-tint-hover`,
/// `--bg-hover`) on macOS.
///
/// Drawn with `.background(...)` inside the cell rather than `.listRowBackground(...)`: on macOS
/// `NSTableView`-backed `List`s, `.listRowBackground` is a row-level trait cached on `NSTableRowView`
/// and does not re-render when a row's local `@State` hover flag toggles, which left the row body
/// white while only the hover `⋯` overlay appeared. Keeping `.listRowBackground(Color.clear)` static
/// and painting the pill in `.background(...)` updates it in the same frame as hover overlays.
private struct OrbitListRowBackgroundModifier: ViewModifier {
    @Environment(\.orbitListRowHorizontalInset) private var horizontalInset
    let selected: Bool
    let hovered: Bool
    let minHeight: CGFloat

    func body(content: Content) -> some View {
        content
            .font(.orbitListTitle)
            .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .fill(Self.fill(selected: selected, hovered: hovered))
                    .padding(.horizontal, horizontalInset)
                    .padding(.vertical, 1)
            )
            .contentShape(Rectangle())
            .listRowBackground(Color.clear)
    }

    fileprivate static func fill(selected: Bool, hovered: Bool) -> Color {
        if selected {
            return hovered ? OrbitTokens.Palette.brandTintHover : OrbitTokens.Palette.brandTint
        }
        return hovered ? OrbitTokens.Palette.bgHover : Color.clear
    }
}
#endif

#if os(macOS)
/// Window-scoped AppKit key-event rules for macOS workspace (`⌘↑` / `⌘↓`) and session-list
/// (`↑` / `↓`) stepping. Exposed internally so `OrbitAppTests` can verify real `NSEvent` and
/// `NSTextView` interactions directly.
enum MacArrowKeyHandling {
    /// Virtual key codes for hardware arrow keys (`kVK_UpArrow` / `kVK_DownArrow`).
    static let upArrowKeyCode: UInt16 = 126
    static let downArrowKeyCode: UInt16 = 125

    /// Modifiers considered when matching arrow shortcuts, masking out `.numericPad` and `.function`
    /// which AppKit always sets on arrow-key events.
    static let relevantModifiers: NSEvent.ModifierFlags = [.command, .control, .option, .shift]

    /// Identifier set by `TableHighlightRemover` on `NSTableView`s backing selectable
    /// `List(selection:)` columns, distinguishing them from non-selectable `List`-backed views
    /// like `ConsoleView`'s chat transcript so clicking the transcript does not steal bare `↑` / `↓`.
    static let selectableListTableIdentifier = NSUserInterfaceItemIdentifier("orbit.selectableList")

    /// Extracts the step direction from a `keyDown` event whose relevant modifiers equal `requiredModifiers`.
    static func direction(
        for event: NSEvent,
        requiredModifiers: NSEvent.ModifierFlags
    ) -> StepDirection? {
        guard event.type == .keyDown else { return nil }
        let mods = event.modifierFlags.intersection(relevantModifiers)
        guard mods == requiredModifiers else { return nil }
        switch event.keyCode {
        case upArrowKeyCode:   return .previous
        case downArrowKeyCode: return .next
        default:               return nil
        }
    }

    /// Snapshot of the focused editable text input's caret, or `nil` when `firstResponder` is not
    /// an editable text control (read-only selectable transcript text views return `nil`).
    @MainActor
    static func editableCaret(for firstResponder: NSResponder?) -> EditableTextCaret? {
        if let textView = firstResponder as? NSTextView, textView.isEditable {
            let range = textView.selectedRange()
            return EditableTextCaret(
                textLength: (textView.string as NSString).length,
                selectionLocation: range.location,
                selectionLength: range.length,
                hasMarkedText: textView.hasMarkedText()
            )
        }
        if let text = firstResponder as? NSText, text.isEditable {
            let range = text.selectedRange
            return EditableTextCaret(
                textLength: (text.string as NSString).length,
                selectionLocation: range.location,
                selectionLength: range.length,
                hasMarkedText: false
            )
        }
        return nil
    }

    /// Whether bare `↑` / `↓` belongs to `firstResponder` instead of the session list: true for
    /// editable text inputs, native controls that consume arrows, and other *selectable* `NSTableView`s
    /// (such as the right-hand project sessions column when the user explicitly clicked inside it).
    /// Non-selectable `List`-backed views like `ConsoleView`'s chat transcript are not deferred.
    @MainActor
    static func shouldDeferSessionArrow(
        firstResponder: NSResponder?,
        ownTableView: NSTableView?
    ) -> Bool {
        if editableCaret(for: firstResponder) != nil { return true }
        if firstResponder is NSPopUpButton
            || firstResponder is NSSlider
            || firstResponder is NSStepper
            || firstResponder is NSDatePicker {
            return true
        }
        if let table = firstResponder as? NSTableView,
           table.identifier == selectableListTableIdentifier,
           let ownTableView,
           table !== ownTableView {
            return true
        }
        return false
    }

    /// Handles one `keyDown` event for `⌘↑` / `⌘↓` workspace stepping in `window`.
    @MainActor
    static func handleWorkspaceArrow(
        _ event: NSEvent,
        in window: NSWindow,
        isEnabled: () -> Bool,
        onStep: (StepDirection) -> Bool
    ) -> Bool {
        guard let direction = direction(for: event, requiredModifiers: .command) else { return false }
        guard event.window === window,
              window.attachedSheet == nil,
              NSApp?.modalWindow == nil,
              isEnabled() else { return false }
        if let caret = editableCaret(for: window.firstResponder) {
            guard KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: direction, caret: caret) else {
                return false
            }
        }
        return onStep(direction)
    }

    /// Handles one `keyDown` event for bare `↑` / `↓` session-list stepping in `window`.
    @MainActor
    static func handleSessionListArrow(
        _ event: NSEvent,
        in window: NSWindow,
        ownTableView: NSTableView?,
        isEnabled: () -> Bool,
        onStep: (StepDirection) -> Bool
    ) -> Bool {
        guard let direction = direction(for: event, requiredModifiers: []) else { return false }
        guard event.window === window,
              window.attachedSheet == nil,
              NSApp?.modalWindow == nil,
              isEnabled() else { return false }
        guard !shouldDeferSessionArrow(firstResponder: window.firstResponder, ownTableView: ownTableView) else {
            return false
        }
        return onStep(direction)
    }
}

/// Installs a local `keyDown` monitor scoped to the hosting `NSWindow`, cleaning it up when the
/// view leaves the window or is dismantled.
private struct MacArrowKeyHook: NSViewRepresentable {
    enum Mode {
        case workspace
        case sessionList
    }

    let mode: Mode
    let isEnabled: () -> Bool
    let onStep: (StepDirection) -> Bool

    func makeNSView(context: Context) -> HookView {
        HookView(mode: mode, isEnabled: isEnabled, onStep: onStep)
    }

    func updateNSView(_ nsView: HookView, context: Context) {
        nsView.mode = mode
        nsView.isEnabled = isEnabled
        nsView.onStep = onStep
        nsView.ensureInstalled()
    }

    static func dismantleNSView(_ nsView: HookView, coordinator: ()) {
        nsView.removeMonitor()
    }

    final class HookView: NSView {
        var mode: Mode
        var isEnabled: () -> Bool
        var onStep: (StepDirection) -> Bool
        private var monitor: Any?
        private weak var cachedTable: NSTableView?

        init(mode: Mode, isEnabled: @escaping () -> Bool, onStep: @escaping (StepDirection) -> Bool) {
            self.mode = mode
            self.isEnabled = isEnabled
            self.onStep = onStep
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used") }

        deinit {
            if let monitor { NSEvent.removeMonitor(monitor) }
        }

        override func viewWillMove(toWindow newWindow: NSWindow?) {
            super.viewWillMove(toWindow: newWindow)
            if newWindow == nil {
                removeMonitor()
                cachedTable = nil
            }
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            ensureInstalled()
        }

        func ensureInstalled() {
            guard window != nil, monitor == nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                let handled = MainActor.assumeIsolated { () -> Bool in
                    guard let self, let window = self.window else { return false }
                    let handled: Bool
                    switch self.mode {
                    case .workspace:
                        handled = MacArrowKeyHandling.handleWorkspaceArrow(
                            event,
                            in: window,
                            isEnabled: self.isEnabled,
                            onStep: self.onStep
                        )
                    case .sessionList:
                        handled = MacArrowKeyHandling.handleSessionListArrow(
                            event,
                            in: window,
                            ownTableView: self.resolveOwnTable(),
                            isEnabled: self.isEnabled,
                            onStep: self.onStep
                        )
                    }
                    return handled
                }
                return handled ? nil : event
            }
        }

        func removeMonitor() {
            if let monitor {
                NSEvent.removeMonitor(monitor)
                self.monitor = nil
            }
        }

        private func resolveOwnTable() -> NSTableView? {
            guard let window else { return nil }
            if let cachedTable, MacHostedViewLocator.isUsable(cachedTable, in: window) {
                return cachedTable
            }
            cachedTable = nil
            if let table = MacHostedViewLocator.matchingTableView(for: self) {
                cachedTable = table
                return table
            }
            return nil
        }
    }
}

/// Window-scoped AppKit key-event rules for bare `Esc` in macOS Settings (both the main window's
/// in-app Settings shell and the native Settings window). Exposed internally so `OrbitAppTests`
/// can verify real `NSEvent`, `NSWindow`, `NSPanel`, and `NSTextView` interactions directly.
enum MacEscapeKeyHandling {
    /// Virtual key code for the hardware Escape key (`kVK_Escape`).
    static let escapeKeyCode: UInt16 = 53

    /// Whether `event` is a non-repeating bare Escape key-down (no Command/Control/Option/Shift).
    static func isBareEscape(_ event: NSEvent) -> Bool {
        guard event.type == .keyDown,
              !event.isARepeat,
              event.keyCode == escapeKeyCode else { return false }
        return event.modifierFlags.intersection(MacArrowKeyHandling.relevantModifiers).isEmpty
    }

    /// Whether `window` currently has an overlay (sheet, modal, interactive child panel like
    /// `OrbitMenu` or a popover, or menu event-tracking loop) or an active IME composition that
    /// owns Escape first. Non-interactive hover tooltips (`ignoresMouseEvents == true`) do not block.
    @MainActor
    static func shouldDeferEscape(
        in window: NSWindow,
        runLoopMode: RunLoop.Mode? = RunLoop.current.currentMode
    ) -> Bool {
        if runLoopMode == .eventTracking { return true }
        if window.attachedSheet != nil || NSApp?.modalWindow != nil { return true }
        if let children = window.childWindows,
           children.contains(where: { $0 is NSPanel && $0.isVisible && !$0.ignoresMouseEvents }) {
            return true
        }
        if let inputClient = window.firstResponder as? NSTextInputClient,
           inputClient.hasMarkedText() {
            return true
        }
        return false
    }

    /// Handles one bare Escape `keyDown` event in `window`.
    @MainActor
    static func handleEscape(
        _ event: NSEvent,
        in window: NSWindow,
        runLoopMode: RunLoop.Mode? = RunLoop.current.currentMode,
        isEnabled: () -> Bool,
        onEscape: (NSWindow) -> Bool
    ) -> Bool {
        guard isBareEscape(event),
              event.window === window,
              !shouldDeferEscape(in: window, runLoopMode: runLoopMode),
              isEnabled() else { return false }
        return onEscape(window)
    }
}

/// Installs a local `keyDown` monitor for bare `Esc` scoped to the hosting `NSWindow`, cleaning
/// it up when the view leaves the window or is dismantled.
private struct MacEscapeKeyHook: NSViewRepresentable {
    let isEnabled: () -> Bool
    let onEscape: (NSWindow) -> Bool

    func makeNSView(context: Context) -> HookView {
        HookView(isEnabled: isEnabled, onEscape: onEscape)
    }

    func updateNSView(_ nsView: HookView, context: Context) {
        nsView.isEnabled = isEnabled
        nsView.onEscape = onEscape
        nsView.ensureInstalled()
    }

    static func dismantleNSView(_ nsView: HookView, coordinator: ()) {
        nsView.removeMonitor()
    }

    final class HookView: NSView {
        var isEnabled: () -> Bool
        var onEscape: (NSWindow) -> Bool
        private var monitor: Any?

        init(isEnabled: @escaping () -> Bool, onEscape: @escaping (NSWindow) -> Bool) {
            self.isEnabled = isEnabled
            self.onEscape = onEscape
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used") }

        deinit {
            if let monitor { NSEvent.removeMonitor(monitor) }
        }

        override func viewWillMove(toWindow newWindow: NSWindow?) {
            super.viewWillMove(toWindow: newWindow)
            if newWindow == nil { removeMonitor() }
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            ensureInstalled()
        }

        func ensureInstalled() {
            guard window != nil, monitor == nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                let handled = MainActor.assumeIsolated { () -> Bool in
                    guard let self, let window = self.window else { return false }
                    return MacEscapeKeyHandling.handleEscape(
                        event,
                        in: window,
                        isEnabled: self.isEnabled,
                        onEscape: self.onEscape
                    )
                }
                return handled ? nil : event
            }
        }

        func removeMonitor() {
            if let monitor {
                NSEvent.removeMonitor(monitor)
                self.monitor = nil
            }
        }
    }
}

/// Holds the inner horizontal `NSScrollView` located by `InnerHorizontalScrollProbe` so
/// `VerticalScrollWheelPassthrough` targets its own horizontal scroller even when several code
/// blocks or tables share one hosting view.
private final class InnerHorizontalScrollBox {
    weak var inner: NSScrollView?
}

/// Inert probe placed inside `HorizontalScrollView`'s content so AppKit's superview chain names
/// that exact horizontal `NSScrollView` unambiguously.
private struct InnerHorizontalScrollProbe: NSViewRepresentable {
    let box: InnerHorizontalScrollBox

    func makeNSView(context: Context) -> ProbeView { ProbeView(box: box) }

    func updateNSView(_ view: ProbeView, context: Context) {
        view.box = box
        view.capture()
    }

    final class ProbeView: NSView {
        var box: InnerHorizontalScrollBox

        init(box: InnerHorizontalScrollBox) {
            self.box = box
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used") }

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToSuperview() {
            super.viewDidMoveToSuperview()
            capture()
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            capture()
        }

        func capture() {
            let tag = NSUserInterfaceItemIdentifier("io.orbitd.horizontalScrollView")
            if let scroll = enclosingScrollView {
                if scroll.identifier == nil { scroll.identifier = tag }
                box.inner = scroll
                return
            }
            var node = superview
            while let current = node {
                if let scroll = current as? NSScrollView {
                    if scroll.identifier == nil { scroll.identifier = tag }
                    box.inner = scroll
                    return
                }
                node = current.superview
            }
        }
    }
}

/// Overlay on a nested macOS horizontal `ScrollView` that intercepts only `.scrollWheel` events:
/// clicks, hover, text selection, links, and copy buttons pass straight through untouched.
/// Vertical wheel ticks (and all wheel ticks when the content does not overflow horizontally) are
/// forwarded to the enclosing vertical `NSScrollView`; horizontal swipes and Shift+wheel stay on
/// the inner horizontal `NSScrollView`.
private struct VerticalScrollWheelPassthrough: NSViewRepresentable {
    let box: InnerHorizontalScrollBox

    func makeNSView(context: Context) -> PassthroughView { PassthroughView(box: box) }

    func updateNSView(_ view: PassthroughView, context: Context) {
        view.box = box
    }

    final class PassthroughView: NSView {
        var box: InnerHorizontalScrollBox
        private var router = HorizontalScrollWheelRouter()
        private var pendingEvents: [NSEvent] = []
        private var forwarding = false

        init(box: InnerHorizontalScrollBox) {
            self.box = box
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used") }

        override func hitTest(_ point: NSPoint) -> NSView? {
            guard NSApp.currentEvent?.type == .scrollWheel else { return nil }
            return super.hitTest(point)
        }

        override func scrollWheel(with event: NSEvent) {
            guard !forwarding else {
                nextResponder?.scrollWheel(with: event)
                return
            }
            forwarding = true
            defer { forwarding = false }

            let kind = Self.eventKind(for: event)
            if kind == .discrete || event.phase.contains(.mayBegin) {
                pendingEvents.removeAll(keepingCapacity: true)
            }

            let inner = resolveInnerScrollView()
            let outer = resolveOuterVerticalScrollView(skipping: inner)
            let decision = router.route(
                kind: kind,
                deltaX: Double(event.scrollingDeltaX),
                deltaY: Double(event.scrollingDeltaY),
                canScrollHorizontally: Self.canScrollHorizontally(inner)
            )

            switch decision {
            case .pending:
                pendingEvents.append(event)
            case .drop:
                pendingEvents.removeAll(keepingCapacity: true)
            case .outerVertical:
                let batch = pendingEvents + [event]
                pendingEvents.removeAll(keepingCapacity: true)
                if let outer {
                    for item in batch { outer.scrollWheel(with: item) }
                } else {
                    for item in batch { nextResponder?.scrollWheel(with: item) }
                }
            case .innerHorizontal:
                let batch = pendingEvents + [event]
                pendingEvents.removeAll(keepingCapacity: true)
                if let inner {
                    for item in batch { inner.scrollWheel(with: item) }
                } else if let outer {
                    for item in batch { outer.scrollWheel(with: item) }
                } else {
                    for item in batch { nextResponder?.scrollWheel(with: item) }
                }
            }
        }

        private static func eventKind(for event: NSEvent) -> HorizontalScrollWheelRouter.EventKind {
            if event.phase.isEmpty && event.momentumPhase.isEmpty {
                return .discrete
            }
            if event.phase.contains(.mayBegin) || event.phase.contains(.began) {
                return .began
            }
            if event.phase.contains(.cancelled)
                || event.momentumPhase.contains(.ended)
                || event.momentumPhase.contains(.cancelled) {
                return .ended
            }
            if event.phase.contains(.ended) {
                return .gestureEnded
            }
            return .active
        }

        private static func canScrollHorizontally(_ scrollView: NSScrollView?) -> Bool {
            guard let scrollView, let doc = scrollView.documentView else { return false }
            return doc.frame.width > scrollView.contentView.bounds.width + 0.5
        }

        private func resolveInnerScrollView() -> NSScrollView? {
            if let inner = box.inner { return inner }
            guard let superview, window != nil else { return nil }
            let selfRect = convert(bounds, to: nil)
            for sibling in superview.subviews where sibling !== self {
                if let scroll = Self.matchingScrollView(in: sibling, matchingWindowRect: selfRect) {
                    box.inner = scroll
                    return scroll
                }
            }
            return nil
        }

        private static func matchingScrollView(in view: NSView, matchingWindowRect target: NSRect) -> NSScrollView? {
            if let scroll = view as? NSScrollView {
                let rect = scroll.convert(scroll.bounds, to: nil)
                if abs(rect.minX - target.minX) <= 2,
                   abs(rect.minY - target.minY) <= 2,
                   abs(rect.width - target.width) <= 2,
                   abs(rect.height - target.height) <= 2 {
                    return scroll
                }
            }
            for sub in view.subviews {
                if let found = matchingScrollView(in: sub, matchingWindowRect: target) {
                    return found
                }
            }
            return nil
        }

        private func resolveOuterVerticalScrollView(skipping inner: NSScrollView?) -> NSScrollView? {
            var node = (inner ?? self).superview
            var fallbackVertical: NSScrollView?
            while let current = node {
                if let scroll = current as? NSScrollView, scroll !== inner {
                    if let doc = scroll.documentView,
                       doc.frame.height > scroll.contentView.bounds.height + 1 {
                        return scroll
                    }
                    if fallbackVertical == nil && scroll.hasVerticalScroller {
                        fallbackVertical = scroll
                    }
                }
                node = current.superview
            }
            return fallbackVertical
        }
    }
}

/// Non-observable box holding recent discrete mouse-wheel activity on macOS so `ScrollTracker`
/// can read `isActive` during `onScrollGeometryChange` without triggering SwiftUI view updates.
final class MacWheelActivity {
    private var state = DiscreteWheelActivity()

    func record(at now: Date = Date()) {
        state.record(at: now)
    }

    func isActive(at now: Date = Date()) -> Bool {
        state.isActive(at: now)
    }
}

/// Passive `.scrollWheel` observer hung behind the macOS transcript `List` so discrete mouse-wheel
/// notches — which do not reliably drive SwiftUI's `.onScrollPhaseChange(.interacting)` — still
/// release `TranscriptLanding` and mark `ScrollTracker.readerIsMoving` true during the tick.
struct MacTranscriptWheelObserver: NSViewRepresentable {
    let activity: MacWheelActivity
    let onWheel: () -> Void

    func makeNSView(context: Context) -> ObserverView {
        ObserverView(activity: activity, onWheel: onWheel)
    }

    func updateNSView(_ view: ObserverView, context: Context) {
        view.activity = activity
        view.onWheel = onWheel
        view.ensureInstalled()
    }

    static func dismantleNSView(_ view: ObserverView, coordinator: ()) {
        view.removeMonitor()
    }

    final class ObserverView: NSView {
        var activity: MacWheelActivity
        var onWheel: () -> Void
        private var monitor: Any?

        init(activity: MacWheelActivity, onWheel: @escaping () -> Void) {
            self.activity = activity
            self.onWheel = onWheel
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used") }

        deinit {
            if let monitor { NSEvent.removeMonitor(monitor) }
        }

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewWillMove(toWindow newWindow: NSWindow?) {
            super.viewWillMove(toWindow: newWindow)
            if newWindow == nil { removeMonitor() }
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            ensureInstalled()
        }

        func ensureInstalled() {
            guard window != nil, monitor == nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
                MainActor.assumeIsolated {
                    guard let self, let window = self.window, event.window === window,
                          !self.isHiddenOrHasHiddenAncestor else { return }
                    guard event.momentumPhase.isEmpty, abs(event.scrollingDeltaY) > 0 else { return }
                    let visible = self.visibleRect
                    guard !visible.isEmpty,
                          self.convert(visible, to: nil).contains(event.locationInWindow) else {
                        return
                    }
                    if event.phase.isEmpty {
                        self.activity.record(at: Date())
                    }
                    self.onWheel()
                }
                return event
            }
        }

        func removeMonitor() {
            if let monitor {
                NSEvent.removeMonitor(monitor)
                self.monitor = nil
            }
        }
    }
}

/// Window-scoped AppKit key-event rules for bare `↑` / `↓` composer history recall on macOS.
/// Exposed internally so `OrbitAppTests` can verify real `NSEvent`, `NSWindow`, `NSPanel`, and
/// `NSTextView` interactions directly.
enum MacComposerHistoryKeyHandling {
    /// Whether `window` currently has an overlay (sheet, modal, interactive child panel like
    /// `OrbitMenu` or a popover, or menu event-tracking loop) that owns arrow keys before the
    /// composer does. Non-interactive hover tooltips (`ignoresMouseEvents == true`) do not block.
    @MainActor
    static func shouldDeferArrow(
        in window: NSWindow,
        runLoopMode: RunLoop.Mode? = RunLoop.current.currentMode
    ) -> Bool {
        if runLoopMode == .eventTracking { return true }
        if window.attachedSheet != nil || NSApp?.modalWindow != nil { return true }
        if let children = window.childWindows,
           children.contains(where: { $0 is NSPanel && $0.isVisible && !$0.ignoresMouseEvents }) {
            return true
        }
        return false
    }

    /// Parks the field editor's caret at the start (`↑`) or end (`↓`) once SwiftUI flushes
    /// `expectedText` into `textView`, so repeated presses keep stepping through multi-line entries.
    @MainActor
    static func scheduleCaretPlacement(
        in textView: NSTextView,
        window: NSWindow,
        expectedText: String,
        caretPosition: ComposerHistoryNavigator.CaretPosition,
        retriesRemaining: Int = 2
    ) {
        DispatchQueue.main.async { [weak textView, weak window] in
            guard let textView, let window, window.firstResponder === textView else { return }
            if textView.string == expectedText {
                let length = (textView.string as NSString).length
                let location = caretPosition == .start ? 0 : length
                textView.setSelectedRange(NSRange(location: location, length: 0))
            } else if retriesRemaining > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(16)) { [weak textView, weak window] in
                    guard let textView, let window else { return }
                    scheduleCaretPlacement(
                        in: textView,
                        window: window,
                        expectedText: expectedText,
                        caretPosition: caretPosition,
                        retriesRemaining: retriesRemaining - 1
                    )
                }
            }
        }
    }

    /// Handles one bare `↑` / `↓` `keyDown` event for a focused macOS composer in `window`.
    /// Returns true (swallowing the event) only when history recall actually stepped.
    @MainActor
    static func handleArrow(
        _ event: NSEvent,
        in window: NSWindow,
        runLoopMode: RunLoop.Mode? = RunLoop.current.currentMode,
        isFocused: () -> Bool,
        isSuppressed: () -> Bool,
        onStep: (StepDirection, EditableTextCaret) -> ComposerHistoryNavigator.StepResult?,
        placeCaret: ((NSTextView, ComposerHistoryNavigator.StepResult) -> Void)? = nil
    ) -> Bool {
        guard let direction = MacArrowKeyHandling.direction(for: event, requiredModifiers: []) else {
            return false
        }
        guard event.window === window,
              !shouldDeferArrow(in: window, runLoopMode: runLoopMode),
              isFocused(),
              !isSuppressed(),
              let caret = MacArrowKeyHandling.editableCaret(for: window.firstResponder) else {
            return false
        }
        guard let result = onStep(direction, caret) else { return false }
        if let textView = window.firstResponder as? NSTextView, textView.isEditable {
            if let placeCaret {
                placeCaret(textView, result)
            } else {
                scheduleCaretPlacement(
                    in: textView,
                    window: window,
                    expectedText: result.text,
                    caretPosition: result.caretPosition
                )
            }
        }
        return true
    }
}

/// Installs a local `keyDown` monitor for bare `↑` / `↓` composer history recall scoped to the
/// hosting `NSWindow`, cleaning it up when the view leaves the window or is dismantled.
private struct MacComposerHistoryKeyHook: NSViewRepresentable {
    let isFocused: () -> Bool
    let isSuppressed: () -> Bool
    let onStep: (StepDirection, EditableTextCaret) -> ComposerHistoryNavigator.StepResult?

    func makeNSView(context: Context) -> HookView {
        HookView(isFocused: isFocused, isSuppressed: isSuppressed, onStep: onStep)
    }

    func updateNSView(_ nsView: HookView, context: Context) {
        nsView.isFocused = isFocused
        nsView.isSuppressed = isSuppressed
        nsView.onStep = onStep
        nsView.ensureInstalled()
    }

    static func dismantleNSView(_ nsView: HookView, coordinator: ()) {
        nsView.removeMonitor()
    }

    final class HookView: NSView {
        var isFocused: () -> Bool
        var isSuppressed: () -> Bool
        var onStep: (StepDirection, EditableTextCaret) -> ComposerHistoryNavigator.StepResult?
        private var monitor: Any?

        init(
            isFocused: @escaping () -> Bool,
            isSuppressed: @escaping () -> Bool,
            onStep: @escaping (StepDirection, EditableTextCaret) -> ComposerHistoryNavigator.StepResult?
        ) {
            self.isFocused = isFocused
            self.isSuppressed = isSuppressed
            self.onStep = onStep
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used") }

        deinit {
            if let monitor { NSEvent.removeMonitor(monitor) }
        }

        override func viewWillMove(toWindow newWindow: NSWindow?) {
            super.viewWillMove(toWindow: newWindow)
            if newWindow == nil { removeMonitor() }
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            ensureInstalled()
        }

        func ensureInstalled() {
            guard window != nil, monitor == nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                let handled = MainActor.assumeIsolated { () -> Bool in
                    guard let self, let window = self.window else { return false }
                    return MacComposerHistoryKeyHandling.handleArrow(
                        event,
                        in: window,
                        isFocused: self.isFocused,
                        isSuppressed: self.isSuppressed,
                        onStep: self.onStep
                    )
                }
                return handled ? nil : event
            }
        }

        func removeMonitor() {
            if let monitor {
                NSEvent.removeMonitor(monitor)
                self.monitor = nil
            }
        }
    }
}

/// Pure scroll-offset math for macOS `NSScrollView` position restoration, accounting for flipped vs.
/// non-flipped document views and dynamic `contentInsets` (e.g. `.safeAreaInset(edge: .top)`).
@MainActor
enum MacScrollPositionLogic {
    /// Distance scrolled below the top edge of `scrollView` (`>= 0`), independent of top insets.
    static func offsetFromTop(in scrollView: NSScrollView) -> CGFloat {
        let clip = scrollView.contentView
        let insets = scrollView.contentInsets
        if scrollView.documentView?.isFlipped ?? true {
            return max(0, clip.bounds.origin.y + insets.top)
        } else {
            guard let docHeight = scrollView.documentView?.frame.height else { return 0 }
            let topOriginY = max(-insets.bottom, docHeight + insets.top - clip.bounds.height)
            return max(0, topOriginY - clip.bounds.origin.y)
        }
    }

    /// Applies `offset` (distance below the top edge) to `scrollView`, clamped to its current
    /// scrollable range. Returns `true` when the document is tall enough to reach `offset` without
    /// clamping short.
    @discardableResult
    static func restoreOffsetFromTop(_ offset: CGFloat, in scrollView: NSScrollView) -> Bool {
        let requested = max(0, offset)
        guard let documentView = scrollView.documentView else { return false }
        let clip = scrollView.contentView
        let insets = scrollView.contentInsets
        let docHeight = documentView.frame.height
        let clipHeight = clip.bounds.height
        guard docHeight > 0, clipHeight > 0 else { return false }

        let maxScrollable = max(0, docHeight + insets.top + insets.bottom - clipHeight)
        let applied = min(requested, maxScrollable)
        let targetY: CGFloat
        if documentView.isFlipped {
            targetY = -insets.top + applied
        } else {
            let topOriginY = max(-insets.bottom, docHeight + insets.top - clipHeight)
            targetY = topOriginY - applied
        }
        if abs(clip.bounds.origin.y - targetY) > 0.5 {
            clip.scroll(to: NSPoint(x: clip.bounds.origin.x, y: targetY))
            scrollView.reflectScrolledClipView(clip)
        }
        return maxScrollable + 1 >= requested
    }
}

/// Shared AppKit locator for `.background(NSViewRepresentable)` probes hosted inside a single
/// window-wide `NSHostingView` (such as `MainView`'s flat `HStack` shell).
///
/// Always prefers AppKit's true ancestor chain (`enclosingScrollView`) first. When the probe is a
/// sibling outside a `List` / `ScrollView`, matches candidates by window-space geometry: tight
/// horizontal column bounds (preventing sibling-column and outer-scroller hijacks), vertical
/// containment (allowing top/bottom safe-area extensions), and frontmost visible z-order for
/// overlapping `ZStack` overlays.
@MainActor
enum MacHostedViewLocator {
    static func isUsable(_ view: NSView, in window: NSWindow) -> Bool {
        view.window === window && !view.isHiddenOrHasHiddenAncestor && view.alphaValue > 0.01
    }

    static func matchingScrollView(for probe: NSView) -> NSScrollView? {
        guard let window = probe.window else { return nil }
        if let enclosing = probe.enclosingScrollView, isUsable(enclosing, in: window) {
            return enclosing
        }
        guard probe.bounds.width > 1, probe.bounds.height > 1 else { return nil }
        let targetRect = probe.convert(probe.bounds, to: nil)
        var ancestor = probe.superview
        while let view = ancestor {
            if let found = matchingScrollView(in: view, forWindowRect: targetRect) {
                return found
            }
            ancestor = view.superview
        }
        return nil
    }

    static func matchingScrollView(in root: NSView, forWindowRect target: NSRect) -> NSScrollView? {
        guard target.width > 1, target.height > 1 else { return nil }
        var best: (scrollView: NSScrollView, excess: CGFloat)?
        var stack = [root]
        while let next = stack.popLast() {
            if next.isHidden || next.alphaValue <= 0.01 { continue }
            if let scrollView = next as? NSScrollView {
                let rect = scrollView.convert(scrollView.bounds, to: nil)
                if matchesColumnFrame(rect, target: target) {
                    let excess = abs(rect.width - target.width) + max(0, rect.height - target.height)
                    if best == nil || excess < best!.excess {
                        best = (scrollView, excess)
                    }
                }
            }
            // Push in normal order so `popLast()` visits the frontmost subview first.
            for sub in next.subviews {
                stack.append(sub)
            }
        }
        return best?.scrollView
    }

    static func matchingTableView(for probe: NSView) -> NSTableView? {
        guard let window = probe.window else { return nil }
        if let enclosing = probe.enclosingScrollView,
           isUsable(enclosing, in: window),
           let table = enclosing.documentView as? NSTableView,
           isUsable(table, in: window) {
            return table
        }
        guard probe.bounds.width > 1, probe.bounds.height > 1 else { return nil }
        let targetRect = probe.convert(probe.bounds, to: nil)
        var ancestor = probe.superview
        while let view = ancestor {
            if let found = matchingTableView(in: view, forWindowRect: targetRect) {
                return found
            }
            ancestor = view.superview
        }
        return nil
    }

    static func matchingTableView(in root: NSView, forWindowRect target: NSRect) -> NSTableView? {
        guard target.width > 1, target.height > 1 else { return nil }
        var best: (table: NSTableView, excess: CGFloat)?
        var stack = [root]
        while let next = stack.popLast() {
            if next.isHidden || next.alphaValue <= 0.01 { continue }
            if let table = next as? NSTableView {
                let host: NSView = table.enclosingScrollView ?? table
                let rect = host.convert(host.bounds, to: nil)
                if matchesColumnFrame(rect, target: target) {
                    let excess = abs(rect.width - target.width) + max(0, rect.height - target.height)
                    if best == nil || excess < best!.excess {
                        best = (table, excess)
                    }
                }
                continue
            }
            for sub in next.subviews {
                stack.append(sub)
            }
        }
        return best?.table
    }

    private static func matchesColumnFrame(_ rect: NSRect, target: NSRect) -> Bool {
        guard abs(rect.minX - target.minX) <= 4,
              abs(rect.width - target.width) <= 4 else { return false }
        return rect.minY <= target.minY + 4 && rect.maxY >= target.maxY - 4
    }
}

/// In-memory scroll offset cache for macOS lists and scroll views that unmount across section
/// switches (such as opening Settings and returning via Esc or "Back to Orbit").
@MainActor
final class MacScrollPositionStore {
    static let shared = MacScrollPositionStore()

    struct Entry: Equatable {
        var offsetFromTop: CGFloat
        var selectionToken: String?
    }

    private var entries: [String: Entry] = [:]

    func entry(for key: String) -> Entry? { entries[key] }

    func save(offsetFromTop: CGFloat, selectionToken: String?, for key: String) {
        entries[key] = Entry(offsetFromTop: max(0, offsetFromTop), selectionToken: selectionToken)
    }

    /// Returns the saved scroll offset to restore for `key`, or `nil` when nothing should be
    /// applied (at top, unseen, or selection changed externally while unmounted, e.g. via ⌘K).
    func offsetToRestore(for key: String, currentSelectionToken: String?) -> CGFloat? {
        guard let entry = entries[key], entry.offsetFromTop > 0.5 else { return nil }
        if let saved = entry.selectionToken, let current = currentSelectionToken, saved != current {
            return nil
        }
        return entry.offsetFromTop
    }

    func clear() { entries.removeAll() }
}

/// Locates the `NSScrollView` backing a SwiftUI `List` or `ScrollView`, records its scroll offset
/// in `MacScrollPositionStore`, and restores it when the view remounts (yielding immediately to any
/// user scroll or selection change).
private struct MacScrollPositionHook: NSViewRepresentable {
    let key: String
    let selectionToken: String?
    var store: MacScrollPositionStore = .shared

    func makeNSView(context: Context) -> HookView {
        HookView(key: key, selectionToken: selectionToken, store: store)
    }

    func updateNSView(_ nsView: HookView, context: Context) {
        nsView.update(key: key, selectionToken: selectionToken)
    }

    static func dismantleNSView(_ nsView: HookView, coordinator: ()) {
        nsView.teardown()
    }

    final class HookView: NSView {
        private var key: String
        private var selectionToken: String?
        private let store: MacScrollPositionStore

        private weak var scrollView: NSScrollView?
        private weak var observedDocumentView: NSView?
        private var boundsObserver: NSObjectProtocol?
        private var documentFrameObserver: NSObjectProtocol?
        private var liveScrollObserver: NSObjectProtocol?

        private var pendingRestoreOffset: CGFloat?
        private var restoreDeadline: Date?
        private var awaitingAsyncPass = false
        private var isApplyingRestore = false

        init(key: String, selectionToken: String?, store: MacScrollPositionStore) {
            self.key = key
            self.selectionToken = selectionToken
            self.store = store
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used") }

        deinit {
            let nc = NotificationCenter.default
            if let boundsObserver { nc.removeObserver(boundsObserver) }
            if let documentFrameObserver { nc.removeObserver(documentFrameObserver) }
            if let liveScrollObserver { nc.removeObserver(liveScrollObserver) }
        }

        override func viewWillMove(toWindow newWindow: NSWindow?) {
            super.viewWillMove(toWindow: newWindow)
            if newWindow == nil { teardown() }
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            attachIfNeeded()
            if scrollView == nil, window != nil {
                DispatchQueue.main.async { [weak self] in self?.attachIfNeeded() }
            }
        }

        override func layout() {
            super.layout()
            attachIfNeeded()
        }

        func update(key newKey: String, selectionToken newSelection: String?) {
            if newKey != key {
                saveCurrentOffsetIfSettled()
                key = newKey
                selectionToken = newSelection
                if scrollView != nil {
                    beginRestoreForCurrentKey(resetToTopIfUnstored: true)
                }
            } else if newSelection != selectionToken {
                selectionToken = newSelection
                // Selection changed interactively (click or ↑/↓): cancel any pending mount restore
                // so `scrollTo` is never pulled back to the previous offset.
                cancelPendingRestore()
                saveCurrentOffsetIfSettled()
            }
            attachIfNeeded()
        }

        func teardown() {
            saveCurrentOffsetIfSettled()
            removeObservers()
            scrollView = nil
            observedDocumentView = nil
        }

        private func attachIfNeeded() {
            guard let window else { return }
            if let existing = scrollView, !MacHostedViewLocator.isUsable(existing, in: window) {
                removeObservers()
                scrollView = nil
                observedDocumentView = nil
            }
            if scrollView == nil {
                guard let found = MacHostedViewLocator.matchingScrollView(for: self) else { return }
                scrollView = found
                installObservers(on: found)
                beginRestoreForCurrentKey(resetToTopIfUnstored: false)
            } else if let scrollView {
                syncDocumentObserver(for: scrollView)
                if pendingRestoreOffset != nil { attemptRestore(clearingIfReached: !awaitingAsyncPass) }
            }
        }

        private func beginRestoreForCurrentKey(resetToTopIfUnstored: Bool) {
            guard let target = store.offsetToRestore(for: key, currentSelectionToken: selectionToken) else {
                cancelPendingRestore()
                if resetToTopIfUnstored, let scrollView {
                    // When switching scopes/folders in-place on a reused NSScrollView, reset to 0pt
                    // for an unseen or 0pt-saved key so the new list does not inherit the previous
                    // scope's scroll offset (unless restore was skipped for an external selection jump).
                    let existing = store.entry(for: key)
                    let skippedForSelectionJump = existing.map { $0.offsetFromTop > 0.5 } ?? false
                    if !skippedForSelectionJump {
                        isApplyingRestore = true
                        defer { isApplyingRestore = false }
                        MacScrollPositionLogic.restoreOffsetFromTop(0, in: scrollView)
                    }
                }
                return
            }
            pendingRestoreOffset = target
            restoreDeadline = Date().addingTimeInterval(2.0)
            awaitingAsyncPass = true
            attemptRestore(clearingIfReached: false)
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.awaitingAsyncPass = false
                self.attemptRestore(clearingIfReached: true)
            }
        }

        private func cancelPendingRestore() {
            pendingRestoreOffset = nil
            restoreDeadline = nil
            awaitingAsyncPass = false
        }

        private func isRestoringNow() -> Bool {
            guard pendingRestoreOffset != nil else { return false }
            if let deadline = restoreDeadline, Date() >= deadline {
                cancelPendingRestore()
                return false
            }
            return true
        }

        private func attemptRestore(clearingIfReached: Bool) {
            guard let scrollView, let target = pendingRestoreOffset else { return }
            if let deadline = restoreDeadline, Date() >= deadline {
                cancelPendingRestore()
                return
            }
            syncDocumentObserver(for: scrollView)
            isApplyingRestore = true
            defer { isApplyingRestore = false }
            let reached = MacScrollPositionLogic.restoreOffsetFromTop(target, in: scrollView)
            if reached && clearingIfReached {
                cancelPendingRestore()
            }
        }

        private func saveCurrentOffsetIfSettled() {
            guard let scrollView, !isRestoringNow() else { return }
            let offset = MacScrollPositionLogic.offsetFromTop(in: scrollView)
            store.save(offsetFromTop: offset, selectionToken: selectionToken, for: key)
        }

        private func installObservers(on scrollView: NSScrollView) {
            removeObservers()
            let nc = NotificationCenter.default
            let clip = scrollView.contentView
            clip.postsBoundsChangedNotifications = true
            boundsObserver = nc.addObserver(
                forName: NSView.boundsDidChangeNotification,
                object: clip,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.handleBoundsChanged() }
            }
            liveScrollObserver = nc.addObserver(
                forName: NSScrollView.willStartLiveScrollNotification,
                object: scrollView,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.cancelPendingRestore() }
            }
            syncDocumentObserver(for: scrollView)
        }

        private func syncDocumentObserver(for scrollView: NSScrollView) {
            let doc = scrollView.documentView
            guard doc !== observedDocumentView else { return }
            let nc = NotificationCenter.default
            if let documentFrameObserver {
                nc.removeObserver(documentFrameObserver)
                self.documentFrameObserver = nil
            }
            observedDocumentView = doc
            guard let doc else { return }
            doc.postsFrameChangedNotifications = true
            documentFrameObserver = nc.addObserver(
                forName: NSView.frameDidChangeNotification,
                object: doc,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, self.pendingRestoreOffset != nil else { return }
                    self.attemptRestore(clearingIfReached: !self.awaitingAsyncPass)
                }
            }
        }

        private func handleBoundsChanged() {
            guard !isApplyingRestore else { return }
            if isRestoringNow() {
                attemptRestore(clearingIfReached: !awaitingAsyncPass)
                return
            }
            saveCurrentOffsetIfSettled()
        }

        private func removeObservers() {
            let nc = NotificationCenter.default
            if let boundsObserver { nc.removeObserver(boundsObserver); self.boundsObserver = nil }
            if let documentFrameObserver { nc.removeObserver(documentFrameObserver); self.documentFrameObserver = nil }
            if let liveScrollObserver { nc.removeObserver(liveScrollObserver); self.liveScrollObserver = nil }
        }
    }
}
#endif

/// A horizontal `ScrollView` that forwards vertical mouse-wheel and vertical trackpad scrolls to
/// the enclosing vertical scroll view on macOS instead of stalling on the inner `NSScrollView`.
/// On iOS it is a plain horizontal `ScrollView`.
struct HorizontalScrollView<Content: View>: View {
    let showsIndicators: Bool
    let content: Content
    #if os(macOS)
    @State private var scrollBox = InnerHorizontalScrollBox()
    #endif

    init(showsIndicators: Bool = true, @ViewBuilder content: () -> Content) {
        self.showsIndicators = showsIndicators
        self.content = content()
    }

    var body: some View {
        #if os(macOS)
        ScrollView(.horizontal, showsIndicators: showsIndicators) {
            content
                .background { InnerHorizontalScrollProbe(box: scrollBox) }
        }
        .overlay { VerticalScrollWheelPassthrough(box: scrollBox) }
        #else
        ScrollView(.horizontal, showsIndicators: showsIndicators) {
            content
        }
        #endif
    }
}

#if os(iOS)
/// Adds a single window-level tap recognizer that lowers the keyboard on a tap outside any text
/// input — the iOS convention the transcript needs (a SwiftUI gesture on the `List` doesn't fire on
/// row taps). The backing view exists only to reach the `UIWindow`; the recognizer, owned by the
/// coordinator (retained for the representable's lifetime), does the work.
private struct KeyboardDismissInstaller: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> InstallerView { InstallerView(coordinator: context.coordinator) }
    func updateUIView(_ uiView: InstallerView, context: Context) {}

    /// Installs on `didMoveToWindow` — the reliable hook: the window is nil during init/makeUIView but
    /// set the moment the view joins the hierarchy. (Doing it in `updateUIView` could miss if the
    /// first update fires before the window is attached.)
    final class InstallerView: UIView {
        private let coordinator: Coordinator
        init(coordinator: Coordinator) {
            self.coordinator = coordinator
            super.init(frame: .zero)
            isUserInteractionEnabled = false   // never intercept touches itself
        }
        required init?(coder: NSCoder) { fatalError("not used") }
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if let window { coordinator.install(on: window) }
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        private static let recognizerName = "orbit.keyboardDismissTap"

        func install(on window: UIWindow) {
            // Idempotent: re-joining a window must not stack duplicate recognizers.
            if window.gestureRecognizers?.contains(where: { $0.name == Self.recognizerName }) == true { return }
            let tap = UITapGestureRecognizer(target: self, action: #selector(dismiss))
            tap.name = Self.recognizerName
            tap.cancelsTouchesInView = false   // the same tap still reaches buttons, list rows, scrolling
            tap.delegate = self
            window.addGestureRecognizer(tap)
        }

        @objc private func dismiss() {
            UIApplication.shared.sendAction(
                #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }

        // Never block another recognizer (scroll, buttons, the drawer's swipes) — only observe taps.
        func gestureRecognizer(_ g: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        // Ignore taps inside a text input (so tapping the composer field to move the cursor keeps
        // focus instead of flickering) or on a primary-action menu control (`Menu` — `+`, model
        // picker, guest attach): touch-down opens the context menu anchored to the control's
        // keyboard-up frame, so resigning first responder on touch-up collapses the keyboard out
        // from under the open menu and strands it mid-screen. Anchored popover triggers in the
        // composer toolbar (`modeMenu`) opt out via `.keepsKeyboardOpen()` for the same reason.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            // Every tap: the session search spots a press of its X with this (`BottomSearchMode`).
            SearchCloseTap.record(touch)
            var view = touch.view
            while let current = view {
                if current is UITextField || current is UITextView { return false }
                if let control = current as? UIControl, control.showsMenuAsPrimaryAction { return false }
                view = current.superview
            }
            if KeyboardKeepOpenRegion.contains(touch) { return false }
            return true
        }
    }
}

/// Tracks live views whose bounds should not trigger `KeyboardDismissInstaller` (e.g. composer
/// toolbar popovers and menus). Stored weakly so dismantling or deallocating a view cleans up
/// automatically.
private enum KeyboardKeepOpenRegion {
    private struct Entry { weak var view: UIView? }
    private static var entries: [Entry] = []

    static func register(_ view: UIView) {
        entries.removeAll { $0.view == nil || $0.view === view }
        entries.append(Entry(view: view))
    }

    static func unregister(_ view: UIView) {
        entries.removeAll { $0.view == nil || $0.view === view }
    }

    static func contains(_ touch: UITouch) -> Bool {
        entries.removeAll { $0.view == nil }
        guard let touchWindow = touch.window, let touchView = touch.view else { return false }
        for entry in entries {
            guard let region = entry.view,
                  region.window === touchWindow,
                  isVisible(region),
                  !region.bounds.isEmpty,
                  region.bounds.contains(touch.location(in: region)) else { continue }
            // Keep the match within the same presentation hierarchy so a composer occluded behind
            // a presented sheet never suppresses keyboard dismissal inside the sheet.
            if let hostView = nearestControllerView(of: region), !touchView.isDescendant(of: hostView) {
                continue
            }
            return true
        }
        return false
    }

    private static func isVisible(_ view: UIView) -> Bool {
        var current: UIView? = view
        while let v = current {
            if v.isHidden || v.alpha <= 0.01 { return false }
            current = v.superview
        }
        return true
    }

    private static func nearestControllerView(of view: UIView) -> UIView? {
        var responder: UIResponder? = view.next
        while let current = responder {
            if let vc = current as? UIViewController { return vc.view }
            responder = current.next
        }
        return nil
    }
}

private struct KeyboardKeepOpenInstaller: UIViewRepresentable {
    func makeUIView(context: Context) -> RegionView { RegionView() }
    func updateUIView(_ uiView: RegionView, context: Context) {}
    static func dismantleUIView(_ uiView: RegionView, coordinator: ()) {
        KeyboardKeepOpenRegion.unregister(uiView)
    }

    final class RegionView: UIView {
        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            backgroundColor = .clear
        }
        required init?(coder: NSCoder) { fatalError("not used") }
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil {
                KeyboardKeepOpenRegion.register(self)
            } else {
                KeyboardKeepOpenRegion.unregister(self)
            }
        }
    }
}
#endif
