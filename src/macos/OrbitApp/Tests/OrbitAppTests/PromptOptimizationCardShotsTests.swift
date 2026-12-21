import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders the macOS `PromptOptimizationCard` and `PromptOptimizationFailureLine` in light and dark
/// modes to verify web parity (`.composer-optimized` / `.composer-optimize-failed`): compact height
/// for short prompts (no 260pt blank box), capped scroll height for long prompts, header carrying
/// the earlier-draft notice and flip link, chips above the agent-language note, and web-styled buttons.
/// PNGs land in `src/macos/build/evidence/prompt-optimization-card/`.
@MainActor
final class PromptOptimizationCardShotsTests: XCTestCase {
    private var dir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/prompt-optimization-card")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func render<V: View>(_ name: String, width: CGFloat = 760, scheme: ColorScheme, @ViewBuilder _ view: () -> V) throws -> CGFloat {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)

        let wrapped = view()
            .padding(20)
            .frame(width: width, alignment: .topLeading)
            .background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, scheme)

        let host = NSHostingView(rootView: wrapped)
        host.frame = NSRect(x: 0, y: 0, width: width, height: 480)

        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFront(nil)
        defer {
            window.contentView = nil
            window.orderOut(nil)
        }

        // First layout pass lets ScrollView's onGeometryChange report the measured text height;
        // then resize the host to the settled fittingSize so the PNG captures the real card height.
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        let settled = host.fittingSize
        host.frame = NSRect(x: 0, y: 0, width: width, height: settled.height)
        window.setContentSize(NSSize(width: width, height: settled.height))
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))

        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        try XCTUnwrap(rep.representation(using: .png, properties: [:])).write(
            to: dir.appendingPathComponent("\(name).png")
        )
        return settled.height - 40
    }

    private let shortOptimization = PromptOptimization(
        segments: [
            PromptOptimizationSegment(text: "Start the task. ", added: false),
            PromptOptimizationSegment(text: "Read the project guide and section 5 of the contract first, sync onto the current project branch rather than an older commit, and verify any `missing` prerequisite in case `autocommit+ff` already landed it on `main`.", added: true),
        ],
        language: "en",
        gloss: "开始任务。开始前先读项目作业指导和契约第 5 节。把代码同步到当前项目分支，并在该分支之上做改动，不要基于旧 commit。在依赖任务中任何“缺失”前提之前，先重新确认它是否仍然成立，因为 autocommit+ff 可能已经将该 artifact 落到 main。",
        contextUsed: [
            .turns(count: 16),
            .recap,
            .wiki(count: 3),
            .workspace(name: "orbit-ws01"),
        ]
    )

    private var longOptimization: PromptOptimization {
        let paragraph = "Review every caller of the session coordinator handoff flow, check that pending approvals and queued turns remain intact across reconnects, and verify the regression suite passes before committing."
        let repeated = Array(repeating: paragraph, count: 10).joined(separator: "\n\n")
        return PromptOptimization(
            segments: [PromptOptimizationSegment(text: repeated, added: false)],
            language: "en",
            gloss: nil,
            contextUsed: [.turns(count: 8), .recap]
        )
    }

    func testShortGlossCardIsCompactAndMatchesWebLayout() throws {
        let lightH = try render("short-gloss-light", scheme: .light) {
            PromptOptimizationCard(
                optimization: shortOptimization,
                basedOnEarlierDraft: false,
                showingPrompt: .constant(false),
                glossLanguage: .zhHans,
                use: {}, editThenUse: {}, tryAgain: {}, dismiss: {}
            )
        }
        let darkH = try render("short-gloss-dark", scheme: .dark) {
            PromptOptimizationCard(
                optimization: shortOptimization,
                basedOnEarlierDraft: false,
                showingPrompt: .constant(false),
                glossLanguage: .zhHans,
                use: {}, editThenUse: {}, tryAgain: {}, dismiss: {}
            )
        }

        // Previously the card expanded its text area to 260pt (~400pt total) even for 2 lines.
        // With measured height it should stay tightly fitted (~175-225pt total).
        XCTAssertGreaterThan(lightH, 140, "short card should include header, text, chips, note, and actions (got \(lightH))")
        XCTAssertLessThan(lightH, 250, "short card must not bloat to 260pt empty body (got \(lightH))")
        XCTAssertEqual(lightH, darkH, accuracy: 2.0)
    }

    func testFlippedPromptWithEarlierDraftAndFailureLine() throws {
        let flippedH = try render("flipped-earlier-light", scheme: .light) {
            PromptOptimizationCard(
                optimization: shortOptimization,
                basedOnEarlierDraft: true,
                showingPrompt: .constant(true),
                glossLanguage: .zhHans,
                use: {}, editThenUse: {}, tryAgain: {}, dismiss: {}
            )
        }
        _ = try render("flipped-earlier-dark", scheme: .dark) {
            PromptOptimizationCard(
                optimization: shortOptimization,
                basedOnEarlierDraft: true,
                showingPrompt: .constant(true),
                glossLanguage: .zhHans,
                use: {}, editThenUse: {}, tryAgain: {}, dismiss: {}
            )
        }
        XCTAssertGreaterThan(flippedH, 140)
        XCTAssertLessThan(flippedH, 280)

        let longH = try render("long-scroll-light", scheme: .light) {
            PromptOptimizationCard(
                optimization: longOptimization,
                basedOnEarlierDraft: false,
                showingPrompt: .constant(false),
                glossLanguage: .en,
                use: {}, editThenUse: {}, tryAgain: {}, dismiss: {}
            )
        }
        // Long prompt text must cap at 260pt + chrome (~115pt) rather than growing unboundedly.
        XCTAssertGreaterThan(longH, 340, "long card should reach the 260pt text cap (got \(longH))")
        XCTAssertLessThan(longH, 420, "long card should cap and scroll instead of expanding indefinitely (got \(longH))")

        _ = try render("failure-light", scheme: .light) {
            PromptOptimizationFailureLine(retry: {}, dismiss: {})
        }
        _ = try render("failure-dark", scheme: .dark) {
            PromptOptimizationFailureLine(retry: {}, dismiss: {})
        }
    }
}
