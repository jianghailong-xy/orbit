import Foundation
import XCTest
@testable import OrbitKit

/// The SwiftUI connections the Linux suite cannot compile: a source check per entrance the landing
/// session work adds, so a view that stops drawing one fails here rather than in a screenshot.
final class LandingViewsWiringTests: XCTestCase {
    private struct SourceMissing: Error { let path: String }

    private func appSource(_ relative: String) throws -> String {
        let path = "src/macos/OrbitApp/Sources/OrbitApp/\(relative)"
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: path)
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    func testCheckOutputRendersLogTextWithoutApplyingTimelineCopy() throws {
        let page = code(try appSource("Views/LandingSessionPageView.swift"))
        let log = try XCTUnwrap(page.components(separatedBy: "private struct LandingCheckLogView: View {").last)
        XCTAssertTrue(log.contains("Text(entry.text)"), "Check output remains verbatim log text")
        XCTAssertFalse(log.contains("LandingCheckCopy.timelineText(entry)"), "Log entries are not timeline entries")
    }

    /// A LANDING session draws its project's Landings window, focused on it, in the console frame —
    /// the same `.console` node, so pushes, `orbit-session:` links and `/sessions/<id>` still reach it
    /// (owner 2026-10-27, contract §2.9 LS6 revision 28).
    func testTheConsoleDrawsALandingSessionAsItsProjectsWindowFocusedOnIt() throws {
        let view = code(try appSource("Views/Console/ConsoleView.swift"))
        XCTAssertTrue(view.contains("if let landing = appModel.session(id: sessionID), landing.isLanding {"))
        XCTAssertTrue(view.contains("ProjectLandingsWindowView("))
        XCTAssertTrue(view.contains("focusID: sessionID)"))
        XCTAssertFalse(view.contains("LandingSessionPageView("), "the single landing page is no longer reachable")
        XCTAssertTrue(view.contains("guard appModel.session(id: sessionID)?.isLanding != true else { return }"),
                      "a landing session never creates a conversation console")
        // The landing's card and record keep the mockup's parts.
        let page = code(try appSource("Views/LandingSessionPageView.swift"))
        for part in ["struct LandingStatusCardView: View {",
                     "struct LandingTimelineView: View {",
                     "struct LandingLineView: View {",
                     "LandingSteps.steps(LandingCheckCopy.scopedEntries(section.entries, landing: landing, jobID: section.jobId), kind: section.kind)",
                     "LandingPageCopy.attemptCard(landing, now: now, updatedAt: readAt,",
                     "LandingPageCopy.outcomeCard(landing, promotion: promotion)",
                     "LandingPageCopy.gates(landing, now: now, updatedAt: readAt, failed: readFailed)",
                     "LandingPageCopy.noReportBand(landing)",
                     "LandingPageCopy.timeoutLine(landing, attempt: attempt,",
                     "LandingCheckLogView(sessionID: sessionID, selectors: openLog)",
                     "LandingPageCopy.offlinePlaceholder(",
                     "app.landingInFlightCache[sessionID]"] {
            XCTAssertTrue(page.contains(part), "the landing's card and record keep `\(part)`")
        }
        XCTAssertFalse(page.contains("struct LandingSessionPageView"), "the page itself is gone")
        // The window: the old page's shell over every landing of the project.
        let window = code(try appSource("Views/ProjectLandingsWindowView.swift"))
        for part in ["SessionProjectLandings.window(listed, merges: merges)",
                     "LandingStatusCardView(",
                     "LandingTimelineView(sessionID: sessionID, landing: landing, now: Date())",
                     "LandingPageCopy.mergeReceipt(promotion: row.promotion, landing: landing)",
                     "LandingPageCopy.menuItems(",
                     ".contextMenu { menu(landing: landing, row: row, sessionID: row.sessionId, model: model) }",
                     ".contextMenu { menu(landing: landing, row: nil, sessionID: id, model: model) }",
                     "SessionLandingsCopy.orbitRunsTheseLandings",
                     // Revision 42 (board landing-fix-own-session 02 c ③): who decides, the task's own
                     // session first, then the coordinator.
                     "LandingFixCopy.decisionsTheTasksSessionFirst",
                     "dayChip(SessionLandingsCopy.now, now: true)",
                     "OrbitMenuAction(LandingPageCopy.openCoordinator",
                     "open(\"orbit-session\", coordinator)",
                     "OrbitMenuAction(SessionProjectCopy.openProject",
                     "open(\"orbit-project\", projectID)"] {
            XCTAssertTrue(window.contains(part), "the Landings window keeps `\(part)`")
        }
        XCTAssertFalse(window.contains("ComposerView("), "the window has no composer (LS6)")
        XCTAssertFalse(window.contains("Copy Link"), "design §3: no Copy Link on a landing's menu")
    }

    /// The window reads as the session chat (owner 2026-11-02, docs/mocks/landings-chat-bubbles;
    /// polished 2026-11-10, docs/mocks/landings-ui-polish; 2026-11-11,
    /// docs/mocks/landings-chat-tools-native): each settled landing, and each merge into main, is the
    /// chat's background-job line on two lines; it opens to its steps as the chat's tool rows; the days
    /// are chips; a landing that runs has the chat's Working for head; on the phone the head is the
    /// navigation bar's one row; and the footer is one opaque read-only line on the bottom edge.
    func testTheWindowReadsAsAChat() throws {
        let window = code(try appSource("Views/ProjectLandingsWindowView.swift"))
        for part in ["ForEach(day.groups) { group in",
                     "rowView(row, ends: index == group.rows.count - 1, model: model)",
                     "cardView(card, ends: index == window.now.count - 1, model: model)",
                     "dayChip(day.title)",
                     ".background((now ? Color.accentColor : Color.secondary).opacity(0.12), in: Capsule())",
                     "LandingLineView(",
                     "title: merge ? row.title : row.detail,",
                     "name: merge ? row.detail : row.title,",
                     "status: checkMs.map { \"\\(LandingStepCopy.check) \\(LandingPageCopy.duration(ms: $0))\" },",
                     ".overlay { outline(id, radius: 8) }",
                     "recordPanel {",
                     ".padding(.leading, LandingLineView.indent)",
                     "LandingStepCopy.workingFor",
                     "let open = expanded.contains(id) || running || waiting || timedOut",
                     "open: open)",
                     "ToolbarItem(placement: .principal) { titleBlock }",
                     "ToolbarItem(placement: .topBarTrailing) { windowMenu }",
                     "Label(words, systemImage: \"lock\")",
                     "Rectangle().fill(.bar).ignoresSafeArea(edges: .bottom)",
                     "Label(LandingPageCopy.openCoordinatorLink, systemImage: \"person\")"] {
            XCTAssertTrue(window.contains(part), "the chat keeps `\(part)`")
        }
        // Every message is its own child of the lazy stack, so the placement still finds each id.
        XCTAssertTrue(window.contains("messageLine(ends: ends) {"))
        XCTAssertFalse(window.contains("OrbitAppIcon("), "no avatars: every message is Orbit's")
        XCTAssertFalse(window.contains("ComposerBand {"), "the footer is no longer drawn as a composer")
        XCTAssertFalse(window.contains("safeAreaBar("), "nothing runs on beneath the footer")
        XCTAssertFalse(window.contains("\\(LandingPageCopy.runByOrbit) · "), "the subtitle is the project's name alone")
        XCTAssertFalse(window.contains("LandingsWindowRowHead"), "the list row's head is gone")
        for gone in ["LandingsWindowBubble", "LandingsBubbleLayout", "LandingsWindowEventLine"] {
            XCTAssertFalse(window.contains(gone), "no bubble or centred event line: `\(gone)`")
        }
        XCTAssertFalse(window.contains("TextField("), "nothing to type here (LS6)")
        // The bar stands below the scroller on the Mac, so it counts toward the window's minimum, which
        // AppKit measures at zero width: a vertically fixed sentence there stands one glyph to a line and
        // pushes the whole window past the screen's edge.
        // Two bars since revision 42 (board landing-fix-own-session 02 c ③): today's one line, and the ruled
        // sentence whole while a landing is with its task's session — capped at three lines, never fixed.
        let oneLine = try XCTUnwrap(window.range(of: "private var oneLineFooter: some View {"))
        let bar = String(window[oneLine.lowerBound...].prefix(1_400))
        XCTAssertTrue(bar.contains(".lineLimit(1)"), "the bar's sentence is capped")
        XCTAssertFalse(bar.contains(".fixedSize("), "nothing in the bar is vertically fixed")
        let sessionFirst = try XCTUnwrap(window.range(of: "private var sessionFirstFooter: some View {"))
        let ruled = String(window[sessionFirst.lowerBound..<oneLine.lowerBound])
        XCTAssertTrue(ruled.contains("Label(LandingFixCopy.footerSessionFirst, systemImage: \"lock\")"))
        XCTAssertTrue(ruled.contains(".lineLimit(3)"), "the ruled sentence is capped")
        XCTAssertFalse(ruled.contains(".fixedSize("), "nothing in the ruled bar is vertically fixed")
        // The line: the mark and its facts on one line, the task's name under them on up to two — a
        // Chinese name wraps rather than being cut to one character.
        let page = code(try appSource("Views/LandingSessionPageView.swift"))
        let line = try XCTUnwrap(page.range(of: "struct LandingLineView: View {"))
        let lineBody = String(page[line.lowerBound...].prefix(2_600))
        XCTAssertTrue(lineBody.contains(".lineLimit(2)"), "a task's name takes up to two lines")
        XCTAssertTrue(lineBody.contains("Text(LandingStepCopy.details)"))
        // A step is the chat's tool row: the tone bar, the icon tile, the mono name, its mark; and a
        // failed or running step starts open.
        let step = try XCTUnwrap(page.range(of: "@ViewBuilder private func stepRow("))
        let stepBody = String(page[step.lowerBound...].prefix(3_200))
        for part in [".font(.orbitMono.weight(.semibold))",
                     ".background(tone.opacity(0.14), in: RoundedRectangle(cornerRadius: 5))",
                     ".overlay(alignment: .leading) { Rectangle().fill(tone).frame(width: 3) }",
                     "pressed[key] ?? (status == .failed || status == .running)"] {
            XCTAssertTrue(stepBody.contains(part), "a step keeps `\(part)`")
        }
    }

    /// Opened on a landing, the window scrolls to it, opens it and outlines it for a moment; opened
    /// from the Landings row, it stands at its bottom. Only a card in hand polls: a settled row reads
    /// its record once.
    func testTheWindowOpensOnItsLandingOrAtItsBottomAndOnlyItsCardsPoll() throws {
        let window = code(try appSource("Views/ProjectLandingsWindowView.swift"))
        let place = try XCTUnwrap(window.range(of: "private func place(_ proxy: ScrollViewProxy) {"))
        let placing = String(window[place.lowerBound...].prefix(1_200))
        XCTAssertTrue(placing.contains("expanded.insert(entry)"))
        XCTAssertTrue(placing.contains("outlined = entry"))
        XCTAssertTrue(placing.contains("proxy.scrollTo(entry, anchor: .top)"))
        XCTAssertTrue(placing.contains("proxy.scrollTo(Self.bottom, anchor: .bottom)"))
        XCTAssertTrue(window.contains("try? await Task.sleep(nanoseconds: 1_500_000_000)"), "the outline lasts 1.5 s")
        XCTAssertTrue(window.contains("window.now.contains { details[$0.sessionId]?.currentAttempt?.state == \"RUNNING\" }"),
                      "§2.7a: a card in hand that runs")
        XCTAssertTrue(window.contains("await ViewPoll.run(app, every: 15, hints: { app.projectHints }, inFlight: { model.cardRunning ? 4 : nil }) {"),
                      "4 s while a card runs and the window can be seen; otherwise the stream's hints, 15 s without it")
        XCTAssertTrue(window.contains("for card in cards { await read(card.sessionId) }"), "each card reads its own view")
        XCTAssertTrue(window.contains("if let sessionID = row.sessionId { await model.readOnce(sessionID) }"),
                      "a settled row reads its record once")
        XCTAssertTrue(window.contains("guard !asked.contains(id) else { return }"))
        // The iPhone's Landings row pushes the window over the project's page; the shell draws it.
        let shell = code(try appSource("Views/CompactShell.swift"))
        XCTAssertTrue(shell.contains("case .landings(let projectID):"))
        XCTAssertTrue(shell.contains("ProjectLandingsWindowView(projectID: projectID)"))
    }

    /// Board 05's timed-out doors: Retry and Re-run the check solid, Abandon the light red secondary
    /// (`cap4.red`, the web's default danger button). The X-E5 card's solid Abandon lead is its own
    /// `weighted(...)` in ApprovalCards.swift, pinned by ExceptionCardsWiringTests.
    func testTheStatusCardDrawsAbandonAsTheLightSecondaryDoor() throws {
        let page = code(try appSource("Views/LandingSessionPageView.swift"))
        guard let start = page.range(of: "@ViewBuilder private func timedOutDoors("),
              let end = page.range(of: "private var offlineCard: some View {",
                                   range: start.upperBound..<page.endIndex),
              let split = page.range(of: "if gates.abandon {", range: start.upperBound..<end.lowerBound) else {
            return XCTFail("the status card keeps its timed-out doors")
        }
        let solid = String(page[start.upperBound..<split.lowerBound])
        let abandon = String(page[split.lowerBound..<end.lowerBound])
        XCTAssertTrue(solid.contains(".buttonStyle(.borderedProminent)"), "Retry and Re-run the check stay solid")
        XCTAssertTrue(abandon.contains("Button(role: .destructive) { act(.abandon) } label: {"))
        XCTAssertTrue(abandon.contains(".buttonStyle(.bordered).tint(.red).controlSize(.small).disabled(acting)"),
                      "Abandon is the bordered secondary door, its fill the light red wash of a red tint")
        XCTAssertFalse(abandon.contains(".borderedProminent"), "Abandon is not a solid red door")
        XCTAssertTrue(abandon.contains("#if os(macOS)") && abandon.contains(".foregroundStyle(.red)"),
                      "a Mac push button keeps Abandon's word red")
    }

    /// An attempt that stopped on a failure wears the red ✕ head (board 02 d), which Linux cannot
    /// render: the status card hands the head the model's `stoppedOnFailure` (AnAttemptThatStopped…
    /// in LandingSessionPageTests decides it), and the head draws the Landings row's ✕ in red with its
    /// word in red. Every other head keeps its ring.
    func testTheStatusCardsHeadWearsTheRedCrossForAnAttemptThatStoppedOnAFailure() throws {
        let page = code(try appSource("Views/LandingSessionPageView.swift"))
        XCTAssertTrue(page.contains("line(kind: card.stoppedOnFailure || card.timedOut ? .failed : .running,"),
                      "the status card's line takes the attempt's failure")
        // Revision 42's Fixing line (board landing-fix-own-session 02 c) wears the accent; a failed one stays red.
        XCTAssertTrue(page.contains(".foregroundStyle(kind == .failed ? Color.red : kind == .fixing ? Color.accentColor : Color.secondary)"),
                      "a failed line's word is red")
        let head = code(try appSource("Views/ProjectLandingRow.swift"))
        guard let start = head.range(of: "struct ProjectLandingHead: View {"),
              let end = head.range(of: "struct ProjectSpinnerRing: View {", range: start.upperBound..<head.endIndex) else {
            return XCTFail("ProjectLandingHead keeps its place")
        }
        let body = String(head[start.upperBound..<end.lowerBound])
        XCTAssertTrue(body.contains("var failed = false"))
        XCTAssertTrue(body.contains("if failed { return .red }"), "the word at the right is red")
        guard let branch = body.range(of: "} else if failed {") else {
            return XCTFail("the head draws a mark of its own for a failure")
        }
        let mark = body[branch.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
        XCTAssertTrue(mark.hasPrefix("Text(\"✕\")"), "the mark is the Landings row's ✕")
        XCTAssertTrue(body.contains(".background(Color.red.opacity(0.15), in: Circle())"))
    }

    /// The Landing card's sentence, which Linux cannot render: a card holding only a merge job says
    /// no "Nothing to do" (that job lands no task; board v4 04 draws no body under its head), and a
    /// timed-out card still says where its runner stopped. The model's `mergeJob` decides it
    /// (ProjectLandingCardTests); this pins that the card reads it.
    func testALoneMergeJobsCardSaysNoTaskLandingSentence() throws {
        let card = code(try appSource("Views/ProjectLandingCard.swift"))
        XCTAssertTrue(card.contains("if card.timedOut, let detail = card.detail {"),
                      "a timed-out card says where its runner stopped")
        XCTAssertTrue(card.contains("} else if !card.timedOut && (several || !card.mergeJob) && actionError == nil {"),
                      "the task-landing sentence is not said under a lone merge job, nor above a refusal")
        XCTAssertTrue(card.contains("} else if !card.timedOut && !several && !card.mergeJob, let note = card.skipNote {"),
                      "a skip under way is said in the sentence's place")
        XCTAssertTrue(card.contains("Text(ProjectPage.landingNothingToDo)"))
    }

    /// 方案 A's entrances: one job's card foot, a row each for several (never the merge job's), one
    /// per list row, the merge round's whole row, the CONFIRMED card's foot and the receipt's.
    func testTheLandingCardAndTheJobsListAndTheMergeRowCarryTheirEntries() throws {
        let card = code(try appSource("Views/ProjectLandingCard.swift"))
        XCTAssertTrue(card.contains("if !job.mergeJob {"),
                      "a merge job's row carries no entry: the merge card is that round's way in")
        XCTAssertTrue(card.contains("LandingEntryLink(entry: LandingPageCopy.landingEntry(job.landingSessionId))"))
        XCTAssertTrue(card.contains("if let lead {"), "one job's way in is the card's foot")
        XCTAssertTrue(card.contains("LandingEntryLink(entry: LandingPageCopy.landingEntry(lead.landingSessionId))"))
        XCTAssertTrue(card.contains("if card.retryJobId != nil || card.skipTaskId != nil || onOpenJobs != nil || lead != nil {"))

        let sheet = code(try appSource("Views/ProjectLandingJobsSheet.swift"))
        XCTAssertTrue(sheet.contains("LandingEntryLink(entry: LandingPageCopy.landingEntry(row.landingSessionId))"),
                      "a list row's own way in, beside Retry")

        let page = code(try appSource("Views/SessionProjectPage.swift"))
        XCTAssertTrue(page.contains("roundLanding: ProjectMergeCard.roundLandingSessionId("))
        XCTAssertTrue(page.contains("if let roundLanding, let url = URL(string: \"orbit-session:"),
                      "the merge row opens this round's landing")
        XCTAssertTrue(page.contains("private var openLandingFoot: some View {"),
                      "the CONFIRMED card's foot names the round's landing")
        XCTAssertTrue(page.contains("LandingPageCopy.moreJobsQueued(jobCount)"),
                      "+N job queued · All jobs ›")
        XCTAssertTrue(page.contains("if mergeJobKind == \"CHECK_PROMOTION\""),
                      "a timed-out check offers Re-run the check")
        XCTAssertTrue(page.contains("if let mergeJobID {"), "and every timed-out round offers Abandon")
        XCTAssertTrue(page.contains("private func landingsRow(_ summary: LandingsRowSummary) -> some View {"),
                      "the Landings row opens the project's Landings window")
        XCTAssertTrue(page.contains("app.push(.landings(projectID: address.projectID))"))

        let overview = code(try appSource("Views/ProjectsView.swift"))
        XCTAssertTrue(overview.contains("ProjectPage.landingCard(integration, now: context.date,"))
        XCTAssertFalse(overview.contains("ProjectMergeCard.taskLandingCard"),
                       "the Work overview draws a merge job too")

        let approval = code(try appSource("Views/ApprovalCards.swift"))
        XCTAssertTrue(approval.contains("if let landingID = ProjectMergeCard.receiptLandingSessionId(promotion) {"),
                      "the receipt's foot opens the round's landing")
        XCTAssertTrue(approval.contains("case .openLanding:"), "the X-E5 card draws Open landing")
        XCTAssertTrue(approval.contains("case .abandon:"), "and its lead door")
    }

    /// The task page's Landing section: the web's words, the Open landing link and the 4 s / 15 s
    /// reread while the attempt is live.
    func testTheTaskPageDrawsItsLandingSection() throws {
        let tasks = code(try appSource("Views/TasksView.swift"))
        XCTAssertTrue(tasks.contains("let landing = TaskLandingLogic.status(task.integration, taskStatus: task.status.rawValue)"))
        XCTAssertTrue(tasks.contains("private func landingSection(_ status: TaskLandingStatus,"))
        XCTAssertFalse(tasks.contains("TaskExemptionRow"), "dead v1 task exemption control is removed")
        XCTAssertFalse(tasks.contains("landingCheckExempt"), "dead v1 landingCheckExempt control is removed")
        XCTAssertTrue(tasks.contains("LandingEntryLink(entry: .link(sessionID), compact: false)"))
        XCTAssertTrue(tasks.contains("TaskLandingCopy.refetchInterval(tasks.detail?.integration)"))
        XCTAssertTrue(tasks.contains("private func pollLanding() async {"))

        let delivery = code(try appSource("Views/OpenItemDeliveryCardView.swift"))
        XCTAssertTrue(delivery.contains("OpenItemDeliveryCard.landingLink(card)"))
        XCTAssertTrue(delivery.contains("OpenItemDeliveryCard.openLanding"))
    }

    /// The source session's derived label at the bottom of the conversation that fed the landing.
    func testTheSourceSessionCarriesItsLandingLabel() throws {
        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        XCTAssertTrue(console.contains("SourceLandingChip(console: console)"))
        let chip = code(try appSource("Views/LandingEntryLink.swift"))
        XCTAssertTrue(chip.contains("SessionProjectLandings.sourceLabel(console.worktree.detail?.sourceLanding)"))
        XCTAssertTrue(chip.contains("orbit-session:"))
        // Where the worktree card is, it says the landing and the chip stands down
        // (docs/mocks/session-landing-slot-ios).
        XCTAssertTrue(chip.contains("if !carriedByWorktreeBar, let label"))
        let bar = code(try appSource("Views/WorktreeBar.swift"))
        XCTAssertTrue(bar.contains("SessionProjectLandings.sourceSlot(d.sourceLanding, membership: d.projectMembership)"))
        XCTAssertTrue(bar.contains("hasSourceLanding: d?.sourceLanding != nil"))
        XCTAssertTrue(bar.contains("SourceLandingRow(slot: landing)"))
    }

    /// Each Re-run the check door names its own sentence, as web's two doors do: the merge card on
    /// the project sessions page sends the merge card's, a landing in the Landings window the landing
    /// page's.
    /// APIClient only forwards the reason it is given, so the choice is pinned here, at the doors.
    func testEachReRunDoorSendsItsOwnReason() throws {
        let collapse = { (text: String) in text.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
        let card = code(try appSource("Views/SessionProjectPage.swift"))
        XCTAssertTrue(collapse(card).contains("try await app.rerunPromotionCheck(address.projectID, promotionID: promotionID, reason: LandingPageCopy.rerunCheckReason)"),
                      "the merge card's Re-run the check names the merge card")
        XCTAssertFalse(card.contains("rerunLandingCheckReason"), "the merge card never sends the landing page's sentence")
        let window = code(try appSource("Views/ProjectLandingsWindowView.swift"))
        XCTAssertTrue(collapse(window).contains("try await api.rerunPromotionCheck(projectID: landing.projectId, promotionID: promotionID, reason: LandingPageCopy.rerunLandingCheckReason)"),
                      "a landing's Re-run the check names the landing page")
        XCTAssertFalse(window.contains("LandingPageCopy.rerunCheckReason"), "a landing never sends the merge card's sentence")
    }

    /// The timeline's marks read each line's structured fields, as web and Android do: the ✓ and
    /// the inline output come from `checkPassed` / `succeeded(in:)`, never from the sentence's
    /// words, and a result's ✓ also reads the job kind of the section it is in (a merge check's
    /// READY is a pass, a merge to main's is not).
    func testTheTimelinesMarksReadTheLinesFields() throws {
        let page = code(try appSource("Views/LandingSessionPageView.swift"))
        // The inline output's rule reads `checkPassed` and the exempt task's skip
        // (`LandingCheckSkip.showsInlineOutput`, held in TaskLandingExemptTests).
        XCTAssertTrue(page.contains("} else if LandingCheckSkip.showsInlineOutput(entry), let check = entry.check {"))
        XCTAssertTrue(page.contains("let mark = glyph(entry, jobKind: section.kind, entries: entries, index: index)"),
                      "a line's mark is read with its section's job kind")
        XCTAssertTrue(page.contains("return entry.succeeded(in: jobKind) ? Mark(glyph: \"✓\", color: .green) : Mark(glyph: \"✗\", color: .red)"))
        for words in ["contains(\"passed\")", "\"Nothing to push\"", "\"Already\"", "hasPrefix("] {
            XCTAssertFalse(page.contains(words), "the page still reads a line's words: \(words)")
        }
    }

    /// A failed check's tail is read by a task on a view that is there before it has lines (05 g).
    /// The task used to hang on a `Group` holding only `if !lines.isEmpty`: with no lines that is
    /// no view, so the task never ran, the log was never read and iOS/macOS never drew the tail.
    func testAFailedChecksInlineOutputIsReadByAViewThatIsAlwaysThere() throws {
        let page = code(try appSource("Views/LandingSessionPageView.swift"))
        guard let start = page.range(of: "private struct LandingInlineOutput: View {"),
              let end = page.range(of: "final class LandingPromotionSource",
                                   range: start.upperBound..<page.endIndex) else {
            return XCTFail("the landing page keeps its inline output")
        }
        let inline = String(page[start.upperBound..<end.lowerBound])
        XCTAssertFalse(inline.contains("Group {"), "a Group holding only an `if` is no view: its task never runs")
        let flat = inline.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        XCTAssertTrue(flat.contains("var body: some View { VStack(alignment: .leading, spacing: 0) { if !lines.isEmpty { "
                                    + "LandingDarkOutput(text: lines.joined(separator: \"\\n\")) } } .task {"),
                      "the read hangs on the stack, which is there before it has lines")
        XCTAssertTrue(flat.contains("guard let api, let page = try? await api.landingLog(sessionID: sessionID, "
                                    + "selectors) else { return }"),
                      "a read that fails draws nothing inline, as on web")
    }

    /// The sessions page's Landings row is a plain-style button whose label has a Spacer in the middle,
    /// and a plain button answers only where it draws: its label's content shape makes the whole row
    /// the target, so a press on the empty middle opens the window too.
    func testTheLandingsRowAnswersAcrossItsWholeRow() throws {
        let page = code(try appSource("Views/SessionProjectPage.swift"))
        guard let start = page.range(of: "private func landingsRow(_ summary: LandingsRowSummary) -> some View {"),
              let end = page.range(of: "@ViewBuilder private func landingsMark(", range: start.upperBound..<page.endIndex) else {
            return XCTFail("the page keeps its Landings row")
        }
        let row = String(page[start.upperBound..<end.lowerBound])
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        XCTAssertTrue(row.contains("Spacer(minLength: 8)"))
        XCTAssertTrue(row.contains(".padding(.vertical, 8) .contentShape(Rectangle()) #else")
                      && row.contains(".lineLimit(2) } } .contentShape(Rectangle()) #endif } .buttonStyle(.plain)"),
                      "the label's shape, not only what it draws, takes the press")
        XCTAssertTrue(row.contains("Text(summary.line)"))
        XCTAssertTrue(page.contains("SessionProjectLandings.rowSummary(landingRows, merges: merge?.merged ?? [],"))
        XCTAssertFalse(page.contains("landingsExpanded"), "the Earlier fold is gone")
    }

    /// The page's own reads: `includeLanding=1` on the project list, the landing's own cadence, and
    /// the last inFlight snapshot kept for a page that cannot reach the server.
    func testTheLandingReadsAreWired() throws {
        let app = code(try appSource("AppModel.swift"))
        XCTAssertTrue(app.contains("includeLanding: true"))
        XCTAssertTrue(app.contains("private(set) var landingInFlightCache: [String: ProjectIntegrationInFlight] = [:]"))
        XCTAssertTrue(app.contains("landingInFlightCache[landingSessionId] = ProjectIntegrationInFlight("))
        XCTAssertTrue(app.contains("let members = SessionProjectMembers.members(of: address.projectID, in: kept)")
                      && app.contains(".filter { !$0.isLanding }")
                      && app.contains("projectSessions = members + landedRows(of: address.projectID, in: kept)"),
                      "a landing row is a member too — it must not be drawn twice")
        XCTAssertFalse(app.contains("$0.isLanding && $0.landing?.state == \"AWAITING_DECISION\""),
                       "the Landings group's holders are gone with the group")
        XCTAssertTrue(app.contains("func abandonIntegrationJob(_ projectID: String, jobID: String) async throws"))
        XCTAssertTrue(app.contains("func rerunPromotionCheck(_ projectID: String, promotionID: String, reason: String) async throws"))

        let model = code(try appSource("ConsoleModel.swift"))
        XCTAssertTrue(model.contains("func abandonIntegration(_ row: ProjectOpenItemRow) async {"))
    }
}
