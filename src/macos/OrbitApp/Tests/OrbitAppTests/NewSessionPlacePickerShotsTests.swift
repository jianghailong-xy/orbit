import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders the macOS new-session place picker (`MacPlacePickerPopover`) in light and dark modes for
/// visual verification across browse mode (many workspaces, folders, duplicate names), search mode,
/// and folderless single-column mode.
@MainActor
final class NewSessionPlacePickerShotsTests: XCTestCase {

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/new-session-place-macos")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: "/tmp/new-session-place-macos")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func write<V: View>(_ name: String, _ view: V, size: CGSize, scheme: ColorScheme) throws {
        // Render through an offscreen NSWindow + NSHostingView (instead of ImageRenderer) so
        // AppKit-backed controls inside the popover (ScrollView/LazyVStack rows and TextField)
        // draw faithfully.
        _ = NSApplication.shared
        let root = view
            .frame(width: size.width, height: size.height, alignment: .center)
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
        let widthPx = Int(size.width) * scale
        let heightPx = Int(size.height) * scale
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: widthPx,
            pixelsHigh: heightPx,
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
        XCTAssertGreaterThan(png.count, 5_000, "\(name) looks empty")
    }

    private var sampleWorkspaces: [NewSessionPlaceWorkspace] {
        [
            NewSessionPlaceWorkspace(
                id: "w1",
                name: "tea-cli @ US_TTP",
                machineName: "US-TTP",
                folders: [
                    SessionFolder(id: "f1", workspaceId: "w1", name: "jianghailong.rd"),
                    SessionFolder(id: "f2", workspaceId: "w1", name: "octagon"),
                    SessionFolder(id: "f3", workspaceId: "w1", name: "ready"),
                ],
                isCurrent: true
            ),
            NewSessionPlaceWorkspace(
                id: "w2",
                name: "tea-cli @ SG",
                machineName: "SG",
                folders: [
                    SessionFolder(id: "f4", workspaceId: "w2", name: "alpha"),
                    SessionFolder(id: "f5", workspaceId: "w2", name: "beta"),
                    SessionFolder(id: "f6", workspaceId: "w2", name: "release"),
                    SessionFolder(id: "f7", workspaceId: "w2", name: "staging"),
                ]
            ),
            NewSessionPlaceWorkspace(
                id: "w3",
                name: "tea-cli @ EU_TTP",
                machineName: "EU-TTP",
                folders: [
                    SessionFolder(id: "f8", workspaceId: "w3", name: "eu-main"),
                    SessionFolder(id: "f9", workspaceId: "w3", name: "eu-ops"),
                ]
            ),
            NewSessionPlaceWorkspace(
                id: "w4",
                name: "tea-cli @ NonTT",
                machineName: "NonTT",
                folders: [
                    SessionFolder(id: "f10", workspaceId: "w4", name: "core"),
                    SessionFolder(id: "f11", workspaceId: "w4", name: "jobs"),
                    SessionFolder(id: "f12", workspaceId: "w4", name: "triage"),
                ]
            ),
            NewSessionPlaceWorkspace(id: "w5", name: "tea-cli @ sglark", machineName: "SG"),
            NewSessionPlaceWorkspace(id: "w6", name: "tea-cli @ mycis", machineName: "SG"),
            NewSessionPlaceWorkspace(id: "w7", name: "bytefinder_task", machineName: "HPC", showMachineName: true),
            NewSessionPlaceWorkspace(id: "w8", name: "orbit", machineName: "HPC", showMachineName: true),
            NewSessionPlaceWorkspace(id: "w9", name: "tea-cli @ long", machineName: "Mac mini"),
            NewSessionPlaceWorkspace(id: "w10", name: "druid_stream", machineName: "US-TTP"),
            NewSessionPlaceWorkspace(id: "w11", name: "devbox", machineName: "US-TTP"),
            NewSessionPlaceWorkspace(id: "w12", name: "orbit", machineName: "Orbit Cloud", showMachineName: true),
            NewSessionPlaceWorkspace(id: "w13", name: "bytefinder_task", machineName: "Orbit Cloud", showMachineName: true),
            NewSessionPlaceWorkspace(id: "w14", name: "analysisbase", machineName: "US-TTP"),
            NewSessionPlaceWorkspace(id: "w15", name: "data_stats_tea", machineName: "US-TTP"),
            NewSessionPlaceWorkspace(id: "w16", name: "matcha", machineName: "SG"),
            NewSessionPlaceWorkspace(id: "w17", name: "panda", machineName: "SG"),
        ]
    }

    private func framedPopover(_ popover: MacPlacePickerPopover) -> some View {
        VStack(spacing: 14) {
            HStack(spacing: 6) {
                Image(systemName: "terminal")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.brandStrong)
                Text("tea-cli @ US_TTP")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text("/")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text4)
                Image(systemName: "folder")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.brandStrong)
                Text("jianghailong.rd")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Image(systemName: "chevron.down")
                    .font(.orbitChevron)
                    .foregroundStyle(OrbitTokens.Palette.brandStrong)
            }
            .padding(.horizontal, 12)
            .frame(height: 30)
            .background(Capsule().fill(OrbitTokens.Palette.brandTint))
            .overlay(Capsule().strokeBorder(OrbitTokens.Palette.brand, lineWidth: 1))
            .overlay(Capsule().stroke(OrbitTokens.Palette.brandTint, lineWidth: 3).padding(-2))

            popover
                .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous)
                        .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1)
                )
                .shadow(color: .black.opacity(0.14), radius: 18, y: 8)
        }
        .padding(24)
    }

    func testRenderBrowseAndSearchLightAndDark() throws {
        let browse = MacPlacePickerPopover(
            workspaces: sampleWorkspaces,
            currentWorkspaceID: "w1",
            currentFolderID: "f1",
            onPick: { _, _ in },
            onClose: {}
        )
        let search = MacPlacePickerPopover(
            workspaces: sampleWorkspaces,
            currentWorkspaceID: "w1",
            currentFolderID: "f1",
            initialQuery: "o",
            onPick: { _, _ in },
            onClose: {}
        )

        try write("browse-light", framedPopover(browse), size: CGSize(width: 580, height: 490), scheme: .light)
        try write("browse-dark", framedPopover(browse), size: CGSize(width: 580, height: 490), scheme: .dark)
        try write("search-light", framedPopover(search), size: CGSize(width: 580, height: 490), scheme: .light)
        try write("search-dark", framedPopover(search), size: CGSize(width: 580, height: 490), scheme: .dark)
    }
}
