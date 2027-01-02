import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

private struct PillFrameBox: Equatable {
    var autoFrame: CGRect = .zero
    var pillFrame: CGRect = .zero
}

private struct PillFrameKey: PreferenceKey {
    static var defaultValue = PillFrameBox()
    static func reduce(value: inout PillFrameBox, nextValue: () -> PillFrameBox) {
        let next = nextValue()
        if next.autoFrame != .zero { value.autoFrame = next.autoFrame }
        if next.pillFrame != .zero { value.pillFrame = next.pillFrame }
    }
}

private struct CardFrameKey: PreferenceKey {
    static var defaultValue: CGRect = .zero
    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        let next = nextValue()
        if next != .zero { value = next }
    }
}

/// Pins the macOS `ComposerMachinePill` layout against the `.frame(maxWidth: 224)` expansion bug
/// that stretched short machine names (like "HPC") to 224pt and centred them ~100pt away from
/// `Auto`, far past the web's 32px distance.
@MainActor
final class ComposerMachinePillTests: XCTestCase {
    private var evidenceDir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/mac-composer-card")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func makeFixture(primaryName: String) throws -> (Agent, ConsoleModel, AgentsModel, AppModel) {
        let json = #"""
        {
          "id": "w1",
          "name": "orbit",
          "source": "GITHUB",
          "runnerId": "r1",
          "recommendedMachineId": "m1",
          "machines": [
            {
              "id": "m1",
              "runnerId": "r1",
              "schedulingMode": "AUTO",
              "runner": { "id": "r1", "name": "\#(primaryName)", "online": true }
            },
            {
              "id": "m2",
              "runnerId": "r2",
              "schedulingMode": "AUTO",
              "runner": { "id": "r2", "name": "Mac Studio", "online": true }
            }
          ]
        }
        """#
        let workspace = try JSONDecoder().decode(Agent.self, from: Data(json.utf8))
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let api = APIClient(baseURL: baseURL, tokenStore: tokens)
        let agents = AgentsModel(api: api)
        let console = ConsoleModel(
            draftFor: workspace,
            defaultModel: "claude-opus-5-5",
            baseURL: baseURL,
            tokenStore: tokens,
            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens)
        )
        XCTAssertEqual(console.permissionMode, .auto)
        let app = AppModel()
        return (workspace, console, agents, app)
    }

    private func measurePill(primaryName: String) throws -> PillFrameBox {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)

        let (workspace, console, agents, app) = try makeFixture(primaryName: primaryName)
        var measured = PillFrameBox()
        let space = "composer-toolbar-measure"

        let view = HStack(spacing: 8) {
            Text("Auto")
                .lineLimit(1)
                .padding(.horizontal, 13)
                .padding(.vertical, 4)
                .background(GeometryReader { proxy in
                    Color.clear.preference(key: PillFrameKey.self,
                                           value: PillFrameBox(autoFrame: proxy.frame(in: .named(space))))
                })
                .layoutPriority(2)
            ComposerMachinePill(console: console, workspace: workspace, agents: agents)
                .background(GeometryReader { proxy in
                    Color.clear.preference(key: PillFrameKey.self,
                                           value: PillFrameBox(pillFrame: proxy.frame(in: .named(space))))
                })
            Spacer(minLength: 8).layoutPriority(-1)
            Text("Gemini Neon Default")
                .lineLimit(1)
                .layoutPriority(1)
        }
        .font(.orbitListSubtitle)
        .coordinateSpace(name: space)
        .onPreferenceChange(PillFrameKey.self) { measured = $0 }
        .frame(width: 900, height: 40, alignment: .leading)
        .environment(app)

        let host = NSHostingView(rootView: view)
        host.frame = NSRect(x: 0, y: 0, width: 900, height: 40)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFront(nil)
        defer {
            window.contentView = nil
            window.orderOut(nil)
        }

        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        return measured
    }

    func testMachinePillHugsShortNameAndCapsLongName() throws {
        let short = try measurePill(primaryName: "HPC")
        XCTAssertGreaterThan(short.pillFrame.width, 40)
        // Before the fix, `.frame(maxWidth: 224)` expanded "HPC" to 224pt.
        XCTAssertLessThan(short.pillFrame.width, 130,
                          "Short machine name HPC should hug its natural width instead of expanding to 224pt (got \(short.pillFrame.width))")

        let long = try measurePill(primaryName: "very-long-production-cluster-machine-name-0123456789")
        XCTAssertGreaterThan(long.pillFrame.width, 160,
                             "Long machine name should use available room up to the cap (got \(long.pillFrame.width))")
        XCTAssertLessThanOrEqual(long.pillFrame.width, 224.5,
                                 "Long machine name must stay capped at 224pt (got \(long.pillFrame.width))")
    }

    func testComposerViewWithMachinePillAlignsDistanceFromAutoToWeb() throws {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)

        let (workspace, console, agents, app) = try makeFixture(primaryName: "HPC")
        let width: CGFloat = 900
        let content = ComposerView(
            console: console,
            autoFocus: false,
            machinePicker: AnyView(ComposerMachinePill(console: console, workspace: workspace, agents: agents))
        )
        .padding(20)
        .frame(width: width, alignment: .topLeading)
        .background(OrbitTokens.Palette.bgBase)
        .environment(app)
        .environment(\.colorScheme, .light)

        let host = NSHostingView(rootView: content)
        host.frame = NSRect(x: 0, y: 0, width: width, height: 140)
        host.frame = NSRect(x: 0, y: 0, width: width, height: host.fittingSize.height)

        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.orderFront(nil)
        defer {
            window.contentView = nil
            window.orderOut(nil)
        }

        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))

        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        try XCTUnwrap(rep.representation(using: .png, properties: [:])).write(
            to: evidenceDir.appendingPathComponent("mac-machine-pill-hpc.png")
        )

        // Scan the toolbar ink spans on the left half of the composer card (points):
        // `+` glyph, then `Auto` glyphs, then the desktopcomputer icon + `HPC` + chevron.
        let scale = CGFloat(rep.pixelsWide) / host.bounds.width
        let yStart = Int(CGFloat(rep.pixelsHigh) * 0.56)
        let yEnd = Int(CGFloat(rep.pixelsHigh) * 0.78)
        let xStart = Int(30 * scale)
        let xEnd = Int(320 * scale)

        var darkColumn = [Bool](repeating: false, count: xEnd - xStart)
        for x in xStart..<xEnd {
            for y in yStart..<yEnd {
                guard let c = rep.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                if c.redComponent < 0.85 || c.greenComponent < 0.85 || c.blueComponent < 0.85 {
                    darkColumn[x - xStart] = true
                    break
                }
            }
        }

        // Group contiguous columns into ink clusters, merging letter gaps <= 8pt.
        var spans: [(start: CGFloat, end: CGFloat)] = []
        var i = 0
        while i < darkColumn.count {
            if darkColumn[i] {
                let s = i
                while i < darkColumn.count && darkColumn[i] { i += 1 }
                let startPt = CGFloat(s + xStart) / scale
                let endPt = CGFloat(i - 1 + xStart) / scale
                if let last = spans.last, startPt - last.end <= 8 {
                    spans[spans.count - 1].end = endPt
                } else {
                    spans.append((startPt, endPt))
                }
            } else {
                i += 1
            }
        }

        // Expected clusters on the left: [0] `+`, [1] `Auto`, [2] `[desktopcomputer] HPC` (or icon then text).
        XCTAssertGreaterThanOrEqual(spans.count, 3, "Expected +, Auto, and HPC pill ink spans; got \(spans)")
        let autoEnd = spans[1].end
        let hpcStart = spans[2].start
        let distancePt = hpcStart - autoEnd
        // Web is 32px (`14px + 4px + 14px`); macOS with `-4` leading offset is ~30pt.
        // Before the fix this was ~101pt because `.frame(maxWidth: 224)` centred the pill.
        XCTAssertGreaterThan(distancePt, 22, "HPC pill should not collide with Auto (distance=\(distancePt)pt)")
        XCTAssertLessThan(distancePt, 40, "HPC pill is too far from Auto (distance=\(distancePt)pt, web=32px)")
    }

    func testSessionAndNewSessionComposerBandsAlignWithoutDrift() throws {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)

        let (workspace, draftConsole, agents, app) = try makeFixture(primaryName: "HPC")
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let liveConsole = ConsoleModel(
            sessionID: "s1",
            agentID: workspace.id,
            baseURL: baseURL,
            tokenStore: tokens,
            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
            unsentSends: UnsentSendMemoryStore()
        )

        func measureComposerFrame<BandContent: View>(@ViewBuilder _ bandContent: () -> BandContent) -> CGRect {
            let panelSize = CGSize(width: 900, height: 260)
            let space = "panel-space"
            var captured: CGRect = .zero

            let root = VStack(spacing: 0) {
                Spacer(minLength: 0)
                ComposerBand {
                    bandContent()
                        .background(GeometryReader { proxy in
                            Color.clear.preference(key: CardFrameKey.self,
                                                   value: proxy.frame(in: .named(space)))
                        })
                }
                .sessionComposerSideRoom()
            }
            .frame(width: panelSize.width, height: panelSize.height)
            .coordinateSpace(name: space)
            .onPreferenceChange(CardFrameKey.self) { captured = $0 }
            .environment(app)

            let host = NSHostingView(rootView: root)
            host.frame = NSRect(origin: .zero, size: panelSize)
            let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = host
            window.orderFront(nil)
            defer {
                window.contentView = nil
                window.orderOut(nil)
            }
            host.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
            return captured
        }

        let liveFrame = measureComposerFrame {
            ComposerView(console: liveConsole, autoFocus: false)
        }
        let draftFrame = measureComposerFrame {
            ComposerView(
                console: draftConsole,
                autoFocus: false,
                machinePicker: AnyView(ComposerMachinePill(console: draftConsole, workspace: workspace, agents: agents))
            )
        }

        XCTAssertEqual(liveFrame.minX, 21, accuracy: 0.5, "live session composer stands 21pt from left edge")
        XCTAssertEqual(draftFrame.minX, 21, accuracy: 0.5, "new-session composer stands 21pt from left edge")
        XCTAssertEqual(liveFrame.maxX, 900 - 21, accuracy: 0.5, "live session composer stands 21pt from right edge")
        XCTAssertEqual(draftFrame.maxX, 900 - 21, accuracy: 0.5, "new-session composer stands 21pt from right edge")
        XCTAssertEqual(liveFrame.minX, draftFrame.minX, accuracy: 0.5, "no horizontal drift on left edge")
        XCTAssertEqual(liveFrame.maxX, draftFrame.maxX, accuracy: 0.5, "no horizontal drift on right edge")
        XCTAssertEqual(liveFrame.maxY, draftFrame.maxY, accuracy: 0.5, "no vertical drift on bottom edge")
        XCTAssertEqual(liveFrame.minY, draftFrame.minY, accuracy: 0.5, "no vertical drift on top edge")
    }
}
