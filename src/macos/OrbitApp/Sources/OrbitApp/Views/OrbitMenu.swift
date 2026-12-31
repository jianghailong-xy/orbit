import SwiftUI
import OrbitKit
#if os(macOS)
import AppKit
#endif

// MARK: - Cross-Platform Declarative Menu Model

enum OrbitMenuSide {
    case bottom
    case top
}

enum OrbitMenuAlign {
    case leading
    case trailing
    case center
}

enum OrbitMenuTone: Equatable {
    case `default`
    case secondary
    case quiet
    case ok
    case warning
    case bad
    case brand
}

enum OrbitMenuIcon {
    case system(String, tone: OrbitMenuTone = .default)
    case dot(OrbitMenuTone)
    case colorDot(Color)
    case image(Image)
    case vectorPath(String, tone: OrbitMenuTone = .default)
    case avatar(photo: PlatformImage?, name: String?, diameter: CGFloat = 36)
    /// A team's square mark, in an avatar's place.
    case team(AccountSummary)
}

enum OrbitMenuTrailing: Equatable {
    case text(String, tone: OrbitMenuTone = .quiet)
    case status(String, tone: OrbitMenuTone)
    case trailingDot(OrbitMenuTone, label: String? = nil)
    case badge(String, tone: OrbitMenuTone = .quiet)
    /// How many answers wait on the person there, amber.
    case waiting(Int)
    /// Web `.scope-menu-check`: fixed-width trailing checkmark in `--text-2` (`12pt`), keeping
    /// normal row ink and background rather than a blue selection pill. Always reserves its width
    /// so switching selection never resizes the menu.
    case check(Bool)
    /// Web `.scope-menu-value` with a swatch dot: colored dot + truncated quiet label (e.g. the
    /// active tag shown beside `Filter by Tag`).
    case colorDotText(Color, String)
}

/// One node in an `OrbitMenu`: an action row, a cascading submenu, a section (with optional header
/// and automatic inset dividers between adjacent sections), or an explicit divider.
enum OrbitMenuNode {
    case action(OrbitMenuAction)
    case submenu(OrbitMenuSubmenu)
    case section(header: String?, headerImage: Image? = nil, items: [OrbitMenuNode])
    case divider
}

struct OrbitMenuAction {
    let id: String?
    let title: String
    let boldTitle: Bool
    let subtitle: String?
    let subtitleTone: OrbitMenuTone
    let icon: OrbitMenuIcon?
    let role: ButtonRole?
    let disabled: Bool
    let selected: Bool
    let checked: Bool?
    let trailing: OrbitMenuTrailing?
    let minHeight: CGFloat?
    let closeOnSelect: Bool
    let indented: Bool
    /// The web draws this row's mark inside its label (`.tp-account-machine-os`): a 16pt box, 8pt before the title,
    /// instead of the shared 18pt slot and 12pt gap.
    let iconInLabel: Bool
    let action: () -> Void

    init(
        _ title: String,
        id: String? = nil,
        boldTitle: Bool = false,
        subtitle: String? = nil,
        subtitleTone: OrbitMenuTone = .quiet,
        systemImage: String? = nil,
        icon: OrbitMenuIcon? = nil,
        role: ButtonRole? = nil,
        disabled: Bool = false,
        selected: Bool = false,
        checked: Bool? = nil,
        trailing: OrbitMenuTrailing? = nil,
        minHeight: CGFloat? = nil,
        closeOnSelect: Bool = true,
        indented: Bool = false,
        iconInLabel: Bool = false,
        action: @escaping () -> Void
    ) {
        self.id = id
        self.title = title
        self.boldTitle = boldTitle
        self.subtitle = subtitle
        self.subtitleTone = subtitleTone
        self.icon = icon ?? systemImage.map { .system($0) }
        self.role = role
        self.disabled = disabled
        self.selected = selected
        self.checked = checked
        self.trailing = trailing
        self.minHeight = minHeight
        self.closeOnSelect = closeOnSelect
        self.indented = indented
        self.iconInLabel = iconInLabel
        self.action = action
    }
}

struct OrbitMenuSubmenu {
    let id: String?
    let title: String
    let subtitle: String?
    let icon: OrbitMenuIcon?
    let disabled: Bool
    let selected: Bool
    let trailing: OrbitMenuTrailing?
    let maxWidth: CGFloat
    let wrapLabels: Bool
    let children: () -> [OrbitMenuNode]

    init(
        _ title: String,
        id: String? = nil,
        subtitle: String? = nil,
        systemImage: String? = nil,
        icon: OrbitMenuIcon? = nil,
        disabled: Bool = false,
        selected: Bool = false,
        trailing: OrbitMenuTrailing? = nil,
        maxWidth: CGFloat = 320,
        wrapLabels: Bool = false,
        @OrbitMenuBuilder children: @escaping () -> [OrbitMenuNode]
    ) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.icon = icon ?? systemImage.map { .system($0) }
        self.disabled = disabled
        self.selected = selected
        self.trailing = trailing
        self.maxWidth = maxWidth
        self.wrapLabels = wrapLabels
        self.children = children
    }
}

struct OrbitMenuSection {
    let header: String?
    let headerImage: Image?
    let items: [OrbitMenuNode]

    init(_ header: String? = nil, headerImage: Image? = nil, @OrbitMenuBuilder content: () -> [OrbitMenuNode]) {
        self.header = header
        self.headerImage = headerImage
        self.items = content()
    }
}

struct OrbitMenuDivider {
    init() {}
}

@resultBuilder
enum OrbitMenuBuilder {
    static func buildBlock(_ components: [OrbitMenuNode]...) -> [OrbitMenuNode] {
        components.flatMap { $0 }
    }

    static func buildExpression(_ expression: OrbitMenuNode) -> [OrbitMenuNode] {
        [expression]
    }

    static func buildExpression(_ expression: [OrbitMenuNode]) -> [OrbitMenuNode] {
        expression
    }

    static func buildExpression(_ expression: OrbitMenuAction) -> [OrbitMenuNode] {
        [.action(expression)]
    }

    static func buildExpression(_ expression: OrbitMenuSubmenu) -> [OrbitMenuNode] {
        [.submenu(expression)]
    }

    static func buildExpression(_ expression: OrbitMenuSection) -> [OrbitMenuNode] {
        [.section(header: expression.header, headerImage: expression.headerImage, items: expression.items)]
    }

    static func buildExpression(_ expression: OrbitMenuDivider) -> [OrbitMenuNode] {
        [.divider]
    }

    static func buildOptional(_ component: [OrbitMenuNode]?) -> [OrbitMenuNode] {
        component ?? []
    }

    static func buildEither(first component: [OrbitMenuNode]) -> [OrbitMenuNode] {
        component
    }

    static func buildEither(second component: [OrbitMenuNode]) -> [OrbitMenuNode] {
        component
    }

    static func buildArray(_ components: [[OrbitMenuNode]]) -> [OrbitMenuNode] {
        components.flatMap { $0 }
    }

    static func buildLimitedAvailability(_ component: [OrbitMenuNode]) -> [OrbitMenuNode] {
        component
    }
}

// MARK: - Normalized Flat Representation (for rendering & keyboard navigation)

enum OrbitMenuRenderEntry: Identifiable {
    case action(id: String, OrbitMenuAction)
    case submenu(id: String, OrbitMenuSubmenu)
    case header(id: String, String, Image?)
    case divider(id: String)

    var id: String {
        switch self {
        case let .action(id, _), let .submenu(id, _), let .header(id, _, _), let .divider(id):
            return id
        }
    }

    var isInteractive: Bool {
        switch self {
        case let .action(_, action): return !action.disabled
        case let .submenu(_, sub): return !sub.disabled
        case .header, .divider: return false
        }
    }
}

/// Flattens nested `OrbitMenuSection`s into a flat render list with automatic inset dividers
/// between adjacent non-empty sections and no leading, trailing, or consecutive dividers.
func normalizeOrbitMenuNodes(_ nodes: [OrbitMenuNode]) -> [OrbitMenuRenderEntry] {
    var result: [OrbitMenuRenderEntry] = []
    var counter = 0

    func nextID(_ explicit: String?, prefix: String) -> String {
        counter += 1
        if let explicit, !explicit.isEmpty { return "\(prefix):\(explicit)" }
        return "\(prefix):\(counter)"
    }

    func appendDividerIfNeeded() {
        guard !result.isEmpty else { return }
        if case .divider = result.last { return }
        result.append(.divider(id: nextID(nil, prefix: "div")))
    }

    func walk(_ list: [OrbitMenuNode]) {
        for node in list {
            switch node {
            case let .action(action):
                result.append(.action(id: nextID(action.id ?? action.title, prefix: "act"), action))
            case let .submenu(sub):
                result.append(.submenu(id: nextID(sub.id ?? sub.title, prefix: "sub"), sub))
            case .divider:
                appendDividerIfNeeded()
            case let .section(header, headerImage, children):
                let inner = normalizeOrbitMenuNodes(children)
                let hasHeader = header.map { !$0.isEmpty } ?? false
                guard hasHeader || !inner.isEmpty else { continue }
                appendDividerIfNeeded()
                if let header, !header.isEmpty {
                    result.append(.header(id: nextID(header, prefix: "hdr"), header, headerImage))
                }
                for entry in inner {
                    // Re-key inner entries so duplicate titles across sections never collide.
                    switch entry {
                    case let .action(id, a):
                        result.append(.action(id: nextID(id, prefix: "s"), a))
                    case let .submenu(id, s):
                        result.append(.submenu(id: nextID(id, prefix: "s"), s))
                    case let .header(id, h, img):
                        result.append(.header(id: nextID(id, prefix: "s"), h, img))
                    case .divider:
                        appendDividerIfNeeded()
                    }
                }
                appendDividerIfNeeded()
            }
        }
    }

    walk(nodes)
    while case .divider = result.last {
        result.removeLast()
    }
    return result
}

// MARK: - OrbitMenu View (macOS Web-Styled Floating Panel / iOS Native SwiftUI Menu)

/// Cross-platform dropdown menu:
/// - macOS: renders a custom borderless floating `NSPanel` matching the web `.orbit-menu` design
///   (`18pt` continuous card, `1pt` subtle border, soft shadow, `8pt` padding, `38pt` rows,
///   `10pt` hover pill, `16pt` leading icons, inset dividers, cascading submenus, keyboard nav).
/// - iOS: renders native SwiftUI `Menu` from the exact same declarative items.
struct OrbitMenu<Label: View>: View {
    let side: OrbitMenuSide
    let align: OrbitMenuAlign
    let minWidth: CGFloat?
    let maxWidth: CGFloat
    let maxHeight: CGFloat
    let compact: Bool
    let itemMinHeight: CGFloat?
    let wrapLabels: Bool
    let onOpenChange: ((Bool) -> Void)?
    let items: () -> [OrbitMenuNode]
    let label: (_ isOpen: Bool) -> Label

    @Environment(\.isEnabled) private var isEnabled
    #if os(macOS)
    @State private var isOpen = false
    @State private var controller = MacOrbitMenuController()
    @State private var anchorBox = MacOrbitMenuAnchorBox()
    #endif

    init(
        side: OrbitMenuSide = .bottom,
        align: OrbitMenuAlign = .leading,
        minWidth: CGFloat? = nil,
        maxWidth: CGFloat = 340,
        maxHeight: CGFloat = 460,
        compact: Bool = false,
        itemMinHeight: CGFloat? = nil,
        wrapLabels: Bool = false,
        onOpenChange: ((Bool) -> Void)? = nil,
        @OrbitMenuBuilder items: @escaping () -> [OrbitMenuNode],
        @ViewBuilder label: @escaping (_ isOpen: Bool) -> Label
    ) {
        self.side = side
        self.align = align
        self.minWidth = minWidth
        self.maxWidth = maxWidth
        self.maxHeight = maxHeight
        self.compact = compact
        self.itemMinHeight = itemMinHeight
        self.wrapLabels = wrapLabels
        self.onOpenChange = onOpenChange
        self.items = items
        self.label = label
    }

    init(
        side: OrbitMenuSide = .bottom,
        align: OrbitMenuAlign = .leading,
        minWidth: CGFloat? = nil,
        maxWidth: CGFloat = 340,
        maxHeight: CGFloat = 460,
        compact: Bool = false,
        itemMinHeight: CGFloat? = nil,
        wrapLabels: Bool = false,
        onOpenChange: ((Bool) -> Void)? = nil,
        @OrbitMenuBuilder items: @escaping () -> [OrbitMenuNode],
        @ViewBuilder label: @escaping () -> Label
    ) {
        self.init(
            side: side,
            align: align,
            minWidth: minWidth,
            maxWidth: maxWidth,
            maxHeight: maxHeight,
            compact: compact,
            itemMinHeight: itemMinHeight,
            wrapLabels: wrapLabels,
            onOpenChange: onOpenChange,
            items: items,
            label: { _ in label() }
        )
    }

    var body: some View {
        #if os(macOS)
        Button {
            guard isEnabled else { return }
            toggleMacMenu()
        } label: {
            label(isOpen)
        }
        .buttonStyle(.plain)
        .background(MacOrbitMenuAnchorRepresentable(box: anchorBox))
        .onDisappear { controller.close() }
        #else
        Menu {
            OrbitMenuNativeNodes(nodes: items())
        } label: {
            label(false)
        }
        #endif
    }

    #if os(macOS)
    private func toggleMacMenu() {
        if controller.isOpen {
            controller.close()
            return
        }
        guard let anchorView = anchorBox.view else { return }
        isOpen = true
        onOpenChange?(true)
        controller.open(
            from: anchorView,
            side: side,
            align: align,
            minWidth: minWidth,
            maxWidth: maxWidth,
            maxHeight: maxHeight,
            compact: compact,
            itemMinHeight: itemMinHeight,
            wrapLabels: wrapLabels,
            itemsProvider: items,
            onClose: {
                isOpen = false
                onOpenChange?(false)
            }
        )
    }
    #endif
}

// MARK: - iOS Native SwiftUI Menu Rendering

#if !os(macOS)
private struct OrbitMenuNativeNodes: View {
    let nodes: [OrbitMenuNode]

    var body: some View {
        ForEach(Array(nodes.enumerated()), id: \.offset) { _, node in
            renderNode(node)
        }
    }

    @ViewBuilder
    private func renderNode(_ node: OrbitMenuNode) -> some View {
        switch node {
        case .divider:
            Divider()
        case let .section(header, _, items):
            if let header, !header.isEmpty {
                Section(header) {
                    OrbitMenuNativeNodes(nodes: items)
                }
            } else {
                Section {
                    OrbitMenuNativeNodes(nodes: items)
                }
            }
        case let .action(action):
            if let checked = action.checked {
                Toggle(isOn: Binding(get: { checked }, set: { _ in action.action() })) {
                    nativeActionLabel(action)
                }
                .disabled(action.disabled)
            } else {
                Button(role: action.role, action: action.action) {
                    nativeActionLabel(action)
                }
                .disabled(action.disabled)
            }
        case let .submenu(sub):
            Menu {
                OrbitMenuNativeNodes(nodes: sub.children())
            } label: {
                nativeSubmenuLabel(sub)
            }
            .disabled(sub.disabled)
        }
    }

    @ViewBuilder
    private func nativeActionLabel(_ action: OrbitMenuAction) -> some View {
        let isQuietChecked = action.trailing == .check(true)
        if let subtitle = action.subtitle, !subtitle.isEmpty {
            Text(action.title)
            Text(subtitle)
            if action.selected || isQuietChecked {
                Image(systemName: "checkmark")
            } else if case let .system(name, _) = action.icon {
                Image(systemName: name)
            }
        } else if (action.selected || isQuietChecked) && action.checked == nil {
            Label(action.title, systemImage: "checkmark")
        } else if case let .system(name, _) = action.icon {
            Label(action.title, systemImage: name)
        } else {
            Text(action.title)
        }
    }

    @ViewBuilder
    private func nativeSubmenuLabel(_ sub: OrbitMenuSubmenu) -> some View {
        let trailingText: String? = {
            if case let .text(value, _) = sub.trailing { return value }
            if case let .status(value, _) = sub.trailing { return value }
            if case let .badge(value, _) = sub.trailing { return value }
            if case let .colorDotText(_, value) = sub.trailing { return value }
            return nil
        }()
        if let trailingText, !trailingText.isEmpty {
            Text(sub.title)
            Text(trailingText)
            if case let .system(name, _) = sub.icon {
                Image(systemName: name)
            }
        } else if case let .system(name, _) = sub.icon {
            Label(sub.title, systemImage: name)
        } else {
            Text(sub.title)
        }
    }
}
#endif

// MARK: - macOS Floating Web-Styled Menu Implementation

#if os(macOS)

/// Reusable icon trigger chrome (`•••`, etc.) matching the web's subtle rounded hover/open pill.
struct MacMenuIconTrigger: View {
    let systemImage: String
    let isOpen: Bool
    var size: CGFloat = 30
    var cornerRadius: CGFloat = 10
    var font: Font = .orbitGlyph
    var foreground: Color = OrbitTokens.Palette.text1
    var focused: Bool = false
    @State private var hovering = false

    var body: some View {
        Image(systemName: systemImage)
            .font(font)
            .foregroundStyle(foreground)
            .frame(width: size, height: size)
            .background(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(isOpen ? OrbitTokens.Palette.fillMuted
                          : ((hovering || focused) ? OrbitTokens.Palette.bgHover : Color.clear))
            )
            .contentShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .onHover { hovering = $0 }
    }
}

private final class MacOrbitMenuAnchorBox {
    weak var view: NSView?
}

private struct MacOrbitMenuAnchorRepresentable: NSViewRepresentable {
    let box: MacOrbitMenuAnchorBox

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        box.view = view
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        box.view = nsView
    }
}

/// Non-activating borderless floating panel so clicking menu rows works on the first click without
/// dimming the parent window's title bar or traffic lights.
private final class MacOrbitMenuPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private struct OrbitMenuRowFramesKey: PreferenceKey {
    static var defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { _, rhs in rhs })
    }
}

/// Observable per-level state so hover, keyboard highlight, open submenu tracking, and stay-open
/// refreshes update smoothly without recreating the hosting view.
@MainActor
@Observable
final class MacOrbitMenuLevelState {
    var entries: [OrbitMenuRenderEntry]
    var highlightedID: String?
    var openSubmenuID: String?
    /// The row an arrow key went to, which a menu taller than its card scrolls into view.
    var steppedID: String?
    var rowFrames: [String: CGRect] = [:]

    init(entries: [OrbitMenuRenderEntry]) {
        self.entries = entries
    }

    var interactiveIDs: [String] {
        entries.compactMap { $0.isInteractive ? $0.id : nil }
    }
}

/// Manages one open web-styled floating menu and any cascading submenu panels on macOS.
/// Ensures at most one floating `OrbitMenu` is open at a time across the app.
@MainActor
final class MacOrbitMenuController {
    private static weak var activeController: MacOrbitMenuController?

    /// Whether any floating `OrbitMenu` is currently open across the app.
    static var isAnyMenuOpen: Bool { activeController?.isOpen == true }

    /// Whether `window` is one of the currently open `OrbitMenu` panels.
    static func owns(window: NSWindow?) -> Bool {
        guard let window, let active = activeController else { return false }
        return active.levels.contains { $0.panel === window }
    }

    private final class Level {
        let depth: Int
        let panel: MacOrbitMenuPanel
        let state: MacOrbitMenuLevelState
        let parentItemID: String?
        let submenuProvider: (() -> [OrbitMenuNode])?
        let compact: Bool
        let itemMinHeight: CGFloat?
        let wrapLabels: Bool
        let maxWidth: CGFloat

        init(
            depth: Int,
            panel: MacOrbitMenuPanel,
            state: MacOrbitMenuLevelState,
            parentItemID: String?,
            submenuProvider: (() -> [OrbitMenuNode])?,
            compact: Bool,
            itemMinHeight: CGFloat?,
            wrapLabels: Bool,
            maxWidth: CGFloat
        ) {
            self.depth = depth
            self.panel = panel
            self.state = state
            self.parentItemID = parentItemID
            self.submenuProvider = submenuProvider
            self.compact = compact
            self.itemMinHeight = itemMinHeight
            self.wrapLabels = wrapLabels
            self.maxWidth = maxWidth
        }
    }

    private weak var parentWindow: NSWindow?
    private weak var anchorView: NSView?
    private var levels: [Level] = []
    private var clickMonitor: Any?
    private var keyMonitor: Any?
    private var observers: [NSObjectProtocol] = []
    private var submenuCloseTask: Task<Void, Never>?
    private var hoveredDepth: Int?
    private var itemsProvider: (() -> [OrbitMenuNode])?
    private var onCloseCallback: (() -> Void)?

    var isOpen: Bool { !levels.isEmpty }

    func open(
        from anchorView: NSView,
        side: OrbitMenuSide,
        align: OrbitMenuAlign,
        minWidth: CGFloat?,
        maxWidth: CGFloat,
        maxHeight: CGFloat,
        compact: Bool,
        itemMinHeight: CGFloat? = nil,
        wrapLabels: Bool,
        itemsProvider: @escaping () -> [OrbitMenuNode],
        onClose: @escaping () -> Void
    ) {
        if let existing = Self.activeController, existing !== self {
            existing.close()
        }
        close()
        OrbitTooltipController.shared.hide()

        guard let parentWindow = anchorView.window else {
            onClose()
            return
        }

        let entries = normalizeOrbitMenuNodes(itemsProvider())
        guard !entries.isEmpty else {
            onClose()
            return
        }

        Self.activeController = self
        self.parentWindow = parentWindow
        self.anchorView = anchorView
        self.itemsProvider = itemsProvider
        self.onCloseCallback = onClose

        let inWindow = anchorView.convert(anchorView.bounds, to: nil)
        let anchorRect = parentWindow.convertToScreen(inWindow)
        let visible = (parentWindow.screen ?? NSScreen.main)?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)

        let effectiveMaxWidth = min(maxWidth, max(visible.width - 16, OrbitTokens.Menu.defaultMinWidth))
        let effectiveMinWidth = min(max(minWidth ?? OrbitTokens.Menu.defaultMinWidth, anchorRect.width), effectiveMaxWidth)
        // A menu with no cap of its own is as tall as its window has room for on its side, and scrolls past that.
        let gap = OrbitTokens.Menu.anchorGap + 8
        let room = maxHeight.isFinite ? maxHeight
            : side == .top ? parentWindow.frame.maxY - anchorRect.maxY - gap : anchorRect.minY - parentWindow.frame.minY - gap
        let availableHeight = max(140, min(room, visible.height - 24))

        let state = MacOrbitMenuLevelState(entries: entries)
        let (cardSize, scrollable) = measureCard(
            entries: entries,
            minWidth: effectiveMinWidth,
            maxWidth: effectiveMaxWidth,
            maxHeight: availableHeight,
            compact: compact,
            itemMinHeight: itemMinHeight,
            wrapLabels: wrapLabels,
            appearance: parentWindow.effectiveAppearance
        )

        let origin = Self.rootPanelOrigin(
            anchorRect: anchorRect,
            visible: visible,
            cardSize: cardSize,
            side: side,
            align: align
        )

        let level = makeLevel(
            depth: 0,
            state: state,
            cardSize: cardSize,
            scrollable: scrollable,
            origin: origin,
            appearance: parentWindow.effectiveAppearance,
            parentItemID: nil,
            submenuProvider: nil,
            compact: compact,
            itemMinHeight: itemMinHeight,
            wrapLabels: wrapLabels,
            maxWidth: effectiveMaxWidth
        )
        parentWindow.addChildWindow(level.panel, ordered: .above)
        level.panel.orderFront(nil)
        levels = [level]

        installMonitors(parentWindow: parentWindow)
    }

    func close() {
        submenuCloseTask?.cancel()
        submenuCloseTask = nil
        hoveredDepth = nil

        if let monitor = clickMonitor {
            NSEvent.removeMonitor(monitor)
            clickMonitor = nil
        }
        if let monitor = keyMonitor {
            NSEvent.removeMonitor(monitor)
            keyMonitor = nil
        }
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
        observers.removeAll()

        for level in levels.reversed() {
            parentWindow?.removeChildWindow(level.panel)
            level.panel.orderOut(nil)
        }
        levels.removeAll()

        if Self.activeController === self {
            Self.activeController = nil
        }

        let callback = onCloseCallback
        onCloseCallback = nil
        itemsProvider = nil
        parentWindow = nil
        anchorView = nil
        callback?()
    }

    // MARK: Level Construction & Measurement

    private func measureCard(
        entries: [OrbitMenuRenderEntry],
        minWidth: CGFloat,
        maxWidth: CGFloat,
        maxHeight: CGFloat,
        compact: Bool,
        itemMinHeight: CGFloat?,
        wrapLabels: Bool,
        appearance: NSAppearance
    ) -> (CGSize, Bool) {
        let probeState = MacOrbitMenuLevelState(entries: entries)
        let probeView = MacOrbitMenuCard(
            state: probeState,
            minWidth: minWidth,
            maxWidth: maxWidth,
            cardWidth: nil,
            cardHeight: nil,
            scrollable: false,
            compact: compact,
            itemMinHeight: itemMinHeight,
            wrapLabels: wrapLabels,
            onHoverItem: { _ in },
            onSelectAction: { _ in },
            onOpenSubmenu: { _, _ in },
            onHoverCard: { _ in }
        )
        let host = NSHostingView(rootView: probeView)
        host.appearance = appearance
        let natural = host.fittingSize
        let width = ceil(min(max(natural.width, minWidth), maxWidth))

        // If labels wrap and the measured width hit maxWidth, re-measure height at the clamped width.
        var measuredHeight = natural.height
        if wrapLabels && natural.width > maxWidth {
            let constrainedView = MacOrbitMenuCard(
                state: probeState,
                minWidth: width,
                maxWidth: width,
                cardWidth: width,
                cardHeight: nil,
                scrollable: false,
                compact: compact,
                itemMinHeight: itemMinHeight,
                wrapLabels: wrapLabels,
                onHoverItem: { _ in },
                onSelectAction: { _ in },
                onOpenSubmenu: { _, _ in },
                onHoverCard: { _ in }
            )
            let h2 = NSHostingView(rootView: constrainedView)
            h2.appearance = appearance
            measuredHeight = h2.fittingSize.height
        }

        let scrollable = measuredHeight > maxHeight
        let height = ceil(min(max(measuredHeight, 44), maxHeight))
        return (CGSize(width: width, height: height), scrollable)
    }

    private func makeLevel(
        depth: Int,
        state: MacOrbitMenuLevelState,
        cardSize: CGSize,
        scrollable: Bool,
        origin: NSPoint,
        appearance: NSAppearance,
        parentItemID: String?,
        submenuProvider: (() -> [OrbitMenuNode])?,
        compact: Bool,
        itemMinHeight: CGFloat?,
        wrapLabels: Bool,
        maxWidth: CGFloat
    ) -> Level {
        let inset = OrbitTokens.Menu.shadowInset
        let cardView = MacOrbitMenuCard(
            state: state,
            minWidth: cardSize.width,
            maxWidth: cardSize.width,
            cardWidth: cardSize.width,
            cardHeight: cardSize.height,
            scrollable: scrollable,
            compact: compact,
            itemMinHeight: itemMinHeight,
            wrapLabels: wrapLabels,
            onHoverItem: { [weak self] entry in
                self?.handleHover(entry: entry, depth: depth)
            },
            onSelectAction: { [weak self] action in
                self?.handleSelectAction(action)
            },
            onOpenSubmenu: { [weak self] itemID, submenu in
                self?.openSubmenu(itemID: itemID, submenu: submenu, fromDepth: depth, highlightFirst: false)
            },
            onHoverCard: { [weak self] inside in
                self?.handleHoverCard(inside: inside, depth: depth)
            }
        )
        .padding(inset)

        let host = NSHostingView(rootView: cardView)
        host.appearance = appearance

        let panelSize = NSSize(width: cardSize.width + inset * 2, height: cardSize.height + inset * 2)
        let panel = MacOrbitMenuPanel(
            contentRect: NSRect(origin: origin, size: panelSize),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .popUpMenu
        panel.collectionBehavior = [.moveToActiveSpace, .transient]
        panel.appearance = appearance
        panel.becomesKeyOnlyIfNeeded = true
        panel.contentView = host

        return Level(
            depth: depth,
            panel: panel,
            state: state,
            parentItemID: parentItemID,
            submenuProvider: submenuProvider,
            compact: compact,
            itemMinHeight: itemMinHeight,
            wrapLabels: wrapLabels,
            maxWidth: maxWidth
        )
    }

    // MARK: Hover & Submenu Cascade

    private func handleHoverCard(inside: Bool, depth: Int) {
        if inside {
            hoveredDepth = depth
            if depth > 0 {
                submenuCloseTask?.cancel()
                submenuCloseTask = nil
            }
        } else if hoveredDepth == depth {
            hoveredDepth = nil
            if depth < levels.count {
                levels[depth].state.highlightedID = nil
            }
        }
    }

    private func handleHover(entry: OrbitMenuRenderEntry?, depth: Int) {
        guard depth < levels.count else { return }
        let level = levels[depth]
        guard let entry else {
            level.state.highlightedID = nil
            return
        }
        level.state.highlightedID = entry.isInteractive ? entry.id : nil

        switch entry {
        case let .submenu(id, submenu) where !submenu.disabled:
            submenuCloseTask?.cancel()
            submenuCloseTask = nil
            openSubmenu(itemID: id, submenu: submenu, fromDepth: depth, highlightFirst: false)
        default:
            if levels.count > depth + 1 {
                scheduleCloseSubmenus(above: depth)
            }
        }
    }

    private func scheduleCloseSubmenus(above depth: Int) {
        submenuCloseTask?.cancel()
        submenuCloseTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 140_000_000)
            guard let self, !Task.isCancelled else { return }
            if let hovered = self.hoveredDepth, hovered > depth { return }
            self.closeSubmenus(above: depth)
        }
    }

    private func closeSubmenus(above depth: Int) {
        while levels.count > depth + 1 {
            let popped = levels.removeLast()
            parentWindow?.removeChildWindow(popped.panel)
            popped.panel.orderOut(nil)
        }
        if depth < levels.count {
            levels[depth].state.openSubmenuID = nil
        }
    }

    private func openSubmenu(itemID: String, submenu: OrbitMenuSubmenu, fromDepth depth: Int, highlightFirst: Bool) {
        guard depth < levels.count, let parentWindow else { return }
        if levels.count > depth + 1, levels[depth + 1].parentItemID == itemID {
            if highlightFirst {
                levels[depth + 1].state.highlightedID = levels[depth + 1].state.interactiveIDs.first
            }
            return
        }

        closeSubmenus(above: depth)
        let children = normalizeOrbitMenuNodes(submenu.children())
        guard !children.isEmpty else { return }

        let parentLevel = levels[depth]
        parentLevel.state.openSubmenuID = itemID

        let visible = (parentLevel.panel.screen ?? NSScreen.main)?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let maxSubWidth = min(submenu.maxWidth, max(visible.width - 32, 160))
        // As tall as the screen allows, as the web's nested `.orbit-menu` (max-height: --available-height): a fixed
        // cap scrolled the account menu's Machines level and cut off its last rows (Add a machine).
        let maxSubHeight = max(140, visible.height - 24)

        let subState = MacOrbitMenuLevelState(entries: children)
        if highlightFirst {
            subState.highlightedID = subState.interactiveIDs.first
        }

        let (subSize, scrollable) = measureCard(
            entries: children,
            minWidth: 0,
            maxWidth: maxSubWidth,
            maxHeight: maxSubHeight,
            compact: parentLevel.compact,
            itemMinHeight: parentLevel.itemMinHeight,
            wrapLabels: submenu.wrapLabels || parentLevel.wrapLabels,
            appearance: parentWindow.effectiveAppearance
        )

        let rowMinY = parentLevel.state.rowFrames[itemID]?.minY ?? OrbitTokens.Menu.cardPadding
        let origin = Self.submenuPanelOrigin(
            parentPanel: parentLevel.panel,
            rowMinYInCard: rowMinY,
            subCardSize: subSize,
            visible: visible
        )

        let subLevel = makeLevel(
            depth: depth + 1,
            state: subState,
            cardSize: subSize,
            scrollable: scrollable,
            origin: origin,
            appearance: parentWindow.effectiveAppearance,
            parentItemID: itemID,
            submenuProvider: submenu.children,
            compact: parentLevel.compact,
            itemMinHeight: parentLevel.itemMinHeight,
            wrapLabels: submenu.wrapLabels || parentLevel.wrapLabels,
            maxWidth: maxSubWidth
        )
        parentWindow.addChildWindow(subLevel.panel, ordered: .above)
        subLevel.panel.orderFront(nil)
        levels.append(subLevel)
    }

    // MARK: Action Dispatch & Stay-Open Refresh

    private func handleSelectAction(_ action: OrbitMenuAction) {
        guard !action.disabled else { return }
        if action.closeOnSelect {
            let perform = action.action
            close()
            perform()
        } else {
            action.action()
            // Re-evaluate live menu items so stay-open toggles (e.g. Labels multi-select) update checkmarks in place.
            Task { @MainActor [weak self] in
                guard let self, self.isOpen, let provider = self.itemsProvider else { return }
                self.levels[0].state.entries = normalizeOrbitMenuNodes(provider())
                for index in 1..<self.levels.count {
                    if let subProvider = self.levels[index].submenuProvider {
                        self.levels[index].state.entries = normalizeOrbitMenuNodes(subProvider())
                    }
                }
            }
        }
    }

    // MARK: Monitors (Click-Outside, Keyboard, Window Lifecycle)

    private func installMonitors(parentWindow: NSWindow) {
        clickMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
            guard let self else { return event }
            let screenPoint = NSEvent.mouseLocation
            if self.levels.contains(where: { self.pointInsideCard(screenPoint, of: $0.panel) }) {
                return event
            }
            let clickedAnchor = self.pointInsideAnchor(screenPoint)
            self.close()
            // Consume clicks on the trigger itself so it toggles closed instead of reopening immediately.
            return clickedAnchor ? nil : event
        }

        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self, !self.levels.isEmpty else { return event }
            return self.handleKeyDown(event) ? nil : event
        }

        let nc = NotificationCenter.default
        observers = [
            nc.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.close() }
            },
            nc.addObserver(forName: NSWindow.didMoveNotification, object: parentWindow, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.close() }
            },
            nc.addObserver(forName: NSWindow.didResizeNotification, object: parentWindow, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.close() }
            },
        ]
    }

    private func handleKeyDown(_ event: NSEvent) -> Bool {
        guard let active = levels.last else { return false }
        let ids = active.state.interactiveIDs

        switch event.keyCode {
        case 53: // Escape
            if levels.count > 1 {
                closeSubmenus(above: levels.count - 2)
            } else {
                close()
            }
            return true
        case 125: // Down Arrow
            guard !ids.isEmpty else { return true }
            if let current = active.state.highlightedID, let idx = ids.firstIndex(of: current) {
                active.state.highlightedID = ids[(idx + 1) % ids.count]
            } else {
                active.state.highlightedID = ids.first
            }
            active.state.steppedID = active.state.highlightedID
            return true
        case 126: // Up Arrow
            guard !ids.isEmpty else { return true }
            if let current = active.state.highlightedID, let idx = ids.firstIndex(of: current) {
                active.state.highlightedID = ids[(idx - 1 + ids.count) % ids.count]
            } else {
                active.state.highlightedID = ids.last
            }
            active.state.steppedID = active.state.highlightedID
            return true
        case 115: // Home
            active.state.highlightedID = ids.first
            active.state.steppedID = ids.first
            return true
        case 119: // End
            active.state.highlightedID = ids.last
            active.state.steppedID = ids.last
            return true
        case 124: // Right Arrow
            guard let id = active.state.highlightedID,
                  let entry = active.state.entries.first(where: { $0.id == id }),
                  case let .submenu(_, sub) = entry, !sub.disabled else { return true }
            openSubmenu(itemID: id, submenu: sub, fromDepth: active.depth, highlightFirst: true)
            return true
        case 123: // Left Arrow
            if levels.count > 1 {
                closeSubmenus(above: levels.count - 2)
                return true
            }
            return false
        case 36, 76, 49: // Return, Keypad Enter, Space
            guard let id = active.state.highlightedID,
                  let entry = active.state.entries.first(where: { $0.id == id }) else {
                close()
                return true
            }
            switch entry {
            case let .action(_, action):
                handleSelectAction(action)
            case let .submenu(_, sub):
                openSubmenu(itemID: id, submenu: sub, fromDepth: active.depth, highlightFirst: true)
            case .header, .divider:
                break
            }
            return true
        default:
            return false
        }
    }

    private func pointInsideCard(_ screenPoint: NSPoint, of panel: NSPanel) -> Bool {
        panel.frame.insetBy(dx: OrbitTokens.Menu.shadowInset, dy: OrbitTokens.Menu.shadowInset).contains(screenPoint)
    }

    private func pointInsideAnchor(_ screenPoint: NSPoint) -> Bool {
        guard let anchorView, let window = anchorView.window else { return false }
        let inWindow = anchorView.convert(anchorView.bounds, to: nil)
        return window.convertToScreen(inWindow).contains(screenPoint)
    }

    // MARK: Placement Math

    static func rootPanelOrigin(
        anchorRect: NSRect,
        visible: NSRect,
        cardSize: CGSize,
        side: OrbitMenuSide,
        align: OrbitMenuAlign
    ) -> NSPoint {
        let gap = OrbitTokens.Menu.anchorGap
        let inset = OrbitTokens.Menu.shadowInset

        var cardX: CGFloat
        switch align {
        case .leading:
            cardX = anchorRect.minX
        case .trailing:
            cardX = anchorRect.maxX - cardSize.width
        case .center:
            cardX = anchorRect.midX - cardSize.width / 2
        }
        cardX = min(max(cardX, visible.minX + 8), visible.maxX - cardSize.width - 8)

        let belowY = anchorRect.minY - gap - cardSize.height
        let aboveY = anchorRect.maxY + gap
        let cardY: CGFloat
        switch side {
        case .bottom:
            if belowY >= visible.minY + 8 {
                cardY = belowY
            } else if aboveY + cardSize.height <= visible.maxY - 8 {
                cardY = aboveY
            } else {
                let roomBelow = anchorRect.minY - visible.minY
                let roomAbove = visible.maxY - anchorRect.maxY
                cardY = roomAbove > roomBelow
                    ? min(aboveY, visible.maxY - cardSize.height - 8)
                    : max(belowY, visible.minY + 8)
            }
        case .top:
            if aboveY + cardSize.height <= visible.maxY - 8 {
                cardY = aboveY
            } else if belowY >= visible.minY + 8 {
                cardY = belowY
            } else {
                let roomBelow = anchorRect.minY - visible.minY
                let roomAbove = visible.maxY - anchorRect.maxY
                cardY = roomBelow > roomAbove
                    ? max(belowY, visible.minY + 8)
                    : min(aboveY, visible.maxY - cardSize.height - 8)
            }
        }

        return NSPoint(x: cardX - inset, y: cardY - inset)
    }

    static func submenuPanelOrigin(
        parentPanel: NSPanel,
        rowMinYInCard: CGFloat,
        subCardSize: CGSize,
        visible: NSRect
    ) -> NSPoint {
        let inset = OrbitTokens.Menu.shadowInset
        let overlap = OrbitTokens.Menu.submenuOverlap
        let parentCardRect = parentPanel.frame.insetBy(dx: inset, dy: inset)

        var cardX = parentCardRect.maxX - overlap
        if cardX + subCardSize.width > visible.maxX - 8 {
            cardX = parentCardRect.minX - subCardSize.width + overlap
        }
        cardX = min(max(cardX, visible.minX + 8), visible.maxX - subCardSize.width - 8)

        let rowTopOnScreen = parentCardRect.maxY - rowMinYInCard
        var cardY = rowTopOnScreen + OrbitTokens.Menu.cardPadding - subCardSize.height
        cardY = min(max(cardY, visible.minY + 8), visible.maxY - subCardSize.height - 8)

        return NSPoint(x: cardX - inset, y: cardY - inset)
    }
}

// MARK: - MacOrbitMenuCard (Web `.orbit-menu` Visual Surface)

struct MacOrbitMenuCard: View {
    let state: MacOrbitMenuLevelState
    var minWidth: CGFloat = OrbitTokens.Menu.defaultMinWidth
    var maxWidth: CGFloat = 340
    var cardWidth: CGFloat? = nil
    var cardHeight: CGFloat? = nil
    var scrollable: Bool = false
    var compact: Bool = false
    var itemMinHeight: CGFloat? = nil
    var wrapLabels: Bool = false
    let onHoverItem: (OrbitMenuRenderEntry?) -> Void
    let onSelectAction: (OrbitMenuAction) -> Void
    let onOpenSubmenu: (String, OrbitMenuSubmenu) -> Void
    let onHoverCard: (Bool) -> Void

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: OrbitTokens.Menu.cornerRadius, style: .continuous)
        Group {
            if scrollable {
                ScrollViewReader { scroll in
                    ScrollView(.vertical) {
                        itemsStack
                    }
                    .onChange(of: state.steppedID) { _, id in
                        if let id { scroll.scrollTo(id) }
                    }
                }
            } else {
                itemsStack
            }
        }
        .frame(
            minWidth: cardWidth ?? minWidth,
            idealWidth: cardWidth,
            maxWidth: cardWidth ?? maxWidth,
            minHeight: cardHeight,
            maxHeight: cardHeight,
            alignment: .topLeading
        )
        .clipShape(shape)
        .background(
            shape
                .fill(OrbitTokens.Menu.background)
                .shadow(
                    color: Color.black.opacity(colorScheme == .dark ? 0.38 : 0.08),
                    radius: colorScheme == .dark ? 18 : 16,
                    x: 0,
                    y: colorScheme == .dark ? 10 : 8
                )
                .shadow(
                    color: Color.black.opacity(colorScheme == .dark ? 0.22 : 0.04),
                    radius: 3,
                    x: 0,
                    y: 2
                )
        )
        .overlay(
            shape.strokeBorder(OrbitTokens.Menu.border, lineWidth: 1)
        )
        .coordinateSpace(name: "orbitMenuCard")
        .onPreferenceChange(OrbitMenuRowFramesKey.self) { frames in
            state.rowFrames = frames
        }
        .onHover { onHoverCard($0) }
    }

    private var itemsStack: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(state.entries) { entry in
                switch entry {
                case .divider:
                    Rectangle()
                        .fill(OrbitTokens.Menu.separator)
                        .frame(height: 1)
                        .padding(.vertical, OrbitTokens.Menu.separatorMarginV)
                        .padding(.horizontal, OrbitTokens.Menu.separatorMarginH)

                case let .header(_, text, image):
                    HStack(spacing: 8) {
                        if let image {
                            image
                                .resizable()
                                .interpolation(.high)
                                .scaledToFit()
                                .frame(width: 16, height: 16)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                        }
                        Text(text)
                            .font(.orbitMenuGroupLabel)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineLimit(wrapLabels ? nil : 1)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, OrbitTokens.Menu.groupLabelPaddingV)
                    .padding(.horizontal, OrbitTokens.Menu.groupLabelPaddingH)

                case let .action(id, action):
                    MacOrbitMenuActionRow(
                        action: action,
                        isHighlighted: state.highlightedID == id,
                        compact: compact,
                        itemMinHeight: itemMinHeight,
                        wrapLabels: wrapLabels,
                        expandWidth: cardWidth != nil
                    ) {
                        onSelectAction(action)
                    }
                    .onHover { inside in
                        if inside {
                            onHoverItem(entry)
                        } else if state.highlightedID == id {
                            onHoverItem(nil)
                        }
                    }

                case let .submenu(id, sub):
                    MacOrbitMenuSubmenuRow(
                        submenu: sub,
                        isHighlighted: state.highlightedID == id || state.openSubmenuID == id,
                        compact: compact,
                        itemMinHeight: itemMinHeight,
                        wrapLabels: wrapLabels,
                        expandWidth: cardWidth != nil
                    ) {
                        if !sub.disabled {
                            onOpenSubmenu(id, sub)
                        }
                    }
                    .background(
                        GeometryReader { geo in
                            Color.clear.preference(
                                key: OrbitMenuRowFramesKey.self,
                                value: [id: geo.frame(in: .named("orbitMenuCard"))]
                            )
                        }
                    )
                    .onHover { inside in
                        if inside {
                            onHoverItem(entry)
                        } else if state.highlightedID == id {
                            onHoverItem(nil)
                        }
                    }
                }
            }
        }
        .padding(OrbitTokens.Menu.cardPadding)
    }
}

// MARK: - Row Views

private struct MacOrbitMenuActionRow: View {
    let action: OrbitMenuAction
    let isHighlighted: Bool
    let compact: Bool
    let itemMinHeight: CGFloat?
    let wrapLabels: Bool
    let expandWidth: Bool
    let onTap: () -> Void

    private var isSelected: Bool {
        action.selected || (action.checked == true)
    }

    private var isDestructive: Bool {
        action.role == .destructive
    }

    private var isAvatarRow: Bool {
        switch action.icon {
        case .avatar, .team: return true
        default: return false
        }
    }

    private var primaryColor: Color {
        if action.disabled { return OrbitTokens.Menu.disabledFg }
        if isDestructive { return OrbitTokens.Menu.dangerFg }
        if isSelected { return OrbitTokens.Menu.itemSelectedFg }
        return OrbitTokens.Palette.text1
    }

    private var backgroundColor: Color {
        if action.disabled { return .clear }
        if isDestructive { return isHighlighted ? OrbitTokens.Menu.dangerHoverBg : .clear }
        if isSelected { return isHighlighted ? OrbitTokens.Menu.itemSelectedHoverBg : OrbitTokens.Menu.itemSelectedBg }
        return isHighlighted ? OrbitTokens.Menu.itemHoverBg : .clear
    }

    var body: some View {
        let resolvedMinHeight = action.minHeight ?? itemMinHeight
            ?? (compact ? OrbitTokens.Menu.itemCompactMinHeight : OrbitTokens.Menu.itemMinHeight)
        Button(action: onTap) {
            HStack(alignment: (isAvatarRow || action.subtitle == nil) ? .center : .top, spacing: 0) {
                if let icon = action.icon {
                    OrbitMenuLeadingIconView(icon: icon, fallbackColor: primaryColor, disabled: action.disabled,
                                             slotWidth: action.iconInLabel ? 16 : OrbitTokens.Menu.iconSlotWidth)
                        .padding(.top, (!isAvatarRow && action.subtitle != nil) ? 2 : 0)
                        .padding(.trailing, isAvatarRow ? 10 : (action.iconInLabel ? 8 : OrbitTokens.Menu.itemGap))
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(action.title)
                        .font(action.boldTitle ? .orbitMenuItem.weight(.semibold) : .orbitMenuItem)
                        .foregroundStyle(primaryColor)
                        .lineLimit(wrapLabels ? nil : 1)
                        .truncationMode(.tail)
                        .fixedSize(horizontal: !expandWidth && !wrapLabels, vertical: true)
                    if let subtitle = action.subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.orbitMenuSubtitle)
                            .foregroundStyle(action.disabled ? OrbitTokens.Menu.disabledFg : OrbitMenuToneColors.foreground(action.subtitleTone))
                            .lineLimit(isAvatarRow ? 1 : (wrapLabels ? nil : 2))
                            .truncationMode(.tail)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.leading, action.indented ? 14 : 0)
                .layoutPriority(1)

                if expandWidth {
                    Spacer(minLength: (action.trailing != nil || action.checked != nil || action.selected) ? OrbitTokens.Menu.trailingGap : 0)
                } else if action.trailing != nil || action.checked != nil || action.selected {
                    Spacer(minLength: OrbitTokens.Menu.trailingGap)
                }

                if let trailing = action.trailing {
                    OrbitMenuTrailingView(trailing: trailing, disabled: action.disabled)
                        .padding(.top, (!isAvatarRow && action.subtitle != nil) ? 2 : 0)
                        .padding(.trailing, (action.checked != nil || action.selected) ? OrbitTokens.Menu.chevronGap : 0)
                }

                if let checked = action.checked {
                    Image(systemName: "checkmark")
                        .font(.orbitMenuCheck)
                        .foregroundStyle(action.disabled ? OrbitTokens.Menu.disabledFg : OrbitTokens.Menu.itemSelectedFg)
                        .frame(width: OrbitTokens.Menu.checkSlotWidth)
                        .opacity(checked ? 1 : 0)
                        .padding(.top, (!isAvatarRow && action.subtitle != nil) ? 2 : 0)
                } else if action.selected {
                    Image(systemName: "checkmark")
                        .font(.orbitMenuCheck)
                        .foregroundStyle(action.disabled ? OrbitTokens.Menu.disabledFg : OrbitTokens.Menu.itemSelectedFg)
                        .frame(width: OrbitTokens.Menu.checkSlotWidth)
                        .padding(.top, (!isAvatarRow && action.subtitle != nil) ? 2 : 0)
                }
            }
            .padding(.vertical, OrbitTokens.Menu.itemPaddingV)
            .padding(.horizontal, OrbitTokens.Menu.itemPaddingH)
            .frame(maxWidth: expandWidth ? .infinity : nil, minHeight: resolvedMinHeight, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Menu.itemCornerRadius, style: .continuous)
                    .fill(backgroundColor)
            )
            .contentShape(RoundedRectangle(cornerRadius: OrbitTokens.Menu.itemCornerRadius, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(action.disabled)
        .accessibilityAddTraits((isSelected || action.trailing == .check(true)) ? .isSelected : [])
    }
}

private struct MacOrbitMenuSubmenuRow: View {
    let submenu: OrbitMenuSubmenu
    let isHighlighted: Bool
    let compact: Bool
    let itemMinHeight: CGFloat?
    let wrapLabels: Bool
    let expandWidth: Bool
    let onTap: () -> Void

    private var primaryColor: Color {
        if submenu.disabled { return OrbitTokens.Menu.disabledFg }
        if submenu.selected { return OrbitTokens.Menu.itemSelectedFg }
        return OrbitTokens.Palette.text1
    }

    private var backgroundColor: Color {
        if submenu.disabled { return .clear }
        if submenu.selected { return isHighlighted ? OrbitTokens.Menu.itemSelectedHoverBg : OrbitTokens.Menu.itemSelectedBg }
        return isHighlighted ? OrbitTokens.Menu.itemHoverBg : .clear
    }

    var body: some View {
        Button(action: onTap) {
            HStack(alignment: submenu.subtitle == nil ? .center : .top, spacing: 0) {
                if let icon = submenu.icon {
                    OrbitMenuLeadingIconView(icon: icon, fallbackColor: primaryColor, disabled: submenu.disabled)
                        .padding(.top, submenu.subtitle == nil ? 0 : 2)
                        .padding(.trailing, OrbitTokens.Menu.itemGap)
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(submenu.title)
                        .font(.orbitMenuItem)
                        .foregroundStyle(primaryColor)
                        .lineLimit(wrapLabels ? nil : 1)
                        .truncationMode(.tail)
                        .fixedSize(horizontal: !expandWidth && !wrapLabels, vertical: true)
                    if let subtitle = submenu.subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.orbitMenuSubtitle)
                            .foregroundStyle(submenu.disabled ? OrbitTokens.Menu.disabledFg : OrbitTokens.Palette.text3)
                            .lineLimit(wrapLabels ? nil : 2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .layoutPriority(1)

                Spacer(minLength: OrbitTokens.Menu.trailingGap)

                HStack(spacing: OrbitTokens.Menu.chevronGap) {
                    if let trailing = submenu.trailing {
                        OrbitMenuTrailingView(trailing: trailing, disabled: submenu.disabled)
                    }
                    Image(systemName: "chevron.right")
                        .font(.orbitMenuChevron)
                        .foregroundStyle(submenu.disabled ? OrbitTokens.Menu.disabledFg : OrbitTokens.Palette.text3)
                }
                .padding(.top, submenu.subtitle == nil ? 0 : 2)
            }
            .padding(.vertical, OrbitTokens.Menu.itemPaddingV)
            .padding(.horizontal, OrbitTokens.Menu.itemPaddingH)
            .frame(
                maxWidth: expandWidth ? .infinity : nil,
                minHeight: itemMinHeight ?? (compact ? OrbitTokens.Menu.itemCompactMinHeight : OrbitTokens.Menu.itemMinHeight),
                alignment: .leading
            )
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Menu.itemCornerRadius, style: .continuous)
                    .fill(backgroundColor)
            )
            .contentShape(RoundedRectangle(cornerRadius: OrbitTokens.Menu.itemCornerRadius, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(submenu.disabled)
    }
}

private struct OrbitMenuLeadingIconView: View {
    let icon: OrbitMenuIcon
    let fallbackColor: Color
    let disabled: Bool
    var slotWidth: CGFloat = OrbitTokens.Menu.iconSlotWidth

    var body: some View {
        switch icon {
        case let .avatar(photo, name, diameter):
            if let photo {
                AvatarPhoto(image: photo, diameter: diameter)
            } else {
                let trimmed = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let initial = trimmed.isEmpty ? "?" : String(trimmed.first!).uppercased()
                Circle()
                    .fill(OrbitTokens.Palette.brand)
                    .frame(width: diameter, height: diameter)
                    .overlay(
                        Text(initial)
                            .font(.orbitGlyph.weight(.semibold))
                            .foregroundStyle(.white)
                    )
            }
        case let .team(account):
            AccountMark(account: account)
        default:
            Group {
                switch icon {
                case let .system(name, tone):
                    Image(systemName: name)
                        .font(.orbitMenuIcon)
                        .symbolVariant(.none)
                        .foregroundStyle(disabled ? OrbitTokens.Menu.disabledFg : (tone == .default ? fallbackColor : OrbitMenuToneColors.foreground(tone)))
                case let .dot(tone):
                    Circle()
                        .fill(disabled ? OrbitTokens.Menu.disabledFg : OrbitMenuToneColors.dot(tone))
                        .frame(width: OrbitTokens.Menu.statusDotSize, height: OrbitTokens.Menu.statusDotSize)
                case let .colorDot(color):
                    Circle()
                        .fill(disabled ? OrbitTokens.Menu.disabledFg : color)
                        .frame(width: 8, height: 8)
                case let .image(image):
                    image
                        .resizable()
                        .interpolation(.high)
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                        .opacity(disabled ? 0.35 : 1)
                case let .vectorPath(pathData, tone):
                    VectorMark(pathData: pathData)
                        .frame(width: 15, height: 15)
                        .foregroundStyle(disabled ? OrbitTokens.Menu.disabledFg : (tone == .default ? fallbackColor : OrbitMenuToneColors.foreground(tone)))
                case .avatar, .team:
                    EmptyView()
                }
            }
            .frame(width: slotWidth, alignment: .center)
        }
    }
}

private struct OrbitMenuTrailingView: View {
    let trailing: OrbitMenuTrailing
    let disabled: Bool

    var body: some View {
        switch trailing {
        case let .text(text, tone):
            Text(text)
                .font(tone == .secondary ? .orbitMenuSubtitle : .orbitMenuTrailing)
                .foregroundStyle(disabled ? OrbitTokens.Menu.disabledFg : OrbitMenuToneColors.trailing(tone))
                .lineLimit(1)
                .fixedSize()
        case let .status(word, tone):
            HStack(spacing: OrbitTokens.Menu.statusDotGap) {
                Circle()
                    .fill(disabled ? OrbitTokens.Menu.disabledFg : OrbitMenuToneColors.dot(tone))
                    .frame(width: OrbitTokens.Menu.statusDotSize, height: OrbitTokens.Menu.statusDotSize)
                Text(word)
                    .font(.orbitMenuTrailing)
                    .foregroundStyle(disabled ? OrbitTokens.Menu.disabledFg : OrbitMenuToneColors.trailing(tone))
                    .lineLimit(1)
                    .fixedSize()
            }
        case let .trailingDot(tone, label):
            HStack(spacing: OrbitTokens.Menu.trailingGap) {
                if let label, !label.isEmpty {
                    Text(label)
                        .font(.orbitMenuSubtitle)
                        .foregroundStyle(disabled ? OrbitTokens.Menu.disabledFg : OrbitTokens.Palette.text2)
                        .lineLimit(1)
                        .fixedSize()
                }
                Circle()
                    .fill(disabled ? OrbitTokens.Menu.disabledFg : OrbitMenuToneColors.dot(tone))
                    .frame(width: 8, height: 8)
                    .frame(width: OrbitTokens.Menu.checkSlotWidth, alignment: .center)
            }
        case let .badge(text, tone):
            Text(text)
                .font(.orbitBadge.weight(.medium))
                .foregroundStyle(disabled ? OrbitTokens.Menu.disabledFg : OrbitMenuToneColors.foreground(tone))
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(OrbitTokens.Palette.fillMuted, in: Capsule())
                .fixedSize()
        case let .waiting(count):
            WaitingCount(count: count)
        case let .check(isOn):
            Image(systemName: "checkmark")
                .font(.orbitMenuChevron)
                .foregroundStyle(disabled ? OrbitTokens.Menu.disabledFg : OrbitTokens.Palette.text2)
                .frame(width: OrbitTokens.Menu.scopeCheckSlotWidth)
                .opacity(isOn ? 1 : 0)
        case let .colorDotText(color, text):
            HStack(spacing: 6) {
                Circle()
                    .fill(disabled ? OrbitTokens.Menu.disabledFg : color)
                    .frame(width: OrbitTokens.Menu.statusDotSize, height: OrbitTokens.Menu.statusDotSize)
                Text(text)
                    .font(.orbitMenuTrailing)
                    .foregroundStyle(disabled ? OrbitTokens.Menu.disabledFg : OrbitTokens.Palette.text4)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .frame(maxWidth: 113, alignment: .trailing)
        }
    }
}

private enum OrbitMenuToneColors {
    static func foreground(_ tone: OrbitMenuTone) -> Color {
        switch tone {
        case .default: return OrbitTokens.Palette.text1
        case .secondary: return OrbitTokens.Palette.text2
        case .quiet: return OrbitTokens.Palette.text3
        case .ok: return OrbitTokens.Menu.successFg
        case .warning: return OrbitTokens.Menu.warningFg
        case .bad: return OrbitTokens.Menu.errorFg
        case .brand: return OrbitTokens.Palette.brand
        }
    }

    static func trailing(_ tone: OrbitMenuTone) -> Color {
        switch tone {
        case .quiet: return OrbitTokens.Palette.text4
        default: return foreground(tone)
        }
    }

    static func dot(_ tone: OrbitMenuTone) -> Color {
        switch tone {
        case .ok: return OrbitTokens.Palette.successSolid
        case .bad: return OrbitTokens.Palette.errorSolid
        case .warning: return OrbitTokens.Palette.warningSolid
        case .brand: return OrbitTokens.Palette.brand
        case .default, .secondary, .quiet: return OrbitTokens.Palette.dotIdle
        }
    }
}
#endif
