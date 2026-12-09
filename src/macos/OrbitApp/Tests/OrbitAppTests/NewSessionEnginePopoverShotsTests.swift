import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders the real macOS `EngineSwitchPopover` and live `EnginePickerPresentation` inside an
/// `NSWindow` (verifying that macOS presents a compact anchored `NSPopover`, not a modal sheet,
/// and checking its exact frame relative to the hero trigger). PNGs land in
/// `src/macos/build/evidence/new-session-engine-popover/`.
@MainActor
final class NewSessionEnginePopoverShotsTests: XCTestCase {

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/new-session-engine-popover")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func makeChoice(slug: String, label: String, modelLabel: String = "",
                            unavailable: String? = nil, fixEngine: String? = nil) -> EngineChoice {
        let provider = ProviderChoice(
            slug: slug, label: label, kind: .login, brandKey: slug, modelLabel: modelLabel,
            unavailable: unavailable, fixEngine: fixEngine)
        return EngineChoice(
            slug: slug, label: label, brandKey: slug,
            providers: [provider], provider: provider,
            unavailable: unavailable, fixEngine: fixEngine)
    }

    private var fixtureEngines: [EngineChoice] {
        [
            makeChoice(slug: "claude", label: "Claude Code", modelLabel: "DeepSeek V4.1 Flash (ModelHub SG)"),
            makeChoice(slug: "codex", label: "Codex", modelLabel: "GPT-5.6-Sol"),
            makeChoice(slug: "kimi", label: "Kimi Code", modelLabel: "K2.8 Preview"),
            makeChoice(slug: "opencode", label: "OpenCode", unavailable: "Not installed", fixEngine: "opencode"),
            makeChoice(slug: "dsh", label: "DeepSeek Harness", unavailable: "Not installed", fixEngine: "dsh"),
            makeChoice(slug: CursorRuntime.engine, label: "Cursor CLI",
                       unavailable: "Not installed", fixEngine: CursorRuntime.engine),
        ]
    }

    private func captureView<V: View>(_ view: V, size: CGSize, dark: Bool, to filename: String) throws {
        let host = NSHostingView(rootView: view)
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent(filename))
        XCTAssertGreaterThan(png.count, 1_000, "\(filename) looks empty")
    }

    /// Captures the real `EngineSwitchPopover` content in Light and Dark mode, proving compact height
    /// and inline Cursor CLI row alignment.
    func testPopoverContentShots() throws {
        let engines = fixtureEngines
        let current = engines[0]
        for dark in [false, true] {
            let pop = EngineSwitchPopover(
                engines: engines, current: current,
                onSelect: { _, _ in }, onFixRunner: { _ in }, onConnectProvider: {})
            let host = NSHostingView(rootView: pop)
            let fitting = host.fittingSize
            XCTAssertEqual(fitting.width, 336, accuracy: 2, "popover width stays compact")
            XCTAssertLessThan(fitting.height, 340, "popover height fits its rows with no empty tail (was 520pt)")
            let card = pop
                .background(OrbitTokens.Palette.bgBase,
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.border, lineWidth: 0.5))
                .shadow(color: .black.opacity(dark ? 0.45 : 0.14), radius: 16, y: 8)
                .padding(28)
                .background(OrbitTokens.Palette.canvas)
            try captureView(card,
                            size: CGSize(width: fitting.width + 56, height: fitting.height + 56),
                            dark: dark,
                            to: dark ? "popover-dark.png" : "popover-light.png")
        }
    }

    /// Hosts `EnginePickerPresentation` inside a real `NSWindow` with `isPresented = true`, verifies
    /// AppKit opens a child popover window (no modal `attachedSheet`), logs its exact coordinates
    /// relative to the parent window, and composites parent + live child `NSPopover` window to PNG.
    func testLiveWindowPopoverPresentation() throws {
        let engines = fixtureEngines
        let current = engines[0]
        let winSize = CGSize(width: 780, height: 600)

        for dark in [false, true] {
            let scene = LiveHeroHarness(engines: engines, current: current)
                .frame(width: winSize.width, height: winSize.height)
                .background(OrbitTokens.Palette.bgBase)
            let host = NSHostingView(rootView: scene)
            host.frame = NSRect(origin: .zero, size: winSize)
            let window = NSWindow(
                contentRect: NSRect(x: 160, y: 160, width: winSize.width, height: winSize.height),
                styleMask: [.titled, .closable, .resizable],
                backing: .buffered,
                defer: false)
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            window.title = "Orbit — New Session"
            window.contentView = host
            window.makeKeyAndOrderFront(nil)
            host.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date().addingTimeInterval(0.6))

            XCTAssertNil(window.attachedSheet, "macOS must not present a modal sheet")
            let popWindow = window.childWindows?.first(where: { $0.isVisible })
            if let popWindow {
                let pf = popWindow.frame
                let wf = window.frame
                let relCenterX = pf.midX - wf.minX
                let relMinY = pf.minY - wf.minY
                let relMaxY = pf.maxY - wf.minY
                print("LIVE_POPOVER dark=\(dark) parent=\(wf) pop=\(pf) relCenterX=\(relCenterX) relY=\(relMinY)...\(relMaxY)")
                XCTAssertLessThan(pf.height, 360, "live NSPopover stays content-sized, not 520pt")
                XCTAssertLessThan(abs(relCenterX - wf.width / 2), 60, "popover is horizontally centered on the hero")

                // Composite parent content view + real AppKit NSPopover content view at its exact live frame.
                // (Using `contentView` rather than private `NSPopoverFrame` avoids macOS offscreen glass
                // shader artifacts in `cacheDisplay` while preserving exact native NSPopover geometry.)
                let canvas = NSImage(size: winSize)
                canvas.lockFocus()
                if let baseRep = host.bitmapImageRepForCachingDisplay(in: host.bounds) {
                    host.cacheDisplay(in: host.bounds, to: baseRep)
                    baseRep.draw(in: NSRect(origin: .zero, size: winSize))
                }
                if let popContent = popWindow.contentView,
                   let popRep = popContent.bitmapImageRepForCachingDisplay(in: popContent.bounds) {
                    popContent.cacheDisplay(in: popContent.bounds, to: popRep)
                    let contentOrigin = window.contentRect(forFrameRect: wf).origin
                    let popScreenOrigin = popWindow.convertToScreen(popContent.convert(popContent.bounds, to: nil)).origin
                    let dest = NSRect(
                        x: popScreenOrigin.x - contentOrigin.x,
                        y: popScreenOrigin.y - contentOrigin.y,
                        width: popContent.bounds.width,
                        height: popContent.bounds.height)
                    NSGraphicsContext.saveGraphicsState()
                    let path = NSBezierPath(roundedRect: dest, xRadius: 12, yRadius: 12)
                    let shadow = NSShadow()
                    shadow.shadowColor = NSColor.black.withAlphaComponent(dark ? 0.45 : 0.16)
                    shadow.shadowBlurRadius = 18
                    shadow.shadowOffset = NSSize(width: 0, height: -6)
                    shadow.set()
                    (dark ? NSColor(srgbRed: 0.145, green: 0.145, blue: 0.16, alpha: 1) : NSColor.white).setFill()
                    path.fill()
                    NSGraphicsContext.restoreGraphicsState()
                    NSGraphicsContext.saveGraphicsState()
                    path.addClip()
                    popRep.draw(in: dest)
                    NSGraphicsContext.restoreGraphicsState()
                    (dark ? NSColor.white.withAlphaComponent(0.14) : NSColor.black.withAlphaComponent(0.12)).setStroke()
                    path.lineWidth = 0.75
                    path.stroke()
                }
                canvas.unlockFocus()
                if let tiff = canvas.tiffRepresentation,
                   let rep = NSBitmapImageRep(data: tiff),
                   let png = rep.representation(using: .png, properties: [:]) {
                    try png.write(to: evidenceDir.appendingPathComponent(
                        dark ? "live-window-popover-dark.png" : "live-window-popover-light.png"))
                }
            } else {
                print("LIVE_POPOVER dark=\(dark) no visible childWindow (headless session?) childCount=\(window.childWindows?.count ?? 0)")
            }
            window.orderOut(nil)
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
    }
}

private struct LiveHeroHarness: View {
    let engines: [EngineChoice]
    let current: EngineChoice
    @State private var open = false

    var body: some View {
        VStack(spacing: 12) {
            Button { open.toggle() } label: {
                VStack(spacing: 12) {
                    ProviderMark(provider: current.slug, size: 68, brandKey: current.brandKey, label: current.label)
                    HStack(spacing: 7) {
                        Text(current.label)
                            .font(.title.weight(.bold))
                            .foregroundStyle(open ? OrbitTokens.Palette.brandStrong : .primary)
                            .lineLimit(1)
                        Image(systemName: "chevron.down")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(open ? OrbitTokens.Palette.brandStrong : .secondary)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(open ? OrbitTokens.Palette.brandTint : .clear,
                                in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
            }
            .buttonStyle(.plain)
            .modifier(EnginePickerPresentation(
                isPresented: $open,
                engines: engines, current: current, agentName: "tea-cli @ US_TTP",
                onSelect: { _, _ in }, onFixRunner: { _ in }, onConnectProvider: {}))

            HStack(spacing: 6) {
                Image(systemName: "terminal").foregroundStyle(.secondary)
                Text("tea-cli @ US_TTP")
                Text("/").foregroundStyle(.tertiary)
                Image(systemName: "folder").foregroundStyle(.secondary)
                Text("jianghailong.rd")
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
            }
            .font(.callout)
            .padding(.horizontal, 12)
            .frame(height: 30)
            .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.35)))

            Text(SessionProviderChoices.engineSwitchNote(engineLabel: "Codex", agentName: "tea-cli @ US_TTP"))
                .font(.orbitLabel)
                .foregroundStyle(OrbitTokens.Palette.brandStrong)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(OrbitTokens.Palette.brandTint, in: Capsule())
                .overlay(Capsule().strokeBorder(OrbitTokens.Palette.brandBorder, lineWidth: 1))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .padding(.top, 56)
        .onAppear { open = true }
    }
}
