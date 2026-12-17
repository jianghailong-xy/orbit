import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders the macOS collapsed sidebar rail (`CollapsedRailSectionItem`, `CollapsedRailWorkspaceItem`,
/// `CollapsedRailNeedsYouBadge`) in light and dark modes beside a mock page panel so visual parity
/// with the web's collapsed rail can be inspected directly.
@MainActor
final class CollapsedSidebarRailShotsTests: XCTestCase {

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/collapsed-rail-macos")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: "/tmp/collapsed-rail-macos")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func write<V: View>(_ name: String, _ view: V, size: CGSize, scheme: ColorScheme) throws {
        let root = view
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .environment(\.colorScheme, scheme)
        // `ImageRenderer` cannot draw AppKit-backed controls (every rail `Button` came out as SwiftUI's yellow
        // placeholder), so draw a hosting view's own display into a 2x bitmap instead.
        let host = NSHostingView(rootView: root)
        host.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        host.frame = CGRect(origin: .zero, size: size)
        host.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = size
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        XCTAssertGreaterThan(png.count, 1_000, "\(name) looks empty")
    }

    /// The collapsed shell on one window bar (project "macOS one window bar", layout A): the web's 56pt rail windowed and
    /// fullscreen alike, the traffic lights and the column's head on the grey bar (center_y = 30pt), the white card from
    /// y = 52pt. Windowed, Show Sidebar is the rail's first item under the lights; fullscreen, it is in the top band.
    private func sampleRailAndPanel(fullScreen: Bool) -> some View {
        let sections: [SidebarSectionRow] = [
            SidebarSectionRow(.projects, waiting: 0),
            SidebarSectionRow(.tasks, waiting: 0),
            SidebarSectionRow(.scheduled, waiting: 0),
            SidebarSectionRow(.wiki, waiting: 98),
            SidebarSectionRow(.drive, waiting: 0),
        ]
        let workspaces: [(String, String, Bool, CollapsedRailWorkspaceMark)] = [
            ("orbit-ws01", "HPC", true, CollapsedRailLogic.workspaceMark(managed: nil, offline: false, running: true, diskHeld: false, needsYou: 0)),
            ("orbit-ws02", "Orbit Cloud", false, CollapsedRailLogic.workspaceMark(managed: nil, offline: false, running: false, diskHeld: false, needsYou: 2)),
            ("orbit-ws03", "workstation", false, CollapsedRailLogic.workspaceMark(managed: nil, offline: false, running: false, diskHeld: false, needsYou: 0)),
            ("wikova", "wikova", false, CollapsedRailLogic.workspaceMark(managed: nil, offline: false, running: true, diskHeld: false, needsYou: 0)),
            ("cloud-ws", "Orbit Cloud", false, CollapsedRailWorkspaceMark(needsYou: nil, corner: .managed(.idle))),
            ("disk-low", "HPC", false, CollapsedRailLogic.workspaceMark(managed: nil, offline: false, running: true, diskHeld: true, needsYou: 1)),
            ("win-box", "windows", false, CollapsedRailLogic.workspaceMark(managed: nil, offline: true, running: false, diskHeld: false, needsYou: 0)),
        ]

        return ZStack(alignment: .topLeading) {
            HStack(spacing: 0) {
                VStack(spacing: 0) {
                    ZStack(alignment: .top) {
                        if fullScreen {
                            CollapsedRailToggleItem {}
                                .padding(.top, MacChromeLayout.horizonCenterY - OrbitTokens.Sidebar.railItemSize / 2)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: OrbitTokens.Sidebar.brandHeight)

                    VStack(spacing: 4) {
                        if !fullScreen { CollapsedRailToggleItem {} }
                        ForEach(sections) { row in
                            CollapsedRailSectionItem(row: row, selected: false) {}
                        }
                        Rectangle()
                            .fill(OrbitTokens.Palette.borderSubtle)
                            .frame(width: OrbitTokens.Sidebar.railDividerWidth, height: 1)
                            .padding(.vertical, 4)
                        ForEach(Array(workspaces.enumerated()), id: \.offset) { _, ws in
                            CollapsedRailWorkspaceItem(
                                name: ws.0,
                                runnerLabel: ws.1,
                                selected: ws.2,
                                mark: ws.3,
                                tooltip: ws.0
                            ) {}
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)

                    Spacer(minLength: 0)

                    Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                    AvatarMonogram(name: "Long", diameter: OrbitTokens.Sidebar.avatar)
                        .frame(maxWidth: .infinity, minHeight: OrbitTokens.Sidebar.accountHeight)
                        .padding(OrbitTokens.Space.sidebarInset)
                }
                .frame(width: MacChromeLayout.railWidth(fullScreen: fullScreen))
                .background(OrbitTokens.Palette.canvas)

                // White page panel beside the rail: its head on the window bar (center_y = 30pt), its card from y = 52pt.
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 8) {
                        Circle().fill(OrbitTokens.Palette.successSolid).frame(width: 8, height: 8)
                        Text("orbit-ws01").font(.orbitHeader).foregroundStyle(OrbitTokens.Palette.text1)
                    }
                    .macWindowBarHead(leading: OrbitTokens.Space.sessionColGutter, leftmost: true)
                    Spacer()
                }
                .macWindowBarColumn()
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .clipShape(MacWindowBarPanelShape())
                .background(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous)
                        .fill(OrbitTokens.Palette.bgBase)
                        .overlay(
                            RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous)
                                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
                        )
                        .padding(.top, MacChromeLayout.windowBarHeight)
                )
                .padding(.top, OrbitTokens.Space.panelGap)
                .padding(.bottom, OrbitTokens.Space.panelGap)
                .padding(.trailing, OrbitTokens.Space.panelGap)
                .background(OrbitTokens.Palette.canvas)
            }
            .environment(\.macWindowBarLeadingClearance,
                         MacChromeLayout.windowBarLeadingClearance(railShown: true, collapsed: false, fullScreen: fullScreen))

            // Simulated traffic lights (centres x = 20/40/60, center_y = 30) on the grey window bar when windowed
            if !fullScreen {
                HStack(spacing: 8) {
                    Circle().fill(Color(red: 1, green: 0.37, blue: 0.34)).frame(width: 12, height: 12)
                    Circle().fill(Color(red: 1, green: 0.74, blue: 0.18)).frame(width: 12, height: 12)
                    Circle().fill(Color(red: 0.15, green: 0.79, blue: 0.25)).frame(width: 12, height: 12)
                }
                .padding(.leading, 14)
                .padding(.top, MacChromeLayout.horizonCenterY - 6)
            }
        }
    }

    func testCollapsedRailLightAndDarkShots() throws {
        let size = CGSize(width: 480, height: 720)
        try write("collapsed-rail-light", sampleRailAndPanel(fullScreen: false), size: size, scheme: .light)
        try write("collapsed-rail-dark", sampleRailAndPanel(fullScreen: false), size: size, scheme: .dark)
        try write("collapsed-rail-fullscreen-light", sampleRailAndPanel(fullScreen: true), size: size, scheme: .light)
        try write("collapsed-rail-fullscreen-dark", sampleRailAndPanel(fullScreen: true), size: size, scheme: .dark)
    }

    /// Regression test: hosting the real `CollapsedSidebarRail` inside an `HStack` beside a
    /// greedy page panel must keep the rail strictly at `collapsedWidth` (56pt), never splitting
    /// the window 50/50 with the panel.
    func testCollapsedRailStaysFixedWidthInHStack() throws {
        final class WidthBox { var value: CGFloat = 0 }
        let model = AppModel()
        let railWidth = WidthBox()
        let panelWidth = WidthBox()

        let root = HStack(spacing: 0) {
            CollapsedSidebarRail()
                .background(GeometryReader { geo -> Color in
                    railWidth.value = geo.size.width
                    return Color.clear
                })
            Color.white
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(GeometryReader { geo -> Color in
                    panelWidth.value = geo.size.width
                    return Color.clear
                })
        }
        .environment(model)
        .frame(width: 1100, height: 720)

        let renderer = ImageRenderer(content: root)
        _ = try XCTUnwrap(renderer.nsImage)

        XCTAssertEqual(OrbitTokens.Sidebar.collapsedWidth, 56)
        XCTAssertEqual(railWidth.value, 56, accuracy: 0.5,
                       "CollapsedSidebarRail must stay fixed at 56pt instead of expanding to half the window")
        XCTAssertEqual(panelWidth.value, 1044, accuracy: 0.5,
                       "The page panel beside the collapsed rail must get the remaining width")
    }

    /// The rail is the web's 56pt windowed and fullscreen alike. The traffic lights (x 13…67) reach past it, but on the
    /// grey window bar: their foot (y 36) is above every white card's top (y 52), so no light overlaps a panel.
    func testCollapsedRailIs56BothStatesAndTheLightsStayOnTheBar() {
        XCTAssertEqual(MacChromeLayout.railWidth(fullScreen: false), 56)
        XCTAssertEqual(MacChromeLayout.railWidth(fullScreen: true), 56)
        XCTAssertEqual(MacChromeLayout.railWidth(fullScreen: false), OrbitTokens.Sidebar.collapsedWidth)
        XCTAssertEqual(MacChromeLayout.panelTop, 52)
        XCTAssertLessThanOrEqual(MacChromeLayout.horizonCenterY + 7, MacChromeLayout.panelTop - 16)
        // The column head beside the windowed rail starts past the lights (x 78 > 67).
        XCTAssertGreaterThan(
            MacChromeLayout.railWidth(fullScreen: false)
                + MacChromeLayout.windowBarLeadingClearance(railShown: true, collapsed: false, fullScreen: false),
            MacChromeLayout.trafficLightsMaxX)
    }
}
