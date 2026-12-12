import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Unit tests and visual snapshots for the macOS web-styled `OrbitMenu` (`OrbitMenu.swift`).
/// Renders Light and Dark PNGs into `src/macos/build/evidence/macos-web-menus/` for visual verification
/// against the web `.orbit-menu` design (`Floating.css`).
@MainActor
final class OrbitMenuShotsTests: XCTestCase {

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/macos-web-menus")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: "/tmp/macos-web-menus")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func write<V: View>(_ name: String, _ view: V, size: CGSize, scheme: ColorScheme) throws {
        _ = NSApplication.shared
        let root = view
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, scheme)
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(origin: .zero, size: size)
        host.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.appearance = host.appearance
        window.contentView = host
        window.layoutIfNeeded()
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        host.layoutSubtreeIfNeeded()

        let scale = 2
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: Int(size.width) * scale,
            pixelsHigh: Int(size.height) * scale,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ))
        rep.size = size
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        XCTAssertGreaterThan(png.count, 4_000, "\(name) looks empty")
    }

    // MARK: - Normalization & Placement Unit Tests

    func testNormalizeCollapsesEmptySectionsAndEdgeDividers() {
        let nodes: [OrbitMenuNode] = [
            .divider,
            .section(header: nil, items: []),
            .section(header: "Group A", items: [
                .action(OrbitMenuAction("First") {}),
                .action(OrbitMenuAction("Disabled", disabled: true) {}),
            ]),
            .divider,
            .divider,
            .section(header: nil, items: [
                .action(OrbitMenuAction("Delete", role: .destructive) {}),
            ]),
            .divider,
        ]
        let entries = normalizeOrbitMenuNodes(nodes)
        let kinds = entries.map { entry -> String in
            switch entry {
            case let .header(_, text, _): return "H:\(text)"
            case let .action(_, a): return "A:\(a.title)"
            case let .submenu(_, s): return "S:\(s.title)"
            case .divider: return "DIV"
            }
        }
        XCTAssertEqual(kinds, ["H:Group A", "A:First", "A:Disabled", "DIV", "A:Delete"])

        let state = MacOrbitMenuLevelState(entries: entries)
        XCTAssertEqual(state.interactiveIDs.count, 2, "headers, dividers, and disabled rows are skipped")
    }

    func testRootPlacementFlipsAboveWhenNearBottom() {
        let visible = NSRect(x: 0, y: 0, width: 1200, height: 800)
        let anchorNearBottom = NSRect(x: 900, y: 40, width: 32, height: 32)
        let cardSize = CGSize(width: 240, height: 320)

        let origin = MacOrbitMenuController.rootPanelOrigin(
            anchorRect: anchorNearBottom,
            visible: visible,
            cardSize: cardSize,
            side: .bottom,
            align: .trailing
        )
        let cardOriginY = origin.y + OrbitTokens.Menu.shadowInset
        let cardOriginX = origin.x + OrbitTokens.Menu.shadowInset
        XCTAssertEqual(cardOriginY, anchorNearBottom.maxY + OrbitTokens.Menu.anchorGap, accuracy: 0.5,
                       "flips above anchor when not enough room below")
        XCTAssertEqual(cardOriginX, anchorNearBottom.maxX - cardSize.width, accuracy: 0.5,
                       "trailing-aligned right edge matches anchor right edge")
    }

    func testSubmenuPlacementFlipsLeftNearScreenRightEdge() {
        let visible = NSRect(x: 0, y: 0, width: 1000, height: 800)
        let inset = OrbitTokens.Menu.shadowInset
        let parentCardRect = NSRect(x: 740, y: 300, width: 240, height: 300)
        let panel = NSPanel(
            contentRect: parentCardRect.insetBy(dx: -inset, dy: -inset),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        let subSize = CGSize(width: 220, height: 200)
        let subOrigin = MacOrbitMenuController.submenuPanelOrigin(
            parentPanel: panel,
            rowMinYInCard: 48,
            subCardSize: subSize,
            visible: visible
        )
        let subCardX = subOrigin.x + inset
        XCTAssertLessThan(subCardX, parentCardRect.minX, "submenu flips to the left side when right side overflows")
    }

    // MARK: - Live NSPanel Presentation Test

    func testLiveControllerOpensChildPanelWithoutStealingKeyWindow() {
        _ = NSApplication.shared
        let parent = NSWindow(
            contentRect: NSRect(x: 120, y: 120, width: 640, height: 480),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        let anchor = NSView(frame: NSRect(x: 560, y: 420, width: 32, height: 32))
        parent.contentView?.addSubview(anchor)
        parent.makeKeyAndOrderFront(nil)

        let controller = MacOrbitMenuController()
        var closed = false
        controller.open(
            from: anchor,
            side: .bottom,
            align: .trailing,
            minWidth: 240,
            maxWidth: 340,
            maxHeight: 460,
            compact: false,
            wrapLabels: false,
            itemsProvider: {
                [
                    .action(OrbitMenuAction("Rename…", systemImage: "pencil") {}),
                    .divider,
                    .action(OrbitMenuAction("Delete", systemImage: "trash", role: .destructive) {}),
                ]
            },
            onClose: { closed = true }
        )

        XCTAssertTrue(controller.isOpen)
        XCTAssertEqual(parent.childWindows?.count, 1, "one floating child panel attached")
        XCTAssertFalse(closed)

        controller.close()
        XCTAssertFalse(controller.isOpen)
        XCTAssertTrue(closed)
        XCTAssertEqual(parent.childWindows?.count ?? 0, 0, "child panel removed on close")
    }

    func testOpeningMenuDismissesAndSuppressesWindowTooltips() {
        _ = NSApplication.shared
        defer { OrbitTooltipController.shared.hide() }

        let parent = NSWindow(
            contentRect: NSRect(x: 120, y: 120, width: 640, height: 480),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        let scopeTrigger = NSView(frame: NSRect(x: 480, y: 420, width: 58, height: 22))
        let folderMoreTrigger = NSView(frame: NSRect(x: 544, y: 420, width: 24, height: 24))
        parent.contentView?.addSubview(scopeTrigger)
        parent.contentView?.addSubview(folderMoreTrigger)
        parent.makeKeyAndOrderFront(nil)

        let tipConfig = OrbitTooltipConfig(text: "Rename or delete this folder")
        XCTAssertNotNil(OrbitTooltipController.shared.showImmediately(for: folderMoreTrigger, config: tipConfig, animated: false))
        XCTAssertNotNil(OrbitTooltipController.shared.activePanel)

        let controller = MacOrbitMenuController()
        controller.open(
            from: scopeTrigger,
            side: .bottom,
            align: .trailing,
            minWidth: 0,
            maxWidth: 340,
            maxHeight: 460,
            compact: false,
            wrapLabels: false,
            itemsProvider: {
                [
                    .action(OrbitMenuAction("Open", trailing: .check(true)) {}),
                    .action(OrbitMenuAction("Completed", trailing: .check(false)) {}),
                    .action(OrbitMenuAction("Trash", trailing: .check(false)) {}),
                ]
            },
            onClose: {}
        )

        XCTAssertTrue(MacOrbitMenuController.isAnyMenuOpen)
        XCTAssertNil(OrbitTooltipController.shared.activePanel, "opening an OrbitMenu dismisses any active tooltip")
        XCTAssertNil(
            OrbitTooltipController.shared.showImmediately(for: folderMoreTrigger, config: tipConfig, animated: false),
            "hovering an adjacent main-window control while a menu is open must not paint a tooltip over the menu"
        )
        XCTAssertNil(OrbitTooltipController.shared.activePanel)

        controller.close()
        XCTAssertFalse(MacOrbitMenuController.isAnyMenuOpen)
        XCTAssertNotNil(
            OrbitTooltipController.shared.showImmediately(for: folderMoreTrigger, config: tipConfig, animated: false),
            "tooltips resume once the menu closes"
        )
    }

    func testScopeMenuHugsContentAndKeepsStableWidthAcrossSelections() throws {
        func measure(selected: String) -> CGFloat {
            let entries = normalizeOrbitMenuNodes([
                .action(OrbitMenuAction("All", trailing: .check(selected == "All")) {}),
                .action(OrbitMenuAction("Open", trailing: .check(selected == "Open")) {}),
                .action(OrbitMenuAction("Completed", trailing: .check(selected == "Completed")) {}),
                .action(OrbitMenuAction("Trash", trailing: .check(selected == "Trash")) {}),
            ])
            let state = MacOrbitMenuLevelState(entries: entries)
            let probe = NSHostingView(rootView: MacOrbitMenuCard(
                state: state,
                minWidth: 0,
                maxWidth: 340,
                cardWidth: nil,
                onHoverItem: { _ in },
                onSelectAction: { _ in },
                onOpenSubmenu: { _, _ in },
                onHoverCard: { _ in }
            ))
            return ceil(probe.fittingSize.width)
        }

        let allWidth = measure(selected: "All")
        let openWidth = measure(selected: "Open")
        let completedWidth = measure(selected: "Completed")
        let trashWidth = measure(selected: "Trash")

        XCTAssertEqual(allWidth, openWidth, "reserved trailing check slot keeps width stable")
        XCTAssertEqual(openWidth, completedWidth, "reserved trailing check slot keeps width stable")
        XCTAssertEqual(openWidth, trashWidth, "reserved trailing check slot keeps width stable")
        XCTAssertGreaterThanOrEqual(openWidth, 120)
        XCTAssertLessThan(openWidth, 175, "scope menu hugs content like web instead of stretching to 200pt")

        let fullEntries = normalizeOrbitMenuNodes([
            .section(header: nil, items: [
                .action(OrbitMenuAction("All", trailing: .check(false)) {}),
                .action(OrbitMenuAction("Open", trailing: .check(true)) {}),
                .action(OrbitMenuAction("Completed", trailing: .check(false)) {}),
                .action(OrbitMenuAction("Trash", trailing: .check(false)) {}),
            ]),
            .section(header: nil, items: [
                .submenu(OrbitMenuSubmenu("Filter by Tag") {}),
                .action(OrbitMenuAction("Group by Tag", trailing: .check(false)) {}),
            ]),
            .section(header: nil, items: [
                .action(OrbitMenuAction(SessionFolderCopy.newFolder) {}),
            ]),
        ])
        let fullProbe = NSHostingView(rootView: MacOrbitMenuCard(
            state: MacOrbitMenuLevelState(entries: fullEntries),
            minWidth: 0,
            maxWidth: 340,
            cardWidth: nil,
            onHoverItem: { _ in },
            onSelectAction: { _ in },
            onOpenSubmenu: { _, _ in },
            onHoverCard: { _ in }
        ))
        let fullWidth = ceil(fullProbe.fittingSize.width)
        XCTAssertGreaterThanOrEqual(fullWidth, 150)
        XCTAssertLessThan(fullWidth, 210, "full scope menu stays compact like web")

        for scheme in [ColorScheme.light, .dark] {
            let state = MacOrbitMenuLevelState(entries: fullEntries)
            let scene = VStack(alignment: .trailing, spacing: OrbitTokens.Menu.anchorGap) {
                HStack(spacing: 4) {
                    Text("Open")
                        .foregroundStyle(OrbitTokens.Palette.text3)
                    Image(systemName: "chevron.down")
                        .font(.orbitScopeChevron)
                        .foregroundStyle(OrbitTokens.Palette.text4)
                }
                .font(.orbitListSubtitle)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                MacOrbitMenuCard(
                    state: state,
                    minWidth: fullWidth,
                    maxWidth: fullWidth,
                    cardWidth: fullWidth,
                    onHoverItem: { _ in },
                    onSelectAction: { _ in },
                    onOpenSubmenu: { _, _ in },
                    onHoverCard: { _ in }
                )
            }
            .padding(24)

            try write(
                scheme == .dark ? "scope-menu-dark" : "scope-menu-light",
                scene,
                size: CGSize(width: fullWidth + 48, height: 390),
                scheme: scheme
            )
        }
    }

    // MARK: - Visual Snapshot Captures (Light & Dark)

    func testSessionHeaderMenuShots() throws {
        let entries = normalizeOrbitMenuNodes([
            .section(header: nil, items: [
                .action(OrbitMenuAction("Complete Session", systemImage: "checkmark.circle") {}),
                .action(OrbitMenuAction("Rename…", systemImage: "pencil") {}),
                .action(OrbitMenuAction("Pin", systemImage: "pin") {}),
                .action(OrbitMenuAction("Move…", systemImage: "folder") {}),
                .action(OrbitMenuAction("Tags…", systemImage: "tag", trailing: .text("2")) {}),
            ]),
            .section(header: nil, items: [
                .action(OrbitMenuAction("Copy Link", systemImage: "link") {}),
            ]),
            .section(header: nil, items: [
                .action(OrbitMenuAction("Agent tools", systemImage: "puzzlepiece.extension",
                                        trailing: .status("Connected", tone: .ok)) {}),
                .action(OrbitMenuAction("Settings…", systemImage: "gearshape") {}),
            ]),
            .section(header: nil, items: [
                .action(OrbitMenuAction("Move to Trash", systemImage: "trash", role: .destructive) {}),
            ]),
        ])

        for scheme in [ColorScheme.light, .dark] {
            let state = MacOrbitMenuLevelState(entries: entries)
            state.highlightedID = entries.first(where: {
                if case let .action(_, a) = $0 { return a.title == "Rename…" }
                return false
            })?.id

            let probe = NSHostingView(rootView: MacOrbitMenuCard(
                state: state,
                minWidth: OrbitTokens.Menu.sessionHeaderMinWidth,
                maxWidth: 340,
                cardWidth: nil,
                onHoverItem: { _ in },
                onSelectAction: { _ in },
                onOpenSubmenu: { _, _ in },
                onHoverCard: { _ in }
            ))
            let cardWidth = ceil(max(probe.fittingSize.width, OrbitTokens.Menu.sessionHeaderMinWidth))
            XCTAssertGreaterThanOrEqual(cardWidth, 240)
            XCTAssertLessThanOrEqual(cardWidth, 300, "session menu stays compact while fitting Agent tools + Connected")

            let scene = VStack(alignment: .trailing, spacing: 6) {
                HStack(spacing: 10) {
                    MacMenuIconTrigger(systemImage: "ellipsis", isOpen: true, size: 32)
                    Image(systemName: "square.and.arrow.up")
                        .font(.orbitGlyph)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .frame(width: 32, height: 32)
                }
                HStack {
                    MacOrbitMenuCard(
                        state: state,
                        minWidth: cardWidth,
                        maxWidth: cardWidth,
                        cardWidth: cardWidth,
                        onHoverItem: { _ in },
                        onSelectAction: { _ in },
                        onOpenSubmenu: { _, _ in },
                        onHoverCard: { _ in }
                    )
                    Spacer().frame(width: 42)
                }
            }
            .padding(28)

            try write(
                scheme == .dark ? "session-menu-dark" : "session-menu-light",
                scene,
                size: CGSize(width: cardWidth + 106, height: 500),
                scheme: scheme
            )
        }
    }

    func testComposerCascadeAndAccountMenuShots() throws {
        let modelEntries = normalizeOrbitMenuNodes([
            .section(header: "Claude Code", items: []),
            .section(header: nil, items: [
                .submenu(OrbitMenuSubmenu("Provider", trailing: .text("Claude")) { }),
            ]),
            .section(header: nil, items: [
                .action(OrbitMenuAction("Claude Opus 4.6", selected: true) {}),
                .action(OrbitMenuAction("Claude Sonnet 4.6") {}),
                .action(OrbitMenuAction("Claude Haiku 4.5") {}),
            ]),
            .section(header: nil, items: [
                .submenu(OrbitMenuSubmenu("Effort", trailing: .text("High")) { }),
                .submenu(OrbitMenuSubmenu("Speed", trailing: .text("Standard")) { }),
            ]),
        ])

        let providerEntries = normalizeOrbitMenuNodes([
            .section(header: "On this Mac", items: [
                .action(OrbitMenuAction("Automatic", subtitle: "Switches to soonest reset", selected: true) {}),
                .action(OrbitMenuAction("work@orbit.dev", trailing: .text("88% left")) {}),
            ]),
            .section(header: "Keys", items: [
                .action(OrbitMenuAction("Anthropic API", trailing: .text("API key")) {}),
            ]),
        ])

        for scheme in [ColorScheme.light, .dark] {
            let mainState = MacOrbitMenuLevelState(entries: modelEntries)
            if let providerEntry = modelEntries.first(where: {
                if case .submenu(_, let s) = $0 { return s.title == "Provider" }
                return false
            }) {
                mainState.openSubmenuID = providerEntry.id
            }
            let subState = MacOrbitMenuLevelState(entries: providerEntries)

            let scene = HStack(alignment: .top, spacing: -4) {
                MacOrbitMenuCard(
                    state: mainState,
                    minWidth: 250,
                    maxWidth: 250,
                    cardWidth: 250,
                    onHoverItem: { _ in },
                    onSelectAction: { _ in },
                    onOpenSubmenu: { _, _ in },
                    onHoverCard: { _ in }
                )
                MacOrbitMenuCard(
                    state: subState,
                    minWidth: 260,
                    maxWidth: 260,
                    cardWidth: 260,
                    onHoverItem: { _ in },
                    onSelectAction: { _ in },
                    onOpenSubmenu: { _, _ in },
                    onHoverCard: { _ in }
                )
                .padding(.top, 26)
            }
            .padding(28)

            try write(
                scheme == .dark ? "composer-cascade-dark" : "composer-cascade-light",
                scene,
                size: CGSize(width: 580, height: 390),
                scheme: scheme
            )
        }
    }

    func testWebAlignedAccountMenuShots() throws {
        let applePath = MachineOSMark.path("darwin")!
        let linuxPath = MachineOSMark.path("linux")!

        let accountEntries = normalizeOrbitMenuNodes([
            .section(header: nil, items: [
                .action(OrbitMenuAction(
                    "jianghailong.rd",
                    id: "profile",
                    boldTitle: true,
                    subtitle: "jianghailong.rd@gmail.com",
                    subtitleTone: .secondary,
                    icon: .avatar(photo: nil, name: "jianghailong.rd"),
                    minHeight: 64
                ) {}),
            ]),
            .section(header: nil, items: [
                .submenu(OrbitMenuSubmenu(
                    "Appearance",
                    id: "appearance",
                    systemImage: "paintpalette",
                    trailing: .text("System", tone: .secondary)
                ) {}),
                .submenu(OrbitMenuSubmenu(
                    "Machines",
                    id: "machines",
                    systemImage: "desktopcomputer",
                    trailing: .text("2 of 3 online", tone: .secondary)
                ) {}),
                .action(OrbitMenuAction(
                    "Model routing",
                    id: "model-routing",
                    systemImage: "list.number",
                    trailing: .text("Balance", tone: .secondary)
                ) {}),
                .action(OrbitMenuAction("Help center", id: "help", systemImage: "questionmark.circle") {}),
                .action(OrbitMenuAction("Settings", id: "settings", systemImage: "gearshape") {}),
                .action(OrbitMenuAction("Admin", id: "admin", systemImage: "person.2") {}),
            ]),
            .section(header: nil, items: [
                .action(OrbitMenuAction("Sign out", id: "sign-out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {}),
            ]),
        ])

        let machinesEntries = normalizeOrbitMenuNodes([
            .section(header: nil, items: [
                .action(OrbitMenuAction(
                    "Orbit Cloud",
                    id: "machine-cloud",
                    icon: .system("cloud", tone: .brand),
                    trailing: .trailingDot(.ok),
                    iconInLabel: true
                ) {}),
                .action(OrbitMenuAction(
                    "MacBook Pro",
                    id: "machine-mbp",
                    icon: .vectorPath(applePath, tone: .quiet),
                    trailing: .trailingDot(.ok),
                    iconInLabel: true
                ) {}),
                .action(OrbitMenuAction(
                    "build-box",
                    id: "machine-linux",
                    icon: .vectorPath(linuxPath, tone: .quiet),
                    trailing: .trailingDot(.quiet, label: "Offline"),
                    iconInLabel: true
                ) {}),
            ]),
            .section(header: nil, items: [
                .action(OrbitMenuAction("Add a machine", id: "machines-add", icon: .system("plus", tone: .quiet), iconInLabel: true) {}),
            ]),
        ])

        for scheme in [ColorScheme.light, .dark] {
            let mainState = MacOrbitMenuLevelState(entries: accountEntries)
            if let machinesEntry = accountEntries.first(where: {
                if case .submenu(_, let s) = $0 { return s.title == "Machines" }
                return false
            }) {
                mainState.openSubmenuID = machinesEntry.id
            }
            let subState = MacOrbitMenuLevelState(entries: machinesEntries)

            let scene = HStack(alignment: .top, spacing: -4) {
                MacOrbitMenuCard(
                    state: mainState,
                    minWidth: 280,
                    maxWidth: 280,
                    cardWidth: 280,
                    itemMinHeight: 44,
                    onHoverItem: { _ in },
                    onSelectAction: { _ in },
                    onOpenSubmenu: { _, _ in },
                    onHoverCard: { _ in }
                )
                MacOrbitMenuCard(
                    state: subState,
                    minWidth: 240,
                    maxWidth: 240,
                    cardWidth: 240,
                    itemMinHeight: 44,
                    onHoverItem: { _ in },
                    onSelectAction: { _ in },
                    onOpenSubmenu: { _, _ in },
                    onHoverCard: { _ in }
                )
                .padding(.top, 124)
            }
            .padding(28)

            try write(
                scheme == .dark ? "account-menu-dark" : "account-menu-light",
                scene,
                size: CGSize(width: 600, height: 500),
                scheme: scheme
            )
        }
    }
}
