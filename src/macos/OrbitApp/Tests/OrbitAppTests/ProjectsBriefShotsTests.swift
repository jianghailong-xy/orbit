import OrbitKit
import SwiftUI
import XCTest
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// The Brief drawn from the shared fixture's own cases (`src/shared/src/projects-brief.fixture.json`,
/// the design board's numbers): normal, zero, many and failed, light and dark. Set
/// `BRIEF_SHOTS_DIR` to keep the PNGs.
@MainActor
final class ProjectsBriefShotsTests: XCTestCase {
    private static let fixturePath = "src/shared/src/projects-brief.fixture.json"

    private struct Fixture: Decodable {
        struct Case: Decodable {
            let `case`: String
            let input: BriefInput
        }
        let cases: [Case]
    }

    private func cases() throws -> [Fixture.Case] {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(Self.fixturePath)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: candidate)).cases
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(Self.fixturePath) was not found above this test file")
        throw CocoaError(.fileNoSuchFile)
    }

    func testTheBriefInEveryState() throws {
        let all = try cases()
        let pick: [(String, String)] = [
            ("normal", "normal: the board"),
            ("kinds", "normal: question, merge"),
            ("done", "normal: done rows"),
            ("zero", "zero: nothing needs you"),
            ("many", "many:"),
            ("failed", "failed: what was true"),
        ]
        for (name, prefix) in pick {
            let input = try XCTUnwrap(all.first { $0.case.hasPrefix(prefix) }?.input, prefix)
            try capture(brief(input), named: name)
        }
        let board = try XCTUnwrap(all.first?.input)
        try capture(brief(board), named: "normal-dark", scheme: .dark)
        let failed = try XCTUnwrap(all.first { $0.case.hasPrefix("failed: what was true") }?.input)
        try capture(brief(failed), named: "failed-dark", scheme: .dark)
    }

    func testTheWideContextDrawsOnlyTheSeverityWordInRed() throws {
        let board = try XCTUnwrap(try cases().first { $0.case.hasPrefix("normal: the board") }?.input)
        let rows = ProjectsBrief.view(board).groups.flatMap(\.rows)
        XCTAssertTrue(rows.contains { $0.severity != nil })
        for row in rows {
            let context = ProjectsBriefContent.contextWithSeverity(row)
            XCTAssertEqual(String(context.characters), row.context)
            let red = context.runs.filter { $0.foregroundColor == BriefPalette.red }
                .map { String(context[$0.range].characters) }
            XCTAssertEqual(red, row.severity.map { [$0] } ?? [])
        }
    }

    func testFilterResetsObsoleteChipAndClearsExpansionsOnChipChange() throws {
        let all = try cases()
        let many = try XCTUnwrap(all.first { $0.case.hasPrefix("many:") }?.input)
        let normal = try XCTUnwrap(all.first { $0.case.hasPrefix("normal: the board") }?.input)

        var filter = BriefFilterState()
        filter.showingAll.insert(.underWay)
        filter.expanded.insert("UNDER_WAY:p1")

        // Switching to a kind chip resets both Show all and +N more expansions.
        filter.selectChip(.coordinatorQuestion)
        XCTAssertTrue(filter.showingAll.isEmpty)
        XCTAssertTrue(filter.expanded.isEmpty)

        let filtered = filter.resolved(for: many)
        XCTAssertEqual(filtered.activeKind, .coordinatorQuestion)
        XCTAssertEqual(filtered.groups.flatMap(\.rows).count, 2)
        XCTAssertTrue(filtered.groups.flatMap(\.rows).allSatisfy { $0.kind == .coordinatorQuestion })

        // Refresh many -> normal: chips disappear, so all normal rows are shown.
        let afterNormal = filter.resolved(for: normal)
        XCTAssertNil(afterNormal.activeKind)
        XCTAssertNil(afterNormal.view.chips)
        XCTAssertEqual(afterNormal.groups.flatMap(\.rows).count, afterNormal.view.groups.flatMap(\.rows).count)
        XCTAssertFalse(afterNormal.groups.isEmpty)

        // Refresh many -> many without the selected kind (Start): chips remain, activeKind falls back to nil (All).
        filter.selectChip(.startRequest)
        let withoutStarts = BriefInput(
            projects: many.projects.map { project in
                var copy = project
                copy.items = project.items.filter { $0.kind != .startRequest }
                return copy
            },
            now: many.now,
            checkedAt: many.checkedAt,
            refreshFailed: many.refreshFailed,
            checkedClock: many.checkedClock
        )
        let afterVanishedKind = filter.resolved(for: withoutStarts)
        XCTAssertNil(afterVanishedKind.activeKind)
        XCTAssertNotNil(afterVanishedKind.view.chips)
        XCTAssertEqual(afterVanishedKind.groups.map(\.group), afterVanishedKind.view.groups.map(\.group))
        XCTAssertEqual(afterVanishedKind.groups.flatMap(\.rows).count, afterVanishedKind.view.groups.flatMap(\.rows).count)
    }

    func testManyGroupNotesBeforeAndAfterShowAll() throws {
        let many = try XCTUnwrap(try cases().first { $0.case == "many: 43 things across 9 projects" }?.input)
        let view = ProjectsBrief.view(many)
        let underWay = try XCTUnwrap(view.groups.first { $0.group == .underWay })
        let notStarted = try XCTUnwrap(view.groups.first { $0.group == .notStarted })

        // Wide (macOS / iPad): first 5 shown while cut, normal group note after Show all and when not cut.
        XCTAssertEqual(ProjectsBriefContent.groupNoteText(underWay, compact: false, cut: true), "first 5 shown")
        XCTAssertEqual(
            ProjectsBriefContent.groupNoteText(underWay, compact: false, cut: false),
            "blockers, questions, merges and other items on running projects · longest wait first",
        )
        XCTAssertEqual(ProjectsBriefContent.groupNoteText(notStarted, compact: false, cut: false), "Start requests · longest wait first")

        // Compact (iOS): first 5 shown while cut, hidden after Show all and when not cut.
        XCTAssertEqual(ProjectsBriefContent.groupNoteText(underWay, compact: true, cut: true), "first 5 shown")
        XCTAssertNil(ProjectsBriefContent.groupNoteText(underWay, compact: true, cut: false))
        XCTAssertNil(ProjectsBriefContent.groupNoteText(notStarted, compact: true, cut: false))
    }

    private func brief(_ input: BriefInput) -> some View {
        #if os(iOS)
        let compact = true
        #else
        let compact = false
        #endif
        return ProjectsBriefContent(input: input, compact: compact, press: { _ in }, rest: { _ in }, retry: {})
    }

    private func capture<V: View>(_ content: V, named name: String, scheme: ColorScheme = .light) throws {
        #if os(iOS)
        let platform = "ios"
        let width = UIScreen.main.bounds.width
        let root = content.fixedSize(horizontal: false, vertical: true)
            .padding(16).frame(width: width).background(Color(uiColor: .systemBackground))
            .environment(\.horizontalSizeClass, .compact)
            .environment(\.colorScheme, scheme)
        let host = UIHostingController(rootView: root)
        host.safeAreaRegions = []
        let size = host.sizeThatFits(in: CGSize(width: width, height: 4_000))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        let png = try XCTUnwrap(image.pngData())
        #else
        let platform = "macos"
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let root = content.fixedSize(horizontal: false, vertical: true)
            .padding(24).frame(width: 900).background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, scheme)
            .environment(\.controlActiveState, .key)
        let host = NSHostingView(rootView: root)
        host.frame.size = host.fittingSize
        let window = BriefShotWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        host.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        #endif
        XCTAssertGreaterThan(png.count, 1_000)
        let filename = "\(platform)-brief-\(name).png"
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = filename
        attachment.lifetime = .keepAlways
        add(attachment)
        if let output = ProcessInfo.processInfo.environment["BRIEF_SHOTS_DIR"] {
            let directory = URL(fileURLWithPath: output, isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try png.write(to: directory.appendingPathComponent(filename))
        }
    }
}

#if os(macOS)
private final class BriefShotWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}
#endif
