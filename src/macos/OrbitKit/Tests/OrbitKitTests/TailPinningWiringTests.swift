import Foundation
import XCTest
@testable import OrbitKit

/// The wire between `TailPinning` and the transcript's scroll tracker.
///
/// `TailPinningTests` proves the rule; it proves nothing about what a reader sees unless the view
/// asks the rule, and no compiler here checks that — SwiftUI does not exist on Linux and
/// `ConsoleView.swift` is compiled only by the macOS and iOS jobs. So the attachment is asserted
/// over the source, the way `MarkdownCheckboxWiringTests` does, and each assertion is written so
/// that CUTTING the wire is what turns it red: deciding the pin inline again is how the transcript
/// stopped following a reply the moment a reasoning row folded.
final class TailPinningWiringTests: XCTestCase {

    private enum WiringError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let what):
                return "\(what) was not found above this test. If it moved, move this check with "
                    + "it rather than deleting it: it is the only gate on Linux that sees whether "
                    + "the transcript still decides tail-pinning with TailPinning."
            }
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw WiringError.missing(relative)
    }

    /// The tracker's own section of the file, so a match elsewhere in 1000 lines of console cannot
    /// answer for it — a bare `contains` over a whole file is how a scan like this goes falsely green.
    private func section(_ source: String, from: String, to: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw WiringError.missing("\(from) … \(to)")
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    func testTheScrollTrackerAsksTailPinningWhetherItIsStillAtTheTail() throws {
        let tracker = try section(
            try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift"),
            from: "private struct ScrollTracker",
            to: "/// Publishes the id of the item currently under")

        // Spelled as facts rather than as formatting: the wire is what these name, so a cast or a
        // rewrapped line must not be what turns this red.
        XCTAssertTrue(tracker.contains("TailScrollSample("),
                      "the tracker must build the sample the rule reads")
        XCTAssertTrue(tracker.contains("geo.contentOffset.y"),
                      "the sample must be read off the live scroll geometry")
        XCTAssertTrue(tracker.contains("geo.contentSize.height"),
                      "the content height is the fact that tells a fold from a drag")
        XCTAssertTrue(tracker.contains("TailPinning.pinned("),
                      "the tracker must hand the decision to the tested rule")
        XCTAssertTrue(tracker.contains("onScrollPhaseChange"),
                      "and tell it whether the reader was the one moving the list")
        XCTAssertFalse(tracker.contains("atBottom = false"),
                       "nothing may un-pin the tail beside TailPinning — that inline branch read "
                        + "the clamp from a row that shrank as a reader scrolling up")
    }

    /// iOS tells the rule that drags are reported, and asks UIKit as well as the phase. Both are the
    /// fix for the second round of this bug: with the reader *inferred* from geometry, a fold under
    /// a transcript that was behind its tail (the app's normal state while a reply streams) un-pinned
    /// the tail, and the rest of the reply ran away below the fold.
    func testTheTrackerReportsDragsOnIOSAndKeepsInferringThemOnMacOS() throws {
        let tracker = try section(
            try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift"),
            from: "private struct ScrollTracker",
            to: "/// Publishes the id of the item currently under")

        XCTAssertTrue(tracker.contains("TailPinning.ReaderEvidence.reported"),
                      "iOS reports drags: the rule must be told so, not left to infer a reader from "
                        + "a fall over content that did not resize in that same sample")
        XCTAssertTrue(tracker.contains("v.isTracking"), "a finger down is UIKit's to report")
        XCTAssertTrue(tracker.contains("v.isDragging"), "and so is the drag that follows it")
        XCTAssertTrue(tracker.contains("evidence: Self.evidence"),
                      "the rule must actually be handed the evidence, or the axis does nothing")
    }

    /// The one place iOS un-pins without the platform saying so: the sticky header's jump back to a
    /// question. The tap IS the reader saying it — and without the line, the next publish would drag
    /// them back to the tail, because an animated jump is not a reported drag.
    func testTheStickyHeadersJumpSaysTheReaderDidIt() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let jump = try section(source, from: "private func stickyQuestion", to: "private func scrollToBottomButton")

        XCTAssertTrue(jump.contains("atBottom = false"),
                      "the jump must un-pin the tail outright: iOS decides a reader from reported "
                        + "drags, and a jump SwiftUI animates is not one")
        XCTAssertTrue(jump.contains("#if os(iOS)") ,
                      "macOS still infers the reader from the fall, so this is the iOS branch")
    }

    /// On a phone the question shows only while the reader is off the live tail — scrolled up into
    /// the history, or reading a window opened at a record: at the tail they are following the answer
    /// to what they just asked (the owner, 2026-10-15). It reads the pin the jump-to-latest disc
    /// reads, so the two can't disagree about where the tail is. The Mac draws no band: its question
    /// is in the web's pill (`testTheMacsPillIsTheWebsJumpUp`).
    func testThePhonesQuestionShowsOnlyOffTheLiveTail() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        // The question is the nav capsule's fallback when nothing in this conversation waits out of
        // sight (07-console-one-capsule); either way it waits for the reader to leave the live tail.
        let principal = try section(source, from: "ToolbarItem(placement: .principal) {", to: "#else")
        XCTAssertTrue(principal.contains("principalQuestion(proxy)"), "the question is the capsule's fallback")
        let phone = try section(source, from: "@ViewBuilder private func principalQuestion(_ proxy: ScrollViewProxy)",
                                to: "private func waitingCapsule(")
        XCTAssertTrue(phone.contains("stickyQuestion(q, proxy: proxy)"), "this is the phone's question")
        XCTAssertTrue(phone.contains("!atBottom || console.detached"),
                      "the phone's question must wait for the reader to leave the live tail")
        // The Mac pins no question over its conversation: the web has none, and the owner dropped the Mac's band
        // (docs/mocks/macos-web-alignment, ruling 3). The phone's capsule is the only caller of the sticky question.
        XCTAssertEqual(source.components(separatedBy: "stickyQuestion(q, proxy: proxy)").count - 1, 1,
                       "one sticky question capsule, the phone's; the Mac's is the pill")
        let chrome = try section(source, from: "private func chrome(_ content: some View, _ proxy: ScrollViewProxy)",
                                 to: "private func recomputeStuck()")
        XCTAssertFalse(chrome.contains(".safeAreaInset(edge: .top, spacing: 0) {\n            if #available(iOS 18, macOS 15, *)"),
                       "no band of the newest question over the Mac's transcript")
    }

    /// The Mac's way back up is the web's pill (`jumpUpPill`, the owner 2026-11-25), in the header row as the
    /// web's wide window has it (the owner 2026-12-09): off the live tail, the person's last question above the
    /// fold, which lands it at the top, and the double chevron back to the beginning; with no question, the way
    /// back alone while history is left. The title stops short of the pill's half.
    func testTheMacsPillIsTheWebsJumpUpInTheHeaderRow() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        // The transcript decides it: off the live tail, as the jump-to-latest disc.
        let reading = try section(source, from: "private var jumpUpReading: MacJumpUp.Reading {",
                                  to: "/// Back to the conversation's first message:")
        XCTAssertTrue(reading.contains("guard !hidesStickyQuestion, !atBottom || console.detached else { return .hidden }"))
        XCTAssertTrue(reading.contains("stuckBubble.map"), "it names the question above the fold")
        let chrome = try section(source, from: "private func chrome(_ content: some View, _ proxy: ScrollViewProxy)",
                                 to: "private func recomputeStuck()")
        XCTAssertTrue(chrome.contains("jumpUp.reading = reading"), "and hands it to the header")
        XCTAssertTrue(chrome.contains("proxy.scrollTo(id, anchor: .top)"), "a press lands the question at the top")
        XCTAssertTrue(chrome.contains("jumpUp.toStart = { jumpToStart() }"))
        XCTAssertFalse(chrome.contains("MacJumpUpPill("), "nothing floats over the messages")
        // The header draws it, centred in its row, the title giving way.
        let header = try section(source, from: "@ViewBuilder private var macHeader: some View {", to: "#endif")
        XCTAssertTrue(header.contains("MacJumpUpPill(jumpUp: jumpUp)"), "the pill is in the title row")
        XCTAssertTrue(header.contains("MacJumpUp.pillWidth(row: headerRowWidth, actions: headerActionsWidth)"),
                      "the pill is sized to the row, clear of the buttons")
        XCTAssertTrue(header.contains("MacJumpUp.titleWidth(row: headerRowWidth, pill: pillWidth ?? 0)"),
                      "the title stops short of the pill's half, as the web's calc(50% - 210px - 12px)")
        XCTAssertTrue(header.contains("let pillShown = jumpUp.reading.draws && pillWidth != nil"),
                      "with no room, no pill rather than one over ⋯ and Share")
        let sizing = try section(source, from: "static func pillWidth(row: CGFloat, actions: CGFloat) -> CGFloat? {",
                                 to: "@ObservationIgnored var toQuestion")
        XCTAssertTrue(sizing.contains("let side = max(actions, titleMinWidth) + pillGap"))
        XCTAssertTrue(sizing.contains("min(pillMaxWidth, row - 2 * side)"))
        XCTAssertTrue(source.contains("static let pillMaxWidth: CGFloat = 420"), "the web's 420")
        let pill = try section(source, from: "struct MacJumpUpPill: View {", to: "private struct JumpUpSegmentStyle")
        XCTAssertTrue(pill.contains("Image(systemName: \"chevron.up.2\")"), "the way back is the double chevron")
        XCTAssertTrue(pill.contains("} else if reading.hasMoreOlder {"), "alone, only while history is left")
        let walk = try section(source, from: "private func jumpToStart() {",
                               to: "private static let jumpToStartPages = 30")
        XCTAssertTrue(walk.contains("await console.loadOlder()"), "the way back pages the history in")
        XCTAssertTrue(walk.contains("holdScroll(to: first, anchor: .top)"), "and lands through the held scroll")
        // The question is decided on the Mac too, not only on the phone.
        let recompute = try section(source, from: "private func recomputeStuck() {", to: "if found != stuckID { stuckID = found }")
        XCTAssertEqual(recompute.components(separatedBy: "#endif").count - 1, 1,
                       "only the needs-you report is the phone's; the question is both platforms'")
    }

    /// The Mac's title row is the web's: the title opens Session settings (`.workspace-name-button`), and the
    /// conversation fades out under the row instead of meeting a rule (docs/mocks/session-header-compact).
    func testTheMacTitleRowIsTheWebs() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let title = try section(source, from: "@ViewBuilder private func macHeaderTitle(_ session: Session?)",
                                to: "/// The `Task ›` pill beside")
        XCTAssertTrue(title.contains("Button { openSettings(session) }"), "the title opens the session's settings")
        XCTAssertTrue(title.contains(".buttonStyle(.plain)"), "and looks the same hovered as at rest")
        let band = try section(source, from: "private func transcriptAndBand(", to: "private func composerBand(")
        XCTAssertTrue(band.contains(".safeAreaInset(edge: .top, spacing: 0) {\n                        macHeaderFade"),
                      "the first message starts below the fade, not under it")
        let fade = try section(source, from: "private var macHeaderFade: some View {", to: "private static let headerFade")
        XCTAssertTrue(fade.contains(".frame(height: Self.headerFade)"), "the fade's room is the web's 16")
        XCTAssertTrue(source.contains("private static let headerFade: CGFloat = 16"), "the web's 16px fade")
    }

    /// On macOS, `macHeader` sits on the window bar above the conversation's card (project "macOS one window bar"),
    /// and the card's top carries a top safe-area inset over `transcript` with a within-window frosted glass fade
    /// (`MacFrostedHeaderBackdrop` / `NSVisualEffectView` `.withinWindow` + faded `maskImage`) so scrolled transcript
    /// rows blur and fade softly out under the card's top edge instead of being cut at it.
    func testTheMacHeaderDrawsFrostedGlassOverSafeAreaInset() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let band = try section(source, from: "private func transcriptAndBand(", to: "private func composerBand(")
        XCTAssertTrue(band.contains(".safeAreaInset(edge: .top, spacing: 0)"),
                      "the fade sits in a top safe-area inset over the scrolling transcript")
        let header = try section(source, from: "@ViewBuilder private var macHeader: some View {", to: "private var macHeaderFade: some View {")
        XCTAssertTrue(header.contains(".macWindowBarHead(leading: OrbitTokens.Space.paneGutter)"),
                      "macHeader sits on the window bar, above the card the transcript scrolls in")
        XCTAssertFalse(header.contains("MacFrostedHeaderBackdrop("),
                       "the title row is on the grey bar, with no backdrop of its own")
        let fade = try section(source, from: "private var macHeaderFade: some View {", to: "private static let headerFade")
        XCTAssertTrue(fade.contains("MacFrostedHeaderBackdrop("),
                      "the card's top paints a frosted glass fade over scrolled rows")
        XCTAssertTrue(fade.contains("fadeHeight: Self.headerFade"),
                      "the backdrop feathers out across headerFade")
        XCTAssertTrue(fade.contains(".allowsHitTesting(false)"),
                      "the fade never intercepts clicks on transcript rows")
        let blur = try section(source, from: "private struct MacWithinWindowBlurView:", to: "\n#endif")
        XCTAssertTrue(blur.contains("view.blendingMode = .withinWindow"),
                      "blends in-window scrolling content rather than the desktop behind the window")
        XCTAssertTrue(blur.contains("maskImage = Self.makeFadeMask("),
                      "feathers the blur out over fadeHeight with a vertical alpha mask")
    }

    /// The transcript's top edge is the soft scroll-edge effect on iOS, like every list (the owner,
    /// 2026-12-16, 01-board D3 = B), no longer hidden. `ListHeaderEdgeWiringTests` pins the edge
    /// helper itself; this pins that the transcript list still asks for it.
    func testTheTranscriptAsksForTheSoftTopEdge() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let list = try section(source, from: "private var rowsList: some View {", to: "private func follows(")
        XCTAssertTrue(list.contains(".transcriptTopEdge()"), "the transcript asks for its top edge")
        XCTAssertFalse(list.contains("noTopEdgeEffect"), "the top edge effect is no longer turned off")
    }

    /// The jump-to-latest button answers "is the tail out of view?", not only "did the reader scroll
    /// up?". The pin un-pins on a scroll UP alone — on purpose, see `TailPinning` — so while the
    /// button read the pin alone it stayed hidden whenever the tail left the view any other way: a
    /// row that grew under a pinned reader, the keyboard, a follow that fell short. The owner's
    /// report: the button only ever showed after a swipe up.
    func testTheJumpToLatestButtonShowsWhenTheTailLeftTheViewWithoutAScrollUp() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let tracker = try section(source, from: "private struct ScrollTracker",
                                  to: "/// Publishes the id of the item currently under")
        let overlay = try section(source, from: ".overlay(alignment: .bottom) {",
                                  to: "scrollToBottomButton(proxy: proxy)")
        let strandKey = try section(source, from: "private var strandKey", to: "\n")

        XCTAssertTrue(tracker.contains("tailOutOfView ="),
                      "the tracker must report whether the tail is in view, whatever moved it")
        XCTAssertTrue(tracker.contains("TailPinning.nearBottom"),
                      "with the pin's own slack, so the button and the follow agree on 'the end'")
        XCTAssertTrue(overlay.contains("stranded"),
                      "the button must show for a pinned transcript stranded off its tail, not only "
                        + "for a reader who scrolled up")
        XCTAssertTrue(strandKey.contains("tailOutOfView"), "stranding is decided off the tail's visibility")
        XCTAssertTrue(strandKey.contains("console.stateRevision"),
                      "and waits out every publish: the follow it triggers lands after the rows grew, "
                        + "and the gap in between must not flash the button on each streamed update")
    }

    /// The tail can also leave the READER: the keyboard takes the viewport (or the composer grows a
    /// line) and a pinned transcript keeps its content offset, so the last line sits below the fold
    /// until something re-pins it — which, in a session that isn't publishing, is nothing at all.
    /// The owner's report: focus the composer and the conversation is no longer at the bottom.
    ///
    /// The reading has to be the List's own height, and off a layout observation: measured on an
    /// iPhone, the composer growing a line reported nothing to `onScrollGeometryChange` at all —
    /// that one reports scrolling, not a frame that changed for another reason.
    func testTheTranscriptAsksWhetherAPinnedViewportResizeShouldFollowTheTail() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let resize = try section(source, from: "private struct ViewportResize",
                                 to: "/// The single scroll observer")

        XCTAssertTrue(resize.contains("onGeometryChange"),
                      "the List's own frame is the one reading that hears every resize it has")
        XCTAssertTrue(resize.contains("$0.size.height"),
                      "and the height is the fact the rule reads — the width churns on nothing here")
        XCTAssertTrue(resize.contains("TailPinning.followsResize("),
                      "the view must hand the decision to the tested rule")
        XCTAssertTrue(resize.contains("wasPinned: atBottom"),
                      "and tell it whether the reader was still at the tail, or a resize would yank "
                        + "a reader who had scrolled up to read")
        XCTAssertTrue(resize.contains("onResize()"),
                      "and the answer has to reach the transcript, which owns the scroll")
    }

    /// On iOS 26 the composer band floats over the transcript as a safe-area bar (the owner,
    /// 2026-10-16), and the list runs on under it. Its tail is then read net of the band, and the band
    /// is read: the pin's gap leaves the band's strip out, and the sample carries the bottom inset so
    /// the follow hears the keyboard and a growing composer lift it. Counted in, a reader who scrolled
    /// up by less than the band is tall was still "at the tail" and got pulled back; unread, the
    /// keyboard left the last answer under the composer (measured: offset 644 against a tail at 1146,
    /// the frame unchanged — the resize-follow had nothing to hear).
    func testAFloatingBandIsNettedOutOfTheTail() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let layout = try section(source, from: "private func transcriptAndBand(", to: "private func composerBand(")
        XCTAssertTrue(layout.contains("if #available(iOS 26.0, *) {\n"
                                      + "            VStack(spacing: 0) {\n"
                                      + "                if opensTasksOverPage { iPadHeader }\n"
                                      + "                transcript\n"),
                      "on iOS 26 the transcript runs under the band")
        XCTAssertTrue(layout.contains(".scrollEdgeEffectHidden(true, for: .bottom)\n"
                                      + "                    .safeAreaBar(edge: .bottom, spacing: 0) {\n"
                                      + "                        AnyView(composerBand(console).environment(\\.floatsOverTranscript, true))"),
                      "and the band floats over the transcript")
        let tracker = try section(source, from: "private struct ScrollTracker",
                                  to: "/// Publishes the id of the item currently under")
        XCTAssertTrue(tracker.contains("geo.contentSize.height + geo.contentInsets.bottom"),
                      "the pin's gap is to what the reader can see, net of the band")
        XCTAssertTrue(tracker.contains("bottomInset: Double(geo.contentInsets.bottom)"),
                      "and the follow is handed the bottom inset, so a rising floor is followed")
    }

    /// …and it has to land as a scroll the way every other out-of-update scroll does (`heldScroll`):
    /// this one arrives off a layout report, where naming a row's index path is how the transcript
    /// was handed an index past the end (the 0.1.2 crash in `heldScroll`'s note).
    func testTheResizeFollowReachesTheTailAsAHeldScroll() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let repin = try section(source, from: "private func repinAfterResize",
                                to: "private var strandKey")

        XCTAssertTrue(repin.contains("holdScroll(to: bottomID, anchor: .bottom"),
                      "the resize's re-pin is the tail, asked for the way a tap on the jump-to-latest "
                        + "disc asks for it")
        XCTAssertTrue(repin.contains("animated: false"),
                      "and landing on it at once: an animated scroll is aimed at the layout of the "
                        + "frame it starts in, and a viewport still moving under it leaves the tail "
                        + "short of the bottom")
        XCTAssertTrue(repin.contains("layoutIfNeeded"),
                      "with the layout settled first — a lazy List's contentSize is an estimate until "
                        + "it lays out again, and the scroll is clamped to it (measured: one line "
                        + "short of the tail, every time)")
        XCTAssertTrue(repin.contains("console.detached"),
                      "a window opened at a record ends at a gap and does not follow the tail; "
                        + "neither does it follow a resize to one")
        XCTAssertTrue(repin.contains("reviewingCard"),
                      "and neither does a preview holding its place behind its sheet")
    }

    /// The tail can leave a pinned reader a third way: the geometry moves under the list. The sticky
    /// header arrives after the first pin and pushes the rows down by its height; a Mac's rows are
    /// measured taller than they were estimated. Nothing scrolled and the viewport kept its size, so
    /// neither the pin nor the resize sees it — a long conversation opened at its tail stopped short
    /// of it, the last line in the composer's fade (an iPhone: offset 692 against a tail at 724).
    func testTheTrackerAsksWhetherTheGeometryMovedThePinnedTail() throws {
        let tracker = try section(
            try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift"),
            from: "private struct ScrollTracker",
            to: "/// Publishes the id of the item currently under")

        XCTAssertTrue(tracker.contains("geo.contentInsets.top"),
                      "the sample must carry the top inset: the header's push is a change of it")
        XCTAssertTrue(tracker.contains("TailPinning.followsGeometry("),
                      "the tracker must hand the decision to the tested rule")
        XCTAssertTrue(tracker.contains("pinned: pinned"),
                      "with the pin that same reading decided, or a reader who scrolled up is followed")
        XCTAssertTrue(tracker.contains("scrolling = phase != .idle"),
                      "the phase must say when SwiftUI itself is moving the list, not only the reader")
        XCTAssertTrue(tracker.contains("moving: scrolling || readerIsMoving"),
                      "and the rule must be told whatever the platform reports moving the list")
        XCTAssertTrue(tracker.contains("follow()"),
                      "and the answer has to reach the transcript, which owns the scroll")
    }

    /// …and it reaches the tail the way a resize does, as the held re-pin on both platforms — the
    /// one `testTheResizeFollowReachesTheTailAsAHeldScroll` holds to its shape.
    func testTheGeometryFollowReachesTheTailThroughTheResizeRepin() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let trackers = try section(source, from: "private func tracker(ruler:",
                                   to: "private func repinAfterResize")

        XCTAssertEqual(trackers.components(separatedBy: "follow: repinAfterResize").count - 1, 2,
                       "the iOS and the macOS tracker must both be handed the held re-pin")
    }

    /// Web decides the same question in `tailPinning.ts`, and the two got here by drifting apart:
    /// both carried the gap-plus-direction rule, so both stopped following a reply when a reasoning
    /// row folded. Asserted piece by piece rather than as one expression, so reflowing that line
    /// isn't what turns this red — and if the file is gone, `source` throws instead of skipping.
    /// Web follows a resize the same way, off the same pin — `followsResize` is that rule for a
    /// client whose platform reports the viewport in its scroll geometry, so the two answer "the
    /// container changed size" alike: only while the reader is still at the bottom.
    func testWebRepinsOnAResizeWhileTheReaderIsAtTheBottom() throws {
        let web = try source("src/web/src/components/WorkspaceView.tsx")
        let observer = try section(web, from: "const ro = new ResizeObserver", to: "ro.observe(el)")

        XCTAssertTrue(observer.contains("atBottomRef.current"),
                      "the resize re-pin is gated on the same pin as the follow")
        XCTAssertTrue(observer.contains("scrollTo"), "and it re-pins to the tail")
    }

    /// Late non-`state` inserts (decision receipts/cards, permission-mode notes, recap, handoff,
    /// created workspace, working indicator, chat cards) bypass `console.stateRevision`. Receipts
    /// older than the loaded tail window land in `headRecords` at index 0, which carried a freshly
    /// opened session back up into old receipts (web fd1fbec4e4). Following `insertsKey` beside
    /// `stateRevision` re-pins the tail — and puts a held landing row back — inside the same update.
    func testNonStateTranscriptInsertsKeepTheTailPinned() throws {
        let source = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let key = try section(source, from: "private var insertsKey: TranscriptInsertsKey {",
                              to: "private var canPageOlder:")
        XCTAssertTrue(key.contains("console.placedDecisionCards"), "decision receipts/cards must trigger tail follow")
        XCTAssertTrue(key.contains("console.permissionModeCards"), "permission-mode cards must trigger tail follow")
        XCTAssertTrue(key.contains("recapCard"), "recap arrival must trigger tail follow")
        XCTAssertTrue(key.contains("console.createdWorkspaceLine"), "created-workspace header must trigger tail follow")
        XCTAssertTrue(key.contains("console.showWorkingIndicator"), "working indicator must trigger tail follow")

        let follows = try section(source, from: ".onChange(of: insertsKey) {",
                                  to: ".onChange(of: console.stateRevision) { app.linkCards?.refreshStale() }")
        XCTAssertTrue(follows.contains("if keepLanding(proxy)"), "a held card keeps priority over the tail")
        XCTAssertTrue(follows.contains("atBottom && !console.detached && !reviewingCard"),
                      "only a pinned, attached, non-reviewing transcript follows the tail")
        XCTAssertTrue(follows.contains("proxy.scrollTo(bottomID, anchor: .bottom)"),
                      "re-pins to the bottom inside the update")

        let created = try section(source, from: "private var conversationCreatedAt: String? {",
                                  to: "private var insertsKey:")
        XCTAssertTrue(created.contains("console.conversationCreatedAt ?? app.session(id: console.sessionID)?.createdAt"),
                      "prefers the console's own detail read so sessions outside app.sessions still filter prior records")
    }

    func testWebDecidesItWithTheSameRule() throws {
        let web = try source("src/web/src/lib/tailPinning.ts")
        let rule = try section(web, from: "export function pinnedToTail(", to: "\n}")

        XCTAssertTrue(web.contains("NEAR_BOTTOM = 80"),
                      "the same slack as TailPinning.nearBottom (\(Int(TailPinning.nearBottom)))")
        XCTAssertTrue(rule.contains("bottomGap <= NEAR_BOTTOM"), "a small gap re-pins")
        XCTAssertTrue(rule.contains("offset < previous.offset - 1"), "only a fall can un-pin")
        XCTAssertTrue(rule.contains("contentHeight !== previous.contentHeight"),
                      "and it must know whether the content resized in the same breath")
        XCTAssertTrue(rule.contains("readerDriven || !resized"),
                      "with the reader's own input overriding that, or a drag up during a "
                        + "streaming reply could never un-pin")
    }
}
