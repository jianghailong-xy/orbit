import Foundation
import XCTest
import OrbitKit

/// SwiftUI doesn't exist on Linux, so nothing here compiles the app shell — CI's `client.yml` does.
/// These hold a phone's folded composer band to the source (the owner, 2026-10-16): while the reader
/// goes back through the history, the parking strip and the composer fold to one small centred pill,
/// as Safari's address bar does (2026-11-11); a tap opens them where the reader is, the jump to the
/// latest waits for the band to open, and coming back to the tail opens them again. When the band folds is `TailPinning.foldsBand`'s, proved in `TailPinningTests`; the
/// bar's words are `FoldedBand`'s, in `FoldedBandTests`. Each check reads the slice it is about.
final class ComposerBandFoldWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "OrbitApp/Sources/OrbitApp/\(path) wasn't found above this test. If it moved, point this check "
                + "at its new home — don't delete the check."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp")
                .appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    /// From the first `start` through the next `end` after it.
    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The text without its comment lines, which are free to talk about what the code must not do.
    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    private var console: String {
        get throws { code(try source("Views/Console/ConsoleView.swift")) }
    }

    private var bar: String {
        get throws { code(try source("Views/Console/FoldedBandBar.swift")) }
    }

    /// One decision: a phone on iOS 26, where the band floats over the transcript, with the reader
    /// back in the history and the keyboard down — and the bar not just tapped open. The wide shells
    /// and the Mac never fold.
    func testTheBandFoldsOnAPhoneReadingBackWithTheKeyboardDown() throws {
        let decision = try slice(try console, from: "private func foldsBand(", to: "\n    }")
        let phone = try slice(decision, from: "#if os(iOS)", to: "#else")
        for part in ["#available(iOS 26.0, *)", "hSize == .compact", "!console.composerEditing",
                     "!bandOpened", "readingBack || console.detached"] {
            XCTAssertTrue(phone.contains(part), "the fold needs \(part)")
        }
        XCTAssertTrue(try slice(decision, from: "#else", to: "#endif").contains("false"))
    }

    /// The reading is the tracker's, off the very sample the pin is decided on, with the folded band's
    /// inset — its pill and its foot off the screen's edge — handed to the tested rule.
    func testTheTrackerAsksTailPinningWhetherTheReaderIsBackFarEnough() throws {
        let tracker = try slice(try console, from: "private struct ScrollTracker", to: "private struct AnchorRow: ViewModifier {")
        XCTAssertTrue(tracker.contains("TailPinning.foldsBand(pinned: pinned, sample: now"),
                      "the fold is asked of the rule, with the pin this same reading decided")
        XCTAssertTrue(tracker.contains("CGFloat.foldedBandPill + .foldedBandPillFoot"),
                      "the folded band keeps its pill and its foot over the list, off the screen's edge")
    }

    /// Folded, not removed: the band stays in the tree behind its bar, so an open list, the branch
    /// bar's sheet host and the composer's field keep their state. And it is never cut to its frame —
    /// glass cut there loses its rim and shadow.
    func testTheBandFoldsBehindItsBarAndIsNotRemoved() throws {
        let band = try slice(try console, from: "private func composerBand(", to: "private func bandMembers(")
        XCTAssertTrue(band.contains(".modifier(ComposerBandFold(folded: folded, sinks: glassByBand))"))
        XCTAssertTrue(band.contains(".modifier(ComposerBandFold(folded: folded))"), "the Mac's band, which never folds")
        XCTAssertTrue(band.contains("ZStack(alignment: .bottom)"), "the bar takes the band's place, at its foot")
        XCTAssertFalse(band.contains("if folded {\n            bandMembers"), "a branch on the flag swaps the band's identity")
        let fold = try slice(try bar, from: "struct ComposerBandFold: ViewModifier {", to: "\n}\n")
        XCTAssertTrue(fold.contains(".frame(height: folded ? 0 : nil, alignment: .bottom)"))
        XCTAssertTrue(fold.contains(".allowsHitTesting(!folded)"))
        XCTAssertTrue(fold.contains(".accessibilityHidden(folded)"))
        XCTAssertFalse(fold.contains(".clipped()"))
        XCTAssertFalse(fold.contains("clipShape"))
    }

    /// The pill stands centred, its foot off the screen's edge: the band stands on the safe area, so
    /// the pill reaches into it by the difference, and the folded band is exactly what the rule was
    /// told it keeps over the list. It hugs what it says, and under Reduce Motion fades in alone, with
    /// glass of its own, rather than taking the composer card's.
    func testThePillStandsCentredOverTheHomeIndicator() throws {
        let band = try slice(try console, from: "private func composerBand(", to: "private func bandMembers(")
        XCTAssertTrue(band.contains("if #available(iOS 26.0, *), folded {"))
        XCTAssertTrue(band.contains(".padding(.bottom, .foldedBandPillFoot - windowBottomInset)"))
        XCTAssertTrue(band.contains("if #available(iOS 26.0, *) { glassByBand = !reduceMotion }"))
        XCTAssertTrue(band.contains("foldedPill(console, drawsGlass: !glassByBand)"),
                      "under Reduce Motion the pill draws its own glass")
        XCTAssertFalse(band.contains(".opacity(morph == nil ? 1 : 0)"), "an invisible pill is still a button")
        let inset = try slice(try console, from: "private var windowBottomInset: CGFloat {", to: "\n    }")
        XCTAssertTrue(inset.contains("safeAreaInsets.bottom"), "the window's own inset, which nothing moves")
        let pill = try bar
        XCTAssertTrue(pill.contains(".frame(height: .foldedBandPill)"))
        XCTAssertTrue(pill.contains("content.glassEffect(.regular.interactive(), in: Capsule())"))
        XCTAssertFalse(pill.contains("maxWidth: .infinity"), "the pill hugs what it says")
    }

    /// One thing in the pill: a draft first, else the marks, else the placeholder (`FoldedBand.lead`);
    /// a turn in flight is a dot at its head.
    func testThePillLeadsWithTheDraftThenTheMarks() throws {
        let pill = try bar
        XCTAssertTrue(pill.contains("FoldedBand.lead(draft: draft, hasMarks:"))
        for lead in ["case .draft(let words):", "case .marks:", "case .placeholder:"] {
            XCTAssertTrue(pill.contains(lead), "the pill draws \(lead)")
        }
        XCTAssertTrue(pill.contains("if turnActive {\n                    Circle().fill(Color.accentColor)"))
    }

    /// A tap opens the band where the reader is, and so does putting the keyboard away; their next
    /// drag folds it again. Folding as the keyboard went — by the very drag that took it — landed in
    /// the middle of the keyboard's layout, and the band opened again and carried the reader down.
    func testATapOrTheKeyboardGoingOpensTheBandUntilTheReadersNextDrag() throws {
        let view = try console
        let band = try slice(view, from: "private func composerBand(", to: "private func bandMembers(")
        XCTAssertTrue(band.contains("open: { bandOpened = true }"))
        let keyboard = try slice(band, from: ".onChange(of: console.composerEditing) { _, editing in", to: "}")
        XCTAssertTrue(keyboard.contains("if !editing { bandOpened = true"))
        let trackers = try slice(view, from: "private func tracker(ruler:", to: "private func repinAfterResize")
        XCTAssertTrue(trackers.contains("dragged: { if bandOpened.wrappedValue { bandOpened.wrappedValue = false } }"))
        let tracker = try slice(view, from: "private struct ScrollTracker", to: "private struct AnchorRow: ViewModifier {")
        XCTAssertTrue(tracker.contains("if phase == .interacting { dragged() }"), "a finger on the list, not its coast")
    }

    /// While the band is folded only its pill stands there (the owner, 2026-11-11, Safari's one
    /// pill): no jump in it, and the floating disc is back once the band opens.
    func testThePillCarriesNoJumpAndTheDiscWaitsForTheBand() throws {
        let view = try console
        let overlay = try slice(view, from: ".overlay(alignment: .bottom) {", to: "scrollToBottomButton(proxy: proxy)")
        XCTAssertTrue(overlay.contains("!bandFolded"))
        XCTAssertFalse(view.contains("jumpRequest"))
        XCTAssertFalse(try bar.contains("jump"), "the pill carries no jump")
        let band = try slice(view, from: "private func composerBand(", to: "private func bandMembers(")
        XCTAssertTrue(band.contains("FoldedBandBar(console: console, drawsGlass: drawsGlass, open: { bandOpened = true })"))
    }

    /// The fold is Safari's address bar folding (the owner, 2026-11-30, fold-plan.html): the composer
    /// card's glass is one view whose frame and corner move from the card to the pill and back, so it
    /// shrinks in place and never fades. The system's glass morph between two shapes in a container was
    /// tried first and read as a fade whose size followed the position (recorded on the simulator,
    /// 2026-11-30); a container around the whole band also drew the other cards over the folded band
    /// and the composer's glass over its field. The card stays in the tree (its field keeps its state)
    /// and draws no glass of its own; the band's members sink and fade first, on their own timing.
    func testOneGlassShrinksFromTheCardToThePill() throws {
        let view = try console
        let band = try slice(view, from: "private func composerBand(", to: "private func bandMembers(")
        XCTAssertTrue(band.contains(".environment(\\.composerGlassByBand, glassByBand)"))
        XCTAssertTrue(band.contains(".backgroundPreferenceValue(BandGlassFramesKey.self) { frames in"))
        XCTAssertTrue(band.contains(".animation(BandFoldMotion.shape, value: folded)"))
        XCTAssertTrue(band.contains(".animation(BandFoldMotion.pillIn)"), "the marks come in over the second half")
        XCTAssertTrue(band.contains(".anchorPreference(key: BandGlassFramesKey.self, value: .bounds) { BandGlassFrames(pill: $0) }"))
        let glass = try slice(band, from: "private func bandGlass(", to: "\n    }\n")
        XCTAssertTrue(glass.contains("? frames.pill.map { let r = proxy[$0]; return (r, r.height / 2) }"))
        XCTAssertTrue(glass.contains(": frames.card.map { (proxy[$0.bounds], $0.cornerRadius) }"))
        XCTAssertTrue(glass.contains("if let target {"), "one view in both states, so its frame animates")
        XCTAssertFalse(glass.contains("opacity"), "the glass never fades")
        for gone in ["GlassEffectContainer", "glassEffectID"] {
            XCTAssertFalse(view.contains(gone), "no system morph: \(gone)")
            XCTAssertFalse(try bar.contains(gone), "no system morph: \(gone)")
        }
        let fold = try slice(try bar, from: "struct ComposerBandFold: ViewModifier {", to: "\n}\n")
        XCTAssertTrue(fold.contains(".animation(sinks ? (folded ? BandFoldMotion.bandOut : BandFoldMotion.bandIn) : nil) {"))
        XCTAssertTrue(fold.contains(".offset(y: sinks && folded ? 24 : 0)"), "the cards sink toward the pill")
        let motion = try slice(try bar, from: "enum BandFoldMotion {", to: "\n}\n")
        XCTAssertTrue(motion.contains("#if DEBUG"), "only a debug build reads the slowdown")
        let composer = code(try source("Views/ComposerView.swift"))
        let surface = try slice(composer, from: "private struct ComposerGlassSurface", to: "struct ComposerView: View {")
        XCTAssertTrue(surface.contains("content.anchorPreference(key: BandGlassFramesKey.self, value: .bounds) {"))
        // No edge effect under the band: left to the system it turned hard, a white band the screen's
        // width behind the folded pill (beta.116), and the soft style's gradient was ruled out (beta.118).
        let bar = try slice(view, from: "private func transcriptAndBand(", to: "private func composerBand(")
        XCTAssertTrue(bar.contains(".scrollEdgeEffectHidden(true, for: .bottom)\n                    .safeAreaBar(edge: .bottom, spacing: 0) {"))
        XCTAssertFalse(bar.contains("scrollEdgeEffectStyle"), "no style to pick: the effect is hidden")
    }

    /// The marks read the cards' own logic, so the bar can't say what the cards don't.
    func testTheBarsMarksReadTheCardsOwnLogic() throws {
        let bar = try bar
        for use in ["WorktreeBarLogic.mode(", "WorktreeBarLogic.primary(", "WorktreeBarLogic.turnActive(",
                    "SessionTaskCard(created: console.createdTasks.snapshot",
                    "FoldedBand.processes(console.state.backgroundProcesses,", "FoldedBand.branch("] {
            XCTAssertTrue(bar.contains(use), "the bar reads \(use)")
        }
        // `FoldedBand.branch` writes the merge slot's chips word for word; the slot has to still say them.
        let slot = code(try source("Views/WorktreeBar.swift"))
        XCTAssertTrue(slot.contains("WTChip(title: elsewhere\n"
                                    + "                   ? l10n.t(OrbitL10n.Sessions.consoleMergedArrow, [\"target\": .text(detail.mergeTarget!)])\n"
                                    + "                   : l10n.t(OrbitL10n.Sessions.consoleMerged))"))
        XCTAssertTrue(slot.contains("WTChip(title: l10n.t(OrbitL10n.Sessions.consoleMergeIn, [\"target\": .text(landed)]))"))
        XCTAssertTrue(slot.contains("WTPillButton(title: l10n.t(OrbitL10n.Sessions.transcriptBandMerging), disabled: true) {}"))
        // …and in the bar's language: the pill hands its own to FoldedBand.branch.
        XCTAssertTrue(bar.contains("added: added, deleted: deleted, l10n: l10n)"), "the pill's chips are in the UI language")
        func landed(_ status: String?, merged: Bool?, target: String?, _ l10n: OrbitL10n) -> FoldedBand.Branch? {
            FoldedBand.branch(mergeStatus: status, branchMerged: merged, mergeTarget: target, targets: ["main"],
                              diverged: false, recovering: false, added: 1, deleted: 0, l10n: l10n)
        }
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(landed("merged", merged: nil, target: nil, OrbitL10n(.en)), .landed("✓ Merged"))
        XCTAssertEqual(landed("merged", merged: nil, target: nil, zh), .landed("✓ 已合并"))
        XCTAssertEqual(landed("merged", merged: nil, target: "dev", zh), .landed("✓ 已合并 → dev"))
        XCTAssertEqual(landed(nil, merged: true, target: nil, zh), .landed("✓ 已在 main 中"))
    }

    /// The marks' row fits the pill: only each count holds its size, and a long landing chip
    /// ("Merged → scratch/…") is cut at its tail. A row fixed at its full width made the pill wider
    /// than the screen, which widened the band and slid the whole conversation sideways while folded.
    func testTheMarksRowGivesWayInsteadOfWideningThePill() throws {
        let marks = try slice(try bar, from: "private func marks(", to: "\n    }\n")
        XCTAssertTrue(marks.contains(".lineLimit(1)\n    }"), "the row ends at its line limit, not a fixedSize")
        XCTAssertFalse(marks.contains(".lineLimit(1)\n        .fixedSize()"))
        XCTAssertTrue(marks.contains(".truncationMode(.tail)"), "the landing chip is what gives way")
        let mark = try slice(try bar, from: "private func mark(", to: "\n    }\n")
        XCTAssertTrue(mark.contains(".fixedSize()"), "a count never shrinks")
        // The line count is the row's last give: five fixed marks and a fixed "+117,261 −29,155"
        // still outgrew a phone (2026-12-13).
        let changes = try slice(marks, from: "case .changes(", to: "}\n")
        XCTAssertFalse(changes.contains(".fixedSize()"), "the line count gives way")
    }

    /// The pill's 72-point margins are a preference, not a floor: when the pill can't keep them it
    /// takes 16, so a margin is never what pushes the band past the screen (2026-12-13).
    func testThePillsMarginsNeverWidenTheBand() throws {
        let pill = try slice(try console, from: "private func foldedPill(", to: "private func bandGlass(")
        XCTAssertTrue(pill.contains("ViewThatFits(in: .horizontal) {"))
        XCTAssertTrue(pill.contains(".padding(.horizontal, 72)\n            pill(console, drawsGlass: drawsGlass).padding(.horizontal, 16)"))
    }
}
