import SwiftUI
import OrbitKit
#if os(macOS)
import AppKit
#endif

extension View {
    #if os(macOS)
    /// Replaces SwiftUI's native macOS `.help(_:)` with Orbit's web-aligned tooltip
    /// (`src/web/src/components/ui/Tooltip.tsx` + `Floating.css`) while keeping VoiceOver
    /// `.accessibilityHint`. Every existing `.help(...)` site in `OrbitApp` automatically
    /// adopts the web callout style and timing.
    func help(_ text: String) -> some View {
        orbitTooltip(text)
    }

    /// StringProtocol overload so substrings/slices also route through the Orbit tooltip
    /// instead of falling back to AppKit's native grey system tooltip.
    func help<S: StringProtocol>(_ text: S) -> some View {
        orbitTooltip(String(text))
    }
    #endif

    /// Attaches an Orbit web-aligned tooltip on macOS (falling back to `.help` on iOS/iPadOS).
    @ViewBuilder
    func orbitTooltip(
        _ text: String,
        side: OrbitTooltipSide = .top,
        align: OrbitTooltipAlignment = .center,
        delay: TimeInterval = OrbitTooltipDefaults.controlDelay,
        wide: Bool = false,
        mono: Bool = false
    ) -> some View {
        #if os(macOS)
        modifier(OrbitTooltipModifier(
            config: OrbitTooltipConfig(
                text: text,
                side: side,
                align: align,
                delay: delay,
                wide: wide,
                mono: mono
            )
        ))
        #else
        self.help(text)
        #endif
    }
}

#if os(macOS)

struct OrbitTooltipConfig: Equatable, Sendable {
    var text: String
    var side: OrbitTooltipSide = .top
    var align: OrbitTooltipAlignment = .center
    var delay: TimeInterval = OrbitTooltipDefaults.controlDelay
    var wide: Bool = false
    var mono: Bool = false

    var maxWidth: CGFloat {
        wide ? OrbitTooltipDefaults.wideMaxWidth : OrbitTooltipDefaults.maxWidth
    }

    var isEmpty: Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

// MARK: - Rounded Arrow Shape & Surface View

/// Exact Ant Design / web Orbit rounded callout arrow (`Floating.css:73`).
/// Draws a 1pt tuck into the attached bubble edge; composited inside `.compositingGroup()` with the
/// bubble at opaque fill before applying opacity/shadow so there is zero seam and zero alpha doubling.
struct OrbitTooltipArrowShape: Shape {
    let direction: OrbitTooltipArrowDirection

    func path(in rect: CGRect) -> Path {
        // Canonical path points UP in (0...16, 0...8) with base at y=8 and 1pt tuck to y=9.
        var up = Path()
        up.move(to: CGPoint(x: 0, y: 9))
        up.addLine(to: CGPoint(x: 0, y: 8))
        // Left concave fillet: A 4 4 0 0 0 2.828427 6.828427 (center (0, 4), 90° -> 45°).
        up.addArc(
            center: CGPoint(x: 0, y: 4),
            radius: 4,
            startAngle: .degrees(90),
            endAngle: .degrees(45),
            clockwise: true
        )
        up.addLine(to: CGPoint(x: 6.585786437626905, y: 3.0710678118654755))
        // Rounded tip: A 2 2 0 0 1 9.414214 3.071068 (center (8, 4.485281), 225° -> 315°).
        up.addArc(
            center: CGPoint(x: 8, y: 4.48528137423857),
            radius: 2,
            startAngle: .degrees(225),
            endAngle: .degrees(315),
            clockwise: false
        )
        up.addLine(to: CGPoint(x: 13.17157287525381, y: 6.82842712474619))
        // Right concave fillet: A 4 4 0 0 0 16 8 (center (16, 4), 135° -> 90°).
        up.addArc(
            center: CGPoint(x: 16, y: 4),
            radius: 4,
            startAngle: .degrees(135),
            endAngle: .degrees(90),
            clockwise: true
        )
        up.addLine(to: CGPoint(x: 16, y: 9))
        up.closeSubpath()

        let transform: CGAffineTransform
        switch direction {
        case .up:
            transform = .identity
        case .down:
            // (x, y) -> (x, 8 - y)
            transform = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: 8)
        case .left:
            // (x, y) -> (y, 16 - x)
            transform = CGAffineTransform(a: 0, b: -1, c: 1, d: 0, tx: 0, ty: 16)
        case .right:
            // (x, y) -> (8 - y, x)
            transform = CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: 8, ty: 0)
        }
        return up.applying(transform)
    }
}

/// The tooltip's text content layout, shared between size measurement and final rendering.
/// Does not apply a greedy `maxWidth` frame so short strings hug their intrinsic width while
/// longer strings wrap within the width proposed by `sizeThatFits(in:)` or `OrbitTooltipSurface`.
struct OrbitTooltipTextContent: View {
    let text: String
    let mono: Bool

    var body: some View {
        Text(text)
            .font(mono
                  ? .system(size: OrbitTooltipMetrics.monoFontSize, design: .monospaced)
                  : .system(size: OrbitTooltipMetrics.fontSize))
            .lineSpacing(OrbitTooltipMetrics.lineSpacing)
            .foregroundStyle(Color.white)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, OrbitTooltipMetrics.paddingHorizontal)
            .padding(.vertical, OrbitTooltipMetrics.paddingVertical)
            .frame(minHeight: OrbitTooltipMetrics.minHeight, alignment: .leading)
    }
}

/// Complete rendered tooltip surface (bubble + rounded arrow + unified shadow + entrance zoom).
struct OrbitTooltipSurface: View {
    let text: String
    let bubbleSize: CGSize
    let side: OrbitTooltipSide
    let arrowOffset: CGFloat
    let mono: Bool
    var animated: Bool = true

    @Environment(\.colorScheme) private var colorScheme
    @State private var appeared: Bool

    private static let darkFillColor = Color(
        red: Double((OrbitTooltipMetrics.darkFillHex >> 16) & 0xFF) / 255.0,
        green: Double((OrbitTooltipMetrics.darkFillHex >> 8) & 0xFF) / 255.0,
        blue: Double(OrbitTooltipMetrics.darkFillHex & 0xFF) / 255.0
    )

    init(
        text: String,
        bubbleSize: CGSize,
        side: OrbitTooltipSide,
        arrowOffset: CGFloat,
        mono: Bool = false,
        animated: Bool = true
    ) {
        self.text = text
        self.bubbleSize = bubbleSize
        self.side = side
        self.arrowOffset = arrowOffset
        self.mono = mono
        self.animated = animated
        _appeared = State(initialValue: !animated)
    }

    private var arrowDirection: OrbitTooltipArrowDirection { .forResolvedSide(side) }

    private var calloutSize: CGSize {
        let ah = OrbitTooltipMetrics.arrowHeight
        switch side {
        case .top, .bottom:
            return CGSize(width: bubbleSize.width, height: bubbleSize.height + ah)
        case .leading, .trailing:
            return CGSize(width: bubbleSize.width + ah, height: bubbleSize.height)
        }
    }

    private var bubbleOrigin: CGPoint {
        switch side {
        case .top, .leading: return .zero
        case .bottom: return CGPoint(x: 0, y: OrbitTooltipMetrics.arrowHeight)
        case .trailing: return CGPoint(x: OrbitTooltipMetrics.arrowHeight, y: 0)
        }
    }

    private var arrowFrame: CGRect {
        let aw = OrbitTooltipMetrics.arrowWidth
        let ah = OrbitTooltipMetrics.arrowHeight
        switch side {
        case .top:
            return CGRect(x: arrowOffset - aw / 2, y: bubbleSize.height, width: aw, height: ah)
        case .bottom:
            return CGRect(x: arrowOffset - aw / 2, y: 0, width: aw, height: ah)
        case .leading:
            return CGRect(x: bubbleSize.width, y: arrowOffset - aw / 2, width: ah, height: aw)
        case .trailing:
            return CGRect(x: 0, y: arrowOffset - aw / 2, width: ah, height: aw)
        }
    }

    /// Transform anchor at the arrow tip, matching web `Floating.css:118-124`.
    private var zoomAnchor: UnitPoint {
        let w = max(calloutSize.width, 1)
        let h = max(calloutSize.height, 1)
        switch side {
        case .top: return UnitPoint(x: arrowOffset / w, y: 1)
        case .bottom: return UnitPoint(x: arrowOffset / w, y: 0)
        case .leading: return UnitPoint(x: 1, y: arrowOffset / h)
        case .trailing: return UnitPoint(x: 0, y: arrowOffset / h)
        }
    }

    private var fillBaseColor: Color {
        colorScheme == .dark ? Self.darkFillColor : Color.black
    }

    private var fillOpacity: Double {
        colorScheme == .dark ? 1.0 : OrbitTooltipMetrics.lightOpacity
    }

    var body: some View {
        let primaryShadowColor = colorScheme == .dark ? Color.black.opacity(0.28) : Color.black.opacity(0.08)
        let primaryShadowRadius: CGFloat = colorScheme == .dark ? 12 : 14
        let primaryShadowY: CGFloat = colorScheme == .dark ? 6 : 8
        let secondaryShadowColor = colorScheme == .dark ? Color.black.opacity(0.14) : Color.black.opacity(0.04)

        ZStack(alignment: .topLeading) {
            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: OrbitTooltipMetrics.cornerRadius, style: .continuous)
                    .fill(fillBaseColor)
                    .frame(width: bubbleSize.width, height: bubbleSize.height)
                    .offset(x: bubbleOrigin.x, y: bubbleOrigin.y)

                OrbitTooltipArrowShape(direction: arrowDirection)
                    .fill(fillBaseColor)
                    .frame(width: arrowFrame.width, height: arrowFrame.height)
                    .offset(x: arrowFrame.minX, y: arrowFrame.minY)
            }
            .frame(width: calloutSize.width, height: calloutSize.height, alignment: .topLeading)
            .compositingGroup()
            .opacity(fillOpacity)
            .shadow(color: primaryShadowColor, radius: primaryShadowRadius, x: 0, y: primaryShadowY)
            .shadow(color: secondaryShadowColor, radius: 3, x: 0, y: 2)

            OrbitTooltipTextContent(text: text, mono: mono)
                .frame(width: bubbleSize.width, height: bubbleSize.height, alignment: .leading)
                .offset(x: bubbleOrigin.x, y: bubbleOrigin.y)
        }
        .frame(width: calloutSize.width, height: calloutSize.height, alignment: .topLeading)
        .scaleEffect(appeared ? 1.0 : 0.85, anchor: zoomAnchor)
        .opacity(appeared ? 1.0 : 0.0)
        .onAppear {
            guard animated, !appeared else { return }
            if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
                appeared = true
            } else {
                withAnimation(.timingCurve(0.08, 0.82, 0.17, 1.0, duration: OrbitTooltipMetrics.motionDuration)) {
                    appeared = true
                }
            }
        }
    }
}

// MARK: - Non-activating Floating Tooltip Panel & Controller

private final class OrbitTooltipPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// Singleton macOS tooltip coordinator. Guarantees at most one tooltip is visible at a time,
/// resolves nested triggers to the deepest hovered view, measures and places the panel within
/// the parent window / screen bounds, and dismisses cleanly on clicks, scrolls, key presses,
/// menus, or window changes.
@MainActor
final class OrbitTooltipController {
    static let shared = OrbitTooltipController()

    private struct HoverEntry {
        weak var view: NSView?
        var config: OrbitTooltipConfig
    }

    private var hovered: [HoverEntry] = []
    private weak var pendingAnchor: NSView?
    private weak var activeAnchor: NSView?
    private weak var parentWindow: NSWindow?
    private var activeConfig: OrbitTooltipConfig?
    private var showTask: Task<Void, Never>?
    private var panel: OrbitTooltipPanel?
    private var eventMonitor: Any?
    private var observers: [NSObjectProtocol] = []

    /// Exposed for `OrbitAppTests` inspection.
    var activePanel: NSPanel? { panel }
    var activeText: String? { activeConfig?.text }

    /// Fast-path check so inactive tooltip anchors skip spawning main-actor tasks or mutating hover
    /// tables on config updates and list row recycling.
    func isTracking(_ anchor: NSView) -> Bool {
        activeAnchor === anchor || pendingAnchor === anchor || hovered.contains { $0.view === anchor }
    }

    func pointerEntered(anchor: NSView, config: OrbitTooltipConfig) {
        guard !isSuppressedByMenu(for: anchor) else { return }
        pruneDeadEntries()
        if let idx = hovered.firstIndex(where: { $0.view === anchor }) {
            hovered[idx].config = config
        } else {
            hovered.append(HoverEntry(view: anchor, config: config))
        }
        reconcileHovered()
    }

    func pointerExited(anchor: NSView) {
        hovered.removeAll { $0.view == nil || $0.view === anchor }
        if activeAnchor === anchor || pendingAnchor === anchor {
            reconcileHovered()
        }
    }

    func anchorUpdated(_ anchor: NSView, config: OrbitTooltipConfig) {
        if let idx = hovered.firstIndex(where: { $0.view === anchor }) {
            hovered[idx].config = config
        }
        if activeAnchor === anchor {
            if config.isEmpty {
                dismissPanelOnly()
            } else if config != activeConfig {
                showImmediately(for: anchor, config: config, animated: false)
            }
        } else if pendingAnchor === anchor {
            if config.isEmpty {
                cancelPending()
                reconcileHovered()
            } else {
                scheduleShow(for: anchor, config: config)
            }
        }
    }

    func anchorRemoved(_ anchor: NSView) {
        hovered.removeAll { $0.view == nil || $0.view === anchor }
        if activeAnchor === anchor || pendingAnchor === anchor {
            dismissPanelOnly()
            reconcileHovered()
        }
    }

    /// Dismisses any visible or pending tooltip and forgets current hover tracking
    /// (used on clicks, scrolls, key presses, menu opening, and window deactivation).
    func hide() {
        hovered.removeAll()
        dismissPanelOnly()
    }

    private func dismissPanelOnly() {
        cancelPending()
        removeMonitors()
        if let panel {
            parentWindow?.removeChildWindow(panel)
            panel.orderOut(nil)
            self.panel = nil
        }
        activeAnchor = nil
        activeConfig = nil
        parentWindow = nil
    }

    /// Measures the exact bubble body size for `config` (exposed for unit tests).
    static func measureBubbleSize(for config: OrbitTooltipConfig) -> CGSize {
        let content = OrbitTooltipTextContent(text: config.text, mono: config.mono)
        let controller = NSHostingController(rootView: content)
        let measured = controller.sizeThatFits(in: CGSize(width: config.maxWidth, height: 1000))
        return CGSize(
            width: ceil(min(max(measured.width, 1), config.maxWidth)),
            height: ceil(max(measured.height, OrbitTooltipMetrics.minHeight))
        )
    }

    /// Shows the tooltip immediately for `anchor` (used both by the delay timer and by snapshot tests).
    @discardableResult
    func showImmediately(for anchor: NSView, config: OrbitTooltipConfig, animated: Bool = true) -> OrbitTooltipPlacement? {
        guard !config.isEmpty, let window = anchor.window, !isSuppressedByMenu(for: anchor) else {
            dismissPanelOnly()
            return nil
        }

        let visibleInView = anchor.visibleRect
        guard !visibleInView.isEmpty else {
            dismissPanelOnly()
            return nil
        }
        let anchorInWindow = anchor.convert(anchor.bounds, to: nil)
        let anchorInScreen = window.convertToScreen(anchorInWindow)

        let screenFrame = window.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? window.frame
        let container = OrbitTooltipLayout.constrainingRect(windowFrame: window.frame, screenVisibleFrame: screenFrame)
        let bubbleSize = Self.measureBubbleSize(for: config)
        let placement = OrbitTooltipLayout.compute(
            anchorRect: anchorInScreen,
            bubbleSize: bubbleSize,
            preferredSide: config.side,
            preferredAlign: config.align,
            containerRect: container
        )

        let surface = OrbitTooltipSurface(
            text: config.text,
            bubbleSize: placement.bubbleRect.size,
            side: placement.side,
            arrowOffset: placement.arrowOffset,
            mono: config.mono,
            animated: animated
        )
        .padding(.top, OrbitTooltipMetrics.shadowInsetTop)
        .padding(.bottom, OrbitTooltipMetrics.shadowInsetBottom)
        .padding(.horizontal, OrbitTooltipMetrics.shadowInsetHorizontal)

        let hosting = NSHostingView(rootView: surface)
        hosting.appearance = window.effectiveAppearance

        if let existing = panel, parentWindow === window {
            existing.appearance = window.effectiveAppearance
            existing.contentView = hosting
            existing.setFrame(placement.panelRect, display: true)
            existing.orderFront(nil)
        } else {
            dismissPanelOnly()
            let newPanel = OrbitTooltipPanel(
                contentRect: placement.panelRect,
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            newPanel.isOpaque = false
            newPanel.backgroundColor = .clear
            newPanel.hasShadow = false
            newPanel.ignoresMouseEvents = true
            newPanel.hidesOnDeactivate = true
            newPanel.appearance = window.effectiveAppearance
            newPanel.contentView = hosting
            window.addChildWindow(newPanel, ordered: .above)
            newPanel.orderFront(nil)
            self.panel = newPanel
            self.parentWindow = window
            installMonitors(parentWindow: window)
        }

        activeAnchor = anchor
        activeConfig = config
        pendingAnchor = nil
        return placement
    }

    // MARK: - Private

    /// Tooltips on the main window stay silent while a floating `OrbitMenu` is open, matching
    /// native `NSMenu` and web `Menu` (so hovering adjacent header buttons never covers the menu).
    private func isSuppressedByMenu(for anchor: NSView) -> Bool {
        MacOrbitMenuController.isAnyMenuOpen && !MacOrbitMenuController.owns(window: anchor.window)
    }

    private func pruneDeadEntries() {
        hovered.removeAll { $0.view == nil || $0.view?.window == nil }
    }

    /// Picks the deepest (innermost) non-empty hovered anchor so nested tooltips resolve deterministically.
    private func preferredHoveredEntry() -> (NSView, OrbitTooltipConfig)? {
        pruneDeadEntries()
        let candidates = hovered.compactMap { entry -> (NSView, OrbitTooltipConfig)? in
            guard let view = entry.view, !entry.config.isEmpty else { return nil }
            return (view, entry.config)
        }
        guard !candidates.isEmpty else { return nil }
        var winner = candidates[0]
        for candidate in candidates.dropFirst() {
            if candidate.0.isDescendant(of: winner.0) {
                winner = candidate
            } else if !winner.0.isDescendant(of: candidate.0) {
                // Unrelated views: prefer the most recently entered.
                winner = candidate
            }
        }
        return winner
    }

    private func reconcileHovered() {
        guard let (target, config) = preferredHoveredEntry() else {
            dismissPanelOnly()
            return
        }
        if activeAnchor === target {
            if activeConfig != config {
                showImmediately(for: target, config: config, animated: false)
            }
            return
        }
        if pendingAnchor === target {
            return
        }
        if panel != nil {
            dismissPanelOnly()
        }
        scheduleShow(for: target, config: config)
    }

    private func cancelPending() {
        showTask?.cancel()
        showTask = nil
        pendingAnchor = nil
    }

    private func scheduleShow(for anchor: NSView, config: OrbitTooltipConfig) {
        cancelPending()
        pendingAnchor = anchor
        if let window = anchor.window {
            installMonitors(parentWindow: window)
        }
        let delayNanos = UInt64(max(0, config.delay) * 1_000_000_000)
        showTask = Task { @MainActor [weak self, weak anchor] in
            if delayNanos > 0 {
                try? await Task.sleep(nanoseconds: delayNanos)
            }
            guard let self, let anchor, !Task.isCancelled else { return }
            guard self.pendingAnchor === anchor else { return }
            guard self.isPointerStillInside(anchor), !self.isSuppressedByMenu(for: anchor) else {
                self.hovered.removeAll { $0.view === anchor }
                self.cancelPending()
                return
            }
            let latestConfig = self.hovered.first(where: { $0.view === anchor })?.config ?? config
            self.showImmediately(for: anchor, config: latestConfig, animated: true)
        }
    }

    private func isPointerStillInside(_ anchor: NSView) -> Bool {
        guard let window = anchor.window, window.isKeyWindow, !anchor.isHiddenOrHasHiddenAncestor else {
            return false
        }
        let visible = anchor.visibleRect
        guard !visible.isEmpty else { return false }
        let screenRect = window.convertToScreen(anchor.convert(visible, to: nil))
        return screenRect.contains(NSEvent.mouseLocation)
    }

    private func installMonitors(parentWindow: NSWindow) {
        removeMonitors()
        eventMonitor = NSEvent.addLocalMonitorForEvents(
            matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel, .keyDown]
        ) { [weak self] event in
            self?.hide()
            return event
        }

        let nc = NotificationCenter.default
        let dismiss: @Sendable (Notification) -> Void = { [weak self] _ in
            Task { @MainActor in self?.hide() }
        }
        let windowNames: [Notification.Name] = [
            NSWindow.didResignKeyNotification,
            NSWindow.willMoveNotification,
            NSWindow.didResizeNotification,
            NSWindow.willMiniaturizeNotification,
            NSWindow.willCloseNotification,
        ]
        for name in windowNames {
            observers.append(nc.addObserver(forName: name, object: parentWindow, queue: .main, using: dismiss))
        }
        observers.append(nc.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: .main, using: dismiss))
        observers.append(nc.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main, using: dismiss))
    }

    private func removeMonitors() {
        if let monitor = eventMonitor {
            NSEvent.removeMonitor(monitor)
            eventMonitor = nil
        }
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
        observers.removeAll()
    }
}

// MARK: - SwiftUI Modifier & Transparent Tracking Anchor

private struct OrbitTooltipModifier: ViewModifier {
    let config: OrbitTooltipConfig

    func body(content: Content) -> some View {
        content
            .background(OrbitTooltipAnchorRepresentable(config: config))
            .accessibilityHint(config.text)
    }
}

private struct OrbitTooltipAnchorRepresentable: NSViewRepresentable {
    let config: OrbitTooltipConfig

    func makeNSView(context: Context) -> OrbitTooltipTrackerView {
        OrbitTooltipTrackerView(config: config)
    }

    func updateNSView(_ nsView: OrbitTooltipTrackerView, context: Context) {
        nsView.update(config: config)
    }
}

/// Hit-test-transparent `NSView` placed behind any view with `.help(...)` / `.orbitTooltip(...)`.
/// Uses `NSTrackingArea` (independent of SwiftUI's `.onHover`) so it never conflicts with existing
/// row/button hover handlers, works on disabled controls and `Menu` triggers, and supplies the
/// exact screen frame for pixel-accurate tooltip placement.
final class OrbitTooltipTrackerView: NSView {
    private var config: OrbitTooltipConfig
    private var trackingArea: NSTrackingArea?

    init(config: OrbitTooltipConfig) {
        self.config = config
        super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func update(config: OrbitTooltipConfig) {
        guard self.config != config else { return }
        let wasEmpty = self.config.isEmpty
        self.config = config
        if wasEmpty != config.isEmpty {
            syncTrackingArea()
        }
        guard OrbitTooltipController.shared.isTracking(self) else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            OrbitTooltipController.shared.anchorUpdated(self, config: config)
        }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        syncTrackingArea()
    }

    /// Installs the `.inVisibleRect` tracking area at most once while non-empty and removes it when
    /// empty, avoiding destroying and recreating tracking rects across every scroll/resize pass.
    private func syncTrackingArea() {
        if config.isEmpty {
            if let trackingArea {
                removeTrackingArea(trackingArea)
                self.trackingArea = nil
            }
            return
        }
        guard trackingArea == nil else { return }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingArea = area
    }

    override func mouseEntered(with event: NSEvent) {
        guard !config.isEmpty else { return }
        OrbitTooltipController.shared.pointerEntered(anchor: self, config: config)
    }

    override func mouseExited(with event: NSEvent) {
        guard OrbitTooltipController.shared.isTracking(self) else { return }
        OrbitTooltipController.shared.pointerExited(anchor: self)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil, OrbitTooltipController.shared.isTracking(self) {
            OrbitTooltipController.shared.anchorRemoved(self)
        }
    }
}

#endif
