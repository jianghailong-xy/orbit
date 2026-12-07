import Foundation
import XCTest
@testable import OrbitKit

/// The wires between the start card's and the change card's logic and the SwiftUI that draws them.
///
/// `StartProjectTests` and `CriteriaChangeTests` prove what the derivations conclude; they prove
/// nothing about the cards unless the cards are attached to them, and no compiler here checks that
/// — SwiftUI does not exist on Linux, and `ApprovalCards.swift` and `ConsoleModel.swift` are
/// compiled only by the macOS and iOS jobs. So the attachment is asserted over the source, the way
/// `CriteriaDecisionWiringTests` does, each assertion written so that DETACHING the wire is what
/// turns it red. What it cannot see is layout; that is what the screenshots are for.
final class StartProjectWiringTests: XCTestCase {

    private enum WiringError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let what):
                return "\(what) was not found above this test. If it moved, move this check with "
                    + "it rather than deleting it: it is the only gate on Linux that sees whether "
                    + "the start and change cards are still wired to OrbitKit."
            }
        }
    }

    private static let cardPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift"
    private static let consolePath = "src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift"
    private static let startedPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/ProjectStartedCardView.swift"
    private static let tasksPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/CreatedTasksCard.swift"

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

    /// One stretch of a file, so a match somewhere else cannot answer for the part asserted about.
    private func section(_ source: String, from: String, to: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw WiringError.missing("\(from) … \(to)")
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    /// The lines of a stretch that are CODE: a call commented out still contains its own words.
    private func code(_ source: String) -> String {
        source.split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.hasPrefix("//") && !$0.hasPrefix("///") }
            .joined(separator: " ")
    }

    // MARK: the console — asked on the coordinator's request, and never inferred

    func testTheStartCardIsDeliveredByTheRequestAndNotByTheTaskCount() throws {
        let console = try source(Self.consolePath)
        let refresh = code(try section(console,
                                       from: "func refreshRulerQuestions(force: Bool = false) async {",
                                       to: "\n    /// Whether this project is waiting to be started"))
        XCTAssertTrue(refresh.contains("adoptStartRequest()"),
                      "the read no longer adopts the coordinator's request, so no start card is drawn")
        let adopt = code(try section(console, from: "private func adoptStartRequest() {",
                                     to: "\n    /// Where the start card"))
        XCTAssertTrue(adopt.contains("StartProject.live(openItems: openItems, started: projectStarted)"),
                      "the card is asked on the open START_REQUEST of a project nobody has started")
        XCTAssertTrue(adopt.contains("deliver(.startProject(itemID: live.itemId))"),
                      "and delivered by the request's own item")
        XCTAssertFalse(adopt.contains("projectTaskCount"),
                       "a project holding a task is not a request to start it")
        XCTAssertTrue(console.contains("projectStarted = document.started"),
                      "\"started\" is read off the project's own startedAt")
        XCTAssertFalse(console.contains("projectStarted = document.coordinatorEnabled"),
                       "and not off Automatic, which is how a started project runs")
        XCTAssertTrue(console.contains("projectEscalationSeconds = document.exceptionEscalationSeconds ?? projectEscalationSeconds"),
                      "the escalation window the card quotes is read off the same document")
        // The main branch is read before the card is delivered, so it never opens on main and then
        // moves to the branch the read names (web's card waits for the same read).
        let read = try XCTUnwrap(refresh.range(of: "startIntegration = integration"))
        let adopted = try XCTUnwrap(refresh.range(of: "adoptStartRequest()"))
        XCTAssertLessThan(read.lowerBound, adopted.lowerBound)
        XCTAssertTrue(refresh.contains("if StartProject.live(openItems: openItems, started: projectStarted) != nil,"),
                      "and only while a start is asked for")
        let draft = code(try section(console, from: "func startDraft(for row: ProjectOpenItemRow) -> StartSettingsDraft {",
                                     to: "\n    func setStartDraft("))
        XCTAssertTrue(draft.contains("return StartSettingsDraft(request.settings, standing: startIntegration)"))
    }

    func testTheChangeCardIsDeliveredForAStartedProjectWhoseServerSaysWhatMoved() throws {
        let console = try source(Self.consolePath)
        let refresh = code(try section(console,
                                       from: "func refreshRulerQuestions(force: Bool = false) async {",
                                       to: "\n    /// Whether this project is waiting to be started"))
        XCTAssertTrue(refresh.contains("if criteriaChangeHeld { reopenConfirmationForANewVersion() deliver(.criteriaChange) }"),
                      "the change card is delivered on its own condition, and let back in for a new "
                          + "version the way the confirmation card is")
        XCTAssertTrue(console.contains("CriteriaChanges.held(acceptanceConfirmation, projectStatus: projectStatus,"),
                      "and that condition is OrbitKit's")
        XCTAssertTrue(console.contains("closedCards.remove(DeliveredDecisionCard(kind: .criteriaChange).id)"),
                      "a newer version of a started project's criteria asks again after a press here")
    }

    /// The bar counts each card by its own standing, and a card left on screen to explain itself —
    /// a request that no longer stands, a set confirmed at another end — is not pointed at.
    func testTheBarCountsTheTwoCardsByTheirOwnStanding() throws {
        let console = try source(Self.consolePath)
        XCTAssertTrue(console.contains("StartProject.isOpen(startStanding(itemID)), question: true)"))
        XCTAssertTrue(console.contains("CriteriaChanges.isOpen(acceptanceConfirmation), question: true)"))
    }

    // MARK: the presses

    func testStartPostsTheBodyOrbitKitBuildsAndLeavesTheRecordToTheRead() throws {
        let console = try source(Self.consolePath)
        let press = code(try section(console, from: "func startProject(itemID: String) async {",
                                     to: "\n    /// Confirm the criteria a started project moved to"))
        XCTAssertTrue(press.contains("startStanding(itemID) == .live"),
                      "a request that no longer stands is not sent")
        XCTAssertTrue(press.contains("api.startProject(projectID: projectID,"),
                      "the press goes to the start door")
        XCTAssertTrue(press.contains("StartProject.body(request: request, draft: draft,"),
                      "with the body OrbitKit builds from the request and the owner's settings")
        XCTAssertTrue(press.contains("close(.startProject(itemID: itemID))"),
                      "and the answered card gives way")
        XCTAssertTrue(press.contains("await refreshRulerQuestions(force: true)"),
                      "and the re-read that draws the receipt runs on both paths")
        XCTAssertFalse(press.contains("appendDecisionLine"),
                       "the press writes no line of its own: the receipt is the read's")
    }

    func testConfirmingTheNewCriteriaLeavesTheChangesToTheRecord() throws {
        let console = try source(Self.consolePath)
        let press = code(try section(console, from: "func confirmCriteriaChange() async {",
                                     to: "\n    // MARK: the project's two owner cards"))
        XCTAssertTrue(press.contains("api.confirmAcceptanceCriteria(projectID: projectID,"),
                      "the same confirmation door, which for a started project only confirms")
        XCTAssertTrue(press.contains("acceptanceConfirmation = next"),
                      "the door's answer becomes the standing — its confirmation carries "
                          + "`changes`, which the receipt reads")
        XCTAssertFalse(press.contains("confirmedChangeSummaries"),
                       "what the version changed is the record's own fact now, not a summary the "
                           + "pressing window kept by the seal it signed")
        XCTAssertTrue(press.contains("close(.criteriaChange)"))
    }

    /// The receipt is the newest record, replacing an older one: the start's receipt gives way to
    /// the confirmation of the criteria that came after it.
    func testTheNewestConfirmationReplacesTheReceiptDrawnBeforeIt() throws {
        let console = try source(Self.consolePath)
        let adopt = code(try section(console, from: "private func adoptAcceptanceReceipt() {",
                                     to: "\n    /// Where one delivered proposal stands"))
        XCTAssertTrue(adopt.contains("confirmed != receipt.confirmation else { return }"),
                      "a record already drawn is kept only while it is the newest")
        XCTAssertTrue(adopt.contains("decisionCards.remove(at: drawn)"))
    }

    // MARK: the cards

    func testTheCardsAreDispatchedAndDrawnFromTheirDerivedStanding() throws {
        let file = try source(Self.cardPath)
        let dispatch = try section(file, from: "struct DeliveredDecisionCardView: View",
                                   to: "private struct CriteriaDecisionCard: View")
        XCTAssertTrue(dispatch.contains("case .startProject(let itemID):"))
        XCTAssertTrue(dispatch.contains("StartProjectCardView(console: console, itemID: itemID)"))
        XCTAssertTrue(dispatch.contains("case .criteriaChange:"))
        XCTAssertTrue(dispatch.contains("CriteriaChangeCardView(console: console)"))

        let start = try section(file, from: "private struct StartProjectCardView: View",
                                to: "private struct CriteriaChangeCardView: View")
        XCTAssertTrue(start.contains("let standing = console.startStanding(itemID)"),
                      "the standing is re-derived from the console's reads on every render")
        let startForm = try section(file, from: "struct StartProjectCard: View",
                                    to: "private struct CriteriaChangeCardView: View")
        // docs/design/start-card-system.md, 1.1 and 1.2: the conversation draws the preview, and
        // every other door — the review it opens, the project page's sheets — the one surface.
        XCTAssertTrue(startForm.contains("if !inReview, let target {") && startForm.contains("preview(target)"))
        XCTAssertTrue(startForm.contains("StartProject.previewSummary(projectTitle, criteria: criteria.count, tasks: plan.count)"))
        XCTAssertTrue(startForm.contains("Text(stale == nil ? StartProject.viewDetailsAndAct : StartProject.viewDetails)"),
                      "a preview whose request no longer stands opens the review only to look")
        XCTAssertTrue(startForm.contains("dimmed: !StartProject.isOpen(standing)"),
                      "the confirmation card's surface, dimmed once its request no longer stands")
        XCTAssertTrue(startForm.contains("Text(StartProject.provenance)"), "one heading, with FROM ORBIT beside it")
        XCTAssertTrue(startForm.contains(".safeAreaInset(edge: .bottom, spacing: 0) { footer }"),
                      "the footer is pinned under the scrolling zones")
        XCTAssertTrue(start.contains(".disabled(starting || standing != .live || !draft.complete)"),
                      "Start is dead unless the request stands and the settings are ones the door "
                          + "takes")
        XCTAssertTrue(start.contains("StartProject.staleExplanation(standing)"),
                      "and a dead Start says why")
        // How it runs (docs/design/start-card-system.md, section 5): one row per setting, as
        // OrbitKit lists them, each opening its editor in place, one at a time.
        XCTAssertTrue(start.contains("ForEach(StartProject.settingRows(draft)) { row in"))
        XCTAssertTrue(start.contains("withAnimation(.easeInOut(duration: 0.15)) { openSetting = open ? nil : row.key }"))
        XCTAssertTrue(start.contains("chooseLine(.projectBranch)") && start.contains("chooseLine(.main)"),
                      "Tasks land on is chosen in its editor")
        XCTAssertTrue(start.contains("choice(RunSettings.lineMain(draft.main), hint: RunSettings.lineMainHint(draft.main),"),
                      "Directly into the main branch on the card")
        // Main branch (board ① ② ⑥ ⑦): only with a branch to name, picked in place, saying where its
        // branch came from while it is the repository's last choice.
        XCTAssertTrue(start.contains("mainBranchEditor(editable: editable)"))
        XCTAssertTrue(start.contains("RunSettings.lastChoiceNote(upstream: upstream, lastMainBranch: lastMainBranch)"))
        XCTAssertTrue(start.contains("RunSettings.branchChoices(branches: branches, remembered: lastMainBranch?.branch,"))
        XCTAssertFalse(start.contains("MainBranchPicker("), "no separate screen for a setting")
        XCTAssertTrue(start.contains("update { $0.upstream = name }"))
        XCTAssertTrue(start.contains("branches: console.startIntegration?.branches,"),
                      "the conversation's card offers the branches the integration read reported")
        XCTAssertTrue(start.contains("lastMainBranch: console.startIntegration?.lastMainBranch,"))
        // Every project is Automatic (docs/mocks/all-projects-automatic ③): How it runs opens with the
        // coordinator's sentence, with no switch over it.
        let coordinatorRow = try section(start, from: "private var coordinatorRow: some View {",
                                         to: "private var comesToYou: some View {")
        XCTAssertTrue(coordinatorRow.contains("Text(draft.automaticSays)"), "the panel opens with the sentence")
        XCTAssertFalse(coordinatorRow.contains("Toggle("), "and has no switch")
        XCTAssertFalse(start.contains("RunSettings.automatic)"), "no Automatic label anywhere on the card")
        XCTAssertTrue(start.contains("escalationSeconds: escalationSeconds, main: draft.main,"),
                      "and so does what still comes to the owner")
        XCTAssertTrue(start.contains("deliveryMode: draft.agentPushes ? .agentPush : .platform,"),
                      "which has no merge into main in it while the agent pushes (§10.5 O-L2)")
        // Delivery (§10.5 O-L1, A-Q21): a row only on a main line where the read offers the choice
        // (`StartProject.settingRows`), and a line moved off main takes the delivery back to Orbit's.
        XCTAssertTrue(start.contains("update { $0.deliveryMode = .platform }")
                      && start.contains("update { $0.deliveryMode = .agentPush }"))
        XCTAssertTrue(start.contains("editorHint(draft.deliveryHint)"), "with what it means")
        XCTAssertTrue(start.contains("update { $0.chooseLine(line) }"))
        XCTAssertTrue(start.contains("editorHint(draft.hasMergeCheck ? draft.mergeCheckHint : RunSettings.mergeCheckNoneSays)"),
                      "the merge check's hint follows the delivery chosen, in its editor (`StartSettingsDraft.mergeCheckHint`)")
        // The merge check's editor holds its budget too (section 5): a client without the field
        // has a regression, and what is typed rides in the press (`StartProject.body`).
        XCTAssertTrue(start.contains("Text(RunSettings.mergeCheckTimeout)")
                      && start.contains("get: { draft.mergeCheckTimeoutSeconds },")
                      && start.contains("set: { value in update { $0.mergeCheckTimeoutSeconds = value } }), format: .number)")
                      && start.contains("Text(RunSettings.mergeCheckTimeoutUnit)")
                      && start.contains("editorHint(RunSettings.mergeCheckTimeoutHint)"),
                      "Times out after … seconds, in the Merge check editor")
        // The Automatic sentence under the rows on every Apple platform (section 5), and the
        // COORDINATOR head over the quote box (section 2, zone B).
        let howItRuns = try section(start, from: "private func howItRunsSection(editable: Bool) -> some View {",
                                    to: "private func update(")
        XCTAssertTrue(howItRuns.contains("coordinatorRow"), "the panel opens with the coordinator's row")
        XCTAssertTrue(howItRuns.contains("Text(StartProject.howItRunsNote(asked: asked))"))
        XCTAssertFalse(howItRuns.contains("#if"), "drawn on iPhone, iPad and Mac alike")
        let quote = try section(start, from: "private var coordinatorQuote: some View {", to: "ClampedText(text: request.why")
        XCTAssertTrue(quote.contains("StartSectionHead(title: StartProject.coordinator)\n        VStack("),
                      "the head first, then the quote box")
        XCTAssertTrue(start.contains("let items = StartProject.comesToYou(line: draft.line,"),
                      "what still comes to the owner is listed under the sentence, off the same draft")
        XCTAssertTrue(start.contains("private var opensCoordinator: Bool { !hasCoordinator }"),
                      "a start says it opens the coordinator the project has not got")
        XCTAssertTrue(start.contains("in: 1...StartProject.maxConcurrentTasks)"),
                      "At most is a stepper bounded where the door bounds it")
        XCTAssertFalse(start.contains("mergeCheckMissing"),
                       "and nothing the owner is warned about (the owner, 2026-10-07)")
        XCTAssertFalse(start.contains("request.warnings"),
                       "the ready check's warnings are the coordinator's, and the card draws none")
        XCTAssertTrue(start.contains("if let levels = plan.levels {"),
                      "the plan is drawn by level, the batch review's rule")
        // docs/mocks/start-card-web-width (approved 2026-10-09): the toggles only while the clamps
        // hide words, and the plan as the task graph while the whole of it fits.
        XCTAssertTrue(start.contains("if whyOpen || whyCut {"), "More only while the coordinator's words are cut")
        XCTAssertTrue(start.contains("if criteriaOpen || !cutCriteria.isEmpty {"),
                      "Read all only while a criterion is cut")
        XCTAssertTrue(start.contains("let outcome = StartProject.planOutcome(graph, planWidth: Double(planWidth), layout: reviewLayout)"),
                      "the plan is drawn by OrbitKit's rule")
        XCTAssertTrue(start.contains("planArea(drawing, height: CGFloat(StartProject.planPreviewHeight), interactive: false)"),
                      "a plan that does not fit one column is a fixed-height preview, not pannable inside")
        XCTAssertTrue(start.contains("Text(StartProject.openWholeGraph)"), "which says a press opens the whole graph")
        XCTAssertTrue(start.contains("ProjectGraphFullScreen(graph: graph, expanded: $graphExpanded, onOpenTask: openTask)"),
                      "and a plan listed by level opens the project page's task graph full screen")
        XCTAssertTrue(start.contains("graph: console.projectGraph,"),
                      "the conversation's card is given the graph its plan is read off")
        XCTAssertTrue(start.contains("Text(StartProject.barCaption(opensCoordinator: opensCoordinator, startsNow: plan.startsNow,"),
                      "and the line under Start says what pressing it does")
        XCTAssertTrue(start.contains("escalationSeconds: console.projectEscalationSeconds,"),
                      "the conversation's card says the project's own escalation window")
        XCTAssertTrue(start.contains("console.startPlanChangeReply(criteriaDigest: request.criteriaDigest, question: .start)"),
                      "Chat about this talks about the criteria the coordinator asked to start on")
        XCTAssertTrue(start.contains("Text(Approvals.chatAction).frame(maxWidth: compact ? .infinity : nil)"),
                      "in the word the other composer handoffs share, as wide as Start on a phone")
        let buttons = ["if let onChatAbout { chatButton(onChatAbout) }", "startButton"]
            .map { start.range(of: "\($0)\n")?.lowerBound }
        XCTAssertFalse(buttons.contains(nil))
        XCTAssertLessThan(buttons[0]!, buttons[1]!, "Chat about this left, Start the project rightmost (section 6)")
        XCTAssertTrue(start.contains(".keyboardShortcut(.defaultAction)"), "Return starts it while the review is open")
        XCTAssertTrue(start.contains("console.openCreatedTasks()"),
                      "View tasks opens the list the plan's tasks are in")

        let change = try section(file, from: "private struct CriteriaChangeCardView: View",
                                 to: "private struct StartSectionHead: View")
        XCTAssertTrue(change.contains("CriteriaChanges.rows(changes)"),
                      "the rows are the server's changes, as OrbitKit lays them out")
        XCTAssertTrue(change.contains("ApprovalReviewLayout(title: CriteriaChanges.title"))
        XCTAssertTrue(change.contains("dimmed: !CriteriaChanges.isOpen(standing)"))
        XCTAssertTrue(change.contains(".disabled(confirming || !CriteriaChanges.answerable(standing))"))
        XCTAssertTrue(change.contains("console.startPlanChangeReply(standing, question: .criteriaChange)"))
        XCTAssertFalse((start + change).contains("\"Chat"),
                       "a card that spells the shared word itself has stopped sharing it")
    }

    /// iPadOS (docs/design/start-card-system.md, sections 3, 4 and 8): the review's layout is its own
    /// measured width's — never the device's or the orientation's — and the wide one puts zone A
    /// across, C left in the 680 pt column, B right, each scrolling; a plan that does not fit that
    /// column pans there. The sheet is sized over its window so landscape reaches wide.
    func testTheReviewIsLaidOutByItsMeasuredWidthAndItsIPadSheetIsSizedToReachWide() throws {
        let file = try source(Self.cardPath)
        let card = code(try section(file, from: "struct StartProjectCard: View",
                                    to: "private struct ClampedText: View"))
        XCTAssertTrue(card.contains("private var reviewLayout: StartReviewLayout { StartProject.reviewLayout(width: Double(surfaceWidth)) }"),
                      "the layout is OrbitKit's, for the surface's width")
        XCTAssertTrue(card.contains("Color.clear.onChange(of: geo.size.width, initial: true) { _, width in surfaceWidth = width }"),
                      "and that width is the review surface's own, measured")
        XCTAssertFalse(card.contains("horizontalSizeClass") || card.contains("userInterfaceIdiom")
                       || card.contains("orientation"), "not the device's class or how it is held")
        XCTAssertTrue(card.contains("if reviewLayout == .wide { HStack(alignment: .top, spacing: 0) { planColumn "
                                    + ".frame(width: CGFloat(StartProject.reviewPlanColumn))"),
                      "wide: the plan column on the left, 680 wide")
        XCTAssertTrue(card.contains("Divider() ScrollView { VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) { decision failure }"),
                      "then a divider and the decision, scrolling on its own")
        XCTAssertTrue(card.contains("if reviewLayout == .wide { Divider() }"), "zone A across the top over a divider")
        XCTAssertTrue(card.contains("decision planSection failure"), "one column keeps B then C")
        XCTAssertTrue(card.contains("case .pannable(let drawing): StartPannablePlan(drawing: drawing,"),
                      "a plan that does not fit the wide column pans there")
        let pannable = code(try section(file, from: "private struct StartPannablePlan: View",
                                        to: "private struct ClampedText: View"))
        XCTAssertTrue(pannable.contains("let scale = clamp((zoom ?? CGFloat(drawing.scale)) * pinch)"),
                      "it opens at the drawing's own scale, 0.75")
        XCTAssertTrue(pannable.contains(".defaultScrollAnchor(opening(in: geo.size, width: width, height: height + Self.chipRoom))"),
                      "at the drawing's origin, the frontier near the top")
        XCTAssertTrue(pannable.contains(".frame(minWidth: geo.size.width, minHeight: geo.size.height, alignment: .top)"),
                      "a plan shorter than the column opens at its top, not centred in it")
        XCTAssertTrue(pannable.contains("Text(StartProject.pannableChip(summary, zoom: Double(scale)))"))
        XCTAssertTrue(pannable.contains("private func clamp(_ value: CGFloat) -> CGFloat { min(1, max(Self.minZoom, value)) }"),
                      "never above natural size")

        let review = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalReview.swift")
        XCTAssertTrue(review.contains(".startReviewSheetSizing(isStartReview)"), "the conversation's review sheet")
        XCTAssertTrue(review.contains("if case .delivered(let card) = target, case .startProject = card.kind { return true }"))
        XCTAssertTrue(review.contains("let size = StartProject.reviewSheetSize(windowWidth: Double(room.size.width),"),
                      "sized by OrbitKit's rule over the window")
        XCTAssertTrue(review.contains(".presentationSizing(.fitted)"))
        // macOS: fitted, so the sheet opens at its ideal size and stays resizable; that ideal is
        // read once, at the first layout, so the parent window is read as the sheet is built.
        let mac = try section(review, from: "private struct StartReviewSheetSizingMac: ViewModifier {", to: "#endif")
        XCTAssertTrue(mac.contains(".presentationSizing(.fitted)"), "the macOS sheet's opening size and resizing")
        XCTAssertTrue(mac.contains("@State private var parent: CGSize = (NSApp.keyWindow ?? NSApp.mainWindow"),
                      "the parent window read before the sheet's first layout")
        XCTAssertTrue(mac.contains(".background(SheetHeightLimit(height: parent == .zero ? 0 : height))"),
                      "no taller than its window allows once the loading bar is gone")
        for path in ["src/macos/OrbitApp/Sources/OrbitApp/Views/SessionProjectPage.swift",
                     "src/macos/OrbitApp/Sources/OrbitApp/Views/ProjectsView.swift"] {
            XCTAssertTrue(try source(path).contains(".task { await store.loadStartCard() }\n        .startReviewSheetSizing()"),
                          "\(path): the project page's start sheets too")
        }
        // One header (section 6): on a desktop sheet the card's header holds the Close (Esc closes
        // it) and hides the window toolbar; the project page's sheets keep their own bar only
        // until the card is drawn, so a drawn card has no second Close.
        let surface = try section(try source(Self.cardPath), from: "struct StartProjectCard: View",
                                  to: "private struct CriteriaChangeCardView: View")
        XCTAssertTrue(surface.contains(".toolbar(inReview ? .hidden : .automatic, for: .windowToolbar)"))
        XCTAssertTrue(surface.contains(".keyboardShortcut(.cancelAction)"))
        let owner = try section(try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ProjectsView.swift"),
                                from: "struct OwnerStartProjectSheet: View {", to: "private var cardDrawn: Bool {")
        XCTAssertTrue(owner.contains(".toolbar { if !cardDrawn { ApprovalReviewCloseButton { dismiss() } } }"))
        let requested = try section(try source("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionProjectPage.swift"),
                                    from: "private struct RequestedStartProjectSheet: View {", to: "private var shownRow:")
        XCTAssertTrue(requested.contains(".toolbar { if shownRow == nil { ApprovalReviewCloseButton { dismiss() } } }"))
    }

    /// The settings line is one view, drawn on the receipt of a start and on the Project started
    /// card, from the record's own settings.
    func testTheSettingsLineIsDrawnOnTheReceiptAndOnTheProjectStartedCard() throws {
        let started = try source(Self.startedPath)
        XCTAssertTrue(started.contains("RunSettingsSummaryText(settings: settings, differs: card.differsFromRequest)"),
                      "the Project started card no longer carries the settings the start recorded")
        let file = try source(Self.cardPath)
        let summary = try section(file, from: "struct RunSettingsSummaryText: View",
                                  to: "\n// MARK: -")
        XCTAssertTrue(summary.contains("RunSettings.parts(settings, differs: differs)"))
        XCTAssertTrue(summary.contains("part.differs ? Text(part.text).bold() : Text(part.text)"),
                      "what the owner changed from the suggestion is marked where it stands")
        XCTAssertTrue(summary.contains(".accessibilityLabel(RunSettings.spokenLine(settings, differs: differs))"),
                      "and said aloud, since bold is not")
        XCTAssertTrue(try source(Self.tasksPath).contains(".onChange(of: console.createdTasksOpenTick)"),
                      "the list View tasks names opens when it is asked to")
    }

    /// The create-project card says, under the criteria, that approving it is not confirming them.
    func testTheCreateProjectCardNotesWhenTheCriteriaAreConfirmed() throws {
        let file = try source(Self.cardPath)
        let block = try section(file, from: "private func criteriaBlock(_ create: CreateApprovalPreview)",
                                to: "var body: some View {")
        XCTAssertTrue(block.contains("if create.isProject {"))
        XCTAssertTrue(block.contains("Text(Approvals.createCriteriaConfirmedAtStart)"))
    }
}
