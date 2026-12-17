#if os(macOS)
import AppKit
import OrbitKit
import SwiftUI

extension View {
    /// Presents a non-activating, web-aligned floating popover on macOS that opens on hover
    /// (`delay = 100ms`, `closeDelay = 140ms`) without stealing composer focus, stays open while the
    /// pointer moves across the callout arrow into the panel, and pins/toggles on click — matching
    /// web's `<Popover openOnHover>` (`src/web/src/components/ui/Popover.tsx`).
    func orbitHoverPopover<PopoverContent: View>(
        id: UUID,
        isPresented: Binding<Bool>,
        side: OrbitTooltipSide = .top,
        align: OrbitTooltipAlignment = .end,
        openDelay: TimeInterval = OrbitTooltipDefaults.controlDelay,
        closeDelay: TimeInterval = 0.14,
        @ViewBuilder content: @escaping () -> PopoverContent
    ) -> some View {
        modifier(OrbitHoverPopoverModifier(
            id: id,
            isPresented: isPresented,
            side: side,
            align: align,
            openDelay: openDelay,
            closeDelay: closeDelay,
            popoverContent: content
        ))
    }
}

// MARK: - Surface View

/// Web-aligned popover card with `OrbitTooltipArrowShape`, crisp hairline edge, soft shadow, and
/// smooth entrance zoom from the arrow tip (`src/web/src/components/ui/Floating.css`).
private struct OrbitHoverPopoverSurface<Body: View>: View {
    let bodySize: CGSize
    let side: OrbitTooltipSide
    let arrowOffset: CGFloat
    var animated: Bool = true
    let content: Body

    @Environment(\.colorScheme) private var colorScheme
    @State private var appeared: Bool

    private var cornerRadius: CGFloat { 12 }

    init(
        bodySize: CGSize,
        side: OrbitTooltipSide,
        arrowOffset: CGFloat,
        animated: Bool = true,
        @ViewBuilder content: () -> Body
    ) {
        self.bodySize = bodySize
        self.side = side
        self.arrowOffset = arrowOffset
        self.animated = animated
        self.content = content()
        _appeared = State(initialValue: !animated)
    }

    private var arrowDirection: OrbitTooltipArrowDirection { .forResolvedSide(side) }

    private var calloutSize: CGSize {
        let ah = OrbitTooltipMetrics.arrowHeight
        switch side {
        case .top, .bottom:
            return CGSize(width: bodySize.width, height: bodySize.height + ah)
        case .leading, .trailing:
            return CGSize(width: bodySize.width + ah, height: bodySize.height)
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
            return CGRect(x: arrowOffset - aw / 2, y: bodySize.height, width: aw, height: ah)
        case .bottom:
            return CGRect(x: arrowOffset - aw / 2, y: 0, width: aw, height: ah)
        case .leading:
            return CGRect(x: bodySize.width, y: arrowOffset - aw / 2, width: ah, height: aw)
        case .trailing:
            return CGRect(x: 0, y: arrowOffset - aw / 2, width: ah, height: aw)
        }
    }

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

    var body: some View {
        let borderColor = colorScheme == .dark ? Color.white.opacity(0.14) : Color.black.opacity(0.09)
        let primaryShadowColor = colorScheme == .dark ? Color.black.opacity(0.42) : Color.black.opacity(0.10)
        let secondaryShadowColor = colorScheme == .dark ? Color.black.opacity(0.22) : Color.black.opacity(0.05)

        ZStack(alignment: .topLeading) {
            // Card + rounded callout arrow composited together so the edge & shadow follow the arrow seamlessly.
            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(OrbitTokens.Palette.bgRaised)
                    .frame(width: bodySize.width, height: bodySize.height)
                    .offset(x: bubbleOrigin.x, y: bubbleOrigin.y)

                OrbitTooltipArrowShape(direction: arrowDirection)
                    .fill(OrbitTokens.Palette.bgRaised)
                    .frame(width: arrowFrame.width, height: arrowFrame.height)
                    .offset(x: arrowFrame.minX, y: arrowFrame.minY)
            }
            .frame(width: calloutSize.width, height: calloutSize.height, alignment: .topLeading)
            .compositingGroup()
            .shadow(color: borderColor, radius: 0.75, x: 0, y: 0)
            .shadow(color: primaryShadowColor, radius: 14, x: 0, y: 6)
            .shadow(color: secondaryShadowColor, radius: 3, x: 0, y: 2)

            content
                .frame(width: bodySize.width, height: bodySize.height, alignment: .topLeading)
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
                .offset(x: bubbleOrigin.x, y: bubbleOrigin.y)
        }
        .frame(width: calloutSize.width, height: calloutSize.height, alignment: .topLeading)
        .scaleEffect(appeared ? 1.0 : 0.92, anchor: zoomAnchor)
        .opacity(appeared ? 1.0 : 0.0)
        .onAppear {
            guard animated, !appeared else { return }
            if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
                appeared = true
            } else {
                withAnimation(.timingCurve(0.08, 0.82, 0.17, 1.0, duration: 0.14)) {
                    appeared = true
                }
            }
        }
    }
}

// MARK: - Non-activating Floating Panel & Container

private final class OrbitHoverPopoverPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// Hosts the popover's SwiftUI content while passing clicks in the transparent shadow margin
/// straight through to the parent window and tracking pointer hover across both the card and the
/// 12pt callout-arrow bridge back to the anchor.
private final class OrbitHoverPopoverContainerView: NSView {
    var calloutBounds: NSRect = .zero
    var bridgeBounds: NSRect = .zero
    var onHoverChange: ((Bool) -> Void)?

    private var trackingArea: NSTrackingArea?
    private let hostingView: NSHostingView<AnyView>

    init(rootView: AnyView) {
        self.hostingView = NSHostingView(rootView: rootView)
        super.init(frame: .zero)
        wantsLayer = true
        layer?.backgroundColor = NSColor.clear.cgColor
        hostingView.wantsLayer = true
        hostingView.layer?.backgroundColor = NSColor.clear.cgColor
        hostingView.translatesAutoresizingMaskIntoConstraints = false
        addSubview(hostingView)
        NSLayoutConstraint.activate([
            hostingView.leadingAnchor.constraint(equalTo: leadingAnchor),
            hostingView.trailingAnchor.constraint(equalTo: trailingAnchor),
            hostingView.topAnchor.constraint(equalTo: topAnchor),
            hostingView.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }

    override var isOpaque: Bool { false }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func update(rootView: AnyView, calloutBounds: NSRect, bridgeBounds: NSRect) {
        hostingView.rootView = rootView
        self.calloutBounds = calloutBounds
        if self.bridgeBounds != bridgeBounds {
            self.bridgeBounds = bridgeBounds
            rebuildTrackingArea()
        }
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        guard calloutBounds.contains(local) else { return nil }
        return super.hitTest(point)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        rebuildTrackingArea()
    }

    private func rebuildTrackingArea() {
        if let trackingArea {
            removeTrackingArea(trackingArea)
            self.trackingArea = nil
        }
        guard !bridgeBounds.isEmpty else { return }
        let area = NSTrackingArea(
            rect: bridgeBounds,
            options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingArea = area
    }

    override func mouseEntered(with event: NSEvent) {
        onHoverChange?(true)
    }

    override func mouseExited(with event: NSEvent) {
        onHoverChange?(false)
    }

    override func mouseMoved(with event: NSEvent) {
        onHoverChange?(true)
    }
}

// MARK: - Singleton Coordinator

@MainActor
final class OrbitHoverPopoverController {
    static let shared = OrbitHoverPopoverController()

    fileprivate struct Entry {
        let id: UUID
        weak var anchor: NSView?
        var side: OrbitTooltipSide
        var align: OrbitTooltipAlignment
        var openDelay: TimeInterval
        var closeDelay: TimeInterval
        var makeContent: () -> AnyView
        var onOpenChange: (Bool) -> Void
    }

    private var entries: [UUID: Entry] = [:]
    private(set) var activeID: UUID?
    private(set) var pinned: Bool = false
    private var isPresenting: Bool = false
    private var panelHovered: Bool = false
    private var hoveredAnchorID: UUID?
    private var openTask: Task<Void, Never>?
    private var closeTask: Task<Void, Never>?
    private var panel: OrbitHoverPopoverPanel?
    private weak var parentWindow: NSWindow?
    private var eventMonitor: Any?
    private var observers: [NSObjectProtocol] = []

    /// Exposed for `OrbitAppTests` inspection.
    var activePanel: NSPanel? { panel }
    /// Overridable pointer probe so unit tests can simulate pointer coordinates deterministically.
    var mouseLocationProvider: () -> NSPoint = { NSEvent.mouseLocation }

    fileprivate func register(_ entry: Entry) {
        entries[entry.id] = entry
        if activeID == entry.id, !isPresenting {
            refreshActiveContent(animated: false)
        }
    }

    fileprivate func unregister(id: UUID) {
        entries.removeValue(forKey: id)
        if hoveredAnchorID == id { hoveredAnchorID = nil }
        if activeID == id {
            dismiss()
        }
    }

    /// Trigger button clicked: opens pinned when closed, pins in place when open from hover,
    /// and closes when already pinned.
    func triggerClicked(id: UUID) {
        openTask?.cancel()
        openTask = nil
        closeTask?.cancel()
        closeTask = nil

        if activeID == id {
            if pinned {
                dismiss()
            } else {
                pinned = true
            }
            return
        }
        showImmediately(id: id, pinned: true, animated: true)
    }

    /// Programmatically closes the popover if `id` is currently active (for example when an action
    /// inside the popover sets `isPresented = false`).
    func dismissIfActive(id: UUID) {
        guard activeID == id else { return }
        dismiss()
    }

    /// Opens the hover popover immediately for `id` (also used by tests to exercise hover-open).
    @discardableResult
    func showImmediately(id: UUID, pinned: Bool = false, animated: Bool = true) -> OrbitTooltipPlacement? {
        guard let entry = entries[id], let anchor = entry.anchor, let window = anchor.window else {
            return nil
        }
        guard !anchor.visibleRect.isEmpty else { return nil }

        // Ensure no stray tooltip overlaps the popover.
        OrbitTooltipController.shared.hide()

        if let previousID = activeID, previousID != id {
            entries[previousID]?.onOpenChange(false)
        }

        openTask?.cancel()
        openTask = nil
        closeTask?.cancel()
        closeTask = nil

        let wasSame = (activeID == id && panel != nil && parentWindow === window)
        activeID = id
        self.pinned = pinned
        isPresenting = true
        let placement = layoutAndPresent(entry: entry, anchor: anchor, window: window,
                                         animated: animated && !wasSame, bringToFront: !wasSame)
        entry.onOpenChange(true)
        isPresenting = false
        return placement
    }

    func dismiss() {
        openTask?.cancel()
        openTask = nil
        closeTask?.cancel()
        closeTask = nil
        removeMonitors()

        let previousID = activeID
        activeID = nil
        pinned = false
        panelHovered = false

        if let panel {
            parentWindow?.removeChildWindow(panel)
            panel.orderOut(nil)
            self.panel = nil
        }
        parentWindow = nil

        if let previousID {
            entries[previousID]?.onOpenChange(false)
        }
    }

    fileprivate func anchorEntered(id: UUID) {
        hoveredAnchorID = id
        closeTask?.cancel()
        closeTask = nil

        if activeID == id {
            return
        }
        // Do not hijack a popover the user explicitly clicked to pin open.
        if activeID != nil && pinned {
            return
        }

        guard let entry = entries[id] else { return }
        // Moving directly from one hover popover to another (e.g. Plan usage ↔ Context) swaps cleanly.
        if activeID != nil && !pinned {
            showImmediately(id: id, pinned: false, animated: false)
            return
        }

        openTask?.cancel()
        let delayNanos = UInt64(max(0, entry.openDelay) * 1_000_000_000)
        openTask = Task { @MainActor [weak self] in
            if delayNanos > 0 {
                try? await Task.sleep(nanoseconds: delayNanos)
            }
            guard let self, !Task.isCancelled else { return }
            guard self.hoveredAnchorID == id else { return }
            guard let current = self.entries[id], let anchor = current.anchor,
                  self.isPointerStillInside(anchor) else {
                if self.hoveredAnchorID == id { self.hoveredAnchorID = nil }
                return
            }
            self.showImmediately(id: id, pinned: false, animated: true)
        }
    }

    fileprivate func anchorExited(id: UUID) {
        // When the floating child panel opens above the pill, its transparent shadow margin overlaps
        // the pill's top edge and AppKit fires a spurious `mouseExited` on the anchor even though
        // the pointer has not moved off the pill. Check real screen coordinates before treating it
        // as a departure.
        if activeID == id, isPointerInHoverZone(id: id) {
            return
        }
        if hoveredAnchorID == id {
            hoveredAnchorID = nil
            openTask?.cancel()
            openTask = nil
        }
        guard activeID == id, !pinned else { return }
        scheduleClose(for: id)
    }

    private func panelHoverChanged(_ inside: Bool) {
        panelHovered = inside
        guard let id = activeID else { return }
        if inside {
            closeTask?.cancel()
            closeTask = nil
            return
        }
        guard !pinned else { return }
        if isPointerInHoverZone(id: id) {
            return
        }
        scheduleClose(for: id)
    }

    private func scheduleClose(for id: UUID) {
        closeTask?.cancel()
        let delay = entries[id]?.closeDelay ?? 0.14
        let delayNanos = UInt64(max(0, delay) * 1_000_000_000)
        closeTask = Task { @MainActor [weak self] in
            if delayNanos > 0 {
                try? await Task.sleep(nanoseconds: delayNanos)
            }
            guard let self, !Task.isCancelled else { return }
            guard self.activeID == id, !self.pinned else { return }
            if self.isPointerInHoverZone(id: id) {
                return
            }
            self.dismiss()
        }
    }

    /// Authoritative screen-space check: true whenever the pointer is over the anchor pill, the
    /// popover card, or the 12pt callout-arrow bridge between them.
    func isPointerInHoverZone(id: UUID) -> Bool {
        let mouse = mouseLocationProvider()
        if let anchor = entries[id]?.anchor, let window = anchor.window, !anchor.visibleRect.isEmpty {
            let anchorScreen = window.convertToScreen(anchor.convert(anchor.visibleBounds, to: nil))
                .insetBy(dx: -2, dy: -2)
            if anchorScreen.contains(mouse) {
                return true
            }
        }
        if activeID == id, let panel, let container = panel.contentView as? OrbitHoverPopoverContainerView,
           !container.bridgeBounds.isEmpty {
            let bridgeScreen = panel.convertToScreen(container.convert(container.bridgeBounds, to: nil))
                .insetBy(dx: -2, dy: -2)
            if bridgeScreen.contains(mouse) {
                return true
            }
        }
        return false
    }

    private func refreshActiveContent(animated: Bool) {
        guard let id = activeID, let entry = entries[id],
              let anchor = entry.anchor, let window = anchor.window else { return }
        _ = layoutAndPresent(entry: entry, anchor: anchor, window: window,
                             animated: animated, bringToFront: false)
    }

    private func layoutAndPresent(
        entry: Entry,
        anchor: NSView,
        window: NSWindow,
        animated: Bool,
        bringToFront: Bool
    ) -> OrbitTooltipPlacement {
        let rawContent = entry.makeContent()
        let measurer = NSHostingController(rootView: rawContent)
        let measured = measurer.sizeThatFits(in: CGSize(width: 420, height: 800))
        let bodySize = CGSize(width: ceil(max(measured.width, 1)), height: ceil(max(measured.height, 1)))

        let anchorInWindow = anchor.convert(anchor.bounds, to: nil)
        let anchorInScreen = window.convertToScreen(anchorInWindow)
        let screenFrame = window.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? window.frame
        let containerRect = OrbitTooltipLayout.constrainingRect(windowFrame: window.frame, screenVisibleFrame: screenFrame)

        let placement = OrbitTooltipLayout.compute(
            anchorRect: anchorInScreen,
            bubbleSize: bodySize,
            preferredSide: entry.side,
            preferredAlign: entry.align,
            containerRect: containerRect
        )

        // The panel's shadow margin stops at the anchor's edge. Hanging over the footer, its faint
        // shadow pixels took the pointer from the pills under it: over Plan usage with Context open,
        // the pointer was in Context's panel, so the two closed and opened each other in turn.
        let callout = placement.calloutRect
        let insetBottom = placement.side == .top
            ? min(OrbitTooltipMetrics.shadowInsetBottom, max(0, callout.minY - anchorInScreen.maxY))
            : OrbitTooltipMetrics.shadowInsetBottom
        let insetTop = placement.side == .bottom
            ? min(OrbitTooltipMetrics.shadowInsetTop, max(0, anchorInScreen.minY - callout.maxY))
            : OrbitTooltipMetrics.shadowInsetTop
        let panelRect = NSRect(
            x: placement.panelRect.minX,
            y: callout.minY - insetBottom,
            width: placement.panelRect.width,
            height: callout.height + insetTop + insetBottom
        )

        let surface = AnyView(
            OrbitHoverPopoverSurface(
                bodySize: placement.bubbleRect.size,
                side: placement.side,
                arrowOffset: placement.arrowOffset,
                animated: animated
            ) {
                rawContent
            }
            .padding(.top, insetTop)
            .padding(.bottom, insetBottom)
            .padding(.horizontal, OrbitTooltipMetrics.shadowInsetHorizontal)
        )

        let calloutBounds = NSRect(
            x: OrbitTooltipMetrics.shadowInsetHorizontal,
            y: insetBottom,
            width: callout.width,
            height: callout.height
        )
        let panelBounds = NSRect(origin: .zero, size: panelRect.size)
        let gap = OrbitTooltipMetrics.sideGap
        var bridgeBounds: NSRect
        switch placement.side {
        case .top:
            let bridgeY = max(0, calloutBounds.minY - gap)
            bridgeBounds = NSRect(
                x: calloutBounds.minX,
                y: bridgeY,
                width: calloutBounds.width,
                height: calloutBounds.maxY - bridgeY
            )
        case .bottom:
            bridgeBounds = NSRect(
                x: calloutBounds.minX,
                y: calloutBounds.minY,
                width: calloutBounds.width,
                height: min(calloutBounds.height + gap, panelBounds.height - calloutBounds.minY)
            )
        case .leading:
            bridgeBounds = NSRect(
                x: calloutBounds.minX,
                y: calloutBounds.minY,
                width: calloutBounds.width + gap,
                height: calloutBounds.height
            )
        case .trailing:
            bridgeBounds = NSRect(
                x: max(0, calloutBounds.minX - gap),
                y: calloutBounds.minY,
                width: calloutBounds.width + gap,
                height: calloutBounds.height
            )
        }
        // Include any overlap of the anchor pill inside the panel bounds so pointer movement across
        // the pill's top shadow overlap stays continuously tracked without firing a false exit.
        let anchorInPanel = NSRect(
            x: anchorInScreen.minX - panelRect.minX,
            y: anchorInScreen.minY - panelRect.minY,
            width: anchorInScreen.width,
            height: anchorInScreen.height
        ).intersection(panelBounds)
        if !anchorInPanel.isNull && !anchorInPanel.isEmpty {
            bridgeBounds = bridgeBounds.union(anchorInPanel)
        }

        if let existing = panel, parentWindow === window,
           let containerView = existing.contentView as? OrbitHoverPopoverContainerView {
            if existing.appearance !== window.effectiveAppearance {
                existing.appearance = window.effectiveAppearance
                containerView.appearance = window.effectiveAppearance
            }
            containerView.update(rootView: surface, calloutBounds: calloutBounds, bridgeBounds: bridgeBounds)
            if existing.frame != panelRect {
                existing.setFrame(panelRect, display: true)
            }
            if bringToFront {
                existing.orderFront(nil)
            }
        } else {
            if let existing = panel {
                parentWindow?.removeChildWindow(existing)
                existing.orderOut(nil)
                self.panel = nil
            }
            let containerView = OrbitHoverPopoverContainerView(rootView: surface)
            containerView.appearance = window.effectiveAppearance
            containerView.update(rootView: surface, calloutBounds: calloutBounds, bridgeBounds: bridgeBounds)
            containerView.onHoverChange = { [weak self] inside in
                Task { @MainActor in self?.panelHoverChanged(inside) }
            }

            let newPanel = OrbitHoverPopoverPanel(
                contentRect: panelRect,
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            newPanel.isOpaque = false
            newPanel.backgroundColor = .clear
            newPanel.hasShadow = false
            newPanel.ignoresMouseEvents = false
            newPanel.hidesOnDeactivate = true
            newPanel.appearance = window.effectiveAppearance
            newPanel.contentView = containerView
            window.addChildWindow(newPanel, ordered: .above)
            newPanel.orderFront(nil)
            self.panel = newPanel
            self.parentWindow = window
            installMonitors(parentWindow: window)
        }

        return placement
    }

    private func isPointerStillInside(_ anchor: NSView) -> Bool {
        guard let window = anchor.window, window.isKeyWindow, !anchor.isHiddenOrHasHiddenAncestor else {
            return false
        }
        let visible = anchor.visibleBounds
        guard !visible.isEmpty else { return false }
        let screenRect = window.convertToScreen(anchor.convert(visible, to: nil))
        return screenRect.contains(mouseLocationProvider())
    }

    private func installMonitors(parentWindow: NSWindow) {
        removeMonitors()
        eventMonitor = NSEvent.addLocalMonitorForEvents(
            matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown, .keyDown, .mouseMoved]
        ) { [weak self] event in
            guard let self, let id = self.activeID else { return event }
            if event.type == .mouseMoved {
                if !self.pinned {
                    // If the pointer moved directly onto another hover-popover pill (e.g. Plan usage ↔ Context),
                    // swap cleanly even if the current panel's shadow margin overlaps it.
                    let mouse = self.mouseLocationProvider()
                    for (otherID, other) in self.entries where otherID != id {
                        if let anchor = other.anchor, let win = anchor.window,
                           win === parentWindow, !anchor.visibleRect.isEmpty {
                            let rect = win.convertToScreen(anchor.convert(anchor.visibleBounds, to: nil))
                            if rect.contains(mouse) {
                                self.showImmediately(id: otherID, pinned: false, animated: false)
                                return event
                            }
                        }
                    }
                    if self.isPointerInHoverZone(id: id) {
                        self.closeTask?.cancel()
                        self.closeTask = nil
                    } else if self.closeTask == nil {
                        self.scheduleClose(for: id)
                    }
                }
                return event
            }
            if event.type == .keyDown {
                // Escape closes the popover; every other key passes straight through to the composer.
                if event.keyCode == 53 {
                    self.dismiss()
                    return nil
                }
                return event
            }
            // Clicks inside the popover panel itself go straight to its buttons.
            if let panel = self.panel, event.window === panel,
               let container = panel.contentView as? OrbitHoverPopoverContainerView,
               container.calloutBounds.contains(event.locationInWindow) {
                return event
            }
            // Clicks on the anchor let its button handler pin or toggle cleanly.
            if let anchor = self.entries[id]?.anchor, let win = anchor.window, event.window === win {
                let ptInAnchor = anchor.convert(event.locationInWindow, from: nil)
                if anchor.bounds.contains(ptInAnchor) {
                    return event
                }
            }
            // Click outside: dismiss without swallowing the event so Send / other buttons work on first click.
            self.dismiss()
            return event
        }

        let nc = NotificationCenter.default
        let close: @Sendable (Notification) -> Void = { [weak self] _ in
            Task { @MainActor in self?.dismiss() }
        }
        let windowNames: [Notification.Name] = [
            NSWindow.didResignKeyNotification,
            NSWindow.willMoveNotification,
            NSWindow.didResizeNotification,
            NSWindow.willMiniaturizeNotification,
            NSWindow.willCloseNotification,
        ]
        for name in windowNames {
            observers.append(nc.addObserver(forName: name, object: parentWindow, queue: .main, using: close))
        }
        observers.append(nc.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: .main, using: close))
        observers.append(nc.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main, using: close))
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

// MARK: - SwiftUI Modifier & Anchor Representable

private struct OrbitHoverPopoverModifier<PopoverContent: View>: ViewModifier {
    let id: UUID
    @Binding var isPresented: Bool
    let side: OrbitTooltipSide
    let align: OrbitTooltipAlignment
    let openDelay: TimeInterval
    let closeDelay: TimeInterval
    let popoverContent: () -> PopoverContent

    func body(content: Content) -> some View {
        content
            .background(
                OrbitHoverPopoverAnchorRepresentable(
                    id: id,
                    isPresented: $isPresented,
                    side: side,
                    align: align,
                    openDelay: openDelay,
                    closeDelay: closeDelay,
                    makeContent: { AnyView(popoverContent()) }
                )
            )
            .onChange(of: isPresented) { _, presented in
                if !presented {
                    OrbitHoverPopoverController.shared.dismissIfActive(id: id)
                }
            }
    }
}

private struct OrbitHoverPopoverAnchorRepresentable: NSViewRepresentable {
    let id: UUID
    @Binding var isPresented: Bool
    let side: OrbitTooltipSide
    let align: OrbitTooltipAlignment
    let openDelay: TimeInterval
    let closeDelay: TimeInterval
    let makeContent: () -> AnyView

    func makeNSView(context: Context) -> OrbitHoverPopoverAnchorView {
        OrbitHoverPopoverAnchorView(id: id)
    }

    func updateNSView(_ nsView: OrbitHoverPopoverAnchorView, context: Context) {
        let binding = $isPresented
        OrbitHoverPopoverController.shared.register(
            OrbitHoverPopoverController.Entry(
                id: id,
                anchor: nsView,
                side: side,
                align: align,
                openDelay: openDelay,
                closeDelay: closeDelay,
                makeContent: makeContent,
                onOpenChange: { open in
                    if binding.wrappedValue != open {
                        binding.wrappedValue = open
                    }
                }
            )
        )
    }

    static func dismantleNSView(_ nsView: OrbitHoverPopoverAnchorView, coordinator: ()) {
        OrbitHoverPopoverController.shared.unregister(id: nsView.popoverID)
    }
}

/// Hit-test-transparent anchor placed behind a hover-popover trigger to supply exact screen geometry
/// and track mouse enter/exit via `NSTrackingArea`.
private extension NSView {
    /// The part of the view on screen. `visibleRect` alone can be the whole window for an anchor
    /// SwiftUI hosts (measured on the Mac): read as the pill, it put the pointer on Plan usage and
    /// Context at once, and every mouse move swapped one popover for the other.
    var visibleBounds: NSRect { visibleRect.intersection(bounds) }
}

final class OrbitHoverPopoverAnchorView: NSView {
    let popoverID: UUID
    private var trackingArea: NSTrackingArea?

    init(id: UUID) {
        self.popoverID = id
        super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        // Over the pill's own bounds, rebuilt as they change, not `.inVisibleRect` (see visibleBounds).
        if let trackingArea { removeTrackingArea(trackingArea) }
        let area = NSTrackingArea(
            rect: visibleBounds,
            options: [.mouseEnteredAndExited, .activeInKeyWindow],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingArea = area
    }

    override func mouseEntered(with event: NSEvent) {
        OrbitHoverPopoverController.shared.anchorEntered(id: popoverID)
    }

    override func mouseExited(with event: NSEvent) {
        OrbitHoverPopoverController.shared.anchorExited(id: popoverID)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil {
            OrbitHoverPopoverController.shared.unregister(id: popoverID)
        }
    }
}
#endif
