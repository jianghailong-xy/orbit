import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Real AppKit/SwiftUI visual snapshots and assertions for the redesigned macOS Mission Control
/// menu bar popover (`MenuBarContent`) and Multi-Agent Orbit icon (`MenuBarIcon`).
/// Renders 2x Retina PNGs into `src/macos/build/evidence/macos-menubar-redesign/` (gitignored).
@MainActor
final class MenuBarShotsTests: XCTestCase {

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/macos-menubar-redesign")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: "/tmp/macos-menubar-redesign")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func write<V: View>(_ name: String, _ view: V, size: CGSize, scheme: ColorScheme) throws {
        _ = NSApplication.shared
        let root = view
            .frame(width: size.width, height: size.height, alignment: .center)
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
        RunLoop.main.run(until: Date().addingTimeInterval(0.08))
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
        XCTAssertGreaterThan(png.count, 2_000, "\(name) looks empty")
    }

    private func popoverShell<Content: View>(scheme: ColorScheme, badge: String? = "8", @ViewBuilder content: () -> Content) -> some View {
        // Simulate a colored macOS desktop wallpaper + frosted translucent glass popover
        // so glass contrast and translucent card layers match real macOS `MenuBarExtra` rendering.
        let backdrop = LinearGradient(
            colors: scheme == .dark
                ? [Color(red: 0.08, green: 0.13, blue: 0.25), Color(red: 0.14, green: 0.11, blue: 0.18)]
                : [Color(red: 0.21, green: 0.31, blue: 0.49), Color(red: 0.34, green: 0.36, blue: 0.48)],
            startPoint: .topTrailing,
            endPoint: .bottomLeading
        )
        let glassTint = scheme == .dark
            ? Color(red: 0.12, green: 0.14, blue: 0.19).opacity(0.68)
            : Color(red: 0.88, green: 0.92, blue: 0.99).opacity(0.58)
        let border = scheme == .dark
            ? Color.white.opacity(0.20)
            : Color.white.opacity(0.55)
        return ZStack {
            backdrop
            VStack(alignment: .leading, spacing: 6) {
                // Simulated macOS menu bar strip showing the real `MenuBarIcon.image`
                HStack(spacing: 8) {
                    HStack(spacing: 5) {
                        Image(nsImage: MenuBarIcon.image)
                            .renderingMode(.template)
                        if let badge {
                            Text(badge)
                                .font(.system(size: 12, weight: .semibold))
                                .monospacedDigit()
                        }
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(Color.white.opacity(0.22), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                    Spacer()
                    Text("12:00")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.white.opacity(0.75))
                }
                .padding(.horizontal, 10)
                .frame(width: 308, height: 28)
                .background(Color(red: 0.08, green: 0.11, blue: 0.18).opacity(0.55),
                            in: RoundedRectangle(cornerRadius: 7, style: .continuous))

                content()
                    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .background(glassTint, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .strokeBorder(border, lineWidth: 0.8)
                    )
                    .shadow(color: .black.opacity(scheme == .dark ? 0.55 : 0.25), radius: 18, y: 8)
            }
        }
    }

    func testMenuBarIconPropertiesAndRealMacSnapshots() throws {
        // Verify icon image metadata directly on AppKit
        let icon = MenuBarIcon.image
        XCTAssertTrue(icon.isTemplate, "MenuBarIcon must be a template image")
        XCTAssertEqual(icon.size, NSSize(width: 18, height: 18))
        XCTAssertEqual(icon.accessibilityDescription, "Orbitd")

        // 1. Icon specimen (real AppKit template image on Dark & Light bars + enlarged)
        let iconSpecimen = VStack(alignment: .leading, spacing: 14) {
            Text("MenuBarIcon (18pt AppKit)")
                .font(.system(size: 13, weight: .semibold))
            HStack(spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 10).fill(Color(red: 0.95, green: 0.96, blue: 0.98))
                    Image(nsImage: icon)
                        .renderingMode(.template)
                        .resizable()
                        .interpolation(.high)
                        .frame(width: 48, height: 48)
                        .foregroundStyle(.black)
                }
                .frame(width: 96, height: 76)

                ZStack {
                    RoundedRectangle(cornerRadius: 10).fill(Color(red: 0.11, green: 0.12, blue: 0.15))
                    Image(nsImage: icon)
                        .renderingMode(.template)
                        .resizable()
                        .interpolation(.high)
                        .frame(width: 48, height: 48)
                        .foregroundStyle(.white)
                }
                .frame(width: 96, height: 76)
            }
            HStack(spacing: 10) {
                Label { Text("8").font(.system(size: 12, weight: .semibold)) } icon: {
                    Image(nsImage: icon).renderingMode(.template)
                }
                .labelStyle(.titleAndIcon)
                .foregroundStyle(.white)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(Color.white.opacity(0.20), in: RoundedRectangle(cornerRadius: 5))
                Spacer()
                Text("Dark bar (18pt)")
                    .font(.system(size: 11))
                    .foregroundStyle(.white.opacity(0.6))
            }
            .padding(.horizontal, 10)
            .frame(width: 204, height: 30)
            .background(Color(red: 0.09, green: 0.10, blue: 0.13), in: RoundedRectangle(cornerRadius: 7))

            HStack(spacing: 10) {
                Image(nsImage: icon)
                    .renderingMode(.template)
                    .foregroundStyle(.black)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 4)
                    .background(Color.black.opacity(0.08), in: RoundedRectangle(cornerRadius: 5))
                Spacer()
                Text("Light bar (18pt)")
                    .font(.system(size: 11))
                    .foregroundStyle(.black.opacity(0.55))
            }
            .padding(.horizontal, 10)
            .frame(width: 204, height: 30)
            .background(Color(red: 0.93, green: 0.94, blue: 0.96), in: RoundedRectangle(cornerRadius: 7))
        }
        .padding(18)
        .background(Color.white)
        try write("01-menubar-icon", iconSpecimen, size: CGSize(width: 240, height: 214), scheme: .light)

        // 2. Light Mode — Attention + Running Runner
        let attentionModel = AppModel()
        attentionModel.signedIn = true
        attentionModel.instanceField = "orbitd.io"
        attentionModel.menuSummary = MenuBarSummary(needsYou: 8, running: 13, queued: 2, badge: "8", items: [])
        let runningRunner = MenuBarRunnerSnapshot(
            hasLocalRunner: true, name: "JD4JT9Y0T1", serviceInstalled: true,
            running: true, installing: false, tooltip: "Running · pid 28201"
        )
        try write(
            "02-popover-light-attention",
            popoverShell(scheme: .light) {
                MenuBarContent(runnerSnapshotOverride: runningRunner)
                    .environment(attentionModel)
            },
            size: CGSize(width: 368, height: 460),
            scheme: .light
        )

        // 3. Dark Mode — Attention + Running Runner
        try write(
            "03-popover-dark-attention",
            popoverShell(scheme: .dark) {
                MenuBarContent(runnerSnapshotOverride: runningRunner)
                    .environment(attentionModel)
            },
            size: CGSize(width: 368, height: 460),
            scheme: .dark
        )

        // 4. Dark Mode — All Clear + Stopped Runner
        let clearModel = AppModel()
        clearModel.signedIn = true
        clearModel.instanceField = "orbitd.io"
        clearModel.menuSummary = MenuBarSummary(needsYou: 0, running: 13, queued: 0, badge: nil, items: [])
        let stoppedRunner = MenuBarRunnerSnapshot(
            hasLocalRunner: true, name: "JD4JT9Y0T1", serviceInstalled: true,
            running: false, installing: false, tooltip: "Stopped"
        )
        try write(
            "04-popover-dark-all-clear",
            popoverShell(scheme: .dark, badge: nil) {
                MenuBarContent(runnerSnapshotOverride: stoppedRunner)
                    .environment(clearModel)
            },
            size: CGSize(width: 368, height: 460),
            scheme: .dark
        )

        // 5. Light Mode — Signed Out
        let signedOutModel = AppModel()
        signedOutModel.signedIn = false
        try write(
            "05-popover-light-signed-out",
            popoverShell(scheme: .light, badge: nil) {
                MenuBarContent()
                    .environment(signedOutModel)
            },
            size: CGSize(width: 368, height: 280),
            scheme: .light
        )
    }
}
