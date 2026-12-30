import Foundation
import XCTest
@testable import OrbitKit

/// The native task page is the web panel's blocks in the web panel's order, drawn the way the owner
/// approved on 2026-09-26 (docs/mocks/ios-task-detail.html) and reordered around the agent's work on
/// 2026-11-13 (docs/mocks/task-detail-agent-first, boards 04–05): grouped cards, at most two presses
/// under the title with `Mark done` in the menu, and a comment box that stays on screen. These read the
/// SwiftUI source (and the web source it follows) — the source is not compiled here; `client.yml`
/// is what compiles it.
///
/// If the web panel reorders or adds a block, `testTheWebPanelStillDrawsTheBlocksInThisOrder` goes
/// red first: decide whether the phone follows, then move both halves together.
final class TaskDetailWiringTests: XCTestCase {

    private enum TaskDetailWiringMissing: Error { case file(String) }

    private static let tasksView = "src/macos/OrbitApp/Sources/OrbitApp/Views/TasksView.swift"
    private static let parts = "src/macos/OrbitApp/Sources/OrbitApp/Views/TaskDetailParts.swift"
    private static let webPanel = "src/web/src/components/TaskDetailPanel.tsx"

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw TaskDetailWiringMissing.file(relative)
    }

    private func section(_ source: String, from: String, to: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw TaskDetailWiringMissing.file("\(from) … \(to)")
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    /// Where each marker first appears in `text`, failing on any that does not.
    private func positions(_ markers: [String], in text: String, line: UInt = #line) throws -> [Int] {
        try markers.map { marker in
            guard let range = text.range(of: marker) else {
                XCTFail("missing: \(marker)", line: line)
                throw TaskDetailWiringMissing.file(marker)
            }
            return text.distance(from: text.startIndex, to: range.lowerBound)
        }
    }

    // MARK: the order

    private static let pageOrder = [
        "header(task)", "banners(task)", "actions(task)", "verifierSection(task)", "nowSection(task, run)",
        "evidenceSection(task, latest)", "landingSection(landing, task: task)", "acceptanceSection(task)", "briefSection(task)",
        "planSection(task)", "runsWithSection(task)", "inputsSection(task,", "attributionSection(task)",
        "followedBySection(task)", "activitySection(task)",
    ]

    func testThePageDrawsTheWebPanelsBlocksInItsOrder() throws {
        let view = try source(Self.tasksView)
        let page = try section(view, from: "private func page(_ task: TaskItem) -> some View {",
                               to: "private func header(_ task: TaskItem)")
        let order = try positions(Self.pageOrder, in: page)
        XCTAssertEqual(order, order.sorted(), "head, presses, [check], Now … Activity — the web's order")
        XCTAssertTrue(page.contains("List {"), "one list of grouped cards, the project page's surface")
        XCTAssertTrue(page.contains(".taskPageListStyle()"))
        XCTAssertTrue(page.contains(".safeAreaInset(edge: .bottom) { composer(task) }"),
                      "the comment box stays on screen instead of waiting at the bottom of the page")
        XCTAssertTrue(page.contains(".refreshable { await reload() }"))
        let style = try section(view, from: "@ViewBuilder func taskPageListStyle() -> some View {", to: "#else")
        XCTAssertTrue(style.contains(".listStyle(.insetGrouped)") && style.contains(".headerProminence(.increased)"))
    }

    func testTheWebPanelStillDrawsTheBlocksInThisOrder() throws {
        let web = try source(Self.webPanel)
        let body = try section(web, from: "<div className=\"tdp-body\">", to: "<div className=\"tdp-compose\">")
        // 2026-11-12, docs/mocks/task-detail-agent-first: the web panel leads with the run — Now and
        // the evidence, then the contract, the plan, the envelope folded to one line, one timeline.
        // The phone has not followed yet. Now, the brief (inside Done means) and Runs with are drawn from
        // the pieces the task run sidebar's compact arrangement shares (docs/task-run-sidebar-design.md).
        let order = try positions([
            "showVerifierCard &&", "{blockedCheck ?? nowSection}", "{latestEvidence && (", ">{t('projects.taskDoneMeans')}<", "{doneMeansDetail}",
            ">{t('projects.taskInPlan')}<", "{runsWithSection}", "<TaskInputs ", "<TaskAttributionNotice ", "<TaskFollowedBy ",
            ">{t('projects.taskActivity')}<",
        ], in: body)
        XCTAssertEqual(order, order.sorted(), "the web panel's blocks moved — decide whether the phone follows")
        // The ⋯ menu is built once (`moreMenu`) and placed in both the panel's head and the sidebar's.
        let head = try section(web, from: "<div className=\"tdp-head-actions\">", to: "{moreMenu}")
        XCTAssertFalse(head.contains("Mark done") || head.contains("MarkDone"), "the browser offers no Mark done beside its presses either")
    }

    // MARK: the head

    func testTheBarShowsTheTitleOnlyOnceItHasScrolledAway() throws {
        let view = try source(Self.tasksView)
        let content = try section(view, from: "private struct TaskDetailContent: View {", to: "private var detailPollKey")
        XCTAssertTrue(content.contains("#if os(iOS)\n        // The session and project pages' bar"))
        XCTAssertTrue(content.contains(".navigationTitle(\"\")"))
        XCTAssertTrue(content.contains("ToolbarItem(placement: .principal) { TaskNavTitle(task: task) }"))
        XCTAssertTrue(content.contains("if !headerOnScreen, let task = tasks.detail, task.id == taskID {"))
        let page = try section(view, from: "private func page(_ task: TaskItem) -> some View {",
                               to: "private func header(_ task: TaskItem)")
        XCTAssertTrue(page.contains(".onAppear { headerOnScreen = true }"))
        XCTAssertTrue(page.contains(".onDisappear { headerOnScreen = false }"))
    }

    func testAtMostTwoPressesAndMarkDoneLivesInTheMenu() throws {
        let view = try source(Self.tasksView)
        let presses = try section(view, from: "private func actions(_ task: TaskItem) -> some View {",
                                  to: "private func runDisabledHint")
        XCTAssertFalse(presses.contains("ownerRequestMarkDone"), "a second `done` beside Confirm done read as the same press")
        XCTAssertTrue(presses.contains("if row.stacked {"), "the long pointer stacks rather than wraps")
        XCTAssertTrue(presses.contains("HStack(spacing: 10) {"))
        // Three leading presses — the pointer to the card, Under review (contract §5 N3) and Confirm
        // done; Reopen task is in ⋯ since board 05.
        XCTAssertEqual(presses.components(separatedBy: ".frame(maxWidth: .infinity)").count - 1, 6,
                       "every label fills its half: three leading presses and three trailing ones")
        XCTAssertEqual(presses.components(separatedBy: ".lineLimit(1)").count - 1, 6, "and none of them wraps")
        XCTAssertFalse(presses.contains("l10n.taskReopen.actionLabel"), "Reopen is in ⋯")
        XCTAssertTrue(presses.contains("l10n.taskDetail.runNow"), "the detail's first run says what the browser's does")

        let menu = try section(view, from: "private func taskActionsMenu(_ task: TaskItem, icon: String) -> some View {",
                               to: ".accessibilityLabel(l10n.t(OrbitL10n.Projects.taskActions))")
        let order = try positions(["OrbitMenuAction(l10n.taskReopen.actionLabel,", "OrbitMenuAction(l10n.taskDetail.runAgain,",
                                   "OrbitMenuAction(l10n.taskDetail.followTask,", "OrbitMenuAction(l10n.taskDetail.addPrerequisite,",
                                   "OrbitMenuAction(l10n.t(OrbitL10n.Settings.shareCopyAsMarkdown),",
                                   "OrbitMenuAction(l10n.t(OrbitL10n.Sessions.ownerRequestMarkDone)",
                                   "OrbitMenuAction(l10n.t(OrbitL10n.Projects.taskDeleteAction)"], in: menu)
        XCTAssertEqual(order, order.sorted(),
                       "Reopen / Run again / Follow / Add prerequisite … Copy as Markdown / Mark done / Delete task")
        XCTAssertTrue(view.contains(".orbitConfirmation(l10n.taskReopen.modalTitle, isPresented: $confirmingReopen) {"),
                      "Reopen is still asked, in the browser's words")
        XCTAssertTrue(menu.contains("Task { await tasks.setStatus(task.id, .done) }"))
    }

    /// The line under the presses says why a Run cannot be taken, or — on one it can take — that it
    /// is the task's only start (`TaskDetailLogic.runNowHint`), the web's hover in words a phone shows.
    func testTheLineUnderTheRunSaysWhyItCannotStartOrThatNothingElseWill() throws {
        let view = try source(Self.tasksView)
        let presses = try section(view, from: "private func actions(_ task: TaskItem) -> some View {",
                                  to: "private func isOpenRun")
        XCTAssertTrue(presses.contains(
            "let hint = canStart(task) ? TaskDetailLogic.runNowHint(task, l10n: l10n) : runDisabledHint(task) {"))
        XCTAssertTrue(presses.contains("Text(hint).font(.orbitLabel).foregroundStyle(.secondary)"))
    }

    // MARK: the blocks

    func testEveryHeadingIsTheBrowsersWord() throws {
        let view = try source(Self.tasksView)
        for heading in ["nowHeading", "doneMeansHeading", "briefHeading", "planHeading", "runsWithHeading",
                        "activityHeading", "inputsHeading", "attributionHeading", "followedByHeading"] {
            XCTAssertTrue(view.contains("sectionHeader(l10n.taskDetail.\(heading)"), "\(heading) is not drawn")
        }
        XCTAssertTrue(view.contains(
            "sectionHeader(task.status == .done ? l10n.taskDetail.deliveredHeading : l10n.taskDetail.evidenceHeading)"))
    }

    func testRunsWithIsOneLineAndItsSheetHoldsTheFormRows() throws {
        let view = try source(Self.tasksView)
        let line = try section(view, from: "private func runsWithSection(_ task: TaskItem) -> some View {",
                               to: "private func envelopeLine(")
        XCTAssertTrue(line.contains("Button { editingEnvelope = true } label: {"), "the line opens the sheet")
        XCTAssertTrue(view.contains(".sheet(isPresented: $editingEnvelope) { envelopeSheet }"))
        let details = try section(view, from: "private var envelopeSheet: some View {",
                                  to: "private func detailRow(")
        // The fields are one row array (`TaskEnvelopeListLogic`), drawn by one ForEach; their order
        // and the Suggested row's gating live there, and `envelopeRow` draws each case.
        XCTAssertTrue(details.contains("ForEach(TaskEnvelopeListLogic.rows(smartSelection: smartSelection))"),
                      "the fields are one row array")
        let fieldRows = try section(view, from: "private func envelopeRow(",
                                    to: "private var envelopeSheet: some View {")
        let order = try positions(["assigneePicker(task)", "suggestedPicker(task)", "enginePicker(task)",
                                   "providerPicker(task)", "modelPicker(task)", "listPicker(task)",
                                   "l10n.taskDetail.startAtLabel"],
                                  in: fieldRows)
        XCTAssertEqual(order, order.sorted(), "the browser's field order")
        XCTAssertNotNil(details.range(of: "inputsSection(task, inSheet: true, addFile: { importingInputInSheet = true })"),
                        "the inputs are listed under the fields")
        XCTAssertTrue(fieldRows.contains("editingSchedule = true"), "Start at opens its sheet")
        XCTAssertTrue(details.contains(".sheet(isPresented: $editingSchedule) {"), "raised from the sheet it is opened in")
        XCTAssertTrue(details.contains("if TaskListLogic.isBusy(task) { Text(l10n.taskDetail.changesApplyToNextRun) }"))
        XCTAssertFalse(fieldRows.contains("inputsSection(task,"), "the inputs are not one of the field rows")
        // Who filed the task and from where is the first entry of the timeline.
        let filed = try section(view, from: "private func filedRow(", to: "private func runEntry(")
        XCTAssertTrue(filed.contains("TaskDetailLogic.creatorName(task, agents: model.agents?.items ?? [])"))
        XCTAssertTrue(filed.contains("openRoute(.session(source.id))"))
        let pickers = try section(view, from: "private func assigneePicker(_ task: TaskItem)",
                                  to: "// MARK: dependencies")
        XCTAssertEqual(pickers.components(separatedBy: ".pickerStyle(.menu)").count - 1, 5,
                       "Assignee, Engine, Provider, Model and List are the platform's menu pickers")
    }

    // MARK: smart model selection (docs/model-routing-design.md §9)

    func testSuggestedReadsTheServersTiersAndWritesThroughTheModel() throws {
        let view = try source(Self.tasksView)
        let picker = try section(view, from: "private func suggestedPicker(_ task: TaskItem) -> some View {",
                                 to: "private func assigneeAgent(")
        XCTAssertTrue(picker.contains("LabeledContent(l10n.taskDetail.suggestedLabel)"))
        XCTAssertTrue(picker.contains("TaskDetailLogic.modelHintPicks(task.modelHintOptions, l10n: l10n)"),
                      "each tier as the server resolved it — no tier table on this side")
        // One OrbitMenuAction per tier with subtitle detail and selected checkmark.
        XCTAssertTrue(picker.contains("OrbitMenu("))
        XCTAssertTrue(picker.contains("TaskDetailLogic.menuTitle(pick.label)"))
        XCTAssertTrue(picker.contains("subtitle: pick.detail"))
        XCTAssertTrue(picker.contains("await tasks.setModelHint(task.id, pick.value)"))
        XCTAssertTrue(picker.contains("guard pick.value != task.modelHint else { return }"),
                      "re-picking the tier writes nothing")
        let details = try section(view, from: "private var envelopeSheet: some View {",
                                  to: "private func detailRow(")
        XCTAssertTrue(details.contains("TaskDetailLogic.modelHintNote(task, l10n: l10n)"), "the coordinator's reason under the card")
        let model = try section(view, from: "private func modelPicker(_ task: TaskItem) -> some View {",
                                to: "private func listPicker(")
        XCTAssertFalse(model.contains("modelRouting"), "no per-Agent flag: the account's switch alone decides")
        XCTAssertTrue(model.contains("l10n.taskDetail.smartSelectionPlaceholder"))
        XCTAssertTrue(model.contains("pin.runsWithModel"))
        XCTAssertTrue(model.contains("OrbitL10n.Projects.taskProviderDefault"))
    }

    func testARoutedRunSaysWhatItRanOnAndOpensItsWhy() throws {
        let view = try source(Self.tasksView)
        let runs = try section(view, from: "private func runEntry(_ session: SessionRef, _ task: TaskItem) -> some View {",
                               to: "private func runTime(")
        // `openRoute` keeps this press's routing where there is no page over the task and closes
        // the wide shells' sheet first where there is (owner decision 2026-11-12).
        XCTAssertTrue(runs.contains("Button { openRoute(.session(session.id)) } label: { runRow(session, task) }"),
                      "the row is still the way into the run")
        XCTAssertTrue(runs.contains("if let route = TaskDetailLogic.runRoute(session, smartSelection: smartSelection) {"))
        XCTAssertTrue(runs.contains("routeWhy = TaskRouteWhy(id: session.id, title: l10n.taskDetail.why(pick),"))
        XCTAssertTrue(runs.contains("footer: TaskDetailLogic.routeWhyFooter(route, l10n: l10n))"))
        XCTAssertTrue(runs.contains("TaskDetailLogic.runModelLine(session, smartSelection: smartSelection, modelLabel: name, l10n: l10n)"))
        XCTAssertTrue(runs.contains("if let route, route.applied {"), "the tier tag, on a run on the pick")
        XCTAssertTrue(runs.contains("l10n.taskDetail.wouldHavePicked("), "the purple line, on a shadow run")
        XCTAssertTrue(runs.contains("options: task.modelHintOptions,"), "a model named by the picker's tiers first")
        XCTAssertTrue(view.contains(".sheet(item: $routeWhy) {"))
        let parts = try source(Self.parts)
        let why = try section(parts, from: "struct TaskRouteWhySheet: View {", to: "#if os(iOS)")
        XCTAssertTrue(why.contains("ForEach(Array(why.reasons.enumerated())"), "the reasons as the router wrote them")
        XCTAssertTrue(why.contains("Text(why.footer)"))
        XCTAssertTrue(why.contains(".navigationTitle(why.title)"))
        XCTAssertTrue(why.contains("Text(why.title).font(.headline)"), "a Mac sheet draws no navigation title")
    }

    func testTheAgentFormHasNoSwitchAndTheComposerItsMark() throws {
        let agents = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        let form = try section(agents, from: "struct AgentFormContent: View {", to: "private func prefill()")
        XCTAssertFalse(form.contains("Section(\"Task runs\")"), "the account's switch alone decides")
        XCTAssertFalse(form.contains("modelRouting"))
        let save = try section(agents, from: "private func prefill()", to: "Task { await agents.save(agent.id, req) }")
        XCTAssertFalse(save.contains("modelRouting"), "the form never sends the old per-Agent switch")

        let composer = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        let menu = try section(composer, from: "private var modelMenu: some View {", to: "private var modelDisplayName")
        XCTAssertTrue(menu.contains("ComposerLogic.smartRoute(taskID: console.taskID, route: console.worktree.detail?.route,"))
        let macMenu = try section(menu, from: "#if os(macOS)", to: "#else")
        let macOrder = try positions(["if let route = smartRoute {", "route.reasons.first",
                                      "OrbitL10n.Sessions.pickerSmartNote", "OrbitL10n.Sessions.pickerSmartTier",
                                      "for m in modelMenuItems", "OrbitMenuAction(l10n.t(OrbitL10n.Sessions.pickerOpenTask)"],
                                     in: macMenu)
        XCTAssertEqual(macOrder, macOrder.sorted(), "macOS: why first, the models, then Open task last")
        let iosMenu = try section(menu, from: "#else", to: "#endif")
        let order = try positions(["if let route = smartRoute {", "OrbitL10n.Sessions.pickerSmartTier",
                                   "route.reasons.first", "OrbitL10n.Sessions.pickerSmartNote",
                                   "ForEach(modelMenuItems)", "Button(l10n.t(OrbitL10n.Sessions.pickerOpenTask)) {"],
                                  in: iosMenu)
        XCTAssertEqual(order, order.sorted(), "why first, the models, then Open task last — the web menu's order")
        XCTAssertTrue(iosMenu.contains("ComposerWords.sentences(l10n.t(OrbitL10n.Sessions.pickerSmartNote))"),
                      "an iOS menu item stops at three lines")
        // On the phone the task opens over the conversation, so back returns to the run; on a
        // wide shell it opens over the conversation as a sheet (owner decision 2026-11-12).
        XCTAssertTrue(menu.contains("app.openFromConversation(.task(taskID), overConsole: opensPagesOverConsole,"))
        XCTAssertTrue(menu.contains("overPage: opensTasksOverPage)"))
        XCTAssertTrue(menu.contains(".accessibilityLabel(chipAccessibilityLabel)"))
        XCTAssertTrue(menu.contains("OrbitL10n.Sessions.pickerPickedBySmart"))
        // The words are the task page's own.
        let en = OrbitL10n(.en)
        XCTAssertEqual(en.t(OrbitL10n.Sessions.pickerSmartTier, ["level": "complex"]),
                       TaskDetailCopy.pickedBySmartSelection(tier: "complex"))
        XCTAssertEqual(en.t(OrbitL10n.Sessions.pickerSmartNote), TaskDetailCopy.modelChangeAppliesToThisRun)
        XCTAssertEqual(en.t(OrbitL10n.Sessions.pickerOpenTask), TaskDetailCopy.openTask)
        XCTAssertEqual(en.t(OrbitL10n.Sessions.pickerPickedBySmart), TaskDetailCopy.chipPickedBySmartSelection)
        let chip = try section(composer, from: "private var modelChipLabel: some View {", to: "private var chipEffortLabel")
        XCTAssertTrue(chip.contains("let smart = smartRoute != nil"))
        let phone = try section(chip, from: "#if os(iOS)", to: "#else")
        let row = try section(chip, from: "private func chipRow(smart: Bool, effort: Bool)", to: "#endif")
        XCTAssertTrue(row.contains("Text(\"✦\")"))
        XCTAssertTrue(phone.contains("Color.accentColor.opacity(0.12)"), "the light blue ground, on the label")
        XCTAssertTrue(chip.contains("Text(smart ? \"✦ \" : \"\")"), "the Mac's title carries the ✦")
        // On the Mac the light blue ground of a routed model is painted on the control.
        XCTAssertTrue(macMenu.contains("Color.accentColor.opacity(toolbarFocus == .model ? 0.18 : 0.12)"))
    }

    /// The account's switch (preferences.modelRouting, on by default) hides all of it while off — web
    /// parity with TaskDetailPanel.tsx, WorkspaceView.tsx and RunnerDetailPage.tsx.
    func testTheAccountSwitchGatesEverySmartSelectionEntry() throws {
        let view = try source(Self.tasksView)
        XCTAssertTrue(view.contains("private var smartSelection: Bool { model.user?.preferences?.smartModelSelection ?? false }"))
        let details = try section(view, from: "private var envelopeSheet: some View {",
                                  to: "private func detailRow(")
        XCTAssertTrue(details.contains("TaskEnvelopeListLogic.rows(smartSelection: smartSelection)"),
                      "no Suggested row: the switch is the row array's input")
        XCTAssertFalse(TaskEnvelopeListLogic.rows(smartSelection: false).contains(.suggested),
                       "with smart selection off the Suggested row is not in the array")
        XCTAssertTrue(TaskEnvelopeListLogic.rows(smartSelection: true).contains(.suggested),
                      "and it is when the switch is on")
        XCTAssertTrue(details.contains("if smartSelection, let note = TaskDetailLogic.modelHintNote(task, l10n: l10n) {"),
                      "no coordinator's reason")
        let model = try section(view, from: "private func modelPicker(_ task: TaskItem) -> some View {",
                                to: "private func listPicker(")
        XCTAssertTrue(model.contains("let unpinned = smartSelection\n"),
                      "no ✦ Smart selection placeholder, and no per-Agent flag behind it")
        let runs = try section(view, from: "private func runEntry(_ session: SessionRef, _ task: TaskItem) -> some View {",
                               to: "private func runTime(")
        XCTAssertFalse(runs.contains("TaskDetailLogic.runRoute(session)"), "every route read goes through the switch")
        XCTAssertEqual(runs.components(separatedBy: "TaskDetailLogic.runRoute(session, smartSelection: smartSelection)").count - 1, 2,
                       "the ⓘ Why and the row's tier tag / purple line")

        let composer = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        let route = try section(composer, from: "private var smartRoute: TaskRunRoute? {", to: "private var modelDisplayName")
        XCTAssertTrue(route.contains("smartSelection: app.user?.preferences?.smartModelSelection ?? false)"),
                      "no ✦ chip and no menu header")
    }

    func testTheNewBlocksReadAndWriteThroughTheModel() throws {
        let view = try source(Self.tasksView)
        let load = try section(view, from: ".task(id: taskID) {\n            await loadDetail()",
                               to: ".task(id: detailPollKey)")
        for read in ["tasks.loadAttribution(taskID)", "tasks.loadEvidence(taskID)", "tasks.loadDependencyGraph(taskID)",
                     "model.watches?.load()"] {
            XCTAssertTrue(load.contains(read), "the page opens without \(read)")
        }
        XCTAssertTrue(view.contains("await tasks.setRunAt(task.id, date)"))
        XCTAssertTrue(view.contains("await tasks.setRunAt(task.id, nil)"))
        XCTAssertTrue(view.contains("await tasks.saveAcceptance(task.id, request)"))
        XCTAssertTrue(view.contains("await tasks.addInput(taskID, filename:"))
        XCTAssertTrue(view.contains("await tasks.removeInput(taskID, inputID: input.id)"))
        XCTAssertTrue(view.contains("TaskFollowSheet(task: task, store: store)"))
        XCTAssertTrue(view.contains("TaskDetailLogic.followers(of: task.id, in: store?.watches ?? [])"))
        XCTAssertTrue(view.contains("TaskDetailLogic.attributionRows(view, l10n: l10n)"))
        XCTAssertTrue(view.contains("TaskDetailLogic.dependencyGraph(for: task, loaded: tasks.dependencyGraph)"))
        XCTAssertTrue(view.contains("TaskDependencyGraphView(graph: graph)"))
        // Removing an input or a prerequisite is asked first, in the browser's words.
        XCTAssertTrue(view.contains("orbitConfirmation({ _ in l10n.taskDetail.removeInputTitle }"))
        XCTAssertTrue(view.contains("orbitConfirmation({ _ in l10n.taskDetail.removePrerequisiteTitle }"))
    }

    /// Board 04–05: the blocks led by the run read the server's own facts, and the comment box writes
    /// to the run through the mention delivery.
    func testTheRunLedBlocksReadTheTasksOwnFacts() throws {
        let view = try source(Self.tasksView)
        let now = try section(view, from: "private func nowSection(", to: "private func nowSubline(")
        for read in ["TaskDetailLogic.progress(task)", "TaskDetailLogic.progressStep(progress, l10n: l10n)",
                     "TaskDetailLogic.progressFraction(progress)", "openRoute(.session(run.id))"] {
            XCTAssertTrue(now.contains(read), "Now does not read \(read)")
        }
        let evidence = try section(view, from: "private func evidenceSection(", to: "// MARK: verification task")
        for read in ["TaskDetailLogic.evidenceOutcome(row, l10n: l10n)", "TaskDetailLogic.evidenceDecidedLine(row,",
                     "TaskEvidenceBody(row: row) { showingEvidence = true }"] {
            XCTAssertTrue(evidence.contains(read), "Delivered does not read \(read)")
        }
        let body = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/TaskEvidenceViews.swift")
        for read in ["TaskDetailLogic.evidenceSummary(row)", "TaskDetailLogic.evidenceCounts(row, l10n: l10n)",
                     "TaskDetailLogic.evidenceCheckText(row, at: index, l10n: l10n)", "l10n.taskDetail.notProven",
                     "EvidenceFilesPage(console: console, target: target)"] {
            XCTAssertTrue(body.contains(read), "the evidence card does not read \(read)")
        }
        XCTAssertTrue(view.contains(".sheet(isPresented: $showingEvidence)"), "presented by the page: a sheet on a List row goes when the row scrolls out")
        XCTAssertTrue(view.contains("TaskStatusPill(pill: TaskDetailLogic.headPill(task, l10n: l10n))"), "one status, with its time")
        XCTAssertFalse(view.contains("costUsd"), "the task page shows no money, as the web's panel")
        XCTAssertTrue(view.contains("TaskDetailLogic.planSentence(task, l10n: l10n)"))
        XCTAssertTrue(view.contains("TaskDetailLogic.attributionNeedsCard($0, projectId: task.projectId)"),
                      "the attribution row is in the page's array only when the card is needed")
        XCTAssertTrue(view.contains("TaskDetailLogic.activity(task, evidence: tasks.evidence)"))
        let composer = try section(view, from: "private func composer(_ task: TaskItem) -> some View {",
                                   to: "private func mentionedAgentIDs(")
        XCTAssertTrue(composer.contains("let recipient = TaskDetailLogic.runRecipient(task)"))
        XCTAssertTrue(composer.contains("TaskDetailLogic.mentions(mentionedAgentIDs(in: body), toRun: toRun)"))
        XCTAssertTrue(composer.contains("l10n.taskDetail.messageWhileItWorks("))
        XCTAssertTrue(composer.contains("model.showToast(l10n.taskDetail.sentToTheRun)"))
    }

    func testLongTextFoldsFromItsLengthAndTheSheetsSaveExplicitly() throws {
        let parts = try source(Self.parts)
        let fold = try section(parts, from: "struct FoldableMarkdown: View {", to: "struct TaskDependencyGraphView")
        XCTAssertTrue(fold.contains("TaskDetailLogic.folds(source)"),
                      "decided from the text, never from a measured row height")
        XCTAssertFalse(fold.contains("GeometryReader"))
        let schedule = try section(parts, from: "struct TaskScheduleSheet: View {", to: "struct TaskAcceptanceSheet")
        XCTAssertTrue(schedule.contains("Button(l10n.taskDetail.saveSchedule) { save() }"),
                      "a wheel scrolled through times must not schedule each of them")
        XCTAssertTrue(schedule.contains("Button(l10n.taskDetail.cancelSchedule, role: .destructive)"))
        let acceptance = try section(parts, from: "struct TaskAcceptanceSheet: View {", to: "struct TaskFollowSheet")
        XCTAssertTrue(acceptance.contains(".disabled(saving || !draft.canSave(over: current))"))
        XCTAssertTrue(acceptance.contains("draft.patch(over: current)"))
        let follow = try section(parts, from: "struct TaskFollowSheet: View {", to: "private func follow()")
        XCTAssertTrue(follow.contains("TaskDetailLogic.followConditions"))
        XCTAssertTrue(follow.contains("@State private var idempotencyKey"), "one key per sheet")
    }

    func testImageInputsOpenThePreviewOnBothThePageAndTheSheet() throws {
        let view = try source(Self.tasksView)
        let inputs = try section(view, from: "private func inputsSection(", to: "private func addInputs(")
        XCTAssertTrue(inputs.contains("if input.isImage {"), "only image inputs are wired to image preview")
        XCTAssertTrue(inputs.contains(".imageTap({ openInputPreview(input, in: inputs, inSheet: inSheet) }"),
                      "the thumbnail uses the shared zoom-transition tap helper")
        XCTAssertTrue(inputs.contains(".onTapGesture { openInputPreview(input, in: inputs, inSheet: inSheet) }"),
                      "tapping the image row opens the preview too")
        XCTAssertTrue(view.contains(".taskInputImagePreview($inputPreviewTarget, inputs: inputPreviewItems, ns: inputPreviewNS,"),
                      "the page hosts its own image preview")
        let sheet = try section(view, from: "private var envelopeSheet: some View {", to: "private func detailRow(")
        XCTAssertTrue(sheet.contains(".taskInputImagePreview($sheetInputPreviewTarget, inputs: sheetInputPreviewItems,"),
                      "the Runs with sheet hosts its own image preview rather than fighting the page's")
        let parts = try source(Self.parts)
        let thumb = try section(parts, from: "struct TaskInputThumbnail: View {", to: "struct TaskScheduleSheet")
        XCTAssertTrue(thumb.contains(".loadsAttachmentImage(input.id, from: input.isImage ? store : nil)"),
                      "the thumbnail shares AttachmentImageStore with the preview viewer")
        let helper = try section(parts, from: "func taskInputImagePreview(", to: "#if os(macOS)")
        XCTAssertTrue(helper.contains("self.imagePreview(target,"), "iOS uses the shared ImagePagerView")
        XCTAssertTrue(helper.contains("TaskInputImageSheet(inputs: inputs"), "macOS opens an in-app preview sheet")
    }
}
